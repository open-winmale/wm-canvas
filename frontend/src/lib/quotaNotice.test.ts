import { describe, expect, it } from 'vitest';
import { WM_SHARE_APPLY_KEY_URL, selectQuotaNotice } from './quotaNotice';

describe('额度与公共池提示条判定', () => {
  it('公共池额度耗尽生成专属提示与签名', () => {
    const n = selectQuotaNotice([
      { code: 'public_pool_quota_exhausted', sourceType: 'wmshare', errorUpdatedAt: 100 },
      { code: 'public_pool_quota_exhausted', sourceType: 'wmshare', errorUpdatedAt: 200 },
    ]);
    expect(n).not.toBeNull();
    expect(n!.kind).toBe('public_pool');
    expect(n!.headline).toContain('公共池');
    expect(n!.count).toBe(2);
    expect(WM_SHARE_APPLY_KEY_URL).toBe('https://open.winmale.com/sdk-api');
  });

  it('忽略非 wmshare 数据源与非额度类错误', () => {
    expect(selectQuotaNotice([
      { code: 'public_pool_quota_exhausted', sourceType: 'http', errorUpdatedAt: 100 },
      { code: 'rate_limited', sourceType: 'wmshare', errorUpdatedAt: 100 },
      { code: 'timeout', sourceType: 'wmshare', errorUpdatedAt: 100 },
    ])).toBeNull();
    expect(selectQuotaNotice([])).toBeNull();
  });

  it('不同新错误或恢复后返回签名能区分去重状态', () => {
    const a = selectQuotaNotice([{ code: 'quota_exhausted', sourceType: 'wmshare', errorUpdatedAt: 100 }])!;
    const b = selectQuotaNotice([{ code: 'quota_exhausted', sourceType: 'wmshare', errorUpdatedAt: 150 }])!;
    expect(a.signature).not.toBe(b.signature);
    expect(a.kind).toBe('credentials');
    expect(selectQuotaNotice([])).toBeNull();
  });
});
