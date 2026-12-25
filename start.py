#!/usr/bin/env python3
"""WmCanvas 一键环境配置与服务启动脚本（Windows / macOS / Linux，纯标准库）。

用法:
    python start.py                  # 按需安装/更新依赖并启动全部服务
    python3 start.py                 # macOS / Linux 推荐入口（若 python3 < 3.11 会自动寻找 3.12/3.11 重启自身）
    python start.py --force-setup    # 强制重新安装全部依赖后启动
    python start.py --setup-only     # 只配置环境，不启动服务
    python start.py --no-setup       # 跳过环境检查与安装，直接启动
    python start.py --stop           # 停止并释放 8000 / 8010 / 5188 端口
    python start.py --check          # 仅检查系统前置工具版本
"""
from __future__ import annotations

import argparse
import atexit
import hashlib
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BACKEND_DIR = ROOT / "backend"
FRONTEND_DIR = ROOT / "frontend"
AGENT_DIR = ROOT / "agent-runtime"
VENV_DIR = ROOT / ".venv"
STATE_PATH = VENV_DIR / ".wmcanvas-setup.json"

BACKEND_HOST = "127.0.0.1"
BACKEND_PORT = 8000
FRONTEND_PORT = 5188
IS_WINDOWS = os.name == "nt"

# wmshare Python SDK 默认安装源固定到 v4.52.0 的 commit（与 backend/requirements.txt 锁文件保持一致）
WMSHARE_GIT_URL = "git+https://github.com/open-winmale/wmshare.git@71f46a834b3b4fb3fd5b9f0833a208305ff9a3e9"
MIN_NODE_VERSION = (22, 19, 0)
MIN_PYTHON_VERSION = (3, 11)

_children: list[dict] = []
_children_lock = threading.Lock()
_cleanup_done = False
_stop_event = threading.Event()


def log(msg: str) -> None:
    print(f"[start] {msg}", flush=True)


def venv_python() -> Path:
    return VENV_DIR / ("Scripts/python.exe" if IS_WINDOWS else "bin/python")


def tool_cmd(name: str) -> str:
    if IS_WINDOWS and name in ("npm", "pnpm", "corepack"):
        return f"{name}.cmd"
    return name


def prepare_process_path() -> None:
    extras: list[Path] = []
    if not IS_WINDOWS:
        home = Path.home()
        extras = [
            Path("/opt/homebrew/bin"),
            Path("/opt/homebrew/sbin"),
            Path("/usr/local/bin"),
            Path("/usr/sbin"),
            home / ".local/share/pnpm",
            home / "Library/pnpm",
            home / ".local/bin",
            home / ".volta/bin",
        ]
    current = os.environ.get("PATH", "")
    parts = current.split(os.pathsep) if current else []
    prepend: list[str] = []
    for p in extras:
        s = str(p)
        if p.exists() and s not in parts and s not in prepend:
            prepend.append(s)
    if prepend:
        os.environ["PATH"] = os.pathsep.join(prepend + parts)


def parse_version_tuple(text: str) -> tuple[int, ...] | None:
    m = re.search(r"(\d+)\.(\d+)(?:\.(\d+))?", text or "")
    if not m:
        return None
    return (int(m.group(1)), int(m.group(2)), int(m.group(3) or 0))


def version_at_least(found: tuple[int, ...], minimum: tuple[int, ...]) -> bool:
    a = list(found) + [0] * (len(minimum) - len(found))
    b = list(minimum) + [0] * (len(found) - len(minimum))
    return tuple(a) >= tuple(b)


def ensure_python_version() -> None:
    if sys.version_info[:2] >= MIN_PYTHON_VERSION:
        return
    names = ["python3.13", "python3.12", "python3.11"]
    candidates: list[str] = []
    for name in names:
        found = shutil.which(name)
        if found:
            candidates.append(found)
    if not IS_WINDOWS:
        for base in ("/opt/homebrew/bin", "/usr/local/bin"):
            for name in names:
                p = Path(base) / name
                if p.is_file():
                    candidates.append(str(p))
    for cand in candidates:
        probe = subprocess.run(
            [cand, "-c", "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        if probe.returncode == 0:
            script = str(Path(__file__).resolve())
            log(f"当前解释器 Python {sys.version_info.major}.{sys.version_info.minor} 低于 3.11，切换到 {cand}")
            os.execv(cand, [cand, script, *sys.argv[1:]])
    platform_hint = (
        "macOS 安装方式：brew install python@3.12（或访问 python.org 下载 3.12+），然后执行 python3.12 start.py"
        if sys.platform == "darwin"
        else "请安装 Python 3.11 及以上版本后重新运行"
    )
    raise RuntimeError(f"Python 版本需 >= 3.11，当前为 {sys.version_info.major}.{sys.version_info.minor}。\n{platform_hint}")


def run_capture(cmd: list[str], cwd: Path | None = None, timeout: int = 20) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        cwd=str(cwd or ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        shell=False,
    )


def run_step(label: str, cmd: list[str], cwd: Path | None = None) -> None:
    log(f"{label}：{' '.join(cmd[:4])} ...")
    result = subprocess.run(cmd, cwd=str(cwd or ROOT), shell=False)
    if result.returncode != 0:
        raise RuntimeError(f"{label} 失败（退出码 {result.returncode}）")


def check_node() -> str:
    node_bin = shutil.which("node")
    if not node_bin:
        hint = (
            "macOS 安装方式：brew install node@22（或 brew install node），也可使用 nvm install 22"
            if sys.platform == "darwin"
            else "请安装 Node.js 22.19+（https://nodejs.org/）"
        )
        raise RuntimeError(f"未找到 node。\n{hint}")
    out = run_capture(["node", "--version"]).stdout.strip()
    ver = parse_version_tuple(out)
    if not ver or not version_at_least(ver, MIN_NODE_VERSION):
        raise RuntimeError(f"Node 版本需 >= 22.19.0，当前为 {out}（Pi 运行时最低要求）")
    log(f"Node 版本满足要求：{out}")
    return node_bin


def check_git() -> None:
    if shutil.which("git"):
        return
    hint = "macOS 安装方式：xcode-select --install（或 brew install git）" if sys.platform == "darwin" else "请安装 Git 并加入 PATH"
    raise RuntimeError(f"安装 wmshare SDK 需要 git，但未在 PATH 中找到。\n{hint}")


def ensure_pnpm() -> str:
    for attempt in range(3):
        pnpm_bin = shutil.which(tool_cmd("pnpm"))
        if pnpm_bin:
            ver_out = run_capture([pnpm_bin, "--version"]).stdout.strip()
            ver = parse_version_tuple(ver_out)
            if ver and ver[0] >= 9:
                log(f"pnpm 版本满足要求：{ver_out}")
                return tool_cmd("pnpm")
            log(f"pnpm 版本为 {ver_out}，低于要求（>= 9），尝试升级")
        if attempt == 0 and shutil.which(tool_cmd("corepack")):
            log("尝试通过 corepack 启用 pnpm ...")
            subprocess.run([tool_cmd("corepack"), "enable"], cwd=str(ROOT), shell=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            continue
        if shutil.which(tool_cmd("npm")):
            run_step("全局安装 pnpm", [tool_cmd("npm"), "install", "-g", "pnpm@latest"])
            try:
                prefix = run_capture([tool_cmd("npm"), "config", "get", "prefix"]).stdout.strip()
                npm_bin_dir = Path(prefix) if IS_WINDOWS else Path(prefix) / "bin"
                os.environ["PATH"] = str(npm_bin_dir) + os.pathsep + os.environ.get("PATH", "")
            except Exception:
                pass
    raise RuntimeError("无法自动安装 pnpm（需要 >= 9）。请手动执行 npm install -g pnpm 后重试")


def sha256_file(path: Path) -> str:
    if not path.is_file():
        return ""
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def load_state() -> dict:
    try:
        if STATE_PATH.is_file():
            return json.loads(STATE_PATH.read_text(encoding="utf-8"))
    except Exception:
        pass
    return {}


def save_state(state: dict) -> None:
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATE_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, STATE_PATH)


def parse_netstat_output(text: str, port: int) -> list[int]:
    pids: set[int] = set()
    suffix = f":{port}"
    for line in (text or "").splitlines():
        parts = line.split()
        if len(parts) < 5 or parts[0].upper() not in ("TCP", "TCPv6"):
            continue
        local = parts[1]
        state = parts[3].upper()
        if state == "LISTENING" and local.lower().endswith(suffix.lower()):
            try:
                pid = int(parts[4])
                if pid > 0 and pid != os.getpid():
                    pids.add(pid)
            except ValueError:
                continue
    return sorted(pids)


def parse_lsof_pids(text: str) -> list[int]:
    pids: set[int] = set()
    for line in (text or "").splitlines():
        line = line.strip()
        if line.isdigit():
            pid = int(line)
            if pid > 0 and pid != os.getpid():
                pids.add(pid)
    return sorted(pids)


def read_sandbox_port() -> int:
    env_file = ROOT / ".env"
    if env_file.is_file():
        for line in env_file.read_text(encoding="utf-8", errors="ignore").splitlines():
            stripped = line.strip()
            if stripped.startswith("SANDBOX_PORT="):
                try:
                    return int(stripped.split("=", 1)[1].strip().strip('"').strip("'"))
                except ValueError:
                    pass
    return 8010


def port_is_listening(port: int, host: str = "127.0.0.1") -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.3):
            return True
    except OSError:
        return False


def find_listening_pids(port: int) -> list[int]:
    if IS_WINDOWS:
        try:
            out = subprocess.run(["netstat", "-ano", "-p", "TCP"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, errors="replace", timeout=10)
            return parse_netstat_output(out.stdout or "", port)
        except Exception:
            return []
    lsof = shutil.which("lsof") or ("/usr/sbin/lsof" if Path("/usr/sbin/lsof").is_file() else "")
    if not lsof:
        return []
    try:
        out = subprocess.run([lsof, "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-t"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, timeout=10)
        return parse_lsof_pids(out.stdout or "")
    except Exception:
        return []


def kill_external_pids(pids: list[int]) -> None:
    if not pids:
        return
    if IS_WINDOWS:
        for pid in pids:
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, shell=False)
        return
    for pid in pids:
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    deadline = time.time() + 3.0
    remaining = list(pids)
    while remaining and time.time() < deadline:
        time.sleep(0.1)
        still = []
        for pid in remaining:
            try:
                os.kill(pid, 0)
                still.append(pid)
            except ProcessLookupError:
                pass
            except PermissionError:
                pass
        remaining = still
    for pid in remaining:
        try:
            os.kill(pid, signal.SIGKILL)
        except Exception:
            pass


def free_project_ports(ports: list[int]) -> None:
    for port in sorted(set(ports)):
        pids = find_listening_pids(port)
        if pids:
            log(f"端口 {port} 被进程 {pids} 占用，正在释放 ...")
            kill_external_pids(pids)
    deadline = time.time() + 5.0
    while time.time() < deadline:
        if not any(port_is_listening(p) for p in ports):
            return
        time.sleep(0.15)
    busy = [p for p in ports if port_is_listening(p)]
    if busy:
        log(f"警告：以下端口仍被占用，可能影响启动：{busy}")


def wmshare_install_spec(local_flag: bool) -> tuple[list[str], str]:
    sibling = ROOT.parent / "wmshare"
    local_pyproject = sibling / "pyproject.toml"
    spec = os.environ.get("WMCANVAS_WMSHARE_SPEC", "").strip()
    if local_flag:
        if not local_pyproject.is_file():
            raise RuntimeError(f"--local-wmshare 指定了本地仓库，但未找到 {local_pyproject}")
        return ["-e", str(sibling)], f"editable:{sibling}"
    if spec:
        return [spec], f"custom:{spec}"
    if local_pyproject.is_file():
        return ["-e", str(sibling)], f"editable:{sibling}"
    return [WMSHARE_GIT_URL], f"git:{WMSHARE_GIT_URL}"


def venv_has_wmshare(py: Path) -> bool:
    r = subprocess.run([str(py), "-c", "import wmshare"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return r.returncode == 0


def venv_backend_deps_ok(py: Path) -> bool:
    code = "import fastapi, uvicorn, pydantic, sqlalchemy, httpx, pandas, pypdf, openpyxl"
    r = subprocess.run([str(py), "-c", code], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return r.returncode == 0


def setup_environment(force: bool = False, local_wmshare: bool = False) -> None:
    py = venv_python()
    if not py.is_file():
        run_step("创建 Python 虚拟环境 .venv", [sys.executable, "-m", "venv", str(VENV_DIR)], ROOT)

    state = load_state()
    next_state = dict(state)
    req_file = BACKEND_DIR / "requirements.txt"
    req_hash = sha256_file(req_file)
    pip_cmd = [str(py), "-m", "pip"]

    if force or state.get("requirements_hash") != req_hash or not venv_backend_deps_ok(py):
        run_step("升级 pip", [*pip_cmd, "install", "--upgrade", "pip"], ROOT)
        run_step("安装后端 Python 依赖", [*pip_cmd, "install", "-r", str(req_file)], ROOT)
        next_state["requirements_hash"] = req_hash
    else:
        log("后端 Python 依赖已就绪，跳过安装（使用 --force-setup 可强制重装）")

    spec_args, spec_key = wmshare_install_spec(local_wmshare)
    if force or state.get("wmshare_spec") != spec_key or not venv_has_wmshare(py):
        if not spec_key.startswith("editable:"):
            check_git()
        run_step("安装 wmshare Python SDK", [*pip_cmd, "install", *spec_args], ROOT)
        next_state["wmshare_spec"] = spec_key
    else:
        log(f"wmshare SDK 已就绪（{spec_key}），跳过安装")

    env_path = ROOT / ".env"
    if not env_path.exists() and (ROOT / ".env.example").is_file():
        shutil.copyfile(ROOT / ".env.example", env_path)
        log("已根据 .env.example 创建 .env（未填凭证时自动使用匿名公共池额度）")

    pnpm = ensure_pnpm()
    front_lock = FRONTEND_DIR / "pnpm-lock.yaml"
    front_hash = sha256_file(front_lock)
    modules_yaml = FRONTEND_DIR / "node_modules" / ".modules.yaml"
    vendor_js = BACKEND_DIR / "app" / "static" / "sandbox" / "vendor" / "echarts.min.js"
    if force or state.get("frontend_lock_hash") != front_hash or not modules_yaml.is_file():
        run_step("安装前端依赖 (pnpm install)", [pnpm, "--dir", str(FRONTEND_DIR), "install"], ROOT)
    else:
        log("前端依赖已就绪，跳过安装")
    run_step("同步沙箱 ECharts 静态资源", ["node", str(ROOT / "scripts" / "sync-vendor.mjs")], ROOT)
    if vendor_js.is_file():
        next_state["frontend_lock_hash"] = front_hash

    agent_pkg = AGENT_DIR / "node_modules" / "@earendil-works" / "pi-coding-agent" / "package.json"
    agent_lock = AGENT_DIR / "package-lock.json"
    agent_hash = sha256_file(agent_lock)
    if force or state.get("agent_lock_hash") != agent_hash or not agent_pkg.is_file():
        npm = tool_cmd("npm")
        if not shutil.which(npm):
            raise RuntimeError("未找到 npm（需随 Node.js 一起安装）")
        run_step("安装内置 AI 运行时 (agent-runtime npm ci)", [npm, "ci", "--ignore-scripts"], AGENT_DIR)
        next_state["agent_lock_hash"] = agent_hash
    else:
        log("内置 AI 运行时依赖已就绪，跳过安装")

    save_state(next_state)
    log("环境配置完成")


def _stream_output(proc: subprocess.Popen, tag: str) -> None:
    try:
        stream = proc.stdout
        if stream is None:
            return
        for line in stream:
            print(f"[{tag}] {line.rstrip()}", flush=True)
    except Exception:
        pass


def spawn_service(tag: str, cmd: list[str], cwd: Path) -> subprocess.Popen:
    kwargs: dict = {
        "cwd": str(cwd),
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.STDOUT,
        "bufsize": 1,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
        "shell": False,
    }
    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    kwargs["env"] = env
    if IS_WINDOWS:
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        kwargs["start_new_session"] = True
    proc = subprocess.Popen(cmd, **kwargs)
    with _children_lock:
        _children.append({"tag": tag, "proc": proc, "pid": proc.pid})
    threading.Thread(target=_stream_output, args=(proc, tag), daemon=True).start()
    log(f"{tag} 已启动 (PID={proc.pid})")
    return proc


def _pgroup_exists(pgid: int) -> bool:
    try:
        os.killpg(pgid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except Exception:
        return False


def terminate_children(timeout: float = 5.0) -> None:
    global _cleanup_done
    with _children_lock:
        entries = list(_children)
        _children.clear()
    if not entries:
        return

    for entry in entries:
        proc: subprocess.Popen = entry["proc"]
        if proc.poll() is not None:
            continue
        try:
            if IS_WINDOWS:
                proc.send_signal(signal.CTRL_BREAK_EVENT)
            else:
                os.killpg(entry["pid"], signal.SIGTERM)
        except Exception:
            try:
                proc.terminate()
            except Exception:
                pass

    deadline = time.time() + timeout
    while time.time() < deadline:
        alive = []
        for entry in entries:
            proc = entry["proc"]
            if proc.poll() is not None:
                continue
            if not IS_WINDOWS and _pgroup_exists(entry["pid"]):
                alive.append(entry)
            elif IS_WINDOWS:
                alive.append(entry)
        if not alive:
            log("所有服务进程已退出")
            return
        time.sleep(0.15)

    log("部分进程未及时退出，正在强制清理进程树 ...")
    for entry in entries:
        proc: subprocess.Popen = entry["proc"]
        if IS_WINDOWS:
            subprocess.run(["taskkill", "/PID", str(entry["pid"]), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, shell=False)
        else:
            try:
                os.killpg(entry["pid"], signal.SIGKILL)
            except Exception:
                pass
        try:
            proc.wait(timeout=3)
        except Exception:
            pass


def cleanup(sandbox_port: int) -> None:
    global _cleanup_done
    if _cleanup_done:
        return
    _cleanup_done = True
    terminate_children()
    for port in (BACKEND_PORT, sandbox_port, FRONTEND_PORT):
        pids = find_listening_pids(port)
        if pids:
            log(f"收尾释放端口 {port}（残留 PID {pids}） ...")
            kill_external_pids(pids)
    remaining = [p for p in (BACKEND_PORT, sandbox_port, FRONTEND_PORT) if port_is_listening(p)]
    if remaining:
        log(f"警告：端口仍被占用 {remaining}")
    else:
        log(f"端口已全部释放：{BACKEND_PORT} / {sandbox_port} / {FRONTEND_PORT}")


def http_ready(url: str) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=1.5) as resp:
            return 200 <= getattr(resp, "status", 200) < 300
    except Exception:
        return False


def install_signal_handlers() -> None:
    def handler(signum, _frame):
        _stop_event.set()

    signal.signal(signal.SIGINT, handler)
    signal.signal(signal.SIGTERM, handler)
    if hasattr(signal, "SIGHUP"):
        try:
            signal.signal(signal.SIGHUP, handler)
        except Exception:
            pass
    if IS_WINDOWS and hasattr(signal, "SIGBREAK"):
        try:
            signal.signal(signal.SIGBREAK, handler)
        except Exception:
            pass


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="WmCanvas 一键配置所有环境并启动服务（Windows / macOS / Linux）")
    parser.add_argument("--setup-only", action="store_true", help="仅配置环境，不启动服务")
    parser.add_argument("--no-setup", action="store_true", help="跳过依赖检查与安装，直接启动服务")
    parser.add_argument("--force-setup", action="store_true", help="忽略缓存标记，强制重新安装依赖")
    parser.add_argument("--local-wmshare", action="store_true", help="强制使用同级目录 ../wmshare 的 editable 本地 SDK")
    parser.add_argument("--stop", action="store_true", help="停止并释放项目占用的端口后退出")
    parser.add_argument("--check", action="store_true", help="仅检查 Python / Node / pnpm / git 版本后退出")
    parser.add_argument("--open", action="store_true", help="启动完成后自动打开浏览器")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    prepare_process_path()
    ensure_python_version()

    sandbox_port = read_sandbox_port()
    project_ports = [BACKEND_PORT, sandbox_port, FRONTEND_PORT]

    if args.stop:
        log("正在停止项目服务并释放端口 ...")
        free_project_ports(project_ports)
        log("已执行停止与端口释放")
        return 0

    if args.check:
        ensure_python_version()
        log(f"Python 版本满足要求：{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}")
        check_node()
        ensure_pnpm()
        log("环境前置检查全部通过")
        return 0

    try:
        check_node()
        if not args.no_setup:
            setup_environment(force=args.force_setup, local_wmshare=args.local_wmshare)
        else:
            ensure_pnpm()
    except Exception as exc:
        log(f"环境配置失败：{exc}")
        return 1

    if args.setup_only:
        return 0

    py = venv_python()
    if not py.is_file():
        log(f"未找到虚拟环境解释器：{py}（请勿搭配 --no-setup 首次运行）")
        return 1

    install_signal_handlers()
    atexit.register(lambda: cleanup(sandbox_port))

    log("检查并清理项目端口占用 ...")
    free_project_ports(project_ports)
    _stop_event.clear()

    global _cleanup_done
    _cleanup_done = False

    try:
        spawn_service("后端", [str(py), "-m", "uvicorn", "app.main:app", "--host", BACKEND_HOST, "--port", str(BACKEND_PORT)], BACKEND_DIR)
        pnpm = tool_cmd("pnpm")
        spawn_service("前端", [pnpm, "--dir", str(FRONTEND_DIR), "dev", "--host", BACKEND_HOST, "--port", str(FRONTEND_PORT), "--strictPort"], ROOT)

        log("等待后端与前端服务就绪 ...")
        deadline = time.time() + 60
        backend_ok = False
        frontend_ok = False
        while time.time() < deadline and not _stop_event.is_set():
            if not backend_ok:
                backend_ok = http_ready(f"http://{BACKEND_HOST}:{BACKEND_PORT}/api/health")
            if not frontend_ok:
                frontend_ok = http_ready(f"http://{BACKEND_HOST}:{FRONTEND_PORT}/")
            if backend_ok and frontend_ok:
                break
            for entry in list(_children):
                if entry["proc"].poll() is not None:
                    log(f"{entry['tag']} 服务进程提前退出（退出码 {entry['proc'].returncode}）")
                    return 1
            time.sleep(0.5)

        if not (backend_ok and frontend_ok):
            log(f"服务启动超时（backend_ok={backend_ok}, frontend_ok={frontend_ok}）")
            return 1

        print("", flush=True)
        print("=" * 52, flush=True)
        print("  WmCanvas 已启动", flush=True)
        print(f"  前端界面 :  http://{BACKEND_HOST}:{FRONTEND_PORT}/p/page-main", flush=True)
        print(f"  后端 API :  http://{BACKEND_HOST}:{BACKEND_PORT}/docs", flush=True)
        print(f"  沙箱服务 :  http://{BACKEND_HOST}:{sandbox_port}  (随主后端进程启动)", flush=True)
        print("  按 Ctrl+C 退出，将自动关闭全部进程并释放端口", flush=True)
        print("=" * 52, flush=True)
        print("", flush=True)

        if args.open:
            import webbrowser
            webbrowser.open(f"http://{BACKEND_HOST}:{FRONTEND_PORT}/p/page-main")

        while not _stop_event.wait(0.4):
            for entry in list(_children):
                if entry["proc"].poll() is not None:
                    log(f"{entry['tag']} 服务进程意外退出（退出码 {entry['proc'].returncode}），正在停止其余服务 ...")
                    return 1
        log("收到退出信号，正在停止服务 ...")
        return 0
    except KeyboardInterrupt:
        log("收到 Ctrl+C，正在停止服务 ...")
        return 0
    finally:
        cleanup(sandbox_port)


if __name__ == "__main__":
    sys.exit(main())
