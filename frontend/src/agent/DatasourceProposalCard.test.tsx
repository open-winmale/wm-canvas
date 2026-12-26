// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildProposalDraftPromptText, DatasourceProposalCard } from './DatasourceProposalCard';

const apiPostMock = vi.fn(async (_url: string, _body: any) => ({
  id: 'prop-123',
  target: 'custom',
  status: 'approved',
  version: 1,
  draft: { name: '城市天气源', endpoints: [{ operation: 'cur' }] },
  secretFilled: [],
  requiredSecrets: ['apiKey'],
  missingSecrets: [],
  testReport: {},
  decisionNote: '',
  appliedSourceId: 'src-1',
}));

vi.mock('../api/client', () => ({
  apiPost: (url: string, body: any) => apiPostMock(url, body),
}));
vi.mock('../components/Toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));
vi.mock('../context/UiContext', () => ({
  useUi: () => ({ openSettings: vi.fn() }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function baseData(overrides: Record<string, any> = {}): any {
  return {
    id: 'prop-123',
    target: 'custom',
    status: 'pending',
    version: 1,
    draft: {
      name: '城市天气源',
      baseUrl: 'https://api.weather.test/v1',
      authType: 'template',
      requiredSecrets: ['apiKey'],
      endpoints: [{ operation: 'cur', label: '实时天气', method: 'GET', path: '/cur' }],
    },
    secretFilled: [],
    requiredSecrets: ['apiKey'],
    missingSecrets: ['apiKey'],
    testReport: { ok: false, summary: '0/1 个接口试取成功', endpoints: [{ operation: 'cur', label: '实时天气', ok: false, message: '缺少密钥' }] },
    decisionNote: '',
    appliedSourceId: '',
    ...overrides,
  };
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  vi.clearAllMocks();
});

describe('DatasourceProposalCard', () => {
  it('显示缺失密钥密码框，点允许时携带 inlineSecrets 提交且不回显明文', async () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const data = baseData();
    act(() => root!.render(<DatasourceProposalCard data={data} />));

    expect(host.textContent).toContain('还需要你填入');
    const input = host.querySelector('[data-testid="proposal-secret-input-apiKey"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.type).toBe('password');

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'super-private-key');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => {
      (host!.querySelector('[data-testid="proposal-approve-btn"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });

    expect(apiPostMock).toHaveBeenCalledTimes(1);
    const [url, body] = apiPostMock.mock.calls[0];
    expect(url).toBe('/api/agent/datasource-proposals/prop-123/decision');
    expect(body.decision).toBe('approve');
    expect(body.inlineSecrets).toEqual({ apiKey: 'super-private-key' });
    expect(host.textContent).not.toContain('super-private-key');
  });

  it('点击「发给 AI 帮我填」派发带提案ID与缺失密钥名的引导文本到输入框', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const events: string[] = [];
    const handler = (ev: Event) => events.push((ev as CustomEvent).detail.text);
    window.addEventListener('wm:agent-draft', handler);

    act(() => root!.render(<DatasourceProposalCard data={baseData()} />));
    act(() => (host!.querySelector('[data-testid="proposal-ask-ai-btn"]') as HTMLButtonElement).click());
    window.removeEventListener('wm:agent-draft', handler);

    expect(events).toHaveLength(1);
    expect(events[0]).toContain('prop-123');
    expect(events[0]).toContain('apiKey');
    expect(apiPostMock).not.toHaveBeenCalled();
  });

  it('非 pending 状态不显示「允许添加」按钮', () => {
    for (const st of ['superseded', 'approved', 'rejected']) {
      host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);
      act(() => root!.render(<DatasourceProposalCard data={baseData({ status: st })} />));
      expect(host.querySelector('[data-testid="proposal-approve-btn"]')).toBeNull();
      act(() => root!.unmount());
      root = null;
      host.remove();
      host = null;
    }
  });

  it('引导文案生成函数包含提案标识与密钥标签', () => {
    const txt = buildProposalDraftPromptText({ id: 'p9', draft: { name: '测试源' }, missingSecrets: ['token'] });
    expect(txt).toContain('p9');
    expect(txt).toContain('token');
  });
});
