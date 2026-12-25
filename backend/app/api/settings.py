from __future__ import annotations

from fastapi import APIRouter, HTTPException

from app.schemas.domain import WmSettingsUpdate
from app.services.datasources.base import DataQueryError
from app.services.settings_service import public_wmshare_settings, save_wmshare_settings, test_wmshare_settings

router = APIRouter(prefix="/api/settings", tags=["settings"])


@router.get("/wmshare")
def get_wmshare():
    return public_wmshare_settings()


@router.put("/wmshare")
async def put_wmshare(payload: WmSettingsUpdate):
    try:
        return await save_wmshare_settings(payload)
    except DataQueryError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message, "hint": exc.hint}) from exc


@router.post("/wmshare/test")
async def post_wmshare_test(payload: WmSettingsUpdate | None = None):
    return await test_wmshare_settings(payload)
