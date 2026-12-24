import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, Eye, EyeOff, Loader2, Pencil, PlugZap, Plus, Save, Sparkles, Trash2, XCircle } from 'lucide-react';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from '../api/client';
import { ConfirmDialog, Modal } from '../components/Modal';
import { useToast } from '../components/Toast';
import { formatTokenCompact, parseTokenCount } from './tokenFormat';

export type AgentApiProtocol = 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai';

export interface AgentModelItem {
  id: string;
  name?: string | null;
  contextWindow: number;
  maxTokens: number;
  reasoning?: boolean;
  image?: boolean;
}

export interface AgentProviderItem {
  id: string;
  slug: string;
  name: string;
  baseUrl: string;
  api: AgentApiProtocol;
  models: AgentModelItem[];
  compat: Record<string, any>;
  hasKey: boolean;
  keyPreview: string;
  isActive: boolean;
  activeModel: string;
}

export interface AgentPublicSettings {
  providers: AgentProviderItem[];
  activeProviderId: string;
  activeModel: string;
  defaultContextWindow: number;
  defaultMaxTokens: number;
  piStatus: { available: boolean; version?: string | null; mode: string; error?: string | null };
}

const API_OPTIONS: { value: AgentApiProtocol; label: string; hint: string }[] = [
  { value: 'openai-completions', label: 'OpenAI Chat Completions（最通用，兼容中转/国产模型）', hint: '如 https://api.openai.com/v1 或 https://api.deepseek.com/v1' },
  { value: 'openai-responses', label: 'OpenAI Responses API', hint: '如 https://api.openai.com/v1' },
  { value: 'anthropic-messages', label: 'Anthropic Messages API', hint: '如 https://api.anthropic.com（或对应中转根地址）' },
  { value: 'google-generative-ai', label: 'Google Generative AI', hint: '如 https://generativelanguage.googleapis.com/v1beta' },
];

const PRESETS: Record<string, { label: string; name: string; api: AgentApiProtocol; baseUrl: string; modelId: string }> = {
  custom: { label: '自定义 / 其他 OpenAI 兼容接口', name: '', api: 'openai-completions', baseUrl: '', modelId: '' },
  openai: { label: 'OpenAI 官方', name: 'OpenAI', api: 'openai-completions', baseUrl: 'https://api.openai.com/v1', modelId: 'gpt-4o' },
  anthropic: { label: 'Anthropic Claude', name: 'Anthropic', api: 'anthropic-messages', baseUrl: 'https://api.anthropic.com', modelId: 'claude-sonnet-4-5' },
  deepseek: { label: 'DeepSeek 官方', name: 'DeepSeek', api: 'openai-completions', baseUrl: 'https://api.deepseek.com/v1', modelId: 'deepseek-chat' },
  moonshot: { label: 'Kimi（Moonshot）', name: 'Kimi', api: 'openai-completions', baseUrl: 'https://api.moonshot.cn/v1', modelId: 'kimi-k2.5' },
  qwen: { label: '阿里百炼（通义千问兼容）', name: '通义千问', api: 'openai-completions', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', modelId: 'qwen-plus' },
};

function invalidateAgentQueries(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ['agentSettings'] });
  qc.invalidateQueries({ queryKey: ['agentStatus'] });
}

export function AgentSettingsSection({ active }: { active: boolean }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading } = useQuery({
    queryKey: ['agentSettings'],
    queryFn: () => apiGet<AgentPublicSettings>('/api/settings/agent'),
    enabled: active,
  });

  const [selProviderId, setSelProviderId] = useState('');
  const [selModel, setSelModel] = useState('');
  const [defCtx, setDefCtx] = useState('1000000');
  const [defMax, setDefMax] = useState('128000');
  const [savingActive, setSavingActive] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<AgentProviderItem | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AgentProviderItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [rowTest, setRowTest] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [rowTestingId, setRowTestingId] = useState('');

  useEffect(() => {
    if (data && active) {
      setSelProviderId(data.activeProviderId || '');
      setSelModel(data.activeModel || '');
      setDefCtx(String(data.defaultContextWindow || 1000000));
      setDefMax(String(data.defaultMaxTokens || 128000));
    }
  }, [data, active]);

  const selProvider = useMemo(
    () => data?.providers.find((p) => p.id === selProviderId),
    [data, selProviderId],
  );

  const handleSetActive = async () => {
    if (!selProviderId || !selModel) {
      toast('请先选择供应商与模型', { type: 'error' });
      return;
    }
    setSavingActive(true);
    try {
      await apiPut('/api/settings/agent/active', { providerId: selProviderId, model: selModel });
      const ctxN = parseTokenCount(defCtx);
      const maxN = parseTokenCount(defMax);
      if (ctxN && maxN) {
        await apiPut('/api/settings/agent/defaults', { defaultContextWindow: ctxN, defaultMaxTokens: maxN });
      }
      invalidateAgentQueries(queryClient);
      toast('已切换当前使用的模型，下一条消息自动生效', { type: 'success' });
    } catch (err: any) {
      toast(err.message || '设置失败', { type: 'error' });
    } finally {
      setSavingActive(false);
    }
  };

  const handleSaveDefaults = async () => {
    const ctxN = parseTokenCount(defCtx);
    const maxN = parseTokenCount(defMax);
    if (!ctxN || !maxN) {
      toast('默认上下文或最大输出格式不正确（支持如 1000000、1M、128k）', { type: 'error' });
      return;
    }
    try {
      await apiPut('/api/settings/agent/defaults', { defaultContextWindow: ctxN, defaultMaxTokens: maxN });
      invalidateAgentQueries(queryClient);
      toast('默认上下文与最大输出已保存', { type: 'success' });
    } catch (err: any) {
      toast(err.message || '保存失败', { type: 'error' });
    }
  };

  const handleQuickTest = async (p: AgentProviderItem) => {
    if (!p.models[0]) return;
    setRowTestingId(p.id);
    setRowTest((prev) => { const n = { ...prev }; delete n[p.id]; return n; });
    try {
      const res = await apiPost('/api/settings/agent/providers/test', {
        providerId: p.id,
        baseUrl: p.baseUrl,
        api: p.api,
        model: p.models[0].id,
      });
      setRowTest((prev) => ({ ...prev, [p.id]: res }));
    } catch (err: any) {
      setRowTest((prev) => ({ ...prev, [p.id]: { ok: false, message: err.message || '测试失败' } }));
    } finally {
      setRowTestingId('');
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiDelete(`/api/settings/agent/providers/${deleteTarget.id}`);
      invalidateAgentQueries(queryClient);
      toast(`已删除供应商「${deleteTarget.name}」`, { type: 'success' });
      setDeleteTarget(null);
    } catch (err: any) {
      toast(err.message || '删除失败', { type: 'error' });
    } finally {
      setDeleting(false);
    }
  };

  const piStatus = data?.piStatus;

  return (
    <div className="p-6 space-y-5">
      {isLoading || !data ? (
        <div className="text-xs text-neutral-500 py-8 text-center">加载 AI 配置中…</div>
      ) : (
        <>
          <div
            className={`rounded-xl p-3.5 flex items-center justify-between text-xs border ${
              piStatus?.available ? 'bg-emerald-50/70 border-emerald-200 text-emerald-800' : 'bg-amber-50/70 border-amber-200 text-amber-800'
            }`}
          >
            <div className="flex items-center gap-2">
              <Sparkles size={15} />
              <span>
                {piStatus?.available
                  ? `Pi 智能体运行时已就绪（${piStatus.mode === 'bundled' ? '内置运行时' : piStatus.mode === 'system' ? '系统 Pi' : '指定命令'}${piStatus.version ? ` v${piStatus.version}` : ''}）`
                  : piStatus?.error || '未检测到 Pi 运行时'}
              </span>
            </div>
            <span className="font-mono text-[11px] opacity-80">密钥加密存后端 · 上下文默认 1M</span>
          </div>

          <div className="rounded-xl border border-neutral-200 bg-neutral-50/60 p-4 space-y-3" data-testid="agent-active-card">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-neutral-800">当前使用的模型</div>
              {data.activeProviderId && data.activeModel ? (
                <span className="text-[11px] text-emerald-700 flex items-center gap-1">
                  <CheckCircle2 size={12} /> 已启用
                </span>
              ) : (
                <span className="text-[11px] text-amber-700">未启用 · 添加供应商后会自动启用第一个模型</span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-neutral-500 mb-1">供应商</label>
                <select
                  value={selProviderId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    setSelProviderId(pid);
                    const p = data.providers.find((x) => x.id === pid);
                    setSelModel(p?.models[0]?.id || '');
                  }}
                  className="w-full px-2.5 py-2 rounded-xl border border-neutral-200 text-xs bg-white outline-none cursor-pointer"
                  data-testid="agent-active-provider-select"
                >
                  <option value="">请选择供应商</option>
                  {data.providers.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-neutral-500 mb-1">模型</label>
                <select
                  value={selModel}
                  onChange={(e) => setSelModel(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl border border-neutral-200 text-xs font-mono bg-white outline-none cursor-pointer"
                  data-testid="agent-active-model-select"
                >
                  <option value="">请选择模型</option>
                  {(selProvider?.models || []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}（上下文 {formatTokenCompact(m.contextWindow)} / 输出 {formatTokenCompact(m.maxTokens)}）
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-neutral-500 mb-1">新增模型的默认上下文窗口（如 1M / 1000000）</label>
                <input
                  value={defCtx}
                  onChange={(e) => setDefCtx(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl border border-neutral-200 text-xs font-mono bg-white outline-none focus:border-neutral-500"
                  data-testid="agent-default-context"
                />
              </div>
              <div>
                <label className="block text-[11px] text-neutral-500 mb-1">新增模型的默认最大输出（如 128k / 128000）</label>
                <input
                  value={defMax}
                  onChange={(e) => setDefMax(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl border border-neutral-200 text-xs font-mono bg-white outline-none focus:border-neutral-500"
                  data-testid="agent-default-max-tokens"
                />
              </div>
            </div>
            <div className="flex items-center justify-between pt-1">
              <span className="text-[11px] text-neutral-500">保存后自动重载后台 Pi 进程并保留当前对话上下文。</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleSaveDefaults}
                  className="px-3 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs hover:bg-neutral-100 cursor-pointer"
                >
                  保存默认值
                </button>
                <button
                  type="button"
                  disabled={savingActive || !selProviderId || !selModel}
                  onClick={handleSetActive}
                  data-testid="agent-set-active-btn"
                  className="px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs hover:bg-neutral-800 disabled:opacity-50 cursor-pointer"
                >
                  {savingActive ? '应用中…' : '应用当前模型'}
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-neutral-800">模型供应商（{data.providers.length}）</div>
              <button
                type="button"
                onClick={() => { setEditing(null); setFormOpen(true); }}
                data-testid="agent-add-provider-btn"
                className="px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs flex items-center gap-1 hover:bg-neutral-800 cursor-pointer"
              >
                <Plus size={13} /> 添加供应商
              </button>
            </div>

            {data.providers.length === 0 ? (
              <div className="rounded-xl border border-dashed border-neutral-200 py-8 text-center text-xs text-neutral-500 leading-relaxed">
                还没有配置模型供应商。点击右上角「添加供应商」，填写接口 URL、API Key 和模型名称即可开始使用 AI 搭建看板。
              </div>
            ) : (
              data.providers.map((p) => (
                <div key={p.id} className={`rounded-xl border p-4 space-y-2.5 ${p.isActive ? 'border-emerald-300 bg-emerald-50/20' : 'border-neutral-200 bg-white'}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-semibold text-neutral-900">{p.name}</span>
                        <span className="px-1.5 py-0.5 rounded bg-neutral-100 text-[10px] font-mono text-neutral-600">{p.api}</span>
                        {p.isActive && <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-[10px] text-emerald-700 font-medium">当前启用</span>}
                      </div>
                      <div className="text-[11px] font-mono text-neutral-500 mt-1 break-all">{p.baseUrl}</div>
                      <div className="text-[11px] text-neutral-500 mt-0.5">
                        密钥：{p.hasKey ? <span className="font-mono text-emerald-700">已配置 {p.keyPreview}</span> : '未配置 / 免密'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleQuickTest(p)}
                        disabled={rowTestingId === p.id}
                        className="px-2.5 py-1.5 rounded-lg border border-neutral-200 text-[11px] hover:bg-neutral-50 flex items-center gap-1 cursor-pointer"
                      >
                        <PlugZap size={12} /> {rowTestingId === p.id ? '测试中' : '测试'}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setEditing(p); setFormOpen(true); }}
                        data-testid={`agent-edit-provider-${p.name}`}
                        className="px-2.5 py-1.5 rounded-lg border border-neutral-200 text-[11px] hover:bg-neutral-50 flex items-center gap-1 cursor-pointer"
                      >
                        <Pencil size={12} /> 编辑
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(p)}
                        className="p-1.5 rounded-lg text-red-600 hover:bg-red-50 cursor-pointer"
                        title="删除该供应商"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {p.models.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        title={`点击设为当前模型 · 上下文 ${m.contextWindow} · 最大输出 ${m.maxTokens}`}
                        onClick={async () => {
                          try {
                            await apiPut('/api/settings/agent/active', { providerId: p.id, model: m.id });
                            invalidateAgentQueries(queryClient);
                            toast(`已切换模型为 ${m.id}`, { type: 'success' });
                          } catch (err: any) {
                            toast(err.message || '切换失败', { type: 'error' });
                          }
                        }}
                        className={`px-2 py-1 rounded-lg text-[11px] font-mono border cursor-pointer ${
                          p.isActive && p.activeModel === m.id
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-neutral-50 text-neutral-700 border-neutral-200 hover:border-neutral-400'
                        }`}
                      >
                        {m.id}
                        <span className="opacity-70 ml-1">· {formatTokenCompact(m.contextWindow)}</span>
                      </button>
                    ))}
                  </div>
                  {rowTest[p.id] && (
                    <div className={`rounded-lg px-3 py-2 text-[11px] border ${rowTest[p.id].ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'}`}>
                      <div className="flex items-center gap-1.5 font-medium">
                        {rowTest[p.id].ok ? <CheckCircle2 size={13} /> : <XCircle size={13} />}
                        <span>{rowTest[p.id].message}</span>
                      </div>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </>
      )}

      <ProviderFormModal
        open={formOpen}
        editing={editing}
        defaultContextWindow={Number(defCtx) || data?.defaultContextWindow || 1000000}
        defaultMaxTokens={Number(defMax) || data?.defaultMaxTokens || 128000}
        onClose={() => setFormOpen(false)}
        onSaved={() => {
          invalidateAgentQueries(queryClient);
          setFormOpen(false);
        }}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="删除模型供应商"
        description={`确定删除供应商「${deleteTarget?.name}」吗？保存的密钥将一并删除，正在使用该模型的会话会自动回退到其他模型或暂停使用。`}
        confirmText="删除"
        danger
        loading={deleting}
      />
    </div>
  );
}

interface ModelRowDraft {
  id: string;
  contextWindow: string;
  maxTokens: string;
  reasoning: boolean;
  image: boolean;
}

function ProviderFormModal({
  open,
  editing,
  defaultContextWindow,
  defaultMaxTokens,
  onClose,
  onSaved,
}: {
  open: boolean;
  editing: AgentProviderItem | null;
  defaultContextWindow: number;
  defaultMaxTokens: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [presetKey, setPresetKey] = useState('custom');
  const [name, setName] = useState('');
  const [api, setApi] = useState<AgentApiProtocol>('openai-completions');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [compatText, setCompatText] = useState('');
  const [models, setModels] = useState<ModelRowDraft[]>([]);
  const [testIdx, setTestIdx] = useState(0);
  const [activate, setActivate] = useState(true);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string; hint?: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPresetKey('custom');
    setFormError('');
    setTestResult(null);
    setFetchedModels([]);
    setClearKey(false);
    setApiKey('');
    setShowKey(false);
    setTestIdx(0);
    if (editing) {
      setName(editing.name);
      setApi(editing.api);
      setBaseUrl(editing.baseUrl);
      setCompatText(Object.keys(editing.compat || {}).length ? JSON.stringify(editing.compat, null, 2) : '');
      setModels(
        (editing.models || []).map((m) => ({
          id: m.id,
          contextWindow: String(m.contextWindow || defaultContextWindow),
          maxTokens: String(m.maxTokens || defaultMaxTokens),
          reasoning: !!m.reasoning,
          image: !!m.image,
        })),
      );
      setActivate(false);
    } else {
      setName('');
      setApi('openai-completions');
      setBaseUrl('');
      setCompatText('');
      setModels([{ id: '', contextWindow: String(defaultContextWindow), maxTokens: String(defaultMaxTokens), reasoning: false, image: false }]);
      setActivate(true);
    }
  }, [open, editing, defaultContextWindow, defaultMaxTokens]);

  const applyPreset = (key: string) => {
    setPresetKey(key);
    const p = PRESETS[key];
    if (!p || key === 'custom') return;
    if (!editing || !name.trim()) setName(p.name);
    setApi(p.api);
    setBaseUrl(p.baseUrl);
    if (p.modelId) {
      setModels((prev) => {
        if (prev.length === 1 && !prev[0].id) return [{ ...prev[0], id: p.modelId }];
        if (prev.some((m) => m.id === p.modelId)) return prev;
        return [...prev, { id: p.modelId, contextWindow: String(defaultContextWindow), maxTokens: String(defaultMaxTokens), reasoning: false, image: false }];
      });
    }
  };

  const updateRow = (idx: number, patch: Partial<ModelRowDraft>) => {
    setModels((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const parseModelsPayload = (): { ok: true; models: any[] } | { ok: false; error: string } => {
    if (!name.trim()) return { ok: false, error: '请填写供应商名称' };
    if (!baseUrl.trim()) return { ok: false, error: '请填写 Base URL' };
    const cleanModels: any[] = [];
    for (const r of models) {
      if (!r.id.trim()) return { ok: false, error: '模型 ID 不能为空' };
      const cw = parseTokenCount(r.contextWindow);
      const mt = parseTokenCount(r.maxTokens);
      if (!cw || cw < 1024) return { ok: false, error: `模型 ${r.id} 的上下文窗口不合法（如 1000000 或 1M）` };
      if (!mt || mt < 256) return { ok: false, error: `模型 ${r.id} 的最大输出不合法（如 128000 或 128k）` };
      cleanModels.push({ id: r.id.trim(), contextWindow: cw, maxTokens: mt, reasoning: r.reasoning, image: r.image });
    }
    return { ok: true, models: cleanModels };
  };

  const buildCompat = (): Record<string, any> => {
    if (!compatText.trim()) return {};
    const obj = JSON.parse(compatText);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('兼容参数 JSON 必须是对象');
    return obj;
  };

  const doTest = async () => {
    const parsed = parseModelsPayload();
    if (!parsed.ok) { setFormError(parsed.error); return; }
    let compat: Record<string, any> = {};
    try { compat = buildCompat(); } catch (err: any) { setFormError(`兼容参数 JSON 格式错误：${err.message}`); return; }
    setFormError('');
    setTesting(true);
    setTestResult(null);
    const modelId = models[testIdx]?.id?.trim() || parsed.models[0].id;
    try {
      const res = await apiPost('/api/settings/agent/providers/test', {
        providerId: editing?.id,
        baseUrl: baseUrl.trim(),
        api,
        apiKey: clearKey ? '' : (apiKey.trim() || undefined),
        model: modelId,
        compat,
      });
      setTestResult(res);
    } catch (err: any) {
      setTestResult({ ok: false, message: err.message || '测试失败' });
    } finally {
      setTesting(false);
    }
  };

  const doSave = async () => {
    const parsed = parseModelsPayload();
    if (!parsed.ok) { setFormError(parsed.error); return; }
    let compat: Record<string, any> = {};
    try { compat = buildCompat(); } catch (err: any) { setFormError(`兼容参数 JSON 格式错误：${err.message}`); return; }

    setSaving(true);
    setFormError('');
    try {
      if (editing) {
        const patch: Record<string, any> = {
          name: name.trim(), baseUrl: baseUrl.trim(), api, models: parsed.models, compat,
        };
        if (clearKey) patch.apiKey = '';
        else if (apiKey.trim()) patch.apiKey = apiKey.trim();
        await apiPatch(`/api/settings/agent/providers/${editing.id}`, patch);
      } else {
        await apiPost('/api/settings/agent/providers', {
          name: name.trim(), baseUrl: baseUrl.trim(), api,
          apiKey: apiKey.trim() || null,
          models: parsed.models, compat, activate,
        });
      }
      toast(editing ? '供应商配置已保存' : '供应商已添加并自动应用到智能体', { type: 'success' });
      onSaved();
    } catch (err: any) {
      setFormError(err.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const doFetchModels = async () => {
    if (!baseUrl.trim()) { setFormError('请先填写 Base URL 再拉取模型列表'); return; }
    setFetchingModels(true);
    setFormError('');
    try {
      const res = await apiPost('/api/settings/agent/providers/models', {
        providerId: editing?.id,
        baseUrl: baseUrl.trim(),
        api,
        apiKey: clearKey ? '' : (apiKey.trim() || undefined),
      });
      if (res.ok) {
        setFetchedModels(res.models || []);
        if (!(res.models || []).length) setTestResult({ ok: false, message: '接口返回了空模型列表' });
      } else {
        setTestResult({ ok: false, message: res.message || '拉取模型列表失败' });
      }
    } catch (err: any) {
      setTestResult({ ok: false, message: err.message || '拉取模型列表失败' });
    } finally {
      setFetchingModels(false);
    }
  };

  const currentApiHint = API_OPTIONS.find((o) => o.value === api)?.hint || '';

  return (
    <Modal open={open} onClose={onClose} title={editing ? `编辑供应商 · ${editing.name}` : '添加模型供应商'} width="max-w-2xl">
      <div className="p-6 space-y-4">
        {!editing && (
          <div>
            <label className="block text-xs font-medium text-neutral-700 mb-1.5">快捷填充模板（可选，之后都可修改）</label>
            <select
              value={presetKey}
              onChange={(e) => applyPreset(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-neutral-200 text-xs bg-white outline-none cursor-pointer"
            >
              {Object.entries(PRESETS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
            </select>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-neutral-700 mb-1.5">供应商名称</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="如 DeepSeek 官方 / 我的中转"
              data-testid="agent-provider-name"
              className="w-full px-3 py-2 rounded-xl border border-neutral-200 text-xs outline-none focus:border-neutral-500"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-neutral-700 mb-1.5">接口协议</label>
            <select
              value={api}
              onChange={(e) => setApi(e.target.value as AgentApiProtocol)}
              data-testid="agent-provider-api"
              className="w-full px-3 py-2 rounded-xl border border-neutral-200 text-xs bg-white outline-none cursor-pointer"
            >
              {API_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div className="col-span-2">
            <label className="block text-xs font-medium text-neutral-700 mb-1.5">Base URL</label>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={currentApiHint}
              data-testid="agent-base-url"
              className="w-full px-3 py-2 rounded-xl border border-neutral-200 text-xs font-mono outline-none focus:border-neutral-500"
            />
            <p className="text-[11px] text-neutral-400 mt-1">参考：{currentApiHint}</p>
          </div>
          <div className="col-span-2">
            <label className="block text-xs font-medium text-neutral-700 mb-1.5">API Key</label>
            <div className="relative">
              <input
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => { setApiKey(e.target.value); if (e.target.value) setClearKey(false); }}
                placeholder={editing?.hasKey ? `已配置 ${editing.keyPreview} · 留空保持不变` : '输入 API Key（本地免密服务可留空）'}
                data-testid="agent-api-key"
                className="w-full pl-3 pr-10 py-2 rounded-xl border border-neutral-200 text-xs font-mono outline-none focus:border-neutral-500"
              />
              <button type="button" onClick={() => setShowKey((v) => !v)} className="absolute right-2.5 top-2 text-neutral-400 hover:text-neutral-700 cursor-pointer">
                {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            <div className="flex items-center justify-between mt-1.5 text-[11px] text-neutral-500">
              <span>密钥加密保存在后端数据库，仅显示掩码，前端与模型子进程命令行都不会看到明文。</span>
              {editing?.hasKey && (
                <label className="flex items-center gap-1 cursor-pointer shrink-0 ml-2">
                  <input type="checkbox" checked={clearKey} onChange={(e) => setClearKey(e.target.checked)} /> 清除密钥
                </label>
              )}
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-neutral-200 p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-neutral-800">模型列表（上下文默认 1M、最大输出默认 128k）</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={doFetchModels}
                disabled={fetchingModels}
                title="从该接口 /models 拉取可用模型 ID"
                className="px-2.5 py-1 rounded-lg border border-neutral-200 text-[11px] hover:bg-neutral-50 flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <Download size={12} /> {fetchingModels ? '拉取中…' : '拉取模型列表'}
              </button>
              <button
                type="button"
                onClick={() => setModels((prev) => [...prev, { id: '', contextWindow: String(defaultContextWindow), maxTokens: String(defaultMaxTokens), reasoning: false, image: false }])}
                data-testid="agent-add-model-row"
                className="px-2.5 py-1 rounded-lg border border-neutral-200 text-[11px] hover:bg-neutral-50 flex items-center gap-1 cursor-pointer"
              >
                <Plus size={12} /> 添加模型
              </button>
            </div>
          </div>

          {fetchedModels.length > 0 && (
            <div className="max-h-28 overflow-y-auto rounded-lg bg-neutral-50 border border-neutral-100 p-2 flex flex-wrap gap-1.5">
              {fetchedModels.map((id) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    if (models.some((m) => m.id === id)) return;
                    const targetIdx = models.findIndex((m) => !m.id.trim());
                    if (targetIdx >= 0) updateRow(targetIdx, { id });
                    else setModels((prev) => [...prev, { id, contextWindow: String(defaultContextWindow), maxTokens: String(defaultMaxTokens), reasoning: false, image: false }]);
                  }}
                  className="px-2 py-0.5 rounded bg-white border border-neutral-200 text-[11px] font-mono hover:border-neutral-500 cursor-pointer"
                  title="点击加入模型列表"
                >
                  + {id}
                </button>
              ))}
            </div>
          )}

          <div className="space-y-2">
            {models.map((m, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                <input
                  value={m.id}
                  onChange={(e) => updateRow(idx, { id: e.target.value })}
                  placeholder="模型 ID（如 deepseek-chat）"
                  data-testid={`agent-model-id-${idx}`}
                  className="col-span-5 px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none focus:border-neutral-500"
                />
                <input
                  value={m.contextWindow}
                  onChange={(e) => updateRow(idx, { contextWindow: e.target.value })}
                  placeholder="上下文"
                  title="上下文窗口 tokens（支持 1M 写法）"
                  data-testid={`agent-model-ctx-${idx}`}
                  className="col-span-2 px-2 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none focus:border-neutral-500"
                />
                <input
                  value={m.maxTokens}
                  onChange={(e) => updateRow(idx, { maxTokens: e.target.value })}
                  placeholder="最大输出"
                  title="最大输出 tokens（支持 128k 写法）"
                  data-testid={`agent-model-max-${idx}`}
                  className="col-span-2 px-2 py-1.5 rounded-lg border border-neutral-200 text-xs font-mono outline-none focus:border-neutral-500"
                />
                <div className="col-span-2 flex items-center gap-2.5 text-[11px] text-neutral-600">
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input type="checkbox" checked={m.reasoning} onChange={(e) => updateRow(idx, { reasoning: e.target.checked })} />
                    推理
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer" title="支持图片/视觉输入（会写入 Pi 模型 input 配置）">
                    <input type="checkbox" data-testid={`agent-model-image-${idx}`} checked={m.image} onChange={(e) => updateRow(idx, { image: e.target.checked })} />
                    图片
                  </label>
                </div>
                <button
                  type="button"
                  disabled={models.length <= 1}
                  onClick={() => setModels((prev) => prev.filter((_, i) => i !== idx))}
                  className="col-span-1 flex justify-center text-neutral-400 hover:text-red-600 disabled:opacity-30 cursor-pointer"
                  title="移除该模型"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
            <div className="text-[10px] text-neutral-400">列依次是：模型 ID · 上下文窗口 · 最大输出 · 推理 · 图片输入</div>
          </div>
        </div>

        <details className="text-xs text-neutral-600">
          <summary className="cursor-pointer select-none">高级兼容参数（compat JSON，可选）</summary>
          <textarea
            value={compatText}
            onChange={(e) => setCompatText(e.target.value)}
            rows={3}
            placeholder='如 {"supportsDeveloperRole": false, "maxTokensField": "max_tokens"}'
            className="mt-2 w-full px-3 py-2 rounded-xl border border-neutral-200 text-xs font-mono outline-none focus:border-neutral-500"
          />
        </details>

        <div className="flex items-center justify-between gap-3 flex-wrap">
          {!editing ? (
            <label className="flex items-center gap-1.5 text-xs text-neutral-700 cursor-pointer">
              <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} data-testid="agent-activate-checkbox" />
              添加后立即设为当前使用的模型
            </label>
          ) : (
            <label className="flex items-center gap-1.5 text-xs text-neutral-700">
              测试模型：
              <select value={testIdx} onChange={(e) => setTestIdx(Number(e.target.value))} className="px-2 py-1 rounded-lg border border-neutral-200 bg-white">
                {models.map((m, i) => <option key={i} value={i}>{m.id || `第 ${i + 1} 个`}</option>)}
              </select>
            </label>
          )}
          {!editing && (
            <div className="text-[11px] text-neutral-500">
              测试模型：{models[testIdx]?.id || models[0]?.id || '-'}（用列表中第 1 个模型测连通）
            </div>
          )}
        </div>

        {testResult && (
          <div className={`rounded-xl p-3.5 text-xs border ${testResult.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'}`} data-testid="agent-test-result">
            <div className="font-semibold flex items-center gap-1.5">
              {testResult.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
              {testResult.ok ? '连接测试通过' : '连接测试未通过'}：{testResult.message}
            </div>
            {testResult.hint && <div className="text-[11px] opacity-90 mt-1">建议：{testResult.hint}</div>}
          </div>
        )}

        {formError && <div className="rounded-xl px-3.5 py-2.5 text-xs bg-red-50 border border-red-200 text-red-700">{formError}</div>}

        <div className="flex justify-end gap-2 pt-2 border-t border-neutral-100">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl border border-neutral-200 text-xs hover:bg-neutral-50 cursor-pointer">取消</button>
          <button
            type="button"
            disabled={testing || saving}
            onClick={doTest}
            data-testid="agent-test-btn"
            className="px-4 py-2 rounded-xl border border-neutral-200 bg-white text-xs font-medium hover:bg-neutral-50 disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
          >
            <PlugZap size={14} /> {testing ? '测试中…' : '测试连接'}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={doSave}
            data-testid="agent-save-provider-btn"
            className="px-4 py-2 rounded-xl bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
