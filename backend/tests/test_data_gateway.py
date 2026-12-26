from __future__ import annotations

import json
import sqlite3
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs

import pytest
from sqlalchemy import create_engine

from app.db import migrations as mig
from app.db.models import DataOperation, DataSource
from app.services.datasources.ssrf_guard import validate_url_security
from app.services.datasources.base import DataQueryError


@pytest.fixture()
def http_origin_server():
    state = {"requests": []}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _reply(self, code, obj, ctype="application/json"):
            raw = json.dumps(obj, ensure_ascii=False).encode() if not isinstance(obj, (bytes, str)) else (obj.encode() if isinstance(obj, str) else obj)
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            state["requests"].append({"method": "GET", "path": self.path, "headers": dict(self.headers)})
            parts = urlsplit(self.path)
            qs = parse_qs(parts.query)
            if parts.path == "/items":
                lim = int(qs.get("limit", ["2"])[0])
                rows = [{"name": f"item-{i}", "price": round(10.5 + i, 2)} for i in range(lim)]
                self._reply(200, {"code": 0, "data": {"list": rows}})
            elif parts.path == "/weather":
                self._reply(200, {"daily": {"time": ["2026-01-01", "2026-01-02"], "temp": [12.5, 15.0]}})
            elif parts.path == "/token-probe":
                tok = self.headers.get("X-Custom-Auth", "")
                self._reply(200, {"tokenEcho": tok, "ok": tok == "secret-value-123"})
            elif parts.path == "/redirect-same":
                self.send_response(302)
                self.send_header("Location", "/items")
                self.end_headers()
            elif parts.path == "/redirect-other":
                self.send_response(302)
                self.send_header("Location", f"http://localhost:{self.server.server_port}/items")
                self.end_headers()
            else:
                self._reply(404, {"error": "not found"})

        def do_DELETE(self):
            state["requests"].append({"method": "DELETE", "path": self.path})
            self._reply(200, {"deleted": True})

    srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    yield srv, state
    srv.shutdown()
    srv.server_close()


def _seed_http_source(TestingSession, base_url: str) -> str:
    db = TestingSession()
    try:
        ds = DataSource(
            type="http",
            name="通用接口白名单测试源",
            base_url=base_url,
            auth_type="template",
            enabled=True,
            origin="manual",
            config_json={"url": base_url},
            security_json={"allowPrivateNetwork": True, "allowInsecureHttp": True},
        )
        db.add(ds)
        db.flush()

        op1 = DataOperation(
            source_id=ds.id,
            operation_key="list_items",
            label="商品列表",
            description="查询商品名称与价格",
            method="GET",
            path="/items",
            params_schema_json=[{"name": "limit", "type": "integer", "in": "query", "required": False, "default": 2, "min": 1, "max": 10}],
            response_mapping_json={
                "recordsPath": "data.list",
                "columns": [{"key": "name", "label": "商品名称", "type": "string"}, {"key": "price", "label": "价格", "type": "number", "unit": "元"}],
            },
        )
        op2 = DataOperation(
            source_id=ds.id,
            operation_key="weather_forecast",
            label="每日气温",
            method="GET",
            path="/weather",
            response_mapping_json={
                "zipPath": "daily",
                "columns": [{"key": "time", "label": "日期"}, {"key": "temp", "label": "气温", "type": "number", "unit": "°C"}],
            },
        )
        op3 = DataOperation(
            source_id=ds.id,
            operation_key="redir_same",
            label="同源跳转",
            method="GET",
            path="/redirect-same",
            response_mapping_json={"recordsPath": "data.list"},
        )
        op4 = DataOperation(
            source_id=ds.id,
            operation_key="redir_other",
            label="跨host跳转",
            method="GET",
            path="/redirect-other",
            response_mapping_json={"recordsPath": "data.list"},
        )
        db.add_all([op1, op2, op3, op4])
        db.commit()
        return ds.id
    finally:
        db.close()


def test_whitelist_gateway_blocks_arg_override_and_unlisted_operations(client, http_origin_server):
    c, TestingSession = client
    srv, state = http_origin_server
    base_url = f"http://127.0.0.1:{srv.server_port}"
    ds_id = _seed_http_source(TestingSession, base_url)
    clear_c = c

    r = clear_c.post("/api/data/query", json={
        "query": {"sourceType": "http", "sourceId": ds_id, "operation": "list_items", "args": {"limit": 3}}
    })
    assert r.status_code == 200, r.text
    env = r.json()
    assert env["shape"] == "table"
    assert len(env["rows"]) == 3 and env["rows"][0]["name"] == "item-0"
    col_labels = {col["key"]: (col["label"], col.get("unit")) for col in env["columns"]}
    assert col_labels["name"] == ("商品名称", None) or col_labels["name"][0] == "商品名称"
    assert col_labels["price"][0] == "价格" and col_labels["price"][1] == "元"

    for bad_args in (
        {"method": "DELETE"},
        {"path": "/admin"},
        {"headers": {"Authorization": "evil"}},
        {"unknownParam": 1},
        {"limit": 999},
        {"limit": "not-a-number"},
    ):
        rb = clear_c.post("/api/data/query", json={
            "query": {"sourceType": "http", "sourceId": ds_id, "operation": "list_items", "args": bad_args}
        })
        assert rb.status_code == 400, f"{bad_args} 应被拒绝，实际 {rb.status_code}: {rb.text}"

    # 没有任何 DELETE 打到上游
    assert not any(req["method"] == "DELETE" for req in state["requests"])

    # 未登记接口拒绝
    r_unlisted = clear_c.post("/api/data/query", json={"query": {"sourceType": "http", "sourceId": ds_id, "operation": "not_registered", "args": {}}})
    assert r_unlisted.status_code == 400 and r_unlisted.json()["detail"]["code"] == "operation_not_whitelisted"


def test_jmespath_zip_columns_and_catalog_contract_merge(client, http_origin_server):
    c, TestingSession = client
    srv, _ = http_origin_server
    ds_id = _seed_http_source(TestingSession, f"http://127.0.0.1:{srv.server_port}")

    r = c.post("/api/data/query", json={"query": {"sourceType": "http", "sourceId": ds_id, "operation": "weather_forecast", "args": {}}})
    assert r.status_code == 200, r.text
    env = r.json()
    assert env["shape"] == "table" and len(env["rows"]) == 2
    assert env["rows"][0]["time"] == "2026-01-01" and env["rows"][0]["temp"] == 12.5
    assert env["columns"][1]["label"] == "气温" and env["columns"][1]["unit"] == "°C"

    cat = c.get("/api/data/catalog", params={"q": "气温"}).json()
    custom = [it for it in cat if it.get("sourceId") == ds_id]
    assert custom and custom[0]["operation"] == "weather_forecast" and custom[0]["sourceType"] == "http"

    contract = c.get("/api/data/contract", params={"operation": "list_items", "sourceId": ds_id}).json()
    assert contract["exampleQuery"]["sourceType"] == "http"
    assert contract["exampleQuery"]["sourceId"] == ds_id
    assert contract["exampleQuery"]["operation"] == "list_items"


def test_ssrf_redirect_and_private_ip_rules(client, http_origin_server):
    # 云元数据地址即使开内网授权也拒绝
    with pytest.raises(DataQueryError):
        validate_url_security("http://169.254.169.254/latest/meta-data", {"allowPrivateNetwork": True, "allowInsecureHttp": True})

    # 默认拒绝回环和内网 IP
    with pytest.raises(DataQueryError):
        validate_url_security("http://127.0.0.1/x", {})
    with pytest.raises(DataQueryError):
        validate_url_security("https://192.168.1.10/x", {})

    # 同源跳转放行，跨 host（不在白名单）跳转拦截
    c, TestingSession = client
    srv, _ = http_origin_server
    ds_id = _seed_http_source(TestingSession, f"http://127.0.0.1:{srv.server_port}")
    ok_redir = c.post("/api/data/query", json={"query": {"sourceType": "http", "sourceId": ds_id, "operation": "redir_same", "args": {}}})
    assert ok_redir.status_code == 200, ok_redir.text

    bad_redir = c.post("/api/data/query", json={"query": {"sourceType": "http", "sourceId": ds_id, "operation": "redir_other", "args": {}}})
    assert bad_redir.status_code == 403
    assert bad_redir.json()["detail"]["code"] == "host_not_in_allowlist"


def test_migration_v4_backfills_existing_data_sources(tmp_path):
    db_file = tmp_path / "v3.db"
    eng = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    with eng.begin() as conn:
        conn.exec_driver_sql(
            "CREATE TABLE data_sources (id VARCHAR(64) PRIMARY KEY, type VARCHAR(32) NOT NULL, name VARCHAR(200) NOT NULL, "
            "config_json JSON, secret_encrypted TEXT DEFAULT '', created_at VARCHAR(40), updated_at VARCHAR(40))"
        )
        conn.exec_driver_sql(
            "INSERT INTO data_sources (id, type, name, config_json, secret_encrypted) VALUES ('ds_old12345', 'http', '旧源', '{\"url\": \"https://legacy.example.com\"}', '')"
        )
        conn.exec_driver_sql("PRAGMA user_version = 3")

    res = mig.run_migrations(eng)
    assert res["toVersion"] == mig.MIGRATIONS[-1][0] and res["toVersion"] >= 4
    con = sqlite3.connect(str(db_file))
    row = con.execute("SELECT enabled, origin, base_url FROM data_sources WHERE id = 'ds_old12345'").fetchone()
    con.close()
    eng.dispose()
    assert row[0] == 1 and row[1] == "manual" and row[2] == "https://legacy.example.com"
