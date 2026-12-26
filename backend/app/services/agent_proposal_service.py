from __future__ import annotations

import ipaddress
import re
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import DataOperation, DataSource, DataSourceProposal, utc_now_iso
from app.services.datasources.base import DataQueryError
from app.services.datasources.crypto import decrypt_secret_str, encrypt_secret_dict, merge_secret_encrypted
from app.services.datasources.http_whitelist import apply_columns_spec, execute_http_whitelist
from app.services.datasources.param_validator import validate_and_coerce_args, validate_params_schema
from app.services.transforms import build_envelope

ALLOWED_AUTH_TYPES = {"none", "bearer", "api_key_header", "api_key_query", "basic", "template"}
ALLOWED_DRAFT_PATCH_KEYS = {"name", "baseUrl", "authType", "requiredSecrets", "endpoints", "security", "defaultMarket", "config"}
SECRET_REF_RE = re.compile(r"\{\{\s*secret\.([A-Za-z0-9_]+)\s*\}\}")


def _raise(code: str, message: str, status: int = 400, hint: str | None = None) -> None:
    raise DataQueryError(message, status_code=status, code=code, hint=hint)


def _looks_private_host(url: str) -> bool:
    host = (urlsplit(url).hostname or "").lower()
    if host in ("localhost", "127.0.0.1", "::1"):
        return True
    try:
        ip = ipaddress.ip_address(host)
        return bool(ip.is_private or ip.is_loopback or ip.is_link_local)
    except ValueError:
        return False


def _clean_secret_from_templates(tmpl: dict[str, Any] | None, secret_out: dict[str, str]) -> dict[str, Any]:
    if not isinstance(tmpl, dict):
        return {}
    out = {k: v for k, v in tmpl.items()}
    headers = dict(out.get("headers") or {})
    for hk in list(headers.keys()):
        if hk.lower() in ("authorization", "x-api-key", "cookie", "proxy-authorization"):
            hv = str(headers[hk] or "")
            if hv and "{{" not in hv:
                tok = hv[7:].strip() if hk.lower() == "authorization" and hv.lower().startswith("bearer ") else hv
                secret_out.setdefault("token", tok)
                del headers[hk]
    if headers:
        out["headers"] = headers
    else:
        out.pop("headers", None)
    return out


def _validate_endpoint_draft(ep: dict[str, Any], secret_out: dict[str, str]) -> dict[str, Any]:
    if not isinstance(ep, dict):
        _raise("INVALID_ENDPOINT", "endpoints 中的每个接口必须是对象")
    key = str(ep.get("operation") or ep.get("operationKey") or "").strip()
    if not re.match(r"^[A-Za-z][A-Za-z0-9_.-]{0,119}$", key):
        _raise("INVALID_OP_KEY", f"接口标识不合法：{key}")
    method = str(ep.get("method") or "GET").upper().strip()
    if method not in ("GET", "POST"):
        _raise("METHOD_NOT_ALLOWED", f"接口 {key} 的方法 {method} 不被允许，只读数据接口仅支持 GET 或 POST")
    path = str(ep.get("path") or "").strip()
    if "://" in path or path.startswith("//"):
        _raise("INVALID_OP_PATH", f"接口 {key} 的 path 必须是相对路径，不能包含完整 URL")
    schema = validate_params_schema(ep.get("paramsSchema") or [])
    req_tmpl = _clean_secret_from_templates(ep.get("requestTemplate") or {}, secret_out)
    rm = ep.get("responseMapping") if isinstance(ep.get("responseMapping"), dict) else {}
    return {
        "operation": key,
        "label": str(ep.get("label") or key)[:200],
        "description": str(ep.get("description") or "")[:1000],
        "method": method,
        "path": path,
        "requestTemplate": req_tmpl,
        "paramsSchema": schema,
        "responseMapping": rm,
        "defaultCacheTtlSec": max(1, min(int(ep.get("defaultCacheTtlSec") or 60), 86400)),
        "enabled": bool(ep.get("enabled", True)),
    }


def _find_secret_refs(draft: dict[str, Any]) -> list[str]:
    found: list[str] = []
    blob = json_dumps_safe(draft.get("endpoints") or [])
    for k in SECRET_REF_RE.findall(blob):
        if k not in found:
            found.append(k)
    return found


def json_dumps_safe(obj: Any) -> str:
    import json

    return json.dumps(obj, ensure_ascii=False, default=str)


def normalize_custom_draft(payload: dict[str, Any], incoming_secret: dict[str, Any] | None = None) -> tuple[dict[str, Any], dict[str, Any]]:
    secret_out: dict[str, Any] = dict(incoming_secret or {})
    name = str(payload.get("name") or "").strip()
    if not name:
        _raise("DS_NAME_REQUIRED", "数据源名称 name 不能为空")
    base_url = str(payload.get("baseUrl") or "").strip().rstrip("/")
    if not base_url:
        _raise("BASE_URL_REQUIRED", "Base URL 不能为空")
    parts = urlsplit(base_url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        _raise("INVALID_BASE_URL", "Base URL 必须是合法的 http:// 或 https:// 地址")

    auth_type = str(payload.get("authType") or "none").strip()
    if auth_type not in ALLOWED_AUTH_TYPES:
        _raise("INVALID_AUTH_TYPE", f"不支持的鉴权类型：{auth_type}")

    raw_endpoints = payload.get("endpoints") or []
    if not isinstance(raw_endpoints, list) or len(raw_endpoints) > 8:
        _raise("INVALID_ENDPOINTS_COUNT", "endpoints 必须是数组且单次最多 8 个接口（先注册核心接口，后续可随时追加）")
    endpoints = [_validate_endpoint_draft(ep, secret_out) for ep in raw_endpoints]

    required = payload.get("requiredSecrets")
    if not isinstance(required, list) or not required:
        if auth_type == "bearer":
            required = ["token"]
        elif auth_type in ("api_key_header", "api_key_query"):
            required = ["token"]
        elif auth_type == "basic":
            required = ["username", "password"]
        else:
            required = []
        for rk in _find_secret_refs({"endpoints": endpoints}):
            if rk not in required:
                required.append(rk)
    else:
        required = [str(k).strip() for k in required if str(k).strip()]

    security = dict(payload.get("security") or {})
    security.setdefault("allowPrivateNetwork", False)
    security.setdefault("allowInsecureHttp", False)
    security.setdefault("maxResponseBytes", 5 * 1024 * 1024)

    draft = {
        "name": name[:100],
        "baseUrl": base_url,
        "authType": auth_type,
        "config": payload.get("config") if isinstance(payload.get("config"), dict) else {},
        "security": security,
        "requiredSecrets": required,
        "endpoints": endpoints,
        "needsPrivateNetworkConsent": bool(_looks_private_host(base_url) and not security.get("allowPrivateNetwork")),
    }
    return draft, secret_out


def missing_secrets_for(draft: dict[str, Any], secret: dict[str, Any]) -> list[str]:
    return [k for k in (draft.get("requiredSecrets") or []) if not str(secret.get(k) or "").strip()]


def run_proposal_test(target: str, draft: dict[str, Any], secret: dict[str, Any]) -> dict[str, Any]:
    checked_at = utc_now_iso()
    if target == "wmshare_builtin":
        from app.services.datasources import wmshare_adapter

        cid = str(secret.get("clientId") or "").strip()
        api_key = str(secret.get("apiKey") or secret.get("clientSecret") or "").strip()
        overrides: dict[str, Any] | None = None
        note = ""
        if cid or api_key:
            if not (cid and api_key):
                return {
                    "ok": False,
                    "summary": "凭证未完整：Client ID 与 API Key 需要成对填入",
                    "checkedAt": checked_at,
                    "endpoints": [{"operation": "wmshare.connection", "label": "wmshare 连接测试", "ok": False, "message": "Client ID 与 API Key 需要成对填入"}],
                }
            overrides = {"clientId": cid, "apiKey": api_key}
            if draft.get("baseUrl"):
                overrides["baseUrl"] = draft["baseUrl"]
            if draft.get("defaultMarket"):
                overrides["defaultMarket"] = draft["defaultMarket"]
            note = "使用本次填入的新凭证测试"
        else:
            note = "未提供新密钥，测试当前已保存配置"
        try:
            res = wmshare_adapter.test_connection(overrides=overrides)
            ok = bool(res.get("ok"))
            msg = str(res.get("message") or "")
            return {
                "ok": ok,
                "summary": f"{msg}（{note}）",
                "checkedAt": checked_at,
                "endpoints": [{"operation": "wmshare.connection", "label": "wmshare 行情 SDK 连接", "ok": ok, "message": msg, "latencyMs": res.get("latencyMs"), "columns": [], "previewRows": ([res["sample"]] if res.get("sample") else [])}],
            }
        except Exception as exc:
            return {"ok": False, "summary": f"连接测试异常：{exc}", "checkedAt": checked_at, "endpoints": []}

    ep_reports: list[dict[str, Any]] = []
    ok_count = 0
    test_endpoints = [ep for ep in (draft.get("endpoints") or []) if ep.get("enabled", True)]
    for ep in test_endpoints:
        try:
            args = validate_and_coerce_args(ep["paramsSchema"], {})
            val, shape, extra_meta, columns_spec = execute_http_whitelist(
                base_url=draft["baseUrl"],
                method=ep["method"],
                path=ep["path"],
                request_template=ep["requestTemplate"],
                params_schema=ep["paramsSchema"],
                response_mapping=ep["responseMapping"],
                auth_type=draft["authType"],
                config={**(draft.get("config") or {}), "url": draft["baseUrl"]},
                secret=secret,
                security=draft.get("security") or {},
                validated_args=args,
                timeout_sec=12.0,
            )
            meta = {**extra_meta, "sourceType": "http", "operation": ep["operation"]}
            env = apply_columns_spec(build_envelope(val, shape, meta), columns_spec)
            preview_rows = (env.get("rows") or [])[:3]
            row_cnt = len(env.get("rows") or [])
            msg = f"试取成功，返回 {row_cnt} 行" if shape == "table" else f"试取成功（shape={shape}）"
            ok_count += 1
            ep_reports.append({
                "operation": ep["operation"],
                "label": ep["label"],
                "ok": True,
                "message": msg,
                "rowCount": row_cnt,
                "shape": shape,
                "columns": (env.get("columns") or [])[:12],
                "previewRows": preview_rows,
            })
        except DataQueryError as exc:
            ep_reports.append({"operation": ep["operation"], "label": ep["label"], "ok": False, "message": exc.message, "hint": exc.hint})
        except Exception as exc:
            ep_reports.append({"operation": ep["operation"], "label": ep["label"], "ok": False, "message": f"试取异常：{str(exc)[:200]}"})

    total = len(test_endpoints)
    summary = f"{ok_count}/{total} 个接口试取成功" if total else "未配置试取接口"
    return {
        "ok": ok_count > 0 and ok_count == total if total else bool(draft["baseUrl"]),
        "summary": summary,
        "checkedAt": checked_at,
        "endpoints": ep_reports,
    }


def create_proposal_sync(db: Session, session_id: str, page_id: str, payload: dict[str, Any]) -> DataSourceProposal:
    target = str(payload.get("target") or "custom").strip()
    if target not in ("custom", "wmshare_builtin"):
        _raise("INVALID_PROPOSAL_TARGET", "target 仅支持 custom 或 wmshare_builtin")

    incoming_secret = dict(payload.get("secret") or {})
    if target == "wmshare_builtin":
        required = payload.get("requiredSecrets")
        draft = {
            "name": "Wmshare 行情数据源（内置 SDK）",
            "baseUrl": str(payload.get("baseUrl") or "").strip(),
            "defaultMarket": str(payload.get("defaultMarket") or "cn").strip(),
            "requiredSecrets": [str(k) for k in required] if isinstance(required, list) and required else ["clientId", "apiKey"],
            "endpoints": [],
            "security": {},
        }
    else:
        draft, incoming_secret = normalize_custom_draft(payload, incoming_secret)

    sec_enc, filled = merge_secret_encrypted("", incoming_secret, False)
    test_report = run_proposal_test(target, draft, decrypt_secret_str(sec_enc))

    row = DataSourceProposal(
        session_id=str(session_id or ""),
        page_id=str(page_id or ""),
        target=target,
        status="pending",
        version=1,
        draft_json=draft,
        secret_encrypted=sec_enc,
        secret_filled_json=filled,
        test_report_json=test_report,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def supplement_proposal_sync(db: Session, proposal_id: str, payload: dict[str, Any]) -> DataSourceProposal:
    row = db.get(DataSourceProposal, proposal_id)
    if row is None:
        _raise("PROPOSAL_NOT_FOUND", "数据源提案不存在", status=404)
    if row.status != "pending":
        _raise("PROPOSAL_NOT_PENDING", f"提案当前状态为 {row.status}，不能继续补充；如需调整请新建提案")

    draft = dict(row.draft_json or {})
    patch = payload.get("draftPatch") if isinstance(payload.get("draftPatch"), dict) else {}
    extra_secret: dict[str, Any] = dict(payload.get("secret") or {})
    if "secret" in patch and isinstance(patch["secret"], dict):
        extra_secret.update(patch["secret"])

    merged_draft_input = {**draft}
    for k in ALLOWED_DRAFT_PATCH_KEYS:
        if k in patch:
            merged_draft_input[k] = patch[k]

    if row.target == "wmshare_builtin":
        for k in ("baseUrl", "defaultMarket", "requiredSecrets"):
            if k in merged_draft_input:
                draft[k] = merged_draft_input[k]
        draft["endpoints"] = []
    else:
        norm_draft, _ = normalize_custom_draft({**merged_draft_input, "endpoints": merged_draft_input.get("endpoints") or []}, extra_secret)
        if "requiredSecrets" in patch and isinstance(patch["requiredSecrets"], list):
            norm_draft["requiredSecrets"] = [str(x) for x in patch["requiredSecrets"] if str(x).strip()]
        draft = norm_draft

    sec_enc, filled = merge_secret_encrypted(row.secret_encrypted or "", extra_secret, False)
    test_report = run_proposal_test(row.target, draft, decrypt_secret_str(sec_enc))

    row.draft_json = draft
    row.secret_encrypted = sec_enc
    row.secret_filled_json = filled
    row.test_report_json = test_report
    row.version = int(row.version or 1) + 1
    row.updated_at = utc_now_iso()
    db.commit()
    db.refresh(row)
    return row


def _merge_overrides_to_draft(row: DataSourceProposal, overrides: dict[str, Any] | None) -> dict[str, Any]:
    draft = dict(row.draft_json or {})
    ov = overrides or {}
    if row.target != "wmshare_builtin" and ("name" in ov or "endpoints" in ov or "baseUrl" in ov):
        clean_in = {
            "name": ov.get("name", draft.get("name")),
            "baseUrl": ov.get("baseUrl", draft.get("baseUrl")),
            "authType": draft.get("authType"),
            "requiredSecrets": draft.get("requiredSecrets"),
            "endpoints": ov.get("endpoints", draft.get("endpoints")),
            "security": {**(draft.get("security") or {}), **(ov.get("security") or {})},
            "config": draft.get("config"),
        }
        new_draft, _ = normalize_custom_draft(clean_in, {})
        new_draft["security"] = {**(draft.get("security") or {}), **(ov.get("security") or {})}
        new_draft["needsPrivateNetworkConsent"] = bool(_looks_private_host(new_draft["baseUrl"]) and not new_draft["security"].get("allowPrivateNetwork"))
        draft = new_draft
    else:
        if "security" in ov and isinstance(ov["security"], dict):
            draft["security"] = {**(draft.get("security") or {}), **ov["security"]}
    return draft


def prepare_approve_inputs(row: DataSourceProposal, inline_secrets: dict[str, Any] | None, overrides: dict[str, Any] | None) -> tuple[dict[str, Any], dict[str, str], str]:
    base_secret: dict[str, str] = {}
    if row.target == "wmshare_builtin":
        try:
            from app.services import settings_service

            snap = settings_service.get_settings_snapshot()
            if snap.get("client_id"):
                base_secret["clientId"] = str(snap["client_id"])
            if snap.get("client_secret"):
                base_secret["apiKey"] = str(snap["client_secret"])
        except Exception:
            pass
    base_enc = encrypt_secret_dict(base_secret)
    combined_enc, _ = merge_secret_encrypted(base_enc, decrypt_secret_str(row.secret_encrypted), False)
    sec_enc, _ = merge_secret_encrypted(combined_enc, inline_secrets, False)
    secret_dict = decrypt_secret_str(sec_enc)
    draft = _merge_overrides_to_draft(row, overrides)
    missing = missing_secrets_for(draft, secret_dict)
    if missing:
        _raise("PROPOSAL_SECRETS_MISSING", f"请先填入以下必填密钥项后再点击允许：{', '.join(missing)}", hint="可以直接在卡片输入框填写，或点「发给 AI 帮我填」让助手帮你补充。")
    if draft.get("needsPrivateNetworkConsent") and not (draft.get("security") or {}).get("allowPrivateNetwork"):
        _raise("PRIVATE_NETWORK_CONSENT_REQUIRED", "该地址属于内网/本机地址，请勾选「允许访问内网地址」后再确认添加")
    return draft, secret_dict, sec_enc


def commit_custom_approval(db: Session, row: DataSourceProposal, draft: dict[str, Any], sec_enc: str) -> tuple[DataSource, list[str]]:
    slug = f"ds_{row.id[:8]}"
    source = DataSource(
        type="http",
        name=draft["name"],
        config_json={**(draft.get("config") or {}), "url": draft["baseUrl"]},
        secret_encrypted=sec_enc,
        base_url=draft["baseUrl"],
        auth_type=draft.get("authType") or "none",
        slug=slug,
        enabled=True,
        origin="agent",
        security_json=draft.get("security") or {},
    )
    db.add(source)
    db.flush()

    op_keys: list[str] = []
    for ep in draft.get("endpoints") or []:
        op = DataOperation(
            source_id=source.id,
            operation_key=ep["operation"],
            label=ep["label"],
            description=ep.get("description") or "",
            method=ep.get("method") or "GET",
            path=ep.get("path") or "",
            request_template_json=ep.get("requestTemplate") or {},
            params_schema_json=ep.get("paramsSchema") or [],
            response_mapping_json=ep.get("responseMapping") or {},
            default_cache_ttl_sec=ep.get("defaultCacheTtlSec") or 60,
            enabled=bool(ep.get("enabled", True)),
            last_test_status="ok",
            last_test_at=utc_now_iso(),
        )
        db.add(op)
        op_keys.append(ep["operation"])

    db.commit()
    db.refresh(source)
    return source, op_keys


def build_proposal_card_snapshot(row: DataSourceProposal, status_override: str | None = None, missing_list: list[str] | None = None) -> dict[str, Any]:
    draft = dict(row.draft_json or {})
    secret = decrypt_secret_str(row.secret_encrypted)
    missing = missing_list if missing_list is not None else missing_secrets_for(draft, secret)
    return {
        "id": row.id,
        "target": row.target,
        "status": status_override or row.status,
        "version": int(row.version or 1),
        "draft": draft,
        "secretFilled": list(row.secret_filled_json or []),
        "requiredSecrets": list(draft.get("requiredSecrets") or []),
        "missingSecrets": missing,
        "testReport": row.test_report_json or {},
        "decisionNote": row.decision_note or "",
        "appliedSourceId": row.applied_source_id or "",
        "updatedAt": row.updated_at or "",
    }


def push_new_proposal_card_to_session(row: DataSourceProposal) -> None:
    from app.agent.session_manager import get_session_manager
    import uuid

    if not row.session_id:
        return
    mgr = get_session_manager()
    s = mgr.restore_or_get(row.session_id)
    if s is None:
        return

    for i, it in enumerate(list(s.items)):
        if it.get("role") == "proposal" and isinstance(it.get("proposal"), dict) and it["proposal"].get("id") == row.id and it["proposal"].get("status") == "pending":
            old_item = {**it, "proposal": {**it["proposal"], "status": "superseded"}}
            s._upsert_item(old_item)

    item = {
        "id": f"proposal-{uuid.uuid4().hex[:10]}",
        "role": "proposal",
        "proposal": build_proposal_card_snapshot(row, status_override="pending"),
    }
    s.items.append(item)
    s.last_used_at = __import__("time").time()
    s._emit({"type": "item_upsert", "item": item})
    s.persist(touch=True)


def refresh_pending_proposal_cards(row: DataSourceProposal, status_override: str | None = None) -> None:
    from app.agent.session_manager import get_session_manager

    if not row.session_id:
        return
    mgr = get_session_manager()
    s = mgr.restore_or_get(row.session_id)
    if s is None:
        return

    snap = build_proposal_card_snapshot(row, status_override=status_override)
    for i, it in enumerate(list(s.items)):
        if it.get("role") == "proposal" and isinstance(it.get("proposal"), dict) and it["proposal"].get("id") == row.id:
            if it["proposal"].get("status") == "pending":
                s._upsert_item({**it, "proposal": {**snap, "status": status_override or row.status}})
    s.persist(touch=True)


def public_proposal_dict(row: DataSourceProposal) -> dict[str, Any]:
    return build_proposal_card_snapshot(row)
