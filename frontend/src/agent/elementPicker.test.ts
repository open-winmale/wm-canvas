import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildChipLabel,
  buildCssSelector,
  buildElementChipsContext,
  buildShortSelector,
  buildXPath,
  collectElementInfo,
  computeSafeCardPos,
  formatElementContextText,
  resolveCardShell,
  resolvePickTarget,
} from './elementPicker';

const BRIDGE_FILE = path.resolve(__dirname, '../../../backend/app/static/sandbox/bridge-sdk.js');

describe('elementPicker 元素信息与格式化', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('生成短选择器、CSS Selector、XPath 并提取类名与 data-* 属性', () => {
    document.body.innerHTML = `
      <div class="react-grid-item card" data-placement-id="plc-123">
        <button id="save-btn" data-testid="save-btn" class="px-3 py-1.5 rounded-xl" type="button">保存设置</button>
        <button class="px-3 btn-item" type="button" disabled>其他</button>
        <button class="px-3 btn-item" type="button">第三个</button>
      </div>`;
    const btn = document.querySelectorAll('button')[2];
    expect(buildShortSelector(btn)).toBe('button.px-3.btn-item');
    const sel = buildCssSelector(btn);
    expect(document.querySelector(sel)).toBe(btn);
    const xp = buildXPath(btn);
    expect(xp.startsWith('/html')).toBe(true);
    expect(xp).toContain('button[3]');

    const testBtn = document.querySelector('[data-testid="save-btn"]')!;
    expect(buildCssSelector(testBtn)).toBe('button#save-btn');
    expect(document.querySelector(buildCssSelector(testBtn))).toBe(testBtn);
    const info = collectElementInfo(testBtn);
    expect(info.tagName).toBe('button');
    expect(info.id).toBe('save-btn');
    expect(info.classes).toContain('rounded-xl');
    expect(info.dataAttrs['data-testid']).toBe('save-btn');
    expect(info.text).toBe('保存设置');
    expect(info.disabled).toBe(false);

    const text = formatElementContextText(info, {
      pageTitle: 'WmCanvas',
      pageUrl: 'http://127.0.0.1:5188/p/page-main',
      capturedAt: '2026/12/24 16:00:00',
      viewportWidth: 1280,
      viewportHeight: 800,
      dpr: 1.5,
      comment: '按钮颜色改成蓝色',
    });
    expect(text).toContain('[元素标注]');
    expect(text).toContain('data-testid="save-btn"');
    expect(text).toContain('按钮颜色改成蓝色');
    expect(text).not.toContain('截图');
  });

  it('标注弹窗在屏幕四周边缘都保持安全距离且尽量不遮挡目标', () => {
    const vw = 1400, vh = 900;
    const nearRight = computeSafeCardPos({ left: 1300, top: 100, width: 80, height: 40 }, 320, 420, vw, vh);
    expect(nearRight.left + 320).toBeLessThanOrEqual(vw - 16);
    expect(nearRight.top).toBeGreaterThanOrEqual(16);

    const nearBottom = computeSafeCardPos({ left: 100, top: 840, width: 300, height: 50 }, 320, 500, vw, vh);
    expect(nearBottom.top + 500).toBeLessThanOrEqual(vh - 16);
    expect(nearBottom.top).toBeGreaterThanOrEqual(16);

    const center = computeSafeCardPos({ left: 500, top: 300, width: 200, height: 100 }, 320, 420, vw, vh);
    const overlapW = Math.min(500 + 200, center.left + 320) - Math.max(500, center.left);
    const overlapH = Math.min(300 + 100, center.top + 420) - Math.max(300, center.top);
    expect(overlapW <= 0 || overlapH <= 0).toBe(true);
  });

  it('点击按钮内部 svg 图标时优先选中按钮整体', () => {
    document.body.innerHTML = '<button id="b1"><svg><path id="p1" d="M0 0h4v4H0z"></path></svg></button>';
    const path = document.getElementById('p1')!;
    expect(resolvePickTarget(path).id).toBe('b1');
    expect(resolvePickTarget(document.getElementById('b1')!).id).toBe('b1');
  });

  it('卡片引用胶囊使用精简卡片上下文，且只能选择卡片外壳', () => {
    document.body.innerHTML = `
      <header><button data-testid="app-settings-btn">设置</button></header>
      <div data-testid="grid-card" data-placement-id="plc-card-1" class="widget-card-shell">
        <iframe title="widget-A股市场温度-plc-card-1" src="http://127.0.0.1:8010/runner.html?channelId=x"></iframe>
      </div>`;
    expect(resolveCardShell(document.querySelector('[data-testid="app-settings-btn"]'))).toBeNull();
    const inner = document.querySelector('iframe')!;
    const shell = resolveCardShell(inner)!;
    expect(shell.getAttribute('data-placement-id')).toBe('plc-card-1');

    const chip = {
      id: 'card-1',
      kind: 'card' as const,
      label: 'A股市场温度',
      info: { ...collectElementInfo(shell), cardName: 'A股市场温度', placementId: 'plc-card-1' },
      comment: '改成红色主题',
      createdAt: 1,
    };
    const block = buildElementChipsContext([chip], {
      pageTitle: 'WmCanvas',
      pageUrl: 'http://127.0.0.1:5188/p/page-main',
      capturedAt: '2026/12/24 16:20:00',
      viewportWidth: 1280,
      viewportHeight: 800,
      dpr: 1.5,
    });
    expect(block).toContain('[引用卡片]');
    expect(block).toContain('卡片名称: A股市场温度');
    expect(block).toContain('placementId: plc-card-1');
    expect(block).toContain('改成红色主题');
    expect(block).not.toContain('XPath:');
  });

  it('生成紧凑胶囊标签并按需拼装多胶囊上下文', () => {
    document.body.innerHTML = `
      <div class="mt-bottom card-box"><button class="px-3 py-1">确定</button></div>`;
    const divInfo = collectElementInfo(document.querySelector('div.mt-bottom')!);
    const btnInfo = collectElementInfo(document.querySelector('button')!);
    expect(buildChipLabel(divInfo)).toBe('div.mt-bottom');
    expect(buildChipLabel(btnInfo)).toBe('button.px-3');

    const chips = [
      { id: 'c1', label: buildChipLabel(divInfo), info: divInfo, comment: '间距加大', createdAt: 1 },
      { id: 'c2', label: buildChipLabel(btnInfo), info: btnInfo, comment: '改成品牌蓝', createdAt: 2 },
    ];
    const block = buildElementChipsContext(chips, {
      pageTitle: 'WmCanvas',
      pageUrl: 'http://127.0.0.1:5188/p/page-main',
      capturedAt: '2026/12/24 16:10:00',
      viewportWidth: 1280,
      viewportHeight: 800,
      dpr: 1.5,
    });
    expect(block).toContain('[元素标注 #1]');
    expect(block).toContain('[元素标注 #2]');
    expect(block).toContain('间距加大');
    expect(block).toContain('改成品牌蓝');
    expect(buildElementChipsContext([], {
      pageTitle: '', pageUrl: '', capturedAt: '', viewportWidth: 0, viewportHeight: 0, dpr: 1,
    })).toBe('');
  });
});

describe('bridge-sdk 沙箱内元素拾取协议', () => {
  let posts: any[];
  let postSpy: any;

  beforeEach(() => {
    document.body.innerHTML = '<div id="wm-widget-root"><section id="outer" class="wrap"><button id="inner" class="btn">点我</button></section></div>';
    posts = [];
    postSpy = vi.fn((m: any) => posts.push(m));
    Object.defineProperty(window, 'parent', { value: { postMessage: postSpy }, configurable: true });
    const url = new URL(window.location.href);
    url.searchParams.set('channelId', 'ch-test');
    url.searchParams.set('parentOrigin', window.location.origin);
    window.history.replaceState({}, '', url.pathname + url.search);
    (window as any).requestAnimationFrame = (cb: FrameRequestCallback) => window.setTimeout(() => cb(16), 0);
    (window as any).cancelAnimationFrame = (id: number) => window.clearTimeout(id);
    const code = fs.readFileSync(BRIDGE_FILE, 'utf-8');
    new Function('window', 'document', code)(window, document);
  });

  afterEach(() => {
    window.dispatchEvent(new MessageEvent('message', {
      origin: window.location.origin,
      data: { channelId: 'ch-test', type: 'wmPicker', action: 'stop' },
    }));
    document.body.innerHTML = '';
  });

  function sendCmd(action: string, extra: Record<string, any> = {}) {
    window.dispatchEvent(new MessageEvent('message', {
      origin: window.location.origin,
      data: { channelId: 'ch-test', type: 'wmPicker', action, ...extra },
    }));
  }

  it('开启拾取后拦截卡片内部点击并上报元素信息，停止后恢复', () => {
    const btn = document.getElementById('inner')!;
    const clickSpy = vi.fn();
    btn.addEventListener('click', clickSpy);

    sendCmd('start');
    expect(posts.some((p) => p.type === 'wmPickerAck')).toBe(true);
    expect(document.getElementById('wm-picker-cursor-style')).not.toBeNull();

    (document as any).elementFromPoint = () => btn;
    sendCmd('inspectAt', { x: 12, y: 8 });
    const hover = posts.filter((p) => p.type === 'wmPickerHover').pop();
    expect(hover).toBeTruthy();
    expect(hover.info.tagName).toBe('button');
    expect(hover.info.id).toBe('inner');
    expect(hover.handle).toBeTruthy();

    posts = [];
    const clickEv = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    btn.dispatchEvent(clickEv);
    expect(clickEv.defaultPrevented).toBe(true);
    expect(clickSpy).not.toHaveBeenCalled();
    const picked = posts.find((p) => p.type === 'wmPickerPick');
    expect(picked).toBeTruthy();
    expect(picked.info.id).toBe('inner');
    expect(picked.handle).toBe(hover.handle);

    posts = [];
    sendCmd('arrowUp');
    expect(posts.find((p) => p.type === 'wmPickerHover')?.info.id).toBe('outer');

    posts = [];
    sendCmd('arrowDown');
    expect(posts.find((p) => p.type === 'wmPickerHover')?.info.id).toBe('inner');

    const keyEv = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    window.dispatchEvent(keyEv);
    expect(keyEv.defaultPrevented).toBe(true);
    expect(posts.some((p) => p.type === 'wmPickerEscape')).toBe(true);

    sendCmd('stop');
    expect(document.getElementById('wm-picker-cursor-style')).toBeNull();
    const afterStop = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    btn.dispatchEvent(afterStop);
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });
});
