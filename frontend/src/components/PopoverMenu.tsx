import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { computeMenuPosition } from '../lib/popoverPosition';

interface Props {
  open: boolean;
  onClose: () => void;
  anchorRect?: { top: number; left: number; bottom: number; right: number } | null;
  children: React.ReactNode;
  className?: string;
  align?: 'left' | 'right';
  width?: number;
}

export function PopoverMenu({ open, onClose, anchorRect, children, className = '', align = 'right', width = 232 }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; ready: boolean }>({ top: 0, left: 0, ready: false });

  useLayoutEffect(() => {
    if (!open || !anchorRect) {
      setPos((prev) => (prev.ready ? { top: 0, left: 0, ready: false } : prev));
      return;
    }
    const computePos = () => {
      const menuEl = ref.current;
      const menuH = menuEl ? menuEl.offsetHeight : 220;
      const { top, left } = computeMenuPosition(anchorRect, menuH, width, window.innerWidth, window.innerHeight, align);
      setPos((prev) => (prev.ready && prev.top === top && prev.left === left ? prev : { top, left, ready: true }));
    };
    computePos();
    const menuEl = ref.current;
    let ro: ResizeObserver | null = null;
    if (menuEl && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(computePos);
      ro.observe(menuEl);
    }
    return () => { ro?.disconnect(); };
  }, [open, anchorRect, align, width]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && typeof target.closest === 'function' && target.closest('[data-popover-ignore]')) return;
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const onScrollOrResize = (e: Event) => {
      if (e.type === 'scroll' && e.target && ref.current && ref.current.contains(e.target as Node)) return;
      onClose();
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [open, onClose]);

  if (!open || !anchorRect) return null;

  return createPortal(
    <div
      ref={ref}
      data-no-drag
      role="menu"
      style={{
        position: 'fixed',
        top: pos.top,
        left: pos.left,
        width,
        zIndex: 95,
        visibility: pos.ready ? 'visible' : 'hidden',
        maxHeight: 'calc(100vh - 16px)',
      }}
      className={`rounded-xl bg-white shadow-2xl border border-neutral-200/90 py-1.5 text-[13px] text-neutral-800 overflow-y-auto overflow-x-hidden ${className}`}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  );
}

export function MenuItem({
  onClick,
  children,
  danger = false,
  disabled = false,
}: {
  onClick: () => void;
  children: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={`w-full text-left px-3.5 py-2 cursor-pointer flex items-center gap-2.5 disabled:opacity-40 ${
        danger ? 'text-red-600 hover:bg-red-50' : 'text-neutral-700 hover:bg-neutral-100'
      }`}
    >
      {children}
    </button>
  );
}
