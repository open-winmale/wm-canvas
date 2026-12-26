export function stripBearerPrefix(raw: string): string {
  return (raw || '').trim().replace(/^bearer\s+/i, '').trim();
}

export interface CustomSecretRow {
  key: string;
  value: string;
}

export function buildSecretPayload(
  authType: string,
  opts: { tokenValue?: string; username?: string; password?: string; customRows?: CustomSecretRow[] },
): Record<string, string> {
  if (authType === 'bearer' || authType === 'api_key_header' || authType === 'api_key_query') {
    const v = stripBearerPrefix(opts.tokenValue || '');
    return v ? { token: v } : {};
  }
  if (authType === 'basic') {
    const out: Record<string, string> = {};
    if ((opts.username || '').trim()) out.username = (opts.username || '').trim();
    if (opts.password) out.password = opts.password;
    return out;
  }
  if (authType === 'template') {
    const out: Record<string, string> = {};
    for (const row of opts.customRows || []) {
      const k = row.key.trim();
      if (k && row.value.trim()) out[k] = row.value.trim();
    }
    return out;
  }
  return {};
}
