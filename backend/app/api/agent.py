from __future__ import annotations

import asyncio
import json

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.agent.session_manager import get_session_manager
from app.db.models import AgentAttachment
from app.db.session import get_db
from app.schemas.domain import AgentMessageCreate, AgentSessionCreate
from app.services import attachment_service
from app.services.agent_config import get_active_model_ref, get_public_settings
from app.services.datasources.base import DataQueryError

router = APIRouter(prefix="/api/agent", tags=["agent"])


@router.post("/web-fetch")
async def web_fetch_page(payload: dict):
    from app.services.web_fetch_service import fetch_web_page

    url = str(payload.get("url") or "").strip()
    offset = int(payload.get("offset") or 0)
    max_chars = int(payload.get("maxChars") or 12000)
    try:
        return await run_in_threadpool(fetch_web_page, url, offset, max_chars)
    except DataQueryError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message, "hint": exc.hint}) from exc


@router.get("/status")
def agent_status(db: Session = Depends(get_db)):
    settings = get_public_settings(db)
    active_pid = settings["activeProviderId"]
    active_name = next((p["name"] for p in settings["providers"] if p["id"] == active_pid), "")
    pi_status = settings["piStatus"]
    return {
        "available": bool(pi_status["available"]),
        "piVersion": pi_status.get("version"),
        "piStatus": pi_status,
        "activeProviderName": active_name,
        "activeModel": settings["activeModel"],
        "ready": bool(pi_status["available"] and active_pid and settings["activeModel"]),
    }


@router.post("/sessions")
async def create_session(payload: AgentSessionCreate, db: Session = Depends(get_db)):
    from app.db.models import Page

    if db.get(Page, payload.pageId) is None:
        raise HTTPException(status_code=404, detail={"code": "PAGE_NOT_FOUND", "message": "看板页面不存在"})
    mgr = get_session_manager()
    if get_active_model_ref(db) is None:
        raise HTTPException(
            status_code=400,
            detail={"code": "AGENT_MODEL_NOT_CONFIGURED", "message": "尚未配置 AI 供应商与模型，请先在「设置 → AI 智能体 (Pi)」中添加并启用模型"},
        )
    s = mgr.create_session(payload.pageId, name=payload.name or "")
    try:
        await s.start_initial()
    except Exception as exc:
        await s.close()
        mgr.sessions.pop(s.id, None)
        raise HTTPException(status_code=502, detail={"code": "AGENT_START_FAILED", "message": f"Agent 启动失败：{exc}"}) from exc
    return s.public_state()


def _get_session_or_404(session_id: str):
    s = get_session_manager().restore_or_get(session_id)
    if s is None:
        raise HTTPException(status_code=404, detail={"code": "AGENT_SESSION_NOT_FOUND", "message": "会话不存在或已被删除"})
    return s


@router.get("/sessions")
def list_sessions(pageId: str | None = None):
    return get_session_manager().list_sessions(pageId)


@router.get("/sessions/{session_id}")
def get_session(session_id: str):
    return _get_session_or_404(session_id).public_state()


@router.post("/sessions/{session_id}/messages")
async def post_message(session_id: str, payload: AgentMessageCreate):
    s = _get_session_or_404(session_id)
    try:
        if payload.skillNames:
            mode = await s.send_message(payload.message, payload.attachmentIds, payload.skillNames)
        else:
            mode = await s.send_message(payload.message, payload.attachmentIds)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "AGENT_ATTACHMENT_INVALID", "message": str(exc)}) from exc
    except DataQueryError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message, "hint": exc.hint}) from exc
    except RuntimeError as exc:
        msg = str(exc)
        status = 400 if "尚未启用 AI 模型" in msg else 502
        raise HTTPException(status_code=status, detail={"code": "AGENT_PROMPT_FAILED", "message": msg}) from exc
    return {"ok": True, "mode": mode, "isStreaming": True}


@router.post("/sessions/{session_id}/abort")
async def abort_session(session_id: str):
    s = _get_session_or_404(session_id)
    await s.abort()
    return {"ok": True}


@router.post("/sessions/{session_id}/reset")
async def reset_session(session_id: str):
    s = _get_session_or_404(session_id)
    await s.reset_conversation()
    return {"ok": True}


@router.delete("/sessions/{session_id}")
async def delete_session(session_id: str):
    ok = await get_session_manager().remove(session_id)
    return {"ok": ok}


@router.get("/sessions/{session_id}/events")
async def session_events(session_id: str, request: Request):
    s = _get_session_or_404(session_id)

    last_id_header = request.headers.get("last-event-id") or request.query_params.get("lastEventId") or ""
    try:
        last_seq = int(last_id_header)
    except Exception:
        last_seq = 0

    q: asyncio.Queue = asyncio.Queue(maxsize=1000)
    s.subscribers.add(q)
    replay = [f for f in list(s.events) if f["seq"] > last_seq] if last_seq else []

    def format_frame(frame: dict) -> str:
        data = json.dumps({k: v for k, v in frame.items() if k != "seq"}, ensure_ascii=False)
        return f"id: {frame['seq']}\nevent: message\ndata: {data}\n\n"

    async def stream():
        last_sent = last_seq
        try:
            for frame in replay:
                if frame["seq"] > last_sent:
                    last_sent = frame["seq"]
                    yield format_frame(frame)
            if not replay:
                yield ": connected\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    frame = await asyncio.wait_for(q.get(), timeout=15.0)
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
                    continue
                if frame["seq"] <= last_sent:
                    continue
                last_sent = frame["seq"]
                yield format_frame(frame)
        finally:
            s.subscribers.discard(q)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


def _attachment_meta_dict(row: AgentAttachment) -> dict:
    d = attachment_service.attachment_to_meta(row)
    d["summaryInfo"] = row.summary_info
    return d


@router.post("/attachments")
async def upload_attachment(file: UploadFile = File(...), db: Session = Depends(get_db)):
    raw = await file.read(attachment_service.MAX_IMAGE_BYTES + 1)
    if len(raw) > attachment_service.MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail={"code": "file_too_large", "message": "文件超过 20MB 上传上限"})
    try:
        row = await run_in_threadpool(attachment_service.save_upload, db, file.filename, raw)
    except DataQueryError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message, "hint": exc.hint}) from exc
    return _attachment_meta_dict(row)


def _get_attachment_or_404(db: Session, attachment_id: str) -> AgentAttachment:
    row = db.get(AgentAttachment, attachment_id)
    if row is None:
        raise HTTPException(status_code=404, detail={"code": "ATTACHMENT_NOT_FOUND", "message": "附件不存在或已删除"})
    return row


@router.get("/attachments/{attachment_id}")
def get_attachment_file(attachment_id: str, db: Session = Depends(get_db)):
    row = _get_attachment_or_404(db, attachment_id)
    try:
        path = attachment_service.resolve_stored_path(row)
    except DataQueryError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message}) from exc
    if row.kind == "image":
        return FileResponse(
            path,
            media_type=row.mime_type,
            headers={"Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff"},
        )
    return FileResponse(
        path,
        media_type="application/octet-stream",
        filename=row.filename,
        headers={"X-Content-Type-Options": "nosniff"},
    )


@router.get("/attachments/{attachment_id}/text")
async def get_attachment_text(
    attachment_id: str,
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=attachment_service.DEFAULT_SLICE_LIMIT, ge=1),
    db: Session = Depends(get_db),
):
    row = _get_attachment_or_404(db, attachment_id)
    if row.kind == "image":
        raise HTTPException(status_code=400, detail={"code": "ATTACHMENT_IS_IMAGE", "message": "图片附件通过视觉输入直接查看，不支持文本切片"})
    res = await run_in_threadpool(attachment_service.read_text_slice, row, offset, limit)
    res["id"] = row.id
    res["name"] = row.filename
    res["summaryInfo"] = row.summary_info
    return res
