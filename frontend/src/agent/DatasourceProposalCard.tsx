import React, { useEffect, useState } from 'react';
import { Check, CheckCircle2, ChevronDown, ChevronRight, Database, KeyRound, Loader2, MessageSquarePlus, ShieldAlert, X } from 'lucide-react';
import { apiPost } from '../api/client';
import { useToast } from '../components/Toast';
import { useUi } from '../context/UiContext';

const SECRET_LABELS: Record<string, string> = {
  token: 'API Token / 密钥',
  apiKey: 'API Key',
  clientId: 'Client ID',
  clientSecret: 'Client Secret（对应 API Key）',
  username: '用户名',
  password: '密码',
};

export function secretLabel(key: string): string {
  return SECRET_LABELS[key] || key;
}

export function buildProposalDraftPromptText(data: { id: string; draft?: Record<string, any>; missingSecrets?: string[] }): string {
  const name = data.draft?.name || '数据源';
  const missing = (data.missingSecrets || []).map((k) => `${secretLabel(k)}(${k})`).join('、') || '相关配置';
  return `请帮我补充数据源提案（提案ID：${data.id}，名称：${name}）的配置，需要填入的密钥项是 ${missing}，我提供的值是：`;
}

interface ProposalSnapshot {
  id: string;
  target: 'custom' | 'wmshare_builtin';
  status: 'pending' | 'approved' | 'rejected' | 'superseded';
  version: number;
  draft: Record<string, any>;
  secretFilled: string[];
  requiredSecrets: string[];
  missingSecrets: string[];
  testReport: { ok?: boolean; summary?: string; endpoints?: any[] };
  decisionNote: string;
  appliedSourceId: string;
  updatedAt?: string;
}

export function DatasourceProposalCard({ data }: { data: ProposalSnapshot }) {
  const { toast } = useToast();
  const { openSettings } = useUi();
  const [localSnap, setLocalSnap] = useState<ProposalSnapshot | null>(null);
  const [secretInputs, setSecretInputs] = useState<Record<string, string>>({});
  const [allowPrivateChecked, setAllowPrivateChecked] = useState(false);
  const [expandedOps, setExpandedOps] = useState<Record<string, boolean>>({});
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectNote, setRejectNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    setLocalSnap(null);
  }, [data.status, data.version, data.updatedAt]);

  const snap = localSnap || data;
  const status = snap.status;
  const draft = snap.draft || {};
  const name = draft.name || '未命名数据源';
  const testReport = snap.testReport || {};
  const endpoints = (draft.endpoints || []) as any[];
  const requiredSecrets = snap.requiredSecrets || draft.requiredSecrets || [];
  const filledSet = new Set(snap.secretFilled || []);
  const missingSecrets = (snap.missingSecrets || []).filter((k) => !(secretInputs[k] || '').trim());

  if (status === 'superseded') {
    return (
      <div className="rounded-xl bg-neutral-50/70 border border-neutral-200/60 px-3 py-2 text-[11px] text-neutral-400 flex items-center gap-2" data-testid={`proposal-superseded-${snap.id}`}>
        <Database size={12} /> 数据源配置提案 v{snap.version}（{name}）已有更新版本，请在下方最新卡片确认
      </div>
    );
  }

  if (status === 'approved') {
    return (
      <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 px-3.5 py-3 space-y-2" data-testid={`proposal-approved-${snap.id}`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-900">
            <CheckCircle2 size={15} className="text-emerald-600" /> 已添加生效：{name}
          </div>
          <span className="text-[10px] text-emerald-700 bg-white/80 border border-emerald-200 rounded-full px-2 py-0.5">已写入白名单</span>
        </div>
        <div className="flex items-center justify-between text-[11px] text-emerald-800/80">
          <span>{snap.target === 'wmshare_builtin' ? 'wmshare 凭证已保存生效' : `开放接口 ${(draft.endpoints || []).length} 个，AI 正在继续完成后续操作`}</span>
          {snap.target !== 'wmshare_builtin' && (
            <button type="button" onClick={() => openSettings('datasources')} className="text-neutral-700 underline hover:text-neutral-900 cursor-pointer">在设置中管理</button>
          )}
        </div>
      </div>
    );
  }

  if (status === 'rejected') {
    return (
      <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-3.5 py-2.5 text-xs text-neutral-500 space-y-0.5" data-testid={`proposal-rejected-${snap.id}`}>
        <div className="font-medium text-neutral-700">已拒绝：{name}</div>
        {snap.decisionNote && <div className="text-[11px]">原因：{snap.decisionNote}</div>}
      </div>
    );
  }

  const submitDecision = async (decision: 'approve' | 'reject') => {
    setBusy(true);
    setErrorMsg('');
    try {
      const inlineSecrets: Record<string, string> = {};
      for (const [k, v] of Object.entries(secretInputs)) {
        if (v.trim()) inlineSecrets[k] = v.trim();
      }
      const overrides: Record<string, any> = {};
      if (allowPrivateChecked) overrides.security = { allowPrivateNetwork: true };

      const res = await apiPost<ProposalSnapshot>(`/api/agent/datasource-proposals/${encodeURIComponent(snap.id)}/decision`, {
        decision,
        note: decision === 'reject' ? rejectNote : '',
        inlineSecrets: decision === 'approve' ? inlineSecrets : undefined,
        overrides: decision === 'approve' ? overrides : undefined,
      });
      setSecretInputs({});
      setLocalSnap(res);
      if (decision === 'approve') {
        toast(`数据源「${name}」已添加并生效`, { type: 'success' });
      } else {
        toast('已拒绝该数据源提案');
      }
    } catch (err: any) {
      setErrorMsg(err.message || '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const handleAskAiHelp = () => {
    const text = buildProposalDraftPromptText(snap);
    window.dispatchEvent(new CustomEvent('wm:agent-draft', { detail: { text } }));
    toast('已在下方输入框填入引导语，请直接粘贴密钥文字并发送');
  };

  const testEpMap: Record<string, any> = {};
  for (const tr of testReport.endpoints || []) {
    testEpMap[tr.operation] = tr;
  }

  return (
    <div className="rounded-2xl border border-neutral-300 bg-white shadow-sm overflow-hidden" data-testid={`proposal-card-${snap.id}`}>
      <div className="px-4 py-3 bg-neutral-50 border-b border-neutral-100 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Database size={15} className="text-neutral-800 shrink-0" />
          <span className="text-xs font-semibold text-neutral-900">数据源配置确认</span>
          <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${snap.target === 'wmshare_builtin' ? 'bg-neutral-900 text-white' : 'bg-neutral-200/80 text-neutral-700'}`}>
            {snap.target === 'wmshare_builtin' ? '内置 wmshare' : '新数据源 · HTTP'}
          </span>
        </div>
        <span className="text-[11px] text-amber-700 flex items-center gap-1 shrink-0"><span className="w-1.5 h-1.5 rounded-full bg-amber-500" /> 待你确认</span>
      </div>

      <div className="p-4 space-y-3 text-xs">
        <div className="space-y-1">
          <div className="font-semibold text-neutral-900 text-[13px]">{name}</div>
          {draft.baseUrl && <div className="font-mono text-[11px] text-neutral-500 break-all">{draft.baseUrl}</div>}
          {snap.target === 'custom' && (
            <div className="text-[11px] text-neutral-500">
              鉴权方式：{draft.authType || 'none'} · 点击「允许添加」后写入白名单并开放以下 {endpoints.length} 个接口
            </div>
          )}
        </div>

        {requiredSecrets.length > 0 && (
          <div className="rounded-xl bg-neutral-50/80 border border-neutral-200/80 p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] font-medium text-neutral-700">
              <span className="flex items-center gap-1.5"><KeyRound size={12} /> 所需密钥凭证</span>
              <span className="text-[10px] text-neutral-500 font-normal">下方输入框填写不会发给 AI</span>
            </div>
            {missingSecrets.length > 0 && (
              <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200/70 rounded-lg px-2.5 py-1.5 leading-relaxed">
                还需要你填入：{missingSecrets.map(secretLabel).join('、')}。可直接在下方填入后点允许，或点「发给 AI 帮我填」把密钥发给我帮你填。
              </div>
            )}
            <div className="space-y-2">
              {requiredSecrets.map((key) => {
                const isFilled = filledSet.has(key);
                return (
                  <div key={key} className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-neutral-700">{secretLabel(key)} <span className="font-mono text-neutral-400 text-[10px]">({key})</span></span>
                      {isFilled && <span className="text-emerald-700 text-[10px]">已加密填入 ✓</span>}
                    </div>
                    <input
                      type="password"
                      value={secretInputs[key] || ''}
                      onChange={(e) => setSecretInputs((prev) => ({ ...prev, [key]: e.target.value }))}
                      placeholder={isFilled ? '已配置，留空保持不变；输入新值则覆盖' : `请输入 ${secretLabel(key)}`}
                      data-testid={`proposal-secret-input-${key}`}
                      className={`w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono outline-none ${isFilled ? 'border-neutral-200' : 'border-amber-300 bg-amber-50/30'}`}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {snap.target === 'wmshare_builtin' && (
          <div className={`rounded-xl p-2.5 text-[11px] border ${testReport.ok ? 'bg-emerald-50/60 border-emerald-200 text-emerald-800' : 'bg-amber-50/60 border-amber-200 text-amber-800'}`}>
            {testReport.summary || '点击允许后将写入配置'}
          </div>
        )}

        {snap.target === 'custom' && endpoints.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-neutral-700">接口白名单与真实试取预览</div>
            {endpoints.map((ep: any) => {
              const tr = testEpMap[ep.operation];
              const isOpen = Boolean(expandedOps[ep.operation]);
              return (
                <div key={ep.operation} className="rounded-xl border border-neutral-200/80 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setExpandedOps((prev) => ({ ...prev, [ep.operation]: !prev[ep.operation] }))}
                    className="w-full px-3 py-2 flex items-center justify-between gap-2 hover:bg-neutral-50 cursor-pointer text-left"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      {isOpen ? <ChevronDown size={13} className="text-neutral-400 shrink-0" /> : <ChevronRight size={13} className="text-neutral-400 shrink-0" />}
                      <span className="font-medium text-neutral-800 truncate">{ep.label || ep.operation}</span>
                      <code className="text-[10px] text-neutral-500 font-mono truncate">{ep.method || 'GET'} {ep.path || '/'}</code>
                    </div>
                    {tr && (
                      <span className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${tr.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-600'}`}>
                        {tr.ok ? (tr.message || '成功') : '试取未通'}
                      </span>
                    )}
                  </button>
                  {isOpen && (
                    <div className="px-3 pb-3 pt-1 border-t border-neutral-100 space-y-1.5 text-[11px]">
                      {ep.description && <p className="text-neutral-500">{ep.description}</p>}
                      {(ep.paramsSchema || []).length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {ep.paramsSchema.map((p: any) => (
                            <code key={p.name} className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-600 text-[10px]">{p.name}{p.required ? '*' : ''}</code>
                          ))}
                        </div>
                      )}
                      {tr && !tr.ok && (
                        <div className="text-red-600 bg-red-50 rounded p-2">{tr.message}{tr.hint ? `（建议：${tr.hint}）` : ''}</div>
                      )}
                      {tr && tr.ok && Array.isArray(tr.previewRows) && tr.previewRows.length > 0 && (
                        <div className="overflow-x-auto border border-neutral-100 rounded">
                          <table className="w-full text-[10px] font-mono text-left">
                            <thead className="bg-neutral-50 text-neutral-500">
                              <tr>{Object.keys(tr.previewRows[0]).slice(0, 5).map((k) => <th key={k} className="px-2 py-1 font-medium">{k}</th>)}</tr>
                            </thead>
                            <tbody>
                              {tr.previewRows.map((r: any, i: number) => (
                                <tr key={i} className="border-t border-neutral-100 text-neutral-700">
                                  {Object.keys(tr.previewRows[0]).slice(0, 5).map((k) => <td key={k} className="px-2 py-1 whitespace-nowrap">{String(r[k] ?? '')}</td>)}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {draft.needsPrivateNetworkConsent && !draft.security?.allowPrivateNetwork && (
          <label className="flex items-start gap-2 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5 cursor-pointer">
            <input type="checkbox" checked={allowPrivateChecked} onChange={(e) => setAllowPrivateChecked(e.target.checked)} className="mt-0.5" />
            <span><ShieldAlert size={12} className="inline mr-1" />该地址解析为内网/本机 IP，我确认它是可信的数据服务并允许后端访问它</span>
          </label>
        )}

        {errorMsg && (
          <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-[11px] text-red-700" data-testid="proposal-error-msg">{errorMsg}</div>
        )}
      </div>

      <div className="px-4 py-3 bg-neutral-50/70 border-t border-neutral-100 space-y-2.5">
        {rejectOpen && (
          <div className="flex items-center gap-2">
            <input value={rejectNote} onChange={(e) => setRejectNote(e.target.value)} placeholder="拒绝原因（可选，会告诉 AI）" className="flex-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs bg-white outline-none" />
            <button type="button" disabled={busy} onClick={() => submitDecision('reject')} className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs cursor-pointer disabled:opacity-50">确认拒绝</button>
            <button type="button" onClick={() => setRejectOpen(false)} className="px-2 py-1.5 text-neutral-500 cursor-pointer"><X size={14} /></button>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => (rejectOpen ? setRejectOpen(false) : setRejectOpen(true))}
            className="px-3 py-1.5 rounded-lg text-xs text-neutral-600 hover:bg-neutral-200/60 cursor-pointer"
            data-testid="proposal-reject-btn"
          >
            拒绝
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleAskAiHelp}
              title="在下方输入框生成引导语，粘贴密钥后发给 AI 帮你填"
              data-testid="proposal-ask-ai-btn"
              className="px-3 py-1.5 rounded-lg border border-neutral-200 bg-white hover:bg-neutral-100 text-xs font-medium text-neutral-800 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <MessageSquarePlus size={13} /> 发给 AI 帮我填
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => submitDecision('approve')}
              data-testid="proposal-approve-btn"
              className="px-4 py-1.5 rounded-lg bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} 允许添加
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
