import React, { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export type SidebarEdgeAccent = 'indigo' | 'teal' | 'emerald' | 'violet' | 'amber';

interface DesktopSidebarEdgeHandleProps {
  isCollapsed: boolean;
  onToggle: () => void;
  accent?: SidebarEdgeAccent;
}

const ACCENT_RAIL_CLASSES: Record<SidebarEdgeAccent, string> = {
  indigo: 'bg-indigo-500/80 shadow-[0_0_12px_rgba(99,102,241,0.45)]',
  teal: 'bg-teal-500/80 shadow-[0_0_12px_rgba(20,184,166,0.45)]',
  emerald: 'bg-emerald-500/80 shadow-[0_0_12px_rgba(16,185,129,0.45)]',
  violet: 'bg-violet-500/80 shadow-[0_0_12px_rgba(139,92,246,0.45)]',
  amber: 'bg-amber-500/80 shadow-[0_0_12px_rgba(245,158,11,0.45)]',
};

const ACCENT_ICON_CLASSES: Record<SidebarEdgeAccent, string> = {
  indigo: 'text-indigo-300',
  teal: 'text-teal-300',
  emerald: 'text-emerald-300',
  violet: 'text-violet-300',
  amber: 'text-amber-300',
};

/**
 * Full-height desktop edge rail that highlights on hover anywhere along the
 * sidebar border (or left viewport edge when collapsed), displaying a dynamic
 * cursor-tracking handle that suggests hiding or opening the sidebar.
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
  const [pointerY, setPointerY] = useState<number | null>(null);

  const updatePointerY = (clientY: number) => {
    const el = railRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const minY = 44;
    const maxY = Math.max(minY, rect.height - 44);
    const localY = Math.max(minY, Math.min(maxY, clientY - rect.top));
    setPointerY(localY);
  };

  const handleMouseEnter = (e: React.MouseEvent<HTMLButtonElement>) => {
    setIsHovered(true);
    updatePointerY(e.clientY);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLButtonElement>) => {
    updatePointerY(e.clientY);
    if (dragStartXRef.current !== null && !draggedActionTakenRef.current) {
      const dx = e.clientX - dragStartXRef.current;
      if (!isCollapsed && dx <= -24) {
        draggedActionTakenRef.current = true;
        onToggle();
      } else if (isCollapsed && dx >= 24) {
        draggedActionTakenRef.current = true;
        onToggle();
      }
    }
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    dragStartXRef.current = e.clientX;
    draggedActionTakenRef.current = false;
  };

  const handleMouseUp = () => {
    dragStartXRef.current = null;
  };

  const handleMouseLeave = () => {
    setIsHovered(false);
    dragStartXRef.current = null;
    draggedActionTakenRef.current = false;
  };

  const handleClick = () => {
    if (draggedActionTakenRef.current) {
      draggedActionTakenRef.current = false;
      return;
    }
    onToggle();
  };

  const label = isCollapsed ? 'Abrir barra lateral' : 'Ocultar barra lateral';

  return (
    <button
      ref={railRef}
      type="button"
      data-no-drag-scroll="true"
      onClick={handleClick}
      onMouseEnter={handleMouseEnter}
      onMouseMove={handleMouseMove}
      onMouseDown={handleMouseDown}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseLeave}
      aria-label={label}
      title={label}
      className={`hidden lg:flex print:hidden fixed bottom-0 z-50 items-center justify-center focus:outline-none group transition-[left,top,transform,width] duration-200 ease-out select-none ${
        isCollapsed
          ? 'top-14 left-0 w-3.5 cursor-e-resize'
          : 'top-0 left-64 -translate-x-1/2 w-4 cursor-w-resize'
      }`}
    >
      {/* Full-height interactive highlight line */}
      <span
        aria-hidden="true"
        className={`h-full transition-all duration-150 ${
          isHovered
            ? `w-[3px] opacity-100 ${ACCENT_RAIL_CLASSES[accent]}`
            : isCollapsed
            ? 'w-[2px] opacity-40 bg-zinc-400/60 group-focus-visible:opacity-100'
            : 'w-[1px] opacity-0 group-focus-visible:opacity-100 bg-white/30'
        }`}
      />

      {/* Dynamic cursor-tracking pill handle + suggestion */}
      <span
        aria-hidden="true"
        style={
          pointerY !== null
            ? { top: `${pointerY}px`, transform: 'translateY(-50%)' }
            : { top: '50%', transform: 'translateY(-50%)' }
        }
        className={`pointer-events-none absolute flex items-center gap-1.5 rounded-full bg-[#141820]/95 text-white border border-white/15 shadow-lg backdrop-blur-xs px-2 py-1.5 text-[11px] font-semibold whitespace-nowrap transition-opacity duration-150 ${
          isCollapsed ? 'left-2.5' : 'left-3'
        } ${
          isHovered
            ? 'opacity-100'
            : 'opacity-0 group-focus-visible:opacity-100'
        }`}
      >
        {isCollapsed ? (
          <>
            <ChevronRight className={`w-3.5 h-3.5 shrink-0 ${ACCENT_ICON_CLASSES[accent]}`} />
            <span className="pr-0.5">Abrir barra</span>
          </>
        ) : (
          <>
            <ChevronLeft className={`w-3.5 h-3.5 shrink-0 ${ACCENT_ICON_CLASSES[accent]}`} />
            <span className="pr-0.5">Ocultar barra</span>
          </>
        )}
      </span>
    </button>
  );
};
