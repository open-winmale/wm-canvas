import type { DataEnvelope, QuerySpec } from '../types/domain';

export function isContextRef(v: unknown): v is { $context: string } {
  return !!v && typeof v === 'object' && '$context' in (v as any) && Object.keys(v as any).length === 1;
}

export function isParamRef(v: unknown): v is { $param: string } {
  return !!v && typeof v === 'object' && '$param' in (v as any) && Object.keys(v as any).length === 1;
}

export function resolveRefs(node: any, params: Record<string, any>, context: Record<string, any>): any {
  if (node === null || typeof node !== 'object') return node;
  if (isParamRef(node)) return params[node.$param];
  if (isContextRef(node)) return context[node.$context];
  if (Array.isArray(node)) return node.map((x) => resolveRefs(x, params, context));
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(node)) {
    const rv = resolveRefs(v, params, context);
    if (rv !== undefined) out[k] = rv;
  }
  return out;
}

export interface EffectiveParamsResult {
  params: Record<string, any>;
  sources: Record<string, string>;
}

/**
 * 每张卡片只持有一份 params（值可以是字面量或 { $context: 'name' } 引用）。
 * 未设置的键回退到 paramsSchema.default。
 */
export function computeEffectiveParams(
  card: { params: Record<string, any>; manifest?: { paramsSchema?: Record<string, { default?: any }> } },
  pageContext: Record<string, any>,
): EffectiveParamsResult {
  const schema = card.manifest?.paramsSchema || {};
  const params: Record<string, any> = {};
  const sources: Record<string, string> = {};
  const keys = new Set([...Object.keys(schema), ...Object.keys(card.params || {})]);

  for (const key of keys) {
    if (schema[key] && 'default' in schema[key]) {
      params[key] = schema[key].default;
      sources[key] = '默认值';
    }
  }

  for (const [k, v] of Object.entries(card.params || {})) {
    if (isContextRef(v)) {
      const cv = pageContext[v.$context];
      if (cv !== undefined) {
        params[k] = cv;
        sources[k] = `页面变量 ${v.$context}`;
      }
    } else if (v !== undefined) {
      params[k] = v;
      sources[k] = '已自定义';
    }
  }

  return { params, sources };
}

export function resolveQueryForPlacement(
  query: QuerySpec,
  params: Record<string, any>,
  context: Record<string, any>,
): QuerySpec {
  return {
    ...query,
    args: resolveRefs(query.args || {}, params, context),
    transforms: query.transforms || [],
  };
}

export function staticToEnvelope(value: any, sourceLabel = 'static'): DataEnvelope {
  if (Array.isArray(value)) {
    const rows = value.map((r) => (r && typeof r === 'object' && !Array.isArray(r) ? r : { value: r }));
    return {
      shape: 'table',
      rows,
      columns: inferClientColumns(rows),
      value,
      meta: { sourceType: sourceLabel, fetchedAt: new Date().toISOString(), cached: true },
    };
  }
  if (value && typeof value === 'object') {
    return {
      shape: 'object',
      rows: [value],
      columns: inferClientColumns([value]),
      value,
      meta: { sourceType: sourceLabel, fetchedAt: new Date().toISOString(), cached: true },
    };
  }
  return {
    shape: 'scalar',
    rows: [{ value }],
    columns: [{ key: 'value', label: 'value', type: typeof value === 'number' ? 'number' : 'string' }],
    value,
    meta: { sourceType: sourceLabel, fetchedAt: new Date().toISOString(), cached: true },
  };
}

function inferClientColumns(rows: Record<string, any>[]) {
  const keys: string[] = [];
  for (const r of rows.slice(0, 50)) {
    for (const k of Object.keys(r || {})) if (!keys.includes(k)) keys.push(k);
  }
  return keys.map((k) => {
    const sample = rows.find((r) => r[k] !== null && r[k] !== undefined)?.[k];
    return {
      key: k,
      label: k,
      type: typeof sample === 'number' ? 'number' : typeof sample === 'boolean' ? 'boolean' : 'string',
    };
  });
}

const normalizedEnvelopeCache = new WeakMap<object, DataEnvelope>();

function isPlainRow(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function normalizeEnvelopeRefs<T>(env: T): T {
  if (!env || typeof env !== 'object') return env;
  const cached = normalizedEnvelopeCache.get(env as object);
  if (cached) return cached as T;

  let next = env as unknown as DataEnvelope;
  const e: any = env;
  if (e.shape === 'table' && Array.isArray(e.rows) && Array.isArray(e.value) && e.rows !== e.value && e.rows.length === e.value.length) {
    const sameRow = (i: number) => {
      if (i < 0) return true;
      const a = e.rows[i], b = e.value[i];
      if (!isPlainRow(a) || !isPlainRow(b)) return false;
      return JSON.stringify(a) === JSON.stringify(b);
    };
    const len = e.rows.length;
    const indices = Array.from(new Set([0, Math.floor((len - 1) / 2), len - 1]));
    if (indices.every(sameRow)) {
      next = { ...e, value: e.rows } as DataEnvelope;
    }
  }
  normalizedEnvelopeCache.set(env as object, next);
  return next as unknown as T;
}

export function resolveRefreshStaleMs(refreshIntervalSec?: number | null, cacheTtlSec?: number | null): number {
  if (refreshIntervalSec != null && Number.isFinite(Number(refreshIntervalSec)) && Number(refreshIntervalSec) > 0) {
    return Number(refreshIntervalSec) * 1000;
  }
  if (cacheTtlSec != null && Number.isFinite(Number(cacheTtlSec)) && Number(cacheTtlSec) >= 0) {
    return Number(cacheTtlSec) * 1000;
  }
  return Infinity;
}

export function resolveRpcStaleMs(cacheTtlSec?: number | null, forceRefresh?: boolean): number {
  if (forceRefresh) return 0;
  if (cacheTtlSec != null && Number.isFinite(Number(cacheTtlSec)) && Number(cacheTtlSec) >= 0) {
    return Number(cacheTtlSec) * 1000;
  }
  return 0;
}

export function stripQueryControlFields(spec: QuerySpec): QuerySpec {
  const copy: QuerySpec & { forceRefresh?: unknown } = { ...spec };
  delete copy.cacheTtlSec;
  delete copy.forceRefresh;
  return copy;
}

export function isTargetCardRefresh(
  detail: { cardId?: string; fromModal?: boolean } | undefined,
  cardId: string,
  inModal: boolean,
): boolean {
  return !!detail?.cardId && detail.cardId === cardId && !!detail.fromModal === !!inModal;
}
