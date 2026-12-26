from __future__ import annotations

import asyncio
import sys
from types import SimpleNamespace

from app.agent.pi_runtime import build_pi_args
from app.db.models import AgentMcpServer
from app.services.agent_mcp_service import mcp_secret_process_env, runtime_servers_payload
from app.services.mcp_probe import run_mcp_probe


def test_mcp_crud_secret_encryption_and_runtime_refs(client):
    c, TestingSession = client
    payload = {
        "name": "finance-tools",
        "transport": "stdio",
        "command": "npx",
        "args": ["-y", "@example/mcp-server"],
        "env": {"LOG_LEVEL": "info"},
        "secretEnv": {"API_TOKEN": "tok-plain-secret-abcdef"},
        "exposure": "direct",
        "timeoutSec": 45,
        "description": "测试 MCP 服务",
    }
    r = c.post("/api/agent/mcp-servers", json=payload)
    assert r.status_code == 201, r.text
    body = r.json()
    sid = body["id"]
    assert body["secretEnvKeys"] == ["API_TOKEN"]
    assert "tok-plain-secret-abcdef" not in r.text

    db = TestingSession()
    try:
        row = db.get(AgentMcpServer, sid)
        assert "tok-plain-secret-abcdef" not in row.secret_env_encrypted

        runtime = runtime_servers_payload(db)["servers"]
        ref = runtime["finance-tools"]["env"]["API_TOKEN"]
        assert ref.startswith("${WMCANVAS_MCP_") and ref.endswith("}")
        assert "tok-plain-secret-abcdef" not in str(runtime)

        proc_env = mcp_secret_process_env(db)
        var_name = ref[2:-1]
        assert proc_env[var_name] == "tok-plain-secret-abcdef"
    finally:
        db.close()

    # PATCH 仅改开关时保留密钥；空值删除单项；显式标志清空全部
    r2 = c.patch(f"/api/agent/mcp-servers/{sid}", json={"enabled": False})
    assert r2.status_code == 200 and r2.json()["enabled"] is False
    assert r2.json()["secretEnvKeys"] == ["API_TOKEN"]
    assert runtime_servers_payload_response(c).get("finance-tools") is None

    r3 = c.patch(f"/api/agent/mcp-servers/{sid}", json={"secretEnv": {"API_TOKEN": ""}})
    assert r3.json()["secretEnvKeys"] == []

    assert c.delete(f"/api/agent/mcp-servers/{sid}").status_code == 200
    assert c.get("/api/agent/mcp-servers").json() == []


def runtime_servers_payload_response(c) -> dict:
    return c.get("/api/agent/mcp-servers/runtime-config").json()["servers"]


def test_mcp_security_validation_rules(client):
    c, _ = client

    def post(overrides):
        base = {
            "name": "sec-test",
            "transport": "stdio",
            "command": "npx",
            "args": [],
            "env": {},
            "exposure": "direct",
        }
        base.update(overrides)
        return c.post("/api/agent/mcp-servers", json=base)

    assert post({"env": {"EVIL": "!whoami"}}).status_code == 400
    assert post({"secretEnv": {"TOKEN": "!id"}}).status_code == 400
    assert post({"exposure": "invalid-mode"}).status_code == 400

    assert post({"name": "dup-name"}).status_code == 201
    # '-' 与 '_' 同名冲突拒绝
    assert post({"name": "dup_name"}).status_code == 400

    # 非回环 HTTP 默认拒绝，显式勾选后放行；云元数据地址始终拒绝
    http_base = {"name": "http-test", "transport": "http", "url": "http://192.168.1.20:8080/mcp"}
    assert c.post("/api/agent/mcp-servers", json=http_base).status_code == 400
    assert c.post("/api/agent/mcp-servers", json={**http_base, "allowInsecureHttp": True}).status_code == 201
    assert c.post("/api/agent/mcp-servers", json={**http_base, "name": "meta", "url": "http://169.254.169.254/latest", "allowInsecureHttp": True}).status_code == 400
    assert c.post("/api/agent/mcp-servers", json={**http_base, "name": "local-ok", "url": "http://127.0.0.1:9000/mcp"}).status_code == 201

    # 导入 mcpServers：字面值 Authorization 自动加密、! 语法拒绝、内置默认 exposure direct
    raw_import = {
        "mcpServers": {
            "remote-sec": {
                "url": "https://mcp.example.com/mcp",
                "headers": {"Authorization": "Bearer raw-import-token", "X-Team": "finance"},
            }
        }
    }
    r_imp = c.post("/api/agent/mcp-servers/import", json={"configJson": raw_import, "overwrite": False})
    assert r_imp.status_code == 201, r_imp.text
    item = r_imp.json()["imported"][0]
    assert item["headers"] == {"X-Team": "finance"}
    assert item["secretHeaderKeys"] == ["Authorization"]
    assert "raw-import-token" not in r_imp.text

    bad_imp = {"mcpServers": {"bad": {"command": "echo", "env": {"X": "!echo hi"}}}}
    assert c.post("/api/agent/mcp-servers/import", json={"configJson": bad_imp}).status_code == 400


def test_build_pi_args_enables_builtin_mcp_and_skill_tools(client):
    args = build_pi_args({"slug": "custom", "modelId": "m1"})
    assert "builtin:mcp" in args and "builtin:tool-search" in args and "builtin:codemode" in args
    assert "-nbt" in args and "-ne" in args
    joined = " ".join(args)
    assert "skill-tools.ts" in joined and "mcp-config.ts" in joined and "wmcanvas-tools.ts" in joined


def test_stdio_probe_connects_real_mcp_child_process(tmp_path):
    server_py = tmp_path / "fake_mcp_server.py"
    server_py.write_text(
        """
import json, sys
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    msg = json.loads(line)
    mid = msg.get("id")
    method = msg.get("method")
    if method == "initialize":
        sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": mid, "result": {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "fake-probe-server", "version": "1.2.3"}}}) + "\\n")
        sys.stdout.flush()
    elif method == "tools/list":
        sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": mid, "result": {"tools": [{"name": "probe_echo", "inputSchema": {"type": "object"}}, {"name": "probe_add", "inputSchema": {"type": "object"}}]}}) + "\\n")
        sys.stdout.flush()
""",
        encoding="utf-8",
    )
    cfg = {
        "command": sys.executable,
        "args": ["-u", str(server_py)],
        "env": {},
    }
    res = asyncio.run(run_mcp_probe(cfg, {}, {}, timeout_sec=15))
    assert res["ok"] is True, res.get("message")
    assert res["serverInfo"]["name"] == "fake-probe-server"
    assert res["tools"] == ["probe_echo", "probe_add"]
    assert res["latencyMs"] >= 0


def test_extension_ui_request_auto_cancels_dialogs(client):
    c, TestingSession = client
    from app.agent.session_manager import PiSession, PiSessionManager

    mgr = PiSessionManager(db_session_factory=TestingSession)
    s = PiSession("sess-ui-test", "page-x", mgr)

    written: list[bytes] = []

    class FakeStdin:
        def write(self, data: bytes):
            written.append(data)

    s.proc = SimpleNamespace(returncode=None, stdin=FakeStdin())

    s._handle_record({"type": "extension_ui_request", "id": "ui-1", "method": "confirm", "title": "Allow OAuth?"})
    s._handle_record({"type": "extension_ui_request", "id": "ui-2", "method": "select", "options": ["a", "b"]})
    assert len(written) == 2
    import json

    p1 = json.loads(written[0].decode("utf-8"))
    assert p1 == {"type": "extension_ui_response", "id": "ui-1", "cancelled": True}

    # fire-and-forget 不回写响应，error/warning 通知转为前端 notice
    s._handle_record({"type": "extension_ui_request", "id": "ui-3", "method": "notify", "message": "MCP token expired", "notifyType": "warning"})
    assert len(written) == 2
    notices = [e for e in list(s.events) if e.get("type") == "notice"]
    assert len(notices) == 3  # 2 条取消提示 + 1 条 warning 通知



def test_secret_incremental_merge_and_explicit_clear(client):
    c, _ = client
    r = c.post("/api/agent/mcp-servers", json={
        "name": "merge-svc",
        "transport": "stdio",
        "command": "python",
        "secretEnv": {"A": "old-a", "B": "keep-b"},
        "secretHeaders": {"Authorization": "keep-header"},
    })
    assert r.status_code == 201, r.text
    sid = r.json()["id"]

    # 只更新 A，B 和敏感请求头必须保持不变
    r2 = c.patch(f"/api/agent/mcp-servers/{sid}", json={"secretEnv": {"A": "new-a"}})
    assert r2.status_code == 200, r2.text
    assert r2.json()["secretEnvKeys"] == ["A", "B"]
    assert r2.json()["secretHeaderKeys"] == ["Authorization"]

    db = TestingSessionFactoryFromClient(c)
    from app.services.agent_mcp_service import _decrypt_dict, build_server_config_for_runtime, mcp_secret_process_env

    try:
        row = db.get(AgentMcpServer, sid)
        cfg, _ = build_server_config_for_runtime(row)
        proc_env = mcp_secret_process_env(db)
        assert proc_env[cfg["env"]["A"][2:-1]] == "new-a"
        assert proc_env[cfg["env"]["B"][2:-1]] == "keep-b"
        assert _decrypt_dict(row.secret_headers_encrypted) == {"Authorization": "keep-header"}

        # 空字符串值删除单项
        c.patch(f"/api/agent/mcp-servers/{sid}", json={"secretEnv": {"B": ""}})
        db.expire_all()
        row = db.get(AgentMcpServer, sid)
        assert _decrypt_dict(row.secret_env_encrypted) == {"A": "new-a"}

        # clearSecretEnv 只清环境变量密钥，不清请求头密钥
        c.patch(f"/api/agent/mcp-servers/{sid}", json={"clearSecretEnv": True})
        db.expire_all()
        row = db.get(AgentMcpServer, sid)
        assert _decrypt_dict(row.secret_env_encrypted) == {}
        assert _decrypt_dict(row.secret_headers_encrypted) == {"Authorization": "keep-header"}

        # clearSecretEnv 与新增值同时提交：先清空再写入新值
        c.patch(f"/api/agent/mcp-servers/{sid}", json={"clearSecretEnv": True, "secretEnv": {"FRESH": "v1"}})
        db.expire_all()
        row = db.get(AgentMcpServer, sid)
        assert _decrypt_dict(row.secret_env_encrypted) == {"FRESH": "v1"}
    finally:
        db.close()


def TestingSessionFactoryFromClient(c):
    from app.db.session import get_db
    from sqlalchemy.orm import sessionmaker

    gen = c.app.dependency_overrides[get_db]()
    db = next(gen)
    bind = db.get_bind()
    gen.close()
    return sessionmaker(bind=bind, expire_on_commit=False)()


def test_env_and_header_proc_env_names_never_collide(client):
    c, _ = client
    c.post("/api/agent/mcp-servers", json={
        "name": "collide",
        "transport": "http",
        "url": "https://mcp.example.com/mcp",
        "secretEnv": {"HDR_Authorization": "env-secret"},
        "secretHeaders": {"Authorization": "header-secret"},
    })
    from sqlalchemy import select
    db = TestingSessionFactoryFromClient(c)
    from app.services.agent_mcp_service import build_server_config_for_runtime, mcp_secret_process_env

    try:
        row = db.scalar(select(AgentMcpServer).where(AgentMcpServer.name == "collide"))
        _, inject = build_server_config_for_runtime(row)
        assert len(inject) == 2, f"两个密钥映射到了同一个环境变量名导致覆盖: {inject}"
        assert set(inject.values()) == {"env-secret", "header-secret"}
        proc_env = mcp_secret_process_env(db)
        for k in inject:
            assert proc_env[k] in ("env-secret", "header-secret")
        env_key = next(k for k, v in inject.items() if v == "env-secret")
        hdr_key = next(k for k, v in inject.items() if v == "header-secret")
        assert proc_env[env_key] == "env-secret" and proc_env[hdr_key] == "header-secret"
        assert "__ENV_" in env_key and "__HDR_" in hdr_key
    finally:
        db.close()


def test_expand_template_value_supports_env_fallback_and_escapes(monkeypatch):
    from app.services.mcp_probe import expand_template_value

    monkeypatch.setenv("DOCS_TOKEN", "from-process-env")
    monkeypatch.delenv("MISSING_TOKEN", raising=False)
    assert expand_template_value("Bearer ${DOCS_TOKEN}") == "Bearer from-process-env"
    assert expand_template_value("$DOCS_TOKEN") == "from-process-env"
    assert expand_template_value("$$DOCS_TOKEN") == "$DOCS_TOKEN"
    assert expand_template_value("X-${DOCS_TOKEN}-${OVERRIDE}", {"OVERRIDE": "from-lookup"}) == "X-from-process-env-from-lookup"
    assert expand_template_value("${MISSING_TOKEN}") == ""


def test_http_probe_protocol_header_and_secret_isolation(client, monkeypatch):
    import json
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    monkeypatch.setenv("DOCS_TOKEN", "docs-token-from-env")
    seen_headers: list[dict] = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            n = int(self.headers.get("Content-Length") or 0)
            req = json.loads(self.rfile.read(n) or b"{}")
            method = req.get("method")
            if method != "initialize":
                # 严格按 MCP 2025-06-18 规范校验协议版本头
                if self.headers.get("MCP-Protocol-Version") != "2025-06-18":
                    self.send_response(400)
                    self.end_headers()
                    self.wfile.write(b"missing MCP-Protocol-Version")
                    return
                seen_headers.append(dict(self.headers))

            if method == "initialize":
                body = {"jsonrpc": "2.0", "id": req.get("id"), "result": {
                    "protocolVersion": "2025-06-18", "capabilities": {"tools": {}},
                    "serverInfo": {"name": "strict-http", "version": "1.0"},
                }}
                raw = json.dumps(body).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("mcp-session-id", "sess-xyz")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
            elif method == "notifications/initialized":
                self.send_response(202)
                self.send_header("Content-Length", "0")
                self.end_headers()
            else:
                body = {"jsonrpc": "2.0", "id": req.get("id"), "result": {"tools": [{"name": "strict_tool", "inputSchema": {"type": "object"}}]}}
                raw = json.dumps(body).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        url = f"http://127.0.0.1:{port}/mcp"
        # header 和 env 都用同一个键名 TOKEN，验证不会互相覆盖
        cfg = {
            "url": url,
            "headers": {"X-Env-Ref": "${DOCS_TOKEN}", "X-Shared": "${TOKEN}"},
        }
        res = asyncio.run(run_mcp_probe(cfg, {"TOKEN": "env-secret-should-not-leak-to-header"}, {"TOKEN": "header-secret-value"}, timeout_sec=10))
        assert res["ok"] is True, res.get("message")
        assert res["tools"] == ["strict_tool"]
        assert seen_headers, "后续请求未被记录"
        last = seen_headers[-1]
        assert last.get("Mcp-Session-Id") == "sess-xyz" or last.get("mcp-session-id") == "sess-xyz"
        assert last.get("X-Env-Ref") == "docs-token-from-env"
        assert last.get("X-Shared") == "header-secret-value"

        # 再通过服务层 test_connection（带 secretHeaders 和 secretEnv 同名 TOKEN）验证端到端不串
        c, _ = client
        svc_res = c.post("/api/agent/mcp-servers/test", json={
            "transport": "http",
            "url": url,
            "headers": {"X-Env-Ref": "${DOCS_TOKEN}"},
            "secretEnv": {"TOKEN": "env-secret-only"},
            "secretHeaders": {"TOKEN": "header-secret-only", "Authorization": "Bearer tok"},
        }).json()
        assert svc_res["ok"] is True, svc_res.get("message")
        last2 = {k.lower(): v for k, v in seen_headers[-1].items()}
        assert last2.get("x-env-ref") == "docs-token-from-env"
        assert last2.get("token") == "header-secret-only"
        assert last2.get("authorization") == "Bearer tok"
    finally:
        srv.shutdown()
        srv.server_close()
