import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { apiPost } from '../api/client';
import { computeEffectiveParams, resolveQueryForPlacement, staticToEnvelope } from '../lib/bindings';
import { stableStringify } from '../lib/hash';
import type { BindingConfig, CardDef, DataEnvelope, QuerySpec } from '../types/domain';

interface PortTask {
  port: string;
  kind: 'query' | 'static' | 'none';
  envelope?: DataEnvelope;
  spec?: QuerySpec;
  refreshMs?: number;
}

export function usePortData(
  card: Pick<CardDef, 'bindings' | 'params' | 'manifest'>,
  pageId: string,
  pageContext: Record<string, any>,
  enabled: boolean,
) {
  const queryClient = useQueryClient();
  const [manualRefreshing, setManualRefreshing] = useState(false);

  const { effectiveParams, tasks } = useMemo(() => {
    const ep = computeEffectiveParams(card, pageContext).params;
    const bindings: Record<string, BindingConfig> = card.bindings || {};
    const ts: PortTask[] = Object.entries(bindings).map(([port, b]) => {
      if (!b || b.type === 'unbound') return { port, kind: 'none' };
      if (b.type === 'static') return { port, kind: 'static', envelope: staticToEnvelope(b.value) };
      if (b.type === 'context') return { port, kind: 'static', envelope: staticToEnvelope(pageContext[b.key] ?? null, 'context') };
      if (b.type === 'query') {
        const spec = resolveQueryForPlacement(b.query, ep, pageContext);
        return { port, kind: 'query', spec, refreshMs: (b.refreshIntervalSec || 0) * 1000 };
      }
      return { port, kind: 'none' };
    });
    return { effectiveParams: ep, tasks: ts };
  }, [card, pageContext]);

  const queryTasks = useMemo(() => tasks.filter((t) => t.kind === 'query'), [tasks]);

  const results = useQueries({
    queries: queryTasks.map((t) => {
      const interval: number | false = t.refreshMs && t.refreshMs > 0 ? t.refreshMs : false;
      return {
        queryKey: ['wm-port-query', t.spec] as const,
        queryFn: ({ signal }: { signal: AbortSignal }) => apiPost<DataEnvelope>('/api/data/query', { query: t.spec }, signal),
        enabled,
        staleTime: 10_000,
        refetchInterval: interval,
        refetchIntervalInBackground: false,
        retry: 1,
        retryDelay: 1500,
      };
    }),
  });

  const { data, errors } = useMemo(() => {
    const d: Record<string, DataEnvelope | undefined> = {};
    const errs: Record<string, { message: string; hint?: string; retryable?: boolean }> = {};
    for (const t of tasks) {
      if (t.kind !== 'query') {
        d[t.port] = t.envelope;
        continue;
      }
      const idx = queryTasks.indexOf(t);
      const qr = results[idx];
      if (qr?.data) d[t.port] = qr.data;
      if (qr?.error) {
        const err: any = qr.error;
        errs[t.port] = { message: err.message || '请求失败', hint: err.hint, retryable: true };
      }
    }
    return { data: d, errors: errs };
  }, [tasks, queryTasks, results]);

  const refetchAll = useCallback(async (forceRefresh = true) => {
    if (!enabled || !queryTasks.length) return;
    setManualRefreshing(true);
    try {
      await Promise.all(
        queryTasks.map((t) =>
          queryClient.fetchQuery({
            queryKey: ['wm-port-query', t.spec],
            queryFn: () => apiPost<DataEnvelope>('/api/data/query', { query: t.spec, forceRefresh }),
            staleTime: 0,
          }),
        ),
      );
    } finally {
      setManualRefreshing(false);
    }
  }, [enabled, queryTasks, queryClient]);

  useEffect(() => {
    if (!enabled) return;
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as { pageId?: string } | undefined;
      if (!detail?.pageId || detail.pageId === pageId) refetchAll(true).catch(() => {});
    };
    window.addEventListener('wm:refresh-board', handler);
    return () => window.removeEventListener('wm:refresh-board', handler);
  }, [enabled, refetchAll, pageId]);

  const isFetching = results.some((r) => r.isFetching) || manualRefreshing;
  return { data, errors, effectiveParams, refetchAll, isFetching };
}
