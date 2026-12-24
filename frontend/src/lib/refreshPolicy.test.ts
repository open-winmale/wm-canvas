import { describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { isTargetCardRefresh, resolveRefreshStaleMs, resolveRpcStaleMs, stripQueryControlFields } from './bindings';

describe('卡片自己控制数据新鲜度策略', () => {
  it('端口刷新周期优先；未配刷新周期时看卡片 cacheTtlSec；都没有则不自动过期（Infinity）', () => {
    expect(resolveRefreshStaleMs(300, null)).toBe(300_000);
    expect(resolveRefreshStaleMs(60, 999)).toBe(60_000);
    expect(resolveRefreshStaleMs(0, 45)).toBe(45_000);
    expect(resolveRefreshStaleMs(null, undefined)).toBe(Infinity);
  });

  it('WmWidget.query 默认不强加缓存窗口（0），支持卡片传 cacheTtlSec 与 forceRefresh', () => {
    expect(resolveRpcStaleMs(undefined, false)).toBe(0);
    expect(resolveRpcStaleMs(20, false)).toBe(20_000);
    expect(resolveRpcStaleMs(20, true)).toBe(0);
  });

  it('TanStack fetchQuery 在 staleTime: 0 下仍合并并发在途请求，手动刷新语义不被吞掉', async () => {
    const qc = new QueryClient();
    const key = ['wm-port-query', { operation: 'test.dedup', args: { a: 1 } }] as const;
    let calls = 0;
    const queryFn = vi.fn(async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { seq: calls };
    });

    // staleTime: 0 时并发 3 个相同 key 请求仍共享同一个在途 Promise，只打一次 queryFn
    const [r1, r2, r3] = await Promise.all([
      qc.fetchQuery({ queryKey: key, staleTime: 0, queryFn }),
      qc.fetchQuery({ queryKey: key, staleTime: 0, queryFn }),
      qc.fetchQuery({ queryKey: key, staleTime: 0, queryFn }),
    ]);
    expect(calls).toBe(1);
    expect(r1.seq).toBe(1);
    expect(r2.seq).toBe(1);
    expect(r3.seq).toBe(1);

    // staleTime: 0 下非并发再次查询会重新拉取（手动强制刷新不被旧缓存挡住）
    await qc.fetchQuery({ queryKey: key, staleTime: 0, queryFn });
    expect(calls).toBe(2);

    // 若卡片显式传了 cacheTtlSec 对应的新鲜期，则窗口内复用缓存不重复拉
    const key2 = ['wm-port-query', { operation: 'test.cached', args: { a: 1 } }] as const;
    let c2 = 0;
    const fn2 = vi.fn(async () => ++c2);
    await qc.fetchQuery({ queryKey: key2, staleTime: 30_000, queryFn: fn2 });
    await qc.fetchQuery({ queryKey: key2, staleTime: 30_000, queryFn: fn2 });
    expect(c2).toBe(1);
  });

  it('stripQueryControlFields 剥掉 forceRefresh/cacheTtlSec，RPC 与端口查询共用同一缓存桶', async () => {
    const base = { sourceType: 'wmshare', mode: 'api', operation: 'kline.bars', args: { symbol: '600519' }, transforms: [] };
    const portSpec = { ...base, cacheTtlSec: 60 };
    const rpcSpec = stripQueryControlFields({ ...base, cacheTtlSec: 10, forceRefresh: true } as any);
    expect('cacheTtlSec' in rpcSpec).toBe(false);
    expect('forceRefresh' in rpcSpec).toBe(false);
    expect(rpcSpec.operation).toBe('kline.bars');
    expect(rpcSpec.args).toEqual({ symbol: '600519' });

    // 端口与 RPC 缓存键一致：RPC 强制刷新写回的就是端口同一条缓存
    const qc = new QueryClient();
    const portKey = ['wm-port-query', stripQueryControlFields(portSpec)];
    const rpcKey = ['wm-port-query', rpcSpec];
    qc.setQueryData(portKey, { rows: [{ close: 10 }] });
    expect(qc.getQueryData(rpcKey)).toEqual({ rows: [{ close: 10 }] });

    await qc.fetchQuery({
      queryKey: rpcKey,
      staleTime: 0,
      queryFn: async () => ({ rows: [{ close: 11 }] }),
    });
    expect(qc.getQueryData(portKey)).toEqual({ rows: [{ close: 11 }] });
  });

  it('isTargetCardRefresh 区分画布菜单与放大弹窗菜单，一次点击只有一个实例响应', () => {
    expect(isTargetCardRefresh({ cardId: 'c1', fromModal: false }, 'c1', false)).toBe(true);
    expect(isTargetCardRefresh({ cardId: 'c1', fromModal: false }, 'c1', true)).toBe(false);
    expect(isTargetCardRefresh({ cardId: 'c1', fromModal: true }, 'c1', true)).toBe(true);
    expect(isTargetCardRefresh({ cardId: 'c1', fromModal: true }, 'c1', false)).toBe(false);
    expect(isTargetCardRefresh({ cardId: 'c2', fromModal: false }, 'c1', false)).toBe(false);
    expect(isTargetCardRefresh(undefined, 'c1', false)).toBe(false);
  });
});
