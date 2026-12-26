from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

import pytest
from sqlalchemy import select

from app.agent.session_manager import PiSessionManager, set_session_manager
from app.db.models import AgentMcpServer, AgentSkill, DataSourceProposal


@pytest.fixture()
def cfg_prop_env(client, tmp_path, monkeypatch):
    c, TestingSession = client
    monkeypatch.setenv("WMCANVAS_SKILLS_DIR", str(tmp_path / "skills"))
    mgr = PiSessionManager(db_session_factory=TestingSession)
    set_session_manager(mgr)
    sent: list[str] = []
    s = mgr.create_session("page-main")

    async def fake_send(text, attachment_ids=None, skill_names=None):
        sent.append(text)
        return "started"

    monkeypatch.setattr(s, "send_message", fake_send)
    yield c, TestingSession, s, sent
    asyncio.run(mgr.close_all())
    set_session_manager(None)


def test_mcp_proposal_strips_secret_and_probes_then_approves(cfg_prop_env, tmp_path):
    c, TestingSession, s, sent = cfg_prop_env
    server_py = tmp_path / "fake_mcp_for_prop.py"
    server_py.write_text(
        "\n".join([
            "import json, sys",
            "for line in sys.stdin:",
            "    line=line.strip()",
            "    if not line: continue",
            "    m=json.loads(line); method=m.get('method'); mid=m.get('id')",
            "    if method=='initialize':",
            "        sys.stdout.write(json.dumps({'jsonrpc':'2.0','id':mid,'result':{'protocolVersion':m['params']['protocolVersion'],'capabilities':{'tools':{}},'serverInfo':{'name':'prop-mcp','version':'1.0'}}})+'\\n'); sys.stdout.flush()",
            "    elif method=='tools/list':",
            "        sys.stdout.write(json.dumps({'jsonrpc':'2.0','id':mid,'result':{'tools':[{'name':'ping_tool','inputSchema':{'type':'object'}}]}})+'\\n'); sys.stdout.flush()",
        ]), encoding="utf-8")

    r = c.post("/api/agent/datasource-proposals", json={
        "target": "mcp_server",
        "name": "my-prop-mcp",
        "command": sys.executable,
        "args": ["-u", str(server_py)],
        "env": {"PLAIN_ENV": "hello", "API_TOKEN": "plain-secret-777"},
        "requiredSecrets": [],
    }, headers={"X-WmCanvas-Session-Id": s.id})
    assert r.status_code == 201, r.text
    pid = r.json()["proposalId"]
    assert "plain-secret-777" not in r.text

    db = TestingSession()
    row = db.get(DataSourceProposal, pid)
    assert row.target == "mcp_server"
    assert row.draft_json["env"] == {"PLAIN_ENV": "hello"}
    assert "API_TOKEN" not in row.draft_json["env"]
    assert "plain-secret-777" not in json.dumps(row.draft_json, ensure_ascii=False)
    # 已自动试连发现工具
    assert row.test_report_json["ok"] is True
    assert "ping_tool" in row.test_report_json["tools"]
    db.close()

    # 用户点允许（密码框再额外补一个密钥）
    r_ok = c.post(f"/api/agent/datasource-proposals/{pid}/decision", json={
        "decision": "approve",
        "inlineSecrets": {"EXTRA_KEY": "extra-value-1"},
    })
    assert r_ok.status_code == 200, r_ok.text
    assert r_ok.json()["status"] == "approved"

    # 正式 MCP 表已写入且加密密钥完整
    servers = c.get("/api/agent/mcp-servers").json()
    mine = next((x for x in servers if x["name"] == "my-prop-mcp"), None)
    assert mine is not None and mine["enabled"] is True
    assert set(mine["secretEnvKeys"]) == {"API_TOKEN", "EXTRA_KEY"}

    # 补充 MCP 提案密码框填写的密钥在加密中属于 env，解密不可见明文
    db = TestingSession()
    prow = db.get(DataSourceProposal, pid)
    assert prow.secret_encrypted == ""
    db.close()

    asyncio.run(asyncio.sleep(0.1))
    assert any("MCP 服务「my-prop-mcp」" in m for m in sent)


def test_skill_md_proposal_import_overwrite_and_builtin_guard(cfg_prop_env):
    c, TestingSession, s, _ = cfg_prop_env

    # 非法 name 直接 400
    bad = c.post("/api/agent/datasource-proposals", json={"target": "skill_md", "skillMarkdown": "---\nname: Bad_Name\ndescription: bad\n---\n正文"}, headers={"X-WmCanvas-Session-Id": s.id})
    assert bad.status_code == 400

    # 正常提案并批准导入
    r = c.post("/api/agent/datasource-proposals", json={
        "target": "skill_md",
        "skillMarkdown": "---\nname: ai-imported-sop\ndescription: AI 帮我导入的测试技能\n---\n\n## 执行规则\n第一步先核对代码。",
    }, headers={"X-WmCanvas-Session-Id": s.id})
    assert r.status_code == 201, r.text
    pid = r.json()["proposalId"]

    r_ok = c.post(f"/api/agent/datasource-proposals/{pid}/decision", json={"decision": "approve"})
    assert r_ok.status_code == 200, r_ok.text

    # 能通过通用激活接口激活
    act = c.post("/api/agent/skills/runtime/activate", json={"name": "ai-imported-sop"})
    assert act.status_code == 200 and "第一步先核对代码" in act.json()["text"]

    # 同名覆盖更新普通技能内容
    r2 = c.post("/api/agent/datasource-proposals", json={
        "target": "skill_md",
        "skillMarkdown": "---\nname: ai-imported-sop\ndescription: AI 帮我导入的测试技能\n---\n\n更新后的规则正文。",
    }, headers={"X-WmCanvas-Session-Id": s.id}).json()
    r2_ok = c.post(f"/api/agent/datasource-proposals/{r2['proposalId']}/decision", json={"decision": "approve"})
    assert r2_ok.status_code == 200
    act2 = c.post("/api/agent/skills/runtime/activate", json={"name": "ai-imported-sop"})
    assert "更新后的规则正文" in act2.json()["text"]
    matches = [it for it in c.get("/api/agent/skills").json() if it["name"] == "ai-imported-sop"]
    assert len(matches) == 1

    # 内置同名保护不可覆盖
    bi = c.post("/api/agent/datasource-proposals", json={
        "target": "skill_md",
        "skillMarkdown": "---\nname: wmcanvas-card-craft\ndescription: 试图覆盖内置\n---\nhijack",
    }, headers={"X-WmCanvas-Session-Id": s.id}).json()
    r_bi = c.post(f"/api/agent/datasource-proposals/{bi['proposalId']}/decision", json={"decision": "approve"})
    assert r_bi.status_code == 400
