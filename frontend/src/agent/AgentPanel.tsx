import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowUp, CheckCircle2, ChevronDown, ChevronRight, FileText, History, Image as ImageIcon, LayoutGrid, Loader2, Paperclip, Plus, Sparkles, Square, SquareMousePointer, Trash2, Wrench, X, XCircle } from 'lucide-react';
import { apiDelete, apiGet, apiPut } from '../api/client';
import type { AgentPublicSettings } from '../settings/AgentSettingsSection';
import { useUi } from '../context/UiContext';
import type { PageAggregate } from '../types/domain';
import { useAgentSession, type AgentItem } from './useAgentSession';
import { toolLabel } from './toolLabels';
import { MarkdownText } from './MarkdownText';
import { ComposerAttachment, IMAGE_ACCEPT, FILE_ACCEPT, canSubmitComposer, compressImageFile, formatBytes, isImageFile, uploadAttachment } from './attachments';
import { isElementPickerActive, openElementChipEditor, subscribeElementPickerActive, toggleElementPicker } from './elementPickerBus';
import { type ElementChipItem } from './elementPicker';
import { buildRichPrompt, parseUserMessageSegments } from './elementRefFormat';
import { clearEditorContent, getChipElementMeta, insertChipIntoEditor, insertTextIntoEditor, isRangeInside, serializeComposerEditor, setEditorPlainText, updateChipNode } from './richComposer';
import { DatasourceProposalCard } from './DatasourceProposalCard';
import { McpProposalCard, SkillProposalCard } from './McpSkillProposalCards';
import { extractSkillNamesFromEditor, filterSkillsForSlash, findSlashTrigger, insertSkillChipIntoEditor, skillDisplayLabel, type SkillOption } from './skillSlashMenu';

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
  pendingPrompt?: { text: string; nonce: number; attachmentIds?: string[] } | null;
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
  const inputRef = useRef<HTMLDivElement | null>(null);
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [chipCount, setChipCount] = useState(0);
  const [skillChips, setSkillChips] = useState<string[]>([]);
  const [slashOpen, setSlashOpen] = useState(false);
  const [slashQuery, setSlashQuery] = useState('');
  const [slashActive, setSlashActive] = useState(0);
  const slashRangeRef = useRef<Range | null>(null);
  const slashLastQueryRef = useRef<string | null>(null);
  const slashDismissKeyRef = useRef<string>('');
  const savedRangeRef = useRef<Range | null>(null);
  const pendingChipQueueRef = useRef<ElementChipItem[]>([]);
  const attachmentsRef = useRef<ComposerAttachment[]>(attachments);
  attachmentsRef.current = attachments;
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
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
  const activeModelSpec = (agentSettings?.providers || [])
    .find((pr) => pr.id === agentSettings?.activeProviderId)?.models
    ?.find((m) => m.id === agentSettings?.activeModel);
  const imageCapable = activeModelSpec?.image === true;
  const canSend = canSubmitComposer(input, attachments, imageCapable, chipCount + skillChips.length);
  const isEditorEmpty = !input.trim() && chipCount === 0 && skillChips.length === 0;

  const { data: slashSkillsData } = useQuery({
    queryKey: ['agentSkills'],
    queryFn: () => apiGet<SkillOption[]>('/api/agent/skills'),
    enabled: open,
    staleTime: 15000,
  });
  const filteredSlashSkills = filterSkillsForSlash(slashSkillsData || [], slashQuery);

  useEffect(() => {
    if (!slashOpen) return;
    const el = document.querySelector('[data-testid="slash-skill-menu"] [data-slash-active="1"]');
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [slashActive, slashOpen, slashQuery]);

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
      if (isElementPickerActive()) return;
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
    setAttachments((prev) => {
      prev.forEach((a) => { if (a.localPreviewUrl) URL.revokeObjectURL(a.localPreviewUrl); });
      return [];
    });
    setAttachMenuOpen(false);
  }, [page.id, sessionId]);

  useEffect(() => {
    clearEditor();
  }, [page.id]);

  useEffect(() => {
    const onChipAdd = (ev: Event) => {
      const chip = (ev as CustomEvent<{ chip?: ElementChipItem }>).detail?.chip;
      if (!chip) return;
      pendingChipQueueRef.current.push(chip);
      flushPendingChips();
      window.setTimeout(() => flushPendingChips(), 80);
    };
    window.addEventListener('wm:element-chip-add', onChipAdd);
    return () => window.removeEventListener('wm:element-chip-add', onChipAdd);
  }, [setError]);

  useEffect(() => {
    if (open) flushPendingChips();
  }, [open, ready]);

  const addFilesRef = useRef<(files: File[]) => void>(() => {});
  useEffect(() => {
    const onDraft = (ev: Event) => {
      const detail = (ev as CustomEvent<{ text?: string; files?: File[] }>).detail || {};
      const text = typeof detail.text === 'string' ? detail.text.trim() : '';
      if (text) appendDraftText(text);
      if (Array.isArray(detail.files) && detail.files.length) {
        addFilesRef.current(detail.files);
      }
      window.setTimeout(() => inputRef.current?.focus(), 60);
    };
    window.addEventListener('wm:agent-draft', onDraft);
    return () => window.removeEventListener('wm:agent-draft', onDraft);
  }, []);

  const [pickerActive, setPickerActive] = useState(false);
  useEffect(() => subscribeElementPickerActive(setPickerActive), []);

  useEffect(() => {
    if (!open || !pendingPrompt) return;
    if (handledPromptNonceRef.current === pendingPrompt.nonce) return;
    if (!status) return;
    handledPromptNonceRef.current = pendingPrompt.nonce;
    const text = pendingPrompt.text.trim();
    if (text && ready && !isStreaming && !initializing) {
      const attIds = Array.isArray(pendingPrompt.attachmentIds) ? pendingPrompt.attachmentIds.filter(Boolean) : [];
      if (attIds.length) void sendMessage(text, attIds);
      else void sendMessage(text);
    } else if (text) {
      window.setTimeout(() => applyPlainTextToEditor(text), 0);
    }
    onConsumePendingPrompt?.();
  }, [pendingPrompt, open, status, ready, isStreaming, initializing, sendMessage, onConsumePendingPrompt]);

  function syncEditorState() {
    const editor = inputRef.current;
    if (!editor) return;
    const ser = serializeComposerEditor(editor);
    setInput(ser.plainText);
    setChipCount(ser.chips.length);
    setSkillChips(extractSkillNamesFromEditor(editor));
  }

  function closeSlashMenu() {
    setSlashOpen(false);
    slashRangeRef.current = null;
    slashLastQueryRef.current = null;
  }

  function updateSlashMenuFromCaret() {
    if (composingRef.current) return;
    const editor = inputRef.current;
    const sel = window.getSelection();
    if (!editor || !sel || !sel.rangeCount) { closeSlashMenu(); return; }
    const r = sel.getRangeAt(0);
    if (!r.collapsed || !editor.contains(r.startContainer) || r.startContainer.nodeType !== Node.TEXT_NODE) {
      if (slashOpen) closeSlashMenu();
      return;
    }
    const node = r.startContainer as Text;
    const before = (node.textContent || '').slice(0, r.startOffset);
    const match = findSlashTrigger(before);
    if (!match) {
      slashDismissKeyRef.current = '';
      if (slashOpen) closeSlashMenu();
      return;
    }
    if (slashDismissKeyRef.current && slashDismissKeyRef.current === before) return;
    const delRange = document.createRange();
    delRange.setStart(node, match.start);
    delRange.setEnd(node, r.startOffset);
    slashRangeRef.current = delRange;
    if (slashLastQueryRef.current !== match.query) {
      slashLastQueryRef.current = match.query;
      setSlashActive(0);
    }
    setSlashQuery(match.query);
    setSlashOpen(true);
  }

  function chooseSlashSkill(skill: SkillOption) {
    const editor = inputRef.current;
    if (!editor) return;
    let range = slashRangeRef.current;
    try {
      if (!range || !editor.contains(range.startContainer)) range = null;
    } catch {
      range = null;
    }
    insertSkillChipIntoEditor(editor, skill.name, skillDisplayLabel(skill), range || undefined);
    syncEditorState();
    closeSlashMenu();
    slashDismissKeyRef.current = '';
    editor.focus();
  }

  function saveCaretRange() {
    const editor = inputRef.current;
    const sel = window.getSelection();
    if (!editor || !sel || sel.rangeCount === 0) return;
    const r = sel.getRangeAt(0);
    if (isRangeInside(editor, r)) savedRangeRef.current = r.cloneRange();
  }

  function clearEditor() {
    const editor = inputRef.current;
    if (editor) clearEditorContent(editor);
    setInput('');
    setChipCount(0);
    setSkillChips([]);
    closeSlashMenu();
    slashDismissKeyRef.current = '';
    savedRangeRef.current = null;
  }

  function applyPlainTextToEditor(text: string) {
    const editor = inputRef.current;
    if (!editor) return;
    savedRangeRef.current = setEditorPlainText(editor, text);
    syncEditorState();
    editor.focus();
  }

  function appendDraftText(text: string) {
    const editor = inputRef.current;
    if (!editor) return;
    const cur = serializeComposerEditor(editor).inlineText;
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    savedRangeRef.current = insertTextIntoEditor(editor, (cur ? '\n\n' : '') + text, range);
    syncEditorState();
    editor.focus();
  }

  function flushPendingChips() {
    const editor = inputRef.current;
    if (!editor || !pendingChipQueueRef.current.length) return;
    const existing = Array.from(editor.querySelectorAll('[data-chip-id]'))
      .map((n) => getChipElementMeta(n))
      .filter((c): c is ElementChipItem => !!c);
    const queue = pendingChipQueueRef.current;
    pendingChipQueueRef.current = [];
    for (const chip of queue) {
      if (existing.length >= 8) {
        setError('单条消息最多添加 8 个标注');
        break;
      }
      const dupCard = chip.kind === 'card' && chip.info.placementId && existing.some((c) => c.kind === 'card' && c.info.placementId === chip.info.placementId);
      if (dupCard) continue;
      if (existing.some((c) => c.id === chip.id)) continue;
      savedRangeRef.current = insertChipIntoEditor(editor, chip, savedRangeRef.current);
      existing.push(chip);
    }
    syncEditorState();
    editor.focus();
  }

  function handleEditorClick(e: React.MouseEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement;
    const skillRemoveBtn = target.closest('[data-skill-remove]');
    if (skillRemoveBtn) {
      skillRemoveBtn.closest('[data-skill-chip]')?.remove();
      syncEditorState();
      inputRef.current?.focus();
      return;
    }
    if (target.closest('[data-skill-chip]')) return;
    const removeBtn = target.closest('[data-chip-remove]');
    if (removeBtn) {
      const chipNode = removeBtn.closest('[data-chip-id]');
      chipNode?.remove();
      syncEditorState();
      saveCaretRange();
      return;
    }
    const chipNode = target.closest('[data-chip-id]');
    if (chipNode) {
      const meta = getChipElementMeta(chipNode);
      if (!meta) return;
      const node = chipNode;
      openElementChipEditor({
        chip: meta,
        onSave: (nextComment) => {
          updateChipNode(node, { ...meta, comment: nextComment });
          syncEditorState();
          inputRef.current?.focus();
        },
        onRemove: () => {
          node.remove();
          syncEditorState();
        },
      });
    }
  }

  function handleEditorPaste(e: React.ClipboardEvent<HTMLDivElement>) {
    const files: File[] = [];
    const items = e.clipboardData?.items;
    if (items) {
      for (let i = 0; i < items.length; i++) {
        if (items[i].kind === 'file') {
          const f = items[i].getAsFile();
          if (f && isImageFile(f)) files.push(f);
        }
      }
    }
    e.preventDefault();
    if (files.length) {
      addFiles(files);
      return;
    }
    const text = e.clipboardData?.getData('text/plain') || '';
    const editor = inputRef.current;
    if (text && editor) {
      savedRangeRef.current = insertTextIntoEditor(editor, text, savedRangeRef.current);
      syncEditorState();
    }
  }

  const handleSend = async () => {
    const editor = inputRef.current;
    const ser = editor ? serializeComposerEditor(editor) : { inlineText: input, chips: [], plainText: input };
    const selectedSkillNames = extractSkillNamesFromEditor(editor);
    if (!canSubmitComposer(ser.plainText, attachments, imageCapable, ser.chips.length + selectedSkillNames.length)) return;
    closeSlashMenu();
    const text = buildRichPrompt(ser.inlineText, ser.chips, {
      pageTitle: document.title,
      pageUrl: window.location.href,
      capturedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      dpr: window.devicePixelRatio || 1,
    });
    const ids = attachments.filter((a) => a.status === 'ready' && a.meta).map((a) => a.meta!.id);
    const releaseUrls = attachments.map((a) => a.localPreviewUrl).filter(Boolean) as string[];
    clearEditor();
    setAttachments([]);
    releaseUrls.forEach((u) => URL.revokeObjectURL(u));
    await sendMessage(text, ids, selectedSkillNames);
  };

  const handleStop = async () => {
    await abort();
  };

  const addFiles = (fileList: FileList | File[]) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    let snapshot = [...attachmentsRef.current];
    const tasks: Array<{ localId: string; file: File; isImg: boolean }> = [];

    for (const file of files) {
      const img = isImageFile(file);
      const curImgCount = snapshot.filter((a) => isImgAttachment(a)).length;
      if (snapshot.length >= 8) {
        setError('单条消息最多附带 8 个附件');
        break;
      }
      if (img && curImgCount >= 4) {
        setError('单条消息最多附带 4 张图片');
        continue;
      }
      if (!img && file.size > 10 * 1024 * 1024) {
        setError(`文件「${file.name}」超过 10MB 上限`);
        continue;
      }
      if (img && file.size > 20 * 1024 * 1024) {
        setError(`图片「${file.name}」超过 20MB 上限`);
        continue;
      }
      const localId = `catt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const ph: ComposerAttachment = {
        localId,
        status: 'uploading',
        fileName: file.name || (img ? '粘贴图片.png' : '文件'),
        size: file.size,
        localPreviewUrl: img ? URL.createObjectURL(file) : undefined,
      };
      snapshot.push(ph);
      tasks.push({ localId, file, isImg: img });
    }
    setAttachments(snapshot);

    for (const t of tasks) {
      void (async () => {
        try {
          const toUpload = t.isImg ? await compressImageFile(t.file, 1568) : t.file;
          const meta = await uploadAttachment(toUpload);
          setAttachments((prev) => prev.map((a) => {
            if (a.localId !== t.localId) return a;
            if (a.localPreviewUrl) URL.revokeObjectURL(a.localPreviewUrl);
            return { ...a, status: 'ready', meta, localPreviewUrl: undefined, size: meta.size };
          }));
        } catch (err: any) {
          setAttachments((prev) => prev.map((a) => (a.localId === t.localId ? { ...a, status: 'error', errorMsg: err?.message || '上传失败' } : a)));
        }
      })();
    }
  };

  addFilesRef.current = addFiles;

  if (!open) return null;

  const removeAttachment = (localId: string) => {
    const target = attachmentsRef.current.find((a) => a.localId === localId);
    if (target?.localPreviewUrl) URL.revokeObjectURL(target.localPreviewUrl);
    setAttachments((prev) => prev.filter((a) => a.localId !== localId));
  };

  return (
    <div
      className={`fixed right-4 top-[68px] bottom-[88px] w-[min(440px,calc(100vw-32px))] z-40 bg-white rounded-2xl shadow-2xl border border-neutral-200 flex-col overflow-hidden ${pickerActive ? 'hidden' : 'flex'}`}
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
            onClick={() => { clearEditor(); reset(); }}
            disabled={!ready}
            title="清空上下文，开启新对话"
            data-testid="agent-new-session"
            className="px-2 py-1.5 rounded-lg text-[11px] text-neutral-600 hover:bg-neutral-200/70 flex items-center gap-1 cursor-pointer disabled:opacity-40"
          >
            <Plus size={13} strokeWidth={2.4} /> 新对话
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
                      onClick={() => { clearEditor(); switchSession(s.sessionId); setHistoryOpen(false); }}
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
                          if (active) { clearEditor(); reset(); }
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
                      onClick={() => applyPlainTextToEditor(q)}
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
            <div
              className={`rounded-2xl border border-neutral-200 bg-white transition-shadow focus-within:border-neutral-400 focus-within:ring-2 focus-within:ring-neutral-100 ${dragOver ? 'ring-2 ring-neutral-300 border-neutral-400' : ''}`}
              data-testid="agent-composer-box"
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={(e) => { if (e.currentTarget === e.target) setDragOver(false); }}
              onDrop={(e) => { e.preventDefault(); setDragOver(false); if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files); }}
            >
              <input ref={imageInputRef} type="file" accept={IMAGE_ACCEPT} multiple data-testid="composer-image-input" className="hidden" onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />
              <input ref={fileInputRef} type="file" accept={FILE_ACCEPT} multiple data-testid="composer-file-input" className="hidden" onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }} />

              {dragOver && (
                <div className="mx-3 mt-2.5 rounded-lg bg-neutral-50 border border-dashed border-neutral-300 px-3 py-1.5 text-center text-[11px] text-neutral-600">松开鼠标添加图片或文件到当前消息</div>
              )}

              {attachments.length > 0 && (
                <div className="px-3 pt-2.5 flex flex-wrap gap-2" data-testid="composer-attachments">
                  {attachments.map((item) => {
                    const isImg = isImgAttachment(item);
                    if (isImg) {
                      return (
                        <div key={item.localId} className={`relative h-16 w-16 rounded-lg overflow-hidden border bg-neutral-100 ${item.status === 'error' ? 'border-red-300' : 'border-neutral-200'}`} title={item.errorMsg || item.fileName}>
                          {(item.localPreviewUrl || item.meta?.url) && (
                            <img src={item.localPreviewUrl || item.meta!.url} alt={item.fileName} className="h-full w-full object-cover" />
                          )}
                          {item.status === 'uploading' && (
                            <div className="absolute inset-0 bg-black/35 flex items-center justify-center text-white"><Loader2 size={16} className="animate-spin" /></div>
                          )}
                          {item.status === 'error' && (
                            <div className="absolute inset-x-0 bottom-0 bg-red-600/90 text-white text-[10px] text-center py-0.5">失败</div>
                          )}
                          <button type="button" onClick={() => removeAttachment(item.localId)} aria-label="移除该图片" className="absolute right-0.5 top-0.5 h-4 w-4 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-black/80 cursor-pointer"><X size={11} /></button>
                        </div>
                      );
                    }
                    return (
                      <div key={item.localId} className={`flex items-center gap-1.5 pl-2 pr-1 py-1.5 rounded-lg border text-[11px] max-w-[230px] ${item.status === 'error' ? 'border-red-300 bg-red-50 text-red-700' : 'border-neutral-200 bg-neutral-50 text-neutral-700'}`} title={item.errorMsg || item.fileName}>
                        <FileText size={13} className="shrink-0 text-neutral-500" />
                        <span className="truncate">{item.fileName}</span>
                        <span className="text-neutral-400 shrink-0">{item.status === 'uploading' ? '…' : formatBytes(item.meta?.size ?? item.size)}</span>
                        <button type="button" onClick={() => removeAttachment(item.localId)} aria-label="移除该文件" className="p-0.5 rounded hover:bg-black/5 text-neutral-400 hover:text-neutral-700 cursor-pointer"><X size={12} /></button>
                      </div>
                    );
                  })}
                </div>
              )}

              {attachments.some((a) => isImgAttachment(a)) && !imageCapable && (
                <div className="mx-3 mt-2 rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-2 text-[11px] text-amber-800 flex items-center justify-between gap-2 flex-wrap" data-testid="composer-image-warning">
                  <span>当前模型未开启图片输入能力，图片无法发送给模型。</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button type="button" onClick={() => openSettings('agent')} className="px-2 py-0.5 rounded bg-white border border-amber-300 hover:bg-amber-100 text-amber-900 cursor-pointer">去设置开启</button>
                    <button type="button" onClick={() => { setAttachments((prev) => { prev.filter((a) => isImgAttachment(a)).forEach((a) => { if (a.localPreviewUrl) URL.revokeObjectURL(a.localPreviewUrl); }); return prev.filter((a) => !isImgAttachment(a)); }); }} className="px-2 py-0.5 rounded text-amber-800 hover:bg-amber-100 cursor-pointer">移除图片</button>
                  </div>
                </div>
              )}

              {attachments.filter((a) => a.status === 'error').map((a) => (
                <div key={`err-${a.localId}`} className="mx-3 mt-1.5 text-[11px] text-red-600 break-words">{a.fileName}：{a.errorMsg || '上传失败'}</div>
              ))}

              <div className="relative">
                {isEditorEmpty && (
                  <div className="pointer-events-none absolute left-3.5 right-3.5 top-3 text-[13px] text-neutral-400 leading-relaxed select-none">
                    {isStreaming ? '正在生成中，输入追加指令后按 Enter 发送…' : '描述你想做的卡片、页面或调整；输入 / 选择技能，可插入元素胶囊…'}
                  </div>
                )}
                <div
                  ref={inputRef}
                  contentEditable
                  suppressContentEditableWarning
                  role="textbox"
                  aria-multiline="true"
                  tabIndex={0}
                  onInput={() => { syncEditorState(); saveCaretRange(); updateSlashMenuFromCaret(); }}
                  onKeyUp={() => { saveCaretRange(); updateSlashMenuFromCaret(); }}
                  onMouseUp={() => { saveCaretRange(); updateSlashMenuFromCaret(); }}
                  onBlur={() => { saveCaretRange(); window.setTimeout(() => closeSlashMenu(), 150); }}
                  onClick={(e) => { handleEditorClick(e); updateSlashMenuFromCaret(); }}
                  onMouseDown={(e) => { if ((e.target as HTMLElement).closest?.('[data-chip-id], [data-skill-chip]')) e.preventDefault(); }}
                  onPaste={handleEditorPaste}
                  onCompositionStart={() => { composingRef.current = true; closeSlashMenu(); }}
                  onCompositionEnd={() => { composingRef.current = false; updateSlashMenuFromCaret(); }}
                  onKeyDown={(e) => {
                    if (slashOpen) {
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        if (filteredSlashSkills.length) setSlashActive((prev) => (prev + 1) % filteredSlashSkills.length);
                        return;
                      }
                      if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        if (filteredSlashSkills.length) setSlashActive((prev) => (prev - 1 + filteredSlashSkills.length) % filteredSlashSkills.length);
                        return;
                      }
                      if ((e.key === 'Enter' && !e.shiftKey && !composingRef.current && !e.nativeEvent.isComposing) || e.key === 'Tab') {
                        e.preventDefault();
                        const chosen = filteredSlashSkills[Math.min(slashActive, filteredSlashSkills.length - 1)];
                        if (chosen) chooseSlashSkill(chosen);
                        else closeSlashMenu();
                        return;
                      }
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        const editor = inputRef.current;
                        const sel = window.getSelection();
                        if (editor && sel && sel.rangeCount) {
                          const r = sel.getRangeAt(0);
                          if (r.startContainer.nodeType === Node.TEXT_NODE) slashDismissKeyRef.current = (r.startContainer.textContent || '').slice(0, r.startOffset);
                        }
                        closeSlashMenu();
                        return;
                      }
                    }
                    if (e.key === 'Enter' && !e.shiftKey && !composingRef.current && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  data-testid="agent-input"
                  className="relative w-full min-h-[64px] max-h-[160px] overflow-y-auto px-3.5 pt-3 pb-1.5 text-[13px] bg-transparent outline-none leading-relaxed break-words whitespace-pre-wrap"
                />
                {slashOpen && (
                  <div
                    className="absolute bottom-full left-0 right-0 mb-2 max-h-64 overflow-y-auto rounded-xl bg-white shadow-xl border border-neutral-200 p-1.5 z-50"
                    data-testid="slash-skill-menu"
                    onMouseDown={(e) => e.preventDefault()}
                  >
                    <div className="px-2.5 py-1.5 text-[11px] text-neutral-400 flex items-center justify-between border-b border-neutral-100 mb-1">
                      <span className="font-medium text-neutral-600">选择要指定的技能（↑↓ 切换，Enter 插入）</span>
                      <span>{slashQuery ? `筛选：/${slashQuery}` : '输入关键字过滤'}</span>
                    </div>
                    {filteredSlashSkills.length === 0 ? (
                      <div className="px-3 py-4 text-xs text-neutral-400 text-center">没有匹配的已启用技能（可在「设置 → Skill 技能」开启）</div>
                    ) : (
                      filteredSlashSkills.map((s, idx) => {
                        const active = idx === Math.min(slashActive, filteredSlashSkills.length - 1);
                        return (
                          <button
                            key={s.name}
                            type="button"
                            onClick={() => chooseSlashSkill(s)}
                            onMouseEnter={() => setSlashActive(idx)}
                            data-slash-active={active ? '1' : undefined}
                            data-testid={`slash-skill-item-${s.name}`}
                            className={`w-full text-left px-2.5 py-2 rounded-lg flex items-start gap-2.5 cursor-pointer ${active ? 'bg-violet-50 text-violet-900' : 'text-neutral-700 hover:bg-neutral-50'}`}
                          >
                            <Sparkles size={14} className={`mt-0.5 shrink-0 ${active ? 'text-violet-600' : 'text-neutral-400'}`} />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-medium truncate">{skillDisplayLabel(s)}</span>
                                <span className="text-[10px] font-mono text-neutral-400 shrink-0">{s.name}</span>
                              </div>
                              {s.description && <div className="text-[11px] text-neutral-500 truncate mt-0.5">{s.description}</div>}
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between px-2.5 pb-2.5 pt-0.5 gap-2">
                <div className="flex items-center gap-1 min-w-0">
                <div className="shrink-0">
                  <button
                    type="button"
                    onClick={() => toggleElementPicker({ fromModal: false, mode: 'card' })}
                    title="选择卡片加入输入框（点击卡片添加，可多选，Esc 完成）"
                    aria-label="选择卡片加入输入框"
                    data-testid="composer-pick-element-btn"
                    className={`h-8 w-8 rounded-lg flex items-center justify-center cursor-pointer ${pickerActive ? 'bg-blue-50 text-blue-600 ring-1 ring-blue-200' : 'text-neutral-600 hover:bg-neutral-100'}`}
                  >
                    <SquareMousePointer size={15} />
                  </button>
                </div>
                <div className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setAttachMenuOpen((v) => !v)}
                    title="上传图片或文件"
                    aria-label="上传图片或文件"
                    data-testid="composer-attach-btn"
                    className={`h-8 w-8 rounded-lg flex items-center justify-center cursor-pointer ${attachMenuOpen ? 'bg-neutral-100 text-neutral-900' : 'text-neutral-600 hover:bg-neutral-100'}`}
                  >
                    <Paperclip size={15} />
                  </button>
                  {attachMenuOpen && (
                    <>
                      <div className="fixed inset-0 z-30" onClick={() => setAttachMenuOpen(false)} />
                      <div className="absolute bottom-full left-0 mb-1.5 w-40 rounded-xl bg-white shadow-xl border border-neutral-200 p-1 z-40" data-testid="composer-attach-menu">
                        <button type="button" onClick={() => { setAttachMenuOpen(false); imageInputRef.current?.click(); }} className="w-full text-left px-2.5 py-2 rounded-lg text-xs text-neutral-700 hover:bg-neutral-100 flex items-center gap-2 cursor-pointer">
                          <ImageIcon size={14} className="text-neutral-500" /> 上传图片
                        </button>
                        <button type="button" onClick={() => { setAttachMenuOpen(false); fileInputRef.current?.click(); }} className="w-full text-left px-2.5 py-2 rounded-lg text-xs text-neutral-700 hover:bg-neutral-100 flex items-center gap-2 cursor-pointer">
                          <FileText size={14} className="text-neutral-500" /> 上传文件
                        </button>
                      </div>
                    </>
                  )}
                </div>
                <div className="relative min-w-0">
                  <button
                    type="button"
                    onClick={() => setModelMenuOpen((v) => !v)}
                    title="切换当前使用的模型"
                    data-testid="agent-model-switch-btn"
                    className="max-w-full px-2 py-1 rounded-lg text-xs text-neutral-700 hover:bg-neutral-100 flex items-center gap-1 cursor-pointer"
                  >
                    <span className="truncate font-mono text-[11px]">{modelSwitchLabel}</span>
                    {imageCapable && <ImageIcon size={12} className="text-neutral-500 shrink-0" aria-label="支持图片输入" />}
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
                                <span className="text-[10px] text-neutral-400 shrink-0">{p.name}{m.reasoning ? ' · 思考' : ''}{m.image ? ' · 图片' : ''}</span>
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
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {isStreaming ? (
                    <>
                      <button
                        type="button"
                        onClick={handleSend}
                        disabled={!canSend}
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
                      disabled={!canSend}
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

function isImgHint(name: string): boolean {
  return /\.(png|jpe?g|webp)$/i.test(name || '');
}

function isImgAttachment(a: ComposerAttachment): boolean {
  return a.meta ? a.meta.kind === 'image' : isImgHint(a.fileName);
}

function UserMessageContent({ text }: { text: string }) {
  const segs = parseUserMessageSegments(text);
  if (!segs.some((s) => s.type === 'chip')) {
    return <div className="whitespace-pre-wrap">{text}</div>;
  }
  return (
    <div className="whitespace-pre-wrap break-words leading-relaxed" data-testid="user-msg-segments">
      {segs.map((seg, i) => {
        if (seg.type === 'text') return <span key={i}>{seg.text}</span>;
        return (
          <span
            key={`${seg.id}-${i}`}
            title={seg.detail || seg.label}
            data-testid="user-msg-chip"
            className="inline-flex items-center gap-1 mx-1 px-2 py-0.5 rounded-md bg-blue-500/25 border border-blue-400/40 text-blue-100 text-[11px] font-medium align-middle leading-tight whitespace-nowrap"
          >
            {seg.kind === 'card' ? <LayoutGrid size={11} className="text-blue-300 shrink-0" /> : <SquareMousePointer size={11} className="text-blue-300 shrink-0" />}
            <span className="max-w-[200px] truncate">{seg.label}</span>
            {seg.comment && <span className="h-1.5 w-1.5 rounded-full bg-blue-300 shrink-0" title={seg.comment} />}
          </span>
        );
      })}
    </div>
  );
}

function ItemView({ item, isLast, isStreaming }: { item: AgentItem; isLast: boolean; isStreaming: boolean }) {
  if (item.role === 'proposal' && item.proposal) {
    const t = item.proposal.target;
    if (t === 'mcp_server') return <McpProposalCard data={item.proposal} />;
    if (t === 'skill_md') return <SkillProposalCard data={item.proposal} />;
    return <DatasourceProposalCard data={item.proposal} />;
  }

  if (item.role === 'user') {
    const atts = item.attachments || [];
    const images = atts.filter((a) => a.kind === 'image');
    const files = atts.filter((a) => a.kind !== 'image');
    return (
      <div className="flex justify-end">
        <div className="max-w-[86%] rounded-2xl rounded-br-md bg-neutral-900 text-white px-3.5 py-2 text-xs break-words leading-relaxed space-y-2">
          {images.length > 0 && (
            <div className="grid grid-cols-2 gap-1.5">
              {images.map((a) => (
                <a key={a.id} href={a.url} target="_blank" rel="noopener noreferrer" className="block">
                  <img src={a.url} alt={a.name} loading="lazy" className="w-full max-h-44 object-cover rounded-lg bg-white/5 hover:opacity-90 transition-opacity" />
                </a>
              ))}
            </div>
          )}
          {files.length > 0 && (
            <div className="space-y-1">
              {files.map((a) => (
                <a key={a.id} href={a.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 rounded-lg bg-white/10 px-2 py-1.5 hover:bg-white/15 text-[11px]">
                  <FileText size={13} className="shrink-0 opacity-80" />
                  <span className="truncate max-w-[220px]">{a.name}</span>
                  <span className="text-white/50 shrink-0">{formatBytes(a.size)}</span>
                </a>
              ))}
            </div>
          )}
          {item.skills && item.skills.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {item.skills.map((s) => (
                <span key={s.name} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-500/25 border border-violet-300/30 text-violet-100 text-[11px] font-medium">
                  <Sparkles size={10} /> {skillDisplayLabel(s.name)}
                </span>
              ))}
            </div>
          )}
          {item.text && <UserMessageContent text={item.text} />}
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
