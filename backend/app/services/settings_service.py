from __future__ import annotations

from starlette.concurrency import run_in_threadpool

from app.config import update_env_file
from app.services.data_service import clear_data_cache
from app.services.datasources.wmshare_adapter import (
    clear_client_cache,
    get_connection_status,
    get_settings_snapshot,
    test_connection,
)


def public_wmshare_settings() -> dict:
    snap = get_settings_snapshot()
    status = get_connection_status()
    cid = snap["client_id"]
    secret = snap["client_secret"]
    cid_display = f"{cid[:10]}•••{cid[-4:]}" if len(cid) > 16 else ("已配置" if cid else "")
    secret_preview = f"••••••••{secret[-4:]}" if secret else ""
    return {
        "baseUrl": snap["base_url"],
        "clientId": cid,
        "clientIdPreview": cid_display,
        "hasApiKey": bool(secret),
        "apiKeyPreview": secret_preview,
        "defaultMarket": snap["market"],
        "authMode": status["authMode"],
        "sdkVersion": status["sdkVersion"],
        "envPath": ".env",
    }


async def save_wmshare_settings(payload) -> dict:
    cur = get_settings_snapshot()
    new_base = (payload.baseUrl or cur["base_url"]).strip()
    new_cid = (payload.clientId or "").strip()
    new_key = (payload.apiKey or "").strip() or cur["client_secret"]
    new_market = payload.defaultMarket or cur["market"] or "cn"

    if bool(new_cid) != bool(new_key):
        from app.services.datasources.base import DataQueryError

        raise DataQueryError(
            "Client ID 与 API Key 需要同时填写（或同时留空使用匿名公共池）",
            status_code=400,
            code="credential_pair_required",
            hint="可在 https://open.winmale.com/sdk-api 免费申请 Client ID 与 API Key，两个值需一起填入；若暂无凭证请留空使用匿名公共池。",
        )

    update_env_file({
        "WMSHARE_BASE_URL": new_base,
        "WMSHARE_CLIENT_ID": new_cid,
        "WMSHARE_CLIENT_SECRET": new_key,
        "WMSHARE_DEFAULT_MARKET": new_market,
    })
    clear_client_cache()
    clear_data_cache()
    return public_wmshare_settings()


async def test_wmshare_settings(payload) -> dict:
    overrides = None
    if payload is not None:
        cur = get_settings_snapshot()
        key = (payload.apiKey or "").strip() or cur["client_secret"]
        overrides = {
            "baseUrl": (payload.baseUrl or cur["base_url"]).strip(),
            "clientId": (payload.clientId or "").strip(),
            "apiKey": key,
            "defaultMarket": payload.defaultMarket or cur["market"],
        }
    return await run_in_threadpool(test_connection, overrides)
