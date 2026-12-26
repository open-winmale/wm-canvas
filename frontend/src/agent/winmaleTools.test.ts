import { afterEach, describe, expect, it, vi } from 'vitest';
import winmaleExtension from '../../../agent-runtime/extensions/winmale-tools';

function makeMockPi() {
  const tools: Record<string, any> = {};
  return {
    tools,
    registerTool(def: any) {
      tools[def.name] = def;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('winmale-tools extension (专用内置桥接工具)', () => {
  it('只注册 4 个专用桥接工具（不往提示词目录铺子技能）并透传参数', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.endsWith('/runtime/guide')) {
        return new Response(JSON.stringify({ text: '<guide>公司卡片官方说明</guide>', version: '1.6.2' }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: { card: { close: 1500 } } }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const pi = makeMockPi();
    winmaleExtension(pi as any);

    expect(Object.keys(pi.tools).sort()).toEqual([
      'winmale_discover',
      'winmale_run_skill',
      'winmale_skill_guide',
      'winmale_xs_eval',
    ]);

    const guideRes = await pi.tools.winmale_skill_guide.execute('t1', { skillId: 'wm-company-card' });
    expect(guideRes.content[0].text).toContain('公司卡片官方说明');
    const [gUrl, gInit] = fetchMock.mock.calls[0] as any[];
    expect(String(gUrl)).toContain('/api/agent/winmale-skills/runtime/guide');
    expect(JSON.parse(gInit.body).skillId).toBe('wm-company-card');

    fetchMock.mockClear();
    await pi.tools.winmale_run_skill.execute('t2', { skillId: 'wm-company-card', args: { include: 'quote' }, symbol: '600519' });
    const [rUrl, rInit] = fetchMock.mock.calls[0] as any[];
    expect(String(rUrl)).toContain('/api/agent/winmale-skills/runtime/run');
    expect(JSON.parse(rInit.body)).toMatchObject({ skillId: 'wm-company-card', symbol: '600519', args: { include: 'quote' } });
  });
});
