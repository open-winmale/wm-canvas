from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Card, DataOperation, DataSource, utc_now_iso
from app.db.session import get_db
from app.schemas.domain import DataBatchRequest, DataQueryRequest, DataSourceCreate, DataSourceTest, DataSourceUpdate
from app.services.data_service import clear_data_cache, execute_query
from app.services.datasources.base import DataQueryError
from app.services.datasources.crypto import decrypt_secret_str, encrypt_secret_dict, merge_secret_encrypted
from app.services.datasources.http_static_adapters import execute_static
from app.services.datasources.http_whitelist import apply_auth, execute_http_whitelist, op_row_to_spec
from app.services.datasources.param_validator import validate_and_coerce_args, validate_params_schema
from app.services.datasources.ssrf_guard import safe_http_request
from app.services.datasources.wmshare_adapter import get_operation_contract, infer_shape, search_catalog
from app.services.transforms import build_envelope

router = APIRouter(prefix="/api", tags=["datasources"])

OP_KEY_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_.-]{0,119}$")
ALLOWED_AUTH_TYPES = {"none", "bearer", "api_key_header", "api_key_query", "basic", "template"}


class OperationPayload(BaseModel):
    operationKey: str = ""
    operation: str = ""
    label: str = ""
    description: str = ""
    method: str = "GET"
    path: str = ""
    requestTemplate: dict[str, Any] = Field(default_factory=dict)
    paramsSchema: list[dict[str, Any]] = Field(default_factory=list)
    responseMapping: dict[str, Any] = Field(default_factory=dict)
    defaultCacheTtlSec: int = 60
    enabled: bool = True


class OperationTestPayload(BaseModel):
    operationKey: str = ""
    label: str = ""
    method: str = "GET"
    path: str = ""
    requestTemplate: dict[str, Any] = Field(default_factory=dict)
    paramsSchema: list[dict[str, Any]] = Field(default_factory=list)
    responseMapping: dict[str, Any] = Field(default_factory=dict)
    testArgs: dict[str, Any] = Field(default_factory=dict)
    timeoutSec: float = 20.0


def _validate_base_url(url: str, allow_empty: bool = False) -> str:
    u = (url or "").strip()
    if not u:
        if allow_empty:
            return ""
        raise DataQueryError("HTTP 数据源必须填写 Base URL", status_code=400, code="http_url_missing")
    parts = urlsplit(u)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise DataQueryError("Base URL 必须是合法的 http:// 或 https:// 地址", status_code=400, code="invalid_base_url")
    return u.rstrip("/")


def decrypt_row_secret(row: DataSource) -> dict[str, str]:
    return decrypt_secret_str(row.secret_encrypted)


def ds_to_dict(row: DataSource, op_count: int | None = None) -> dict[str, Any]:
    secret = decrypt_row_secret(row)
    cfg = dict(row.config_json or {})
    base_url = row.base_url or str(cfg.get("url") or cfg.get("baseUrl") or "")
    return {
        "id": row.id,
        "type": row.type,
        "name": row.name,
        "slug": row.slug or f"ds_{row.id[:8]}",
        "baseUrl": base_url,
        "authType": row.auth_type or "none",
        "enabled": row.enabled is not False,
        "origin": row.origin or "manual",
        "security": row.security_json or {},
        "config": cfg,
        "hasSecret": bool(secret),
        "secretKeys": sorted(secret.keys()),
        "secretPreview": "已配置加密密钥" if secret else "",
        "operationCount": op_count if op_count is not None else 0,
        "createdAt": row.created_at,
        "updatedAt": row.updated_at,
    }


def op_to_dict(op: DataOperation) -> dict[str, Any]:
    return {
        "id": op.id,
        "sourceId": op.source_id,
        "operation": op.operation_key,
        "operationKey": op.operation_key,
        "label": op.label,
        "description": op.description,
        "method": op.method,
        "path": op.path,
        "requestTemplate": op.request_template_json or {},
        "paramsSchema": op.params_schema_json or [],
        "responseMapping": op.response_mapping_json or {},
        "defaultCacheTtlSec": op.default_cache_ttl_sec or 60,
        "enabled": bool(op.enabled),
        "lastTestStatus": op.last_test_status or "",
        "lastTestAt": op.last_test_at or "",
        "lastTestSummary": op.last_test_summary or "",
    }


def _get_ds_or_404(db: Session, ds_id: str) -> DataSource:
    row = db.get(DataSource, ds_id)
    if row is None:
        raise HTTPException(status_code=404, detail={"code": "DS_NOT_FOUND", "message": "数据源不存在"})
    return row


def _find_referencing_cards(db: Session, ds_id: str, op_key: str | None = None) -> list[str]:
    cards = list(db.scalars(select(Card).where(Card.is_template.is_(False))).all())
    hits: list[str] = []
    for c in cards:
        for _port, b in (c.bindings_json or {}).items():
            if not isinstance(b, dict):
                continue
            q = b.get("query") or {}
            if str(q.get("sourceId") or "") != ds_id:
                continue
            if op_key and q.get("operation") != op_key:
                continue
            hits.append(c.name or c.id)
            break
    return sorted(set(hits))


@router.get("/datasources")
def list_datasources(db: Session = Depends(get_db)):
    rows = list(db.scalars(select(DataSource).order_by(DataSource.created_at)).all())
    counts: dict[str, int] = {}
    for op in db.scalars(select(DataOperation)).all():
        counts[op.source_id] = counts.get(op.source_id, 0) + 1
    return [ds_to_dict(r, counts.get(r.id, 0)) for r in rows]


@router.post("/datasources", status_code=201)
def create_datasource(payload: DataSourceCreate, db: Session = Depends(get_db)):
    try:
        at = payload.authType if payload.authType in ALLOWED_AUTH_TYPES else "none"
        base_url = _validate_base_url(payload.baseUrl or str(payload.config.get("url") or ""), allow_empty=payload.type == "static")
        security = dict(payload.security or {})
        row = DataSource(
            type=payload.type,
            name=payload.name.strip() or "数据源",
            config_json={**payload.config, **({"url": base_url} if base_url else {})},
            secret_encrypted=encrypt_secret_dict(payload.secret),
            base_url=base_url,
            auth_type=at,
            slug=payload.slug or "",
            enabled=bool(payload.enabled),
            origin="manual",
            security_json=security,
        )
        row.slug = row.slug or f"ds_{row.id[:8]}"
        db.add(row)
        db.commit()
    except DataQueryError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message, "hint": exc.hint}) from exc
    clear_data_cache()
    return ds_to_dict(row, 0)


@router.patch("/datasources/{ds_id}")
def update_datasource(ds_id: str, payload: DataSourceUpdate, db: Session = Depends(get_db)):
    row = _get_ds_or_404(db, ds_id)
    if payload.name is not None:
        row.name = payload.name.strip() or row.name
    if payload.config is not None:
        row.config_json = payload.config
    if payload.baseUrl is not None:
        try:
            row.base_url = _validate_base_url(payload.baseUrl, allow_empty=row.type == "static")
            cfg = dict(row.config_json or {})
            if row.base_url:
                cfg["url"] = row.base_url
            row.config_json = cfg
        except DataQueryError as exc:
            raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message}) from exc
    if payload.authType is not None:
        if payload.authType not in ALLOWED_AUTH_TYPES:
            raise HTTPException(status_code=400, detail={"code": "INVALID_AUTH_TYPE", "message": f"不支持的鉴权类型 {payload.authType}"})
        row.auth_type = payload.authType
    if payload.enabled is not None:
        row.enabled = bool(payload.enabled)
    if payload.security is not None:
        row.security_json = payload.security
    if payload.secret is not None or payload.clearSecret:
        row.secret_encrypted, _ = merge_secret_encrypted(row.secret_encrypted or "", payload.secret, payload.clearSecret)
    row.updated_at = utc_now_iso()
    db.commit()
    clear_data_cache()
    return ds_to_dict(row)


@router.delete("/datasources/{ds_id}")
def delete_datasource(ds_id: str, force: bool = Query(False), db: Session = Depends(get_db)):
    row = _get_ds_or_404(db, ds_id)
    refs = _find_referencing_cards(db, row.id)
    if refs and not force:
        raise HTTPException(status_code=409, detail={
            "code": "DS_IN_USE",
            "message": f"有 {len(refs)} 张卡片正在绑定此数据源，删除后这些卡片会显示取数异常",
            "usedByCards": refs,
        })
    db.delete(row)
    db.commit()
    clear_data_cache()
    return {"ok": True, "removedBindingCardsCount": len(refs)}


@router.post("/datasources/test")
def test_datasource(payload: DataSourceTest, db: Session = Depends(get_db)):
    try:
        t = payload.type or "http"
        cfg = dict(payload.config or {})
        secret = dict(payload.secret or {})
        if t == "static":
            val, _ = execute_static(cfg, {})
        else:
            base = payload.baseUrl or str(cfg.get("url") or "")
            _validate_base_url(base)
            merged_secret: dict[str, Any] = {}
            if payload.sourceId:
                existing = db.get(DataSource, payload.sourceId)
                if existing is not None:
                    merged_secret.update(decrypt_row_secret(existing))
            if payload.model_dump().get("clearSecret"):
                merged_secret = {}
            for k, v in secret.items():
                if v is not None and str(v) != "":
                    merged_secret[str(k)] = str(v)
            headers: dict[str, str] = dict(cfg.get("headers") or {})
            query: dict[str, Any] = {}
            apply_auth(payload.authType or "none", cfg, merged_secret, headers, query)
            status_code, content_type, body = safe_http_request("GET", base, headers=headers, params=query or None, security=payload.security, timeout_sec=float(cfg.get("timeout") or 15))
            text = body.decode("utf-8", errors="replace")
            try:
                val = json.loads(text)
            except Exception:
                val = text
            shape = infer_shape(val)
            env = build_envelope(val, shape, {"sourceType": "http", "httpStatus": status_code, "contentType": content_type[:60]})
            return {"ok": True, "message": "连接测试成功", "preview": env}
        shape = infer_shape(val)
        env = build_envelope(val, shape, {"sourceType": t})
        return {"ok": True, "message": "数据源解析成功", "preview": env}
    except DataQueryError as exc:
        return {"ok": False, "message": exc.message, "hint": exc.hint}


@router.get("/datasources/{ds_id}/operations")
def list_ds_operations(ds_id: str, db: Session = Depends(get_db)):
    _get_ds_or_404(db, ds_id)
    rows = list(db.scalars(select(DataOperation).where(DataOperation.source_id == ds_id).order_by(DataOperation.created_at)).all())
    return [op_to_dict(r) for r in rows]


def _validate_op_fields(payload: dict[str, Any], partial: bool = False) -> dict[str, Any]:
    clean: dict[str, Any] = {}
    key = str(payload.get("operationKey") or payload.get("operation") or "").strip()
    if not partial or "operationKey" in payload or "operation" in payload:
        if not OP_KEY_RE.match(key):
            raise DataQueryError("接口标识 operation 不合法：需以字母开头的字母/数字/._- 组合（≤120 字符）", code="invalid_op_key")
        clean["operation_key"] = key
    if "label" in payload or not partial:
        clean["label"] = str(payload.get("label") or key or "").strip()[:200]
    if "description" in payload or not partial:
        clean["description"] = str(payload.get("description") or "")[:2000]
    if "method" in payload or not partial:
        m = str(payload.get("method") or "GET").upper().strip()
        if m not in ("GET", "POST"):
            raise DataQueryError("白名单数据接口只允许 GET 或 POST 方法", code="method_not_allowed")
        clean["method"] = m
    if "path" in payload or not partial:
        p = str(payload.get("path") or "").strip()
        if "://" in p or p.startswith("//"):
            raise DataQueryError("path 必须是相对路径，不能包含完整域名", code="invalid_op_path")
        clean["path"] = p
    if "requestTemplate" in payload or not partial:
        clean["request_template_json"] = payload.get("requestTemplate") or {}
    if "paramsSchema" in payload or not partial:
        clean["params_schema_json"] = validate_params_schema(payload.get("paramsSchema") or [])
    if "responseMapping" in payload or not partial:
        rm = payload.get("responseMapping") or {}
        if not isinstance(rm, dict):
            raise DataQueryError("responseMapping 必须是对象", code="invalid_mapping")
        clean["response_mapping_json"] = rm
    if "defaultCacheTtlSec" in payload or not partial:
        clean["default_cache_ttl_sec"] = max(1, min(int(payload.get("defaultCacheTtlSec") or 60), 86400))
    if "enabled" in payload or not partial:
        clean["enabled"] = bool(payload.get("enabled", True))
    return clean


@router.post("/datasources/{ds_id}/operations", status_code=201)
def create_ds_operation(ds_id: str, payload: OperationPayload, db: Session = Depends(get_db)):
    _get_ds_or_404(db, ds_id)
    try:
        clean = _validate_op_fields(payload.model_dump(), partial=False)
        dup = db.scalars(select(DataOperation).where(DataOperation.source_id == ds_id, DataOperation.operation_key == clean["operation_key"])).first()
        if dup:
            raise DataQueryError(f"接口标识 {clean['operation_key']} 在该数据源下已存在", code="op_key_exists")
        row = DataOperation(source_id=ds_id, **clean)
        db.add(row)
        db.commit()
        db.refresh(row)
    except DataQueryError as exc:
        raise HTTPException(status_code=400, detail={"code": exc.code, "message": exc.message, "hint": exc.hint}) from exc
    clear_data_cache()
    return op_to_dict(row)


@router.patch("/datasources/{ds_id}/operations/{op_id}")
def update_ds_operation(ds_id: str, op_id: str, payload: dict[str, Any], db: Session = Depends(get_db)):
    _get_ds_or_404(db, ds_id)
    row = db.get(DataOperation, op_id)
    if row is None or row.source_id != ds_id:
        raise HTTPException(status_code=404, detail={"code": "OP_NOT_FOUND", "message": "接口配置不存在"})
    try:
        clean = _validate_op_fields(payload, partial=True)
        new_key = clean.get("operation_key")
        if new_key and new_key != row.operation_key:
            dup = db.scalars(select(DataOperation).where(DataOperation.source_id == ds_id, DataOperation.operation_key == new_key)).first()
            if dup:
                raise DataQueryError(f"接口标识 {new_key} 已存在", code="op_key_exists")
        for k, v in clean.items():
            setattr(row, k, v)
        row.updated_at = utc_now_iso()
        db.commit()
        db.refresh(row)
    except DataQueryError as exc:
        raise HTTPException(status_code=400, detail={"code": exc.code, "message": exc.message}) from exc
    clear_data_cache()
    return op_to_dict(row)


@router.delete("/datasources/{ds_id}/operations/{op_id}")
def delete_ds_operation(ds_id: str, op_id: str, force: bool = Query(False), db: Session = Depends(get_db)):
    _get_ds_or_404(db, ds_id)
    row = db.get(DataOperation, op_id)
    if row is None or row.source_id != ds_id:
        raise HTTPException(status_code=404, detail={"code": "OP_NOT_FOUND", "message": "接口配置不存在"})
    refs = _find_referencing_cards(db, ds_id, row.operation_key)
    if refs and not force:
        raise HTTPException(status_code=409, detail={"code": "OP_IN_USE", "message": f"有 {len(refs)} 张卡片正在绑定此接口", "usedByCards": refs})
    db.delete(row)
    db.commit()
    clear_data_cache()
    return {"ok": True}


@router.post("/datasources/{ds_id}/operations/test")
def test_ds_operation(ds_id: str, payload: OperationTestPayload, db: Session = Depends(get_db)):
    src = _get_ds_or_404(db, ds_id)
    secret = decrypt_row_secret(src)
    try:
        schema = validate_params_schema(payload.paramsSchema)
        test_args = validate_and_coerce_args(schema, payload.testArgs or {})
        val, shape, extra_meta, columns_spec = execute_http_whitelist(
            base_url=src.base_url or str(src.config_json.get("url") or ""),
            method=payload.method or "GET",
            path=payload.path or "",
            request_template=payload.requestTemplate or {},
            params_schema=schema,
            response_mapping=payload.responseMapping or {},
            auth_type=src.auth_type or "none",
            config={**(src.config_json or {}), "url": src.base_url or ""},
            secret=secret,
            security=src.security_json or {},
            validated_args=test_args,
            timeout_sec=payload.timeoutSec,
        )
        from app.services.datasources.http_whitelist import apply_columns_spec

        meta = {**extra_meta, "sourceType": "http", "sourceId": src.id, "operation": payload.operationKey or "test"}
        env = apply_columns_spec(build_envelope(val, shape, meta), columns_spec)
        sample_rows = (env.get("rows") or [])[:5]
        summary = f"测试成功，返回 {len(env.get('rows') or [])} 行" if shape == "table" else f"测试成功（shape={shape}）"
        if payload.operationKey:
            op = db.scalars(select(DataOperation).where(DataOperation.source_id == ds_id, DataOperation.operation_key == payload.operationKey)).first()
            if op:
                op.last_test_status = "ok"
                op.last_test_at = utc_now_iso()
                op.last_test_summary = summary
                db.commit()
        return {"ok": True, "message": summary, "shape": env.get("shape"), "columns": env.get("columns"), "sampleRows": sample_rows, "value": env.get("value") if shape != "table" else None}
    except DataQueryError as exc:
        return {"ok": False, "code": exc.code, "message": exc.message, "hint": exc.hint}


@router.get("/data/catalog")
def data_catalog(
    q: str = "",
    limit: int = 40,
    mode: str = "all",
    sourceType: str = "all",
    db: Session = Depends(get_db),
):
    lim = min(max(1, limit), 100)
    out: list[dict[str, Any]] = []
    q_clean = (q or "").strip().lower()

    if sourceType in ("all", "wmshare"):
        wm_items = search_catalog(q, limit=lim, mode=mode if mode != "custom" else "api")
        for it in wm_items:
            out.append({**it, "sourceType": "wmshare", "operation": it.get("operation") or it.get("target")})

    if sourceType in ("all", "custom", "http", "static"):
        rows = list(db.scalars(select(DataSource).where(DataSource.enabled.is_(True)).order_by(DataSource.created_at)).all())
        for src in rows:
            if sourceType in ("http", "static") and src.type != sourceType:
                continue
            if src.type == "wmshare":
                continue
            ops = list(db.scalars(select(DataOperation).where(DataOperation.source_id == src.id, DataOperation.enabled.is_(True)).order_by(DataOperation.created_at)).all())
            for op in ops:
                hay = f"{src.name} {src.slug} {op.operation_key} {op.label} {op.description}".lower()
                if q_clean and q_clean not in hay and not all(tok in hay for tok in q_clean.split()):
                    continue
                params = [
                    {"name": p["name"], "label": p.get("label") or p["name"], "required": bool(p.get("required")), "default": p.get("default"), "type": p.get("type", "string"), "in": p.get("in", "query")}
                    for p in (op.params_schema_json or [])
                ]
                out.append({
                    "target": op.operation_key,
                    "operation": op.operation_key,
                    "sourceType": src.type,
                    "sourceId": src.id,
                    "sourceName": src.name,
                    "mode": "custom",
                    "kind": "custom_whitelist",
                    "cn": op.label or op.operation_key,
                    "description": f"[{src.name}] {op.description or op.label}",
                    "parameters": params,
                    "requiredParams": [p["name"] for p in params if p["required"]],
                    "paramNames": [p["name"] for p in params[:15]],
                })
    return out[:lim]


@router.get("/data/contract")
def data_contract(operation: str, mode: str = "api", sourceId: str | None = None, db: Session = Depends(get_db)):
    if sourceId and sourceId != "builtin-wmshare":
        src = _get_ds_or_404(db, sourceId)
        if not src.enabled:
            raise HTTPException(status_code=400, detail={"code": "datasource_disabled", "message": f"数据源「{src.name}」已停用"})
        if src.type != "http":
            raise HTTPException(status_code=400, detail={"code": "unsupported_source_type", "message": "静态数据源无需接口契约"})
        op = db.scalars(select(DataOperation).where(DataOperation.source_id == sourceId, DataOperation.operation_key == operation)).first()
        if op is None:
            raise HTTPException(status_code=404, detail={"code": "operation_not_whitelisted", "message": f"接口 {operation} 不在数据源「{src.name}」的白名单中"})
        params = [
            {"name": p["name"], "label": p.get("label") or p["name"], "type": p.get("type", "string"), "required": bool(p.get("required")), "default": p.get("default"), "in": p.get("in", "query"), "description": p.get("description", "")}
            for p in (op.params_schema_json or [])
        ]
        example_args = {p["name"]: {"$param": p["name"]} for p in params if p.get("required") or "default" in p}
        default_params = {p["name"]: p.get("default") for p in params if "default" in p and p.get("default") is not None}
        rm = op.response_mapping_json or {}
        shape_hint = "table" if (rm.get("recordsPath") or str(rm.get("format") or "").lower() == "csv") else ("object" if rm.get("valuePath") else "auto")
        return {
            "operation": op.operation_key,
            "sourceId": src.id,
            "sourceType": src.type,
            "mode": "custom",
            "cn": op.label or op.operation_key,
            "label": op.label or op.operation_key,
            "description": op.description or "",
            "parameters": params,
            "method": op.method,
            "path": op.path,
            "shapeHint": shape_hint,
            "responseMappingHint": {"recordsPath": rm.get("recordsPath") or "", "columns": rm.get("columns") or []},
            "exampleQuery": {"sourceType": src.type, "sourceId": src.id, "operation": op.operation_key, "args": example_args},
            "exampleDefaultParams": default_params,
        }

    try:
        res = get_operation_contract(operation, mode=mode)
    except DataQueryError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message, "hint": exc.hint}) from exc
    args_example = {}
    defaults: dict[str, Any] = {}
    for p in res.get("parameters") or []:
        name = p.get("name")
        if not name:
            continue
        if p.get("required"):
            args_example[name] = {"$param": name}
        if p.get("default") is not None:
            defaults[name] = p["default"]
    res["sourceType"] = "wmshare"
    res["exampleQuery"] = {"sourceType": "wmshare", "mode": res.get("mode") or mode, "operation": res.get("operation") or operation, "args": args_example}
    res["exampleDefaultParams"] = defaults
    return res


@router.post("/data/query")
async def query_data(req: DataQueryRequest):
    return await execute_query(req)


@router.post("/data/query/batch")
async def query_data_batch(req: DataBatchRequest):
    results = []
    for item in req.items:
        if req.forceRefresh:
            item.forceRefresh = True
        try:
            env = await execute_query(item)
            results.append({"ok": True, "data": env})
        except DataQueryError as exc:
            results.append({
                "ok": False,
                "error": {"code": exc.code, "message": exc.message, "hint": exc.hint, "retryable": exc.retryable, "status": exc.status_code},
            })
    return results
