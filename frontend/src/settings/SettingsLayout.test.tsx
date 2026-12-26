// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { Modal } from '../components/Modal';
import { SettingsLayout, SETTINGS_NAV_ITEMS } from './SettingsLayout';
import type { SettingsTab } from '../context/UiContext';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function Harness({ initialTab = 'agent' }: { initialTab?: SettingsTab }) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  return (
    <Modal
      open
      onClose={() => {}}
      hideHeader
      width="max-w-[1020px]"
      panelClassName="h-[760px]"
      bodyClassName="flex-1 min-h-0 overflow-hidden flex"
    >
      <SettingsLayout tab={tab} onTabChange={setTab} onClose={() => {}}>
        <div data-testid="pane-content">{SETTINGS_NAV_ITEMS.find((i) => i.key === tab)?.label}-内容</div>
      </SettingsLayout>
    </Modal>
  );
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  host = null;
});

describe('SettingsLayout 左右分栏布局', () => {
  it('切换全部菜单项时弹窗外框尺寸与宽度保持不变，内容区独立更新', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<Harness initialTab="agent" />));

    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).toBeTruthy();
    const initialClass = dialog.className;
    expect(initialClass).toContain('max-w-[1020px]');
    expect(initialClass).toContain('h-[760px]');

    for (const item of SETTINGS_NAV_ITEMS) {
      const btn = document.querySelector(`[data-testid="settings-tab-${item.key}"]`) as HTMLButtonElement;
      expect(btn).toBeTruthy();
      act(() => btn.click());
      expect(dialog.className).toBe(initialClass);
      expect(btn.getAttribute('aria-current')).toBe('page');
      expect(document.querySelector('[data-testid="settings-content-body"]')?.textContent).toBe(`${item.label}-内容`);
    }
  });

  it('只挂载当前分类内容（切换不叠加），左侧分组与标题齐全', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<Harness initialTab="skills" />));

    expect(document.querySelectorAll('[data-testid="pane-content"]')).toHaveLength(1);
    expect(document.querySelector('aside')?.textContent).toContain('设置');
    expect(document.querySelector('aside')?.textContent).toContain('智能体');
    expect(document.querySelector('aside')?.textContent).toContain('数据源');
    expect(document.querySelector('[data-testid="settings-close-btn"]')).toBeTruthy();
  });
});
