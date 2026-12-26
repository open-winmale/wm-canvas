from __future__ import annotations

import json
import re
import shlex
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_fernet
from app.db.models import AgentMcpServer

MCP_NAME_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9])?$")
ENV_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
ALLOWED_EXPOSURES = {"direct", "deferred", "codemode", "hidden"}
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "::1"}
BLOCKED_HOSTS = {"metadata.google.internal"}
SENSITIVE_HEADER_HINTS = ("authorization", "token", "key", "secret", "cookie", "password")


def _norm_collision_name(name: str) -> str:
    return name.replace("-", "_").lower()


def _validate_no_shell_bang(value: str, field_label: str) -> None:
    v = str(value)
    if "\n" in v or "\r" in v or "\x00" in v:
        raise ValueError(f"{field_label} 不能包含换行或空字符")
    if v.strip().startswith("!"):
        raise ValueError(f"{field_label} 禁止使用 ! 开头的命令执行语法，请直接填写字面值或 ${{变量名}} 引用环境变量")


def _validate_env_dict(d: dict[str, Any], label: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for k, v in (d or {}).items():
        ks = str(k).strip()
        if not ENV_KEY_RE.match(ks):
            raise ValueError(f"{label} 的键名不合法：{ks}（需符合环境变量命名规则）")
        vs = str(v)
        _validate_no_shell_bang(vs, f"{label}[{ks}]")
        out[ks] = vs
    return out


def _validate_headers_dict(d: dict[str, Any]) -> dict[str, str]:
    out: dict[str, str] = {}
    for k, v in (d or {}).items():
        ks = str(k).strip()
        if not ks or "\n" in ks or "\r" in ks or ":" in ks:
            raise ValueError(f"请求头名称不合法：{ks}")
        vs = str(v)
        _validate_no_shell_bang(vs, f"请求头 {ks}")
        out[ks] = vs
    return out


def _validate_url(url: str, allow_insecure_http: bool) -> None:
    try:
        parts = urlsplit(url.strip())
    except Exception as exc:
        raise ValueError(f"URL 解析失败：{exc}") from exc
    host = (parts.hostname or "").lower()
    if host in BLOCKED_HOSTS or host.startswith("169.254."):
        raise ValueError("禁止访问云元数据或链路本地保留地址")
    if parts.scheme == "https":
        if not host:
            raise ValueError("MCP URL 缺少主机名")
        return
    if parts.scheme == "http":
        if host in LOOPBACK_HOSTS:
            return
        if allow_insecure_http:
            return
        raise ValueError("非本机回环地址使用 HTTP 会明文传输凭证，请改用 HTTPS，或显式勾选「允许不安全 HTTP（仅限可信内网）」")
    raise ValueError("MCP URL 仅支持 https://（streamable HTTP）或本机回环 http://")


def _encrypt_dict(d: dict[str, str]) -> str:
    if not d:
        return ""
    return get_fernet().encrypt(json.dumps(d, ensure_ascii=False).encode("utf-8")).decode("utf-8")


def _decrypt_dict(raw: str) -> dict[str, str]:
    if not raw:
        return {}
    try:
        obj = json.loads(get_fernet().decrypt(raw.encode("utf-8")).decode("utf-8"))
        return {str(k): str(v) for k, v in obj.items()} if isinstance(obj, dict) else {}
    except Exception:
        return {}


def _proc_env_name(server_name: str, key: str, kind: str) -> str:
    ns = re.sub(r"[^A-Z0-9_]", "_", server_name.upper())
    nk = re.sub(r"[^A-Z0-9_]", "_", key.upper())
    return f"WMCANVAS_MCP_{ns}__{kind}_{nk}"


def _merge_secret_map(existing: dict[str, str], incoming: Any, clear: bool, validator) -> dict[str, str]:
    merged = {} if clear else dict(existing)
    if incoming is None:
        return merged
    if not isinstance(incoming, dict):
        raise ValueError("密钥字段必须是键值对象")
    validated = validator(incoming)
    for k, v in validated.items():
        if v == "":
            merged.pop(k, None)
        else:
            merged[k] = v
    return merged


def _prepare_secret_env(existing: dict[str, str], incoming: Any, clear: bool) -> str:
    return _encrypt_dict(_merge_secret_map(existing, incoming, clear, lambda d: _validate_env_dict(d, "secretEnv")))


def _prepare_secret_headers(existing: dict[str, str], incoming: Any, clear: bool) -> str:
    return _encrypt_dict(_merge_secret_map(existing, incoming, clear, _validate_headers_dict))


def _validate_and_normalize_fields(fields: dict[str, Any], partial: bool = False) -> dict[str, Any]:
    clean: dict[str, Any] = {}

    if not partial or "name" in fields:
        name = str(fields.get("name") or "").strip()
        if not name or len(name) > 64 or not MCP_NAME_RE.match(name):
            raise ValueError("服务名称 name 不合法：1~64 位字母、数字、下划线或连字符，以字母或数字开头和结尾")
        clean["name"] = name

    if not partial or "transport" in fields:
        t = str(fields.get("transport") or ("http" if fields.get("url") else "stdio")).strip().lower()
        if t in ("streamable-http", "streamable_http"):
            t = "http"
        if t not in ("stdio", "http"):
            raise ValueError("transport 仅支持 stdio 或 http（streamable HTTP）")
        clean["transport"] = t

    transport = clean.get("transport")
    allow_http = bool(fields.get("allowInsecureHttp")) if "allowInsecureHttp" in fields else False
    if not partial and "allowInsecureHttp" not in fields:
        allow_http = False
    if "allowInsecureHttp" in fields:
        clean["allow_insecure_http"] = allow_http

    if not partial or "command" in fields or transport == "stdio":
        cmd = str(fields.get("command") or "").strip()
        args = [str(a) for a in (fields.get("args") or [])]
        if transport == "stdio" or cmd:
            if not cmd:
                raise ValueError("stdio 类型必须填写启动命令 command")
            _validate_no_shell_bang(cmd, "command")
            if any(ch.isspace() for ch in cmd):
                import os

                if os.path.isfile(cmd):
                    pass
                else:
                    parts = shlex.split(cmd, posix=False)
                    if len(parts) > 1:
                        raise ValueError("command 只填可执行命令（如 npx、uvx 或完整 exe 路径），其余参数请逐行填到「参数 args」中")
                    raise ValueError("command 格式不正确")
            for a in args:
                if "\n" in a or "\r" in a or "\x00" in a:
                    raise ValueError("args 参数不能包含换行或空字符")
            clean["command"] = cmd
            clean["args_json"] = args
            cwd = str(fields.get("cwd") or "").strip()
            if "\n" in cwd or "\r" in cwd or "\x00" in cwd:
                raise ValueError("cwd 不能包含换行符")
            clean["cwd"] = cwd

    if transport == "http" or (not partial and fields.get("url")):
        url = str(fields.get("url") or "").strip()
        _validate_no_shell_bang(url, "url")
        eff_allow = clean.get("allow_insecure_http", allow_http)
        _validate_url(url, eff_allow)
        clean["url"] = url
        if not partial:
            clean.setdefault("command", "")
            clean.setdefault("args_json", [])
            clean.setdefault("cwd", "")

    if "env" in fields and fields["env"] is not None:
        clean["env_json"] = _validate_env_dict(fields["env"], "env")
    if "headers" in fields and fields["headers"] is not None:
        clean["headers_json"] = _validate_headers_dict(fields["headers"])

    if "exposure" in fields and fields["exposure"] is not None:
        ex = str(fields["exposure"]).strip()
        if ex not in ALLOWED_EXPOSURES:
            raise ValueError(f"exposure 仅支持：{', '.join(sorted(ALLOWED_EXPOSURES))}")
        clean["exposure"] = ex

    if "timeoutSec" in fields and fields["timeoutSec"] is not None:
        try:
            t = int(fields["timeoutSec"])
        except Exception as exc:
            raise ValueError("timeoutSec 必须是整数秒") from exc
        if t < 1 or t > 600:
            raise ValueError("timeoutSec 必须在 1~600 秒之间")
        clean["timeout_sec"] = t

    if "enabled" in fields and fields["enabled"] is not None:
        clean["enabled"] = bool(fields["enabled"])

    if "description" in fields and fields["description"] is not None:
        desc = str(fields["description"]).strip()
        if "\n" in desc or "\r" in desc:
            raise ValueError("description 请写单行简要说明")
        clean["description"] = desc[:500]

    return clean


def _check_name_unique(db: Session, name: str, exclude_id: str | None = None) -> None:
    target = _norm_collision_name(name)
    rows = db.scalars(select(AgentMcpServer)).all()
    for r in rows:
        if exclude_id and r.id == exclude_id:
            continue
        if _norm_collision_name(r.name) == target:
            raise ValueError(f"服务名称 {name} 已存在（注意 MCP 中 - 与 _ 视为同名）")


def public_server(row: AgentMcpServer) -> dict[str, Any]:
    sec_env = _decrypt_dict(row.secret_env_encrypted)
    sec_headers = _decrypt_dict(row.secret_headers_encrypted)
    return {
        "id": row.id,
        "name": row.name,
        "transport": row.transport,
        "command": row.command,
        "args": row.args_json or [],
        "cwd": row.cwd or "",
        "url": row.url or "",
        "env": row.env_json or {},
        "headers": row.headers_json or {},
        "secretEnvKeys": sorted(sec_env.keys()),
        "secretHeaderKeys": sorted(sec_headers.keys()),
        "enabled": bool(row.enabled),
        "exposure": row.exposure or "direct",
        "timeoutSec": row.timeout_sec or 60,
        "allowInsecureHttp": bool(row.allow_insecure_http),
        "description": row.description or "",
        "createdAt": row.created_at,
        "updatedAt": row.updated_at,
    }


def list_servers(db: Session) -> list[dict[str, Any]]:
    rows = list(db.scalars(select(AgentMcpServer).order_by(AgentMcpServer.created_at, AgentMcpServer.name)).all())
    return [public_server(r) for r in rows]


def validate_server_fields(fields: dict[str, Any]) -> dict[str, Any]:
    return _validate_and_normalize_fields(fields, partial=False)


def create_server(db: Session, fields: dict[str, Any]) -> dict[str, Any]:
    clean = _validate_and_normalize_fields(fields, partial=False)
    clean["secret_env_encrypted"] = _prepare_secret_env({}, fields.get("secretEnv"), False)
    clean["secret_headers_encrypted"] = _prepare_secret_headers({}, fields.get("secretHeaders"), False)
    _check_name_unique(db, clean["name"])
    row = AgentMcpServer(**clean)
    db.add(row)
    db.commit()
    db.refresh(row)
    return public_server(row)


def update_server(db: Session, server_id: str, fields: dict[str, Any]) -> dict[str, Any] | None:
    row = db.get(AgentMcpServer, server_id)
    if row is None:
        return None

    merged = public_server(row)
    merged.update({k: v for k, v in fields.items() if v is not None})

    clean = _validate_and_normalize_fields(merged, partial=False)
    clean["secret_env_encrypted"] = _prepare_secret_env(
        _decrypt_dict(row.secret_env_encrypted), fields.get("secretEnv"), bool(fields.get("clearSecretEnv"))
    )
    clean["secret_headers_encrypted"] = _prepare_secret_headers(
        _decrypt_dict(row.secret_headers_encrypted), fields.get("secretHeaders"), bool(fields.get("clearSecretHeaders"))
    )
    clean.pop("id", None)
    if "name" in clean:
        _check_name_unique(db, clean["name"], exclude_id=row.id)
    for k, v in clean.items():
        setattr(row, k, v)
    db.commit()
    db.refresh(row)
    return public_server(row)


def delete_server(db: Session, server_id: str) -> bool:
    row = db.get(AgentMcpServer, server_id)
    if row is None:
        return False
    db.delete(row)
    db.commit()
    return True


def build_server_config_for_runtime(row: AgentMcpServer) -> tuple[dict[str, Any], dict[str, str]]:
    proc_env_inject: dict[str, str] = {}
    env_out = dict(row.env_json or {})
    for k, v in _decrypt_dict(row.secret_env_encrypted).items():
        var_name = _proc_env_name(row.name, k, "ENV")
        env_out[k] = "${" + var_name + "}"
        proc_env_inject[var_name] = v

    headers_out = dict(row.headers_json or {})
    for k, v in _decrypt_dict(row.secret_headers_encrypted).items():
        var_name = _proc_env_name(row.name, k, "HDR")
        headers_out[k] = "${" + var_name + "}"
        proc_env_inject[var_name] = v

    cfg: dict[str, Any] = {
        "enabled": True,
        "timeout": row.timeout_sec or 60,
        "exposure": row.exposure or "direct",
        "description": row.description or "",
    }
    if row.transport == "stdio":
        cfg.update({
            "command": row.command,
            "args": list(row.args_json or []),
            "env": env_out,
        })
        if row.cwd:
            cfg["cwd"] = row.cwd
    else:
        cfg.update({
            "url": row.url,
            "headers": headers_out,
        })
    return cfg, proc_env_inject


def runtime_servers_payload(db: Session) -> dict[str, Any]:
    rows = list(db.scalars(select(AgentMcpServer).where(AgentMcpServer.enabled.is_(True)).order_by(AgentMcpServer.name)).all())
    servers: dict[str, Any] = {}
    for r in rows:
        cfg, _ = build_server_config_for_runtime(r)
        servers[r.name] = cfg
    return {"servers": servers}


def mcp_secret_process_env(db: Session) -> dict[str, str]:
    rows = list(db.scalars(select(AgentMcpServer)).all())
    out: dict[str, str] = {}
    for r in rows:
        _, inject = build_server_config_for_runtime(r)
        out.update(inject)
    return out


async def test_connection(db: Session, payload: dict[str, Any]) -> dict[str, Any]:
    from app.services.mcp_probe import run_mcp_probe

    server_id = payload.get("id")
    existing_env: dict[str, str] = {}
    existing_headers: dict[str, str] = {}
    merged: dict[str, Any] = dict(payload)
    if server_id:
        row = db.get(AgentMcpServer, server_id)
        if row is None:
            return {"ok": False, "message": "服务不存在"}
        base = public_server(row)
        for k, v in base.items():
            if k not in ("secretEnvKeys", "secretHeaderKeys") and k not in merged:
                merged[k] = v
        existing_env = _decrypt_dict(row.secret_env_encrypted)
        existing_headers = _decrypt_dict(row.secret_headers_encrypted)

    if not str(merged.get("name") or "").strip():
        merged["name"] = "probe_tmp"

    try:
        clean = _validate_and_normalize_fields(merged, partial=False)
        eff_env = _merge_secret_map(existing_env, payload.get("secretEnv"), bool(payload.get("clearSecretEnv")), lambda d: _validate_env_dict(d, "secretEnv"))
        eff_headers = _merge_secret_map(existing_headers, payload.get("secretHeaders"), bool(payload.get("clearSecretHeaders")), _validate_headers_dict)
    except ValueError as exc:
        return {"ok": False, "message": str(exc)}

    probe_env = dict(clean.get("env_json", {}))
    for k in eff_env:
        probe_env[k] = "${" + k + "}"
    probe_headers = dict(clean.get("headers_json", {}))
    for k in eff_headers:
        probe_headers[k] = "${" + k + "}"

    config_for_probe: dict[str, Any] = {
        "command": clean.get("command", "") if clean.get("transport") == "stdio" else "",
        "args": clean.get("args_json", []),
        "cwd": clean.get("cwd", ""),
        "url": clean.get("url", ""),
        "env": probe_env,
        "headers": probe_headers,
    }

    timeout_sec = clean.get("timeout_sec", 60)
    return await run_mcp_probe(config_for_probe, eff_env, eff_headers, timeout_sec=min(timeout_sec, 25))


def import_mcp_json(db: Session, raw_json: str | dict[str, Any], overwrite: bool = False) -> list[dict[str, Any]]:
    if isinstance(raw_json, str):
        try:
            parsed = json.loads(raw_json)
        except Exception as exc:
            raise ValueError(f"JSON 解析失败：{exc}") from exc
    else:
        parsed = raw_json
    if not isinstance(parsed, dict):
        raise ValueError("配置 JSON 根节点必须是对象")

    if isinstance(parsed.get("mcpServers"), dict):
        mapping = parsed["mcpServers"]
    else:
        mapping = parsed
    if not mapping:
        raise ValueError("未找到 mcpServers 配置项")

    imported: list[dict[str, Any]] = []
    for name, cfg in mapping.items():
        if not isinstance(cfg, dict):
            raise ValueError(f"服务 {name} 的配置必须是对象")
        if cfg.get("disabled") is True or cfg.get("enabled") is False:
            enabled = False
        else:
            enabled = True
        url = str(cfg.get("url") or cfg.get("serverUrl") or "").strip()
        transport = "http" if url else "stdio"
        fields: dict[str, Any] = {
            "name": str(name).strip(),
            "transport": transport,
            "url": url,
            "command": str(cfg.get("command") or "").strip(),
            "args": [str(a) for a in (cfg.get("args") or [])],
            "cwd": str(cfg.get("cwd") or ""),
            "env": {},
            "headers": {},
            "secretEnv": {},
            "secretHeaders": {},
            "enabled": enabled,
            "exposure": cfg.get("exposure") if cfg.get("exposure") in ALLOWED_EXPOSURES else ("direct" if transport == "http" else "direct"),
            "timeoutSec": cfg.get("timeout") if isinstance(cfg.get("timeout"), int) else 60,
            "description": str(cfg.get("description") or "")[:200],
            "allowInsecureHttp": False,
        }

        env_in = cfg.get("env") or {}
        sec_env: dict[str, str] = {}
        plain_env: dict[str, str] = {}
        for k, v in env_in.items():
            vs = str(v)
            if vs.strip().startswith("!"):
                raise ValueError(f"服务 {name} 的 env[{k}] 使用了禁用的 ! 命令语法")
            if "${" in vs:
                plain_env[str(k)] = vs
            else:
                sec_env[str(k)] = vs
        fields["env"] = plain_env
        fields["secretEnv"] = sec_env

        headers_in = cfg.get("headers") or {}
        plain_headers: dict[str, str] = {}
        sec_headers: dict[str, str] = {}
        for k, v in headers_in.items():
            vs = str(v)
            if vs.strip().startswith("!"):
                raise ValueError(f"服务 {name} 的 headers[{k}] 使用了禁用的 ! 命令语法")
            if "${" in vs or str(k).lower() not in SENSITIVE_HEADER_HINTS:
                plain_headers[str(k)] = vs
            else:
                sec_headers[str(k)] = vs
        fields["headers"] = plain_headers
        fields["secretHeaders"] = sec_headers

        if transport == "stdio" and fields["command"] and " " in fields["command"]:
            import os

            if not os.path.isfile(fields["command"]):
                try:
                    parts = shlex.split(fields["command"], posix=False)
                    fields["command"] = parts[0].strip("\"'")
                    fields["args"] = [p.strip("\"'") for p in parts[1:]] + fields["args"]
                except Exception:
                    pass

        existing = db.scalar(select(AgentMcpServer).where(AgentMcpServer.name == fields["name"]))
        if existing is None:
            _check_name_unique(db, fields["name"])
        if existing is not None:
            if not overwrite:
                raise ValueError(f"同名服务 {fields['name']} 已存在（如需更新请开启覆盖或先删除）")
            clean = _validate_and_normalize_fields(fields, partial=False)
            clean["enabled"] = enabled
            clean["secret_env_encrypted"] = _encrypt_dict(_validate_env_dict(fields.get("secretEnv") or {}, "secretEnv"))
            clean["secret_headers_encrypted"] = _encrypt_dict(_validate_headers_dict(fields.get("secretHeaders") or {}))
            for k, v in clean.items():
                setattr(existing, k, v)
            db.commit()
            db.refresh(existing)
            imported.append(public_server(existing))
        else:
            imported.append(create_server(db, fields))
    return imported
