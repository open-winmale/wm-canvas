from __future__ import annotations

import asyncio
import base64
import json
import os
import time
import uuid
from collections import deque
from pathlib import Path
from typing import Any

from sqlalchemy import select
from starlette.concurrency import run_in_threadpool

from app.agent.pi_runtime import (
    ROOT_DIR,
    build_pi_args,
    build_pi_process_env,
    get_agent_log_dir,
)
from app.db.models import AgentAttachment, AgentChatSession, utc_now_iso
from app.db.session import SessionLocal
from app.services import attachment_service
from app.services.agent_config import (
    get_active_model_ref,
    provider_key_env_map,
    write_models_json,
)

WRITE_TOOLS = {
    "create_page",
    "add_card",
    "update_card",
    "move_card",
    "remove_card",
    "save_as_template",
}


def build_selected_skills_context(db_session_factory, skill_names: list[str] | None) -> tuple[str, list[dict[str, str]]]:
    from app.services import agent_skills_service

    clean: list[str] = []
    for raw in skill_names or []:
        name = str(raw or "").strip()
        if name and name not in clean:
            clean.append(name)
    clean = clean[:6]
    if not clean:
        return "", []

    blocks: list[str] = []
    metas: list[dict[str, str]] = []
    db = db_session_factory()
    try:
        for name in clean:
            try:
                res = agent_skills_service.activate_skill_for_runtime(db, name)
            except LookupError:
                raise ValueError(f"指定的技能「{name}」不存在或尚未启用")
            except PermissionError:
                raise ValueError(f"指定的技能「{name}」已被停用，请先在「设置 → Skill 技能」开启")
            blocks.append(str(res.get("text") or ""))
            metas.append({"name": name})
    finally:
        db.close()

    wrapped = (
        "<user_requested_skills>\n"
        "用户在本条消息中通过输入框 / 菜单显式指定本轮使用以下技能。技能正文已预加载在下方，"
        "请直接严格遵循这些规范执行用户任务（无需再重复调用 activate_skill 激活同名技能）：\n"
        + "\n\n".join(blocks)
        + "\n</user_requested_skills>"
    )
    return wrapped, metas


def _summarize_args(args: Any, limit: int = 240) -> str:
    if args is None:
        return ""
    try:
        if isinstance(args, dict):
            compact = {}
            for k, v in args.items():
                if isinstance(v, str) and len(v) > 120:
                    compact[k] = f"{v[:40]}…（共{len(v)}字）"
                else:
                    compact[k] = v
            s = json.dumps(compact, ensure_ascii=False)
        else:
            s = json.dumps(args, ensure_ascii=False)
    except Exception:
        s = str(args)
    return s if len(s) <= limit else s[: limit - 1] + "…"


def _extract_result_text(result: Any, limit: int = 400) -> str:
    if result is None:
        return ""
    content = result.get("content") if isinstance(result, dict) else None
    texts: list[str] = []
    if isinstance(content, list):
        for c in content:
            if isinstance(c, dict) and c.get("type") == "text":
                texts.append(str(c.get("text") or ""))
    s = "\n".join(texts).strip() or json.dumps(result, ensure_ascii=False)[:limit]
    return s if len(s) <= limit else s[: limit - 1] + "…"


class PiSession:
    def __init__(self, session_id: str, page_id: str, manager: "PiSessionManager", name: str = "", title: str = "新对话"):
        self.id = session_id
        self.page_id = page_id
        self.name = name or f"看板 {page_id} 会话"
        self.title = title or "新对话"
        self.manager = manager
        self.last_used_at = time.time()
        self.items: list[dict[str, Any]] = []
        self.events: deque[dict[str, Any]] = deque(maxlen=1000)
        self.seq = 0
        self.subscribers: set[asyncio.Queue] = set()
        self.pending: dict[str, asyncio.Future] = {}
        self.is_streaming = False
        self.proc: asyncio.subprocess.Process | None = None
        self.pi_session_file: str | None = None
        self.model_label: str = ""
        self.started_config_version: int = -1
        self.needs_restart = False
        self._cur_assistant_id: str | None = None
        self._reader_task: asyncio.Task | None = None
        self._stderr_task: asyncio.Task | None = None
        self._stderr_tail: deque[str] = deque(maxlen=30)
        self._lock = asyncio.Lock()
        self._proc_lock = asyncio.Lock()
        self._closing_proc = False
        self._closed = False

    # ---------------- 事件与历史 ----------------

    def _emit(self, payload: dict[str, Any]) -> dict[str, Any]:
        self.seq += 1
        frame = {"seq": self.seq, **payload}
        self.events.append(frame)
        for q in list(self.subscribers):
            if q.full():
                try:
                    q.get_nowait()
                except Exception:
                    pass
            try:
                q.put_nowait(frame)
            except Exception:
                pass
        return frame

    def _upsert_item(self, item: dict[str, Any]) -> None:
        for i, existing in enumerate(self.items):
            if existing["id"] == item["id"]:
                self.items[i] = {**existing, **item}
                break
        else:
            self.items.append(item)
        self._emit({"type": "item_upsert", "item": item})

    def persist(self, touch: bool = True) -> None:
        try:
            factory = self.manager.db_session_factory
            db = factory()
            try:
                row = db.get(AgentChatSession, self.id)
                if row is None:
                    row = AgentChatSession(id=self.id, page_id=self.page_id)
                    db.add(row)
                row.page_id = self.page_id
                row.title = (self.title or "新对话")[:200]
                row.pi_session_file = self.pi_session_file or ""
                row.items_json = list(self.items[-200:])
                if touch:
                    row.updated_at = utc_now_iso()
                db.commit()
            finally:
                db.close()
        except Exception:
            pass

    def _append_user_item(self, text: str, attachments_meta: list[dict[str, Any]] | None = None, skills_meta: list[dict[str, str]] | None = None) -> None:
        item: dict[str, Any] = {"id": f"u-{uuid.uuid4().hex[:10]}", "role": "user", "text": text}
        if attachments_meta:
            item["attachments"] = attachments_meta
        if skills_meta:
            item["skills"] = skills_meta
        self.items.append(item)
        if not self.title or self.title == "新对话":
            title_src = text.strip() or (skills_meta[0]["name"] if skills_meta else "") or (attachments_meta[0]["name"] if attachments_meta else "")
            if title_src:
                clean = " ".join(title_src.split())
                self.title = clean[:34] + ("…" if len(clean) > 34 else "")
        self.last_used_at = time.time()
        self.persist(touch=True)
        self._emit({"type": "item_upsert", "item": item})

    # ---------------- 子进程 IO ----------------

    async def _read_stdout(self) -> None:
        proc = self.proc
        if proc is None or proc.stdout is None:
            return
        buf = bytearray()
        try:
            while True:
                chunk = await proc.stdout.read(65536)
                if not chunk:
                    break
                buf.extend(chunk)
                while True:
                    idx = buf.find(b"\n")
                    if idx < 0:
                        break
                    line_bytes = bytes(buf[:idx])
                    del buf[: idx + 1]
                    line = line_bytes.decode("utf-8", errors="replace").strip()
                    if not line:
                        continue
                    try:
                        record = json.loads(line)
                    except Exception:
                        continue
                    if isinstance(record, dict):
                        self._handle_record(record)
            if buf.strip():
                try:
                    record = json.loads(bytes(buf).decode("utf-8", errors="replace").strip())
                    if isinstance(record, dict):
                        self._handle_record(record)
                except Exception:
                    pass
        except asyncio.CancelledError:
            return
        except Exception:
            pass
        finally:
            for fut in list(self.pending.values()):
                if not fut.done():
                    fut.set_exception(RuntimeError("Agent 进程连接已断开"))
            self.pending.clear()
            if not self._closing_proc and not self._closed:
                self.is_streaming = False
                tail = " / ".join(list(self._stderr_tail)[-5:]).strip()
                msg = "Agent 进程意外退出，发送下一条消息将自动重启并恢复当前对话"
                if tail:
                    msg += f"（{tail[:200]}）"
                self._emit({"type": "error", "message": msg})
                self._emit({"type": "agent_settled"})
            self.proc = None if self.proc is proc else self.proc

    async def _read_stderr(self) -> None:
        proc = self.proc
        if proc is None or proc.stderr is None:
            return
        log_path: Path | None = None
        try:
            log_dir = get_agent_log_dir()
            log_dir.mkdir(parents=True, exist_ok=True)
            log_path = log_dir / f"{self.id}.log"
            with log_path.open("a", encoding="utf-8") as fh:
                while True:
                    line = await proc.stderr.readline()
                    if not line:
                        break
                    text = line.decode("utf-8", errors="replace").rstrip()
                    if text:
                        self._stderr_tail.append(text)
                        fh.write(text + "\n")
                        fh.flush()
        except asyncio.CancelledError:
            return
        except Exception:
            pass

    def _handle_record(self, record: dict[str, Any]) -> None:
        rtype = record.get("type")
        if rtype == "response":
            rid = record.get("id")
            fut = self.pending.pop(rid, None) if rid else None
            if fut is not None and not fut.done():
                fut.set_result(record)
            return

        if rtype == "agent_start":
            self.is_streaming = True
            self._emit({"type": "turn_start"})
        elif rtype == "message_start":
            msg = record.get("message") or {}
            if isinstance(msg, dict) and msg.get("role") == "assistant":
                item_id = f"a-{uuid.uuid4().hex[:10]}"
                self._cur_assistant_id = item_id
                self.items.append({"id": item_id, "role": "assistant", "text": "", "thinking": ""})
                self._emit({"type": "item_upsert", "item": {"id": item_id, "role": "assistant", "text": "", "thinking": ""}})
        elif rtype == "message_update":
            evt = record.get("assistantMessageEvent") or {}
            if not isinstance(evt, dict):
                return
            etype = evt.get("type")
            if etype == "text_delta":
                delta = evt.get("delta") or ""
                if not delta:
                    return
                item = self._find_or_create_assistant()
                item["text"] = item.get("text", "") + delta
                self._emit({"type": "text_delta", "itemId": item["id"], "delta": delta})
            elif etype == "thinking_delta":
                delta = evt.get("delta") or ""
                if not delta:
                    return
                item = self._find_or_create_assistant()
                item["thinking"] = item.get("thinking", "") + delta
                self._emit({"type": "thinking_delta", "itemId": item["id"], "delta": delta})
        elif rtype == "message_end":
            msg = record.get("message") or {}
            if not isinstance(msg, dict):
                return
            if msg.get("role") == "assistant":
                item = self._find_or_create_assistant()
                if not item.get("text") and isinstance(msg.get("content"), list):
                    parts = [c.get("text", "") for c in msg["content"] if isinstance(c, dict) and c.get("type") == "text"]
                    item["text"] = "".join(parts)
                self._emit({"type": "item_upsert", "item": dict(item)})
                if msg.get("stopReason") == "error":
                    err = msg.get("errorMessage") or "模型请求返回错误（请检查设置中的 URL、模型 ID 与 API Key）"
                    self._emit({"type": "error", "message": str(err)})
        elif rtype == "tool_execution_start":
            tid = record.get("toolCallId") or f"t-{uuid.uuid4().hex[:8]}"
            tname = record.get("toolName") or "tool"
            args_summary = _summarize_args(record.get("args"))
            item = {
                "id": tid,
                "role": "tool",
                "toolName": tname,
                "argsSummary": args_summary,
                "status": "running",
                "toolOk": None,
            }
            self.items.append(item)
            self._emit({"type": "item_upsert", "item": item})
        elif rtype == "tool_execution_end":
            tid = record.get("toolCallId")
            tname = record.get("toolName") or "tool"
            is_err = bool(record.get("isError"))
            summary = _extract_result_text(record.get("result"))
            target = next((it for it in self.items if it["id"] == tid), None)
            patch = {
                "role": "tool",
                "toolName": tname,
                "status": "error" if is_err else "done",
                "toolOk": not is_err,
                "toolResultSummary": summary,
            }
            if target is None:
                patch["id"] = tid
                self.items.append({**patch, "argsSummary": ""})
            else:
                target.update(patch)
            self._emit({"type": "item_upsert", "item": {"id": tid, **patch}})
            if (not is_err) and tname in WRITE_TOOLS:
                self._emit({"type": "board_dirty"})
        elif rtype == "auto_retry_start":
            err_msg = record.get("errorMessage") or record.get("errorMessageText") or "模型请求暂时失败"
            self._emit({"type": "notice", "level": "warning", "message": f"模型服务暂时异常，正在自动重试：{err_msg}"})
        elif rtype == "extension_error":
            err_text = str(record.get("error") or record.get("message") or "")
            if "mcp" in err_text.lower():
                self._emit({"type": "notice", "level": "warning", "message": f"外部 MCP 服务提示：{err_text[:350]}"})
            else:
                self._emit({"type": "error", "message": f"工具扩展异常：{err_text}"[:400]})
        elif rtype == "extension_ui_request":
            self._handle_extension_ui_request(record)
        elif rtype == "agent_settled":
            self.is_streaming = False
            self._cur_assistant_id = None
            self.persist(touch=True)
            self._emit({"type": "agent_settled"})
            if self.needs_restart or self.started_config_version != self.manager.config_version:
                self.needs_restart = False
                asyncio.create_task(self.recycle_process())

    def _find_or_create_assistant(self) -> dict[str, Any]:
        for it in reversed(self.items):
            if it["id"] == self._cur_assistant_id and self._cur_assistant_id:
                return it
        item_id = self._cur_assistant_id or f"a-{uuid.uuid4().hex[:10]}"
        self._cur_assistant_id = item_id
        item = {"id": item_id, "role": "assistant", "text": "", "thinking": ""}
        self.items.append(item)
        return item

    # ---------------- RPC 调用与进程生命周期 ----------------

    def _write_stdin_nowait(self, payload: dict[str, Any]) -> None:
        proc = self.proc
        if proc is None or proc.returncode is not None or proc.stdin is None:
            return
        try:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8") + b"\n"
            proc.stdin.write(data)
        except Exception:
            pass

    def _handle_extension_ui_request(self, record: dict[str, Any]) -> None:
        req_id = record.get("id")
        method = str(record.get("method") or "")
        fire_and_forget = {"notify", "setStatus", "setWidget", "setTitle", "set_editor_text"}
        if req_id and method not in fire_and_forget:
            self._write_stdin_nowait({"type": "extension_ui_response", "id": req_id, "cancelled": True})
            self._emit({
                "type": "notice",
                "level": "warning",
                "message": "已自动取消一项后台交互确认请求（如外部 MCP 授权或工具确认弹窗）以防会话卡死；如需配置凭证请在「设置 → MCP 服务」中操作。",
            })
        elif method == "notify":
            msg = str(record.get("message") or "").strip()
            ntype = str(record.get("notifyType") or "info")
            if msg and ntype in ("warning", "error"):
                self._emit({"type": "notice", "level": "warning", "message": f"Agent 扩展提示：{msg[:300]}"})

    async def _send_rpc(self, cmd: dict[str, Any], timeout: float = 20.0, check: bool = True) -> dict[str, Any]:
        proc = self.proc
        if proc is None or proc.returncode is not None or proc.stdin is None:
            raise RuntimeError("Agent 进程未运行")
        self.manager.req_seq += 1
        rid = f"req-{self.manager.req_seq}-{uuid.uuid4().hex[:6]}"
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self.pending[rid] = fut
        payload = json.dumps({**cmd, "id": rid}, ensure_ascii=False) + "\n"
        try:
            proc.stdin.write(payload.encode("utf-8"))
            await proc.stdin.drain()
            resp = await asyncio.wait_for(fut, timeout=timeout)
        except BaseException:
            self.pending.pop(rid, None)
            raise
        if check and not resp.get("success", False):
            raise RuntimeError(str(resp.get("error") or f"RPC 命令 {cmd.get('type')} 执行失败"))
        return resp

    def _resolve_model_ref(self) -> dict[str, Any]:
        factory = self.manager.db_session_factory
        db = factory()
        try:
            write_models_json(db)
            ref = get_active_model_ref(db)
        finally:
            db.close()
        if ref is None:
            raise RuntimeError("尚未启用 AI 模型：请在右上角「设置 → AI 智能体 (Pi)」中添加供应商、填写模型并设为当前使用")
        return ref

    async def ensure_started(self) -> None:
        if self._closed:
            raise RuntimeError("会话已关闭")
        async with self._proc_lock:
            if self.proc is not None and self.proc.returncode is None:
                if self.started_config_version == self.manager.config_version and not self.needs_restart:
                    return
                await self._recycle_locked()
            await self.manager.reap_idle_processes(exclude=self.id, max_idle=4)
            self.last_used_at = time.time()
            await self._spawn_locked()

    async def _spawn_locked(self) -> None:
        ref = self._resolve_model_ref()
        factory = self.manager.db_session_factory
        db = factory()
        try:
            key_env = provider_key_env_map(db)
            from app.services.agent_mcp_service import mcp_secret_process_env

            mcp_env = mcp_secret_process_env(db)
            mcp_env["WMCANVAS_SESSION_ID"] = self.id
        finally:
            db.close()

        args = build_pi_args(ref, session_file=self.pi_session_file)
        env = build_pi_process_env(self.page_id, key_env, extra_env=mcp_env)
        self._closing_proc = False
        try:
            self.proc = await asyncio.create_subprocess_exec(
                *args,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                cwd=str(ROOT_DIR),
                env=env,
                limit=32 * 1024 * 1024,
            )
        except Exception as exc:
            self.proc = None
            raise RuntimeError(f"无法启动 Pi 子进程：{exc}") from exc

        self.started_config_version = self.manager.config_version
        self.needs_restart = False
        self._reader_task = asyncio.create_task(self._read_stdout())
        self._stderr_task = asyncio.create_task(self._read_stderr())

        state_resp = await self._send_rpc({"type": "get_state"}, timeout=25.0)
        data = state_resp.get("data") or {}
        self.pi_session_file = data.get("sessionFile") or self.pi_session_file
        self.is_streaming = bool(data.get("isStreaming"))
        m = data.get("model") or {}
        self.model_label = m.get("id") or ref["modelId"]
        self.persist(touch=False)

    async def _recycle_locked(self) -> None:
        proc = self.proc
        self.proc = None
        self._closing_proc = True
        for fut in list(self.pending.values()):
            if not fut.done():
                fut.set_exception(RuntimeError("Agent 进程正在重启"))
        self.pending.clear()

        if proc is not None and proc.returncode is None:
            try:
                if proc.stdin:
                    proc.stdin.close()
            except Exception:
                pass
            try:
                await asyncio.wait_for(proc.wait(), timeout=2.0)
            except Exception:
                try:
                    proc.terminate()
                    await asyncio.wait_for(proc.wait(), timeout=2.0)
                except Exception:
                    try:
                        proc.kill()
                        await asyncio.wait_for(proc.wait(), timeout=3.0)
                    except Exception:
                        pass

        if proc is not None:
            transport = getattr(proc, "_transport", None)
            if transport is not None:
                try:
                    transport.close()
                except Exception:
                    pass
        for task in (self._reader_task, self._stderr_task):
            if task and not task.done():
                task.cancel()
                try:
                    await task
                except BaseException:
                    pass
        await asyncio.sleep(0)
        self._reader_task = None
        self._stderr_task = None
        self._closing_proc = False

    async def recycle_process(self) -> None:
        async with self._proc_lock:
            await self._recycle_locked()

    async def start_initial(self) -> None:
        await self.ensure_started()

    def _prepare_attachment_payload(self, attachment_ids: list[str]) -> tuple[list[dict[str, Any]], str, list[dict[str, Any]]]:
        db = self.manager.db_session_factory()
        try:
            rows = list(db.scalars(select(AgentAttachment).where(AgentAttachment.id.in_(attachment_ids))).all())
            by_id = {r.id: r for r in rows}
            ordered: list[AgentAttachment] = []
            for aid in attachment_ids:
                row = by_id.get(aid)
                if row is None:
                    raise ValueError("部分附件不存在或已过期，请重新上传")
                ordered.append(row)

            has_image = any(r.kind == "image" for r in ordered)
            if has_image:
                ref = get_active_model_ref(db)
                model_obj = (ref or {}).get("model") or {}
                if not model_obj.get("image"):
                    raise ValueError("当前模型未开启图片输入能力，请在设置中为该模型勾选「图片」或切换模型")

            images: list[dict[str, Any]] = []
            file_rows: list[AgentAttachment] = []
            for r in ordered:
                if r.kind == "image":
                    raw = attachment_service.resolve_stored_path(r).read_bytes()
                    images.append({
                        "type": "image",
                        "data": base64.b64encode(raw).decode("ascii"),
                        "mimeType": r.mime_type,
                    })
                else:
                    file_rows.append(r)
            file_ctx = attachment_service.build_prompt_context(file_rows) if file_rows else ""
            return images, file_ctx, [attachment_service.attachment_to_meta(r) for r in ordered]
        finally:
            db.close()

    async def send_message(self, text: str, attachment_ids: list[str] | None = None, skill_names: list[str] | None = None) -> str:
        text = (text or "").strip()
        attachment_ids = list(attachment_ids or [])
        skill_names = [str(s).strip() for s in (skill_names or []) if str(s).strip()][:6]
        if not text and not attachment_ids and not skill_names:
            raise ValueError("消息、技能与附件不能同时为空")
        if len(attachment_ids) > 8:
            raise ValueError("单条消息附件不能超过 8 个")

        images: list[dict[str, Any]] = []
        file_ctx = ""
        attachments_meta: list[dict[str, Any]] = []
        if attachment_ids:
            images, file_ctx, attachments_meta = await run_in_threadpool(self._prepare_attachment_payload, attachment_ids)

        skills_ctx, skills_meta = await run_in_threadpool(build_selected_skills_context, self.manager.db_session_factory, skill_names)
        rpc_text = text or ("请按照指定技能的规范协助我处理当前看板任务。" if skills_ctx else "请查看并分析我上传的附件。")
        rpc_message = ((skills_ctx + "\n\n") if skills_ctx else "") + rpc_text + (("\n\n" + file_ctx) if file_ctx else "")

        async with self._lock:
            needs_relaunch = (
                self.proc is None
                or self.proc.returncode is not None
                or self.needs_restart
                or self.started_config_version != self.manager.config_version
            )
            if needs_relaunch:
                await self.recycle_process()
                await self.ensure_started()
            cmd: dict[str, Any] = {"type": "prompt", "message": rpc_message}
            if images:
                cmd["images"] = images
            if self.is_streaming:
                cmd["streamingBehavior"] = "steer"
            await self._send_rpc(cmd, timeout=30.0)
            self._append_user_item(text, attachments_meta, skills_meta)
            return "steer" if "streamingBehavior" in cmd else "started"

    async def abort(self) -> None:
        async with self._lock:
            if self.proc is None or self.proc.returncode is not None:
                self.is_streaming = False
                self._emit({"type": "agent_settled"})
                return
            try:
                await self._send_rpc({"type": "clear_queue"}, timeout=5.0, check=False)
            except Exception:
                pass
            try:
                await self._send_rpc({"type": "abort"}, timeout=10.0, check=False)
            except Exception:
                self.is_streaming = False
                self._emit({"type": "agent_settled"})

    async def reset_conversation(self) -> None:
        async with self._lock:
            if self.proc is not None and self.proc.returncode is None and not self.is_streaming:
                try:
                    await self._send_rpc({"type": "new_session"}, timeout=15.0)
                    state = await self._send_rpc({"type": "get_state"}, timeout=10.0)
                    self.pi_session_file = (state.get("data") or {}).get("sessionFile") or self.pi_session_file
                except Exception:
                    await self.recycle_process()
                    self.pi_session_file = None
                    await self.ensure_started()
            else:
                await self.recycle_process()
                self.pi_session_file = None
                await self.ensure_started()
            self.items = []
            self.events.clear()
            self.is_streaming = False
            self._cur_assistant_id = None
            self.persist(touch=True)
            self._emit({"type": "reset"})

    def public_state(self) -> dict[str, Any]:
        return {
            "sessionId": self.id,
            "pageId": self.page_id,
            "title": self.title,
            "isStreaming": self.is_streaming,
            "model": self.model_label,
            "seq": self.seq,
            "items": self.items,
        }

    async def close(self) -> None:
        self._closed = True
        async with self._proc_lock:
            await self._recycle_locked()


class PiSessionManager:
    def __init__(self, db_session_factory=None):
        self.sessions: dict[str, PiSession] = {}
        self.config_version = 1
        self.req_seq = 0
        self.db_session_factory = db_session_factory or SessionLocal

    def create_session(self, page_id: str, name: str = "", title: str = "新对话") -> PiSession:
        sid = uuid.uuid4().hex
        s = PiSession(sid, page_id, self, name=name, title=title)
        self.sessions[sid] = s
        s.persist(touch=False)
        return s

    def get(self, session_id: str) -> PiSession | None:
        return self.sessions.get(session_id)

    def restore_or_get(self, session_id: str) -> PiSession | None:
        if session_id in self.sessions:
            return self.sessions[session_id]
        try:
            factory = self.db_session_factory
            db = factory()
            try:
                row = db.get(AgentChatSession, session_id)
                if row is None:
                    return None
                s = PiSession(row.id, row.page_id, self, title=row.title or "新对话")
                s.pi_session_file = row.pi_session_file or None
                s.items = list(row.items_json or [])
                s.started_config_version = -1
                self.sessions[s.id] = s
                return s
            finally:
                db.close()
        except Exception:
            return None

    def list_sessions(self, page_id: str | None = None) -> list[dict[str, Any]]:
        try:
            db = self.db_session_factory()
            try:
                stmt = select(AgentChatSession).order_by(AgentChatSession.updated_at.desc())
                if page_id:
                    stmt = stmt.where(AgentChatSession.page_id == page_id)
                rows = list(db.scalars(stmt).all())
                out = []
                for r in rows:
                    live = self.sessions.get(r.id)
                    items = r.items_json or []
                    out.append({
                        "sessionId": r.id,
                        "pageId": r.page_id,
                        "title": r.title or "新对话",
                        "isStreaming": bool(live and live.is_streaming),
                        "messageCount": len(items),
                        "createdAt": r.created_at,
                        "updatedAt": r.updated_at,
                    })
                return out
            finally:
                db.close()
        except Exception:
            return []

    async def reap_idle_processes(self, exclude: str, max_idle: int = 4) -> None:
        idle = [
            s for s in self.sessions.values()
            if s.id != exclude and s.proc is not None and s.proc.returncode is None and not s.is_streaming
        ]
        idle.sort(key=lambda s: s.last_used_at)
        while len(idle) > max_idle:
            victim = idle.pop(0)
            try:
                await victim.recycle_process()
            except Exception:
                pass

    async def remove(self, session_id: str) -> bool:
        s = self.sessions.pop(session_id, None)
        if s is not None:
            await s.close()
        try:
            db = self.db_session_factory()
            try:
                row = db.get(AgentChatSession, session_id)
                if row is not None:
                    db.delete(row)
                    db.commit()
                    return True
            finally:
                db.close()
        except Exception:
            pass
        return s is not None

    async def on_config_changed(self) -> None:
        self.config_version += 1
        async def _apply(s: PiSession):
            try:
                if s.is_streaming:
                    s.needs_restart = True
                else:
                    await s.recycle_process()
            except Exception:
                pass

        await asyncio.gather(*(_apply(s) for s in list(self.sessions.values())), return_exceptions=True)

    async def close_all(self) -> None:
        await asyncio.gather(*(s.close() for s in list(self.sessions.values())), return_exceptions=True)
        self.sessions.clear()


_manager: PiSessionManager | None = None


def get_session_manager() -> PiSessionManager:
    global _manager
    if _manager is None:
        _manager = PiSessionManager()
    return _manager


def set_session_manager(mgr: PiSessionManager | None) -> None:
    global _manager
    _manager = mgr
