import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Layers, Trash2 } from 'lucide-react';
import { apiDelete, apiGet, apiPost } from '../api/client';
import { ConfirmDialog } from '../components/Modal';
import { MenuItem, PopoverMenu } from '../components/PopoverMenu';
import { useToast } from '../components/Toast';
import { CardRenderer } from '../cards/CardRenderer';
import type { CardDef, PageSummary, Placement } from '../types/domain';

export function TemplateLibraryPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const { data: templates = [], isLoading } = useQuery({
    queryKey: ['templates'],
    queryFn: () => apiGet<CardDef[]>('/api/templates'),
  });
  const { data: pages = [] } = useQuery({
    queryKey: ['pages'],
    queryFn: () => apiGet<PageSummary[]>('/api/pages'),
  });

  const [q, setQ] = useState('');
  const [targetMenuTpl, setTargetMenuTpl] = useState<string | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<DOMRect | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CardDef | null>(null);
  const [busy, setBusy] = useState(false);

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    if (!kw) return templates;
    return templates.filter((c) => `${c.name} ${c.description}`.toLowerCase().includes(kw));
  }, [templates, q]);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['templates'] });
    queryClient.invalidateQueries({ queryKey: ['pages'] });
    queryClient.invalidateQueries({ queryKey: ['page'] });
  };

  const handleDuplicate = async (t: CardDef) => {
    try {
      await apiPost(`/api/templates/${t.id}/duplicate`, {});
      invalidate();
      toast('已复制模板', { type: 'success' });
    } catch (err: any) {
      toast(err.message || '复制失败', { type: 'error' });
    }
  };

  const addToPage = async (tplId: string, pageId: string) => {
    setTargetMenuTpl(null);
    try {
      await apiPost(`/api/pages/${pageId}/cards`, { templateId: tplId });
      invalidate();
      const p = pages.find((x) => x.id === pageId);
      toast(`已添加独立卡片到「${p?.name || pageId}」`, {
        type: 'success',
        actionLabel: '前往查看',
        onAction: () => navigate(`/p/${pageId}`),
      });
    } catch (err: any) {
      toast(err.message || '添加失败', { type: 'error' });
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await apiDelete(`/api/templates/${deleteTarget.id}`);
      setDeleteTarget(null);
      invalidate();
      toast('模板已删除（已在看板上的卡片不受影响）', { type: 'success' });
    } catch (err: any) {
      toast(err.message || '删除失败', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-[1680px] mx-auto px-6 py-6 pb-24">
      <div className="flex items-center justify-between gap-4 flex-wrap mb-6">
        <h1 className="text-xl font-semibold text-neutral-900">模板库</h1>
        <div className="flex items-center gap-2">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索模板…" className="px-3 py-2 rounded-xl border border-neutral-200 bg-white text-xs w-48 outline-none focus:border-neutral-500" />
        </div>
      </div>

      {isLoading ? (
        <div className="py-20 text-center text-sm text-neutral-400">加载模板库…</div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-5">
          {filtered.map((t) => (
            <TemplateTile
              key={t.id}
              card={t}
              onDuplicate={() => handleDuplicate(t)}
              onOpenAddMenu={(e) => { setTargetMenuTpl(t.id); setMenuAnchor(e.currentTarget.getBoundingClientRect()); }}
              onDelete={() => setDeleteTarget(t)}
            />
          ))}
        </div>
      )}

      {!isLoading && filtered.length === 0 && (
        <div className="rounded-2xl border border-dashed border-neutral-200 py-16 text-center text-sm text-neutral-400">暂无匹配模板</div>
      )}

      <PopoverMenu open={!!targetMenuTpl} onClose={() => setTargetMenuTpl(null)} anchorRect={menuAnchor} width={220} align="left">
        <div className="px-3 py-1.5 text-[11px] text-neutral-400">添加到哪个看板（生成独立副本）</div>
        {pages.map((p) => (
          <MenuItem key={p.id} onClick={() => targetMenuTpl && addToPage(targetMenuTpl, p.id)}>
            <Layers size={13} /> {p.name}
          </MenuItem>
        ))}
      </PopoverMenu>

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
        title={`删除模板「${deleteTarget?.name}」？`}
        loading={busy}
        confirmText="确认删除模板"
        confirmTestId="confirm-delete-template"
        danger
        description="只删除这个模板蓝本本身。之前已经从它添加到各个看板上的卡片都是独立副本，不会受到任何影响。"
      />
    </div>
  );
}

function TemplateTile({
  card, onDuplicate, onOpenAddMenu, onDelete,
}: {
  card: CardDef;
  onDuplicate: () => void;
  onOpenAddMenu: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onDelete: () => void;
}) {
  const previewPlacement: Placement = useMemo(
    () => ({
      id: 'preview-' + card.id, pageId: 'template-preview', cardId: card.id,
      x: 0, y: 0, w: card.defaultLayout?.w || 8, h: card.defaultLayout?.h || 10,
      minW: 1, minH: 1, locked: true,
    }),
    [card.id, card.defaultLayout?.w, card.defaultLayout?.h],
  );

  return (
    <div className="bg-white rounded-2xl border border-neutral-200/90 shadow-sm overflow-hidden hover:shadow-md transition-shadow flex flex-col">
      <div className="relative h-44 bg-[#f4f5f7] overflow-hidden">
        <div className="w-full h-full p-2 overflow-hidden">
          <div className="pointer-events-none" style={{ width: '226%', height: '388px', transform: 'scale(0.44)', transformOrigin: '0 0' }}>
            <div className="widget-dark-surface w-full h-full rounded-xl overflow-hidden">
              <CardRenderer card={card} placement={previewPlacement} localParamsOnly />
            </div>
          </div>
        </div>
        <div className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-md bg-white/95 shadow text-[10px] font-medium text-neutral-700">模板蓝本</div>
      </div>

      <div className="p-4 flex-1 flex flex-col">
        <h3 className="text-sm font-semibold text-neutral-900">{card.name}</h3>
        <p className="text-xs text-neutral-500 mt-1 line-clamp-2 flex-1">{card.description}</p>
        <div className="mt-4 pt-3 border-t border-neutral-100 flex items-center gap-1.5">
          <button type="button" data-popover-ignore onClick={onOpenAddMenu} className="px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs hover:bg-neutral-800 cursor-pointer">
            添加到看板…
          </button>
          <button type="button" onClick={onDuplicate} className="p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-100 cursor-pointer" title="复制模板">
            <Copy size={14} />
          </button>
          <button type="button" onClick={onDelete} className="p-1.5 rounded-lg text-red-500 hover:bg-red-50 cursor-pointer ml-auto" title="删除模板">
            <Trash2 size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
