from __future__ import annotations

import base64
import hashlib
import os
import secrets
import threading
from pathlib import Path

from cryptography.fernet import Fernet
from dotenv import dotenv_values

APP_DIR = Path(__file__).resolve().parent
BACKEND_DIR = APP_DIR.parent
ROOT_DIR = BACKEND_DIR.parent
ENV_PATH = ROOT_DIR / ".env"
DATA_DIR = ROOT_DIR / "data"
DB_PATH = DATA_DIR / "app.db"
FRONTEND_DIST = ROOT_DIR / "frontend" / "dist"
SANDBOX_STATIC_DIR = APP_DIR / "static" / "sandbox"
SANDBOX_ORIGIN = "http://127.0.0.1:8010"

ENV_LOCK = threading.RLock()


def ensure_env_file() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with ENV_LOCK:
        values = dotenv_values(ENV_PATH) if ENV_PATH.exists() else {}
        if not values.get("APP_SECRET_KEY"):
            updates = {"APP_SECRET_KEY": secrets.token_urlsafe(32)}
            update_env_file(updates)
        elif not DB_PATH.parent.exists():
            DATA_DIR.mkdir(parents=True, exist_ok=True)


def update_env_file(updates: dict[str, str]) -> None:
    """Atomically merge keys into .env while preserving unrelated lines and comments."""
    with ENV_LOCK:
        existing = ENV_PATH.read_text(encoding="utf-8") if ENV_PATH.exists() else ""
        lines = existing.splitlines()
        remaining = dict(updates)
        out: list[str] = []
        for line in lines:
            stripped = line.strip()
            if stripped and not stripped.startswith("#") and "=" in line:
                key = line.split("=", 1)[0].strip()
                if key in remaining:
                    out.append(f"{key}={remaining.pop(key)}")
                    continue
            out.append(line)
        if out and out[-1].strip():
            pass
        for k, v in remaining.items():
            out.append(f"{k}={v}")
        tmp = ENV_PATH.with_suffix(f".env.tmp.{os.getpid()}")
        tmp.write_text("\n".join(out) + "\n", encoding="utf-8")
        os.replace(tmp, ENV_PATH)


def read_env_values() -> dict[str, str]:
    with ENV_LOCK:
        raw = dotenv_values(ENV_PATH) if ENV_PATH.exists() else {}
        merged: dict[str, str] = {}
        for k, v in raw.items():
            if v is not None:
                merged[k] = str(v)
        for k in ("WMSHARE_BASE_URL", "WMSHARE_CLIENT_ID", "WMSHARE_CLIENT_SECRET", "WMSHARE_DEFAULT_MARKET"):
            if os.environ.get(k):
                merged[k] = os.environ[k]
        merged.setdefault("WMSHARE_BASE_URL", "https://api.winmale.com")
        merged.setdefault("WMSHARE_DEFAULT_MARKET", "cn")
        return merged


def get_fernet() -> Fernet:
    secret = read_env_values().get("APP_SECRET_KEY") or "wmcanvas-default-secret-change-me"
    digest = base64.urlsafe_b64encode(hashlib.sha256(secret.encode("utf-8")).digest())
    return Fernet(digest)


def sandbox_url() -> str:
    env = read_env_values()
    host = env.get("SANDBOX_HOST", "127.0.0.1")
    port = env.get("SANDBOX_PORT", "8010")
    return f"http://{host}:{port}"


def sandbox_port() -> int:
    try:
        return int(read_env_values().get("SANDBOX_PORT", "8010"))
    except ValueError:
        return 8010


def sandbox_host() -> str:
    return read_env_values().get("SANDBOX_HOST", "127.0.0.1")
