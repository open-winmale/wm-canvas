from __future__ import annotations

import asyncio
import json
import shutil
from pathlib import Path

import pytest

from app.agent.session_manager import PiSessionManager, set_session_manager
from app.db.models import Page
from app.schemas.domain import AgentProviderCreate
from app.services import agent_config


@pytest.fixture()
def pi_ctx(tmp_path, monkeypatch, client):
    _, TestingSession = client
    node = shutil.which("node")
    assert node, "node required for fake Pi tests"
    fake_pi = Path(__file__).resolve().parent / "fixtures" / "fake_pi.mjs"
    trace_file = tmp_path / "trace.jsonl"

    monkeypatch.setenv("WMCANVAS_PI_CMD", json.dumps([node, str(fake_pi)]))
    monkeypatch.setenv("WMCANVAS_PI_AGENT_DIR", str(tmp_path / "pi-agent"))
    monkeypatch.setenv("WMCANVAS_PI_SESSION_DIR", str(tmp_path / "sessions"))
    monkeypatch.setenv("FAKE_PI_TRACE", str(trace_file))

    mgr = PiSessionManager(db_session_factory=TestingSession)
    set_session_manager(mgr)

    db = TestingSession()
    page_id = "page-ai-test"
    db.add(Page(id=page_id, name="AI 单测页面"))
    db.commit()
    db.close()

    def read_trace():
        if not trace_file.exists():
            return []
        return [json.loads(l) for l in trace_file.read_text(encoding="utf-8").splitlines() if l.strip()]

    yield TestingSession, mgr, page_id, read_trace

    set_session_manager(None)


async def wait_for(pred, timeout: float = 10.0) -> bool:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while loop.time() < deadline:
        if pred():
            return True
        await asyncio.sleep(0.05)
    return False


def add_provider_sync(TestingSession, name, model_id, base="http://127.0.0.1:59999/v1"):
    async def _do():
        db = TestingSession()
        try:
            return await agent_config.create_provider(
                db,
                AgentProviderCreate(name=name, baseUrl=base, models=[{"id": model_id}], apiKey="sk-fake-runtime-key", activate=True),
            )
        finally:
            db.close()
    return asyncio.run(_do())


def test_session_stream_tools_and_env_security(pi_ctx):
    TestingSession, mgr, page_id, read_trace = pi_ctx
    asyncio.run(add_provider_sync_async(TestingSession))

    async def scenario():
        s = mgr.create_session(page_id)
        await s.start_initial()
        mode = await s.send_message("TOOL 帮我更新卡片")
        assert mode == "started"
        ok = await wait_for(lambda: not s.is_streaming and len(s.items) >= 3)
        assert ok, f"turn did not settle: items={s.items}"
        await s.close()

        roles = [it["role"] for it in s.items]
        assert "user" in roles and "assistant" in roles and "tool" in roles
        assistant = next(it for it in s.items if it["role"] == "assistant")
        assert assistant["text"] == "你好，看板已更新。"
        tool = next(it for it in s.items if it["role"] == "tool")
        assert tool["toolName"] == "update_card" and tool["status"] == "done"

        ev_types = [e["type"] for e in s.events]
        for expected in ("turn_start", "text_delta", "board_dirty", "agent_settled"):
            assert expected in ev_types

        startups = [t for t in read_trace() if t["event"] == "startup"]
        assert startups
        st = startups[0]
        assert st["pageId"] == page_id
        assert st["agentDir"].endswith("pi-agent")
        assert st["providerModel"][0].startswith("custom-")
        assert st["providerModel"][1] == "fake-model-x"
        assert not any("sk-fake-runtime-key" in a for a in st["args"])
        assert "sk-fake-runtime-key" in [kv[1] for kv in st["hasKeyEnv"]]
        assert "--api-key" not in st["args"]
        assert "-nbt" in st["args"] and "-ne" in st["args"]

    asyncio.run(scenario())
    asyncio.run(mgr.close_all())


async def add_provider_sync_async(TestingSession):
    db = TestingSession()
    try:
        await agent_config.create_provider(
            db,
            AgentProviderCreate(name="Fake 模型商", baseUrl="http://127.0.0.1:59999/v1", models=[{"id": "fake-model-x"}], apiKey="sk-fake-runtime-key", activate=True),
        )
    finally:
        db.close()


def test_abort_order_steer_and_model_error(pi_ctx):
    TestingSession, mgr, page_id, read_trace = pi_ctx

    async def scenario():
        await add_provider_sync_async(TestingSession)
        s = mgr.create_session(page_id)
        await s.start_initial()

        await s.send_message("STALL 长任务")
        assert await wait_for(lambda: s.is_streaming)
        mode2 = await s.send_message("追加引导要求")
        assert mode2 == "steer"
        assert await wait_for(lambda: any(t.get("streamingBehavior") == "steer" for t in read_trace()))

        await s.abort()
        assert await wait_for(lambda: not s.is_streaming)

        cmds = [t["type"] for t in read_trace() if t.get("event") == "cmd"]
        assert "clear_queue" in cmds and "abort" in cmds
        assert cmds.index("clear_queue") < cmds.index("abort")

        await s.send_message("MOCK_ERROR 测试报错")
        assert await wait_for(lambda: any(e.get("type") == "error" for e in s.events) and not s.is_streaming)
        errs = [e for e in s.events if e.get("type") == "error"]
        assert any("401 Invalid API key" in e["message"] for e in errs)
        await s.close()

    asyncio.run(scenario())
    asyncio.run(mgr.close_all())


def test_config_change_resume_and_reset(pi_ctx):
    TestingSession, mgr, page_id, read_trace = pi_ctx

    async def scenario():
        await add_provider_sync_async(TestingSession)
        s = mgr.create_session(page_id)
        await s.start_initial()
        await s.send_message("第一轮对话")
        assert await wait_for(lambda: not s.is_streaming and len(s.items) >= 2)
        first_file = s.pi_session_file
        assert first_file

        db = TestingSession()
        try:
            await agent_config.create_provider(
                db,
                AgentProviderCreate(name="第二模型商", baseUrl="http://127.0.0.1:59998/v1", models=[{"id": "second-model"}], apiKey="sk-second", activate=True),
            )
        finally:
            db.close()
        await wait_for(lambda: s.proc is None)
        assert s.proc is None, "idle process should be recycled after config change"

        await s.send_message("第二轮对话")
        assert await wait_for(lambda: not s.is_streaming and len(s.items) >= 4)

        startups = [t for t in read_trace() if t["event"] == "startup"]
        assert len(startups) >= 2
        last = startups[-1]
        assert last["providerModel"][1] == "second-model"
        assert "--session" in last["args"]
        sess_idx = last["args"].index("--session")
        assert last["args"][sess_idx + 1] == first_file

        await s.reset_conversation()
        assert s.items == []
        await s.close()

    asyncio.run(scenario())
    asyncio.run(mgr.close_all())


def test_session_requires_configured_model(client, tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    c, _ = client
    monkeypatch.setenv("WMCANVAS_PI_AGENT_DIR", str(tmp_path / "pi-agent"))
    mgr = PiSessionManager()
    set_session_manager(mgr)
    try:
        page_id = c.post("/api/pages", json={"name": "无模型页面"}).json()["id"]
        r = c.post("/api/agent/sessions", json={"pageId": page_id})
        assert r.status_code == 400
        assert "尚未配置" in r.json()["detail"]["message"]
    finally:
        set_session_manager(None)


def test_history_sessions_persist_restore_and_delete(pi_ctx):
    TestingSession, mgr, page_id, _ = pi_ctx

    async def scenario():
        await add_provider_sync_async(TestingSession)
        s1 = mgr.create_session(page_id)
        await s1.start_initial()
        await s1.send_message("第一段：查分红")
        assert await wait_for(lambda: not s1.is_streaming and len(s1.items) >= 2)

        s2 = mgr.create_session(page_id)
        await s2.start_initial()
        await s2.send_message("第二段：看估值")
        assert await wait_for(lambda: not s2.is_streaming and len(s2.items) >= 2)

        summaries = mgr.list_sessions(page_id)
        ids = [x["sessionId"] for x in summaries]
        assert s1.id in ids and s2.id in ids
        titles = {x["sessionId"]: x["title"] for x in summaries}
        assert titles[s1.id].startswith("第一段")
        assert titles[s2.id].startswith("第二段")

        # 模拟后端重启：全新内存 manager 读同一个 SQLite 即可恢复历史记录与原 Pi 会话文件
        mgr2 = PiSessionManager(db_session_factory=TestingSession)
        restored1 = mgr2.restore_or_get(s1.id)
        assert restored1 is not None
        assert restored1.pi_session_file == s1.pi_session_file
        assert any("第一段" in (it.get("text") or "") for it in restored1.items)

        await restored1.send_message("继续第一段")
        assert await wait_for(lambda: not restored1.is_streaming and len(restored1.items) >= 4)

        # 删除会话后数据库与恢复均不可见
        assert await mgr2.remove(s2.id) is True
        assert mgr2.restore_or_get(s2.id) is None
        assert s2.id not in [x["sessionId"] for x in mgr2.list_sessions(page_id)]

        await mgr2.close_all()
        await mgr.close_all()

    asyncio.run(scenario())
