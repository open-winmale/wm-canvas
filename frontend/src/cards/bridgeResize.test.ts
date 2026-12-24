import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const BRIDGE_FILE = path.resolve(__dirname, '../../../backend/app/static/sandbox/bridge-sdk.js');

describe('bridge-sdk 尺寸变化回调与数据回调解耦', () => {
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('缩放期间只触发 onResize 与 ECharts resize，onData 停止缩放后防抖执行一次；数据更新不再误触发 onResize', () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="wm-widget-root"><div id="chart"></div></div>';
    (window as any).requestAnimationFrame = (cb: FrameRequestCallback) => window.setTimeout(() => cb(16), 16);
    (globalThis as any).requestAnimationFrame = window.requestAnimationFrame;
    (window as any).cancelAnimationFrame = (id: number) => window.clearTimeout(id);
    (globalThis as any).cancelAnimationFrame = window.cancelAnimationFrame;

    const echartsResize = vi.fn();
    (window as any).echarts = {
      getInstanceByDom: (el: HTMLElement) => (el.id === 'chart' ? { resize: echartsResize } : undefined),
    };

    const code = fs.readFileSync(BRIDGE_FILE, 'utf-8');
    new Function('window', 'document', code)(window, document);

    const dataSpy = vi.fn();
    const resizeSpy = vi.fn();
    const W = (window as any).WmWidget;
    W.onData(dataSpy);
    W.onResize(resizeSpy);

    // 初始 onResize 订阅会立即回调一次；数据参数变化只触发 onData，不再触发 onResize
    expect(resizeSpy).toHaveBeenCalledTimes(1);
    W.setParam('n', 60);
    expect(dataSpy).toHaveBeenCalledTimes(1);
    expect(resizeSpy).toHaveBeenCalledTimes(1);

    dataSpy.mockClear();
    resizeSpy.mockClear();
    echartsResize.mockClear();

    // 连续 5 次快速 resize（每次间隔 20ms < 150ms 防抖窗口）
    for (let i = 0; i < 5; i++) {
      window.dispatchEvent(new Event('resize'));
      vi.advanceTimersByTime(20);
    }
    // 期间 onResize 每次 rAF 都跑了，ECharts 原生 resize 跟手跑了，onData 全量回调还没跑
    expect(resizeSpy.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(echartsResize.mock.calls.length).toBe(resizeSpy.mock.calls.length);
    expect(dataSpy).not.toHaveBeenCalled();

    // 停止缩放超过防抖窗口后 onData 只补跑一次
    vi.advanceTimersByTime(200);
    expect(dataSpy).toHaveBeenCalledTimes(1);
    const callsAfterSettle = resizeSpy.mock.calls.length;
    vi.advanceTimersByTime(500);
    expect(dataSpy).toHaveBeenCalledTimes(1);
    expect(resizeSpy).toHaveBeenCalledTimes(callsAfterSettle);
  });
});
