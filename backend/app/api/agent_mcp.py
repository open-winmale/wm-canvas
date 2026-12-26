from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.agent.session_manager import get_session_manager
from app.db.session import get_db
from app.services import agent_mcp_service as svc

router = APIRouter(prefix="/api/agent/mcp-servers", tags=["agent-mcp"])


class McpServerCreatePayload(BaseModel):
    name: str
    transport: str = "stdio"
    command: str = ""
    args: list[str] = Field(default_factory=list)
    cwd: str = ""
    url: str = ""
    env: dict = Field(default_factory=dict)
    headers: dict = Field(default_factory=dict)
    secretEnv: dict | None = None
    secretHeaders: dict | None = None
    clearSecretEnv: bool = False
    clearSecretHeaders: bool = False
    enabled: bool = True
    exposure: str = "direct"
    timeoutSec: int = 60
    allowInsecureHttp: bool = False
    description: str = ""


class McpServerUpdatePayload(BaseModel):
    name: str | None = None
    transport: str | None = None
    command: str | None = None
    args: list[str] | None = None
    cwd: str | None = None
    url: str | None = None
    env: dict | None = None
    headers: dict | None = None
    secretEnv: dict | None = None
    secretHeaders: dict | None = None
    clearSecretEnv: bool = False
    clearSecretHeaders: bool = False
    enabled: bool | None = None
    exposure: str | None = None
    timeoutSec: int | None = None
    allowInsecureHttp: bool | None = None
    description: str | None = None


class McpImportPayload(BaseModel):
    configJson: str | dict
    overwrite: bool = False


@router.get("")
def list_mcp_servers(db: Session = Depends(get_db)):
    return svc.list_servers(db)


@router.get("/runtime-config")
def runtime_config(db: Session = Depends(get_db)):
    return svc.runtime_servers_payload(db)


@router.post("", status_code=201)
async def create_mcp_server(payload: McpServerCreatePayload, db: Session = Depends(get_db)):
    try:
        result = svc.create_server(db, payload.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "MCP_SERVER_INVALID", "message": str(exc)}) from exc
    await get_session_manager().on_config_changed()
    return result


@router.patch("/{server_id}")
async def update_mcp_server(server_id: str, payload: McpServerUpdatePayload, db: Session = Depends(get_db)):
    fields = {k: v for k, v in payload.model_dump().items() if v is not None or k in ("secretEnv", "secretHeaders")}
    try:
        result = svc.update_server(db, server_id, fields)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "MCP_SERVER_INVALID", "message": str(exc)}) from exc
    if result is None:
        raise HTTPException(status_code=404, detail={"code": "MCP_SERVER_NOT_FOUND", "message": "MCP 服务不存在"})
    await get_session_manager().on_config_changed()
    return result


@router.delete("/{server_id}")
async def remove_mcp_server(server_id: str, db: Session = Depends(get_db)):
    ok = svc.delete_server(db, server_id)
    if not ok:
        raise HTTPException(status_code=404, detail={"code": "MCP_SERVER_NOT_FOUND", "message": "MCP 服务不存在"})
    await get_session_manager().on_config_changed()
    return {"ok": True}


@router.post("/test")
async def test_mcp_server(payload: dict, db: Session = Depends(get_db)):
    return await svc.test_connection(db, payload)


@router.post("/import", status_code=201)
async def import_mcp_servers(payload: McpImportPayload, db: Session = Depends(get_db)):
    try:
        result = svc.import_mcp_json(db, payload.configJson, overwrite=payload.overwrite)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "MCP_IMPORT_INVALID", "message": str(exc)}) from exc
    await get_session_manager().on_config_changed()
    return {"imported": result}
