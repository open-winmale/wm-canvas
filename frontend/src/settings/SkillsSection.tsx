import React, { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, ChevronDown, ChevronUp, Eye, FileArchive, Loader2, Plus, Sparkles, Trash2 } from 'lucide-react';
import { apiDelete, apiGet, apiPatch, apiPost } from '../api/client';
import { ConfirmDialog, Modal } from '../components/Modal';
import { useToast } from '../components/Toast';
import { AiConfigFromTextButton } from './AiConfigFromTextButton';

interface SkillItem {
  id: string;
  name: string;
  description: string;
  source: 'builtin' | 'imported' | 'custom' | 'winmale';
  enabled: boolean;
  resourceCount: number;
  version?: string;
}

interface SkillDetail extends SkillItem {
  rawMarkdown: string;
  resources: string[];
}

const SOURCE_LABEL: Record<string, { text: string; cls: string }> = {
  winmale: { text: 'WinMale 官方内置', cls: 'bg-neutral-900 text-white border-neutral-900' },
  builtin: { text: '内置', cls: 'bg-neutral-100 text-neutral-700 border-neutral-200' },
  imported: { text: '导入', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  custom: { text: '自建', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
};

export function SkillsSection({ active }: { active: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { data, isLoading } = useQuery({
    queryKey: ['agentSkills'],
    queryFn: () => apiGet<SkillItem[]>('/api/agent/skills'),
    enabled: active,
  });

  const [busyId, setBusyId] = useState('');
  const [expandedId, setExpandedId] = useState('');
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newContent, setNewContent] = useState('');
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SkillItem | null>(null);
  const [importOverwrite, setImportOverwrite] = useState(false);
  const [importing, setImporting] = useState(false);

  const invalidate = () => qc.invalidateQueries({ queryKey: ['agentSkills'] });

  const toggleEnabled = async (item: SkillItem) => {
    setBusyId(item.id);
    try {
      await apiPatch(`/api/agent/skills/${item.id}`, { enabled: !item.enabled });
      await invalidate();
      toast(!item.enabled ? `已启用技能 ${item.name}（下一轮对话生效）` : `已停用技能 ${item.name}（下一轮对话生效）`);
    } catch (err: any) {
      toast(err.message || '操作失败', { type: 'error' });
    } finally {
      setBusyId('');
    }
  };

  const toggleExpand = async (item: SkillItem) => {
    if (expandedId === item.id) {
      setExpandedId('');
      setDetail(null);
      return;
    }
    setExpandedId(item.id);
    setDetail(null);
    setDetailLoading(true);
    try {
      const d = await apiGet<SkillDetail>(`/api/agent/skills/${item.id}`);
      setDetail(d);
    } catch (err: any) {
      toast(err.message || '读取技能内容失败', { type: 'error' });
    } finally {
      setDetailLoading(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImporting(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(`/api/agent/skills/import?overwrite=${importOverwrite ? 'true' : 'false'}`, {
        method: 'POST',
        body: form,
      });
      const body = await res.json();
      if (!res.ok) {
        const detailBody = body?.detail;
        throw new Error(typeof detailBody === 'object' ? detailBody?.message : detailBody || '导入失败');
      }
      await invalidate();
      toast(`已导入技能 ${body.name}，下一轮对话即可被 Agent 发现`);
    } catch (err: any) {
      toast(err.message || '导入 zip 失败', { type: 'error' });
    } finally {
      setImporting(false);
    }
  };

  const handleCreate = async () => {
    setCreating(true);
    try {
      await apiPost('/api/agent/skills', { name: newName, description: newDesc, content: newContent });
      await invalidate();
      setCreateOpen(false);
      setNewName('');
      setNewDesc('');
      setNewContent('');
      toast('已创建自定义技能并启用');
    } catch (err: any) {
      toast(err.message || '创建技能失败', { type: 'error' });
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    try {
      await apiDelete(`/api/agent/skills/${deleteTarget.id}`);
      await invalidate();
      toast(`已删除技能 ${deleteTarget.name}`);
      setDeleteTarget(null);
    } catch (err: any) {
      toast(err.message || '删除失败', { type: 'error' });
    } finally {
      setBusyId('');
    }
  };

  const sortedData = data
    ? [...data].sort((a, b) => {
        if (a.source === 'winmale' && b.source !== 'winmale') return -1;
        if (a.source !== 'winmale' && b.source === 'winmale') return 1;
        return 0;
      })
    : [];

  return (
    <div className="p-6 space-y-4">
      <div className="rounded-xl bg-neutral-50 border border-neutral-200/80 p-3.5 text-xs text-neutral-600 space-y-1.5 leading-relaxed">
        <div className="flex items-center gap-2 font-medium text-neutral-900">
          <Sparkles size={14} /> 扩展技能（Skills）
        </div>
        <p>
          遵循开放 Agent Skills 规范（<code className="font-mono">SKILL.md</code>）。Agent 每轮对话会看到已启用技能的名称与简介，在任务匹配时通过 <code className="font-mono">activate_skill</code> 工具按需加载正文与参考资料，无需开启文件系统权限。
        </p>
        <p className="text-neutral-500">启用/停用即时生效，不影响静态系统提示词；即使上下文压缩后，已激活的技能规范也会自动找回。</p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-1.5 text-[11px] text-neutral-600 cursor-pointer select-none">
          <input type="checkbox" checked={importOverwrite} onChange={(e) => setImportOverwrite(e.target.checked)} />
          导入时允许覆盖同名非内置技能
        </label>
        <div className="flex items-center gap-2">
          <input ref={fileInputRef} type="file" accept=".zip,application/zip" className="hidden" onChange={handleImportFile} data-testid="skill-zip-input" />
          <AiConfigFromTextButton
            mode="skill"
            buttonText="让 AI 帮我导入"
            className="px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50/70 text-indigo-800 hover:bg-indigo-100 text-xs font-medium cursor-pointer flex items-center gap-1.5"
          />
          <button
            type="button"
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
            className="px-3 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs font-medium hover:bg-neutral-50 cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
            data-testid="skill-import-btn"
          >
            {importing ? <Loader2 size={13} className="animate-spin" /> : <FileArchive size={13} />}
            导入 .zip 技能包
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 cursor-pointer flex items-center gap-1.5"
            data-testid="skill-create-btn"
          >
            <Plus size={13} /> 新建技能
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="text-xs text-neutral-500 py-10 text-center">加载技能列表…</div>
      ) : (
        <div className="space-y-2.5" data-testid="skill-list">
          {sortedData.map((item) => {
            const src = SOURCE_LABEL[item.source] || SOURCE_LABEL.custom;
            const isOpen = expandedId === item.id;
            return (
              <div key={item.id} className={`rounded-xl border transition-colors ${item.enabled ? 'border-neutral-200 bg-white' : 'border-neutral-200/70 bg-neutral-50/60'}`}>
                <div className="p-3.5 flex items-start gap-3">
                  <div className="mt-0.5 text-neutral-400"><BookOpen size={16} /></div>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-neutral-900 font-mono">{item.name}</span>
                      <span className={`px-1.5 py-0.5 rounded text-[10px] border ${src.cls}`}>{src.text}</span>
                      {item.resourceCount > 0 && <span className="text-[10px] text-neutral-500">{item.resourceCount} 个参考文件</span>}
                    </div>
                    <p className="text-[11px] text-neutral-600 mt-1 leading-relaxed line-clamp-2">{item.description}</p>
                    {item.source === 'winmale' && (
                      <p className="text-[10px] text-neutral-500 mt-1">总开关管理全部云端投研子技能与角色包（自动跟随 WinMale 官方最新版本，无需单独安装升级）；停用后 Agent 不再加载该技能且执行接口同步关闭。</p>
                    )}
                    <div className="flex items-center gap-3 mt-2">
                      <button
                        type="button"
                        onClick={() => toggleExpand(item)}
                        className="text-[11px] text-neutral-600 hover:text-neutral-900 flex items-center gap-0.5 cursor-pointer"
                      >
                        {isOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />} {isOpen ? '收起内容' : item.source === 'winmale' ? '查看总技能说明' : '查看 SKILL.md'}
                      </button>
                      {item.source !== 'builtin' && item.source !== 'winmale' && (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(item)}
                          className="text-[11px] text-red-600 hover:text-red-700 flex items-center gap-1 cursor-pointer"
                        >
                          <Trash2 size={11} /> 删除
                        </button>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => toggleEnabled(item)}
                    className={`shrink-0 relative inline-flex h-5 w-9 items-center rounded-full transition-colors cursor-pointer ${item.enabled ? 'bg-neutral-900' : 'bg-neutral-300'}`}
                    title={item.enabled ? '点击停用' : '点击启用'}
                    data-testid={`skill-toggle-${item.name}`}
                  >
                    <span className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${item.enabled ? 'translate-x-4.5' : 'translate-x-1'}`} />
                  </button>
                </div>
                {isOpen && (
                  <div className="px-4 pb-3.5 border-t border-neutral-100 pt-2.5">
                    {detailLoading || !detail ? (
                      <div className="text-xs text-neutral-500 py-4 flex items-center gap-2"><Loader2 size={14} className="animate-spin" /> 加载中…</div>
                    ) : (
                      <div className="space-y-2">
                        <pre className="text-[11px] font-mono bg-neutral-950 text-neutral-200 rounded-lg p-3 max-h-72 overflow-auto whitespace-pre-wrap leading-relaxed">{detail.rawMarkdown}</pre>
                        {detail.resources.length > 0 && (
                          <div className="text-[11px] text-neutral-600">
                            <span className="font-medium">可读取的参考文件：</span>
                            {detail.resources.map((r) => (
                              <code key={r} className="inline-block mr-2 mt-1 px-1.5 py-0.5 bg-neutral-100 rounded font-mono">{r}</code>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="新建自定义 Skill" width="max-w-2xl">
        <div className="p-5 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-neutral-700 mb-1">技能名称 name</label>
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="如 bond-strategy-sop（小写字母/数字/连字符）"
                className="w-full px-3 py-2 rounded-lg border border-neutral-200 text-xs font-mono outline-none focus:border-neutral-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-neutral-700 mb-1">一句话简介 description</label>
              <input
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder="做什么 + 什么时候应该激活它"
                className="w-full px-3 py-2 rounded-lg border border-neutral-200 text-xs outline-none focus:border-neutral-500"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-neutral-700 mb-1">SKILL.md 正文（Markdown 指令）</label>
            <textarea
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              rows={12}
              placeholder={'## 操作步骤\n1. ...\n2. ...\n（也可直接粘贴带 --- frontmatter --- 的完整 SKILL.md）'}
              className="w-full px-3 py-2 rounded-lg border border-neutral-200 text-xs font-mono outline-none focus:border-neutral-500 leading-relaxed"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCreateOpen(false)} className="px-4 py-2 rounded-xl border border-neutral-200 text-xs cursor-pointer hover:bg-neutral-50">取消</button>
            <button type="button" disabled={creating || !newContent.trim()} onClick={handleCreate} className="px-4 py-2 rounded-xl bg-neutral-900 text-white text-xs font-medium cursor-pointer disabled:opacity-40">
              {creating ? '创建中…' : '保存并启用'}
            </button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除技能"
        description={`确定删除自定义技能「${deleteTarget?.name}」吗？其目录下的参考文件也会一并删除。`}
        confirmText="删除"
        danger
        loading={Boolean(busyId)}
        onConfirm={handleDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}
