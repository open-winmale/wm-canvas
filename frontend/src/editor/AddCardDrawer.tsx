import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, Search, Sparkles, Copy, Bot } from 'lucide-react';
import { apiGet, apiPost } from '../api/client';
import { Drawer } from '../components/Drawer';
import { useToast } from '../components/Toast';
import type { CardDef, PageAggregate, PageSummary } from '../types/domain';

interface Props {
  open: boolean;
  onClose: () => void;
  page: PageAggregate;
  templates: CardDef[];
  onAdded: () => void;
  onAskAI: (prompt: string) => void;
}

const AI_ADD_EXAMPLES = [
  '加一个沪深主要指数实时行情卡片，放在当前页面顶部',
  '帮我做一个 A 股行业涨幅前十排行卡片，放到页面底部',
  '新增一张港美股科技龙头 K 线卡片',
  '检查当前页面的卡片布局，帮我排得更整齐一些',
];

export function AddCardDrawer({ open, onClose, page, templates, onAdded, onAskAI }: Props) {
  const [tab, setTab] = useState<'template' | 'copy' | 'ai'>('template');
  const [q, setQ] = useState('');
  const [addingKey, setAddingKey] = useState<string | null>(null);
  const [aiDraft, setAiDraft] = useState('');
  const [copyFromPageId, setCopyFromPageId] = useState('');
  const { toast } = useToast();

  const { data: pages = [] } = useQuery({ queryKey: ['pages'], queryFn: () => apiGet<PageSummary[]>('/api/pages'), enabled: open && tab === 'copy' });
  const otherPages = useMemo(() => pages.filter((p) => p.id !== page.id), [pages, page.id]);
  const effectiveCopySource = copyFromPageId || otherPages[0]?.id || '';

  const { data: sourcePage } = useQuery({
    queryKey: ['page', effectiveCopySource],
    queryFn: () => apiGet<PageAggregate>(`/api/pages/${effectiveCopySource}`),
    enabled: open && tab === 'copy' && !!effectiveCopySource,
  });

  const filteredTemplates = useMemo(() => {
    const kw = q.trim().toLowerCase();
    if (!kw) return templates;
    return templates.filter((t) => `${t.name} ${t.description}`.toLowerCase().includes(kw));
  }, [templates, q]);

  const addFromTemplate = async (tpl: CardDef) => {
    setAddingKey(tpl.id);
    try {
      await apiPost(`/api/pages/${page.id}/cards`, { templateId: tpl.id });
      onAdded();
      toast(`已添加「${tpl.name}」（这是独立副本，之后修改只影响它自己）`, { type: 'success' });
    } catch (err: any) {
      toast(err.message || '添加失败', { type: 'error' });
    } finally {
      setAddingKey(null);
    }
  };

  const copyExisting = async (cardId: string, label: string) => {
    setAddingKey(cardId);
    try {
      await apiPost(`/api/pages/${page.id}/cards`, { sourceCardId: cardId });
      onAdded();
      toast(`已把「${label}」复制一份到当前看板，之后各改各的`, { type: 'success' });
    } catch (err: any) {
      toast(err.message || '复制失败', { type: 'error' });
    } finally {
      setAddingKey(null);
    }
  };

  return (
    <Drawer open={open} onClose={onClose} title="添加卡片到当前看板" subtitle="放入看板的每一张卡都是独立副本，之后各改各的" width="w-[520px]">
      <div className="px-5 pt-4 flex gap-2 border-b border-neutral-100 pb-3">
        {([
          { k: 'template', label: '从模板添加', icon: Sparkles },
          { k: 'copy', label: '复制其他看板的卡', icon: Copy },
          { k: 'ai', label: 'AI 帮我添加', icon: Bot },
        ] as const).map((t) => (
          <button
            key={t.k}
            type="button"
            onClick={() => setTab(t.k)}
            className={`px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer ${tab === t.k ? 'bg-neutral-900 text-white' : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200'}`}
          >
            <t.icon size={13} /> {t.label}
          </button>
        ))}
      </div>

      <div className="p-5">
        {tab === 'template' && (
          <div>
            <div className="relative mb-4">
              <Search size={15} className="absolute left-3 top-2.5 text-neutral-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索模板…" className="w-full pl-9 pr-3 py-2 rounded-xl border border-neutral-200 text-sm outline-none focus:border-neutral-500" />
            </div>
            <div className="space-y-2.5">
              {filteredTemplates.map((t) => (
                <div key={t.id} className="rounded-xl border border-neutral-200 p-3.5 flex items-center justify-between gap-3 hover:border-neutral-300">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-neutral-900 truncate">{t.name}</div>
                    <div className="text-xs text-neutral-500 mt-1 line-clamp-1">{t.description}</div>
                  </div>
                  <button
                    type="button"
                    disabled={addingKey === t.id}
                    onClick={() => addFromTemplate(t)}
                    className="shrink-0 px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs hover:bg-neutral-800 disabled:opacity-50 cursor-pointer flex items-center gap-1"
                  >
                    <Plus size={12} /> 添加
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'copy' && (
          <div className="space-y-3">
            {otherPages.length === 0 ? (
              <div className="text-center text-xs text-neutral-400 py-10">暂无其他看板可复制</div>
            ) : (
              <>
                <select value={effectiveCopySource} onChange={(e) => setCopyFromPageId(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-neutral-200 text-xs bg-white outline-none">
                  {otherPages.map((p) => <option key={p.id} value={p.id}>来源看板：{p.name}</option>)}
                </select>
                <div className="space-y-2">
                  {sourcePage?.placements.map((pl) => {
                    const c = sourcePage.cards[pl.cardId];
                    if (!c) return null;
                    return (
                      <div key={pl.id} className="rounded-xl border border-neutral-200 p-3 flex items-center justify-between">
                        <div className="text-xs font-medium text-neutral-800">{c.name}</div>
                        <button type="button" disabled={addingKey === pl.id} onClick={() => copyExisting(c.id, c.name)} className="px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs cursor-pointer disabled:opacity-50">
                          复制一份到此页
                        </button>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'ai' && (
          <div className="space-y-4" data-testid="ai-add-panel">
            <div className="rounded-xl bg-neutral-50 border border-neutral-200/80 p-3.5 flex items-start gap-3">
              <div className="w-8 h-8 rounded-lg bg-neutral-900 text-white flex items-center justify-center shrink-0">
                <Bot size={16} />
              </div>
              <div>
                <div className="text-xs font-semibold text-neutral-800">让 AI 帮你设计并添加卡片</div>
                <p className="text-xs text-neutral-500 leading-relaxed mt-1">
                  用一句话描述你想要的卡片、指标或摆放位置。AI 会自动检索 wmshare 真实接口、试取数据并编写卡片放到当前看板，全程不使用假数据。
                </p>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-neutral-700">描述你的需求</label>
              <textarea
                value={aiDraft}
                onChange={(e) => setAiDraft(e.target.value)}
                rows={3}
                autoFocus
                data-testid="ai-add-input"
                placeholder="例如：帮我在当前页面底部加一个可转债双低前十的卡片，按双低值从低到高排序"
                className="w-full px-3 py-2.5 rounded-xl border border-neutral-200 text-sm leading-relaxed outline-none focus:border-neutral-500 resize-none"
              />
            </div>

            <div className="space-y-2">
              <div className="text-[11px] text-neutral-400">快捷示例（点击填入，可继续修改）</div>
              <div className="flex flex-col gap-1.5">
                {AI_ADD_EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => setAiDraft(ex)}
                    className="text-left px-3 py-2 rounded-lg bg-neutral-50 hover:bg-neutral-100 text-xs text-neutral-700 border border-neutral-100 cursor-pointer transition-colors"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              disabled={!aiDraft.trim()}
              onClick={() => onAskAI(aiDraft.trim())}
              data-testid="ai-add-submit"
              className="w-full py-2.5 rounded-xl bg-neutral-900 text-white text-sm font-medium hover:bg-neutral-800 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              <Sparkles size={15} /> 让 AI 生成并添加
            </button>
            <p className="text-[11px] text-neutral-400 text-center leading-relaxed">
              提交后会自动打开右侧 AI 面板开始执行，你可以实时查看生成过程、补充要求或随时中断。
            </p>
          </div>
        )}
      </div>
    </Drawer>
  );
}
