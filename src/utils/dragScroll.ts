/**
 * Natural, momentum-enabled Mouse Drag-to-Scroll utility for all scrollable containers.
 *
 * Features:
 * - Frame-synced (requestAnimationFrame) panning with zero CSS smooth-scroll fighting.
 * - Independent X/Y scrollable ancestor resolution (dominant-axis lock when X & Y live on different containers,
 *   free 2D panning when X & Y share the same container).
 * - Physics-based inertia / momentum glide on release with sub-pixel virtual accumulators so deceleration
 *   feels organic and silky right down to the final pixel.
 * - Instant cancellation on wheel, touch, or new pointer interaction.
 * - Preserves normal clicks, double-clicks, inputs, selects, links, and native scrollbar thumb dragging.
 */

const INTERACTIVE_SELECTOR = [
  'input',
  'textarea',
  'select',
  'option',
  'button',
  'a',
  'summary',
  'pre',
  'code',
  '[role="button"]',
  '[role="link"]',
  '[role="textbox"]',
  '[contenteditable="true"]',
  '[data-no-drag-scroll]',
].join(',');

const DRAG_THRESHOLD_PX = 4;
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
  if (el.scrollWidth <= el.clientWidth + 2) return false;
  const style = window.getComputedStyle(el);
  return isOverflowScrollable(style.overflowX);
};

const canScrollY = (el: HTMLElement): boolean => {
  if (el === document.body || el === document.documentElement) return false;
  if (el.scrollHeight <= el.clientHeight + 2) return false;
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

const isNearScrollbarThumb = (
  e: MouseEvent,
  el: HTMLElement,
  axis: 'x' | 'y'
): boolean => {
  const rect = el.getBoundingClientRect();
  if (axis === 'y') {
    return e.clientX >= rect.right - 15 && e.clientX <= rect.right + 2;
  }
  return e.clientY >= rect.bottom - 15 && e.clientY <= rect.bottom + 2;
};

export function initGlobalDragScroll(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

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
      // Flush exact final position before launching inertia
      applyDragFrame();
      suppressClickUntil = Date.now() + 160;
    }

    const glideX = withInertia && didDrag && activeX ? xTarget : null;
    const glideY = withInertia && didDrag && activeY ? yTarget : null;
    const velocity =
      withInertia && didDrag ? computeReleaseVelocity(performance.now()) : { vx: 0, vy: 0 };

    // Release target references not handed over to inertia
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

  const handleMouseOver = (e: MouseEvent) => {
    if (xTarget || yTarget) return;
    const rawTarget = e.target as HTMLElement | null;
    if (!rawTarget || !(rawTarget instanceof HTMLElement)) return;
    if (rawTarget.closest(INTERACTIVE_SELECTOR)) return;

    const { xEl, yEl } = findScrollTargets(rawTarget);
    if (xEl && !xEl.hasAttribute('data-drag-scrollable')) {
      xEl.setAttribute('data-drag-scrollable', 'true');
    }
    if (yEl && !yEl.hasAttribute('data-drag-scrollable')) {
      yEl.setAttribute('data-drag-scrollable', 'true');
    }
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
    }
    if (validY) {
      validY.setAttribute('data-drag-scrollable', 'true');
      yTarget =
        validX === validY && xTarget ? xTarget : lockScrollBehavior(validY);
      startScrollTop = validY.scrollTop;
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
    if (!xTarget && !yTarget) return;
    stopDragging(true);
  };

  const handleBlur = () => {
    cancelInertia();
    if (xTarget || yTarget) {
      stopDragging(false);
    } else {
      cleanupTargets();
    }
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
  window.addEventListener('wheel', handleInterrupt, { passive: true });
  window.addEventListener('touchstart', handleInterrupt, { passive: true });
  window.addEventListener('blur', handleBlur);
  window.addEventListener('click', handleClickCapture, true);
  window.addEventListener('dblclick', handleClickCapture, true);

  return () => {
    cancelDragRaf();
    cancelInertia();
    cleanupTargets();
    document.removeEventListener('mouseover', handleMouseOver);
    document.removeEventListener('mousedown', handleMouseDown);
    window.removeEventListener('mousemove', handleMouseMove);
    window.removeEventListener('mouseup', handleMouseUp);
    window.removeEventListener('wheel', handleInterrupt);
    window.removeEventListener('touchstart', handleInterrupt);
    window.removeEventListener('blur', handleBlur);
    window.removeEventListener('click', handleClickCapture, true);
    window.removeEventListener('dblclick', handleClickCapture, true);
    document.body.classList.remove('is-drag-scrolling');
  };
}
