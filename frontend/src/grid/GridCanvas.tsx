import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import GridLayout, { useContainerWidth, verticalCompactor, type Layout } from 'react-grid-layout';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from '../api/client';
import { ConfirmDialog, Modal } from '../components/Modal';
import { useToast } from '../components/Toast';
import { placementsToLayout, sameLayout } from '../lib/layout';
import type { CardDef, PageAggregate, PageSummary, Placement } from '../types/domain';
import { CardRenderer } from '../cards/CardRenderer';
import { CardActionButtons } from '../cards/CardActionButtons';
import { CardExpandModal } from '../cards/CardExpandModal';

const GridCardContent = React.memo(function GridCardContent({
  card,
  placement,
  pageContext,
  suspendUpdates,
  onParamChange,
  onSetContext,
}: {
  card: CardDef;
  placement: Placement;
  pageContext: Record<string, any>;
  suspendUpdates: boolean;
  onParamChange: (cardId: string, nextParams: Record<string, any>) => void;
  onSetContext: (key: string, value: any) => void;
}) {
  const handleParams = useCallback((next: Record<string, any>) => onParamChange(card.id, next), [card.id, onParamChange]);
  return (
    <CardRenderer
      card={card}
      placement={placement}
      pageContext={pageContext}
      suspendUpdates={suspendUpdates}
      onParamsChange={handleParams}
      onSetContext={onSetContext}
    />
  );
});

interface Props {
  page: PageAggregate;
  editLocked: boolean;
  showGuides: boolean;
  pageContext: Record<string, any>;
  onSetContext: (key: string, value: any) => void;
  onSaveStatusChange?: (s: 'saved' | 'saving' | 'error') => void;
}

export function GridCanvas({
  page,
  editLocked,
  showGuides,
  pageContext,
  onSetContext,
  onSaveStatusChange,
}: Props) {
  const { width, containerRef, mounted } = useContainerWidth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { toast } = useToast();

  const [layout, setLayout] = useState<Layout>(() => placementsToLayout(page.placements));
  const [interacting, setInteracting] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // 移除卡片二次确认
  const [removeTargetId, setRemoveTargetId] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  // 复制到其他看板 / 另存为模板弹窗
  const [copyTargetId, setCopyTargetId] = useState<string | null>(null);
  const [tplTargetCard, setTplTargetCard] = useState<CardDef | null>(null);
  const [tplName, setTplName] = useState('');
  const [modalBusy, setModalBusy] = useState(false);

  const { data: pages = [] } = useQuery({ queryKey: ['pages'], queryFn: () => apiGet<PageSummary[]>('/api/pages') });

  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const interactingRef = useRef(interacting);
  interactingRef.current = interacting;
  const pageRef = useRef(page);
  pageRef.current = page;

  const saveTimerRef = useRef<number | null>(null);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());

  const placementsSig = useMemo(
    () => page.placements.map((p) => `${p.id}:${p.x}:${p.y}:${p.w}:${p.h}:${p.minW}:${p.minH}:${p.locked}`).join('|'),
    [page.placements],
  );
  useEffect(() => {
    if (!interactingRef.current) {
      const next = placementsToLayout(page.placements);
      if (!sameLayout(next, layoutRef.current) || JSON.stringify(next.map(i => i.static)) !== JSON.stringify(layoutRef.current.map(i => i.static))) {
        layoutRef.current = next;
        setLayout(next);
      }
    }
  }, [placementsSig]);

  useEffect(() => () => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
  }, []);

  useEffect(() => {
    if (!resizing) return;
    const resetResizeFlags = () => {
      setResizing(false);
      setInteracting(false);
    };
    window.addEventListener('mouseup', resetResizeFlags, true);
    window.addEventListener('blur', resetResizeFlags);
    return () => {
      window.removeEventListener('mouseup', resetResizeFlags, true);
      window.removeEventListener('blur', resetResizeFlags);
    };
  }, [resizing]);

  const persistLayout = useCallback((nextLayout: Layout) => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    onSaveStatusChange?.('saving');
    saveTimerRef.current = window.setTimeout(() => {
      saveChainRef.current = saveChainRef.current.catch(() => {}).then(async () => {
        try {
          const cached = queryClient.getQueryData<PageAggregate>(['page', page.id]) || pageRef.current;
          const items = nextLayout.map((it) => ({
            i: it.i, x: it.x, y: it.y, w: it.w, h: it.h,
            minW: Math.max(1, Number(it.minW ?? 1)), minH: Math.max(1, Number(it.minH ?? 1)), static: !!it.static,
          }));
          const updated = await apiPut<PageAggregate>(`/api/pages/${page.id}/layout`, { baseRevision: cached.revision, items });
          queryClient.setQueryData(['page', page.id], updated);
          onSaveStatusChange?.('saved');
        } catch (err: any) {
          onSaveStatusChange?.('error');
          if (err?.status === 409 && err?.detail?.page) {
            queryClient.setQueryData(['page', page.id], err.detail.page);
            toast('看板已被其他操作更新，已同步最新布局。', { type: 'info' });
          } else {
            toast(`布局保存失败：${err?.message || '网络异常'}，已回滚`, { type: 'error' });
            queryClient.invalidateQueries({ queryKey: ['page', page.id] });
          }
        }
      });
    }, 280);
  }, [page.id, queryClient, toast, onSaveStatusChange]);

  const commitLayout = useCallback((next: Layout) => {
    const cols = page.gridConfig?.cols || 24;
    const compacted = verticalCompactor.compact(next as any, cols) as Layout;
    layoutRef.current = compacted;
    setLayout(compacted);
    persistLayout(compacted);
  }, [page.gridConfig?.cols, persistLayout]);

  const paramTimersRef = useRef(new Map<string, number>());
  const handleParamChange = useCallback((cardId: string, nextParams: Record<string, any>) => {
    queryClient.setQueryData<PageAggregate>(['page', page.id], (old) => {
      if (!old || !old.cards[cardId]) return old;
      return { ...old, cards: { ...old.cards, [cardId]: { ...old.cards[cardId], params: nextParams } } };
    });
    const key = `${page.id}:${cardId}`;
    const timers = paramTimersRef.current;
    const prev = timers.get(key);
    if (prev) window.clearTimeout(prev);
    timers.set(key, window.setTimeout(() => {
      timers.delete(key);
      const latest = queryClient.getQueryData<PageAggregate>(['page', page.id]);
      const p = latest?.cards[cardId]?.params;
      if (p) apiPatch(`/api/cards/${cardId}`, { params: p }).catch(() => {});
    }, 350));
  }, [page.id, queryClient]);

  const handleToggleLock = useCallback(async (placementId: string) => {
    const target = page.placements.find((p) => p.id === placementId);
    if (!target) return;
    try {
      const res = await apiPatch<{ page: PageAggregate }>(`/api/pages/${page.id}/placements/${placementId}`, { locked: !target.locked });
      queryClient.setQueryData(['page', page.id], res.page);
      toast(target.locked ? '已解锁位置' : '已锁定位置');
    } catch (err: any) {
      toast(err.message || '操作失败', { type: 'error' });
    }
  }, [page.id, page.placements, queryClient, toast]);

  const handleResetSize = useCallback((placementId: string) => {
    const p = page.placements.find((x) => x.id === placementId);
    if (!p) return;
    const card = page.cards[p.cardId];
    const w = card?.defaultLayout?.w || p.w;
    const h = card?.defaultLayout?.h || p.h;
    const next = layoutRef.current.map((it) => it.i === placementId ? { ...it, w, h } : it);
    commitLayout(next);
  }, [page, commitLayout]);

  const confirmRemove = async () => {
    if (!removeTargetId) return;
    setRemoving(true);
    try {
      const res = await apiDelete<{ page: PageAggregate }>(`/api/placements/${removeTargetId}`);
      if (res.page) queryClient.setQueryData(['page', page.id], res.page);
      queryClient.invalidateQueries({ queryKey: ['pages'] });
      setRemoveTargetId(null);
      setExpandedId(null);
      toast('已移除卡片', { type: 'success' });
    } catch (err: any) {
      toast(err.message || '移除失败', { type: 'error' });
    } finally {
      setRemoving(false);
    }
  };

  const handleCopyToPage = async (targetPageId: string) => {
    const targetPlacement = page.placements.find((p) => p.id === copyTargetId);
    if (!targetPlacement) return;
    setModalBusy(true);
    try {
      await apiPost(`/api/pages/${targetPageId}/cards`, { sourceCardId: targetPlacement.cardId });
      queryClient.invalidateQueries({ queryKey: ['pages'] });
      setCopyTargetId(null);
      toast('已复制到目标看板（复制后是独立卡片，之后各改各的）', {
        type: 'success',
        actionLabel: '前往查看',
        onAction: () => navigate(`/p/${targetPageId}`),
      });
    } catch (err: any) {
      toast(err.message || '复制失败', { type: 'error' });
    } finally {
      setModalBusy(false);
    }
  };

  const handleSaveTemplate = async () => {
    if (!tplTargetCard || !tplName.trim()) return;
    setModalBusy(true);
    try {
      await apiPost('/api/templates', { name: tplName.trim(), copyFromCardId: tplTargetCard.id });
      queryClient.invalidateQueries({ queryKey: ['templates'] });
      setTplTargetCard(null);
      toast('已保存到模板库，可在任意看板反复使用', { type: 'success' });
    } catch (err: any) {
      toast(err.message || '保存模板失败', { type: 'error' });
    } finally {
      setModalBusy(false);
    }
  };

  const expandedPlacement = expandedId ? page.placements.find((p) => p.id === expandedId) || null : null;
  const expandedCard = expandedPlacement ? page.cards[expandedPlacement.cardId] || null : null;
  const removeTarget = removeTargetId ? page.placements.find((p) => p.id === removeTargetId) || null : null;
  const removeCard = removeTarget ? page.cards[removeTarget.cardId] : null;
  const otherPages = pages.filter((p) => p.id !== page.id);
  const gc = page.gridConfig || { cols: 24, rowHeight: 28, marginX: 20, marginY: 18, paddingX: 16, paddingY: 16 };

  return (
    <div
      ref={containerRef}
      className={`relative w-full min-h-[calc(100vh-120px)] pb-28 ${showGuides ? 'canvas-guides' : ''} ${interacting ? 'grid-interacting' : ''} ${resizing ? 'grid-resizing' : ''}`}
      data-testid="grid-canvas"
    >
      {mounted && width > 0 && (
        <GridLayout
          width={width}
          layout={layout}
          gridConfig={{
            cols: gc.cols || 24, rowHeight: gc.rowHeight || 28,
            margin: [gc.marginX ?? 20, gc.marginY ?? 18], containerPadding: [gc.paddingX ?? 16, gc.paddingY ?? 16],
            maxRows: 5000,
          }}
          dragConfig={{
            enabled: !editLocked,
            cancel: 'button, a, input, select, textarea, [role="menu"], [data-no-drag]',
            threshold: 3,
            enableUserSelectHack: false,
          }}
          resizeConfig={{ enabled: !editLocked, handles: ['se'], enableUserSelectHack: false }}
          compactor={verticalCompactor}
          onLayoutChange={(next) => { setLayout(next); layoutRef.current = next; }}
          onDragStart={() => setInteracting(true)}
          onResizeStart={() => { setInteracting(true); setResizing(true); }}
          onDragStop={(next) => { setInteracting(false); commitLayout(next); }}
          onResizeStop={(next) => { setInteracting(false); setResizing(false); commitLayout(next); }}
        >
          {layout.map((item) => {
            const p = page.placements.find((pl) => pl.id === item.i);
            if (!p) return <div key={item.i} />;
            const card = page.cards[p.cardId];
            return (
              <div
                key={item.i}
                className="group widget-card-shell relative rounded-2xl overflow-hidden widget-dark-surface ring-1 ring-black/[0.06] shadow-[0_2px_10px_rgba(0,0,0,0.06)]"
                data-testid="grid-card"
                data-placement-id={p.id}
                data-card-id={p.cardId}
              >
                {card ? (
                  <>
                    <div className="w-full h-full min-w-0 min-h-0 overflow-hidden">
                      <GridCardContent
                        card={card}
                        placement={p}
                        pageContext={pageContext}
                        suspendUpdates={interacting}
                        onParamChange={handleParamChange}
                        onSetContext={onSetContext}
                      />
                    </div>
                    <CardActionButtons
                      placement={p}
                      card={card}
                      onExpand={() => setExpandedId(p.id)}
                      onToggleLock={handleToggleLock}
                      onResetSize={handleResetSize}
                      onCopyToPage={(pid) => setCopyTargetId(pid)}
                      onSaveAsTemplate={(c) => { setTplTargetCard(c); setTplName(`${c.name} 模板`); }}
                      onRemoveRequest={(pid) => setRemoveTargetId(pid)}
                    />
                  </>
                ) : (
                  <div className="w-full h-full flex items-center justify-center rounded-2xl overflow-hidden widget-dark-surface text-neutral-500 text-xs">卡片定义不存在</div>
                )}
              </div>
            );
          })}
        </GridLayout>
      )}

      <CardExpandModal
        placement={expandedPlacement}
        card={expandedCard}
        pageContext={pageContext}
        onClose={() => setExpandedId(null)}
        onParamsChange={handleParamChange}
        onSetContext={onSetContext}
        onToggleLock={handleToggleLock}
        onResetSize={handleResetSize}
        onCopyToPage={(pid) => setCopyTargetId(pid)}
        onSaveAsTemplate={(c) => { setTplTargetCard(c); setTplName(`${c.name} 模板`); }}
        onRemoveRequest={(pid) => setRemoveTargetId(pid)}
      />

      {/* 移除卡片二次确认 */}
      <ConfirmDialog
        open={!!removeTarget}
        onClose={() => { if (!removing) setRemoveTargetId(null); }}
        onConfirm={confirmRemove}
        title={`移除卡片「${removeCard?.name || '未命名'}」？`}
        confirmText="确认移除"
        confirmTestId="confirm-remove-card"
        danger
        loading={removing}
        description={
          <div className="space-y-2">
            <p>这张卡片将从当前看板「{page.name}」中移除，这张卡片自己的参数和数据绑定配置也会一并删除。</p>
            <p className="text-xs text-neutral-500">模板库里的模板和其他页面上的卡片都不会受影响。</p>
          </div>
        }
      />

      {/* 复制到其他看板弹窗 */}
      <Modal open={!!copyTargetId} onClose={() => setCopyTargetId(null)} title="复制到其他看板">
        <div className="p-5 space-y-3">
          <p className="text-xs text-neutral-500">会把这张卡片（含当前参数、数据绑定与外观）完整复制一份到目标看板。复制之后两边各改各的，互不影响。</p>
          {otherPages.length === 0 ? (
            <div className="py-6 text-center text-xs text-neutral-400">暂无其他看板，可先新建一个页面。</div>
          ) : (
            <div className="space-y-2">
              {otherPages.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  disabled={modalBusy}
                  onClick={() => handleCopyToPage(p.id)}
                  data-testid={`copy-target-${p.id}`}
                  className="w-full text-left px-4 py-3 rounded-xl border border-neutral-200 hover:border-neutral-900 hover:bg-neutral-50 text-sm flex items-center justify-between cursor-pointer disabled:opacity-50"
                >
                  <span className="font-medium text-neutral-800">{p.name}</span>
                  <span className="text-xs text-neutral-400">{p.cardCount ?? ''} 张卡</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </Modal>

      {/* 另存为模板弹窗 */}
      <Modal open={!!tplTargetCard} onClose={() => setTplTargetCard(null)} title="另存为模板">
        <div className="p-5 space-y-4">
          <p className="text-xs text-neutral-500">将当前卡片的外观、参数和绑定保存成模板蓝本。以后在任意看板添加该模板都会生成新的独立卡片。</p>
          <input
            value={tplName}
            onChange={(e) => setTplName(e.target.value)}
            placeholder="模板名称"
            className="w-full px-3 py-2.5 rounded-xl border border-neutral-200 text-sm outline-none focus:border-neutral-500"
          />
        </div>
        <div className="px-5 py-3 bg-neutral-50 border-t border-neutral-100 flex justify-end gap-2">
          <button type="button" onClick={() => setTplTargetCard(null)} className="px-4 py-2 text-xs rounded-lg border border-neutral-200 bg-white cursor-pointer">取消</button>
          <button type="button" disabled={modalBusy || !tplName.trim()} onClick={handleSaveTemplate} className="px-4 py-2 text-xs rounded-lg bg-neutral-900 text-white cursor-pointer disabled:opacity-50">
            {modalBusy ? '保存中…' : '保存模板'}
          </button>
        </div>
      </Modal>
    </div>
  );
}
