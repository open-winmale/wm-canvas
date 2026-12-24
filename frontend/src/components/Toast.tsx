import React, { createContext, useCallback, useContext, useState } from 'react';

interface ToastItem {
  id: number;
  message: string;
  type: 'info' | 'success' | 'error';
  actionLabel?: string;
  onAction?: () => void;
  duration?: number;
}

interface ToastApi {
  toast: (message: string, opts?: Partial<Omit<ToastItem, 'id' | 'message'>>) => void;
}

const ToastCtx = createContext<ToastApi>({ toast: () => {} });

export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const remove = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback((message: string, opts: Partial<Omit<ToastItem, 'id' | 'message'>> = {}) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    const duration = opts.duration ?? (opts.actionLabel ? 6500 : 3600);
    setItems((prev) => [...prev.slice(-4), { id, message, type: opts.type || 'info', ...opts, duration }]);
    if (duration > 0) window.setTimeout(() => remove(id), duration);
  }, [remove]);

  return (
    <ToastCtx.Provider value={{ toast: push }}>
      {children}
      <div className="fixed bottom-20 right-5 z-[100] flex flex-col gap-2 max-w-sm pointer-events-none">
        {items.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto rounded-xl px-4 py-3 text-[13px] shadow-xl border backdrop-blur flex items-start justify-between gap-3 ${
              t.type === 'error'
                ? 'bg-red-50/95 border-red-200 text-red-800'
                : t.type === 'success'
                  ? 'bg-emerald-50/95 border-emerald-200 text-emerald-900'
                  : 'bg-neutral-900/95 border-neutral-700 text-white'
            }`}
          >
            <span className="leading-snug">{t.message}</span>
            <div className="flex items-center gap-2 shrink-0">
              {t.actionLabel && (
                <button
                  type="button"
                  className="font-semibold underline underline-offset-2 hover:opacity-80 cursor-pointer"
                  onClick={() => { t.onAction?.(); remove(t.id); }}
                >
                  {t.actionLabel}
                </button>
              )}
              <button type="button" className="opacity-60 hover:opacity-100 cursor-pointer" onClick={() => remove(t.id)} aria-label="关闭提示">
                ×
              </button>
            </div>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
