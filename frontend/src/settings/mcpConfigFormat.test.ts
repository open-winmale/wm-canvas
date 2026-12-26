import { describe, expect, it } from 'vitest';
import { formatKeyValueLines, parseArgsLines, parseKeyValueLines } from './mcpConfigFormat';
import { toolLabel } from '../agent/toolLabels';

describe('mcpConfigFormat', () => {
  it('parses KEY=VALUE lines preserving values containing equals signs', () => {
    const parsed = parseKeyValueLines('API_KEY=abc==123\n# comment\n\nX_URL=https://a.com/b?x=1');
    expect(parsed).toEqual({ API_KEY: 'abc==123', X_URL: 'https://a.com/b?x=1' });
    expect(formatKeyValueLines(parsed)).toContain('API_KEY=abc==123');
  });

  it('rejects lines without key separator', () => {
    expect(() => parseKeyValueLines('JUST_A_KEY')).toThrow();
    expect(() => parseKeyValueLines('=nokey')).toThrow();
  });

  it('parses one arg per line and ignores blanks', () => {
    expect(parseArgsLines(' -y \n\n @scope/pkg \n')).toEqual(['-y', '@scope/pkg']);
  });

  it('formats skill and MCP tool labels', () => {
    expect(toolLabel('activate_skill')).toBe('加载扩展技能');
    expect(toolLabel('read_skill_resource')).toBe('读取技能参考资料');
    expect(toolLabel('mcp__github__search_code')).toBe('MCP · github / search_code');
  });
});
