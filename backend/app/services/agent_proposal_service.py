from __future__ import annotations

import ipaddress
import re
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import AgentSkill, DataOperation, DataSource, DataSourceProposal, utc_now_iso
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
        sec_enc, filled = merge_secret_encrypted(row.secret_encrypted or "", extra_secret, False)
        test_report = run_proposal_test(row.target, draft, decrypt_secret_str(sec_enc))
    elif row.target == "mcp_server":
        merged_draft_input = {**draft}
        for k in ("name", "transport", "command", "args", "cwd", "url", "env", "headers", "timeoutSec", "exposure", "allowInsecureHttp", "description", "requiredSecrets"):
            if k in patch:
                merged_draft_input[k] = patch[k]
        prev_env, prev_hdr = _unpack_mcp_secrets(row.secret_encrypted or "")
        se_in: dict[str, Any] = {**prev_env, **dict(payload.get("secretEnv") or {})}
        sh_in: dict[str, Any] = {**prev_hdr, **dict(payload.get("secretHeaders") or {})}
        for k, v in list(se_in.items()):
            if v is None or str(v) == "":
                prev_env.pop(k, None)
                se_in.pop(k, None)
        for k, v in list(sh_in.items()):
            if v is None or str(v) == "":
                prev_hdr.pop(k, None)
                sh_in.pop(k, None)
        draft, senv, shdr = _prepare_mcp_parts(merged_draft_input, se_in, sh_in, base_secret_env=prev_env, base_secret_hdr=prev_hdr)
        sec_enc = _pack_mcp_secrets(senv, shdr)
        filled = sorted(set(list(senv.keys()) + list(shdr.keys())))
        test_report = run_mcp_proposal_test(draft, senv, shdr)
    elif row.target == "skill_md":
        raw_md = str(payload.get("skillMarkdown") or patch.get("rawMarkdown") or draft.get("rawMarkdown") or "").strip()
        if "name" in patch or "description" in patch or "body" in patch:
            from app.services.agent_skills_service import build_skill_md, parse_skill_md as _psm

            prev_meta, prev_body = _psm(raw_md) if raw_md.startswith("---") else ({"name": "", "description": ""}, "")
            nm = str(patch.get("name") or prev_meta.get("name") or draft.get("name") or "")
            ds = str(patch.get("description") or prev_meta.get("description") or draft.get("description") or "")
            bd = str(patch.get("body") or prev_body)
            raw_md = build_skill_md(nm, ds, bd)
        draft = _normalize_skill_draft(raw_md, db, bool(draft.get("overwrite")))
        sec_enc = ""
        filled = []
        test_report = _skill_test_report(draft)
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
    if row.target == "mcp_server":
        senv, shdr = _unpack_mcp_secrets(row.secret_encrypted or "")
        missing = missing_list if missing_list is not None else _missing_mcp_secrets(draft, senv, shdr)
    else:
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



# ---------------- MCP / Skill 配置提案扩展（复用提案表与审批状态机） ----------------

MCP_ENV_PREFIX = "ENV:"
MCP_HDR_PREFIX = "HDR:"


def _pack_mcp_secrets(env_d: dict[str, str], hdr_d: dict[str, str]) -> str:
    flat: dict[str, str] = {}
    for k, v in env_d.items():
        if str(k).strip() and str(v):
            flat[MCP_ENV_PREFIX + str(k)] = str(v)
    for k, v in hdr_d.items():
        if str(k).strip() and str(v):
            flat[MCP_HDR_PREFIX + str(k)] = str(v)
    return encrypt_secret_dict(flat)


def _unpack_mcp_secrets(raw_enc: str) -> tuple[dict[str, str], dict[str, str]]:
    d = decrypt_secret_str(raw_enc)
    env_d: dict[str, str] = {}
    hdr_d: dict[str, str] = {}
    for k, v in d.items():
        if k.startswith(MCP_ENV_PREFIX):
            env_d[k[len(MCP_ENV_PREFIX):]] = v
        elif k.startswith(MCP_HDR_PREFIX):
            hdr_d[k[len(MCP_HDR_PREFIX):]] = v
        else:
            env_d[k] = v
    return env_d, hdr_d


def _split_sensitive_fields(draft_fields: dict[str, Any], sec_env: dict[str, Any], sec_hdr: dict[str, Any]) -> tuple[dict[str, str], dict[str, str], dict[str, str], dict[str, str]]:
    import re as _re

    env_out = {str(k): str(v) for k, v in (draft_fields.get("env") or {}).items()}
    hdr_out = {str(k): str(v) for k, v in (draft_fields.get("headers") or {}).items()}
    se = {str(k): str(v) for k, v in (sec_env or {}).items() if v is not None and str(v) != ""}
    sh = {str(k): str(v) for k, v in (sec_hdr or {}).items() if v is not None and str(v) != ""}
    sens_re = _re.compile(r"(token|secret|password|api[_-]?key|authorization)", _re.I)

    for k in list(env_out.keys()):
        v = env_out[k]
        if v and "${" not in v and sens_re.search(k):
            se.setdefault(k, v)
            del env_out[k]
    for k in list(hdr_out.keys()):
        v = hdr_out[k]
        if v and "${" not in v and (sens_re.search(k) or k.lower() == "cookie"):
            sh.setdefault(k, v)
            del hdr_out[k]

    return env_out, hdr_out, se, sh


def _extract_single_mcp_input(payload: dict[str, Any]) -> dict[str, Any]:
    cfg = payload.get("config") if isinstance(payload.get("config"), dict) else {}
    name = str(payload.get("name") or cfg.get("name") or "").strip()

    mapping: dict[str, Any] | None = None
    if isinstance(payload.get("mcpServers"), dict):
        mapping = payload["mcpServers"]
    elif isinstance(cfg.get("mcpServers"), dict):
        mapping = cfg["mcpServers"]
    elif cfg and not ("command" in cfg or "url" in cfg or "args" in cfg):
        entries = {k: v for k, v in cfg.items() if isinstance(v, dict) and ("command" in v or "url" in v)}
        if entries:
            mapping = entries

    if mapping:
        chosen_key = name if name and name in mapping else next(iter(mapping.keys()))
        entry = mapping[chosen_key]
        if not isinstance(entry, dict):
            _raise("MCP_INVALID_CONFIG", f"MCP 配置项 {chosen_key} 格式不正确")
        name = name or str(chosen_key)
        merged = {**entry}
    else:
        base = cfg if cfg else payload
        merged = {k: v for k, v in base.items() if k not in ("secret", "secretEnv", "secretHeaders", "requiredSecrets", "config", "target", "sessionId")}

    if not name:
        name = str(merged.get("name") or "").strip()
    merged["name"] = name
    return merged


def _normalize_mcp_draft(fields_input: dict[str, Any]) -> dict[str, Any]:
    from app.services import agent_mcp_service as mcp_svc

    clean = mcp_svc.validate_server_fields(fields_input)
    return {
        "name": clean["name"],
        "transport": clean.get("transport", "stdio"),
        "command": clean.get("command", ""),
        "args": clean.get("args_json", []) or [],
        "cwd": clean.get("cwd", ""),
        "url": clean.get("url", ""),
        "env": clean.get("env_json", {}) or {},
        "headers": clean.get("headers_json", {}) or {},
        "timeoutSec": clean.get("timeout_sec", 60),
        "exposure": clean.get("exposure", "direct"),
        "allowInsecureHttp": bool(clean.get("allow_insecure_http", False)),
        "description": clean.get("description", "") or "",
        "requiredSecrets": [str(x) for x in (fields_input.get("requiredSecrets") or []) if str(x).strip()],
    }


def _missing_mcp_secrets(draft: dict[str, Any], senv: dict[str, str], shdr: dict[str, str]) -> list[str]:
    missing: list[str] = []
    for k in draft.get("requiredSecrets") or []:
        if not str(senv.get(k) or shdr.get(k) or "").strip():
            missing.append(k)
    return missing


def run_mcp_proposal_test(draft: dict[str, Any], senv: dict[str, str], shdr: dict[str, str]) -> dict[str, Any]:
    import asyncio

    from app.services.mcp_probe import run_mcp_probe

    checked_at = utc_now_iso()
    probe_env = dict(draft.get("env") or {})
    for k in senv:
        probe_env[k] = "${" + k + "}"
    probe_hdr = dict(draft.get("headers") or {})
    for k in shdr:
        probe_hdr[k] = "${" + k + "}"
    cfg = {
        "command": draft.get("command", "") if draft.get("transport") == "stdio" else "",
        "args": draft.get("args") or [],
        "cwd": draft.get("cwd") or "",
        "url": draft.get("url", ""),
        "env": probe_env,
        "headers": probe_hdr,
    }
    try:
        res = asyncio.run(run_mcp_probe(cfg, senv, shdr, timeout_sec=min(float(draft.get("timeoutSec") or 60), 20)))
    except Exception as exc:
        res = {"ok": False, "message": str(exc)[:300], "tools": []}

    ok = bool(res.get("ok"))
    tools = list(res.get("tools") or [])
    msg = str(res.get("message") or ("连接成功" if ok else "连接失败"))
    return {
        "ok": ok,
        "summary": msg + (f"（{', '.join(tools[:5])}{'…' if len(tools) > 5 else ''}）" if ok and tools else ""),
        "checkedAt": checked_at,
        "tools": tools[:40],
        "endpoints": [{
            "operation": draft["name"],
            "label": "MCP 连接测试",
            "ok": ok,
            "message": msg,
            "latencyMs": res.get("latencyMs"),
            "columns": [],
            "previewRows": [{"工具": t} for t in tools[:5]],
        }],
    }


def _prepare_mcp_parts(raw_fields: dict[str, Any], se_in: dict[str, Any], sh_in: dict[str, Any], base_secret_env: dict[str, str] | None = None, base_secret_hdr: dict[str, str] | None = None) -> tuple[dict[str, Any], dict[str, str], dict[str, str]]:
    plain_env, plain_hdr, se_new, sh_new = _split_sensitive_fields(raw_fields, se_in, sh_in)
    se = dict(base_secret_env or {})
    sh = dict(base_secret_hdr or {})
    # se_new/sh_new 来自显式提交与剥离字面值，覆盖同名旧值；base 保留未提及的已填密钥
    for k, v in se_new.items():
        se[k] = v
    for k, v in sh_new.items():
        sh[k] = v

    clean_fields = {**raw_fields, "env": plain_env, "headers": plain_hdr}
    draft = _normalize_mcp_draft(clean_fields)
    return draft, se, sh


def create_mcp_proposal_sync(db: Session, session_id: str, page_id: str, payload: dict[str, Any]) -> DataSourceProposal:
    fields_in = _extract_single_mcp_input(payload)
    se_in: dict[str, Any] = dict(payload.get("secretEnv") or {})
    sh_in: dict[str, Any] = dict(payload.get("secretHeaders") or {})
    if isinstance(payload.get("secret"), dict):
        for k, v in payload["secret"].items():
            se_in.setdefault(str(k), v)
    if "requiredSecrets" not in fields_in and payload.get("requiredSecrets"):
        fields_in["requiredSecrets"] = payload["requiredSecrets"]
    draft, senv, shdr = _prepare_mcp_parts(fields_in, se_in, sh_in)
    sec_enc = _pack_mcp_secrets(senv, shdr)
    test_report = run_mcp_proposal_test(draft, senv, shdr)

    row = DataSourceProposal(
        session_id=str(session_id or ""),
        page_id=str(page_id or ""),
        target="mcp_server",
        status="pending",
        version=1,
        draft_json=draft,
        secret_encrypted=sec_enc,
        secret_filled_json=sorted(set(list(senv.keys()) + list(shdr.keys()))),
        test_report_json=test_report,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def apply_mcp_approval_sync(db: Session, row: DataSourceProposal, inline_secrets: dict[str, Any] | None, overrides: dict[str, Any] | None) -> dict[str, Any]:
    from app.services import agent_mcp_service as mcp_svc

    senv, shdr = _unpack_mcp_secrets(row.secret_encrypted or "")
    inl = {str(k): str(v) for k, v in (inline_secrets or {}).items() if v is not None and str(v) != ""}
    draft = dict(row.draft_json or {})
    for k in ("name", "command", "url", "description", "args", "env", "headers"):
        if overrides and k in overrides and overrides[k] is not None:
            draft[k] = overrides[k]
    draft = _normalize_mcp_draft(draft)
    if draft.get("transport") == "http":
        shdr.update(inl)
    else:
        senv.update(inl)

    missing = _missing_mcp_secrets(draft, senv, shdr)
    if missing:
        _raise("PROPOSAL_SECRETS_MISSING", f"请先填入以下必填密钥项后再点击允许：{', '.join(missing)}")

    fields = {
        "name": draft["name"],
        "transport": draft["transport"],
        "command": draft["command"],
        "args": draft["args"],
        "cwd": draft["cwd"],
        "url": draft["url"],
        "env": draft["env"],
        "headers": draft["headers"],
        "secretEnv": senv,
        "secretHeaders": shdr,
        "timeoutSec": draft["timeoutSec"],
        "exposure": draft["exposure"],
        "allowInsecureHttp": draft["allowInsecureHttp"],
        "enabled": True,
        "description": draft["description"],
    }
    try:
        created = mcp_svc.create_server(db, fields)
    except ValueError as exc:
        _raise("MCP_SERVER_INVALID", str(exc))
    return created


def _normalize_skill_draft(raw_md: str, db: Session, overwrite: bool = True) -> dict[str, Any]:
    from app.services.agent_skills_service import build_skill_md, parse_skill_md

    raw = (raw_md or "").strip()
    meta, body = parse_skill_md(raw)  # 内部已校验 name/description 合法性
    if not body.strip():
        _raise("SKILL_BODY_EMPTY", "SKILL.md 正文内容不能为空")
    canonical_raw = build_skill_md(meta["name"], meta["description"], body)
    existing = db.scalar(select(AgentSkill).where(AgentSkill.name == meta["name"]))
    blocked = bool(existing and existing.source in ("builtin", "winmale"))
    return {
        "name": meta["name"],
        "description": meta["description"],
        "bodyPreview": body[:12000],
        "rawMarkdown": canonical_raw,
        "willOverwrite": bool(existing is not None and not blocked),
        "existingSource": existing.source if existing else "",
        "blockedReason": "与平台内置/WinMale 官方技能同名，不允许覆盖，请修改技能 name" if blocked else "",
        "overwrite": bool(overwrite),
        "requiredSecrets": [],
        "endpoints": [],
    }


def _skill_test_report(draft: dict[str, Any]) -> dict[str, Any]:
    ok = not draft.get("blockedReason")
    summary = draft.get("blockedReason") or f"SKILL.md 格式校验通过（正文 {len(draft.get('bodyPreview') or '')} 字）"
    return {"ok": ok, "summary": summary, "checkedAt": utc_now_iso(), "endpoints": []}


def create_skill_proposal_sync(db: Session, session_id: str, page_id: str, payload: dict[str, Any]) -> DataSourceProposal:
    raw_md = str(payload.get("skillMarkdown") or payload.get("content") or "").strip()
    if not raw_md and payload.get("name") and payload.get("body"):
        from app.services.agent_skills_service import build_skill_md

        raw_md = build_skill_md(str(payload["name"]), str(payload.get("description") or ""), str(payload["body"]))
    if not raw_md:
        raise ValueError("请提供 skillMarkdown（完整 SKILL.md 文本）或 name/description/body")

    draft = _normalize_skill_draft(raw_md, db, overwrite=bool(payload.get("overwrite", True)))
    row = DataSourceProposal(
        session_id=str(session_id or ""),
        page_id=str(page_id or ""),
        target="skill_md",
        status="pending",
        version=1,
        draft_json=draft,
        secret_encrypted="",
        secret_filled_json=[],
        test_report_json=_skill_test_report(draft),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def apply_skill_approval_sync(db: Session, row: DataSourceProposal, overrides: dict[str, Any] | None) -> dict[str, Any]:
    from app.services.agent_skills_service import build_skill_md, get_skills_root, parse_skill_md, public_skill, skill_root_for

    draft = _normalize_skill_draft(draft_md_from(row, overrides), db, bool((row.draft_json or {}).get("overwrite", True)))
    if draft.get("blockedReason"):
        raise ValueError(draft["blockedReason"])
    meta, body = parse_skill_md(draft["rawMarkdown"])
    canonical = build_skill_md(meta["name"], meta["description"], body)

    existing = db.scalar(select(AgentSkill).where(AgentSkill.name == meta["name"]))
    skills_base = get_skills_root().resolve()

    if existing is not None:
        if existing.source in ("builtin", "winmale"):
            raise ValueError("不能覆盖平台内置或 WinMale 官方技能")
        target_dir = skill_root_for(existing).resolve()
        target_dir.mkdir(parents=True, exist_ok=True)
        (target_dir / "SKILL.md").write_text(canonical, encoding="utf-8")
        existing.dir_name = target_dir.relative_to(skills_base).as_posix()
        existing.description = meta["description"]
        existing.source = existing.source if existing.source in ("custom", "imported") else "imported"
        existing.enabled = True
        row_out = existing
    else:
        dir_name = meta["name"]
        target_dir = (skills_base / dir_name).resolve()
        seq = 1
        while target_dir.exists():
            dir_name = f"{meta['name']}-{seq}"
            target_dir = (skills_base / dir_name).resolve()
            seq += 1
        target_dir.mkdir(parents=True, exist_ok=False)
        (target_dir / "SKILL.md").write_text(canonical, encoding="utf-8")
        row_out = AgentSkill(
            name=meta["name"],
            description=meta["description"],
            source="imported",
            enabled=True,
            dir_name=dir_name,
        )
        db.add(row_out)

    db.commit()
    db.refresh(row_out)
    return public_skill(row_out)


def draft_md_from(row: DataSourceProposal, overrides: dict[str, Any] | None) -> str:
    if overrides and isinstance(overrides.get("rawMarkdown"), str) and overrides["rawMarkdown"].strip():
        return overrides["rawMarkdown"]
    return str((row.draft_json or {}).get("rawMarkdown") or "")
