import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowUp, CheckCircle2, ChevronDown, ChevronRight, History, Loader2, RotateCcw, Square, Trash2, Wrench, X, XCircle } from 'lucide-react';
import { apiDelete, apiGet, apiPut } from '../api/client';
import type { AgentPublicSettings } from '../settings/AgentSettingsSection';
import { useUi } from '../context/UiContext';
import type { PageAggregate } from '../types/domain';
import { useAgentSession, type AgentItem } from './useAgentSession';
import { toolLabel } from './toolLabels';
import { MarkdownText } from './MarkdownText';

interface AgentStatus {
  available: boolean;
  piVersion?: string | null;
  piStatus?: { available: boolean; version?: string | null; mode: string; error?: string | null };
  activeProviderName?: string;
  activeModel?: string;
  ready: boolean;
}

const QUICK_PROMPTS = [
  '做一个贵州茅台和英伟达可切换的日 K 线卡片',
  '新增一个全市场涨跌温度卡放到左侧空白处',
  '帮我在当前页面底部加一个 A股行业涨幅排行表',
  '检查当前页面卡片的布局，帮我排得更整齐一些',
];

interface SessionSummary {
  sessionId: string;
  pageId: string;
  title: string;
  isStreaming: boolean;
  messageCount: number;
  updatedAt: string;
}

function formatSessionTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function AgentPanel({
  open,
  onClose,
  page,
  pendingPrompt,
  onConsumePendingPrompt,
}: {
  open: boolean;
  onClose: () => void;
  page: PageAggregate;
  pendingPrompt?: { text: string; nonce: number } | null;
  onConsumePendingPrompt?: () => void;
}) {
  const { openSettings } = useUi();
  const queryClient = useQueryClient();
  const [input, setInput] = useState('');
  const composingRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<SessionSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [switchingModel, setSwitchingModel] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const handledPromptNonceRef = useRef<number | null>(null);

  const { data: status } = useQuery({
    queryKey: ['agentStatus'],
    queryFn: () => apiGet<AgentStatus>('/api/agent/status'),
    enabled: open,
  });

  const ready = !!status?.ready;
  const { data: agentSettings } = useQuery({
    queryKey: ['agentSettings'],
    queryFn: () => apiGet<AgentPublicSettings>('/api/settings/agent'),
    enabled: open && ready,
  });
  const { items, isStreaming, initializing, error, setError, notices, sessionId, switchSession, sendMessage, abort, reset } = useAgentSession(page.id, open, ready);

  const activeModelObj = (agentSettings?.providers || [])
    .flatMap((p) => p.models)
    .find((m) => m.id === (agentSettings?.activeModel || status?.activeModel));
  const modelSwitchLabel = `${agentSettings?.activeModel || status?.activeModel || '选择模型'}${activeModelObj?.reasoning ? ' · 思考' : ''}`;

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 52), 160)}px`;
  }, [input, open, ready]);

  useEffect(() => {
    setHistoryOpen(false);
  }, [page.id, open]);

  useEffect(() => {
    if (!historyOpen) return;
    let cancelled = false;
    const load = () => {
      setHistoryLoading(true);
      apiGet<SessionSummary[]>(`/api/agent/sessions?pageId=${encodeURIComponent(page.id)}`)
        .then((list) => { if (!cancelled) setHistoryItems(Array.isArray(list) ? list : []); })
        .catch(() => {})
        .finally(() => { if (!cancelled) setHistoryLoading(false); });
    };
    load();
    const timer = window.setInterval(load, 5000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [historyOpen, page.id, sessionId]);

  useEffect(() => {
    if (open) queryClient.invalidateQueries({ queryKey: ['agentStatus'] });
  }, [open, queryClient]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[role="dialog"]')) return;
      if (historyOpen) {
        setHistoryOpen(false);
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, historyOpen]);

  useEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 260;
    if (nearBottom) el.scrollTop = el.scrollHeight;
  }, [items, open]);

  useEffect(() => {
    if (!open || !pendingPrompt) return;
    if (handledPromptNonceRef.current === pendingPrompt.nonce) return;
    if (!status) return;
    handledPromptNonceRef.current = pendingPrompt.nonce;
    const text = pendingPrompt.text.trim();
    if (text && ready && !isStreaming && !initializing) {
      void sendMessage(text);
    } else if (text) {
      setInput(text);
      window.setTimeout(() => inputRef.current?.focus(), 0);
    }
    onConsumePendingPrompt?.();
  }, [pendingPrompt, open, status, ready, isStreaming, initializing, sendMessage, onConsumePendingPrompt]);

  if (!open) return null;

  const handleSend = async () => {
    const text = input.trim();
    if (!text) return;
    setInput('');
    await sendMessage(text);
  };

  const handleStop = async () => {
    await abort();
  };

  return (
    <div
      className="fixed right-4 top-[68px] bottom-[88px] w-[min(440px,calc(100vw-32px))] z-40 bg-white rounded-2xl shadow-2xl border border-neutral-200 flex flex-col overflow-hidden"
      data-testid="agent-panel"
    >
      <div className="h-12 px-4 border-b border-neutral-100 flex items-center justify-between gap-2 bg-white shrink-0">
        <div className="min-w-0 text-xs font-semibold text-neutral-900 truncate" data-testid="agent-panel-title">
          {page.name}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            title="查看历史会话"
            data-testid="agent-history-btn"
            className={`px-2 py-1.5 rounded-lg text-[11px] flex items-center gap-1 cursor-pointer ${
              historyOpen ? 'bg-neutral-200 text-neutral-900' : 'text-neutral-600 hover:bg-neutral-200/70'
            }`}
          >
            <History size={12} /> 历史会话
          </button>
          <button
            type="button"
            onClick={reset}
            disabled={!ready}
            title="清空上下文，开启新对话"
            data-testid="agent-new-session"
            className="px-2 py-1.5 rounded-lg text-[11px] text-neutral-600 hover:bg-neutral-200/70 flex items-center gap-1 cursor-pointer disabled:opacity-40"
          >
            <RotateCcw size={12} /> 新对话
          </button>
          <button
            type="button"
            onClick={onClose}
            title="收起面板（任务在后台继续）"
            aria-label="关闭智能体面板"
            data-testid="agent-close-btn"
            className="p-1.5 rounded-lg text-neutral-500 hover:bg-neutral-200/70 hover:text-neutral-800 cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {historyOpen && (
        <>
          <div className="absolute inset-0 top-[49px] z-10" onClick={() => setHistoryOpen(false)} />
          <div className="absolute left-3 right-3 top-[50px] z-20 rounded-xl bg-white shadow-xl border border-neutral-200 flex flex-col max-h-[60%] overflow-hidden" data-testid="agent-history-panel">
            <div className="px-3.5 py-2.5 border-b border-neutral-100 flex items-center justify-between text-xs">
              <span className="font-semibold text-neutral-800">历史会话（当前看板）</span>
              <span className="text-[11px] text-neutral-400">{historyLoading && historyItems.length === 0 ? '加载中…' : `${historyItems.length} 个`}</span>
            </div>
            <div className="overflow-y-auto flex-1 p-1.5 space-y-0.5">
              {historyItems.length === 0 && !historyLoading ? (
                <div className="py-6 text-center text-xs text-neutral-400">暂无历史会话</div>
              ) : (
                historyItems.map((s) => {
                  const active = s.sessionId === sessionId;
                  return (
                    <div
                      key={s.sessionId}
                      className={`group flex items-center gap-2 rounded-lg px-2.5 py-2 cursor-pointer ${
                        active ? 'bg-neutral-100' : 'hover:bg-neutral-50'
                      }`}
                      data-testid="agent-history-item"
                      onClick={() => { switchSession(s.sessionId); setHistoryOpen(false); }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-xs text-neutral-800 truncate flex items-center gap-1.5">
                          <span className="truncate">{s.title || '新对话'}</span>
                          {s.isStreaming && <span className="shrink-0 w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" title="正在生成中" />}
                        </div>
                        <div className="text-[10px] text-neutral-400 mt-0.5">
                          {formatSessionTime(s.updatedAt)} · {s.messageCount} 条{active ? ' · 当前' : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        title="删除这条历史会话"
                        onClick={async (e) => {
                          e.stopPropagation();
                          await apiDelete(`/api/agent/sessions/${encodeURIComponent(s.sessionId)}`).catch(() => {});
                          setHistoryItems((prev) => prev.filter((x) => x.sessionId !== s.sessionId));
                          if (active) reset();
                        }}
                        className="p-1 rounded text-neutral-300 hover:text-red-600 hover:bg-red-50 opacity-60 group-hover:opacity-100 cursor-pointer shrink-0"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </>
      )}

      {!ready ? (
        <div className="flex-1 flex items-center justify-center p-5">
          <div className="w-full rounded-2xl border border-neutral-200 bg-neutral-50/70 p-4 space-y-3">
            <div className="text-xs font-semibold text-neutral-800 flex items-center gap-1.5">
              <AlertTriangle size={14} className="text-amber-600" />
              需要先配置模型供应商与密钥
            </div>
            {status && !status.available ? (
              <div className="text-xs text-red-600 leading-relaxed">
                {status.piStatus?.error || '未检测到 Pi 运行时。请在项目 agent-runtime 目录执行 npm install --ignore-scripts 并确保 Node ≥ 22.19。'}
              </div>
            ) : (
              <ol className="text-[11px] text-neutral-600 leading-relaxed list-decimal pl-4 space-y-1">
                <li>在「设置 → AI 智能体 (Pi)」点击「添加供应商」</li>
                <li>填写 Base URL、API Key 和模型 ID（上下文默认 1M、最大输出默认 128k）</li>
                <li>保存后即可直接让 AI 帮你做页面、写卡片、接 wmshare 数据</li>
              </ol>
            )}
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => openSettings('agent')}
                data-testid="agent-go-settings-btn"
                className="px-3 py-2 rounded-xl bg-neutral-900 text-white text-xs hover:bg-neutral-800 cursor-pointer"
              >
                去设置配置模型
              </button>
              <button
                type="button"
                onClick={() => queryClient.invalidateQueries({ queryKey: ['agentStatus'] })}
                className="px-3 py-2 rounded-xl border border-neutral-200 bg-white text-xs hover:bg-neutral-100 cursor-pointer"
              >
                刷新状态
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 space-y-3 bg-white" data-testid="agent-messages">
            {items.length === 0 && !initializing && (
              <div className="pt-4 pb-2 px-1 space-y-3">
                <div className="text-xs text-neutral-700 font-medium">我可以直接帮你搭建当前看板</div>
                <p className="text-[11px] text-neutral-500 leading-relaxed">
                  我会先检索并试取 wmshare 真实数据接口，再编写卡片并自动放上画布；数据异常时卡片会如实报错并提供重试，绝不使用假数据。
                </p>
                <div className="flex flex-col gap-1.5">
                  {QUICK_PROMPTS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => setInput(q)}
                      className="text-left px-3 py-2 rounded-xl border border-neutral-200 bg-neutral-50/60 hover:bg-neutral-100 text-[11px] text-neutral-700 cursor-pointer"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {items.map((item, idx) => (
              <ItemView key={item.id} item={item} isLast={idx === items.length - 1} isStreaming={isStreaming} />
            ))}

            {initializing && (
              <div className="flex items-center gap-2 text-xs text-neutral-500 py-3">
                <Loader2 size={14} className="animate-spin" /> 正在启动智能体运行时…
              </div>
            )}

            {notices.map((n) => (
              <div key={n.id} className="rounded-xl px-3 py-2 text-[11px] bg-amber-50 border border-amber-200 text-amber-800">{n.text}</div>
            ))}

            {error && (
              <div className="rounded-xl px-3 py-2.5 text-xs bg-red-50 border border-red-200 text-red-700 flex items-start justify-between gap-2" data-testid="agent-error-banner">
                <span className="whitespace-pre-wrap break-words leading-relaxed">{error}</span>
                <button type="button" onClick={() => setError(null)} className="shrink-0 text-red-400 hover:text-red-700 cursor-pointer"><X size={14} /></button>
              </div>
            )}
          </div>

          <div className="px-3 pb-3 pt-2 bg-white">
            <div className="rounded-2xl border border-neutral-200 bg-white transition-shadow focus-within:border-neutral-400 focus-within:ring-2 focus-within:ring-neutral-100" data-testid="agent-composer-box">
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onCompositionStart={() => { composingRef.current = true; }}
                onCompositionEnd={() => { composingRef.current = false; }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !composingRef.current && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                rows={2}
                placeholder={isStreaming ? '正在生成中，输入追加指令后按 Enter 发送…' : '描述你想做的卡片、页面或调整…'}
                data-testid="agent-input"
                className="w-full px-3.5 pt-3 pb-1.5 text-[13px] bg-transparent outline-none resize-none leading-relaxed block placeholder:text-neutral-400"
              />
              <div className="flex items-center justify-between px-2.5 pb-2.5 pt-0.5 gap-2">
                <div className="relative min-w-0">
                  <button
                    type="button"
                    onClick={() => setModelMenuOpen((v) => !v)}
                    title="切换当前使用的模型"
                    data-testid="agent-model-switch-btn"
                    className="max-w-full px-2 py-1 rounded-lg text-xs text-neutral-700 hover:bg-neutral-100 flex items-center gap-1 cursor-pointer"
                  >
                    <span className="truncate font-mono text-[11px]">{modelSwitchLabel}</span>
                    <ChevronDown size={12} className="text-neutral-400 shrink-0" />
                  </button>
                  {modelMenuOpen && (
                    <>
                      <div className="fixed inset-0 z-30" onClick={() => setModelMenuOpen(false)} />
                      <div className="absolute bottom-full left-0 mb-1.5 w-60 max-h-56 overflow-y-auto rounded-xl bg-white shadow-xl border border-neutral-200 p-1 z-40" data-testid="agent-model-switch-menu">
                        {(agentSettings?.providers || []).flatMap((p) =>
                          p.models.map((m) => {
                            const selected = agentSettings?.activeProviderId === p.id && agentSettings?.activeModel === m.id;
                            return (
                              <button
                                key={`${p.id}-${m.id}`}
                                type="button"
                                disabled={switchingModel}
                                onClick={async () => {
                                  setModelMenuOpen(false);
                                  if (selected) return;
                                  setSwitchingModel(true);
                                  try {
                                    await apiPut('/api/settings/agent/active', { providerId: p.id, model: m.id });
                                    await queryClient.invalidateQueries({ queryKey: ['agentSettings'] });
                                    await queryClient.invalidateQueries({ queryKey: ['agentStatus'] });
                                  } catch (err: any) {
                                    setError(err?.message || '切换模型失败');
                                  } finally {
                                    setSwitchingModel(false);
                                  }
                                }}
                                className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between gap-2 cursor-pointer ${
                                  selected ? 'bg-neutral-100 font-semibold text-neutral-900' : 'text-neutral-700 hover:bg-neutral-50'
                                }`}
                              >
                                <span className="font-mono truncate">{m.id}</span>
                                <span className="text-[10px] text-neutral-400 shrink-0">{p.name}{m.reasoning ? ' · 思考' : ''}</span>
                              </button>
                            );
                          }),
                        )}
                        {!(agentSettings?.providers || []).length && (
                          <div className="px-2.5 py-2 text-[11px] text-neutral-400">暂无可用模型</div>
                        )}
                      </div>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {isStreaming ? (
                    <>
                      <button
                        type="button"
                        onClick={handleSend}
                        disabled={!input.trim()}
                        title="追加引导指令（也可直接按 Enter）"
                        className="px-2 py-1 rounded-lg text-[11px] text-neutral-600 hover:bg-neutral-100 disabled:opacity-40 cursor-pointer"
                      >
                        追加
                      </button>
                      <button
                        type="button"
                        onClick={handleStop}
                        title="停止生成"
                        aria-label="停止生成"
                        data-testid="agent-stop-btn"
                        className="h-8 w-8 rounded-full bg-red-600 text-white hover:bg-red-700 flex items-center justify-center cursor-pointer"
                      >
                        <Square size={12} fill="currentColor" />
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={!input.trim()}
                      onClick={handleSend}
                      title="发送（Enter）"
                      aria-label="发送消息"
                      data-testid="agent-send-btn"
                      className="h-8 w-8 rounded-full bg-neutral-900 text-white hover:bg-neutral-700 disabled:bg-neutral-100 disabled:text-neutral-400 flex items-center justify-center cursor-pointer transition-colors"
                    >
                      <ArrowUp size={16} strokeWidth={2.5} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function ItemView({ item, isLast, isStreaming }: { item: AgentItem; isLast: boolean; isStreaming: boolean }) {
  if (item.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[86%] rounded-2xl rounded-br-md bg-neutral-900 text-white px-3.5 py-2 text-xs whitespace-pre-wrap break-words leading-relaxed">
          {item.text}
        </div>
      </div>
    );
  }

  if (item.role === 'tool') {
    const running = item.status === 'running';
    const failed = item.status === 'error' || item.toolOk === false;
    return (
      <div className="max-w-[94%] rounded-xl border border-neutral-200 bg-neutral-50/70 px-3 py-2 text-xs" data-testid={`agent-tool-${item.toolName}`}>
        <details>
          <summary className="cursor-pointer list-none flex items-center gap-2 select-none">
            {running ? (
              <Loader2 size={13} className="animate-spin text-neutral-500 shrink-0" />
            ) : failed ? (
              <XCircle size={13} className="text-red-500 shrink-0" />
            ) : (
              <CheckCircle2 size={13} className="text-emerald-600 shrink-0" />
            )}
            <Wrench size={11} className="text-neutral-400 shrink-0" />
            <span className="font-medium text-neutral-800">{toolLabel(item.toolName)}</span>
            <span className="text-[10px] text-neutral-400 font-mono truncate flex-1">{item.toolName}</span>
            <ChevronRight size={12} className="text-neutral-400 shrink-0" />
          </summary>
          <div className="mt-2 pt-2 border-t border-neutral-200/70 space-y-1.5 text-[11px] font-mono text-neutral-600 break-all">
            {item.argsSummary && <div><span className="text-neutral-400 font-sans">参数：</span>{item.argsSummary}</div>}
            {item.toolResultSummary && <div className={failed ? 'text-red-600' : ''}><span className="text-neutral-400 font-sans">结果：</span>{item.toolResultSummary}</div>}
          </div>
        </details>
      </div>
    );
  }

  const text = item.text || '';
  if (!text && !item.thinking && isLast && isStreaming) {
    return (
      <div className="flex items-center gap-2 text-xs text-neutral-500 px-1 py-1">
        <Loader2 size={13} className="animate-spin" /> 正在思考与规划…
      </div>
    );
  }
  return (
    <div className="flex justify-start">
      <div className="max-w-[92%] rounded-2xl rounded-bl-md bg-neutral-100 text-neutral-800 px-3.5 py-2.5 text-xs leading-relaxed" data-testid="agent-assistant-msg">
        {item.thinking ? (
          <details className="mb-1.5 text-[11px] text-neutral-500">
            <summary className="cursor-pointer">思考过程</summary>
            <div className="mt-1 opacity-80 whitespace-pre-wrap break-words leading-relaxed">{item.thinking}</div>
          </details>
        ) : null}
        <MarkdownText content={text} />
        {isLast && isStreaming && <span className="inline-block w-1.5 h-3.5 bg-neutral-500 mt-1 align-middle animate-pulse" />}
      </div>
    </div>
  );
}
