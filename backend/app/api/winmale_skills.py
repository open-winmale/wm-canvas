from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.db.session import get_db
from app.services import winmale_bridge as bridge
from app.services import winmale_skill_service as svc
from app.services.datasources.base import DataQueryError

router = APIRouter(prefix="/api/agent/winmale-skills", tags=["winmale-skills"])


def _http_err(exc: Exception) -> HTTPException:
    if isinstance(exc, DataQueryError):
        return HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message, "hint": exc.hint, "retryable": exc.retryable})
    if isinstance(exc, LookupError):
        return HTTPException(status_code=404, detail={"code": "WINMALE_GUIDE_NOT_FOUND", "message": str(exc)})
    if isinstance(exc, PermissionError):
        return HTTPException(status_code=403, detail={"code": "WINMALE_DISABLED", "message": str(exc)})
    return HTTPException(status_code=400, detail={"code": "WINMALE_INVALID", "message": str(exc)})


@router.get("/status")
def get_status(db: Session = Depends(get_db)):
    return svc.public_status(db)


@router.post("/runtime/guide")
async def runtime_guide(payload: dict, db: Session = Depends(get_db)):
    try:
        skill_id = str(payload.get("skillId") or "").strip()
        resource_path = str(payload.get("resourcePath") or "").strip()
        if not skill_id:
            raise ValueError("skillId 不能为空")
        await run_in_threadpool(svc.assert_master_enabled, db)
        return await run_in_threadpool(svc.get_skill_guide, skill_id, resource_path)
    except Exception as exc:
        raise _http_err(exc) from exc


@router.post("/runtime/run")
async def runtime_run(payload: dict, db: Session = Depends(get_db)):
    try:
        args = payload.get("args") if isinstance(payload.get("args"), dict) else {}
        symbol = str(payload.get("symbol") or "").strip()
        market = str(payload.get("market") or "").strip()
        skill_id = str(payload.get("skillId") or "").strip()
        result = await run_in_threadpool(svc.run_skill_guarded, db, skill_id, args, symbol, market)
        return {"data": result}
    except Exception as exc:
        raise _http_err(exc) from exc


@router.post("/runtime/discover")
async def runtime_discover(payload: dict, db: Session = Depends(get_db)):
    try:
        await run_in_threadpool(svc.assert_master_enabled, db)
        q = str(payload.get("q") or "").strip()
        if not q:
            raise ValueError("搜索关键词 q 不能为空")
        domains = payload.get("domains") if isinstance(payload.get("domains"), list) else None
        market = str(payload.get("market") or "").strip()
        limit = int(payload.get("limit") or 10)
        result = await run_in_threadpool(bridge.run_discover, q, domains, market, limit)
        return {"data": result}
    except Exception as exc:
        raise _http_err(exc) from exc


@router.post("/runtime/xs-eval")
async def runtime_xs_eval(payload: dict, db: Session = Depends(get_db)):
    try:
        await run_in_threadpool(svc.assert_master_enabled, db)
        code = str(payload.get("code") or "").strip()
        if not code:
            raise ValueError("XS 代码 code 不能为空")
        symbol = str(payload.get("symbol") or "").strip()
        market = str(payload.get("market") or "").strip()
        result = await run_in_threadpool(bridge.run_xs_eval, code, symbol, market)
        return {"data": result}
    except Exception as exc:
        raise _http_err(exc) from exc
