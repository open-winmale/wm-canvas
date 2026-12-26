from __future__ import annotations

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import AgentSkill
from app.db.session import get_db
from app.services import agent_skills_service as svc

router = APIRouter(prefix="/api/agent/skills", tags=["agent-skills"])


class SkillCreatePayload(BaseModel):
    name: str = ""
    description: str = ""
    content: str


class SkillEnabledPayload(BaseModel):
    enabled: bool


class SkillActivatePayload(BaseModel):
    name: str


class SkillResourcePayload(BaseModel):
    name: str
    path: str


@router.get("")
def list_skills(db: Session = Depends(get_db)):
    return svc.list_skills(db)


@router.get("/runtime/catalog")
def runtime_catalog(db: Session = Depends(get_db)):
    return {"skills": svc.runtime_catalog(db)}


@router.post("/runtime/activate")
def runtime_activate(payload: SkillActivatePayload, db: Session = Depends(get_db)):
    try:
        return svc.activate_skill_for_runtime(db, payload.name)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail={"code": "SKILL_NOT_FOUND", "message": str(exc)}) from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail={"code": "SKILL_DISABLED", "message": str(exc)}) from exc


@router.post("/runtime/resource")
def runtime_resource(payload: SkillResourcePayload, db: Session = Depends(get_db)):
    row = db.scalar(select(AgentSkill).where(AgentSkill.name == payload.name.strip()))
    if row is None or not row.enabled:
        raise HTTPException(status_code=404, detail={"code": "SKILL_NOT_FOUND", "message": f"技能 {payload.name} 不存在或未启用"})
    try:
        content = svc.read_resource_file(svc.skill_root_for(row), payload.path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "SKILL_RESOURCE_INVALID", "message": str(exc)}) from exc
    return {"name": row.name, "path": payload.path, "content": content}


@router.post("/import", status_code=201)
async def import_skill(
    file: UploadFile = File(...),
    overwrite: bool = Query(False),
    db: Session = Depends(get_db),
):
    data = await file.read(svc.MAX_ZIP_BYTES + 1)
    try:
        return svc.import_skill_zip(db, data, overwrite=overwrite)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "SKILL_IMPORT_INVALID", "message": str(exc)}) from exc


@router.post("", status_code=201)
def create_skill(payload: SkillCreatePayload, db: Session = Depends(get_db)):
    try:
        return svc.create_custom_skill(db, payload.name, payload.description, payload.content)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "SKILL_CREATE_INVALID", "message": str(exc)}) from exc


@router.get("/{skill_id}")
def get_skill(skill_id: str, db: Session = Depends(get_db)):
    row = db.get(AgentSkill, skill_id)
    if row is None:
        raise HTTPException(status_code=404, detail={"code": "SKILL_NOT_FOUND", "message": "技能不存在"})
    try:
        return svc.get_skill_detail(row)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "SKILL_READ_FAILED", "message": str(exc)}) from exc


@router.patch("/{skill_id}")
def patch_skill(skill_id: str, payload: SkillEnabledPayload, db: Session = Depends(get_db)):
    result = svc.set_skill_enabled(db, skill_id, payload.enabled)
    if result is None:
        raise HTTPException(status_code=404, detail={"code": "SKILL_NOT_FOUND", "message": "技能不存在"})
    return result


@router.delete("/{skill_id}")
def remove_skill(skill_id: str, db: Session = Depends(get_db)):
    ok, msg = svc.delete_skill(db, skill_id)
    if not ok:
        status = 404 if msg == "技能不存在" else 400
        raise HTTPException(status_code=status, detail={"code": "SKILL_DELETE_FAILED", "message": msg})
    return {"ok": True}
