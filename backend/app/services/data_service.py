from __future__ import annotations

import asyncio
import hashlib
import json
import threading
import time
from copy import deepcopy
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from starlette.concurrency import run_in_threadpool

from app.config import get_fernet
from app.db.models import DataOperation, DataSource
from app.db.session import SessionLocal
from app.schemas.domain import DataQueryRequest, QuerySpec
from app.services.datasources.base import DataQueryError
from app.services.datasources.connector import CONNECTOR_REGISTRY
from app.services.datasources.http_whitelist import op_row_to_spec
from app.services.datasources.param_validator import validate_and_coerce_args
from app.services.datasources.wmshare_adapter import execute_wmshare, infer_shape
from app.services.transforms import build_envelope


def stable_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), default=str)


def resolve_refs(node: Any, params: dict[str, Any], context: dict[str, Any]) -> Any:
    """Resolve {$param: name} / {$context: key} nodes; leave unresolved context params out when missing."""
    if isinstance(node, dict):
        if "$param" in node and len(node) == 1:
            key = str(node["$param"])
            return params.get(key)
        if "$context" in node and len(node) == 1:
            key = str(node["$context"])
            return context.get(key)
        out = {}
        for k, v in node.items():
            rv = resolve_refs(v, params, context)
            if rv is not None or not isinstance(v, dict):
                out[k] = rv
        return out
    if isinstance(node, list):
        return [resolve_refs(x, params, context) for x in node]
    return node


_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_CACHE_LOCK = threading.Lock()
_ASYNC_LOCKS: dict[str, asyncio.Lock] = {}
_ASYNC_LOCKS_GUARD = threading.Lock()
MAX_CACHE_ITEMS = 2000


def clear_data_cache() -> None:
    with _CACHE_LOCK:
        _CACHE.clear()


def _get_async_lock(key: str) -> asyncio.Lock:
    with _ASYNC_LOCKS_GUARD:
        lk = _ASYNC_LOCKS.get(key)
        if lk is None:
            lk = asyncio.Lock()
            _ASYNC_LOCKS[key] = lk
        return lk


def default_ttl(operation: str, source_type: str) -> int:
    op = (operation or "").lower()
    if source_type == "static":
        return 300
    if source_type == "http":
        return 15
    if any(k in op for k in ("snapshot", "live", "quote", "min1", "realtime")):
        return 15
    if any(k in op for k in ("kline", "bars", "breadth", "moneyflow")):
        return 60
    if any(k in op for k in ("statement", "dividend", "equity", "holder", "macro", "forecast")):
        return 1800
    return 60


def _load_datasource_bundle(source_id: str) -> dict[str, Any]:
    db = SessionLocal()
    try:
        row = db.get(DataSource, source_id)
        if row is None:
            raise DataQueryError(f"数据源 {source_id} 不存在或已被删除", status_code=404, code="datasource_not_found")
        secret: dict[str, Any] = {}
        if row.secret_encrypted:
            try:
                secret = json.loads(get_fernet().decrypt(row.secret_encrypted.encode("utf-8")).decode("utf-8"))
            except Exception as exc:
                raise DataQueryError("数据源密钥解密失败", status_code=500, code="secret_decrypt_failed") from exc
        cfg = dict(row.config_json or {})
        base_url = row.base_url or str(cfg.get("url") or cfg.get("baseUrl") or "")
        if base_url:
            cfg["url"] = base_url
        cfg["sourceId"] = row.id
        return {
            "id": row.id,
            "type": row.type or "http",
            "name": row.name,
            "enabled": row.enabled is not False,
            "authType": row.auth_type or "none",
            "security": dict(row.security_json or {}),
            "config": cfg,
            "secret": secret,
        }
    finally:
        db.close()


def _load_operation_row(source_id: str, operation: str) -> DataOperation | None:
    db = SessionLocal()
    try:
        stmt = select(DataOperation).where(DataOperation.source_id == source_id, DataOperation.operation_key == operation)
        row = db.scalars(stmt).first()
        if row is not None:
            db.expunge(row)
        return row
    finally:
        db.close()


def _execute_sync(spec: QuerySpec, resolved_args: dict[str, Any]) -> tuple[dict[str, Any], int, int]:
    t0 = time.perf_counter()
    fetched_at = datetime.now(timezone.utc).isoformat()
    source_type = (spec.sourceType or "wmshare").lower()

    if source_type == "wmshare" and not spec.sourceId:
        value, meta = execute_wmshare(spec.operation, resolved_args, mode=spec.mode or "api", market=spec.market)
        meta = {**meta, "fetchedAt": fetched_at, "durationMs": int((time.perf_counter() - t0) * 1000), "cached": False}
        return build_envelope(value, infer_shape(value), meta, spec.transforms), default_ttl(spec.operation, source_type), 1

    if not spec.sourceId:
        raise DataQueryError(
            "非内置 wmshare 查询必须绑定已审批数据源（需指定 sourceId）",
            status_code=400,
            code="source_id_required",
            hint="如果你是想调研尚未注册的候选接口 URL，请改用 probe_http_sample 工具试取；正式卡片绑定必须经过数据源提案审批拿到 sourceId。",
        )

    ds = _load_datasource_bundle(spec.sourceId)
    if not ds["enabled"]:
        raise DataQueryError(f"数据源「{ds['name']}」已被停用，请在设置中启用后再使用", status_code=400, code="datasource_disabled")

    if ds["type"] == "wmshare":
        env = CONNECTOR_REGISTRY["wmshare"].execute(
            source_cfg=ds["config"], secret=ds["secret"], operation=spec.operation, mode=spec.mode or "api",
            args=resolved_args, transforms=spec.transforms, market=spec.market,
        )
        env["meta"]["fetchedAt"] = fetched_at
        env["meta"]["durationMs"] = int((time.perf_counter() - t0) * 1000)
        env["meta"]["cached"] = False
        return env, default_ttl(spec.operation, source_type), 1

    min_ttl = max(1, int(ds["security"].get("minCacheTtlSec") or 0))

    if ds["type"] == "http":
        op_row = _load_operation_row(ds["id"], spec.operation)
        if op_row is None or not op_row.enabled:
            raise DataQueryError(
                f"接口 {spec.operation} 未在数据源「{ds['name']}」的接口白名单中开放，或已被停用",
                status_code=400,
                code="operation_not_whitelisted",
                hint="请检查接口名称拼写，或在「设置 → 自定义数据源」中启用该接口",
            )
        clean_args = validate_and_coerce_args(op_row.params_schema_json, resolved_args)
        op_spec = op_row_to_spec(op_row)
        env = CONNECTOR_REGISTRY["http"].execute(
            source_cfg=ds["config"], secret=ds["secret"], operation=spec.operation, mode="api",
            args=clean_args, transforms=spec.transforms, market=spec.market,
            op_spec=op_spec, auth_type=ds["authType"], security=ds["security"],
        )
        default_ttl_sec = op_row.default_cache_ttl_sec or 60
    elif ds["type"] == "static":
        env = CONNECTOR_REGISTRY["static"].execute(
            source_cfg=ds["config"], secret=ds["secret"], operation=spec.operation, mode="api",
            args=resolved_args, transforms=spec.transforms, market=spec.market,
        )
        default_ttl_sec = 300
    else:
        raise DataQueryError(f"暂不支持的数据源类型：{ds['type']}", status_code=400, code="unsupported_source_type")

    env["meta"]["fetchedAt"] = fetched_at
    env["meta"]["durationMs"] = int((time.perf_counter() - t0) * 1000)
    env["meta"]["cached"] = False
    return env, default_ttl_sec, min_ttl


async def execute_query(req: DataQueryRequest) -> dict[str, Any]:
    spec = req.query
    resolved_args = req.resolvedArgs if req.resolvedArgs is not None else resolve_refs(spec.args, req.params, req.context)

    cache_payload = {
        "sourceType": spec.sourceType,
        "sourceId": spec.sourceId,
        "mode": spec.mode,
        "operation": spec.operation,
        "market": spec.market,
        "args": resolved_args,
        "transforms": spec.transforms,
    }
    key = hashlib.sha256(stable_json(cache_payload).encode("utf-8")).hexdigest()

    if not req.forceRefresh:
        with _CACHE_LOCK:
            hit = _CACHE.get(key)
            if hit and hit[0] > time.monotonic():
                out = deepcopy(hit[1])
                out["meta"]["cached"] = True
                return out

    lock = _get_async_lock(key)
    async with lock:
        if not req.forceRefresh:
            with _CACHE_LOCK:
                hit = _CACHE.get(key)
                if hit and hit[0] > time.monotonic():
                    out = deepcopy(hit[1])
                    out["meta"]["cached"] = True
                    return out

        envelope, default_ttl_sec, min_ttl_sec = await run_in_threadpool(_execute_sync, spec, resolved_args)
        ttl = spec.cacheTtlSec if spec.cacheTtlSec is not None else default_ttl_sec
        ttl = max(min_ttl_sec, min(int(ttl), 86400))
        with _CACHE_LOCK:
            if len(_CACHE) >= MAX_CACHE_ITEMS:
                now_m = time.monotonic()
                expired = [k for k, (exp, _) in _CACHE.items() if exp <= now_m]
                for k in expired[:200]:
                    _CACHE.pop(k, None)
                if len(_CACHE) >= MAX_CACHE_ITEMS:
                    oldest = sorted(_CACHE.items(), key=lambda kv: kv[1][0])[:200]
                    for k, _ in oldest:
                        _CACHE.pop(k, None)
            _CACHE[key] = (time.monotonic() + ttl, deepcopy(envelope))

    out = deepcopy(envelope)
    out["meta"]["cached"] = False
    return out
