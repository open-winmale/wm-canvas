import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { apiPost } from '../api/client';
import { computeEffectiveParams, normalizeEnvelopeRefs, resolveQueryForPlacement, resolveRefreshStaleMs, staticToEnvelope, stripQueryControlFields } from '../lib/bindings';
import type { BindingConfig, CardDef, DataEnvelope, QuerySpec } from '../types/domain';

interface PortTask {
  port: string;
  kind: 'query' | 'static' | 'none';
  envelope?: DataEnvelope;
  spec?: QuerySpec;
  refreshMs?: number;
  staleMs?: number;
}

function sameRecordRefs(a: Record<string, any>, b: Record<string, any>): boolean {
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!(k in b) || a[k] !== b[k]) return false;
  }
  return true;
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
        const refreshMs = (b.refreshIntervalSec || 0) * 1000;
        const staleMs = resolveRefreshStaleMs(b.refreshIntervalSec, spec.cacheTtlSec);
        return { port, kind: 'query', spec, refreshMs, staleMs };
      }
      return { port, kind: 'none' };
    });
    return { effectiveParams: ep, tasks: ts };
  }, [card, pageContext]);

  const queryTasks = useMemo(
    () => tasks.filter((t): t is PortTask & { kind: 'query'; spec: QuerySpec } => t.kind === 'query'),
    [tasks],
  );

  const results = useQueries({
    queries: queryTasks.map((t) => {
      const interval: number | false = t.refreshMs && t.refreshMs > 0 ? t.refreshMs : false;
      return {
        queryKey: ['wm-port-query', stripQueryControlFields(t.spec)] as const,
        queryFn: ({ signal }: { signal: AbortSignal }) => apiPost<DataEnvelope>('/api/data/query', { query: t.spec }, signal),
        enabled,
        staleTime: t.staleMs ?? Infinity,
        refetchInterval: interval,
        refetchIntervalInBackground: false,
        retry: (failureCount: number, error: unknown) => (error as any)?.retryable !== false && failureCount < 1,
        retryDelay: 1500,
      };
    }),
  });

  // useQueries 每次渲染返回新数组，这里按内部引用做浅比较以保持 data/errors 对象引用稳定
  const nextData: Record<string, DataEnvelope | undefined> = {};
  const nextErrors: Record<string, { message: string; code?: string; hint?: string; retryable?: boolean }> = {};
  let qi = 0;
  for (const t of tasks) {
    if (t.kind !== 'query') {
      nextData[t.port] = normalizeEnvelopeRefs(t.envelope);
      continue;
    }
    const qr: any = results[qi++];
    if (qr?.data) nextData[t.port] = normalizeEnvelopeRefs(qr.data);
    if (qr?.error) {
      const err: any = qr.error;
      nextErrors[t.port] = {
        message: err.message || '请求失败',
        code: err.code,
        hint: err.hint,
        retryable: err.retryable !== false,
      };
    }
  }
  const dataRef = useRef(nextData);
  if (!sameRecordRefs(dataRef.current, nextData)) dataRef.current = nextData;
  const errRef = useRef(nextErrors);
  if (!sameRecordRefs(errRef.current, nextErrors)) errRef.current = nextErrors;
  const data = dataRef.current;
  const errors = errRef.current;

  // 轻量版本签名：只拼接查询时间戳/错误时间戳与拉取状态，避免序列化大数据内容
  const staticStampRef = useRef<{ tasks: PortTask[]; seq: number }>({ tasks, seq: 0 });
  if (staticStampRef.current.tasks !== tasks) {
    staticStampRef.current = { tasks, seq: staticStampRef.current.seq + 1 };
  }
  const versionParts: string[] = [String(staticStampRef.current.seq), String(manualRefreshing ? 1 : 0)];
  for (let i = 0; i < results.length; i++) {
    const r: any = results[i];
    versionParts.push(`${r?.dataUpdatedAt || 0}_${r?.errorUpdatedAt || 0}_${r?.isFetching ? 1 : 0}`);
  }
  const versionKey = versionParts.join('|');

  const refetchAll = useCallback(async (forceRefresh = true) => {
    if (!enabled || !queryTasks.length) return;
    setManualRefreshing(true);
    try {
      await Promise.all(
        queryTasks.map((t) =>
          queryClient.fetchQuery({
            queryKey: ['wm-port-query', stripQueryControlFields(t.spec)],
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
  return { data, errors, effectiveParams, refetchAll, isFetching, versionKey };
}
