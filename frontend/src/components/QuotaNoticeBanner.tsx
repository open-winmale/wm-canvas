import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ExternalLink, X } from 'lucide-react';
import { useUi } from '../context/UiContext';
import { QuotaNoticeInfo, QuotaNoticeItem, WM_SHARE_APPLY_KEY_URL, selectQuotaNotice } from '../lib/quotaNotice';

export function useActiveQuotaNotice(): QuotaNoticeInfo | null {
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<QuotaNoticeInfo | null>(null);

  useEffect(() => {
    const collect = () => {
      const queries = queryClient.getQueryCache().findAll({ queryKey: ['wm-port-query'] });
      const items: QuotaNoticeItem[] = [];
      for (const q of queries) {
        const err: any = q.state.error;
        if (!err) continue;
        const spec: any = (q.queryKey as any)[1] || {};
        items.push({
          code: err.code || err.detail?.code,
          sourceType: spec.sourceType || 'wmshare',
          errorUpdatedAt: q.state.errorUpdatedAt,
        });
      }
      const next = selectQuotaNotice(items);
      setNotice((prev) => (prev?.signature === next?.signature ? prev : next));
    };
    collect();
    const unsub = queryClient.getQueryCache().subscribe(collect);
    return unsub;
  }, [queryClient]);

  return notice;
}

export function QuotaNoticeBanner({ notice }: { notice: QuotaNoticeInfo | null }) {
  const { openSettings } = useUi();
  const [dismissedSig, setDismissedSig] = useState<string | null>(null);

  useEffect(() => {
    if (!notice) setDismissedSig(null);
  }, [notice]);

  if (!notice || notice.signature === dismissedSig) return null;

  return (
    <div
      role="alert"
      data-testid="quota-notice-banner"
      className="bg-amber-50/95 border-b border-amber-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-950 shadow-sm shrink-0"
    >
      <div className="flex items-start sm:items-center gap-2.5 min-w-0">
        <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5 sm:mt-0" />
        <div className="leading-relaxed">
          <span className="font-semibold mr-2">{notice.headline}</span>
          <span className="text-amber-900/85">{notice.description}</span>
          {notice.count > 1 && (
            <span className="ml-2 text-[11px] text-amber-700/80">（{notice.count} 个数据查询受影响）</span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0 ml-auto">
        <a
          href={WM_SHARE_APPLY_KEY_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="quota-banner-apply-link"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-900 text-white font-medium hover:bg-neutral-800 transition-colors"
        >
          获取 wmshare API KEY <ExternalLink size={11} className="opacity-80" />
        </a>
        <button
          type="button"
          onClick={() => openSettings('wmshare')}
          data-testid="quota-banner-config-btn"
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-amber-300 bg-white text-amber-900 font-medium hover:bg-amber-100 cursor-pointer transition-colors"
        >
          去设置填入凭证
        </button>
        <button
          type="button"
          onClick={() => setDismissedSig(notice.signature)}
          aria-label="关闭额度提示"
          title="关闭提示"
          data-testid="quota-banner-dismiss"
          className="p-1 rounded-md text-amber-700 hover:bg-amber-100 cursor-pointer"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
