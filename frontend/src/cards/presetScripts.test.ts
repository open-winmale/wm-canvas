// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PRESETS_DIR = path.resolve(__dirname, '../../../backend/app/presets');

type Handler = (ctx: any) => void;

function mountPreset(fileName: string, initialParams: Record<string, any>) {
  const html = fs.readFileSync(path.join(PRESETS_DIR, fileName), 'utf-8');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const scripts = Array.from(doc.querySelectorAll('script')).filter(
    (s) => (s.getAttribute('type') || '').toLowerCase() !== 'application/json',
  );
  scripts.forEach((s) => s.remove());
  document.body.innerHTML = doc.body.innerHTML;

  let ctx = { params: { ...initialParams }, data: {}, meta: {}, theme: { mode: 'dark' } };
  let handler: Handler | null = null;
  const cleanups: Array<() => void> = [];
  const setParam = vi.fn((key: string, value: any) => {
    ctx = { ...ctx, params: { ...ctx.params, [key]: value } };
    handler?.(ctx);
  });
  const widget = {
    onData: (cb: Handler) => { handler = cb; cb(ctx); },
    setParam,
    onCleanup: (fn: () => void) => cleanups.push(fn),
    retryData: vi.fn(),
  };

  (window as any).WmWidget = widget;
  for (const sc of scripts) {
    const fn = new Function('window', 'document', 'WmWidget', sc.textContent || '');
    fn(window, document, widget);
  }

  return {
    setParam,
    cleanup: () => {
      cleanups.forEach((fn) => fn());
      delete (window as any).WmWidget;
    },
  };
}

describe('预置卡片脚本在沙箱协议下的单元测试（jsdom，无真实浏览器/端口）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    document.body.innerHTML = '';
    delete (window as any).WmWidget;
  });

  it('便签卡：点击正文进入 Markdown 编辑、防抖调用 setParam、Esc/失焦渲染且重绘不打断输入', () => {
    const card = mountPreset('note.html', { title: '投研便签', content: '初始正文', fontSize: 13 });
    try {
      const view = document.getElementById('nt-view') as HTMLElement;
      const wrap = document.getElementById('nt-edit-wrap') as HTMLElement;
      const ta = document.getElementById('nt-editor') as HTMLTextAreaElement;

      expect(view.textContent).toContain('初始正文');
      expect(wrap.style.display).toBe('none');

      view.click();
      vi.advanceTimersByTime(10);
      expect(wrap.style.display).toBe('block');
      expect(view.style.display).toBe('none');
      expect(document.activeElement).toBe(ta);

      ta.value = '### 盘后复盘\n- **英伟达**：突破均线';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      vi.advanceTimersByTime(100);
      expect(card.setParam).not.toHaveBeenCalled();
      // 模拟宿主持久化后回推 ctx.params（render 触发），编辑框内容和焦点不被重置
      ta.value = '### 盘后复盘\n- **英伟达**：突破 20 日均线';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      vi.advanceTimersByTime(400);
      expect(card.setParam).toHaveBeenLastCalledWith('content', '### 盘后复盘\n- **英伟达**：突破 20 日均线');
      expect(wrap.style.display).toBe('block');
      expect(ta.value).toBe('### 盘后复盘\n- **英伟达**：突破 20 日均线');

      ta.blur();
      expect(wrap.style.display).toBe('none');
      expect(view.style.display).toBe('block');
      expect(view.querySelector('h3')?.textContent).toBe('盘后复盘');
      expect(view.querySelector('strong')?.textContent).toBe('英伟达');
      expect(document.getElementById('nt-title')?.textContent).toBe('■ 投研便签');
    } finally {
      card.cleanup();
    }
  });

  it('市场时钟：默认北京时区、下拉切换通过 setParam 持久化并刷新 UTC 标签', () => {
    const card = mountPreset('market-pulse.html', { timeZone: 'Asia/Shanghai', title: '市场时钟' });
    try {
      const sel = document.getElementById('gp-select') as HTMLSelectElement;
      expect(sel.value).toBe('Asia/Shanghai');
      expect(document.getElementById('gp-utc')?.textContent).toBe('UTC+8');
      expect(document.getElementById('gp-clock')?.textContent).toMatch(/^\d{2}:\d{2}$/);
      expect(document.querySelectorAll('.gp-mkt').length).toBe(3);

      sel.value = 'America/New_York';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      expect(card.setParam).toHaveBeenCalledWith('timeZone', 'America/New_York');
      expect(sel.value).toBe('America/New_York');
      expect(document.getElementById('gp-utc')?.textContent).toMatch(/^UTC-[45]$/);

      sel.value = 'Asia/Shanghai';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      expect(card.setParam).toHaveBeenLastCalledWith('timeZone', 'Asia/Shanghai');
      expect(document.getElementById('gp-utc')?.textContent).toBe('UTC+8');
    } finally {
      card.cleanup();
    }
  });
});
