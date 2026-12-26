from __future__ import annotations

import json
import os
import re
import shlex
import shutil
from pathlib import Path

from app.config import DATA_DIR, ROOT_DIR

AGENT_RUNTIME_DIR = ROOT_DIR / "agent-runtime"
EXTENSION_PATH = AGENT_RUNTIME_DIR / "extensions" / "wmcanvas-tools.ts"
SKILL_EXTENSION_PATH = AGENT_RUNTIME_DIR / "extensions" / "skill-tools.ts"
MCP_EXTENSION_PATH = AGENT_RUNTIME_DIR / "extensions" / "mcp-config.ts"
PROPOSAL_EXTENSION_PATH = AGENT_RUNTIME_DIR / "extensions" / "datasource-proposal-tools.ts"
WINMALE_EXTENSION_PATH = AGENT_RUNTIME_DIR / "extensions" / "winmale-tools.ts"
SYSTEM_PROMPT_PATH = AGENT_RUNTIME_DIR / "system-prompt.md"


def get_pi_agent_dir() -> Path:
    override = os.environ.get("WMCANVAS_PI_AGENT_DIR")
    return Path(override) if override else (DATA_DIR / "pi-agent")


def get_pi_session_dir() -> Path:
    override = os.environ.get("WMCANVAS_PI_SESSION_DIR")
    return Path(override) if override else (DATA_DIR / "agent-sessions")


def get_agent_log_dir() -> Path:
    return DATA_DIR / "agent-logs"


def models_json_path() -> Path:
    return get_pi_agent_dir() / "models.json"


def _parse_system_pi_shim(pi_bin: str) -> Path | None:
    try:
        head = Path(pi_bin).read_text(encoding="utf-8", errors="ignore")[:8192]
    except Exception:
        return None
    m = re.search(r"\$basedir/([^\s\"']*dist/[^\s\"']*cli\.js)", head)
    if m:
        candidate = (Path(pi_bin).resolve().parent / m.group(1)).resolve()
        if candidate.is_file():
            return candidate
    m2 = re.search(r"([\w./-]*node_modules/[^\s\"']*pi-coding-agent[^\s\"']*?/dist/[^\s\"']*cli\.js)", head)
    if m2 and Path(m2.group(1)).is_file():
        return Path(m2.group(1)).resolve()
    return None


def resolve_pi_command() -> tuple[list[str] | None, str, str | None]:
    override = (os.environ.get("WMCANVAS_PI_CMD") or "").strip()
    if override:
        try:
            parsed = json.loads(override)
            if isinstance(parsed, list) and parsed:
                return [str(x) for x in parsed], "override", None
        except Exception:
            pass
        try:
            return [x.strip('"') for x in shlex.split(override, posix=False)], "override", None
        except Exception as exc:
            return None, "override", f"WMCANVAS_PI_CMD 解析失败：{exc}"

    node = shutil.which("node")
    bundled_pkg = AGENT_RUNTIME_DIR / "node_modules" / "@earendil-works" / "pi-coding-agent" / "package.json"
    if bundled_pkg.is_file():
        if not node:
            return None, "bundled", "未找到 Node 运行时（Pi 要求 Node >= 22.19）"
        try:
            pkg = json.loads(bundled_pkg.read_text(encoding="utf-8"))
            bin_field = pkg.get("bin") or {}
            rel = bin_field.get("pi") if isinstance(bin_field, dict) else bin_field
            cli_js = (bundled_pkg.parent / str(rel)).resolve()
            if cli_js.is_file():
                return [node, str(cli_js)], "bundled", None
        except Exception as exc:
            return None, "bundled", f"内置 Pi 入口读取失败：{exc}"

    pi_bin = shutil.which("pi")
    if pi_bin and node:
        cli_js = _parse_system_pi_shim(pi_bin)
        if cli_js is not None:
            return [node, str(cli_js)], "system", None
    if pi_bin and pi_bin.lower().endswith(".exe"):
        return [pi_bin], "system", None

    return None, "missing", "未找到 Pi 运行时：请在 wmshare-dashboard/agent-runtime 执行 npm install --ignore-scripts（需 Node >= 22.19）"


_VERSION_CACHE: dict[str, tuple[str, str | None]] = {}


def get_pi_version_sync() -> str | None:
    cmd, mode, _ = resolve_pi_command()
    cache_key = json.dumps(cmd) if cmd else "none"
    if cache_key in _VERSION_CACHE:
        return _VERSION_CACHE[cache_key][0]
    version = None
    if cmd:
        import subprocess

        try:
            proc = subprocess.run(cmd + ["--version"], capture_output=True, text=True, timeout=10)
            out = (proc.stdout or proc.stderr or "").strip().splitlines()
            version = out[0].strip() if out else None
        except Exception:
            version = None
    _VERSION_CACHE[cache_key] = (version or "", None)
    return version


def get_pi_status() -> dict:
    cmd, mode, error = resolve_pi_command()
    version = get_pi_version_sync() if cmd else None
    return {
        "available": bool(cmd),
        "version": version,
        "mode": mode,
        "error": error,
    }


def build_pi_process_env(page_id: str, key_env_values: dict[str, str], extra_env: dict[str, str] | None = None) -> dict[str, str]:
    env = dict(os.environ)
    pi_agent_dir = get_pi_agent_dir()
    pi_session_dir = get_pi_session_dir()
    pi_agent_dir.mkdir(parents=True, exist_ok=True)
    pi_session_dir.mkdir(parents=True, exist_ok=True)

    env["PI_CODING_AGENT_DIR"] = str(pi_agent_dir)
    env["PI_OFFLINE"] = "1"
    env["PI_TELEMETRY"] = "0"
    env["PI_SKIP_VERSION_CHECK"] = "1"
    env["WMCANVAS_API_BASE"] = os.environ.get("WMCANVAS_API_BASE", "http://127.0.0.1:8000")
    env["WMCANVAS_CURRENT_PAGE_ID"] = page_id
    env.update(key_env_values)
    if extra_env:
        env.update(extra_env)
    return env


def build_pi_args(model_ref: dict, session_file: str | None = None, session_dir: str | None = None) -> list[str]:
    base_cmd, _, error = resolve_pi_command()
    if not base_cmd:
        raise RuntimeError(error or "Pi 运行时不可用")
    args = list(base_cmd) + [
        "--mode", "rpc",
        "--session-dir", session_dir or str(get_pi_session_dir()),
        "-ne", "-ns", "-nc", "-np", "-nbt",
        "-e", str(EXTENSION_PATH),
        "-e", str(SKILL_EXTENSION_PATH),
        "-e", str(MCP_EXTENSION_PATH),
        "-e", str(PROPOSAL_EXTENSION_PATH),
        "-e", str(WINMALE_EXTENSION_PATH),
        "-e", "builtin:mcp",
        "-e", "builtin:tool-search",
        "-e", "builtin:codemode",
        "--append-system-prompt", str(SYSTEM_PROMPT_PATH),
    ]
    slug = model_ref.get("slug")
    model_id = model_ref.get("modelId")
    if slug:
        args += ["--provider", str(slug)]
    if model_id:
        args += ["--model", str(model_id)]
    if session_file:
        args += ["--session", session_file]
    return args
