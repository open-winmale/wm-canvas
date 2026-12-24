from app.config import update_env_file


def test_env_atomic_update_preserves_unrelated_keys(tmp_path, monkeypatch):
    env_file = tmp_path / ".env"
    env_file.write_text(
        "# local config\nCUSTOM_KEEP=hello\nWMSHARE_BASE_URL=https://api.winmale.com\nWMSHARE_CLIENT_ID=wm_old\nWMSHARE_CLIENT_SECRET=secret_super_sensitive_123\n",
        encoding="utf-8",
    )
    monkeypatch.setattr("app.config.ENV_PATH", env_file)
    for k in ("WMSHARE_BASE_URL", "WMSHARE_CLIENT_ID", "WMSHARE_CLIENT_SECRET"):
        monkeypatch.delenv(k, raising=False)

    r = update_env_file({"WMSHARE_CLIENT_ID": "wm_new_abcdef123456"})
    assert r is None
    text = env_file.read_text(encoding="utf-8")
    assert "# local config" in text and "CUSTOM_KEEP=hello" in text
    assert "WMSHARE_CLIENT_ID=wm_new_abcdef123456" in text
    assert "WMSHARE_CLIENT_SECRET=secret_super_sensitive_123" in text

    # 查询设置接口绝不返回明文 API Key
    import app.db.session as session_mod
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.api.settings import router

    app2 = FastAPI()
    app2.include_router(router)
    c2 = TestClient(app2)
    resp = c2.get("/api/settings/wmshare")
    assert resp.status_code == 200
    assert "secret_super_sensitive_123" not in resp.text
    body = resp.json()
    assert body["hasApiKey"] is True
    assert "apiKeyPreview" in body and body["apiKeyPreview"].endswith("t_123") is False

    # 通过设置接口保存（apiKey 留空保持原密钥），并保留 CUSTOM_KEEP
    put = c2.put("/api/settings/wmshare", json={
        "baseUrl": "https://api.winmale.com",
        "clientId": "wm_new2_abcdef999999",
        "apiKey": "",
        "defaultMarket": "hk",
    })
    assert put.status_code == 200
    text2 = env_file.read_text(encoding="utf-8")
    assert "CUSTOM_KEEP=hello" in text2
    assert "WMSHARE_DEFAULT_MARKET=hk" in text2
    assert "WMSHARE_CLIENT_SECRET=secret_super_sensitive_123" in text2


def test_partial_credentials_rejected_in_service(tmp_path, monkeypatch):
    from app.schemas.domain import WmSettingsUpdate
    from app.services import settings_service
    import asyncio

    env_file = tmp_path / ".env"
    env_file.write_text("WMSHARE_CLIENT_ID=\nWMSHARE_CLIENT_SECRET=\n", encoding="utf-8")
    monkeypatch.setattr("app.config.ENV_PATH", env_file)
    monkeypatch.delenv("WMSHARE_CLIENT_ID", raising=False)
    monkeypatch.delenv("WMSHARE_CLIENT_SECRET", raising=False)

    from app.services.datasources.base import DataQueryError
    with pytest.raises(DataQueryError):
        asyncio.run(settings_service.save_wmshare_settings(WmSettingsUpdate(baseUrl="https://api.winmale.com", clientId="only_id", apiKey=None, defaultMarket="cn")))


import pytest
