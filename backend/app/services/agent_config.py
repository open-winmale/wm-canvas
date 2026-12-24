from __future__ import annotations

import os
import re
import time
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_fernet
from app.db.models import AgentProvider, AppMeta
from app.schemas.domain import (
    AgentActiveUpdate,
    AgentDefaultsUpdate,
    AgentProviderCreate,
    AgentProviderTestRequest,
    AgentProviderUpdate,
)
from app.agent.pi_runtime import get_pi_agent_dir, get_pi_status, models_json_path

META_ACTIVE_PROVIDER = "agent_active_provider"
META_ACTIVE_MODEL = "agent_active_model"
META_DEF_CTX = "agent_default_context_window"
META_DEF_MAX = "agent_default_max_tokens"

DEFAULT_CONTEXT_WINDOW = 1_000_000
DEFAULT_MAX_TOKENS = 128_000

ALLOWED_APIS = {"openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"}


def _meta_get(db: Session, key: str) -> str:
    row = db.get(AppMeta, key)
    return row.value if row is not None else ""


def _meta_set(db: Session, key: str, value: str) -> None:
    row = db.get(AppMeta, key)
    if row is None:
        db.add(AppMeta(key=key, value=str(value)[:200]))
    else:
        row.value = str(value)[:200]


def _positive_int(raw: str, fallback: int) -> int:
    try:
        n = int(raw)
        return n if n > 0 else fallback
    except Exception:
        return fallback


def get_defaults(db: Session) -> tuple[int, int]:
    return (
        _positive_int(_meta_get(db, META_DEF_CTX), DEFAULT_CONTEXT_WINDOW),
        _positive_int(_meta_get(db, META_DEF_MAX), DEFAULT_MAX_TOKENS),
    )


def decrypt_key(row: AgentProvider) -> str:
    if not row.secret_encrypted:
        return ""
    try:
        return get_fernet().decrypt(row.secret_encrypted.encode("utf-8")).decode("utf-8")
    except Exception:
        return ""


def key_env_name(slug: str) -> str:
    return "WMCANVAS_KEY_" + re.sub(r"[^A-Z0-9_]", "_", slug.upper())


def public_provider(row: AgentProvider, active_provider_id: str = "", active_model: str = "") -> dict[str, Any]:
    key = decrypt_key(row)
    models = row.models_json or []
    return {
        "id": row.id,
        "slug": row.slug,
        "name": row.name,
        "baseUrl": row.base_url,
        "api": row.api,
        "models": models,
        "compat": row.compat_json or {},
        "hasKey": bool(key),
        "keyPreview": f"••••{key[-4:]}" if len(key) >= 4 else ("••••" if key else ""),
        "isActive": row.id == active_provider_id,
        "activeModel": (active_model if row.id == active_provider_id else ""),
        "createdAt": row.created_at,
        "updatedAt": row.updated_at,
    }


def get_public_settings(db: Session) -> dict[str, Any]:
    rows = list(db.scalars(select(AgentProvider).order_by(AgentProvider.created_at, AgentProvider.id)).all())
    active_pid = _meta_get(db, META_ACTIVE_PROVIDER)
    active_model = _meta_get(db, META_ACTIVE_MODEL)
    if active_pid and not any(r.id == active_pid for r in rows):
        active_pid = ""
        active_model = ""
    def_ctx, def_max = get_defaults(db)
    return {
        "providers": [public_provider(r, active_pid, active_model) for r in rows],
        "activeProviderId": active_pid,
        "activeModel": active_model if active_pid else "",
        "defaultContextWindow": def_ctx,
        "defaultMaxTokens": def_max,
        "piStatus": get_pi_status(),
    }


def get_active_model_ref(db: Session) -> dict[str, Any] | None:
    active_pid = _meta_get(db, META_ACTIVE_PROVIDER)
    active_model = _meta_get(db, META_ACTIVE_MODEL)
    if not active_pid or not active_model:
        return None
    row = db.get(AgentProvider, active_pid)
    if row is None:
        return None
    model_obj = next((m for m in (row.models_json or []) if m.get("id") == active_model), None)
    if model_obj is None:
        return None
    return {"providerId": row.id, "slug": row.slug, "modelId": active_model, "model": model_obj}


def provider_key_env_map(db: Session) -> dict[str, str]:
    env_map: dict[str, str] = {}
    rows = list(db.scalars(select(AgentProvider)).all())
    for r in rows:
        env_map[key_env_name(r.slug)] = decrypt_key(r) or "no-key"
    return env_map


def write_models_json(db: Session) -> None:
    get_pi_agent_dir().mkdir(parents=True, exist_ok=True)
    rows = list(db.scalars(select(AgentProvider).order_by(AgentProvider.created_at)).all())
    providers: dict[str, Any] = {}
    for r in rows:
        models_out = []
        for m in r.models_json or []:
            if not isinstance(m, dict) or not m.get("id"):
                continue
            entry: dict[str, Any] = {
                "id": m["id"],
                "contextWindow": int(m.get("contextWindow") or DEFAULT_CONTEXT_WINDOW),
                "maxTokens": int(m.get("maxTokens") or DEFAULT_MAX_TOKENS),
                "reasoning": bool(m.get("reasoning", False)),
                "input": ["text", "image"] if m.get("image") else ["text"],
            }
            if m.get("name"):
                entry["name"] = m["name"]
            if m.get("api") in ALLOWED_APIS:
                entry["api"] = m["api"]
            models_out.append(entry)
        if not models_out:
            continue
        prov: dict[str, Any] = {
            "baseUrl": r.base_url,
            "api": r.api,
            "apiKey": f"${key_env_name(r.slug)}",
            "models": models_out,
        }
        if r.compat_json:
            prov["compat"] = r.compat_json
        providers[r.slug] = prov

    target = models_json_path()
    tmp = target.with_suffix(f".json.tmp.{os.getpid()}")
    import json

    tmp.write_text(json.dumps({"providers": providers}, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, target)


async def notify_config_changed() -> None:
    from app.agent.session_manager import get_session_manager

    try:
        await get_session_manager().on_config_changed()
    except Exception:
        pass


def _sync_active_after_change(db: Session) -> None:
    active_pid = _meta_get(db, META_ACTIVE_PROVIDER)
    active_model = _meta_get(db, META_ACTIVE_MODEL)
    row = db.get(AgentProvider, active_pid) if active_pid else None
    if row is not None and any(m.get("id") == active_model for m in (row.models_json or [])):
        return
    rows = list(db.scalars(select(AgentProvider).order_by(AgentProvider.created_at)).all())
    if rows and (rows[0].models_json or []):
        _meta_set(db, META_ACTIVE_PROVIDER, rows[0].id)
        _meta_set(db, META_ACTIVE_MODEL, rows[0].models_json[0]["id"])
    else:
        _meta_set(db, META_ACTIVE_PROVIDER, "")
        _meta_set(db, META_ACTIVE_MODEL, "")


async def create_provider(db: Session, payload: AgentProviderCreate) -> dict[str, Any]:
    row = AgentProvider(
        name=payload.name,
        slug="",
        base_url=payload.baseUrl,
        api=payload.api,
        models_json=[m.model_dump(exclude_none=True) for m in payload.models],
        compat_json=payload.compat or {},
        secret_encrypted=get_fernet().encrypt(payload.apiKey.encode("utf-8")).decode("utf-8") if payload.apiKey else "",
    )
    db.add(row)
    db.flush()
    row.slug = f"custom-{row.id.replace('-', '')[:10]}"
    db.flush()

    active_pid = _meta_get(db, META_ACTIVE_PROVIDER)
    if payload.activate or not active_pid:
        _meta_set(db, META_ACTIVE_PROVIDER, row.id)
        _meta_set(db, META_ACTIVE_MODEL, row.models_json[0]["id"])

    write_models_json(db)
    db.commit()
    await notify_config_changed()
    active_model = _meta_get(db, META_ACTIVE_MODEL)
    return public_provider(row, _meta_get(db, META_ACTIVE_PROVIDER), active_model)


async def update_provider(db: Session, provider_id: str, payload: AgentProviderUpdate) -> dict[str, Any] | None:
    row = db.get(AgentProvider, provider_id)
    if row is None:
        return None
    data = payload.model_dump(exclude_unset=True)
    if "name" in data and data["name"]:
        row.name = data["name"]
    if "baseUrl" in data and data["baseUrl"]:
        row.base_url = data["baseUrl"]
    if "api" in data and data["api"]:
        row.api = data["api"]
    if "models" in data and data["models"] is not None:
        row.models_json = [
            (m.model_dump(exclude_none=True) if hasattr(m, "model_dump") else dict(m))
            for m in payload.models
        ]
    if "compat" in data and data["compat"] is not None:
        row.compat_json = data["compat"]
    if "apiKey" in data and payload.apiKey is not None:
        key_str = str(payload.apiKey).strip()
        row.secret_encrypted = get_fernet().encrypt(key_str.encode("utf-8")).decode("utf-8") if key_str else ""

    _sync_active_after_change(db)
    write_models_json(db)
    db.commit()
    await notify_config_changed()
    return public_provider(row, _meta_get(db, META_ACTIVE_PROVIDER), _meta_get(db, META_ACTIVE_MODEL))


async def delete_provider(db: Session, provider_id: str) -> bool:
    row = db.get(AgentProvider, provider_id)
    if row is None:
        return False
    db.delete(row)
    db.flush()
    _sync_active_after_change(db)
    write_models_json(db)
    db.commit()
    await notify_config_changed()
    return True


async def set_active_model(db: Session, payload: AgentActiveUpdate) -> dict[str, Any] | None:
    row = db.get(AgentProvider, payload.providerId)
    if row is None:
        return None
    if not any(m.get("id") == payload.model for m in (row.models_json or [])):
        raise ValueError("所选模型不属于该供应商")
    _meta_set(db, META_ACTIVE_PROVIDER, row.id)
    _meta_set(db, META_ACTIVE_MODEL, payload.model)
    write_models_json(db)
    db.commit()
    await notify_config_changed()
    return get_public_settings(db)


async def set_defaults(db: Session, payload: AgentDefaultsUpdate) -> dict[str, Any]:
    if payload.defaultContextWindow is not None:
        _meta_set(db, META_DEF_CTX, str(payload.defaultContextWindow))
    if payload.defaultMaxTokens is not None:
        _meta_set(db, META_DEF_MAX, str(payload.defaultMaxTokens))
    db.commit()
    return get_public_settings(db)


def _redact(text: str, key: str) -> str:
    out = str(text or "")[:600]
    if key and len(key) >= 3:
        out = out.replace(key, "***")
    return out


def _build_test_request(base: str, api: str, model: str, key: str, compat: dict[str, Any]) -> tuple[str, dict[str, str], dict[str, Any] | None, dict[str, str] | None]:
    headers: dict[str, str] = {"Content-Type": "application/json"}
    params: dict[str, str] | None = None
    if api == "openai-completions":
        headers.update({"Authorization": f"Bearer {key}"} if key else {})
        field = (compat or {}).get("maxTokensField") or "max_tokens"
        body: dict[str, Any] = {
            "model": model,
            "messages": [{"role": "user", "content": "ping"}],
            "stream": False,
            field: 16 if field == "max_completion_tokens" else 1,
        }
        return f"{base}/chat/completions", headers, body, None
    if api == "openai-responses":
        if key:
            headers["Authorization"] = f"Bearer {key}"
        return f"{base}/responses", headers, {"model": model, "input": "ping", "max_output_tokens": 16}, None
    if api == "anthropic-messages":
        if key:
            headers["x-api-key"] = key
        headers["anthropic-version"] = "2023-06-01"
        url = f"{base}/messages" if base.endswith("/v1") else f"{base}/v1/messages"
        return url, headers, {"model": model, "max_tokens": 16, "messages": [{"role": "user", "content": "ping"}]}, None
    params = {"key": key} if key else {}
    return f"{base}/models/{model}:generateContent", headers, {"contents": [{"parts": [{"text": "ping"}]}]}, params


async def test_provider_connection(payload: AgentProviderTestRequest, db: Session) -> dict[str, Any]:
    key = (payload.apiKey or "").strip()
    if not key and payload.providerId:
        row = db.get(AgentProvider, payload.providerId)
        if row is not None:
            key = decrypt_key(row)

    url, headers, body, params = _build_test_request(payload.baseUrl, payload.api, payload.model, key, payload.compat or {})
    start = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(url, headers=headers, json=body, params=params)
        latency = int((time.perf_counter() - start) * 1000)
        try:
            data = resp.json()
        except Exception:
            data = None
        if 200 <= resp.status_code < 300 and isinstance(data, dict) and not data.get("error"):
            return {
                "ok": True,
                "message": f"连接成功，模型 {payload.model} 响应正常",
                "latencyMs": latency,
            }
        err_obj = data.get("error") if isinstance(data, dict) else None
        msg = err_obj.get("message") if isinstance(err_obj, dict) else (resp.text or "")[:400]
        if not msg and isinstance(data, dict):
            msg = str(data.get("message") or data)[:400]
        return {
            "ok": False,
            "message": _redact(f"HTTP {resp.status_code}：{msg}", key),
            "latencyMs": latency,
            "hint": "请检查 Base URL（注意 /v1 后缀）、接口协议类型、API Key 权限及模型 ID 是否正确",
        }
    except httpx.TimeoutException:
        return {
            "ok": False,
            "message": "请求超时（20秒未响应）",
            "hint": "请确认 Base URL 网络可达，或是否需要代理/内网地址",
        }
    except httpx.HTTPError as exc:
        return {
            "ok": False,
            "message": _redact(f"网络连接失败：{exc}", key),
            "hint": "请检查 Base URL 地址与端口是否正确",
        }


async def list_provider_models(body: dict[str, Any], db: Session) -> dict[str, Any]:
    base = str(body.get("baseUrl") or "").strip().rstrip("/")
    api = str(body.get("api") or "openai-completions")
    key = str(body.get("apiKey") or "").strip()
    pid = body.get("providerId")
    if not key and pid:
        row = db.get(AgentProvider, str(pid))
        if row is not None:
            key = decrypt_key(row)
    if not base.startswith(("http://", "https://")):
        return {"ok": False, "message": "Base URL 不合法"}
    if api == "anthropic-messages":
        return {"ok": False, "message": "Anthropic Messages 协议请手动填写模型 ID"}
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(f"{base}/models", headers=headers)
        if resp.status_code >= 400:
            return {"ok": False, "message": _redact(f"HTTP {resp.status_code}：{resp.text[:300]}", key)}
        data = resp.json()
        items = data.get("data") if isinstance(data, dict) else data
        ids = sorted({str(x["id"]) for x in (items or []) if isinstance(x, dict) and x.get("id")})
        return {"ok": True, "models": ids[:500]}
    except Exception as exc:
        return {"ok": False, "message": _redact(f"拉取模型列表失败：{exc}", key)}
