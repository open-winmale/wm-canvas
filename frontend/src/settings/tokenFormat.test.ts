import { describe, expect, it } from 'vitest';
import { formatTokenCompact, parseTokenCount } from './tokenFormat';
import { toolLabel } from '../agent/toolLabels';

describe('tokenFormat', () => {
  it('支持 1M / 128k / 纯数字 / 逗号分隔解析', () => {
    expect(parseTokenCount('1M')).toBe(1000000);
    expect(parseTokenCount('1m')).toBe(1000000);
    expect(parseTokenCount('128k')).toBe(128000);
    expect(parseTokenCount('1000000')).toBe(1000000);
    expect(parseTokenCount('1,000,000')).toBe(1000000);
    expect(parseTokenCount(131072)).toBe(131072);
  });

  it('非法输入返回 null', () => {
    expect(parseTokenCount('')).toBeNull();
    expect(parseTokenCount('abc')).toBeNull();
    expect(parseTokenCount('0')).toBeNull();
    expect(parseTokenCount('-10k')).toBeNull();
  });

  it('紧凑格式化与工具中文名映射', () => {
    expect(formatTokenCompact(1000000)).toBe('1M');
    expect(formatTokenCompact(128000)).toBe('128k');
    expect(toolLabel('add_card')).toBe('新增卡片');
    expect(toolLabel('custom_x')).toBe('custom_x');
  });
});
