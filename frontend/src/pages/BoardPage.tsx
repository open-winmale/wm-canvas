import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, Grid3x3, Lock, LockOpen, Maximize2, Minimize2, MoreHorizontal, Sparkles, RotateCw, Plus, Settings, Trash2, Copy } from 'lucide-react';
import { apiGet, apiPatch, apiPost, apiPut } from '../api/client';
import { MenuItem, PopoverMenu } from '../components/PopoverMenu';
import { useToast } from '../components/Toast';
import { GridCanvas } from '../grid/GridCanvas';
import { AgentPanel } from '../agent/AgentPanel';
import { ElementPickerHost } from '../agent/ElementPickerHost';
import { isElementPickerActive } from '../agent/elementPickerBus';
import { AddCardDrawer } from '../editor/AddCardDrawer';
import { useUi } from '../context/UiContext';
import { NewPageModal, PageSettingsModal } from './PageModals';
import { stableStringify } from '../lib/hash';
import type { CardDef, PageAggregate, PageSummary, Placement } from '../types/domain';

export function BoardPage() {
  const { pageId = 'page-main' } = useParams();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { openSettings, boardFullscreen, setBoardFullscreen } = useUi();

  const { data: page, isLoading, error } = useQuery({
    queryKey: ['page', pageId],
    queryFn: () => apiGet<PageAggregate>(`/api/pages/${pageId}`),
  });

  const { data: pages = [] } = useQuery({
    queryKey: ['pages'],
    queryFn: () => apiGet<PageSummary[]>('/api/pages'),
  });

  const { data: templates = [] } = useQuery({
    queryKey: ['templates'],
    queryFn: () => apiGet<CardDef[]>('/api/templates'),
  });

  const [editLocked, setEditLocked] = useState(false);
  const [showGuides, setShowGuides] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');
  const [addOpen, setAddOpen] = useState(false);
  const [newPageOpen, setNewPageOpen] = useState(false);
  const [pageSettingsOpen, setPageSettingsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [moreAnchor, setMoreAnchor] = useState<DOMRect | null>(null);
  const [agentOpen, setAgentOpen] = useState(false);
  const [aiPromptRequest, setAiPromptRequest] = useState<{ text: string; nonce: number; attachmentIds?: string[] } | null>(null);

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem('wm_pending_agent_prompt');
      if (raw) {
        window.sessionStorage.removeItem('wm_pending_agent_prompt');
        const parsed = JSON.parse(raw);
        const text = String(parsed?.text || '').trim();
        const attIds = Array.isArray(parsed?.attachmentIds) ? parsed.attachmentIds.filter((x: any) => typeof x === 'string') : [];
        if (text) {
          window.setTimeout(() => {
            window.dispatchEvent(new Event('wm:agent-open-panel'));
            if (parsed.kind === 'draft' && !attIds.length) {
              window.dispatchEvent(new CustomEvent('wm:agent-draft', { detail: { text } }));
            } else {
              window.dispatchEvent(new CustomEvent('wm:agent-auto-prompt', { detail: { text, attachmentIds: attIds } }));
            }
          }, 150);
        }
      }
    } catch {
      // 忽略一次性缓存解析异常
    }
  }, []);

  useEffect(() => {
    const onAutoPrompt = (ev: Event) => {
      const detail = (ev as CustomEvent<{ text?: string; attachmentIds?: string[] }>).detail || {};
      const text = (detail.text || '').trim();
      if (!text) return;
      const attIds = Array.isArray(detail.attachmentIds) ? detail.attachmentIds.filter((x) => typeof x === 'string') : [];
      setAgentOpen(true);
      setAiPromptRequest({ text, nonce: Date.now(), ...(attIds.length ? { attachmentIds: attIds } : {}) });
    };
    window.addEventListener('wm:agent-auto-prompt', onAutoPrompt);
    return () => window.removeEventListener('wm:agent-auto-prompt', onAutoPrompt);
  }, []);

  const [pageContext, setPageContext] = useState<Record<string, any>>({});
  const contextSig = useMemo(() => stableStringify(page?.context || {}), [page?.context]);
  useEffect(() => {
    setPageContext(page?.context || {});
  }, [pageId, contextSig]);

  const contextSaveTimer = useRef<number | null>(null);
  const persistContext = useCallback((next: Record<string, any>) => {
    setPageContext(next);
    if (contextSaveTimer.current) window.clearTimeout(contextSaveTimer.current);
    contextSaveTimer.current = window.setTimeout(() => {
      apiPatch<PageAggregate>(`/api/pages/${pageId}`, { context: next })
        .then((res) => {
          queryClient.setQueryData<PageAggregate>(['page', pageId], (old) =>
            old ? { ...old, context: res.context, revision: res.revision } : old,
          );
        })
        .catch(() => {});
    }, 600);
  }, [pageId, queryClient]);

  const pageContextRef = useRef(pageContext);
  pageContextRef.current = pageContext;
  const handleSetContext = useCallback((key: string, value: any) => {
    const next = { ...pageContextRef.current, [key]: value };
    persistContext(next);
  }, [persistContext]);

  const handleRefreshAll = useCallback(() => {
    setRefreshing(true);
    window.dispatchEvent(new CustomEvent('wm:refresh-board', { detail: { pageId } }));
    window.setTimeout(() => setRefreshing(false), 900);
  }, [pageId]);

  useEffect(() => {
    const t = window.setTimeout(() => window.dispatchEvent(new Event('resize')), 50);
    return () => window.clearTimeout(t);
  }, [boardFullscreen]);

  useEffect(() => {
    if (!boardFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isElementPickerActive()) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return;
      setBoardFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [boardFullscreen, setBoardFullscreen]);

  useEffect(() => () => setBoardFullscreen(false), [setBoardFullscreen]);

  useEffect(() => {
    const onDraft = () => setAgentOpen(true);
    window.addEventListener('wm:agent-draft', onDraft);
    window.addEventListener('wm:element-chip-add', onDraft);
    window.addEventListener('wm:agent-open-panel', onDraft);
    return () => {
      window.removeEventListener('wm:agent-draft', onDraft);
      window.removeEventListener('wm:element-chip-add', onDraft);
      window.removeEventListener('wm:agent-open-panel', onDraft);
    };
  }, []);

  const handleCompact = async () => {
    setMoreOpen(false);
    if (!page) return;
    try {
      const items = page.placements.map((p) => ({
        i: p.id, x: p.x, y: p.y, w: p.w, h: p.h, minW: p.minW ?? 1, minH: p.minH ?? 1, static: p.locked,
      }));
      const updated = await apiPut<PageAggregate>(`/api/pages/${page.id}/layout`, { baseRevision: page.revision, items });
      queryClient.setQueryData(['page', page.id], updated);
      toast('已完成纵向紧凑排列', { type: 'success' });
    } catch (err: any) {
      toast(err.message || '排列失败', { type: 'error' });
    }
  };

  if (isLoading) {
    return <div className="min-h-[60vh] flex items-center justify-center text-sm text-neutral-500">加载看板中…</div>;
  }
  if (error || !page) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center gap-3 text-sm text-neutral-600">
        <div>看板加载失败：{(error as any)?.message || '未知错误'}</div>
        <button type="button" onClick={() => queryClient.invalidateQueries({ queryKey: ['page', pageId] })} className="px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs cursor-pointer">
          重试
        </button>
      </div>
    );
  }


  return (
    <div className="pb-24">
      <div className="max-w-[1920px] mx-auto px-3 sm:px-4 pt-2">
        <GridCanvas
          page={page}
          editLocked={editLocked}
          showGuides={showGuides}
          pageContext={pageContext}
          onSetContext={handleSetContext}
          onSaveStatusChange={setSaveStatus}
        />
      </div>

      {/* 底部白色悬浮胶囊工具条 */}
      <div
        data-testid="bottom-toolbar"
        className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 bg-white rounded-full shadow-[0_10px_36px_rgba(0,0,0,0.16)] border border-neutral-200/90 px-2.5 py-1.5 flex items-center gap-1.5"
      >
        <ToolbarBtn
          active={agentOpen}
          title={agentOpen ? '收起 AI 智能体' : 'AI 智能体（搭建页面与卡片）'}
          onClick={() => setAgentOpen((v) => !v)}
          testId="toolbar-ai-agent"
        >
          <Sparkles size={19} strokeWidth={2} />
        </ToolbarBtn>
        <ToolbarBtn
          active={boardFullscreen}
          title={boardFullscreen ? '退出看板全屏' : '看板全屏（隐藏顶部导航）'}
          onClick={() => setBoardFullscreen(!boardFullscreen)}
          testId="toolbar-board-fullscreen"
        >
          {boardFullscreen ? <Minimize2 size={19} strokeWidth={2} /> : <Maximize2 size={19} strokeWidth={2} />}
        </ToolbarBtn>
        <ToolbarBtn title="强制刷新当前看板全部数据" onClick={handleRefreshAll} testId="toolbar-refresh">
          <RotateCw size={18} strokeWidth={2.2} className={refreshing ? 'spin-once' : ''} />
        </ToolbarBtn>
        <ToolbarBtn
          title="回到画布顶部并触发图表尺寸重算"
          onClick={() => {
            window.scrollTo({ top: 0, behavior: 'smooth' });
            window.dispatchEvent(new Event('resize'));
          }}
          testId="toolbar-fit-view"
        >
          <ArrowUp size={19} strokeWidth={2.2} />
        </ToolbarBtn>
        <button
          type="button"
          data-popover-ignore
          data-testid="toolbar-more"
          title="更多画布功能"
          onClick={(e) => {
            const barEl = e.currentTarget.closest('[data-testid="bottom-toolbar"]') || e.currentTarget;
            setMoreAnchor(barEl.getBoundingClientRect());
            setMoreOpen((v) => !v);
          }}
          className="h-10 w-10 rounded-full flex items-center justify-center text-neutral-800 hover:bg-neutral-100 cursor-pointer"
        >
          <MoreHorizontal size={20} />
        </button>
        <div className="w-px h-5 bg-neutral-200 mx-0.5" />
        <button
          type="button"
          data-testid="toolbar-add-card"
          aria-label="添加卡片"
          title="添加卡片"
          onClick={() => setAddOpen(true)}
          className="h-9 px-3.5 rounded-full bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 active:scale-[0.98] transition-all flex items-center gap-1.5 cursor-pointer shadow-sm"
        >
          <Plus size={14} strokeWidth={2.5} /> 添加卡片
        </button>
      </div>

      <div
        data-testid="board-save-status"
        className="fixed bottom-5 right-5 z-40 pointer-events-none select-none flex items-center gap-1.5 bg-white/95 border border-neutral-200/80 rounded-full px-2.5 py-1 text-[11px] font-medium leading-none text-neutral-500 opacity-75 hover:opacity-100 transition-opacity duration-200"
      >
        <span className={`w-1.5 h-1.5 rounded-full ${saveStatus === 'error' ? 'bg-red-500' : saveStatus === 'saving' ? 'bg-amber-500 animate-pulse' : 'bg-emerald-500'}`} />
        <span className={saveStatus === 'error' ? 'text-red-600' : ''}>
          {saveStatus === 'error' ? '保存异常' : saveStatus === 'saving' ? '保存中…' : '已保存'}
        </span>
      </div>

      <PopoverMenu open={moreOpen} onClose={() => setMoreOpen(false)} anchorRect={moreAnchor} width={232} align="right">
        <MenuItem onClick={() => { setMoreOpen(false); setShowGuides((v) => !v); }}>
          <Grid3x3 size={14} /> {showGuides ? '隐藏网格参考点' : '显示网格参考点'}
        </MenuItem>
        <MenuItem onClick={handleCompact}><Copy size={14} /> 自动紧凑排列</MenuItem>
        <MenuItem onClick={() => { setMoreOpen(false); setEditLocked((v) => !v); }}>
          {editLocked ? <LockOpen size={14} /> : <Lock size={14} />} {editLocked ? '解锁画布拖拽（开启编辑）' : '锁定画布拖拽（防误动）'}
        </MenuItem>
        <MenuItem onClick={() => { setMoreOpen(false); setNewPageOpen(true); }}><Plus size={14} /> 新建页面</MenuItem>
        <MenuItem onClick={() => { setMoreOpen(false); setPageSettingsOpen(true); }}><Trash2 size={14} /> 页面设置 / 删除页面</MenuItem>
        <div className="my-1 border-t border-neutral-100" />
        <MenuItem onClick={() => { setMoreOpen(false); openSettings(); }}><Settings size={14} /> 设置</MenuItem>
      </PopoverMenu>

      <AgentPanel
        open={agentOpen}
        onClose={() => setAgentOpen(false)}
        page={page}
        pendingPrompt={aiPromptRequest}
        onConsumePendingPrompt={() => setAiPromptRequest(null)}
      />
      <ElementPickerHost />

      <AddCardDrawer
        open={addOpen}
        onClose={() => setAddOpen(false)}
        page={page}
        templates={templates}
        onAdded={() => {
          queryClient.invalidateQueries({ queryKey: ['page', page.id] });
          queryClient.invalidateQueries({ queryKey: ['pages'] });
        }}
        onAskAI={(prompt) => {
          setAddOpen(false);
          setAgentOpen(true);
          if (prompt && prompt.trim()) setAiPromptRequest({ text: prompt.trim(), nonce: Date.now() });
        }}
      />

      <NewPageModal open={newPageOpen} onClose={() => setNewPageOpen(false)} />
      <PageSettingsModal page={page} pageCount={pages.length || 1} open={pageSettingsOpen} onClose={() => setPageSettingsOpen(false)} />
    </div>
  );
}

function ToolbarBtn({
  children,
  active,
  title,
  onClick,
  testId,
}: {
  children: React.ReactNode;
  active?: boolean;
  title: string;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      data-testid={testId}
      onClick={onClick}
      className={`h-10 w-10 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
        active ? 'bg-neutral-100 text-neutral-900' : 'text-neutral-700 hover:bg-neutral-100'
      }`}
    >
      {children}
    </button>
  );
}
