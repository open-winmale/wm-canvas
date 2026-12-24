from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.domain import (
    AgentActiveUpdate,
    AgentDefaultsUpdate,
    AgentProviderCreate,
    AgentProviderTestRequest,
    AgentProviderUpdate,
)
from app.services import agent_config as svc

router = APIRouter(prefix="/api/settings/agent", tags=["agent-settings"])


@router.get("")
def get_agent_settings(db: Session = Depends(get_db)):
    return svc.get_public_settings(db)


@router.post("/providers", status_code=201)
async def post_provider(payload: AgentProviderCreate, db: Session = Depends(get_db)):
    try:
        return await svc.create_provider(db, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "AGENT_PROVIDER_INVALID", "message": str(exc)}) from exc


@router.patch("/providers/{provider_id}")
async def patch_provider(provider_id: str, payload: AgentProviderUpdate, db: Session = Depends(get_db)):
    row = await svc.update_provider(db, provider_id, payload)
    if row is None:
        raise HTTPException(status_code=404, detail={"code": "AGENT_PROVIDER_NOT_FOUND", "message": "供应商不存在"})
    return row


@router.delete("/providers/{provider_id}")
async def remove_provider(provider_id: str, db: Session = Depends(get_db)):
    ok = await svc.delete_provider(db, provider_id)
    if not ok:
        raise HTTPException(status_code=404, detail={"code": "AGENT_PROVIDER_NOT_FOUND", "message": "供应商不存在"})
    return {"ok": True}


@router.post("/providers/test")
async def test_provider(payload: AgentProviderTestRequest, db: Session = Depends(get_db)):
    return await svc.test_provider_connection(payload, db)


@router.post("/providers/models")
async def fetch_models(body: dict, db: Session = Depends(get_db)):
    return await svc.list_provider_models(body, db)


@router.put("/active")
async def put_active(payload: AgentActiveUpdate, db: Session = Depends(get_db)):
    try:
        res = await svc.set_active_model(db, payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "AGENT_MODEL_INVALID", "message": str(exc)}) from exc
    if res is None:
        raise HTTPException(status_code=404, detail={"code": "AGENT_PROVIDER_NOT_FOUND", "message": "供应商不存在"})
    return res


@router.put("/defaults")
async def put_defaults(payload: AgentDefaultsUpdate, db: Session = Depends(get_db)):
    return await svc.set_defaults(db, payload)
