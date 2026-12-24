import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronRight, Copy, Crosshair, Layers, SquareMousePointer, Trash2, X } from 'lucide-react';
import {
  type ElementCandidateInfo,
  type ElementChipItem,
  buildChipLabel,
  collectElementInfo,
  computeSafeCardPos,
  resolveCardShell,
  resolvePickTarget,
} from './elementPicker';
import {
  type PickerChipEditPayload,
  type PickerLaunchOptions,
  registerElementPickerHost,
  setPickerBusState,
} from './elementPickerBus';

const SANDBOX_ORIGIN = 'http://127.0.0.1:8010';

interface RunnerIframeEntry {
  iframe: HTMLIFrameElement;
  channelId: string;
}

interface Candidate {
  kind: 'dom' | 'iframe-inner';
  info: ElementCandidateInfo;
  localRect?: { x: number; y: number; width: number; height: number };
  el?: Element;
  iframe?: HTMLIFrameElement;
  channelId?: string;
  handle?: number | string;
  navStack?: Element[];
}

function round2(n: number) { return Math.round(n * 100) / 100; }

function collectRunnerIframes(): RunnerIframeEntry[] {
  const out: RunnerIframeEntry[] = [];
  for (const node of Array.from(document.querySelectorAll('iframe'))) {
    const src = node.getAttribute('src') || '';
    if (!src.includes('runner.html')) continue;
    try {
      const cid = new URL(src, window.location.href).searchParams.get('channelId');
      if (cid) out.push({ iframe: node, channelId: cid });
    } catch {}
  }
  return out;
}

function findRunnerByWindow(source: MessageEventSource | null, channelId: string): RunnerIframeEntry | null {
  if (!source) return null;
  for (const entry of collectRunnerIframes()) {
    if (entry.channelId === channelId) {
      try { if (entry.iframe.contentWindow === source) return entry; } catch {}
    }
  }
  return null;
}

function sendToRunner(entry: RunnerIframeEntry, payload: Record<string, any>) {
  try {
    entry.iframe.contentWindow?.postMessage({ channelId: entry.channelId, type: 'wmPicker', ...payload }, SANDBOX_ORIGIN);
  } catch {}
}

function broadcastToRunners(payload: Record<string, any>) {
  for (const entry of collectRunnerIframes()) sendToRunner(entry, payload);
}

function cardContextForIframe(iframe: HTMLIFrameElement): { placementId?: string; cardName?: string } {
  const placementId = iframe.closest('[data-placement-id]')?.getAttribute('data-placement-id') || undefined;
  let cardName: string | undefined;
  const title = iframe.getAttribute('title') || '';
  if (title.startsWith('widget-')) {
    let mid = title.slice('widget-'.length);
    if (placementId && mid.endsWith(`-${placementId}`)) mid = mid.slice(0, -(`-${placementId}`.length));
    cardName = mid || undefined;
  }
  return { placementId, cardName };
}

function makeDomCandidate(el: Element, navStack?: Element[]): Candidate {
  const info = collectElementInfo(el);
  if (!info.placementId && el.tagName.toLowerCase() === 'iframe') {
    const ctx = cardContextForIframe(el as HTMLIFrameElement);
    info.placementId = ctx.placementId;
    info.cardName = ctx.cardName;
  } else if (info.placementId && !info.cardName) {
    const wrap = el.closest?.('[data-placement-id]');
    const innerIframe = wrap?.querySelector('iframe') as HTMLIFrameElement | null;
    if (innerIframe) info.cardName = cardContextForIframe(innerIframe).cardName;
  }
  return { kind: 'dom', el, info, navStack };
}

function makeInnerCandidate(entry: RunnerIframeEntry, rawInfo: ElementCandidateInfo, handle: number | string): Candidate {
  const ctx = cardContextForIframe(entry.iframe);
  const fr = entry.iframe.getBoundingClientRect();
  const lr = rawInfo.rect || { x: 0, y: 0, width: 0, height: 0 };
  return {
    kind: 'iframe-inner',
    iframe: entry.iframe,
    channelId: entry.channelId,
    handle,
    localRect: { x: lr.x, y: lr.y, width: lr.width, height: lr.height },
    info: {
      ...rawInfo,
      insideIframe: true,
      placementId: ctx.placementId,
      cardName: ctx.cardName,
      rect: { x: round2(fr.left + lr.x), y: round2(fr.top + lr.y), width: lr.width, height: lr.height },
    },
  };
}

function makeCardCandidate(shell: Element): Candidate {
  const info = collectElementInfo(shell);
  const iframe = shell.querySelector('iframe') as HTMLIFrameElement | null;
  if (iframe) {
    const ctx = cardContextForIframe(iframe);
    info.placementId = ctx.placementId || info.placementId;
    info.cardName = ctx.cardName;
  }
  info.placementId = info.placementId || shell.getAttribute('data-placement-id') || undefined;
  return { kind: 'dom', el: shell, info };
}

function isRunnerIframe(el: Element | null): el is HTMLIFrameElement {
  return !!el && el.tagName.toLowerCase() === 'iframe' && (el.getAttribute('src') || '').includes('runner.html');
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}

export function requestElementReferenceDraft(text: string, files: File[]) {
  window.dispatchEvent(new CustomEvent('wm:agent-draft', { detail: { text, files, nonce: Date.now() } }));
}

export function emitElementChipAdd(chip: ElementChipItem) {
  window.dispatchEvent(new CustomEvent('wm:element-chip-add', { detail: { chip } }));
}

function PickerSection({
  title,
  badge,
  defaultOpen = false,
  children,
}: {
  title: string;
  badge?: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="bg-white">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between px-2.5 py-1.5 text-left cursor-pointer hover:bg-neutral-50"
      >
        <span className="flex items-center gap-1 text-[11px] font-medium text-neutral-700">
          {open ? <ChevronDown size={12} className="text-neutral-400" /> : <ChevronRight size={12} className="text-neutral-400" />}
          {title}
        </span>
        {badge && <span className="text-[10px] text-neutral-400">{badge}</span>}
      </button>
      {open && <div className="px-2.5 pb-2 pt-1.5 space-y-1.5 border-t border-neutral-100">{children}</div>}
    </div>
  );
}

function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[48px_1fr] items-start gap-1.5 text-[10px] leading-relaxed">
      <span className="text-neutral-400 pt-0.5 shrink-0">{label}</span>
      <div className="min-w-0 text-neutral-800">{children}</div>
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      title="复制"
      onClick={() => {
        void copyText(text).then((done) => {
          if (done) { setOk(true); window.setTimeout(() => setOk(false), 1200); }
        });
      }}
      className="inline-flex items-center justify-center h-5 w-5 rounded text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 shrink-0 cursor-pointer"
    >
      {ok ? <Check size={11} className="text-emerald-600" /> : <Copy size={11} />}
      {label && <span className="sr-only">{label}</span>}
    </button>
  );
}

export function ElementPickerHost() {
  const [active, setActive] = useState(false);
  const [mode, setMode] = useState<'picking' | 'annotating'>('picking');
  const [scopeMode, setScopeMode] = useState<'card' | 'element'>('element');
  const [addedCount, setAddedCount] = useState(0);
  const [editingChipId, setEditingChipId] = useState<string | null>(null);
  const [isCardPopup, setIsCardPopup] = useState(false);
  const [candidate, setCandidateState] = useState<Candidate | null>(null);
  const [comment, setComment] = useState('');
  const [classesExpanded, setClassesExpanded] = useState(false);
  const [viewportTick, setViewportTick] = useState(0);

  const modeRef = useRef(mode);
  modeRef.current = mode;
  const scopeModeRef = useRef<'card' | 'element'>(scopeMode);
  scopeModeRef.current = scopeMode;
  const candidateRef = useRef(candidate);
  const commentRef = useRef(comment);
  commentRef.current = comment;
  const activeRef = useRef(active);
  activeRef.current = active;
  const launchOptsRef = useRef<PickerLaunchOptions>({});
  const editCallbacksRef = useRef<{ onSave: (c: string) => void; onRemove: () => void } | null>(null);
  const editingChipRef = useRef<ElementChipItem | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastInnerMsgAtRef = useRef(0);
  const lastInspectSentRef = useRef<{ x: number; y: number; t: number }>({ x: -1, y: -1, t: 0 });
  const fallbackTimerRef = useRef<number | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [cardSize, setCardSize] = useState<{ w: number; h: number }>({ w: 320, h: 360 });

  const setCandidate = useCallback((next: Candidate | null) => {
    candidateRef.current = next;
    setCandidateState(next);
  }, []);

  const stopAll = useCallback(() => {
    if (!activeRef.current) return;
    activeRef.current = false;
    setActive(false);
    setMode('picking');
    modeRef.current = 'picking';
    scopeModeRef.current = 'element';
    setScopeMode('element');
    setEditingChipId(null);
    setIsCardPopup(false);
    editingChipRef.current = null;
    editCallbacksRef.current = null;
    setCandidate(null);
    setComment('');
    if (fallbackTimerRef.current) { window.clearTimeout(fallbackTimerRef.current); fallbackTimerRef.current = null; }
    broadcastToRunners({ action: 'stop' });
    setPickerBusState(false, false);
  }, [setCandidate]);

  const openAnnotation = useCallback((cand: Candidate) => {
    if (!cand) return;
    editCallbacksRef.current = null;
    editingChipRef.current = null;
    setEditingChipId(null);
    setIsCardPopup(false);
    setCandidate(cand);
    setClassesExpanded(false);
    modeRef.current = 'annotating';
    setMode('annotating');
    window.setTimeout(() => textareaRef.current?.focus(), 40);
  }, [setCandidate]);

  const openCardAnnotation = useCallback((cand: Candidate) => {
    if (!cand) return;
    editCallbacksRef.current = null;
    editingChipRef.current = null;
    setEditingChipId(null);
    setIsCardPopup(true);
    setCandidate(cand);
    setClassesExpanded(false);
    setComment('');
    commentRef.current = '';
    modeRef.current = 'annotating';
    setMode('annotating');
    window.setTimeout(() => textareaRef.current?.focus(), 40);
  }, [setCandidate]);

  const beginSession = useCallback((opts: PickerLaunchOptions) => {
    if (activeRef.current) stopAll();
    const sm = opts.mode || 'element';
    activeRef.current = true;
    launchOptsRef.current = opts;
    editCallbacksRef.current = null;
    editingChipRef.current = null;
    setAddedCount(0);
    setEditingChipId(null);
    setComment('');
    setClassesExpanded(false);
    scopeModeRef.current = sm;
    setScopeMode(sm);
    setMode('picking');
    modeRef.current = 'picking';
    setCandidate(null);
    setActive(true);
    setPickerBusState(true, true);
    broadcastToRunners({ action: 'start' });
    document.body.style.cursor = 'crosshair';
  }, [setCandidate, stopAll]);

  const toggleSession = useCallback(() => {
    if (activeRef.current) stopAll();
    else beginSession({});
  }, [beginSession, stopAll]);

  const openChipEditor = useCallback((payload: PickerChipEditPayload) => {
    if (activeRef.current) stopAll();
    const chip = payload.chip;
    activeRef.current = true;
    editCallbacksRef.current = { onSave: payload.onSave, onRemove: payload.onRemove };
    editingChipRef.current = chip;
    setEditingChipId(chip.id);
    setIsCardPopup(chip.kind === 'card');
    setComment(chip.comment || '');
    commentRef.current = chip.comment || '';
    setClassesExpanded(false);
    let matchedEl: Element | undefined;
    try { matchedEl = document.querySelector(chip.info.cssSelector) || undefined; } catch {}
    setCandidate({ kind: 'dom', el: matchedEl, info: chip.info });
    setMode('annotating');
    modeRef.current = 'annotating';
    setActive(true);
    setPickerBusState(true, false);
    window.setTimeout(() => textareaRef.current?.focus(), 60);
  }, [stopAll]);

  useEffect(() => registerElementPickerHost({
    begin: beginSession,
    toggle: toggleSession,
    stop: stopAll,
    editChip: openChipEditor,
  }), [beginSession, toggleSession, stopAll, openChipEditor]);

  useEffect(() => () => {
    document.body.style.cursor = '';
    broadcastToRunners({ action: 'stop' });
  }, []);

  const handleArrow = useCallback((dir: 'up' | 'down') => {
    const cand = candidateRef.current;
    if (!cand) return;
    if (cand.kind === 'iframe-inner' && cand.iframe && cand.channelId) {
      sendToRunner({ iframe: cand.iframe, channelId: cand.channelId }, { action: dir === 'up' ? 'arrowUp' : 'arrowDown' });
      return;
    }
    const el = cand.el;
    if (!el) return;
    const stack = [...(cand.navStack || [])];
    if (dir === 'up') {
      const parent = el.parentElement;
      if (!parent) return;
      stack.push(el);
      setCandidate(makeDomCandidate(parent, stack));
    } else {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].parentElement === el) {
          const target = stack[i];
          stack.length = i;
          setCandidate(makeDomCandidate(target, stack));
          return;
        }
      }
      let child = el.firstElementChild;
      while (child && (child.tagName === 'SCRIPT' || child.tagName === 'STYLE')) child = child.nextElementSibling;
      if (child) setCandidate(makeDomCandidate(child, []));
    }
  }, [setCandidate]);

  const commit = useCallback(() => {
    const cand = candidateRef.current;
    if (!cand) return;
    const commentValue = commentRef.current.trim();
    if (editingChipId && editCallbacksRef.current) {
      const cb = editCallbacksRef.current;
      stopAll();
      cb.onSave(commentValue);
      return;
    }
    const opts = launchOptsRef.current;
    const cardTarget = isCardPopup || scopeModeRef.current === 'card';
    const chip: ElementChipItem = {
      id: `${cardTarget ? 'cchip' : 'echip'}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      kind: cardTarget ? 'card' : 'element',
      label: cardTarget ? (cand.info.cardName || '卡片') : buildChipLabel(cand.info),
      info: cand.info,
      comment: commentValue,
      createdAt: Date.now(),
    };
    emitElementChipAdd(chip);
    setAddedCount((n) => n + 1);
    commentRef.current = '';
    setComment('');
    modeRef.current = 'picking';
    setMode('picking');
    if (!cardTarget) setCandidate(null);
  }, [editingChipId, isCardPopup, stopAll]);

  const finishSession = useCallback(() => {
    const opts = launchOptsRef.current;
    stopAll();
    if (opts.fromModal && opts.onCommitted) {
      try { opts.onCommitted(); } catch {}
    }
    window.dispatchEvent(new Event('wm:agent-open-panel'));
  }, [stopAll]);

  const handleExitButton = useCallback(() => {
    if (modeRef.current === 'picking' && addedCount > 0) finishSession();
    else stopAll();
  }, [addedCount, finishSession, stopAll]);

  const removeEditingChip = useCallback(() => {
    const cb = editCallbacksRef.current;
    if (!cb) return;
    stopAll();
    cb.onRemove();
  }, [stopAll]);

  useEffect(() => {
    if (!active) {
      document.body.style.cursor = '';
      return;
    }
    if (mode !== 'picking') document.body.style.cursor = '';
    else document.body.style.cursor = 'crosshair';

    const isOwnUi = (t: EventTarget | null) => !!(t && (t as Element).closest && (t as Element).closest('[data-element-picker-ui]'));

    const eventHit = (e: MouseEvent): Element | null => {
      const fromPoint = (e.clientX || e.clientY) ? document.elementFromPoint(e.clientX, e.clientY) : null;
      const raw = fromPoint || (e.target as Element | null);
      return raw && raw.nodeType === 1 ? raw : null;
    };

    const onMouseMove = (e: MouseEvent) => {
      if (modeRef.current !== 'picking') return;
      if (isOwnUi(e.target)) return;
      const rawHit = eventHit(e);
      if (scopeModeRef.current === 'card') {
        const shell = rawHit && rawHit.nodeType === 1 ? resolveCardShell(rawHit) : null;
        if (shell) {
          if (!candidateRef.current || candidateRef.current.el !== shell) setCandidate(makeCardCandidate(shell));
        } else if (candidateRef.current) {
          setCandidate(null);
        }
        return;
      }
      const hit = rawHit && rawHit.nodeType === 1 ? resolvePickTarget(rawHit) : null;
      if (!hit || isOwnUi(hit)) return;
      if (isRunnerIframe(hit)) {
        const r = hit.getBoundingClientRect();
        const lx = round2(e.clientX - r.left);
        const ly = round2(e.clientY - r.top);
        const now = Date.now();
        const last = lastInspectSentRef.current;
        if (now - last.t > 35 || Math.abs(lx - last.x) > 6 || Math.abs(ly - last.y) > 6) {
          lastInspectSentRef.current = { x: lx, y: ly, t: now };
          const src = hit.getAttribute('src') || '';
          let cid = '';
          try { cid = new URL(src, window.location.href).searchParams.get('channelId') || ''; } catch {}
          if (cid) sendToRunner({ iframe: hit, channelId: cid }, { action: 'inspectAt', x: lx, y: ly });
        }
        if (now - lastInnerMsgAtRef.current > 150) {
          const prev = candidateRef.current;
          if (!prev || prev.kind !== 'dom' || prev.el !== hit) setCandidate(makeDomCandidate(hit));
        }
        return;
      }
      const prev = candidateRef.current;
      if (!prev || prev.kind !== 'dom' || prev.el !== hit) {
        setCandidate(makeDomCandidate(hit));
      }
    };

    const onPointerIntercept = (e: MouseEvent) => {
      if (isOwnUi(e.target)) return;
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      if (modeRef.current !== 'picking') return;
      if (e.type !== 'click') return;
      if (scopeModeRef.current === 'card') {
        const rawHit = eventHit(e);
        const shell = rawHit ? resolveCardShell(rawHit) : null;
        if (shell) openCardAnnotation(makeCardCandidate(shell));
        return;
      }
      const cur = candidateRef.current;
      const hit = eventHit(e);
      let chosen: Candidate | null = cur;
      if (cur && cur.kind === 'iframe-inner') {
        chosen = cur;
      } else if (hit && hit.nodeType === 1 && hit.tagName && !isOwnUi(hit)) {
        chosen = makeDomCandidate(resolvePickTarget(hit));
      }
      if (chosen) openAnnotation(chosen);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!activeRef.current) return;
      const insideUi = isOwnUi(e.target);
      if (insideUi) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (e.stopImmediatePropagation) e.stopImmediatePropagation();
          stopAll();
        } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          if (e.stopImmediatePropagation) e.stopImmediatePropagation();
          commit();
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        stopAll();
        return;
      }
      if (modeRef.current !== 'picking') return;
      if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && scopeModeRef.current !== 'card') {
        e.preventDefault();
        e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        handleArrow(e.key === 'ArrowUp' ? 'up' : 'down');
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        const cur = candidateRef.current;
        if (cur && scopeModeRef.current === 'card') openCardAnnotation(cur);
        else if (cur) openAnnotation(cur);
      }
    };

    const onMsg = (e: MessageEvent) => {
      if (e.origin !== SANDBOX_ORIGIN) return;
      const msg = e.data;
      if (!msg || typeof msg.type !== 'string' || typeof msg.channelId !== 'string') return;
      const entry = findRunnerByWindow(e.source, msg.channelId);
      if (!entry) return;

      if (msg.type === 'wmPickerHover' && msg.info) {
        lastInnerMsgAtRef.current = Date.now();
        if (modeRef.current !== 'picking') return;
        if (scopeModeRef.current === 'card') {
          const shell = resolveCardShell(entry.iframe);
          if (shell) setCandidate(makeCardCandidate(shell));
          return;
        }
        const fr = entry.iframe.getBoundingClientRect();
        const lr = msg.info.rect || { x: 0, y: 0 };
        if (fr.width > 0 && (lr.x + fr.left < -2 || lr.x + fr.left > window.innerWidth + 2)) return;
        setCandidate(makeInnerCandidate(entry, msg.info, msg.handle || 0));
      } else if (msg.type === 'wmPickerPick' && msg.info) {
        lastInnerMsgAtRef.current = Date.now();
        if (modeRef.current !== 'picking') return;
        if (scopeModeRef.current === 'card') {
          const shell = resolveCardShell(entry.iframe);
          if (shell) openCardAnnotation(makeCardCandidate(shell));
          return;
        }
        openAnnotation(makeInnerCandidate(entry, msg.info, msg.handle || 0));
      } else if (msg.type === 'wmPickerCrossOut') {
        if (modeRef.current !== 'picking' || scopeModeRef.current === 'card') return;
        setCandidate(makeDomCandidate(entry.iframe));
      } else if (msg.type === 'wmPickerEscape') {
        stopAll();
      }
    };

    const onScrollOrResize = () => {
      setViewportTick((n) => n + 1);
      const cur = candidateRef.current;
      if (!cur) return;
      if (cur.kind === 'dom' && cur.el) {
        if (!cur.el.isConnected) return;
        const r = cur.el.getBoundingClientRect();
        const nextInfo = { ...cur.info, rect: { x: round2(r.left), y: round2(r.top), width: round2(r.width), height: round2(r.height) } };
        setCandidate({ ...cur, info: nextInfo });
      } else if (cur.kind === 'iframe-inner' && cur.iframe && cur.localRect) {
        const fr = cur.iframe.getBoundingClientRect();
        setCandidate({
          ...cur,
          info: { ...cur.info, rect: { x: round2(fr.left + cur.localRect.x), y: round2(fr.top + cur.localRect.y), width: cur.localRect.width, height: cur.localRect.height } },
        });
      }
    };

    const onCardMouseOver = (e: MouseEvent) => {
      if (scopeModeRef.current !== 'card') return;
      onMouseMove(e);
    };

    window.addEventListener('mousemove', onMouseMove, true);
    window.addEventListener('mouseover', onCardMouseOver, true);
    window.addEventListener('pointerover', onCardMouseOver, true);
    window.addEventListener('pointerdown', onPointerIntercept, true);
    window.addEventListener('mousedown', onPointerIntercept, true);
    window.addEventListener('mouseup', onPointerIntercept, true);
    window.addEventListener('click', onPointerIntercept, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('message', onMsg);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);

    return () => {
      document.body.style.cursor = '';
      if (fallbackTimerRef.current) { window.clearTimeout(fallbackTimerRef.current); fallbackTimerRef.current = null; }
      window.removeEventListener('mousemove', onMouseMove, true);
      window.removeEventListener('mouseover', onCardMouseOver, true);
      window.removeEventListener('pointerover', onCardMouseOver, true);
      window.removeEventListener('pointerdown', onPointerIntercept, true);
      window.removeEventListener('mousedown', onPointerIntercept, true);
      window.removeEventListener('mouseup', onPointerIntercept, true);
      window.removeEventListener('click', onPointerIntercept, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('message', onMsg);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [active, mode, commit, handleArrow, openAnnotation, openCardAnnotation, setCandidate, stopAll]);

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el || !active || mode !== 'annotating') return;
    const updateSize = () => {
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.width > 0) {
        setCardSize((prev) => (Math.abs(prev.w - r.width) > 0.5 || Math.abs(prev.h - r.height) > 0.5 ? { w: r.width, h: r.height } : prev));
      }
    };
    updateSize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateSize) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [active, mode, editingChipId, classesExpanded]);

  const cardPos = useMemo(() => {
    if (!candidate) return null;
    const r = candidate.info.rect;
    const w = 320;
    const maxH = Math.min(560, window.innerHeight - 32);
    const hintAvoid = { left: Math.max(0, window.innerWidth / 2 - 250), top: 56, width: 500, height: 44 };
    const pos = computeSafeCardPos({ left: r.x, top: r.y, width: r.width, height: r.height }, w, cardSize.h, window.innerWidth, window.innerHeight, [hintAvoid]);
    return { left: pos.left, top: pos.top, width: w, maxHeight: maxH };
  }, [candidate, cardSize.h, viewportTick]);

  const tagPos = useMemo(() => {
    if (!candidate) return null;
    const r = candidate.info.rect;
    const top = r.y >= 34 ? r.y - 29 : Math.min(window.innerHeight - 28, r.y + r.height + 5);
    return { left: Math.max(4, Math.min(window.innerWidth - 260, r.x)), top: Math.max(4, top) };
  }, [candidate, viewportTick]);

  if (!active) return null;

  const visibleClasses = candidate ? (classesExpanded ? candidate.info.classes : candidate.info.classes.slice(0, 6)) : [];
  const hiddenClassCount = candidate ? Math.max(0, candidate.info.classes.length - 6) : 0;
  const dataEntries = candidate ? Object.entries(candidate.info.dataAttrs) : [];
  const info = candidate?.info;

  return createPortal(
    <div data-element-picker-ui="">
      {candidate && (
        <>
          <div
            className="fixed pointer-events-none z-[80] rounded-[3px]"
            style={{
              left: candidate.info.rect.x,
              top: candidate.info.rect.y,
              width: Math.max(0, candidate.info.rect.width),
              height: Math.max(0, candidate.info.rect.height),
              border: '2px solid #2563eb',
              background: 'rgba(37, 99, 235, 0.07)',
            }}
            data-testid="picker-highlight-box"
          />
          {tagPos && (
            <div
              className="fixed pointer-events-none z-[81] max-w-[280px] flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-blue-600 text-white shadow-md shadow-blue-600/25 font-mono text-[11px] font-medium leading-tight"
              style={{ left: tagPos.left, top: tagPos.top }}
              title={info?.cssSelector}
              data-testid="picker-selector-tag"
            >
              <SquareMousePointer size={11} className="shrink-0 text-blue-100" />
              <span className="truncate">{scopeMode === 'card' ? `卡片 · ${info?.cardName || '卡片'}` : info?.shortSelector}</span>
            </div>
          )}
          {mode === 'annotating' && (
            <div
              className="fixed pointer-events-none z-[82] w-5 h-5 rounded-full bg-blue-600 text-white text-[11px] font-semibold flex items-center justify-center shadow ring-2 ring-white"
              style={{
                left: candidate.info.rect.x + Math.max(0, candidate.info.rect.width) - 9,
                top: candidate.info.rect.y + Math.max(0, candidate.info.rect.height) - 9,
              }}
            >
              1
            </div>
          )}
        </>
      )}

      <div
        className="fixed top-16 left-1/2 -translate-x-1/2 z-[85] flex items-center gap-3 px-4 py-2 rounded-full bg-white/95 text-neutral-700 shadow-xl border border-neutral-200/90 backdrop-blur text-xs whitespace-nowrap"
        data-testid="picker-hint-bar"
      >
        <Crosshair size={14} className="text-blue-600 shrink-0" />
        <span>
          {mode === 'picking'
            ? (scopeMode === 'card'
              ? <>点击画布卡片标注加入（可多选）{addedCount > 0 ? ` · 已选 ${addedCount} 张` : ''}</>
              : (addedCount > 0
                ? <>已选 {addedCount} 个组件元素 · 可继续点击选择其他元素</>
                : <>点击选择组件内部元素 · <kbd className="px-1.5 py-0.5 mx-0.5 rounded bg-neutral-100 border border-neutral-200 text-[10px] font-mono text-neutral-700">↑</kbd><kbd className="px-1.5 py-0.5 mr-0.5 rounded bg-neutral-100 border border-neutral-200 text-[10px] font-mono text-neutral-700">↓</kbd>切换父子 · <kbd className="px-1.5 py-0.5 mx-0.5 rounded bg-neutral-100 border border-neutral-200 text-[10px] font-mono text-neutral-700">Enter</kbd>标注</>))
            : (editingChipId ? '编辑元素胶囊 · 保存后更新到输入框，不会自动发送' : '加入后将继续选择其他元素，不会直接发送')}
        </span>
        <button
          type="button"
          onClick={handleExitButton}
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-medium text-[11px] cursor-pointer transition-colors ${
            mode === 'picking' && addedCount > 0
              ? 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm'
              : 'bg-red-50 text-red-600 hover:bg-red-100'
          }`}
          data-testid="picker-exit-btn"
        >
          {mode === 'picking' && addedCount > 0 ? (
            <>
              <Check size={12} strokeWidth={2.6} />
              <span>确定选中</span>
              <kbd className="ml-0.5 px-1 rounded bg-white/20 text-white text-[9px] font-mono">Esc</kbd>
            </>
          ) : (
            <>
              <X size={12} strokeWidth={2.5} />
              <span>退出</span>
              <kbd className="ml-0.5 px-1 rounded bg-red-100/80 text-red-600 text-[9px] font-mono">Esc</kbd>
            </>
          )}
        </button>
      </div>

      {mode === 'annotating' && candidate && cardPos && info && (
        <div
          ref={cardRef}
          className="fixed z-[90] bg-white rounded-xl shadow-[0_12px_40px_rgba(15,23,42,0.22)] border border-neutral-200 flex flex-col overflow-hidden"
          style={{ left: cardPos.left, top: cardPos.top, width: cardPos.width, maxHeight: cardPos.maxHeight }}
          data-testid="picker-annotation-card"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-neutral-100 bg-white">
            <div className="flex items-center gap-1.5 min-w-0">
              <div className="h-5 w-5 rounded bg-neutral-900 text-white flex items-center justify-center shrink-0">
                <SquareMousePointer size={11} />
              </div>
              <span className="text-xs font-semibold text-neutral-900">{isCardPopup ? (editingChipId ? '编辑卡片标注' : '卡片标注') : (editingChipId ? '编辑标注' : '元素标注')}</span>
              <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-mono text-[10px] max-w-[120px] truncate" title={info.tagName}>
                {isCardPopup ? '卡片' : info.tagName}
              </span>
            </div>
            <button
              type="button"
              onClick={stopAll}
              title="关闭"
              className="h-5 w-5 rounded text-neutral-400 hover:text-neutral-800 hover:bg-neutral-100 flex items-center justify-center cursor-pointer"
              data-testid="picker-annotation-close"
            >
              <X size={13} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-3 py-2.5 space-y-2">


            <div className="flex flex-wrap items-center gap-1 text-[10px] text-neutral-500">
              <span className="px-1.5 py-0.5 rounded bg-neutral-100 font-mono">宽 {info.rect.width}</span>
              <span className="px-1.5 py-0.5 rounded bg-neutral-100 font-mono">高 {info.rect.height}</span>
              <span className="px-1.5 py-0.5 rounded bg-neutral-100 font-mono">X {info.rect.x}</span>
              <span className="px-1.5 py-0.5 rounded bg-neutral-100 font-mono">Y {info.rect.y}</span>
            </div>

            {isCardPopup ? (
              <div className="rounded-lg bg-blue-50/70 border border-blue-100 px-2.5 py-2">
                <div className="text-xs font-semibold text-neutral-900">{info.cardName || '选中卡片'}</div>
                {info.placementId && <div className="mt-0.5 font-mono text-[10px] text-neutral-500">placementId: {info.placementId}</div>}
              </div>
            ) : info.cardName && (
              <div className="flex items-center gap-1 text-[11px] text-neutral-500">
                <Layers size={11} className="text-blue-500 shrink-0" />
                <span className="truncate">{info.cardName}{info.insideIframe ? ' · 内部元素' : ''}</span>
              </div>
            )}

            {!isCardPopup && (<>
            {info.classes.length > 0 && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[11px] font-medium text-neutral-600">类名 <span className="text-neutral-400 font-normal">({info.classes.length})</span></span>
                  {hiddenClassCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setClassesExpanded((v) => !v)}
                      className="text-[10px] text-blue-600 hover:underline cursor-pointer"
                    >
                      {classesExpanded ? '收起' : `展开 +${hiddenClassCount}`}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1">
                  {visibleClasses.map((cls, idx) => (
                    <button
                      key={`${cls}-${idx}`}
                      type="button"
                      title={`复制类名 ${cls}`}
                      onClick={() => { void copyText(cls); }}
                      className="group inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-neutral-100 hover:bg-blue-50 hover:text-blue-700 text-neutral-600 font-mono text-[10px] cursor-pointer"
                    >
                      <span className="max-w-[130px] truncate">{cls}</span>
                      <Copy size={8} className="text-neutral-400 group-hover:text-blue-500" />
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="rounded-lg border border-neutral-200/80 divide-y divide-neutral-100 overflow-hidden">
              <PickerSection title="定位与几何" badge="Selector / XPath">
                <FieldRow label="Selector">
                  <div className="flex items-start gap-1">
                    <span className="font-mono text-[10px] break-all flex-1">{info.cssSelector}</span>
                    <CopyButton text={info.cssSelector} />
                  </div>
                </FieldRow>
                <FieldRow label="XPath">
                  <div className="flex items-start gap-1">
                    <span className="font-mono text-[10px] break-all flex-1">{info.xpath}</span>
                    <CopyButton text={info.xpath} />
                  </div>
                </FieldRow>
              </PickerSection>

              <PickerSection title="语义与状态">
                <FieldRow label="角色/类型">
                  <span className="font-mono text-[10px]">{info.role || '—'}{info.type ? ` · ${info.type}` : ''}{info.disabled ? ' · 已禁用' : ''}</span>
                </FieldRow>
                <FieldRow label="ID"><span className="font-mono text-[10px] break-all">{info.id || '无'}</span></FieldRow>
                <FieldRow label="文本"><span className="text-[11px] text-neutral-700 break-words">{info.text || '（无文本内容）'}</span></FieldRow>
              </PickerSection>

              <PickerSection title="data-* 属性" badge={`${dataEntries.length} 个`}>
                {dataEntries.length === 0 ? (
                  <div className="text-[10px] text-neutral-400">无 data-* 属性</div>
                ) : (
                  dataEntries.map(([k, v]) => (
                    <div key={k} className="flex items-start gap-1 font-mono text-[10px]">
                      <span className="text-blue-700 shrink-0">{k}</span>
                      <span className="text-neutral-400">=</span>
                      <span className="text-neutral-800 break-all">"{v}"</span>
                    </div>
                  ))
                )}
              </PickerSection>

              <PickerSection title="页面与视口">
                <FieldRow label="URL"><span className="font-mono text-[10px] break-all">{window.location.href}</span></FieldRow>
                <FieldRow label="视口">
                  <span className="font-mono text-[10px] text-neutral-600">{window.innerWidth} × {window.innerHeight} · DPR {window.devicePixelRatio || 1}</span>
                </FieldRow>
              </PickerSection>
            </div>

            </>)}

            <div className="space-y-1.5">
              <label htmlFor="picker-comment-textarea" className="block text-[11px] font-medium text-neutral-700">批注（可选）</label>
              <textarea
                id="picker-comment-textarea"
                ref={textareaRef}
                value={comment}
                onChange={(e) => { commentRef.current = e.target.value; setComment(e.target.value); }}
                rows={2}
                maxLength={4000}
                placeholder="描述希望如何修改，例如：把这里改成三列网格…"
                className="w-full resize-none rounded-md border border-neutral-200 bg-white px-2 py-1.5 text-xs text-neutral-800 placeholder:text-neutral-400 focus:outline-none focus:border-blue-400 focus:ring-2 focus:ring-blue-50"
                data-testid="picker-comment-input"
              />
              <div className="text-[10px] text-neutral-400">仅加入胶囊，不会自动发送 · 点击胶囊可再次编辑</div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 px-3 py-2 border-t border-neutral-100 bg-white">
            {editingChipId ? (
              <button
                type="button"
                onClick={removeEditingChip}
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] text-red-500 hover:bg-red-50 cursor-pointer"
                data-testid="picker-delete-chip-btn"
              >
                <Trash2 size={12} /> 移除标注
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (isCardPopup && scopeMode === 'card' && !editingChipId) {
                    commentRef.current = '';
                    setComment('');
                    modeRef.current = 'picking';
                    setMode('picking');
                  } else stopAll();
                }}
                className="px-2 py-1 rounded text-xs text-neutral-600 hover:bg-neutral-100 cursor-pointer"
                data-testid="picker-cancel-btn"
              >
                取消
              </button>
            )}
            <div className="flex items-center gap-1.5">
              {editingChipId && (
                <button
                  type="button"
                  onClick={stopAll}
                  className="px-2 py-1 rounded text-xs text-neutral-600 hover:bg-neutral-100 cursor-pointer"
                >
                  取消
                </button>
              )}
              <button
                type="button"
                onClick={commit}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-neutral-900 text-white text-xs font-medium hover:bg-neutral-800 cursor-pointer"
                data-testid="picker-commit-btn"
              >
                {editingChipId ? '保存' : '加入输入框'}
                <kbd className="px-1 py-0.5 rounded bg-white/15 font-mono text-[9px] font-normal">Ctrl ↵</kbd>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
