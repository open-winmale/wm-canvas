export const WM_SHARE_QUOTA_NOTICE_CODES = new Set([
  'public_pool_quota_exhausted',
  'public_pool_rate_limited',
  'public_pool_blocked',
  'public_pool_unavailable',
  'public_pool_denied',
  'quota_exhausted',
]);

export const WM_SHARE_APPLY_KEY_URL = 'https://open.winmale.com/sdk-api';

export interface QuotaNoticeItem {
  code?: string | null;
  sourceType?: string | null;
  errorUpdatedAt?: number;
}

export interface QuotaNoticeInfo {
  code: string;
  kind: 'public_pool' | 'credentials';
  headline: string;
  description: string;
  signature: string;
  count: number;
}

const META: Record<string, { kind: 'public_pool' | 'credentials'; headline: string; description: string }> = {
  public_pool_quota_exhausted: {
    kind: 'public_pool',
    headline: '匿名公共池免费试用额度已用完',
    description: '公共池额度由全体用户共享，重试无法恢复。免费申请专属 API Key 填入后，卡片会自动重新拉取数据。',
  },
  public_pool_rate_limited: {
    kind: 'public_pool',
    headline: '本网络的公共池请求频次已达上限',
    description: '部分卡片暂时无法更新数据。可稍后重试，或配置专属 API Key 获得独立额度。',
  },
  public_pool_blocked: {
    kind: 'public_pool',
    headline: '当前网络已被限制使用匿名公共池',
    description: '配置专属 Client ID 与 API Key 后不受公共池访问限制，保存后卡片会自动恢复。',
  },
  public_pool_unavailable: {
    kind: 'public_pool',
    headline: '匿名公共池暂时暂停服务',
    description: '可稍后重试，或配置专属 API Key 立即避开公共池限制。',
  },
  public_pool_denied: {
    kind: 'public_pool',
    headline: '匿名公共池访问被拒绝',
    description: '建议配置专属凭证稳定获取行情数据，配置保存后卡片会自动恢复。',
  },
  quota_exhausted: {
    kind: 'credentials',
    headline: '当前专属凭证配额已耗尽',
    description: '专属额度（如周额度或当日上限）已用完，可更换默认应用凭证或前往开放平台升级额度。',
  },
};

export function selectQuotaNotice(items: QuotaNoticeItem[]): QuotaNoticeInfo | null {
  const matched = items.filter((it) =>
    it.code && WM_SHARE_QUOTA_NOTICE_CODES.has(it.code) && (!it.sourceType || it.sourceType === 'wmshare'),
  );
  if (!matched.length) return null;

  matched.sort((a, b) => (b.errorUpdatedAt || 0) - (a.errorUpdatedAt || 0));
  const primary = matched[0];
  const meta = META[primary.code!] || META.public_pool_denied;
  const sigParts = matched.map((m) => `${m.code}:${m.errorUpdatedAt || 0}`).sort();

  return {
    code: primary.code!,
    kind: meta.kind,
    headline: meta.headline,
    description: meta.description,
    signature: `${primary.code}|${sigParts.join(',')}`,
    count: matched.length,
  };
}
