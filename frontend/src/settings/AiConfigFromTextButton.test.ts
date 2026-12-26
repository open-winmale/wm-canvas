import { describe, expect, it } from 'vitest';
import { buildAiPastePrompt } from './AiConfigFromTextButton';

describe('buildAiPastePrompt', () => {
  it('wmshare 模式引导生成 wmshare_builtin 确认卡片并完整保留粘贴原文', () => {
    const raw = 'WMSHARE_CLIENT_ID=wm_open_abc\nWMSHARE_CLIENT_SECRET=secret-xyz';
    const p = buildAiPastePrompt('wmshare', raw);
    expect(p).toContain('wmshare_builtin');
    expect(p).toContain('datasource-onboarding');
    expect(p).toContain('允许添加');
    expect(p).toContain(raw);
  });

  it('custom 模式引导先读文档/试取再弹提案确认卡片', () => {
    const raw = 'https://uapis.cn/docs/api-reference/get-misc-weather';
    const p = buildAiPastePrompt('custom', raw);
    expect(p).toContain('datasource-onboarding');
    expect(p).toContain('fetch_web_page');
    expect(p).toContain('probe_http_sample');
    expect(p).toContain('propose_datasource');
    expect(p).toContain(raw);
  });
});
