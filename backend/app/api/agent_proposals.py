from __future__ import annotations

import asyncio
import json
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.db.models import DataSourceProposal, utc_now_iso
from app.db.session import get_db
from app.services import agent_proposal_service as svc
from app.services.data_service import clear_data_cache
from app.services.datasources.base import DataQueryError
from app.services.datasources.http_whitelist import _coerce_rows_list
from app.services.datasources.ssrf_guard import safe_http_request

router = APIRouter(prefix="/api/agent/datasource-proposals", tags=["agent-datasource-proposals"])


class ProposalDecisionPayload(BaseModel):
    decision: str
    note: str = ""
    inlineSecrets: dict[str, Any] | None = None
    overrides: dict[str, Any] | None = None


def _http_error(exc: DataQueryError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message, "hint": exc.hint})


async def _send_agent_notice(session_id: str, text: str) -> None:
    from app.agent.session_manager import get_session_manager

    s = get_session_manager().restore_or_get(session_id)
    if s is None:
        return
    try:
        await s.send_message(text)
    except Exception as exc:
        try:
            s._emit({"type": "notice", "level": "warning", "message": f"配置已生效；自动通知 AI 继续失败（可手动发消息让它继续）：{str(exc)[:160]}"})
        except Exception:
            pass


def _trigger_agent_notice(session_id: str, text: str) -> None:
    if not session_id:
        return
    asyncio.create_task(_send_agent_notice(session_id, text))


@router.post("/probe")
def probe_http_sample(payload: dict[str, Any]):
    url = str(payload.get("url") or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail={"code": "URL_REQUIRED", "message": "url 不能为空"})
    method = str(payload.get("method") or "GET").upper()
    if method not in ("GET", "POST"):
        raise HTTPException(status_code=400, detail={"code": "METHOD_NOT_ALLOWED", "message": "只允许 GET 或 POST"})

    headers = {str(k): str(v) for k, v in (payload.get("headers") or {}).items() if k.lower() not in ("cookie", "proxy-authorization")}
    query = payload.get("query") if isinstance(payload.get("query"), dict) else None
    body = payload.get("body")
    timeout_sec = max(5.0, min(float(payload.get("timeoutSec") or 15), 20))

    try:
        status_code, content_type, content_bytes = safe_http_request(
            method, url, headers=headers, params=query, json_body=body,
            security={"allowPrivateNetwork": False, "allowInsecureHttp": False, "maxResponseBytes": 3 * 1024 * 1024},
            timeout_sec=timeout_sec,
        )
    except DataQueryError as exc:
        raise _http_error(exc) from exc

    text = content_bytes.decode("utf-8", errors="replace")
    parsed: Any = None
    try:
        parsed = json.loads(text) if text.strip() else None
    except Exception:
        parsed = text[:1000]

    suggested_paths: list[str] = []

    def _scan(obj: Any, prefix: str, depth: int) -> None:
        if depth > 2 or len(suggested_paths) >= 6:
            return
        if isinstance(obj, dict):
            for k, v in list(obj.items())[:20]:
                path = f"{prefix}.{k}" if prefix else str(k)
                if isinstance(v, list) and v and isinstance(v[0], dict):
                    suggested_paths.append(path)
                elif isinstance(v, dict):
                    _scan(v, path, depth + 1)

    if isinstance(parsed, dict):
        _scan(parsed, "", 0)
    elif isinstance(parsed, list) and parsed and isinstance(parsed[0], dict):
        suggested_paths.append("@")

    sample_rows = None
    rec_path = str(payload.get("recordsPath") or "").strip()
    if rec_path:
        import jmespath

        try:
            val = jmespath.search(rec_path, parsed)
            if isinstance(val, list):
                sample_rows = val[:3]
        except Exception as exc:
            raise HTTPException(status_code=400, detail={"code": "invalid_jmespath", "message": f"JMESPath 无效：{exc}"}) from exc

    sample_preview = parsed if sample_rows is None else sample_rows
    s = json.dumps(sample_preview, ensure_ascii=False, default=str)
    if len(s) > 2200:
        s = s[:2200] + "…（已截断）"

    return {
        "httpStatus": status_code,
        "contentType": content_type[:100],
        "suggestedRecordsPaths": suggested_paths,
        "sample": s,
        "sampleRows": sample_rows,
    }


@router.get("")
def list_proposals(sessionId: str | None = None, db: Session = Depends(get_db)):
    stmt = select(DataSourceProposal).order_by(DataSourceProposal.created_at.desc())
    if sessionId:
        stmt = stmt.where(DataSourceProposal.session_id == sessionId)
    rows = list(db.scalars(stmt.limit(100)).all())
    return [svc.public_proposal_dict(r) for r in rows]


@router.get("/{proposal_id}")
def get_proposal(proposal_id: str, db: Session = Depends(get_db)):
    row = db.get(DataSourceProposal, proposal_id)
    if row is None:
        raise HTTPException(status_code=404, detail={"code": "PROPOSAL_NOT_FOUND", "message": "提案不存在"})
    return svc.public_proposal_dict(row)


@router.post("", status_code=201)
async def create_proposal(
    payload: dict[str, Any],
    db: Session = Depends(get_db),
    x_wmcanvas_session_id: str | None = Header(None),
):
    session_id = str(payload.get("sessionId") or x_wmcanvas_session_id or "").strip()
    page_id = str(payload.get("pageId") or "").strip()
    target_kind = str(payload.get("target") or "custom").strip()
    try:
        if target_kind == "mcp_server":
            row = await run_in_threadpool(svc.create_mcp_proposal_sync, db, session_id, page_id, payload)
        elif target_kind == "skill_md":
            row = await run_in_threadpool(svc.create_skill_proposal_sync, db, session_id, page_id, payload)
        else:
            row = await run_in_threadpool(svc.create_proposal_sync, db, session_id, page_id, payload)
    except DataQueryError as exc:
        raise _http_err(exc) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "PROPOSAL_INVALID", "message": str(exc)}) from exc
        raise _http_error(exc) from exc
    svc.push_new_proposal_card_to_session(row)
    snap = svc.public_proposal_dict(row)
    return {
        "proposalId": row.id,
        "target": row.target,
        "status": row.status,
        "version": row.version,
        "missingSecrets": snap["missingSecrets"],
        "secretFilled": snap["secretFilled"],
        "testSummary": (row.test_report_json or {}).get("summary", ""),
        "message": "提案已生成并已自动发起真实试取测试；确认卡片已推送到对话中，等待用户点击「允许添加」后方可生效。请勿自行调用审批接口。",
    }


@router.post("/{proposal_id}/supplement")
async def supplement_proposal(proposal_id: str, payload: dict[str, Any], db: Session = Depends(get_db)):
    try:
        row = await run_in_threadpool(svc.supplement_proposal_sync, db, proposal_id, payload)
    except DataQueryError as exc:
        raise _http_error(exc) from exc
    svc.push_new_proposal_card_to_session(row)
    snap = svc.public_proposal_dict(row)
    return {
        "proposalId": row.id,
        "status": row.status,
        "version": row.version,
        "missingSecrets": snap["missingSecrets"],
        "secretFilled": snap["secretFilled"],
        "testSummary": (row.test_report_json or {}).get("summary", ""),
        "message": "已合并补充信息并重新试取；旧卡片已标为过期，一张新版确认卡片已推送到对话底部，等待用户点击「允许添加」。",
    }


@router.post("/{proposal_id}/decision")
async def decide_proposal(proposal_id: str, payload: ProposalDecisionPayload, db: Session = Depends(get_db)):
    decision = (payload.decision or "").strip().lower()
    if decision not in ("approve", "reject"):
        raise HTTPException(status_code=400, detail={"code": "INVALID_DECISION", "message": "decision 仅支持 approve 或 reject"})

    row = db.get(DataSourceProposal, proposal_id)
    if row is None:
        raise HTTPException(status_code=404, detail={"code": "PROPOSAL_NOT_FOUND", "message": "提案不存在"})

    # 幂等：已处理过的提案直接返回当前结果，防止双击重复写入
    if row.status != "pending":
        return svc.public_proposal_dict(row)

    note = (payload.note or "").strip()[:300]
    session_id = row.session_id

    if decision == "reject":
        row.status = "rejected"
        row.decision_note = note or "用户拒绝了该配置"
        row.secret_encrypted = ""
        row.secret_filled_json = []
        db.commit()
        db.refresh(row)
        svc.refresh_pending_proposal_cards(row, "rejected")
        reason_txt = f"原因：{row.decision_note}" if row.decision_note else ""
        _trigger_agent_notice(session_id, f"【系统通知】用户拒绝了数据源配置提案「{(row.draft_json or {}).get('name', '')}」（提案ID：{row.id}）{reason_txt}。请不要擅自添加该数据源，可询问用户希望如何调整后重新提案。")
        return svc.public_proposal_dict(row)

    # approve（MCP 服务 / Skill 导入提案分支）
    if row.target == "mcp_server":
        try:
            created = await run_in_threadpool(svc.apply_mcp_approval_sync, db, row, payload.inlineSecrets, payload.overrides)
        except DataQueryError as exc:
            raise _http_err(exc) from exc
        row.status = "approved"
        row.applied_source_id = created["id"]
        row.secret_encrypted = ""
        row.secret_filled_json = []
        row.decision_note = note or "已添加 MCP 服务"
        row.updated_at = utc_now_iso()
        db.commit()
        db.refresh(row)
        svc.refresh_pending_proposal_cards(row, "approved")
        from app.agent.session_manager import get_session_manager

        await get_session_manager().on_config_changed()
        _trigger_agent_notice(
            session_id,
            f"【系统确认】用户已在确认卡片中点击「允许添加」，MCP 服务「{created['name']}」已正式添加并启用（配置变更已生效，MCP 连接将在本轮新启动的 Agent 进程中自动建立，工具命名形如 mcp__{created['name']}__工具名）。请向用户简要确认 MCP 已配置成功、可以在对话中使用的工具数量或用途即可；若需立即调用而工具尚未出现在当前轮列表中，告知用户下一条消息即可直接调用。",
        )
        return svc.public_proposal_dict(row)

    if row.target == "skill_md":
        try:
            applied = await run_in_threadpool(svc.apply_skill_approval_sync, db, row, payload.overrides)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"code": "SKILL_IMPORT_INVALID", "message": str(exc)}) from exc
        row.status = "approved"
        row.applied_source_id = applied["id"]
        row.secret_encrypted = ""
        row.decision_note = note or "已导入 Skill"
        row.updated_at = utc_now_iso()
        db.commit()
        db.refresh(row)
        svc.refresh_pending_proposal_cards(row, "approved")
        _trigger_agent_notice(
            session_id,
            f"【系统确认】用户已在确认卡片中点击「允许添加」，Skill「{applied['name']}」已成功导入并启用，后续可通过 activate_skill(name=\"{applied['name']}\") 激活使用（也可在输入框输入 / 选择它）。请向用户简要确认导入成功及该技能用途即可。",
        )
        return svc.public_proposal_dict(row)

    # approve
    try:
        draft, secret_dict, sec_enc = svc.prepare_approve_inputs(row, payload.inlineSecrets, payload.overrides)

        if row.target == "wmshare_builtin":
            from app.schemas.domain import WmSettingsUpdate
            from app.services import settings_service

            snap_cfg = settings_service.get_settings_snapshot()
            cid = (secret_dict.get("clientId") or snap_cfg.get("client_id") or "").strip()
            api_key = (secret_dict.get("apiKey") or secret_dict.get("clientSecret") or snap_cfg.get("client_secret") or "").strip()
            base_url = (draft.get("baseUrl") or snap_cfg.get("base_url") or "https://api.winmale.com").strip()
            market = draft.get("defaultMarket") or snap_cfg.get("market") or "cn"
            res = await settings_service.save_wmshare_settings(
                WmSettingsUpdate(baseUrl=base_url, clientId=cid, apiKey=api_key, defaultMarket=market)
            )
            row.status = "approved"
            row.draft_json = draft
            row.applied_source_id = "builtin-wmshare"
            row.secret_encrypted = ""
            row.secret_filled_json = []
            row.decision_note = note or "已写入 wmshare 数据源配置"
            db.commit()
            db.refresh(row)
            svc.refresh_pending_proposal_cards(row, "approved")
            clear_data_cache()
            _trigger_agent_notice(
                session_id,
                "【系统确认】用户已在数据源确认卡片中点击「允许添加」，wmshare 数据源的连接凭证已保存成功并立即生效，相关卡片会自动恢复拉取真实数据。如用户此前还需要基于 wmshare 接口搭建卡片，请继续完成；完成后用简洁中文向用户汇报。",
            )
            return svc.public_proposal_dict(row)

        # custom 源写入正式白名单表（同步本地 DB 事务，原子完成）
        source, op_keys = svc.commit_custom_approval(db, row, draft, sec_enc)
        row.status = "approved"
        row.applied_source_id = source.id
        row.secret_encrypted = ""
        row.secret_filled_json = []
        row.decision_note = note or "已写入数据源白名单"
        row.updated_at = utc_now_iso()
        db.commit()
        db.refresh(row)
        svc.refresh_pending_proposal_cards(row, "approved")
        clear_data_cache()
        _trigger_agent_notice(
            session_id,
            f"【系统确认】用户已在确认卡片中点击「允许添加」，自定义数据源「{source.name}」（sourceId={source.id}，sourceType=http）已正式加入白名单并启用，可用接口 operation：{', '.join(op_keys) or '（空）'}。"
            "请先用 get_interface_contract（传 sourceId 与 operation）核对参数并配合 preview_data 试取真实返回结构后，再把这些接口绑定到卡片（defaultBindings 的 query 中写 sourceType=http、sourceId、operation、args），继续完成用户要求的看板搭建。",
        )
        return svc.public_proposal_dict(row)
    except DataQueryError as exc:
        raise _http_error(exc) from exc
