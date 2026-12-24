import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { apiDelete, apiPatch, apiPost } from '../api/client';
import { Modal, ConfirmDialog } from '../components/Modal';
import { useToast } from '../components/Toast';
import type { PageAggregate, PageSummary } from '../types/domain';

export function NewPageModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  useEffect(() => { if (open) setName(''); }, [open]);

  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const created = await apiPost<PageAggregate>('/api/pages', { name: name.trim() });
      await queryClient.invalidateQueries({ queryKey: ['pages'] });
      onClose();
      navigate(`/p/${created.id}`);
    } catch (err: any) {
      toast(err.message || '创建页面失败', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="新建页面">
      <div className="p-6 space-y-4">
        <div>
          <label className="block text-xs font-medium text-neutral-700 mb-1.5">页面名称</label>
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
            placeholder="例如：转债跟踪看板"
            className="w-full px-3 py-2.5 rounded-xl border border-neutral-200 text-sm outline-none focus:border-neutral-500"
          />
        </div>
      </div>
      <div className="px-6 py-4 bg-neutral-50 border-t border-neutral-100 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="px-4 py-2 text-sm rounded-lg border border-neutral-200 bg-white hover:bg-neutral-100 cursor-pointer">取消</button>
        <button type="button" disabled={busy || !name.trim()} onClick={submit} className="px-4 py-2 text-sm rounded-lg bg-neutral-900 text-white hover:bg-neutral-800 disabled:opacity-50 cursor-pointer">
          {busy ? '创建中…' : '创建并打开'}
        </button>
      </div>
    </Modal>
  );
}

export function PageSettingsModal({
  page,
  pageCount,
  open,
  onClose,
}: {
  page: PageAggregate;
  pageCount: number;
  open: boolean;
  onClose: () => void;
}) {
  const [name, setName] = useState(page.name);
  const [description, setDescription] = useState(page.description || '');
  const [confirmDel, setConfirmDel] = useState(false);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  useEffect(() => {
    if (open) {
      setName(page.name);
      setDescription(page.description || '');
    }
  }, [open, page]);

  const save = async () => {
    setBusy(true);
    try {
      const updated = await apiPatch<PageAggregate>(`/api/pages/${page.id}`, { name: name.trim() || page.name, description });
      queryClient.setQueryData(['page', page.id], (old: PageAggregate | undefined) =>
        old ? { ...old, name: updated.name, description: updated.description, context: updated.context, revision: updated.revision } : old,
      );
      queryClient.invalidateQueries({ queryKey: ['pages'] });
      onClose();
      toast('页面设置已保存', { type: 'success' });
    } catch (err: any) {
      toast(err.message || '保存失败', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await apiDelete(`/api/pages/${page.id}`);
      await queryClient.invalidateQueries({ queryKey: ['pages'] });
      const rest = queryClient.getQueryData<PageSummary[]>(['pages']) || [];
      setConfirmDel(false);
      onClose();
      navigate(rest[0] ? `/p/${rest[0].id}` : '/templates');
    } catch (err: any) {
      toast(err.message || '删除失败', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Modal open={open} onClose={onClose} title="页面设置">
        <div className="p-6 space-y-4">
          <div>
            <label className="block text-xs font-medium text-neutral-700 mb-1.5">页面名称</label>
            <input value={name} onChange={(e) => setName(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-neutral-200 text-sm outline-none focus:border-neutral-500" />
          </div>
          <div>
            <label className="block text-xs font-medium text-neutral-700 mb-1.5">描述</label>
            <input value={description} onChange={(e) => setDescription(e.target.value)} className="w-full px-3 py-2 rounded-xl border border-neutral-200 text-sm outline-none focus:border-neutral-500" />
          </div>

          <div className="pt-2 border-t border-neutral-100 flex justify-between items-center">
            <button type="button" disabled={pageCount <= 1} onClick={() => setConfirmDel(true)} className="text-xs text-red-600 hover:underline disabled:opacity-40 cursor-pointer">
              删除此页面{pageCount <= 1 ? '（至少保留一个页面）' : ''}
            </button>
          </div>
        </div>
        <div className="px-6 py-4 bg-neutral-50 border-t border-neutral-100 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-4 py-2 text-sm rounded-lg border border-neutral-200 bg-white cursor-pointer">取消</button>
          <button type="button" disabled={busy} onClick={save} className="px-4 py-2 text-sm rounded-lg bg-neutral-900 text-white hover:bg-neutral-800 cursor-pointer">保存</button>
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmDel}
        onClose={() => setConfirmDel(false)}
        onConfirm={remove}
        title="删除当前页面？"
        description="删除页面会同时删掉这个页面上的卡片实例（它们都是本页独立的卡片）。模板库里的模板和其他页面上的卡片不受影响。"
        confirmText="删除页面"
        danger
        loading={busy}
      />
    </>
  );
}
