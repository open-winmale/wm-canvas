from __future__ import annotations

import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from sqlalchemy import func, select

from app.agent.session_manager import PiSessionManager, set_session_manager
from app.db.models import Card, DataSource, DataSourceProposal


@pytest.fixture()
def auth_api_server():
    received_tokens: list[str] = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            tok = self.headers.get("X-Custom-Auth", "")
            received_tokens.append(tok)
            body = json.dumps({"result": [{"city": "Beijing", "temp": 21}, {"city": "Shanghai", "temp": 25}]}, ensure_ascii=False).encode()
            self.send_response(200 if tok == "user-secret-key-99" else 401)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield srv, received_tokens
    srv.shutdown()
    srv.server_close()


@pytest.fixture()
def proposal_env(client, monkeypatch):
    c, TestingSession = client
    mgr = PiSessionManager(db_session_factory=TestingSession)
    set_session_manager(mgr)
    sent_notes: list[str] = []

    s = mgr.create_session("page-main")
    # 预置一个非空 page 记录满足 save 等逻辑（不需要真实页面存在）
    async def fake_send_message(text, attachment_ids=None):
        sent_notes.append(text)
        s._append_user_item(text)
        return "started"

    monkeypatch.setattr(s, "send_message", fake_send_message)

    yield c, TestingSession, mgr, s, sent_notes

    asyncio.run(mgr.close_all())
    set_session_manager(None)


def test_custom_datasource_proposal_lifecycle(proposal_env, auth_api_server):
    c, TestingSession, mgr, s, sent_notes = proposal_env
    srv, received_tokens = auth_api_server
    port = srv.server_port

    # 1. 无密钥提交提案：生成待审批卡片，提示缺 apiKey
    r = c.post("/api/agent/datasource-proposals", json={
        "target": "custom",
        "name": "城市气温接口",
        "baseUrl": f"http://127.0.0.1:{port}",
        "authType": "template",
        "requiredSecrets": ["apiKey"],
        "security": {"allowPrivateNetwork": True, "allowInsecureHttp": True},
        "endpoints": [{
            "operation": "city_temp",
            "label": "城市温度查询",
            "method": "GET",
            "path": "/weather",
            "requestTemplate": {"headers": {"X-Custom-Auth": "{{secret.apiKey}}"}},
            "responseMapping": {"recordsPath": "result"},
        }],
    }, headers={"X-WmCanvas-Session-Id": s.id})
    assert r.status_code == 201, r.text
    pid = r.json()["proposalId"]
    assert r.json()["missingSecrets"] == ["apiKey"]
    assert "user-secret-key-99" not in r.text

    cards = [it for it in s.items if it.get("role") == "proposal"]
    assert len(cards) == 1 and cards[0]["proposal"]["status"] == "pending"

    # 2. 缺密钥时点击允许 → 400 拒绝，不写正式白名单表
    db = TestingSession()
    count_before = db.scalar(select(func.count(DataSource.id)))
    db.close()

    r_no_key = c.post(f"/api/agent/datasource-proposals/{pid}/decision", json={"decision": "approve", "inlineSecrets": {}})
    assert r_no_key.status_code == 400 and r_no_key.json()["detail"]["code"] == "PROPOSAL_SECRETS_MISSING"

    # 3. 用户在卡片密码框输入密钥点击允许 → 写入正式表、清空暂存密文、自动唤醒 Agent
    r_ok = c.post(f"/api/agent/datasource-proposals/{pid}/decision", json={
        "decision": "approve",
        "inlineSecrets": {"apiKey": "user-secret-key-99"},
    })
    assert r_ok.status_code == 200, r_ok.text
    assert r_ok.json()["status"] == "approved"
    applied_source_id = r_ok.json()["appliedSourceId"]
    assert applied_source_id

    asyncio.run(asyncio.sleep(0.1))
    assert any("已正式加入白名单" in msg and applied_source_id in msg for msg in sent_notes), f"未收到自动唤醒消息: {sent_notes}"

    db = TestingSession()
    src_row = db.get(DataSource, applied_source_id)
    assert src_row is not None and src_row.origin == "agent" and src_row.enabled
    assert "user-secret-key-99" not in (src_row.secret_encrypted or "")
    prop_row = db.get(DataSourceProposal, pid)
    assert prop_row.status == "approved" and prop_row.secret_encrypted == ""
    draft_text = json.dumps(prop_row.draft_json, ensure_ascii=False)
    assert "user-secret-key-99" not in draft_text
    db.close()

    # 卡片状态已变为 approved，且密钥值不出现在卡片快照文本里
    latest_cards = [it for it in s.items if it.get("role") == "proposal"]
    assert latest_cards[-1]["proposal"]["status"] == "approved"
    assert "user-secret-key-99" not in json.dumps(latest_cards[-1], ensure_ascii=False)

    # 4. 正式绑定查询真实拉数：密钥通过鉴权模板正确发给上游
    qr = c.post("/api/data/query", json={"query": {"sourceType": "http", "sourceId": applied_source_id, "operation": "city_temp", "args": {}}})
    assert qr.status_code == 200, qr.text
    env = qr.json()
    assert env["shape"] == "table" and len(env["rows"]) == 2 and env["rows"][0]["city"] == "Beijing"
    assert received_tokens[-1] == "user-secret-key-99"

    # 5. 幂等双击 approve 不会重复建源
    c.post(f"/api/agent/datasource-proposals/{pid}/decision", json={"decision": "approve", "inlineSecrets": {"apiKey": "user-secret-key-99"}})
    db = TestingSession()
    assert db.scalar(select(func.count(DataSource.id))) == count_before + 1
    db.close()


def test_supplement_creates_new_card_and_supersedes_old(proposal_env):
    c, TestingSession, mgr, s, sent_notes = proposal_env

    r1 = c.post("/api/agent/datasource-proposals", json={
        "target": "custom",
        "name": "两步填密钥源",
        "baseUrl": "https://api.example.com",
        "authType": "template",
        "requiredSecrets": ["username", "apiKey"],
        "endpoints": [{
            "operation": "read1", "label": "读取一", "method": "GET", "path": "/read",
            "requestTemplate": {"headers": {"X-User": "{{secret.username}}", "X-Key": "{{secret.apiKey}}"}},
        }],
    }, headers={"X-WmCanvas-Session-Id": s.id}).json()
    pid = r1["proposalId"]

    # AI 模拟帮用户填入 username（用户随后还要再发 apiKey）
    r_sup = c.post(f"/api/agent/datasource-proposals/{pid}/supplement", json={"secret": {"username": "alice"}})
    assert r_sup.status_code == 200, r_sup.text
    assert r_sup.json()["version"] == 2
    assert r_sup.json()["missingSecrets"] == ["apiKey"]  # username 已补不再缺，其余保留

    prop_items = [it for it in s.items if it.get("role") == "proposal"]
    assert len(prop_items) == 2
    assert prop_items[0]["proposal"]["status"] == "superseded"
    assert prop_items[1]["proposal"]["status"] == "pending" and prop_items[1]["proposal"]["version"] == 2

    # 点击「发给 AI 帮我填」生成的引导文本包含提案 ID 与缺失密钥名
    from app.services.agent_proposal_service import public_proposal_dict

    db = TestingSession()
    snap = public_proposal_dict(db.get(DataSourceProposal, pid))
    db.close()
    assert snap["id"] == pid and snap["missingSecrets"] == ["apiKey"]


def test_reject_proposal_not_persisted_and_notifies_agent(proposal_env):
    c, TestingSession, mgr, s, sent_notes = proposal_env
    r = c.post("/api/agent/datasource-proposals", json={
        "target": "custom", "name": "不想接入的源", "baseUrl": "https://example.org", "endpoints": [],
    }, headers={"X-WmCanvas-Session-Id": s.id}).json()
    pid = r["proposalId"]

    db = TestingSession()
    cnt_before = db.scalar(select(func.count(DataSource.id)))
    db.close()

    rj = c.post(f"/api/agent/datasource-proposals/{pid}/decision", json={"decision": "reject", "note": "暂时不需要"})
    assert rj.status_code == 200 and rj.json()["status"] == "rejected"

    asyncio.run(asyncio.sleep(0.1))
    assert any("拒绝了" in msg and "暂时不需要" in msg for msg in sent_notes)

    db = TestingSession()
    assert db.scalar(select(func.count(DataSource.id))) == cnt_before
    assert db.get(DataSourceProposal, pid).secret_encrypted == ""
    db.close()


def test_wmshare_builtin_proposal_approves_via_settings_service(proposal_env, monkeypatch):
    c, _, _, s, sent_notes = proposal_env
    from app.services import settings_service
    from app.services.datasources import wmshare_adapter

    monkeypatch.setattr(settings_service, "get_settings_snapshot", lambda overrides=None: {"base_url": "https://api.winmale.com", "client_id": "", "client_secret": "", "market": "cn"})
    monkeypatch.setattr(settings_service, "clear_client_cache", lambda: None, raising=False)
    monkeypatch.setattr(settings_service, "clear_data_cache", lambda: None, raising=False)
    monkeypatch.setattr(wmshare_adapter, "clear_client_cache", lambda: None, raising=False)
    written_env: list[dict] = []
    monkeypatch.setattr(settings_service, "update_env_file", lambda updates: written_env.append(updates))
    monkeypatch.setattr(wmshare_adapter, "test_connection", lambda overrides=None: {"ok": True, "message": "连接成功（模拟）", "latencyMs": 15, "sample": {"close": 100}})

    r = c.post("/api/agent/datasource-proposals", json={
        "target": "wmshare_builtin",
        "name": "Wmshare 行情数据源",
        "requiredSecrets": ["clientId", "apiKey"],
    }, headers={"X-WmCanvas-Session-Id": s.id}).json()
    pid = r["proposalId"]

    r_dec = c.post(f"/api/agent/datasource-proposals/{pid}/decision", json={
        "decision": "approve",
        "inlineSecrets": {"clientId": "wm_open_user_test", "apiKey": "sk-wm-user-test-key"},
    })
    assert r_dec.status_code == 200, r_dec.text
    assert r_dec.json()["status"] == "approved"
    assert written_env and written_env[-1]["WMSHARE_CLIENT_ID"] == "wm_open_user_test" and written_env[-1]["WMSHARE_CLIENT_SECRET"] == "sk-wm-user-test-key"

    asyncio.run(asyncio.sleep(0.1))
    assert any("wmshare" in msg and "已保存成功" in msg for msg in sent_notes)


def test_agent_tools_do_not_expose_decision_capability():
    ts_path = Path(__file__).resolve().parents[2] / "agent-runtime" / "extensions" / "datasource-proposal-tools.ts"
    content = ts_path.read_text(encoding="utf-8")
    assert "/decision" not in content
    assert "decision" not in [line.split('"')[1] if '"' in line else "" for line in content.splitlines() if "pi.registerTool" in line or "name:" in line]
    for expected in ("probe_http_sample", "propose_datasource", "supplement_datasource_proposal", "list_data_sources"):
        assert expected in content

    from app.agent.pi_runtime import build_pi_args

    args = build_pi_args({"slug": "p", "modelId": "m"})
    assert any("datasource-proposal-tools.ts" in a for a in args)
