from __future__ import annotations

import asyncio
import hashlib
import json
import threading
import time
from copy import deepcopy
from datetime import datetime, timezone
from typing import Any

from starlette.concurrency import run_in_threadpool

from app.config import get_fernet
from app.db.models import DataSource
from app.db.session import SessionLocal
from app.schemas.domain import DataQueryRequest, QuerySpec
from app.services.datasources.base import DataQueryError
from app.services.datasources.http_static_adapters import execute_http, execute_static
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


def _load_datasource(source_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
    db = SessionLocal()
    try:
        row = db.get(DataSource, source_id)
        if row is None:
            raise DataQueryError(f"数据源 {source_id} 不存在", status_code=404, code="datasource_not_found")
        secret: dict[str, Any] = {}
        if row.secret_encrypted:
            try:
                secret = json.loads(get_fernet().decrypt(row.secret_encrypted.encode("utf-8")).decode("utf-8"))
            except Exception as exc:
                raise DataQueryError("数据源密钥解密失败", status_code=500, code="secret_decrypt_failed") from exc
        return dict(row.config_json or {}), secret
    finally:
        db.close()


def _execute_sync(spec: QuerySpec, resolved_args: dict[str, Any]) -> dict[str, Any]:
    t0 = time.perf_counter()
    fetched_at = datetime.now(timezone.utc).isoformat()
    source_type = (spec.sourceType or "wmshare").lower()
    if source_type == "wmshare" and not spec.sourceId:
        value, meta = execute_wmshare(spec.operation, resolved_args, mode=spec.mode or "api", market=spec.market)
        shape = infer_shape(value)
    else:
        cfg, secret = _load_datasource(spec.sourceId) if spec.sourceId else ({}, {})
        if source_type == "http" or cfg.get("kind") == "http":
            value, meta = execute_http(cfg, secret, resolved_args)
            shape = infer_shape(value)
        elif source_type == "static" or cfg.get("kind") == "static" or not spec.sourceId:
            value, meta = execute_static(cfg, resolved_args)
            shape = infer_shape(value)
        else:
            value, meta = execute_http(cfg, secret, resolved_args)
            shape = infer_shape(value)

    meta = {
        **meta,
        "fetchedAt": fetched_at,
        "durationMs": int((time.perf_counter() - t0) * 1000),
        "cached": False,
    }
    return build_envelope(value, shape, meta, spec.transforms)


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

        envelope = await run_in_threadpool(_execute_sync, spec, resolved_args)
        ttl = spec.cacheTtlSec if spec.cacheTtlSec is not None else default_ttl(spec.operation, spec.sourceType)
        ttl = max(1, min(int(ttl), 86400))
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
