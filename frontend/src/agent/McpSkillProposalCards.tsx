import React, { useEffect, useState } from 'react';
import { BookOpen, Check, CheckCircle2, Loader2, MessageSquarePlus, Server, Terminal, X } from 'lucide-react';
import { apiPost } from '../api/client';
import { useToast } from '../components/Toast';
import { useUi } from '../context/UiContext';

interface CommonSnap {
  id: string;
  target: string;
  status: 'pending' | 'approved' | 'rejected' | 'superseded';
  version: number;
  draft: Record<string, any>;
  secretFilled: string[];
  requiredSecrets: string[];
  missingSecrets: string[];
  testReport: { ok?: boolean; summary?: string; tools?: string[] };
  decisionNote: string;
  appliedSourceId: string;
  updatedAt?: string;
}

function useProposalDecision(data: CommonSnap) {
  const { toast } = useToast();
  const [localSnap, setLocalSnap] = useState<CommonSnap | null>(null);
  const [secretInputs, setSecretInputs] = useState<Record<string, string>>({});
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectNote, setRejectNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    setLocalSnap(null);
  }, [data.status, data.version, data.updatedAt]);

  const snap = localSnap || data;

  const submit = async (decision: 'approve' | 'reject') => {
    setBusy(true);
    setErrorMsg('');
    try {
      const inlineSecrets: Record<string, string> = {};
      for (const [k, v] of Object.entries(secretInputs)) {
        if (v.trim()) inlineSecrets[k] = v.trim();
      }
      const res = await apiPost<CommonSnap>(`/api/agent/datasource-proposals/${encodeURIComponent(snap.id)}/decision`, {
        decision,
        note: decision === 'reject' ? rejectNote : '',
        inlineSecrets: decision === 'approve' ? inlineSecrets : undefined,
      });
      setSecretInputs({});
      setLocalSnap(res);
      toast(decision === 'approve' ? '已确认添加并生效' : '已拒绝该提案', { type: decision === 'approve' ? 'success' : 'info' } as any);
    } catch (err: any) {
      setErrorMsg(err.message || '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  return { snap, secretInputs, setSecretInputs, rejectOpen, setRejectOpen, rejectNote, setRejectNote, busy, errorMsg, submit };
}

function StatusShell({ snap, title, icon, okLabel, settingsTab, children }: { snap: CommonSnap; title: string; icon: React.ReactNode; okLabel: string; settingsTab?: 'mcp' | 'skills'; children?: React.ReactNode }) {
  const { openSettings } = useUi();
  if (snap.status === 'superseded') {
    return <div className="rounded-xl bg-neutral-50/70 border border-neutral-200/60 px-3 py-2 text-[11px] text-neutral-400">配置提案 v{snap.version}（{snap.draft?.name || snap.draft?.target}）已有更新版本，请在下方最新卡片确认</div>;
  }
  if (snap.status === 'approved') {
    return (
      <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 px-3.5 py-3 space-y-1.5">
        <div className="flex items-center justify-between text-xs font-semibold text-emerald-900">
          <span className="flex items-center gap-2"><CheckCircle2 size={15} className="text-emerald-600" /> 已生效：{snap.draft?.name}</span>
          {settingsTab && <button type="button" onClick={() => openSettings(settingsTab)} className="text-[11px] text-neutral-700 underline cursor-pointer">在设置中查看</button>}
        </div>
        <div className="text-[11px] text-emerald-800/80">{okLabel}</div>
      </div>
    );
  }
  if (snap.status === 'rejected') {
    return <div className="rounded-xl border border-neutral-200 bg-neutral-50 px-3.5 py-2.5 text-xs text-neutral-500">已拒绝：{snap.draft?.name}{snap.decisionNote ? `（${snap.decisionNote}）` : ''}</div>;
  }
  return (
    <div className="rounded-2xl border border-neutral-300 bg-white shadow-sm overflow-hidden">
      <div className="px-4 py-2.5 bg-neutral-50 border-b border-neutral-100 flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs font-semibold text-neutral-900">{icon} {title}</div>
        <span className="text-[11px] text-amber-700">● 待你确认</span>
      </div>
      {children}
    </div>
  );
}

export function McpProposalCard({ data }: { data: CommonSnap }) {
  const st = useProposalDecision(data);
  const snap = st.snap;
  const draft = snap.draft || {};
  const tr = snap.testReport || {};

  const askAi = () => {
    const missing = snap.missingSecrets.length ? snap.missingSecrets.join('、') : '相关参数或密钥';
    window.dispatchEvent(new CustomEvent('wm:agent-draft', {
      detail: { text: `请帮我补充 MCP 配置提案（提案ID：${snap.id}，服务名：${draft.name}）的配置，需要补充 ${missing}。可用 supplement_datasource_proposal 工具的 secretEnv 或 secretHeaders 参数更新。我提供的值是：` },
    }));
  };

  return (
    <StatusShell snap={snap} title="MCP 服务添加确认" icon={<Server size={15} />} settingsTab="mcp" okLabel={`MCP「${draft.name}」已加入配置并启用，可在对话中使用`}>
      <div className="p-4 space-y-3 text-xs">
        <div>
          <div className="font-semibold text-[13px] text-neutral-900 flex items-center gap-2">
            {draft.name}
            <span className="px-1.5 py-0.5 rounded text-[10px] bg-neutral-100 border border-neutral-200 text-neutral-600">{draft.transport === 'http' ? 'HTTP' : 'stdio'}</span>
          </div>
          {draft.transport === 'http' ? (
            <p className="text-[11px] text-neutral-500 font-mono mt-1 break-all">URL：{draft.url}</p>
          ) : (
            <p className="text-[11px] text-neutral-500 font-mono mt-1 break-all flex items-start gap-1"><Terminal size={11} className="mt-0.5 shrink-0" /> {[draft.command, ...(draft.args || [])].join(' ')}</p>
          )}
          {draft.description && <p className="text-[11px] text-neutral-500 mt-1">{draft.description}</p>}
        </div>

        {tr.summary && (
          <div className={`rounded-xl p-2.5 text-[11px] border ${tr.ok ? 'bg-emerald-50/70 border-emerald-200 text-emerald-800' : 'bg-amber-50/70 border-amber-200 text-amber-800'}`}>
            <div>{tr.summary}</div>
            {tr.tools && tr.tools.length > 0 && (
              <div className="flex flex-wrap gap-1 mt-1.5">
                {tr.tools.slice(0, 24).map((t) => <code key={t} className="px-1.5 py-0.5 rounded bg-white border border-emerald-200 font-mono text-[10px]">{t}</code>)}
              </div>
            )}
          </div>
        )}

        {(snap.secretFilled.length > 0 || snap.missingSecrets.length > 0) && (
          <div className="rounded-xl bg-neutral-50 p-2.5 border border-neutral-200/80 space-y-1.5 text-[11px]">
            {snap.secretFilled.length > 0 && <div className="text-emerald-700">已加密填入密钥项：{snap.secretFilled.join('、')}</div>}
            {snap.missingSecrets.length > 0 && <div className="text-amber-800">还需补充密钥：{snap.missingSecrets.join('、')}（可在下方输入后直接点允许）</div>}
            {snap.missingSecrets.map((k) => (
              <input key={k} type="password" value={st.secretInputs[k] || ''} onChange={(e) => st.setSecretInputs((p) => ({ ...p, [k]: e.target.value }))} placeholder={`填入 ${k}`} className="w-full px-2.5 py-1.5 rounded-lg border border-amber-300 bg-white font-mono text-xs outline-none" />
            ))}
          </div>
        )}
      </div>

      <div className="px-4 py-3 bg-neutral-50/70 border-t border-neutral-100 space-y-2">
        {st.errorMsg && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-1.5 text-[11px] text-red-700">{st.errorMsg}</div>}
        {st.rejectOpen && (
          <div className="flex items-center gap-2">
            <input value={st.rejectNote} onChange={(e) => st.setRejectNote(e.target.value)} placeholder="拒绝原因（可选）" className="flex-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs bg-white outline-none" />
            <button type="button" disabled={st.busy} onClick={() => st.submit('reject')} className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs cursor-pointer">确认拒绝</button>
            <button type="button" onClick={() => st.setRejectOpen(false)} className="text-neutral-500 cursor-pointer"><X size={14} /></button>
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <button type="button" onClick={() => st.setRejectOpen((v) => !v)} className="px-3 py-1.5 rounded-lg text-xs text-neutral-600 hover:bg-neutral-200/60 cursor-pointer">拒绝</button>
          <div className="flex items-center gap-2">
            <button type="button" onClick={askAi} className="px-3 py-1.5 rounded-lg border border-neutral-200 bg-white text-xs font-medium cursor-pointer hover:bg-neutral-100 flex items-center gap-1">
              <MessageSquarePlus size={13} /> 发给 AI 帮我填
            </button>
            <button type="button" disabled={st.busy} onClick={() => st.submit('approve')} className="px-4 py-1.5 rounded-lg bg-neutral-900 text-white text-xs font-medium cursor-pointer hover:bg-neutral-800 disabled:opacity-50 flex items-center gap-1.5" data-testid="mcp-proposal-approve-btn">
              {st.busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} 允许添加
            </button>
          </div>
        </div>
      </div>
    </StatusShell>
  );
}

export function SkillProposalCard({ data }: { data: CommonSnap }) {
  const st = useProposalDecision(data);
  const [fullOpen, setFullOpen] = useState(false);
  const snap = st.snap;
  const draft = snap.draft || {};
  const blocked = Boolean(draft.blockedReason);

  return (
    <StatusShell snap={snap} title="Skill 导入确认" icon={<BookOpen size={15} />} settingsTab="skills" okLabel={`技能 ${draft.name} 已导入启用，可在输入框输入 / 选择它`}>
      <div className="p-4 space-y-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-[13px] text-neutral-900 font-mono">{draft.name}</span>
          {draft.willOverwrite && <span className="px-1.5 py-0.5 rounded text-[10px] bg-amber-100 text-amber-800">将覆盖同名技能</span>}
        </div>
        <p className="text-[11px] text-neutral-600 leading-relaxed">{draft.description}</p>

        {draft.blockedReason ? (
          <div className="rounded-xl bg-red-50 border border-red-200 p-2.5 text-[11px] text-red-700">{draft.blockedReason}</div>
        ) : (
          <div className={`rounded-xl p-2.5 text-[11px] border ${snap.testReport?.ok !== false ? 'bg-emerald-50/60 border-emerald-200 text-emerald-800' : 'bg-amber-50 border-amber-200 text-amber-800'}`}>
            {snap.testReport?.summary || '格式校验通过'} · 点击「允许添加」后立即生效
          </div>
        )}

        <div>
          <button type="button" onClick={() => setFullOpen((v) => !v)} className="text-[11px] text-neutral-600 hover:text-neutral-900 cursor-pointer">
            {fullOpen ? '▾ 收起 SKILL.md 正文' : '▸ 预览 SKILL.md 正文'}
          </button>
          {fullOpen && <pre className="mt-1.5 bg-neutral-950 text-neutral-200 rounded-lg p-3 max-h-60 overflow-auto text-[11px] font-mono whitespace-pre-wrap leading-relaxed">{draft.bodyPreview || ''}</pre>}
        </div>
      </div>

      <div className="px-4 py-3 bg-neutral-50/70 border-t border-neutral-100 space-y-2">
        {st.errorMsg && <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-1.5 text-[11px] text-red-700">{st.errorMsg}</div>}
        {st.rejectOpen && (
          <div className="flex items-center gap-2">
            <input value={st.rejectNote} onChange={(e) => st.setRejectNote(e.target.value)} placeholder="拒绝原因（可选）" className="flex-1 px-2.5 py-1.5 rounded-lg border border-neutral-200 text-xs bg-white outline-none" />
            <button type="button" disabled={st.busy} onClick={() => st.submit('reject')} className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs cursor-pointer">确认拒绝</button>
            <button type="button" onClick={() => st.setRejectOpen(false)} className="text-neutral-500 cursor-pointer"><X size={14} /></button>
          </div>
        )}
        <div className="flex items-center justify-between">
          <button type="button" onClick={() => st.setRejectOpen((v) => !v)} className="px-3 py-1.5 rounded-lg text-xs text-neutral-600 hover:bg-neutral-200/60 cursor-pointer">拒绝</button>
          <button type="button" disabled={st.busy || blocked} onClick={() => st.submit('approve')} className="px-4 py-1.5 rounded-lg bg-neutral-900 text-white text-xs font-medium cursor-pointer hover:bg-neutral-800 disabled:opacity-40 flex items-center gap-1.5" data-testid="skill-proposal-approve-btn">
            {st.busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} 允许添加
          </button>
        </div>
      </div>
    </StatusShell>
  );
}
