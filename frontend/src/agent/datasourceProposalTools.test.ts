import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
});

function makeMockPi() {
  const tools: Record<string, any> = {};
  return {
    tools,
    registerTool(def: any) {
      tools[def.name] = def;
    },
  };
}

describe('datasource-proposal-tools extension', () => {
  it('注册 7 个提案与网页抓取工具并调用后端对应接口（携带会话ID请求头）', async () => {
    process.env.WMCANVAS_SESSION_ID = 'sess-xyz-99';
    process.env.WMCANVAS_CURRENT_PAGE_ID = 'page-9';
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ proposalId: 'p1', status: 'pending' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const mod = await import('../../../agent-runtime/extensions/datasource-proposal-tools');
    const pi = makeMockPi();
    mod.default(pi as any);

    expect(Object.keys(pi.tools).sort()).toEqual([
      'fetch_web_page',
      'list_data_sources',
      'probe_http_sample',
      'propose_datasource',
      'propose_mcp_server',
      'propose_skill',
      'supplement_datasource_proposal',
    ]);

    await pi.tools.propose_datasource.execute('t1', { target: 'custom', name: '测试', baseUrl: 'https://a.com' }, undefined);
    const [url, init] = fetchMock.mock.calls[0] as any[];
    expect(String(url)).toContain('/api/agent/datasource-proposals');
    expect(init.method).toBe('POST');
    expect(init.headers['X-WmCanvas-Session-Id']).toBe('sess-xyz-99');
    expect(JSON.parse(init.body).pageId).toBe('page-9');

    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ content: '# doc' }), { status: 200 }));
    await pi.tools.fetch_web_page.execute('t0', { url: 'https://uapis.cn/docs/x', offset: 100, maxChars: 8000 }, undefined);
    const [wUrl, wInit] = fetchMock.mock.calls[0] as any[];
    expect(String(wUrl)).toContain('/api/agent/web-fetch');
    expect(JSON.parse(wInit.body)).toMatchObject({ url: 'https://uapis.cn/docs/x', offset: 100, maxChars: 8000 });

    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ proposalId: 'p1', version: 2 }), { status: 200 }));
    await pi.tools.supplement_datasource_proposal.execute('t2', { proposalId: 'p1', secret: { token: 'abc' } }, undefined);
    const [url2] = fetchMock.mock.calls[0] as any[];
    expect(String(url2)).toContain('/api/agent/datasource-proposals/p1/supplement');
  });
});
