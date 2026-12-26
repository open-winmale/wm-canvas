import { afterEach, describe, expect, it, vi } from 'vitest';
import skillExtension, {
  buildSkillsCatalogSection,
  findCompactedSkillNames,
} from '../../../agent-runtime/extensions/skill-tools';
import mcpExtension from '../../../agent-runtime/extensions/mcp-config';

function makeMockPi() {
  const tools: Record<string, any> = {};
  const handlers: Record<string, any[]> = {};
  const mcpServers: Record<string, any> = {};
  return {
    tools,
    handlers,
    mcpServers,
    registerTool(def: any) {
      tools[def.name] = def;
    },
    on(event: string, fn: any) {
      handlers[event] = handlers[event] || [];
      handlers[event].push(fn);
    },
    registerMcpServer(name: string, cfg: any) {
      mcpServers[name] = cfg;
    },
    unregisterMcpServer(name: string) {
      delete mcpServers[name];
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('skill-tools extension', () => {
  it('escapes XML and builds available_skills catalog', () => {
    const xml = buildSkillsCatalogSection([{ name: 'demo', description: 'Use when A & B < 3' }]);
    expect(xml).toContain('<available_skills>');
    expect(xml).toContain('A &amp; B &lt; 3');
  });

  it('registers activate_skill and read_skill_resource and injects sections without dropping existing ones', async () => {
    const pi = makeMockPi();
    skillExtension(pi as any);
    expect(pi.tools.activate_skill).toBeTruthy();
    expect(pi.tools.read_skill_resource).toBeTruthy();

    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).endsWith('/runtime/catalog')) {
        return new Response(JSON.stringify({ skills: [{ name: 'alpha-skill', description: 'Alpha 指南' }] }), { status: 200 });
      }
      if (String(url).endsWith('/runtime/activate')) {
        return new Response(JSON.stringify({ name: 'alpha-skill', text: '<skill_content name="alpha-skill">Alpha 正文</skill_content>' }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const ctx = {
      sessionManager: {
        getBranch: () => [],
        buildContextEntries: () => [],
      },
    };
    const event = { systemPromptOptions: { sections: { existing: 'keep-me' } as Record<string, string> } };
    const res: any = await pi.handlers['before_agent_start'][0](event, ctx);
    expect(res).toBeUndefined();
    expect(event.systemPromptOptions.sections.existing).toBe('keep-me');
    expect(event.systemPromptOptions.sections.wmcanvas_skills).toContain('<name>alpha-skill</name>');

    const toolRes = await pi.tools.activate_skill.execute('t1', { name: 'alpha-skill' }, undefined);
    expect(toolRes.content[0].text).toContain('Alpha 正文');
    expect(toolRes.details.skillName).toBe('alpha-skill');
  });

  it('restores activated skill bodies that were compacted out of context', async () => {
    const trA = { type: 'message', message: { role: 'toolResult', toolName: 'activate_skill', details: { skillName: 'skill-a' } } };
    const trB = { type: 'message', message: { role: 'toolResult', toolName: 'activate_skill', details: { skillName: 'skill-b' } } };
    expect(findCompactedSkillNames([trA, trB], [trB])).toEqual(['skill-a']);

    const pi = makeMockPi();
    skillExtension(pi as any);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.endsWith('/runtime/catalog')) {
        return new Response(JSON.stringify({ skills: [{ name: 'skill-a', description: 'A' }, { name: 'skill-b', description: 'B' }] }), { status: 200 });
      }
      if (u.endsWith('/runtime/activate')) {
        return new Response(JSON.stringify({ name: 'skill-a', text: '<skill_content name="skill-a">A 的完整规范</skill_content>' }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    }));
    const ctx = { sessionManager: { getBranch: () => [trA, trB], buildContextEntries: () => [trB] } };
    const event = { systemPromptOptions: { sections: {} as Record<string, string> } };
    await pi.handlers['before_agent_start'][0](event, ctx);
    expect(event.systemPromptOptions.sections.wmcanvas_restored_skills).toContain('A 的完整规范');
    expect(event.systemPromptOptions.sections.wmcanvas_restored_skills).not.toContain('B 的完整规范');
  });
});

describe('mcp-config extension', () => {
  it('registers enabled sanitized servers and syncs removals on session_start', async () => {
    let payload: Record<string, any> = {
      servers: {
        good: { command: 'node', args: ['server.js'], env: { KEY: '${REF_KEY}' }, exposure: 'direct', timeout: 60 },
        disabled: { command: 'node', enabled: false },
        badBang: { command: 'node', env: { BAD: '!echo hi' } },
        remote: { url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer ${TOK}' }, exposure: 'deferred' },
      },
    };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 })));

    const pi = makeMockPi();
    await mcpExtension(pi as any);
    expect(Object.keys(pi.mcpServers).sort()).toEqual(['good', 'remote']);
    expect(pi.mcpServers.good.exposure).toBe('direct');
    expect(pi.mcpServers.remote.exposure).toBe('deferred');

    payload = { servers: { good: { command: 'node', args: ['server.js'], env: { KEY: '${REF_KEY}' }, exposure: 'direct', timeout: 60 } } };
    await pi.handlers['session_start'][0]();
    expect(Object.keys(pi.mcpServers)).toEqual(['good']);
  });
});
