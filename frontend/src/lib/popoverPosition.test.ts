import { describe, expect, it } from 'vitest';
import { computeMenuPosition } from './popoverPosition';

describe('computeMenuPosition 纯函数定位', () => {
  it('下方空间充足时在锚点下方 6px 展开并右对齐', () => {
    const pos = computeMenuPosition({ top: 100, bottom: 140, left: 200, right: 412 }, 200, 212, 1200, 900, 'right');
    expect(pos.top).toBe(146);
    expect(pos.left).toBe(200);
  });

  it('底部空间不足时向上弹出到锚点上方，不被屏幕底边截断', () => {
    const pos = computeMenuPosition({ top: 800, bottom: 840, left: 300, right: 532 }, 220, 212, 1200, 900, 'right');
    expect(pos.top).toBe(572);
    expect(pos.top + 220).toBeLessThan(800);
  });

  it('极矮屏幕上方也放不下时夹在顶部 8px 安全边距内', () => {
    const pos = computeMenuPosition({ top: 20, bottom: 50, left: 300, right: 532 }, 220, 212, 1200, 260, 'right');
    expect(pos.top).toBe(8);
  });

  it('靠右锚点不会超出右边界，左对齐模式也不会贴出左边距', () => {
    const nearRight = computeMenuPosition({ top: 10, bottom: 50, left: 1190, right: 1199 }, 200, 232, 1200, 900, 'right');
    expect(nearRight.left).toBe(1200 - 232 - 8);

    const nearLeft = computeMenuPosition({ top: 10, bottom: 50, left: 2, right: 40 }, 200, 232, 1200, 900, 'left');
    expect(nearLeft.left).toBe(8);
  });
});
