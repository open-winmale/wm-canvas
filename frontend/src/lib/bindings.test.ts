import { describe, expect, it } from 'vitest';
import { computeEffectiveParams, normalizeEnvelopeRefs, resolveQueryForPlacement, staticToEnvelope } from './bindings';
import { placementsToLayout, layoutToPlacements } from './layout';
import { hashString, stableStringify } from './hash';
import type { Placement } from '../types/domain';

describe('单卡片独立参数与绑定解析', () => {
  it('卡片 params 覆盖 schema 默认值，$context 引用取页面变量并在缺失时回退默认', () => {
    const base = { params: { symbol: '00700', n: 150 }, manifest: { paramsSchema: { symbol: { default: '000001' }, n: { default: 60 }, days: { default: 20 } } } };
    expect(computeEffectiveParams(base, {}).params).toEqual({ symbol: '00700', n: 150, days: 20 });

    const ctxCard = { params: { symbol: { $context: 'symbol' } }, manifest: { paramsSchema: { symbol: { default: '000001' } } } };
    expect(computeEffectiveParams(ctxCard, { symbol: '601398' }).params.symbol).toBe('601398');
    expect(computeEffectiveParams(ctxCard, {}).params.symbol).toBe('000001');
  });

  it('QuerySpec args 解析 $param 并剔除 undefined', () => {
    const spec = resolveQueryForPlacement(
      { sourceType: 'wmshare', operation: 'kline.bars', args: { symbol: { $param: 'symbol' }, adj: { $param: 'missing' }, n: 100 } },
      { symbol: '00700' },
      {},
    );
    expect(spec.args).toEqual({ symbol: '00700', n: 100 });
  });

  it('normalizeEnvelopeRefs 让 table 的 value 与 rows 共享同一引用并保持结果引用稳定', () => {
    const rows = [{ a: 1, b: 'x' }, { a: 2, b: 'y' }];
    const env: any = { shape: 'table', rows: rows.map((r) => ({ ...r })), value: rows.map((r) => ({ ...r })), columns: [], meta: {} };
    const norm = normalizeEnvelopeRefs(env) as any;
    expect(norm.value).toBe(norm.rows);
    expect(norm.rows).toEqual(rows);
    // 幂等且缓存引用：同一输入多次调用返回同一对象引用
    expect(normalizeEnvelopeRefs(env)).toBe(norm);
    expect(normalizeEnvelopeRefs(norm)).toBe(norm);
    // 非字典行（value 是原始标量）不会被错误合并
    const prim: any = { shape: 'table', rows: [{ value: 1 }, { value: 2 }], value: [1, 2] };
    expect(normalizeEnvelopeRefs(prim)).toBe(prim);
  });

  it('staticToEnvelope 支持数组、对象与标量且保留完整字段', () => {
    const arr = staticToEnvelope([{ a: 1, b: 2 }, { a: 3, b: 4 }]);
    expect(arr.shape).toBe('table');
    expect(arr.rows).toHaveLength(2);
    expect(arr.rows?.[0].b).toBe(2);
    expect(staticToEnvelope(42).value).toBe(42);
  });

  it('网格 key 使用 placement.id，不同位置互相独立', () => {
    const items: Placement[] = [
      { id: 'p1', pageId: 'pg', cardId: 'c1', x: 0, y: 0, w: 6, h: 6, locked: false },
      { id: 'p2', pageId: 'pg', cardId: 'c2', x: 6, y: 0, w: 6, h: 6, locked: false },
    ];
    const l = placementsToLayout(items);
    expect(l.map((x) => x.i)).toEqual(['p1', 'p2']);
    const copy = l.map((x) => ({ ...x }));
    copy[0].x = 3;
    expect(layoutToPlacements(items, copy)[0].x).toBe(3);
    expect(layoutToPlacements(items, copy)[1].x).toBe(6);
  });

  it('稳定序列化与哈希', () => {
    expect(stableStringify({ b: 1, a: 2 })).toBe(stableStringify({ a: 2, b: 1 }));
    expect(hashString('abc')).not.toBe(hashString('abd'));
  });
});
