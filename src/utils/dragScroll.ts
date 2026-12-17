/**
 * Natural, momentum-enabled Mouse Drag-to-Scroll & Dynamic Viewport-Synced Floating Scrollbars
 * for all scrollable containers across the entire Premex Suite.
 *
 * Features:
 * - Floating horizontal scrollbar docked dynamically inside the visible viewport bottom of tall
 *   wide tables/containers so users NEVER have to scroll down to the last row to scroll sideways.
 * - Floating vertical scrollbar when an inner vertical scroller's right edge extends past the viewport.
 * - Mouse drag-to-scroll directly across grids/tables (even starting on buttons/cells with a 5px
 *   threshold so normal clicks still fire cleanly) with smooth momentum glide on release.
 * - Shift+Wheel horizontal panning support on horizontally scrollable tables.
 */

const INTERACTIVE_SELECTOR = [
  'input',
  'textarea',
  'select',
  'option',
  'summary',
  'pre',
  'code',
  '[role="textbox"]',
  '[contenteditable="true"]',
  '[draggable="true"]',
  '[data-no-drag-scroll]',
].join(',');

const DRAG_THRESHOLD_PX = 5;
const VELOCITY_WINDOW_MS = 85;
const STOP_IDLE_MS = 55;
const MAX_VELOCITY_PX_PER_MS = 3.2;
const MIN_INERTIA_VELOCITY = 0.025; // px/ms (~0.4 px per 16.6ms frame)
const FRICTION_PER_FRAME = 0.932;

interface PointerSample {
  x: number;
  y: number;
  t: number;
}

interface ScrollAxisTarget {
  el: HTMLElement;
  prevScrollBehavior: string;
}

const isOverflowScrollable = (value: string): boolean =>
  value === 'auto' || value === 'scroll' || value === 'overlay';

const canScrollX = (el: HTMLElement): boolean => {
  if (el === document.body || el === document.documentElement) return false;
  if (el.scrollWidth <= el.clientWidth + 4) return false;
  const style = window.getComputedStyle(el);
  return isOverflowScrollable(style.overflowX);
};

const canScrollY = (el: HTMLElement): boolean => {
  if (el === document.body || el === document.documentElement) return false;
  if (el.scrollHeight <= el.clientHeight + 4) return false;
  const style = window.getComputedStyle(el);
  return isOverflowScrollable(style.overflowY);
};

const findScrollTargets = (
  startEl: HTMLElement | null
): { xEl: HTMLElement | null; yEl: HTMLElement | null } => {
  let xEl: HTMLElement | null = null;
  let yEl: HTMLElement | null = null;
  let cur: HTMLElement | null = startEl;

  while (cur && cur !== document.body && cur !== document.documentElement) {
    if (cur.hasAttribute('data-no-drag-scroll')) {
      return { xEl: null, yEl: null };
    }
    if (!xEl && canScrollX(cur)) xEl = cur;
    if (!yEl && canScrollY(cur)) yEl = cur;
    if (xEl && yEl) break;
    cur = cur.parentElement;
  }

  return { xEl, yEl };
};

const getVisibleClipBounds = (
  el: HTMLElement
): { top: number; bottom: number; left: number; right: number } => {
  const rect = el.getBoundingClientRect();
  let top = Math.max(rect.top, 0);
  let bottom = Math.min(rect.bottom, window.innerHeight);
  let left = Math.max(rect.left, 0);
  let right = Math.min(rect.right, window.innerWidth);

  let parent = el.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const style = window.getComputedStyle(parent);
    if (
      isOverflowScrollable(style.overflowX) ||
      isOverflowScrollable(style.overflowY) ||
      style.overflowX === 'hidden' ||
      style.overflowY === 'hidden' ||
      style.overflowX === 'clip' ||
      style.overflowY === 'clip'
    ) {
      const pRect = parent.getBoundingClientRect();
      top = Math.max(top, pRect.top);
      bottom = Math.min(bottom, pRect.bottom);
      left = Math.max(left, pRect.left);
      right = Math.min(right, pRect.right);
    }
    parent = parent.parentElement;
  }

  return { top, bottom, left, right };
};

const isNearScrollbarThumb = (
  e: MouseEvent,
  el: HTMLElement,
  axis: 'x' | 'y'
): boolean => {
  const rect = el.getBoundingClientRect();
  if (axis === 'y') {
    return e.clientX >= rect.right - 20 && e.clientX <= rect.right + 2;
  }
  return e.clientY >= rect.bottom - 20 && e.clientY <= rect.bottom + 2;
};

export function initGlobalDragScroll(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  // ---- Floating Dynamic Scrollbar Elements ----
  const floatXRail = document.createElement('div');
  floatXRail.className = 'premex-float-scroll-x print:hidden';
  floatXRail.setAttribute('data-no-drag-scroll', 'true');
  floatXRail.setAttribute('aria-hidden', 'true');

  const floatXThumb = document.createElement('div');
  floatXThumb.className = 'premex-float-scroll-thumb';
  floatXThumb.style.top = '2px';
  floatXThumb.style.bottom = '2px';
  floatXRail.appendChild(floatXThumb);
  document.body.appendChild(floatXRail);

  const floatYRail = document.createElement('div');
  floatYRail.className = 'premex-float-scroll-y print:hidden';
  floatYRail.setAttribute('data-no-drag-scroll', 'true');
  floatYRail.setAttribute('aria-hidden', 'true');

  const floatYThumb = document.createElement('div');
  floatYThumb.className = 'premex-float-scroll-thumb';
  floatYThumb.style.left = '2px';
  floatYThumb.style.right = '2px';
  floatYRail.appendChild(floatYThumb);
  document.body.appendChild(floatYRail);

  let activeFloatXEl: HTMLElement | null = null;
  let activeFloatYEl: HTMLElement | null = null;
  let thumbDragAxis: 'x' | 'y' | null = null;
  let thumbDragStartMouse = 0;
  let thumbDragStartScroll = 0;
  let thumbDragTrackSpan = 1;
  let thumbDragMaxScroll = 1;
  let thumbDragTarget: ScrollAxisTarget | null = null;
  let syncRafId: number | null = null;

  // ---- Canvas Drag-Scroll State ----
  let xTarget: ScrollAxisTarget | null = null;
  let yTarget: ScrollAxisTarget | null = null;
  let activeX = false;
  let activeY = false;

  let startX = 0;
  let startY = 0;
  let startScrollLeft = 0;
  let startScrollTop = 0;
  let latestClientX = 0;
  let latestClientY = 0;

  let didDrag = false;
  let suppressClickUntil = 0;

  let dragRafId: number | null = null;
  let inertiaRafId: number | null = null;
  let samples: PointerSample[] = [];

  const restoreScrollBehavior = (target: ScrollAxisTarget | null) => {
    if (!target) return;
    target.el.style.scrollBehavior = target.prevScrollBehavior;
  };

  const lockScrollBehavior = (el: HTMLElement): ScrollAxisTarget => {
    const prevScrollBehavior = el.style.scrollBehavior;
    el.style.scrollBehavior = 'auto';
    return { el, prevScrollBehavior };
  };

  const cancelInertia = () => {
    if (inertiaRafId !== null) {
      window.cancelAnimationFrame(inertiaRafId);
      inertiaRafId = null;
    }
  };

  const cancelDragRaf = () => {
    if (dragRafId !== null) {
      window.cancelAnimationFrame(dragRafId);
      dragRafId = null;
    }
  };

  const findFallbackVisibleScrollX = (): HTMLElement | null => {
    const candidates = document.querySelectorAll<HTMLElement>(
      '[data-drag-scrollable="true"], .overflow-x-auto, .overflow-auto'
    );
    let best: HTMLElement | null = null;
    let bestHeight = 0;
    candidates.forEach((el) => {
      if (!canScrollX(el)) return;
      const clip = getVisibleClipBounds(el);
      const visibleH = clip.bottom - clip.top;
      const visibleW = clip.right - clip.left;
      if (visibleH >= 80 && visibleW >= 140 && visibleH > bestHeight) {
        best = el;
        bestHeight = visibleH;
      }
    });
    return best;
  };

  const renderFloatingScrollbars = () => {
    syncRafId = null;

    // 1. Floating Horizontal Scrollbar
    if (
      activeFloatXEl &&
      (!document.body.contains(activeFloatXEl) || !canScrollX(activeFloatXEl))
    ) {
      activeFloatXEl = null;
    }
    if (!activeFloatXEl && thumbDragAxis !== 'x') {
      activeFloatXEl = findFallbackVisibleScrollX();
    }

    if (activeFloatXEl) {
      const el = activeFloatXEl;
      const rect = el.getBoundingClientRect();
      const clip = getVisibleClipBounds(el);
      const visibleWidth = clip.right - clip.left;
      const visibleHeight = clip.bottom - clip.top;
      const nativeBottomOffscreen = rect.bottom > clip.bottom + 6 || rect.bottom > window.innerHeight - 4;

      if (visibleWidth >= 140 && visibleHeight >= 70 && nativeBottomOffscreen) {
        const railLeft = Math.round(clip.left + 8);
        const railWidth = Math.max(80, Math.round(visibleWidth - 16));
        const railTop = Math.max(12, Math.round(Math.min(clip.bottom, window.innerHeight) - 22));
        const maxScroll = Math.max(1, el.scrollWidth - el.clientWidth);
        const trackPadding = 4;
        const innerWidth = Math.max(40, railWidth - trackPadding * 2);
        const thumbWidth = Math.max(
          44,
          Math.min(innerWidth, Math.round((el.clientWidth / el.scrollWidth) * innerWidth))
        );
        const travel = Math.max(0, innerWidth - thumbWidth);
        const thumbLeft = trackPadding + Math.round((el.scrollLeft / maxScroll) * travel);

        floatXRail.style.left = `${railLeft}px`;
        floatXRail.style.top = `${railTop}px`;
        floatXRail.style.width = `${railWidth}px`;
        floatXThumb.style.width = `${thumbWidth}px`;
        floatXThumb.style.left = `${thumbLeft}px`;
        floatXRail.classList.add('is-visible');
      } else if (thumbDragAxis !== 'x') {
        floatXRail.classList.remove('is-visible');
      }
    } else if (thumbDragAxis !== 'x') {
      floatXRail.classList.remove('is-visible');
    }

    // 2. Floating Vertical Scrollbar (only when an inner scrollable Y container's right scrollbar is clipped off-screen)
    if (
      activeFloatYEl &&
      (!document.body.contains(activeFloatYEl) || !canScrollY(activeFloatYEl))
    ) {
      activeFloatYEl = null;
    }

    if (activeFloatYEl) {
      const el = activeFloatYEl;
      const rect = el.getBoundingClientRect();
      const clip = getVisibleClipBounds(el);
      const visibleHeight = clip.bottom - clip.top;
      const visibleWidth = clip.right - clip.left;
      const nativeRightOffscreen = rect.right > clip.right + 6 || rect.right > window.innerWidth - 4;

      if (visibleHeight >= 110 && visibleWidth >= 90 && nativeRightOffscreen) {
        const railTop = Math.round(clip.top + 8);
        const railHeight = Math.max(80, Math.round(visibleHeight - 28));
        const railLeft = Math.max(8, Math.round(Math.min(clip.right, window.innerWidth) - 20));
        const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
        const trackPadding = 4;
        const innerHeight = Math.max(40, railHeight - trackPadding * 2);
        const thumbHeight = Math.max(
          44,
          Math.min(innerHeight, Math.round((el.clientHeight / el.scrollHeight) * innerHeight))
        );
        const travel = Math.max(0, innerHeight - thumbHeight);
        const thumbTop = trackPadding + Math.round((el.scrollTop / maxScroll) * travel);

        floatYRail.style.left = `${railLeft}px`;
        floatYRail.style.top = `${railTop}px`;
        floatYRail.style.height = `${railHeight}px`;
        floatYThumb.style.height = `${thumbHeight}px`;
        floatYThumb.style.top = `${thumbTop}px`;
        floatYRail.classList.add('is-visible');
      } else if (thumbDragAxis !== 'y') {
        floatYRail.classList.remove('is-visible');
      }
    } else if (thumbDragAxis !== 'y') {
      floatYRail.classList.remove('is-visible');
    }
  };

  const scheduleFloatingSync = () => {
    if (syncRafId === null) {
      syncRafId = window.requestAnimationFrame(renderFloatingScrollbars);
    }
  };

  const cleanupTargets = () => {
    restoreScrollBehavior(xTarget);
    if (yTarget && yTarget.el !== xTarget?.el) {
      restoreScrollBehavior(yTarget);
    }
    xTarget = null;
    yTarget = null;
    activeX = false;
    activeY = false;
  };

  const applyDragFrame = () => {
    dragRafId = null;
    if (!didDrag) return;

    if (activeX && xTarget) {
      const dx = latestClientX - startX;
      xTarget.el.scrollLeft = startScrollLeft - dx;
    }
    if (activeY && yTarget) {
      const dy = latestClientY - startY;
      yTarget.el.scrollTop = startScrollTop - dy;
    }
    scheduleFloatingSync();
  };

  const recordSample = (x: number, y: number, now: number) => {
    samples.push({ x, y, t: now });
    const cutoff = now - VELOCITY_WINDOW_MS;
    while (samples.length > 2 && samples[0].t < cutoff) {
      samples.shift();
    }
  };

  const computeReleaseVelocity = (now: number): { vx: number; vy: number } => {
    if (samples.length < 2) return { vx: 0, vy: 0 };
    const newest = samples[samples.length - 1];
    if (now - newest.t > STOP_IDLE_MS) {
      return { vx: 0, vy: 0 };
    }

    const oldest = samples[0];
    const dt = newest.t - oldest.t;
    if (dt < 8) return { vx: 0, vy: 0 };

    const rawVx = (newest.x - oldest.x) / dt;
    const rawVy = (newest.y - oldest.y) / dt;

    const clamp = (v: number) =>
      Math.max(-MAX_VELOCITY_PX_PER_MS, Math.min(MAX_VELOCITY_PX_PER_MS, v));

    return {
      vx: activeX ? clamp(rawVx) : 0,
      vy: activeY ? clamp(rawVy) : 0,
    };
  };

  const startInertia = (
    initialVx: number,
    initialVy: number,
    glideXTarget: ScrollAxisTarget | null,
    glideYTarget: ScrollAxisTarget | null
  ) => {
    let vx = Math.abs(initialVx) >= MIN_INERTIA_VELOCITY ? initialVx : 0;
    let vy = Math.abs(initialVy) >= MIN_INERTIA_VELOCITY ? initialVy : 0;

    if (vx === 0 && vy === 0) {
      restoreScrollBehavior(glideXTarget);
      if (glideYTarget && glideYTarget.el !== glideXTarget?.el) {
        restoreScrollBehavior(glideYTarget);
      }
      return;
    }

    let floatLeft = glideXTarget ? glideXTarget.el.scrollLeft : 0;
    let floatTop = glideYTarget ? glideYTarget.el.scrollTop : 0;
    let lastTime = performance.now();

    const finishInertia = () => {
      inertiaRafId = null;
      restoreScrollBehavior(glideXTarget);
      if (glideYTarget && glideYTarget.el !== glideXTarget?.el) {
        restoreScrollBehavior(glideYTarget);
      }
      scheduleFloatingSync();
    };

    const step = (now: number) => {
      const dt = Math.min(32, Math.max(1, now - lastTime));
      lastTime = now;
      const dtFrames = dt / 16.6667;
      const decay = Math.pow(FRICTION_PER_FRAME, dtFrames);

      if (vx !== 0 && glideXTarget) {
        const el = glideXTarget.el;
        const maxLeft = Math.max(0, el.scrollWidth - el.clientWidth);
        const nextLeft = Math.max(0, Math.min(maxLeft, floatLeft - vx * dt));
        const hitBound = nextLeft === floatLeft && (nextLeft === 0 || nextLeft === maxLeft);
        floatLeft = nextLeft;
        el.scrollLeft = floatLeft;
        vx = hitBound ? 0 : vx * decay;
        if (Math.abs(vx) < MIN_INERTIA_VELOCITY) vx = 0;
      } else {
        vx = 0;
      }

      if (vy !== 0 && glideYTarget) {
        const el = glideYTarget.el;
        const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
        const nextTop = Math.max(0, Math.min(maxTop, floatTop - vy * dt));
        const hitBound = nextTop === floatTop && (nextTop === 0 || nextTop === maxTop);
        floatTop = nextTop;
        el.scrollTop = floatTop;
        vy = hitBound ? 0 : vy * decay;
        if (Math.abs(vy) < MIN_INERTIA_VELOCITY) vy = 0;
      } else {
        vy = 0;
      }

      scheduleFloatingSync();

      if (vx === 0 && vy === 0) {
        finishInertia();
        return;
      }

      inertiaRafId = window.requestAnimationFrame(step);
    };

    inertiaRafId = window.requestAnimationFrame(step);
  };

  const stopDragging = (withInertia: boolean) => {
    cancelDragRaf();
    document.body.classList.remove('is-drag-scrolling');

    if (didDrag) {
      applyDragFrame();
      suppressClickUntil = Date.now() + 180;
    }

    const glideX = withInertia && didDrag && activeX ? xTarget : null;
    const glideY = withInertia && didDrag && activeY ? yTarget : null;
    const velocity =
      withInertia && didDrag ? computeReleaseVelocity(performance.now()) : { vx: 0, vy: 0 };

    if (xTarget && xTarget !== glideX) {
      restoreScrollBehavior(xTarget);
    }
    if (yTarget && yTarget !== glideY && yTarget.el !== xTarget?.el) {
      restoreScrollBehavior(yTarget);
    }

    xTarget = null;
    yTarget = null;
    activeX = false;
    activeY = false;
    didDrag = false;
    samples = [];

    if (glideX || glideY) {
      startInertia(velocity.vx, velocity.vy, glideX, glideY);
    }
  };

  // ---- Floating Thumb Drag & Track Jump Handlers ----
  const stopThumbDrag = () => {
    if (!thumbDragAxis) return;
    thumbDragAxis = null;
    floatXThumb.classList.remove('is-dragging');
    floatYThumb.classList.remove('is-dragging');
    document.body.classList.remove('is-drag-scrolling');
    restoreScrollBehavior(thumbDragTarget);
    thumbDragTarget = null;
    scheduleFloatingSync();
  };

  const handleFloatXMouseDown = (e: MouseEvent) => {
    if (e.button !== 0 || !activeFloatXEl) return;
    e.preventDefault();
    e.stopPropagation();
    cancelInertia();

    const el = activeFloatXEl;
    const railRect = floatXRail.getBoundingClientRect();
    const thumbRect = floatXThumb.getBoundingClientRect();
    const innerWidth = Math.max(40, railRect.width - 8);
    const maxScroll = Math.max(1, el.scrollWidth - el.clientWidth);
    const trackSpan = Math.max(1, innerWidth - thumbRect.width);

    thumbDragTarget = lockScrollBehavior(el);

    if (e.target !== floatXThumb) {
      // Clicked on track: jump thumb center immediately to pointer
      const clickOffset = e.clientX - railRect.left - 4 - thumbRect.width / 2;
      const ratio = Math.max(0, Math.min(1, clickOffset / trackSpan));
      el.scrollLeft = ratio * maxScroll;
    }

    thumbDragAxis = 'x';
    thumbDragStartMouse = e.clientX;
    thumbDragStartScroll = el.scrollLeft;
    thumbDragTrackSpan = trackSpan;
    thumbDragMaxScroll = maxScroll;
    floatXThumb.classList.add('is-dragging');
    document.body.classList.add('is-drag-scrolling');
    scheduleFloatingSync();
  };

  const handleFloatYMouseDown = (e: MouseEvent) => {
    if (e.button !== 0 || !activeFloatYEl) return;
    e.preventDefault();
    e.stopPropagation();
    cancelInertia();

    const el = activeFloatYEl;
    const railRect = floatYRail.getBoundingClientRect();
    const thumbRect = floatYThumb.getBoundingClientRect();
    const innerHeight = Math.max(40, railRect.height - 8);
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    const trackSpan = Math.max(1, innerHeight - thumbRect.height);

    thumbDragTarget = lockScrollBehavior(el);

    if (e.target !== floatYThumb) {
      const clickOffset = e.clientY - railRect.top - 4 - thumbRect.height / 2;
      const ratio = Math.max(0, Math.min(1, clickOffset / trackSpan));
      el.scrollTop = ratio * maxScroll;
    }

    thumbDragAxis = 'y';
    thumbDragStartMouse = e.clientY;
    thumbDragStartScroll = el.scrollTop;
    thumbDragTrackSpan = trackSpan;
    thumbDragMaxScroll = maxScroll;
    floatYThumb.classList.add('is-dragging');
    document.body.classList.add('is-drag-scrolling');
    scheduleFloatingSync();
  };

  floatXRail.addEventListener('mousedown', handleFloatXMouseDown);
  floatYRail.addEventListener('mousedown', handleFloatYMouseDown);

  const handleMouseOver = (e: MouseEvent) => {
    const rawTarget = e.target as HTMLElement | null;
    if (!rawTarget || !(rawTarget instanceof HTMLElement)) return;
    if (rawTarget.closest('[data-no-drag-scroll]')) return;

    const { xEl, yEl } = findScrollTargets(rawTarget);
    if (xEl) {
      if (!xEl.hasAttribute('data-drag-scrollable')) {
        xEl.setAttribute('data-drag-scrollable', 'true');
      }
      activeFloatXEl = xEl;
    }
    if (yEl) {
      if (!yEl.hasAttribute('data-drag-scrollable')) {
        yEl.setAttribute('data-drag-scrollable', 'true');
      }
      activeFloatYEl = yEl;
    }
    scheduleFloatingSync();
  };

  const handleMouseDown = (e: MouseEvent) => {
    cancelInertia();
    if (e.button !== 0) return;

    const rawTarget = e.target as HTMLElement | null;
    if (!rawTarget || !(rawTarget instanceof HTMLElement)) return;
    if (rawTarget.closest(INTERACTIVE_SELECTOR)) return;

    const { xEl, yEl } = findScrollTargets(rawTarget);
    const validX = xEl && !isNearScrollbarThumb(e, xEl, 'x') ? xEl : null;
    const validY = yEl && !isNearScrollbarThumb(e, yEl, 'y') ? yEl : null;

    if (!validX && !validY) return;

    if (validX) {
      validX.setAttribute('data-drag-scrollable', 'true');
      xTarget = lockScrollBehavior(validX);
      startScrollLeft = validX.scrollLeft;
      activeFloatXEl = validX;
    }
    if (validY) {
      validY.setAttribute('data-drag-scrollable', 'true');
      yTarget =
        validX === validY && xTarget ? xTarget : lockScrollBehavior(validY);
      startScrollTop = validY.scrollTop;
      activeFloatYEl = validY;
    }

    activeX = Boolean(validX);
    activeY = Boolean(validY);
    startX = e.clientX;
    startY = e.clientY;
    latestClientX = e.clientX;
    latestClientY = e.clientY;
    didDrag = false;
    samples = [{ x: e.clientX, y: e.clientY, t: performance.now() }];
  };

  const handleMouseMove = (e: MouseEvent) => {
    if (thumbDragAxis && thumbDragTarget) {
      if ((e.buttons & 1) !== 1) {
        stopThumbDrag();
        return;
      }
      if (thumbDragAxis === 'x') {
        const deltaMouse = e.clientX - thumbDragStartMouse;
        const deltaScroll = (deltaMouse / thumbDragTrackSpan) * thumbDragMaxScroll;
        thumbDragTarget.el.scrollLeft = Math.max(
          0,
          Math.min(thumbDragMaxScroll, thumbDragStartScroll + deltaScroll)
        );
      } else {
        const deltaMouse = e.clientY - thumbDragStartMouse;
        const deltaScroll = (deltaMouse / thumbDragTrackSpan) * thumbDragMaxScroll;
        thumbDragTarget.el.scrollTop = Math.max(
          0,
          Math.min(thumbDragMaxScroll, thumbDragStartScroll + deltaScroll)
        );
      }
      scheduleFloatingSync();
      return;
    }

    if (!xTarget && !yTarget) return;

    if ((e.buttons & 1) !== 1) {
      stopDragging(true);
      return;
    }

    const now = performance.now();
    latestClientX = e.clientX;
    latestClientY = e.clientY;

    const dx = latestClientX - startX;
    const dy = latestClientY - startY;

    if (!didDrag) {
      const movedX = activeX && Math.abs(dx) >= DRAG_THRESHOLD_PX;
      const movedY = activeY && Math.abs(dy) >= DRAG_THRESHOLD_PX;
      if (!movedX && !movedY) return;

      // When X and Y belong to different containers, lock to the user's dominant gesture axis
      if (xTarget && yTarget && xTarget.el !== yTarget.el) {
        if (Math.abs(dx) >= Math.abs(dy)) {
          activeY = false;
          restoreScrollBehavior(yTarget);
          yTarget = null;
        } else {
          activeX = false;
          restoreScrollBehavior(xTarget);
          xTarget = null;
        }
      }

      didDrag = true;
      document.body.classList.add('is-drag-scrolling');
      window.getSelection()?.removeAllRanges();
    }

    recordSample(latestClientX, latestClientY, now);

    if (dragRafId === null) {
      dragRafId = window.requestAnimationFrame(applyDragFrame);
    }
  };

  const handleMouseUp = () => {
    if (thumbDragAxis) {
      stopThumbDrag();
    }
    if (!xTarget && !yTarget) return;
    stopDragging(true);
  };

  const handleBlur = () => {
    stopThumbDrag();
    cancelInertia();
    if (xTarget || yTarget) {
      stopDragging(false);
    } else {
      cleanupTargets();
    }
  };

  const handleWheel = (e: WheelEvent) => {
    cancelInertia();
    if (e.shiftKey && Math.abs(e.deltaY) > 0 && Math.abs(e.deltaX) < 1) {
      const rawTarget = e.target as HTMLElement | null;
      if (rawTarget && rawTarget instanceof HTMLElement) {
        const { xEl } = findScrollTargets(rawTarget);
        if (xEl) {
          xEl.scrollLeft += e.deltaY;
          activeFloatXEl = xEl;
        }
      }
    }
    scheduleFloatingSync();
  };

  const handleAnyScroll = (e: Event) => {
    const target = e.target;
    if (target instanceof HTMLElement && canScrollX(target)) {
      activeFloatXEl = target;
    }
    scheduleFloatingSync();
  };

  const handleInterrupt = () => {
    cancelInertia();
  };

  const handleClickCapture = (e: MouseEvent) => {
    if (Date.now() <= suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  document.addEventListener('mouseover', handleMouseOver, { passive: true });
  document.addEventListener('mousedown', handleMouseDown, { passive: true });
  window.addEventListener('mousemove', handleMouseMove, { passive: true });
  window.addEventListener('mouseup', handleMouseUp, { passive: true });
  window.addEventListener('wheel', handleWheel, { passive: true });
  window.addEventListener('scroll', handleAnyScroll, { passive: true, capture: true });
  window.addEventListener('resize', scheduleFloatingSync, { passive: true });
  window.addEventListener('touchstart', handleInterrupt, { passive: true });
  window.addEventListener('blur', handleBlur);
  window.addEventListener('click', handleClickCapture, true);
  window.addEventListener('dblclick', handleClickCapture, true);

  // Initial sync after DOM paint
  const initTimer = window.setTimeout(scheduleFloatingSync, 150);

  return () => {
    window.clearTimeout(initTimer);
    if (syncRafId !== null) window.cancelAnimationFrame(syncRafId);
    cancelDragRaf();
    cancelInertia();
    stopThumbDrag();
    cleanupTargets();
    floatXRail.removeEventListener('mousedown', handleFloatXMouseDown);
    floatYRail.removeEventListener('mousedown', handleFloatYMouseDown);
    floatXRail.remove();
    floatYRail.remove();
    document.removeEventListener('mouseover', handleMouseOver);
    document.removeEventListener('mousedown', handleMouseDown);
    window.removeEventListener('mousemove', handleMouseMove);
    window.removeEventListener('mouseup', handleMouseUp);
    window.removeEventListener('wheel', handleWheel);
    window.removeEventListener('scroll', handleAnyScroll, true);
    window.removeEventListener('resize', scheduleFloatingSync);
    window.removeEventListener('touchstart', handleInterrupt);
    window.removeEventListener('blur', handleBlur);
    window.removeEventListener('click', handleClickCapture, true);
    window.removeEventListener('dblclick', handleClickCapture, true);
    document.body.classList.remove('is-drag-scrolling');
  };
}
