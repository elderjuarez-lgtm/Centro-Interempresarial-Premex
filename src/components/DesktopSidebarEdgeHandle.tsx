import React, { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export type SidebarEdgeAccent = 'indigo' | 'teal' | 'emerald' | 'violet' | 'amber';

interface DesktopSidebarEdgeHandleProps {
  isCollapsed: boolean;
  onToggle: () => void;
  accent?: SidebarEdgeAccent;
}

const ACCENT_RAIL_CLASSES: Record<SidebarEdgeAccent, string> = {
  indigo: 'bg-indigo-500/85 shadow-[0_0_14px_rgba(99,102,241,0.5)]',
  teal: 'bg-teal-500/85 shadow-[0_0_14px_rgba(20,184,166,0.5)]',
  emerald: 'bg-emerald-500/85 shadow-[0_0_14px_rgba(16,185,129,0.5)]',
  violet: 'bg-violet-500/85 shadow-[0_0_14px_rgba(139,92,246,0.5)]',
  amber: 'bg-amber-500/85 shadow-[0_0_14px_rgba(245,158,11,0.5)]',
};

const ACCENT_KNOB_RING_CLASSES: Record<SidebarEdgeAccent, string> = {
  indigo: 'group-hover:border-indigo-400/70 group-hover:shadow-indigo-500/25',
  teal: 'group-hover:border-teal-400/70 group-hover:shadow-teal-500/25',
  emerald: 'group-hover:border-emerald-400/70 group-hover:shadow-emerald-500/25',
  violet: 'group-hover:border-violet-400/70 group-hover:shadow-violet-500/25',
  amber: 'group-hover:border-amber-400/70 group-hover:shadow-amber-500/25',
};

const ACCENT_ICON_CLASSES: Record<SidebarEdgeAccent, string> = {
  indigo: 'text-indigo-300',
  teal: 'text-teal-300',
  emerald: 'text-emerald-300',
  violet: 'text-violet-300',
  amber: 'text-amber-300',
};

/**
 * Full-height interactive desktop edge rail with tactile grip handle (no text message)
 * that tracks pointer height, responds to click or horizontal drag, and visually
 * suggests sliding the sidebar open or closed.
 */
export const DesktopSidebarEdgeHandle: React.FC<DesktopSidebarEdgeHandleProps> = ({
  isCollapsed,
  onToggle,
  accent = 'teal',
}) => {
  const railRef = useRef<HTMLButtonElement | null>(null);
  const dragStartXRef = useRef<number | null>(null);
  const draggedActionTakenRef = useRef(false);

  const [isHovered, setIsHovered] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [dragOffsetX, setDragOffsetX] = useState(0);
  const [pointerY, setPointerY] = useState<number | null>(null);

  const updatePointerY = (clientY: number) => {
    const el = railRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const minY = 48;
    const maxY = Math.max(minY, rect.height - 48);
    const localY = Math.max(minY, Math.min(maxY, clientY - rect.top));
    setPointerY(localY);
  };

  const handlePointerEnter = (e: React.PointerEvent<HTMLButtonElement>) => {
    setIsHovered(true);
    updatePointerY(e.clientY);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    dragStartXRef.current = e.clientX;
    draggedActionTakenRef.current = false;
    setIsDragging(true);
    setDragOffsetX(0);
    updatePointerY(e.clientY);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unsupported
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    updatePointerY(e.clientY);
    if (dragStartXRef.current === null || draggedActionTakenRef.current) return;

    const dx = e.clientX - dragStartXRef.current;
    const clampedOffset = isCollapsed
      ? Math.max(-6, Math.min(24, dx))
      : Math.max(-24, Math.min(6, dx));
    setDragOffsetX(clampedOffset);

    if (!isCollapsed && dx <= -18) {
      draggedActionTakenRef.current = true;
      setIsDragging(false);
      setDragOffsetX(0);
      onToggle();
    } else if (isCollapsed && dx >= 18) {
      draggedActionTakenRef.current = true;
      setIsDragging(false);
      setDragOffsetX(0);
      onToggle();
    }
  };

  const resetDrag = (e?: React.PointerEvent<HTMLButtonElement>) => {
    if (e) {
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
    }
    dragStartXRef.current = null;
    setIsDragging(false);
    setDragOffsetX(0);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    resetDrag(e);
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    draggedActionTakenRef.current = false;
    resetDrag(e);
  };

  const handlePointerLeave = () => {
    if (!isDragging) {
      setIsHovered(false);
    }
  };

  const handleClick = () => {
    if (draggedActionTakenRef.current) {
      draggedActionTakenRef.current = false;
      return;
    }
    onToggle();
  };

  const activeVisual = isHovered || isDragging;
  const directionalHoverShift = isDragging
    ? dragOffsetX
    : activeVisual
    ? isCollapsed
      ? 3
      : -3
    : 0;

  return (
    <button
      ref={railRef}
      type="button"
      data-no-drag-scroll="true"
      onClick={handleClick}
      onPointerEnter={handlePointerEnter}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onPointerLeave={handlePointerLeave}
      aria-label={isCollapsed ? 'Abrir barra lateral' : 'Ocultar barra lateral'}
      className={`hidden lg:flex print:hidden fixed bottom-0 z-50 items-center justify-center focus:outline-none group transition-[left,top,width] duration-200 ease-out select-none touch-none ${
        isCollapsed
          ? 'top-14 left-0 w-4 cursor-e-resize'
          : 'top-0 left-64 -translate-x-1/2 w-5 cursor-w-resize'
      }`}
    >
      {/* Full-height interactive border highlight line */}
      <span
        aria-hidden="true"
        className={`h-full transition-all duration-150 ${
          activeVisual
            ? `w-[3px] opacity-100 ${ACCENT_RAIL_CLASSES[accent]}`
            : isCollapsed
            ? 'w-[2px] opacity-45 bg-zinc-400/70 group-focus-visible:opacity-100'
            : 'w-[1.5px] opacity-20 bg-white/25 group-focus-visible:opacity-100'
        }`}
      />

      {/* Icon-only tactile cursor-tracking edge grip (no text tooltip/label) */}
      <span
        aria-hidden="true"
        style={{
          top: activeVisual && pointerY !== null ? `${pointerY}px` : '50%',
          transform: `translate(${directionalHoverShift}px, -50%) scale(${
            isDragging ? 0.94 : activeVisual ? 1.08 : 1
          })`,
        }}
        className={`pointer-events-none absolute flex flex-col items-center justify-center w-5 h-10 rounded-full bg-[#141820]/90 border border-white/15 shadow-md backdrop-blur-xs transition-[opacity,transform,border-color,box-shadow,background-color] duration-150 ease-out ${
          isCollapsed ? 'left-1' : 'left-1/2 -ml-2.5'
        } ${ACCENT_KNOB_RING_CLASSES[accent]} ${
          activeVisual
            ? 'opacity-100 shadow-lg bg-[#141820]'
            : isCollapsed
            ? 'opacity-70'
            : 'opacity-45 group-focus-visible:opacity-100'
        }`}
      >
        {isCollapsed ? (
          <ChevronRight
            className={`w-3.5 h-3.5 transition-transform duration-150 group-hover:translate-x-0.5 ${ACCENT_ICON_CLASSES[accent]}`}
          />
        ) : (
          <ChevronLeft
            className={`w-3.5 h-3.5 transition-transform duration-150 group-hover:-translate-x-0.5 ${ACCENT_ICON_CLASSES[accent]}`}
          />
        )}
      </span>
    </button>
  );
};
