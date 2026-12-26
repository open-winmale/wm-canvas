import React, { useEffect, useRef } from 'react';
import { Bot, Database, Globe, Plug, Sparkles, X } from 'lucide-react';
import type { SettingsTab } from '../context/UiContext';

export interface SettingsNavItem {
  key: SettingsTab;
  label: string;
  desc: string;
  icon: React.ComponentType<{ size?: number | string; className?: string }>;
  group: string;
}

export const SETTINGS_NAV_ITEMS: SettingsNavItem[] = [
  { key: 'agent', label: 'AI 智能体', desc: '模型供应商、默认上下文参数与内置 Pi 运行时状态', icon: Bot, group: '智能体' },
  { key: 'skills', label: 'Skill 技能', desc: '按需加载的领域技能包，支持内置、导入 zip 与自建技能', icon: Sparkles, group: '智能体' },
  { key: 'mcp', label: 'MCP 服务', desc: '接入外部工具服务（本地 stdio 或远程 HTTP），扩展智能体工具边界', icon: Plug, group: '智能体' },
  { key: 'wmshare', label: 'Wmshare 数据源', desc: 'Python SDK 行情接口服务地址与连接凭证配置', icon: Database, group: '数据源' },
  { key: 'datasources', label: 'HTTP / 静态数据源', desc: '自定义 HTTP 接口与静态 JSON/CSV 数据源管理', icon: Globe, group: '数据源' },
];

export const SETTINGS_NAV_GROUPS = ['智能体', '数据源'];

export function SettingsLayout({
  tab,
  onTabChange,
  onClose,
  children,
}: {
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const current = SETTINGS_NAV_ITEMS.find((item) => item.key === tab) || SETTINGS_NAV_ITEMS[0];
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [tab]);

  return (
    <div className="flex flex-1 min-h-0 h-full bg-white" data-testid="settings-layout">
      <aside className="w-[224px] shrink-0 border-r border-neutral-200/80 bg-neutral-50/40 flex flex-col">
        <div className="h-16 px-6 flex items-center text-lg font-semibold text-neutral-900 shrink-0">设置</div>
        <nav className="flex-1 overflow-y-auto pb-4 space-y-4" aria-label="设置分类">
          {SETTINGS_NAV_GROUPS.map((group) => (
            <div key={group}>
              <div className="px-6 pb-1.5 text-[11px] font-medium text-neutral-400">{group}</div>
              <div className="space-y-0.5 px-3">
                {SETTINGS_NAV_ITEMS.filter((item) => item.group === group).map((item) => {
                  const Icon = item.icon;
                  const active = tab === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => onTabChange(item.key)}
                      data-testid={`settings-tab-${item.key}`}
                      aria-current={active ? 'page' : undefined}
                      className={`w-full px-3.5 py-2.5 rounded-xl text-[13px] flex items-center gap-3 cursor-pointer transition-colors text-left ${
                        active
                          ? 'bg-neutral-200/70 text-neutral-900 font-semibold'
                          : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900'
                      }`}
                    >
                      <Icon size={16} className={active ? 'text-neutral-900' : 'text-neutral-400'} />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </aside>

      <section className="flex-1 min-w-0 flex flex-col">
        <div className="px-8 pt-5 pb-4 flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-neutral-900">{current.label}</h3>
            <p className="text-[11px] text-neutral-500 mt-1">{current.desc}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 -mr-1 rounded-lg text-neutral-400 hover:bg-neutral-100 hover:text-neutral-800 cursor-pointer shrink-0"
            aria-label="关闭弹窗"
            data-testid="settings-close-btn"
          >
            <X size={18} />
          </button>
        </div>
        <div ref={bodyRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain" data-testid="settings-content-body">
          {children}
        </div>
      </section>
    </div>
  );
}
