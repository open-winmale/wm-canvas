from __future__ import annotations

import json
import os
import queue
import re
import shutil
import subprocess
import threading
import time
from typing import Any

import httpx

PROTOCOL_VERSION = "2025-06-18"
_TEMPLATE_TOKEN_RE = re.compile(r"(\$\$|\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*)")


def expand_template_value(value: str, lookup: dict[str, str] | None = None) -> str:
    """与 Pi 配置模板一致的展开：支持 ${NAME}、$NAME、$$ 转义；优先 lookup，其次进程环境变量。"""
    parts = _TEMPLATE_TOKEN_RE.split(str(value))
    out: list[str] = []
    for part in parts:
        if not part:
            continue
        if part == "$$":
            out.append("$")
            continue
        if part.startswith("${") and part.endswith("}"):
            name = part[2:-1]
        elif part.startswith("$") and len(part) > 1:
            name = part[1:]
        else:
            out.append(part)
            continue
        val = (lookup or {}).get(name) or os.environ.get(name) or ""
        out.append(val)
    return "".join(out)


def _parse_rpc_payload(text: str, content_type: str = "") -> dict[str, Any] | None:
    text = text.strip()
    if not text:
        return None
    if "text/event-stream" in content_type or text.startswith("event:") or "\ndata:" in text or text.startswith("data:"):
        for block in text.replace("\r\n", "\n").split("\n\n"):
            data_lines = [ln[5:].lstrip() for ln in block.splitlines() if ln.startswith("data:")]
            if data_lines:
                try:
                    obj = json.loads("\n".join(data_lines))
                    if isinstance(obj, dict):
                        return obj
                except Exception:
                    continue
        return None
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
            if isinstance(obj, dict):
                return obj
        except Exception:
            continue
    return None


def _http_rpc(
    client: httpx.Client,
    url: str,
    headers: dict[str, str],
    session_id: str | None,
    payload: dict[str, Any],
    protocol_version: str | None = None,
) -> tuple[dict[str, Any] | None, str | None]:
    hdrs = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        **headers,
    }
    if session_id:
        hdrs["mcp-session-id"] = session_id
    if protocol_version:
        hdrs["MCP-Protocol-Version"] = protocol_version
    resp = client.post(url, json=payload, headers=hdrs)
    new_session = resp.headers.get("mcp-session-id") or session_id
    if resp.status_code >= 400:
        raise RuntimeError(f"MCP HTTP 请求失败：HTTP {resp.status_code} {resp.text[:200]}")
    if resp.status_code == 202 or not resp.text.strip():
        return None, new_session
    msg = _parse_rpc_payload(resp.text, resp.headers.get("content-type", ""))
    return msg, new_session


def _test_http_sync(config: dict[str, Any], header_secrets: dict[str, str], timeout: float) -> dict[str, Any]:
    t0 = time.time()
    url = config["url"]
    headers = {k: expand_template_value(str(v), header_secrets) for k, v in (config.get("headers") or {}).items()}
    with httpx.Client(timeout=httpx.Timeout(timeout)) as client:
        init_resp, sid = _http_rpc(client, url, headers, None, {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": "wmcanvas-mcp-probe", "version": "1.0"},
            },
        })
        if not init_resp or "error" in init_resp:
            raise RuntimeError(f"MCP initialize 失败：{json.dumps(init_resp, ensure_ascii=False)[:300] if init_resp else '无响应'}")
        result = init_resp.get("result") or {}
        server_info = result.get("serverInfo") or {}
        negotiated = str(result.get("protocolVersion") or PROTOCOL_VERSION)
        _http_rpc(client, url, headers, sid, {"jsonrpc": "2.0", "method": "notifications/initialized"}, protocol_version=negotiated)
        tools_resp, _ = _http_rpc(
            client, url, headers, sid,
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
            protocol_version=negotiated,
        )
        tools = []
        if tools_resp and isinstance(tools_resp.get("result"), dict):
            for t in (tools_resp["result"].get("tools") or [])[:50]:
                if isinstance(t, dict) and t.get("name"):
                    tools.append(str(t["name"]))
    return {
        "ok": True,
        "latencyMs": int((time.time() - t0) * 1000),
        "serverInfo": server_info,
        "tools": tools,
        "message": f"连接成功，发现 {len(tools)} 个工具",
    }


def _read_line_until(q: queue.Queue, proc: subprocess.Popen, pred, deadline: float) -> dict[str, Any] | None:
    while time.time() < deadline:
        try:
            item = q.get(timeout=max(0.05, min(0.3, deadline - time.time())))
        except queue.Empty:
            if proc.poll() is not None:
                raise RuntimeError(f"MCP 子进程提前退出（exit code {proc.returncode}），请检查命令、参数与环境变量")
            continue
        if item is None:
            if proc.poll() is not None:
                raise RuntimeError(f"MCP 子进程已关闭输出流（exit code {proc.returncode}）")
            continue
        try:
            obj = json.loads(item.strip())
        except Exception:
            continue
        if isinstance(obj, dict) and pred(obj):
            return obj
    raise TimeoutError("等待 MCP 响应超时（请确认这是一个 stdio MCP 服务且没有卡在启动交互）")


def _test_stdio_sync(config: dict[str, Any], env_secrets: dict[str, str], timeout: float) -> dict[str, Any]:
    t0 = time.time()
    raw_cmd = config["command"]
    resolved = shutil.which(raw_cmd) or raw_cmd
    args = [str(a) for a in (config.get("args") or [])]

    if os.name == "nt" and resolved.lower().endswith((".cmd", ".bat")):
        popen_cmd: list[str] = ["cmd.exe", "/d", "/s", "/c", subprocess.list2cmdline([resolved, *args])]
    else:
        popen_cmd = [resolved, *args]

    env = dict(os.environ)
    for k, v in (config.get("env") or {}).items():
        env[str(k)] = expand_template_value(str(v), env_secrets)

    proc = subprocess.Popen(
        popen_cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=config.get("cwd") or None,
        env=env,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
        creationflags=(subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0),
    )
    q: queue.Queue[str | None] = queue.Queue()
    err_tail: list[str] = []

    def _reader() -> None:
        try:
            assert proc.stdout is not None
            for line in proc.stdout:
                q.put(line)
        except Exception:
            pass
        finally:
            q.put(None)

    def _err_reader() -> None:
        try:
            assert proc.stderr is not None
            for line in proc.stderr:
                if len(err_tail) < 20:
                    err_tail.append(line.rstrip())
        except Exception:
            pass

    threading.Thread(target=_reader, daemon=True).start()
    threading.Thread(target=_err_reader, daemon=True).start()
    deadline = time.time() + timeout
    try:
        assert proc.stdin is not None
        proc.stdin.write(json.dumps({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": "wmcanvas-mcp-probe", "version": "1.0"},
            },
        }) + "\n")
        proc.stdin.flush()
        init_resp = _read_line_until(q, proc, lambda o: o.get("id") == 1, deadline)
        if not init_resp or "error" in init_resp:
            raise RuntimeError(f"MCP initialize 返回错误：{json.dumps(init_resp, ensure_ascii=False)[:300]}")
        server_info = (init_resp.get("result") or {}).get("serverInfo") or {}

        proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")
        proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}}) + "\n")
        proc.stdin.flush()
        tools_resp = _read_line_until(q, proc, lambda o: o.get("id") == 2, deadline)
        tools: list[str] = []
        if tools_resp and isinstance(tools_resp.get("result"), dict):
            for t in (tools_resp["result"].get("tools") or [])[:50]:
                if isinstance(t, dict) and t.get("name"):
                    tools.append(str(t["name"]))
        return {
            "ok": True,
            "latencyMs": int((time.time() - t0) * 1000),
            "serverInfo": server_info,
            "tools": tools,
            "message": f"连接成功，发现 {len(tools)} 个工具",
        }
    except Exception as exc:
        hint_tail = "\n".join(err_tail[-5:]).strip()
        msg = f"{exc}" + (f"\n子进程 stderr：{hint_tail[:500]}" if hint_tail else "")
        return {"ok": False, "message": msg, "tools": []}
    finally:
        try:
            if proc.stdin:
                proc.stdin.close()
        except Exception:
            pass
        if proc.poll() is None:
            try:
                if os.name == "nt":
                    subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True, timeout=5)
                else:
                    proc.kill()
            except Exception:
                pass
        try:
            proc.wait(timeout=3)
        except Exception:
            pass


async def run_mcp_probe(
    config: dict[str, Any],
    env_secrets: dict[str, str],
    header_secrets: dict[str, str],
    timeout_sec: float = 20.0,
) -> dict[str, Any]:
    import asyncio

    timeout = max(5.0, min(float(timeout_sec or 20.0), 60.0))
    try:
        if config.get("command"):
            return await asyncio.wait_for(asyncio.to_thread(_test_stdio_sync, config, env_secrets, timeout), timeout=timeout + 10)
        return await asyncio.wait_for(asyncio.to_thread(_test_http_sync, config, header_secrets, timeout), timeout=timeout + 5)
    except Exception as exc:
        return {"ok": False, "message": str(exc)[:500], "tools": []}
