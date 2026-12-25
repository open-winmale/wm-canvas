from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_fernet
from app.db.models import DataSource
from app.db.session import get_db
from app.schemas.domain import DataBatchRequest, DataQueryRequest, DataSourceCreate, DataSourceTest, DataSourceUpdate
from app.services.data_service import clear_data_cache, execute_query
from app.services.datasources.base import DataQueryError
from app.services.datasources.http_static_adapters import execute_http, execute_static
from app.services.datasources.wmshare_adapter import get_operation_contract, search_catalog
from app.services.transforms import build_envelope

router = APIRouter(prefix="/api", tags=["datasources"])


def ds_to_dict(row: DataSource) -> dict:
    has_secret = bool(row.secret_encrypted)
    secret_hint = ""
    if has_secret:
        try:
            s = json.loads(get_fernet().decrypt(row.secret_encrypted.encode()).decode())
            if s.get("token"):
                tok = str(s["token"])
                secret_hint = f"••••{tok[-4:]}" if len(tok) >= 4 else "••••"
            elif s.get("headers"):
                secret_hint = "已配置自定义鉴权 Header"
        except Exception:
            pass
    return {
        "id": row.id,
        "type": row.type,
        "name": row.name,
        "config": row.config_json or {},
        "hasSecret": has_secret,
        "secretPreview": secret_hint,
        "createdAt": row.created_at,
        "updatedAt": row.updated_at,
    }


@router.get("/datasources")
def list_datasources(db: Session = Depends(get_db)):
    rows = list(db.scalars(select(DataSource).order_by(DataSource.created_at)).all())
    return [ds_to_dict(r) for r in rows]


@router.post("/datasources", status_code=201)
def create_datasource(payload: DataSourceCreate, db: Session = Depends(get_db)):
    row = DataSource(
        type=payload.type,
        name=payload.name,
        config_json=payload.config,
        secret_encrypted=get_fernet().encrypt(json.dumps(payload.secret).encode()).decode() if payload.secret else "",
    )
    db.add(row)
    db.commit()
    clear_data_cache()
    return ds_to_dict(row)


@router.patch("/datasources/{ds_id}")
def update_datasource(ds_id: str, payload: DataSourceUpdate, db: Session = Depends(get_db)):
    row = db.get(DataSource, ds_id)
    if row is None:
        raise HTTPException(status_code=404, detail={"code": "DS_NOT_FOUND", "message": "数据源不存在"})
    if payload.name is not None:
        row.name = payload.name
    if payload.config is not None:
        row.config_json = payload.config
    if payload.secret is not None:
        row.secret_encrypted = get_fernet().encrypt(json.dumps(payload.secret).encode()).decode() if payload.secret else ""
    db.commit()
    clear_data_cache()
    return ds_to_dict(row)


@router.delete("/datasources/{ds_id}")
def delete_datasource(ds_id: str, db: Session = Depends(get_db)):
    row = db.get(DataSource, ds_id)
    if row is None:
        raise HTTPException(status_code=404, detail={"code": "DS_NOT_FOUND", "message": "数据源不存在"})
    db.delete(row)
    db.commit()
    clear_data_cache()
    return {"ok": True}


@router.post("/datasources/test")
def test_datasource(payload: DataSourceTest, db: Session = Depends(get_db)):
    cfg = payload.config
    secret = payload.secret or {}
    try:
        if (payload.type or cfg.get("kind")) == "static":
            val, _ = execute_static(cfg, {})
        else:
            val, _ = execute_http(cfg, secret, {})
        shape = "table" if isinstance(val, list) else ("object" if isinstance(val, dict) else "scalar")
        env = build_envelope(val, shape, {"sourceType": payload.type or "http", "operation": "test"})
        return {"ok": True, "message": "数据源连接成功", "preview": env}
    except DataQueryError as exc:
        return {"ok": False, "message": exc.message, "hint": exc.hint}


@router.get("/data/catalog")
def data_catalog(q: str = "", limit: int = 40, mode: str = "all"):
    return search_catalog(q, limit=min(max(1, limit), 100), mode=mode)


@router.get("/data/contract")
def data_contract(operation: str, mode: str = "api"):
    try:
        return get_operation_contract(operation, mode=mode)
    except DataQueryError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message, "hint": exc.hint}) from exc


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
