from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from app.agent import pi_runtime
from app.agent.session_manager import PiSessionManager, set_session_manager
from app.services import agent_config


@pytest.fixture()
def agent_setup(tmp_path, monkeypatch, client):
    c, TestingSession = client
    pi_agent_dir = tmp_path / "pi-agent"
    monkeypatch.setenv("WMCANVAS_PI_AGENT_DIR", str(pi_agent_dir))
    monkeypatch.setenv("WMCANVAS_PI_SESSION_DIR", str(tmp_path / "sessions"))
    mgr = PiSessionManager(db_session_factory=TestingSession)
    set_session_manager(mgr)
    yield c, TestingSession, pi_agent_dir
    asyncio.run(mgr.close_all())
    set_session_manager(None)


def _provider_payload(name="测试商A", key="sk-secret-key-123456", model_id="model-alpha"):
    return {
        "name": name,
        "baseUrl": "http://127.0.0.1:59999/v1",
        "api": "openai-completions",
        "apiKey": key,
        "models": [{"id": model_id}],
        "activate": True,
    }


def test_provider_crud_defaults_and_key_security(agent_setup):
    c, _, pi_agent_dir = agent_setup

    initial = c.get("/api/settings/agent").json()
    assert initial["providers"] == []
    assert initial["defaultContextWindow"] == 1000000
    assert initial["defaultMaxTokens"] == 128000

    r = c.post("/api/settings/agent/providers", json=_provider_payload())
    assert r.status_code == 201, r.text
    created = r.json()
    pid = created["id"]
    slug = created["slug"]
    assert created["models"][0]["contextWindow"] == 1000000
    assert created["models"][0]["maxTokens"] == 128000
    assert created["hasKey"] is True
    assert created["keyPreview"].endswith("3456")
    assert "sk-secret-key-123456" not in r.text
    assert created["isActive"] is True

    models_file = pi_agent_dir / "models.json"
    data = json.loads(models_file.read_text(encoding="utf-8"))
    prov = data["providers"][slug]
    assert prov["models"][0]["contextWindow"] == 1000000
    assert prov["models"][0]["maxTokens"] == 128000
    assert prov["apiKey"].startswith("$WMCANVAS_KEY_")
    assert "sk-secret-key-123456" not in models_file.read_text(encoding="utf-8")

    # 留空 apiKey 更新时保留原密钥
    r2 = c.patch(f"/api/settings/agent/providers/{pid}", json={"baseUrl": "http://127.0.0.1:59998/v1"})
    assert r2.status_code == 200
    assert r2.json()["hasKey"] is True and r2.json()["keyPreview"] == created["keyPreview"]
    assert r2.json()["baseUrl"] == "http://127.0.0.1:59998/v1"

    # 显式传空字符串清除密钥
    r3 = c.patch(f"/api/settings/agent/providers/{pid}", json={"apiKey": ""})
    assert r3.json()["hasKey"] is False

    # 非法 URL 与非法模型范围被拒绝
    assert c.post("/api/settings/agent/providers", json={**_provider_payload("坏地址"), "baseUrl": "not-a-url"}).status_code == 422
    bad_model = {**_provider_payload("坏参数"), "models": [{"id": "m", "contextWindow": 10, "maxTokens": 10}]}
    assert c.post("/api/settings/agent/providers", json=bad_model).status_code == 422

    # 激活校验与删除回退
    assert c.put("/api/settings/agent/active", json={"providerId": pid, "model": "not-exist"}).status_code == 400
    ok = c.put("/api/settings/agent/active", json={"providerId": pid, "model": "model-alpha"})
    assert ok.status_code == 200 and ok.json()["activeModel"] == "model-alpha"

    assert c.delete(f"/api/settings/agent/providers/{pid}").status_code == 200
    after = c.get("/api/settings/agent").json()
    assert after["activeProviderId"] == "" and after["activeModel"] == ""


def test_provider_connection_test_redacts_key(agent_setup, monkeypatch):
    c, _, _ = agent_setup
    secret = "sk-super-secret-777888"

    class FakeResp:
        def __init__(self, status, body):
            self.status_code = status
            self._body = body
            self.text = json.dumps(body) if isinstance(body, (dict, list)) else str(body)

        def json(self):
            if isinstance(self._body, (dict, list)):
                return self._body
            raise ValueError("not json")

    class FakeClient:
        mode = "ok"

        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, *args, **kwargs):
            if FakeClient.mode == "timeout":
                raise httpx.ReadTimeout("timed out")
            if FakeClient.mode == "401":
                return FakeResp(401, {"error": {"message": f"invalid token: {secret}"}})
            return FakeResp(200, {"choices": [{"message": {"content": "pong"}}]})

    monkeypatch.setattr("app.services.agent_config.httpx.AsyncClient", FakeClient)

    req = {"baseUrl": "https://api.example.com/v1", "api": "openai-completions", "apiKey": secret, "model": "test-model"}

    res_ok = c.post("/api/settings/agent/providers/test", json=req).json()
    assert res_ok["ok"] is True and "latencyMs" in res_ok

    FakeClient.mode = "401"
    res_401 = c.post("/api/settings/agent/providers/test", json=req).json()
    assert res_401["ok"] is False
    assert secret not in res_401["message"] and "***" in res_401["message"]

    FakeClient.mode = "timeout"
    res_to = c.post("/api/settings/agent/providers/test", json=req).json()
    assert res_to["ok"] is False and "超时" in res_to["message"]


def test_pi_runtime_resolution(monkeypatch):
    cmd, mode, err = pi_runtime.resolve_pi_command()
    assert mode == "bundled" and err is None
    assert cmd and len(cmd) == 2 and cmd[0].lower().endswith(("node", "node.exe"))
