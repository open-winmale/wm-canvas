import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  width?: string;
  hideClose?: boolean;
  hideHeader?: boolean;
  bodyClassName?: string;
  panelClassName?: string;
}

let bodyLockCount = 0;
let savedOverflowBody = '';
let savedOverflowHtml = '';
let savedPaddingRight = '';

export function useBodyScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return;
    if (bodyLockCount === 0) {
      savedOverflowBody = document.body.style.overflow;
      savedOverflowHtml = document.documentElement.style.overflow;
      savedPaddingRight = document.body.style.paddingRight;
      const scrollbarW = window.innerWidth - document.documentElement.clientWidth;
      if (scrollbarW > 0) {
        const cur = parseFloat(window.getComputedStyle(document.body).paddingRight || '0') || 0;
        document.body.style.paddingRight = `${cur + scrollbarW}px`;
      }
      document.body.style.overflow = 'hidden';
      document.documentElement.style.overflow = 'hidden';
    }
    bodyLockCount += 1;
    return () => {
      bodyLockCount = Math.max(0, bodyLockCount - 1);
      if (bodyLockCount === 0) {
        document.body.style.overflow = savedOverflowBody;
        document.documentElement.style.overflow = savedOverflowHtml;
        document.body.style.paddingRight = savedPaddingRight;
      }
    };
  }, [locked]);
}

export function Modal({ open, onClose, title, children, width = 'max-w-lg', hideHeader = false, bodyClassName, panelClassName }: ModalProps) {
  useBodyScrollLock(open);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px] overscroll-none" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" className={`w-full ${width} max-h-[90vh] bg-white rounded-2xl shadow-2xl border border-neutral-200 flex flex-col overflow-hidden ${panelClassName || ''}`}>
        {!hideHeader && title && (
          <div className="px-6 py-4 border-b border-neutral-100 flex items-center justify-between">
            <h3 className="text-base font-semibold text-neutral-900">{title}</h3>
            <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-100 hover:text-neutral-800 cursor-pointer" aria-label="关闭弹窗">
              <X size={18} />
            </button>
          </div>
        )}
        <div className={bodyClassName || 'overflow-auto flex-1 min-h-0'}>{children}</div>
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmText = '确认',
  danger = false,
  loading = false,
  confirmTestId,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description: React.ReactNode;
  confirmText?: string;
  danger?: boolean;
  loading?: boolean;
  confirmTestId?: string;
}) {
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <div className="px-6 py-5 text-sm text-neutral-600 leading-relaxed">{description}</div>
      <div className="px-6 py-4 bg-neutral-50 border-t border-neutral-100 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="px-4 py-2 text-sm rounded-lg border border-neutral-200 bg-white hover:bg-neutral-100 cursor-pointer">
          取消
        </button>
        <button
          type="button"
          data-testid={confirmTestId}
          disabled={loading}
          onClick={onConfirm}
          className={`px-4 py-2 text-sm rounded-lg text-white cursor-pointer disabled:opacity-50 ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-neutral-900 hover:bg-neutral-800'}`}
        >
          {loading ? '处理中…' : confirmText}
        </button>
      </div>
    </Modal>
  );
}
