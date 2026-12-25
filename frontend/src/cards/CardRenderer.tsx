import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Loader2, RotateCw, Sparkles, X } from 'lucide-react';
import { apiPost } from '../api/client';
import { isTargetCardRefresh, resolveQueryForPlacement, resolveRpcStaleMs, stripQueryControlFields } from '../lib/bindings';
import { hashString, makeChannelId, stableStringify } from '../lib/hash';
import type { CardDef, DataEnvelope, Placement, QuerySpec } from '../types/domain';
import { usePortData } from './usePortData';

const SANDBOX_ORIGIN = 'http://127.0.0.1:8010';

export interface CardRendererProps {
  card: CardDef;
  placement: Placement;
  pageContext?: Record<string, any>;
  enabledData?: boolean;
  localParamsOnly?: boolean;
  onParamsChange?: (nextParams: Record<string, any>) => void;
  onSetContext?: (key: string, value: any) => void;
  onEventLog?: (evt: { name: string; payload: any }) => void;
  suspendUpdates?: boolean;
  inModal?: boolean;
}

export const CardRenderer = React.memo(function CardRenderer({
  card,
  placement,
  pageContext = {},
  enabledData = true,
  localParamsOnly = false,
  onParamsChange,
  onSetContext,
  onEventLog,
  suspendUpdates = false,
  inModal = false,
}: CardRendererProps) {
  const queryClient = useQueryClient();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [iframeEpoch, setIframeEpoch] = useState(0);
  const channelId = useMemo(() => makeChannelId(), [iframeEpoch]);

  const [bridgeUp, setBridgeUp] = useState(false);
  const [widgetReady, setWidgetReady] = useState(false);
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  const [runtimeError, setRuntimeError] = useState<{ message: string; stack?: string; early: boolean } | null>(null);
  const [showErrorDetail, setShowErrorDetail] = useState(false);
  const [errorBannerOpen, setErrorBannerOpen] = useState(true);
  const [localParams, setLocalParams] = useState<Record<string, any>>({});

  const mountedCodeHashRef = useRef<string | null>(null);
  const ctxSigRef = useRef<string>('');
  const widgetReadyRef = useRef(false);
  widgetReadyRef.current = widgetReady;

  const cardForData = useMemo(
    () => (localParamsOnly ? { ...card, params: { ...(card.params || {}), ...localParams } } : card),
    [card, localParamsOnly, localParams],
  );

  const { data, errors, effectiveParams, refetchAll, isFetching, versionKey } = usePortData(cardForData, placement.pageId, pageContext, enabledData);
  const codeHash = useMemo(() => hashString(card.sourceHtml || ''), [card.sourceHtml]);

  const boundPorts = useMemo(
    () => Object.entries(card.bindings || {}).filter(([, b]: [string, any]) => b && b.type !== 'unbound').map(([k]) => k),
    [card.bindings],
  );

  const ctxPayload = useMemo(
    () => ({
      params: effectiveParams,
      data,
      theme: { mode: 'dark', tokens: {} },
      meta: { cardId: card.id, placementId: placement.id, portErrors: errors, isFetching, boundPorts },
    }),
    [effectiveParams, data, card.id, placement.id, errors, isFetching, boundPorts],
  );

  const ctxSig = useMemo(
    () => `${versionKey}|${boundPorts.join(',')}|${stableStringify(effectiveParams)}`,
    [versionKey, boundPorts, effectiveParams],
  );

  const latestRef = useRef({ code: card.sourceHtml, codeHash, ctxPayload, ctxSig, pageContext, cardParams: cardForData.params || {}, card });
  latestRef.current = { code: card.sourceHtml, codeHash, ctxPayload, ctxSig, pageContext, cardParams: cardForData.params || {}, card };

  const refetchAllRef = useRef(refetchAll);
  refetchAllRef.current = refetchAll;

  useEffect(() => {
    const onRefreshCard = (e: Event) => {
      const detail = (e as CustomEvent).detail as { cardId?: string; fromModal?: boolean } | undefined;
      if (!isTargetCardRefresh(detail, card.id, inModal)) return;
      refetchAllRef.current(true).catch(() => {});
    };
    window.addEventListener('wm:refresh-card', onRefreshCard);
    return () => window.removeEventListener('wm:refresh-card', onRefreshCard);
  }, [card.id, inModal]);

  const handleParamChangeRef = useRef<(key: string, value: any) => void>(() => {});
  handleParamChangeRef.current = (key, value) => {
    if (localParamsOnly) {
      setLocalParams((prev) => ({ ...prev, [key]: value }));
    } else if (onParamsChange) {
      const nextParams = { ...(latestRef.current.cardParams || {}), [key]: value };
      onParamsChange(nextParams);
    }
  };

  const synthDragRef = useRef<{
    originX: number; originY: number; startScreenX: number; startScreenY: number;
    lastX: number; lastY: number; mousedownSent: boolean;
  } | null>(null);

  useEffect(() => {
    const emitParentMouseUp = (x: number, y: number) => {
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window, button: 0, buttons: 0, clientX: x, clientY: y }));
    };

    const handleSynthDrag = (msg: any) => {
      const itemEl = (iframeRef.current?.closest('.react-grid-item') as HTMLElement | null) || (iframeRef.current?.parentElement as HTMLElement | null);
      if (!itemEl) return;

      if (msg.phase === 'start') {
        const iframeRect = iframeRef.current?.getBoundingClientRect();
        if (!iframeRect) return;
        synthDragRef.current = {
          originX: iframeRect.left + msg.startX,
          originY: iframeRect.top + msg.startY,
          startScreenX: msg.screenX,
          startScreenY: msg.screenY,
          lastX: iframeRect.left + msg.startX,
          lastY: iframeRect.top + msg.startY,
          mousedownSent: false,
        };
        return;
      }

      if (msg.phase === 'move') {
        const s = synthDragRef.current;
        if (!s) return;
        const clientX = s.originX + (msg.screenX - s.startScreenX);
        const clientY = s.originY + (msg.screenY - s.startScreenY);
        s.lastX = clientX; s.lastY = clientY;
        if (!s.mousedownSent) {
          s.mousedownSent = true;
          itemEl.dispatchEvent(new MouseEvent('mousedown', {
            bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, clientX: s.originX, clientY: s.originY,
          }));
        }
        document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, clientX, clientY }));
        return;
      }

      if ((msg.phase === 'end' || msg.phase === 'cancel') && synthDragRef.current) {
        const s = synthDragRef.current;
        synthDragRef.current = null;
        if (s.mousedownSent) {
          const finalX = typeof msg.screenX === 'number' ? s.originX + (msg.screenX - s.startScreenX) : s.lastX;
          const finalY = typeof msg.screenY === 'number' ? s.originY + (msg.screenY - s.startScreenY) : s.lastY;
          if (msg.phase === 'end') {
            document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, clientX: finalX, clientY: finalY }));
          }
          emitParentMouseUp(finalX, finalY);
        }
      }
    };

    const onParentMouseUp = (ev: MouseEvent) => {
      const s = synthDragRef.current;
      synthDragRef.current = null;
      if (s && s.mousedownSent) emitParentMouseUp(ev.clientX || s.lastX, ev.clientY || s.lastY);
    };

    (window as any).__wmBridgeDragHandlers = (window as any).__wmBridgeDragHandlers || new Map();
    (window as any).__wmBridgeDragHandlers.set(channelId, handleSynthDrag);
    window.addEventListener('mouseup', onParentMouseUp);
    return () => {
      (window as any).__wmBridgeDragHandlers?.delete(channelId);
      window.removeEventListener('mouseup', onParentMouseUp);
    };
  }, [channelId]);

  const sendToIframe = useCallback((msg: any) => {
    const win = iframeRef.current?.contentWindow;
    if (win) win.postMessage({ channelId, ...msg }, SANDBOX_ORIGIN);
  }, [channelId]);

  const sendInit = useCallback((force: boolean) => {
    const cur = latestRef.current;
    if (force) {
      widgetReadyRef.current = false;
      setWidgetReady(false);
      setRuntimeError(null);
    }
    sendToIframe({ type: 'init', payload: { code: cur.code, codeHash: cur.codeHash, force, ctx: cur.ctxPayload } });
    mountedCodeHashRef.current = cur.codeHash;
    ctxSigRef.current = cur.ctxSig;
  }, [sendToIframe]);

  const sendInitRef = useRef(sendInit);
  sendInitRef.current = sendInit;

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      if (!widgetReadyRef.current) setLoadTimedOut(true);
    }, 12000);
    return () => window.clearTimeout(timeout);
  }, [iframeEpoch]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== SANDBOX_ORIGIN) return;
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      const msg = event.data;
      if (!msg || msg.channelId !== channelId) return;

      if (msg.type === 'bridgeReady') {
        setBridgeUp(true);
        sendInitRef.current(true);
        return;
      }
      if (msg.type === 'ready') {
        setWidgetReady(true);
        setLoadTimedOut(false);
        setRuntimeError(null);
        setErrorBannerOpen(true);
        return;
      }
      if (msg.type === 'error') {
        setRuntimeError({ message: msg.message || '组件脚本异常', stack: msg.stack, early: !widgetReadyRef.current });
        return;
      }
      if (msg.type === 'bridgeDrag') {
        (window as any).__wmBridgeDragHandlers?.get(channelId)?.(msg);
        return;
      }
      if (msg.type === 'retryData') {
        refetchAllRef.current(true).catch(() => {});
        return;
      }
      if (msg.type === 'setParam') {
        handleParamChangeRef.current(msg.key, msg.value);
        return;
      }
      if (msg.type === 'event') {
        onEventLog?.({ name: msg.name, payload: msg.payload });
        const rules = latestRef.current.card.manifest?.eventRules || [];
        const matched = rules.filter((r: any) => r.on === msg.name);
        let handled = false;
        for (const rule of matched) {
          if (rule.action === 'setContext' && rule.key) {
            const val = rule.valueFrom && msg.payload && typeof msg.payload === 'object' ? msg.payload[rule.valueFrom] : msg.payload;
            onSetContext?.(rule.key, val);
            handled = true;
          }
        }
        if (!handled && (msg.name === 'symbolSelect' || msg.name === 'selectSymbol') && typeof msg.payload === 'string') {
          onSetContext?.('symbol', msg.payload);
        }
        return;
      }
      if (msg.type === 'query' && msg.requestId) {
        const cur = latestRef.current;
        const rawQuery = (msg.query || {}) as QuerySpec & { forceRefresh?: boolean };
        const forceRefresh = !!rawQuery.forceRefresh;
        const spec = resolveQueryForPlacement(rawQuery, cur.ctxPayload.params, cur.pageContext);
        const keySpec = stripQueryControlFields(spec);
        queryClient
          .fetchQuery<DataEnvelope>({
            queryKey: ['wm-port-query', keySpec] as const,
            queryFn: () => apiPost<DataEnvelope>('/api/data/query', { query: keySpec, ...(forceRefresh ? { forceRefresh: true } : {}) }),
            staleTime: resolveRpcStaleMs(spec.cacheTtlSec, forceRefresh),
          })
          .then((res) => sendToIframe({ type: 'rpcResult', requestId: msg.requestId, ok: true, result: res }))
          .catch((err) => sendToIframe({ type: 'rpcResult', requestId: msg.requestId, ok: false, error: err.message || '查询失败' }));
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [channelId, onEventLog, onSetContext, sendToIframe, queryClient]);

  const pendingPushRef = useRef(false);
  useEffect(() => {
    if (!bridgeUp) return;
    if (mountedCodeHashRef.current !== codeHash) {
      pendingPushRef.current = false;
      sendInit(false);
      return;
    }
    if (ctxSigRef.current === ctxSig) return;
    if (suspendUpdates) {
      pendingPushRef.current = true;
      return;
    }
    sendToIframe({ type: 'update', payload: { ctx: latestRef.current.ctxPayload } });
    ctxSigRef.current = ctxSig;
    pendingPushRef.current = false;
  }, [bridgeUp, codeHash, ctxSig, suspendUpdates, sendInit, sendToIframe]);

  const retryCard = useCallback(() => {
    setRuntimeError(null);
    setLoadTimedOut(false);
    setWidgetReady(false);
    widgetReadyRef.current = false;
    setBridgeUp(false);
    mountedCodeHashRef.current = null;
    setErrorBannerOpen(true);
    setIframeEpoch((n) => n + 1);
  }, []);

  const askAiFix = useCallback(() => {
    if (!runtimeError) return;
    const stack = (runtimeError.stack || '').trim().slice(0, 2000);
    const prompt = [
      '请帮我修复当前看板上一张运行报错的卡片，原地修改这张卡（不要新建卡片，不要改动它的位置尺寸，也不要改动其他卡片）。',
      `卡片名称：${card.name}`,
      `cardId：${card.id}`,
      `placementId：${placement.id}`,
      `所属页面 pageId：${placement.pageId}`,
      `错误信息：${runtimeError.message}`,
      stack ? `错误堆栈：\n${stack}` : '',
      '请先调用 get_card_source 读取这张卡当前的完整 HTML（传上面的 cardId），对照报错堆栈定位根因后，再用 update_card 更新它的 sourceHtml 进行原地修复。保留原有功能与数据绑定，只修复导致报错的问题。修复完成后简要说明根因和改动。',
    ].filter(Boolean).join('\n');
    window.dispatchEvent(new CustomEvent('wm:agent-auto-prompt', { detail: { text: prompt } }));
  }, [runtimeError, card.name, card.id, placement.id, placement.pageId]);

  const iframeSrc = `${SANDBOX_ORIGIN}/runner.html?channelId=${encodeURIComponent(channelId)}&parentOrigin=${encodeURIComponent(window.location.origin)}`;

  return (
    <div className="relative w-full h-full overflow-hidden" data-testid="card-renderer" data-placement-id={placement.id}>
      <iframe
        ref={iframeRef}
        key={iframeEpoch}
        src={iframeSrc}
        title={`widget-${card.name}-${placement.id}`}
        sandbox="allow-scripts allow-same-origin"
        loading="lazy"
        referrerPolicy="no-referrer"
        className="w-full h-full block border-0 bg-transparent"
      />

      {!widgetReady && !loadTimedOut && !runtimeError && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none bg-[#141414]/30">
          <div className="flex items-center gap-2 text-xs text-neutral-400 bg-black/40 px-3 py-1.5 rounded-full">
            <Loader2 size={13} className="animate-spin" />
            <span>加载组件中…</span>
          </div>
        </div>
      )}

      {loadTimedOut && !widgetReady && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#141414]/92 text-neutral-400 text-xs">
          <span>组件加载超时（沙箱未响应）</span>
          <button type="button" onClick={retryCard} className="px-3 py-1.5 rounded-lg bg-white text-neutral-900 text-xs font-medium hover:bg-neutral-200 cursor-pointer">
            重新加载
          </button>
        </div>
      )}

      {runtimeError && runtimeError.early && (
        <div data-no-drag className="absolute inset-0 z-20 flex flex-col items-center justify-center p-5 bg-[#171313]/95 text-center text-red-200" data-testid="card-early-error">
          <AlertTriangle size={24} className="text-red-400 mb-2" />
          <div className="text-sm font-medium mb-1">卡片脚本运行异常</div>
          <div className="text-xs text-red-300/80 max-w-full break-words line-clamp-3">{runtimeError.message}</div>
          <div className="flex items-center gap-2 mt-4">
            <button
              type="button"
              onClick={askAiFix}
              data-testid="card-ai-fix-btn"
              title="把报错信息交给 AI 智能体自动修复这张卡"
              className="px-3 py-1.5 rounded-lg bg-[#e5484d] text-white text-xs font-medium hover:bg-[#ef4438] cursor-pointer flex items-center gap-1.5"
            >
              <Sparkles size={12} /> 让 AI 修复
            </button>
            <button type="button" onClick={retryCard} className="px-3 py-1.5 rounded-lg bg-white text-neutral-900 text-xs font-medium hover:bg-neutral-200 cursor-pointer flex items-center gap-1.5">
              <RotateCw size={12} /> 重试
            </button>
          </div>
        </div>
      )}

      {runtimeError && !runtimeError.early && errorBannerOpen && (
        <div className="absolute top-2 left-2 z-20 max-w-[70%] rounded-lg bg-red-950/95 border border-red-500/40 px-2.5 py-1.5 text-[11px] text-red-200 shadow-lg" data-no-drag>
          <div className="flex items-center gap-2">
            <AlertTriangle size={12} className="text-red-400 shrink-0" />
            <button type="button" className="truncate hover:underline text-left cursor-pointer" onClick={() => setShowErrorDetail((v) => !v)} title={runtimeError.message}>
              运行提示：{runtimeError.message}
            </button>
            <button
              type="button"
              onClick={askAiFix}
              data-testid="card-ai-fix-btn"
              title="交给 AI 智能体修复这张卡片"
              className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/25 hover:bg-red-500/45 text-red-100 text-[10px] font-medium cursor-pointer border border-red-400/30"
            >
              <Sparkles size={10} /> AI 修复
            </button>
            <button type="button" onClick={retryCard} className="text-white/80 hover:text-white shrink-0 cursor-pointer" title="重载组件">
              <RotateCw size={11} />
            </button>
            <button type="button" onClick={() => setErrorBannerOpen(false)} className="text-white/60 hover:text-white shrink-0 cursor-pointer" title="关闭提示">
              <X size={11} />
            </button>
          </div>
          {showErrorDetail && runtimeError.stack && (
            <pre className="mt-1 max-h-28 overflow-auto text-[10px] text-red-200/80 whitespace-pre-wrap">{runtimeError.stack}</pre>
          )}
        </div>
      )}


    </div>
  );
});
