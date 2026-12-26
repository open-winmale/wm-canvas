import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiGet, apiPost } from '../api/client';

export interface AgentItem {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'proposal';
  proposal?: any;
  skills?: { name: string }[];
  text?: string;
  thinking?: string;
  toolName?: string;
  argsSummary?: string;
  toolResultSummary?: string;
  status?: 'running' | 'done' | 'error';
  toolOk?: boolean | null;
  attachments?: import('./attachments').AttachmentMeta[];
}

function storageKey(pageId: string) {
  return `wm-agent-session:${pageId}`;
}

export function useAgentSession(pageId: string, open: boolean, ready: boolean) {
  const queryClient = useQueryClient();
  const [items, setItems] = useState<AgentItem[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [initializing, setInitializing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notices, setNotices] = useState<{ id: number; text: string }[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);

  const [requestedSid, setRequestedSid] = useState<string | null>(null);
  const [sessionNonce, setSessionNonce] = useState(0);

  const sessionIdRef = useRef<string | null>(null);
  const bootPromiseRef = useRef<Promise<string> | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const dirtyTimerRef = useRef<number | null>(null);
  const noticeSeqRef = useRef(1);

  const closeStream = useCallback(() => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
  }, []);

  const applyFrame = useCallback((frame: any) => {
    switch (frame.type) {
      case 'turn_start':
        setIsStreaming(true);
        break;
      case 'item_upsert': {
        const it = frame.item as AgentItem;
        if (!it || !it.id) return;
        setItems((prev) => {
          const idx = prev.findIndex((p) => p.id === it.id);
          if (idx >= 0) {
            const next = prev.slice();
            next[idx] = { ...next[idx], ...it };
            return next;
          }
          return [...prev, it];
        });
        break;
      }
      case 'text_delta':
        setItems((prev) => {
          const idx = prev.findIndex((p) => p.id === frame.itemId);
          if (idx < 0) return [...prev, { id: frame.itemId, role: 'assistant', text: frame.delta }];
          const next = prev.slice();
          next[idx] = { ...next[idx], text: (next[idx].text || '') + (frame.delta || '') };
          return next;
        });
        break;
      case 'thinking_delta':
        setItems((prev) => {
          const idx = prev.findIndex((p) => p.id === frame.itemId);
          if (idx < 0) return [...prev, { id: frame.itemId, role: 'assistant', text: '', thinking: frame.delta }];
          const next = prev.slice();
          next[idx] = { ...next[idx], thinking: (next[idx].thinking || '') + (frame.delta || '') };
          return next;
        });
        break;
      case 'board_dirty':
        if (dirtyTimerRef.current) window.clearTimeout(dirtyTimerRef.current);
        dirtyTimerRef.current = window.setTimeout(() => {
          queryClient.invalidateQueries({ queryKey: ['page'] });
          queryClient.invalidateQueries({ queryKey: ['pages'] });
          queryClient.invalidateQueries({ queryKey: ['templates'] });
        }, 300);
        break;
      case 'notice': {
        const id = noticeSeqRef.current++;
        setNotices((prev) => [...prev.slice(-3), { id, text: String(frame.message || '') }]);
        window.setTimeout(() => setNotices((prev) => prev.filter((n) => n.id !== id)), 10000);
        break;
      }
      case 'error':
        setError(String(frame.message || '智能体运行出现异常'));
        break;
      case 'agent_settled': {
        setIsStreaming(false);
        const sid = sessionIdRef.current;
        if (sid) {
          apiGet(`/api/agent/sessions/${encodeURIComponent(sid)}`)
            .then((snap) => {
              if (sessionIdRef.current === sid) {
                setItems(snap.items || []);
                setIsStreaming(!!snap.isStreaming);
              }
            })
            .catch(() => {});
        }
        break;
      }
      case 'reset':
        setItems([]);
        setIsStreaming(false);
        setError(null);
        setNotices([]);
        break;
    }
  }, [queryClient]);

  const openEventStream = useCallback((sid: string, fromSeq: number) => {
    closeStream();
    const es = new EventSource(`/api/agent/sessions/${encodeURIComponent(sid)}/events?lastEventId=${fromSeq}`);
    es.onmessage = (ev) => {
      try {
        applyFrame(JSON.parse(ev.data));
      } catch {
        // ignore malformed frame
      }
    };
    esRef.current = es;
  }, [applyFrame, closeStream]);

  const ensureSession = useCallback(async (): Promise<string> => {
    if (bootPromiseRef.current) return bootPromiseRef.current;
    const p = (async () => {
      setInitializing(true);
      setError(null);
      try {
        const adopt = (snap: any, sid: string) => {
          sessionStorage.setItem(storageKey(pageId), sid);
          sessionIdRef.current = sid;
          setSessionId(sid);
          setItems(snap.items || []);
          setIsStreaming(!!snap.isStreaming);
          openEventStream(sid, snap.seq || 0);
          return sid;
        };

        if (requestedSid) {
          try {
            const snap = await apiGet(`/api/agent/sessions/${encodeURIComponent(requestedSid)}`);
            return adopt(snap, requestedSid);
          } catch {
            // 指定的会话已被删除则回退到默认会话或新建
          }
        }

        const stored = sessionStorage.getItem(storageKey(pageId));
        if (stored && !requestedSid) {
          try {
            const snap = await apiGet(`/api/agent/sessions/${encodeURIComponent(stored)}`);
            return adopt(snap, stored);
          } catch {
            sessionStorage.removeItem(storageKey(pageId));
          }
        }

        const created = await apiPost('/api/agent/sessions', { pageId });
        return adopt(created, created.sessionId);
      } finally {
        setInitializing(false);
      }
    })();
    bootPromiseRef.current = p;
    try {
      return await p;
    } catch (err) {
      if (bootPromiseRef.current === p) bootPromiseRef.current = null;
      throw err;
    }
  }, [pageId, requestedSid, openEventStream]);

  useEffect(() => {
    if (!open || !ready) {
      closeStream();
      if (!open) {
        bootPromiseRef.current = null;
        sessionIdRef.current = null;
      }
      return;
    }
    ensureSession().catch((err: any) => {
      setError(err?.message || '创建智能体会话失败');
      setInitializing(false);
    });
    return () => {
      closeStream();
      bootPromiseRef.current = null;
      sessionIdRef.current = null;
    };
  }, [open, ready, pageId, sessionNonce, ensureSession, closeStream]);

  const switchSession = useCallback((sid: string) => {
    if (!sid || sid === sessionIdRef.current) return;
    setError(null);
    setItems([]);
    setIsStreaming(false);
    setRequestedSid(sid);
    setSessionNonce((n) => n + 1);
  }, []);

  const startNewSession = useCallback(() => {
    setError(null);
    setItems([]);
    setIsStreaming(false);
    sessionStorage.removeItem(storageKey(pageId));
    setRequestedSid(null);
    setSessionNonce((n) => n + 1);
  }, [pageId]);

  const sendMessage = useCallback(async (raw: string, attachmentIds: string[] = [], skillNames: string[] = []) => {
    const message = (raw || '').trim();
    const cleanSkills = skillNames.filter((s) => !!s).slice(0, 6);
    if (!message && !attachmentIds.length && !cleanSkills.length) return;
    setError(null);
    try {
      const sid = await ensureSession();
      setIsStreaming(true);
      try {
        await apiPost(`/api/agent/sessions/${encodeURIComponent(sid)}/messages`, { message, attachmentIds, skillNames: cleanSkills });
      } catch (err: any) {
        if (err?.status === 404) {
          sessionStorage.removeItem(storageKey(pageId));
          setRequestedSid(null);
          setSessionNonce((n) => n + 1);
          throw err;
        } else {
          throw err;
        }
      }
    } catch (err: any) {
      setIsStreaming(false);
      setError(err?.message || '发送失败');
    }
  }, [ensureSession, pageId]);

  const abort = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await apiPost(`/api/agent/sessions/${encodeURIComponent(sid)}/abort`);
    } catch (err: any) {
      setError(err?.message || '停止失败');
    }
  }, []);

  return { items, isStreaming, initializing, error, setError, notices, sessionId, switchSession, sendMessage, abort, reset: startNewSession };
}
