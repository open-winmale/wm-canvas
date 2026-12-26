from __future__ import annotations

import io
import json
import os
import re
import threading
import time
import zipfile
from typing import Any

import httpx

from app.services.datasources.base import DataQueryError

HUB_CATALOG_URL = "https://open.winmale.com/api/skills"
DEFAULT_API_BASE = "https://api.winmale.com"

_TOKEN_LOCK = threading.Lock()
_TOKEN_CACHE: dict[str, Any] = {"token": "", "expires_at": 0.0}

_CATALOG_LOCK = threading.Lock()
_CATALOG_CACHE: dict[str, Any] = {"fetched_at": 0.0, "items": []}

ALLOWED_PACK_TEXT_EXTS = {".md", ".markdown", ".txt", ".json", ".csv", ".yaml", ".yml"}
SKILL_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,79}$")


def _api_base() -> str:
    env_base = (os.environ.get("WINMALE_API_BASE") or "").strip()
    if env_base:
        return env_base.rstrip("/")
    try:
        from app.services import settings_service

        snap = settings_service.get_settings_snapshot()
        b = str(snap.get("base_url") or "").strip()
        if b:
            return b.rstrip("/")
    except Exception:
        pass
    return DEFAULT_API_BASE


def _client_creds() -> tuple[str, str]:
    cid = (os.environ.get("WINMALE_CLIENT_ID") or "").strip()
    sec = (os.environ.get("WINMALE_API_KEY") or os.environ.get("WINMALE_CLIENT_SECRET") or "").strip()
    if cid and sec:
        return cid, sec
    try:
        from app.services import settings_service

        snap = settings_service.get_settings_snapshot()
        return str(snap.get("client_id") or "").strip(), str(snap.get("client_secret") or "").strip()
    except Exception:
        return "", ""


def _get_access_token(force_refresh: bool = False) -> str:
    cid, secret = _client_creds()
    if not (cid and secret):
        return ""
    now = time.time()
    with _TOKEN_LOCK:
        if not force_refresh and _TOKEN_CACHE["token"] and _TOKEN_CACHE["expires_at"] - now > 60:
            return str(_TOKEN_CACHE["token"])

    form = {"grant_type": "client_credentials", "client_id": cid, "client_secret": secret}
    try:
        with httpx.Client(timeout=20.0) as client:
            resp = client.post(f"{_api_base()}/v1/oauth/token", data=form, headers={"Content-Type": "application/x-www-form-urlencoded"})
    except httpx.HTTPError as exc:
        raise DataQueryError("连接 WinMale 认证服务失败（网络异常）", status_code=502, code="winmale_auth_network_error", retryable=True) from exc

    if resp.status_code >= 400:
        raise DataQueryError(
            f"WinMale 凭证换票失败（HTTP {resp.status_code}），请检查 Client ID 与 API Key 是否有效",
            status_code=502,
            code="winmale_auth_failed",
            hint="可在「设置 → Wmshare 数据源」中检查或重新填写开放平台凭证。",
        )
    try:
        doc = resp.json()
    except Exception as exc:
        raise DataQueryError("WinMale 认证服务返回格式异常", status_code=502, code="winmale_auth_bad_json") from exc
    inner = doc.get("data") if isinstance(doc.get("data"), dict) else {}
    token = str(doc.get("access_token") or inner.get("access_token") or "").strip()
    expires_in = int(doc.get("expires_in") or inner.get("expires_in") or 3600)
    if not token:
        raise DataQueryError("WinMale 认证未返回访问令牌，请确认凭证有效", status_code=502, code="winmale_auth_no_token")
    with _TOKEN_LOCK:
        _TOKEN_CACHE["token"] = token
        _TOKEN_CACHE["expires_at"] = time.time() + max(60, expires_in)
    return token


def _looks_auth_fail(status_code: int, doc: Any) -> bool:
    if status_code == 401:
        return True
    if isinstance(doc, dict):
        err = doc.get("error") if isinstance(doc.get("error"), dict) else {}
        code = str(err.get("code") or doc.get("code") or "").upper()
        return code in ("UNAUTHORIZED", "INVALID_TOKEN", "AUTH_FAILED")
    return False


def post_openapi(path: str, payload: dict[str, Any], timeout: float = 60.0) -> dict[str, Any]:
    url = f"{_api_base()}{path}"
    token = _get_access_token()

    for attempt in range(2):
        headers = {
            "User-Agent": "wmcanvas-skillhub/1.0",
            "X-WM-Client": "wmcanvas-skillhub/1.0",
            "Content-Type": "application/json",
        }
        if token:
            headers["Authorization"] = f"Bearer {token}"
        try:
            with httpx.Client(timeout=timeout) as client:
                resp = client.post(url, json=payload, headers=headers)
        except httpx.TimeoutException as exc:
            raise DataQueryError("请求 WinMale OpenAPI 超时，可稍后重试", status_code=504, code="winmale_timeout", retryable=True) from exc
        except httpx.HTTPError as exc:
            raise DataQueryError("请求 WinMale OpenAPI 网络异常", status_code=502, code="winmale_network_error", retryable=True) from exc

        try:
            doc = resp.json()
        except Exception:
            doc = {"raw": resp.text[:300]}

        if attempt == 0 and token and _looks_auth_fail(resp.status_code, doc):
            token = _get_access_token(force_refresh=True)
            continue

        is_err = resp.status_code >= 400 or (isinstance(doc, dict) and doc.get("success") is False)
        if is_err:
            err_obj = doc.get("error") if isinstance(doc, dict) and isinstance(doc.get("error"), dict) else {}
            detail = doc.get("detail") if isinstance(doc, dict) else None
            msg = str(err_obj.get("message") or (detail.get("message") if isinstance(detail, dict) else "") or (detail if isinstance(detail, str) else "") or doc.get("message") or f"HTTP {resp.status_code}")[:400]
            code = str(err_obj.get("code") or "winmale_api_error")[:80]
            status = resp.status_code if resp.status_code in (400, 401, 403, 404, 429) else 502
            hint = None
            if resp.status_code in (401, 403) or "quota" in msg.lower() or "积分" in msg:
                hint = "若当前使用匿名公开池额度不足，可在「设置 → Wmshare 数据源」配置/确认开放平台 Client ID 与 API Key（WinMale 技能自动复用该凭证）。"
            raise DataQueryError(msg, status_code=status, code=code, hint=hint, retryable=resp.status_code in (408, 429) or resp.status_code >= 500)

        return doc if isinstance(doc, dict) else {"data": doc}

    raise DataQueryError("WinMale OpenAPI 认证重试失败", status_code=401, code="winmale_auth_retry_failed")


def _unwrap_data(doc: dict[str, Any], max_chars: int = 20000) -> Any:
    payload = doc.get("data") if "data" in doc else doc
    out: dict[str, Any]
    if isinstance(payload, dict):
        out = dict(payload)
    else:
        out = {"data": payload}
    if doc.get("skill_upgrade") is not None and "skill_upgrade" not in out:
        out["skill_upgrade"] = doc["skill_upgrade"]
    text = json.dumps(out, ensure_ascii=False, default=str)
    if len(text) > max_chars:
        return {
            "truncated": True,
            "note": f"返回数据超过 {max_chars} 字已截断。请缩小查询范围、减少 symbol 数量或用 include/fields 裁剪模块后重试。",
            "preview": text[:max_chars],
        }
    return out


def run_remote_skill(external_id: str, args: dict[str, Any] | None, symbol: str = "", market: str = "", skill_version: str = "") -> Any:
    body_args = dict(args or {})
    # 兼容模型照抄官方包装结构 {"args": {...}, "symbol": "..."} 的情况
    if isinstance(body_args.get("args"), dict):
        outer = body_args
        body_args = dict(outer["args"])
        if not symbol and outer.get("symbol"):
            symbol = str(outer["symbol"])
        if not market and outer.get("market"):
            market = str(outer["market"])

    payload: dict[str, Any] = {"args": body_args}
    if symbol:
        payload["symbol"] = symbol
    if market and not body_args.get("market"):
        body_args["market"] = market
    if skill_version:
        payload["skill_version"] = skill_version

    doc = post_openapi(f"/v1/skills/{external_id}/run", payload, timeout=90.0)
    return _unwrap_data(doc, max_chars=20000)


def run_discover(q: str, domains: list[str] | None = None, market: str = "", limit: int = 10) -> Any:
    payload: dict[str, Any] = {"q": q, "limit": max(1, min(int(limit or 10), 50))}
    if domains:
        payload["domains"] = list(domains)
    if market:
        payload["market"] = market
    doc = post_openapi("/v1/analysis/xs/discover", payload, timeout=45.0)
    return _unwrap_data(doc, max_chars=16000)


def run_xs_eval(code: str, symbol: str = "", market: str = "") -> Any:
    payload: dict[str, Any] = {"xs": code}
    if symbol:
        payload["symbol"] = symbol
    if market:
        payload["market"] = market
    if not symbol and not market:
        payload["market"] = "cn"
    doc = post_openapi("/v1/analysis/xs/eval", payload, timeout=90.0)
    return _unwrap_data(doc, max_chars=16000)


def fetch_hub_catalog(force_refresh: bool = False) -> list[dict[str, Any]]:
    now = time.time()
    with _CATALOG_LOCK:
        if not force_refresh and _CATALOG_CACHE["items"] and now - _CATALOG_CACHE["fetched_at"] < 300:
            return list(_CATALOG_CACHE["items"])

    try:
        with httpx.Client(timeout=20.0) as client:
            resp = client.get(HUB_CATALOG_URL, headers={"Accept": "application/json"})
    except httpx.HTTPError as exc:
        raise DataQueryError("获取 WinMale 官方技能目录失败（网络异常），可稍后点刷新重试", status_code=502, code="winmale_catalog_network_error", retryable=True) from exc
    if resp.status_code >= 400:
        raise DataQueryError(f"获取 WinMale 官方技能目录失败（HTTP {resp.status_code}）", status_code=502, code="winmale_catalog_http_error")
    doc = resp.json()
    data = doc.get("data") if isinstance(doc.get("data"), dict) else doc
    raw_skills = list(data.get("skills") or []) if isinstance(data, dict) else []
    raw_roles = list(data.get("roles") or []) if isinstance(data, dict) else []

    out: list[dict[str, Any]] = []
    for r in raw_skills + raw_roles:
        if not isinstance(r, dict) or not r.get("id"):
            continue
        rt = r.get("runtime") if isinstance(r.get("runtime"), dict) else {}
        sid = str(r.get("id"))
        out.append({
            "id": sid,
            "kind": "role" if sid.startswith("role-") else "skill",
            "name": str(r.get("name") or sid),
            "version": str(r.get("version") or ""),
            "summary": str(r.get("summary") or "")[:300],
            "description": str(r.get("description") or "")[:1200],
            "category": str(r.get("category") or ("角色专家" if sid.startswith("role-") else "官方技能")),
            "packUrl": str(r.get("pack_url") or ""),
            "packVersionUrl": str(r.get("pack_version_url") or r.get("pack_url") or ""),
            "runtimeMode": str(rt.get("mode") or ("role" if sid.startswith("role-") else "skill_run")),
            "anonymous": bool(r.get("anonymous")),
            "samplePrompts": [str(x) for x in (r.get("sample_prompts") or [])[:3]],
        })

    with _CATALOG_LOCK:
        _CATALOG_CACHE["items"] = list(out)
        _CATALOG_CACHE["fetched_at"] = time.time()
    return out


def download_pack_files(pack_url: str) -> dict[str, bytes]:
    if not pack_url.lower().startswith("https://"):
        raise ValueError("官方技能包下载地址必须是 HTTPS")

    try:
        with httpx.Client(timeout=30.0, follow_redirects=True) as client:
            resp = client.get(pack_url)
            if resp.status_code >= 400:
                raise ValueError(f"下载官方技能包失败（HTTP {resp.status_code}）")
            content = resp.content
    except httpx.HTTPError as exc:
        raise ValueError(f"下载官方技能包网络异常：{exc}") from exc

    if len(content) > 8 * 1024 * 1024:
        raise ValueError("官方技能压缩包超过 8MB 安全上限")
    try:
        zf = zipfile.ZipFile(io.BytesIO(content))
    except zipfile.BadZipFile as exc:
        raise ValueError("官方技能包不是有效的 zip 文件") from exc

    with zf:
        infos = [i for i in zf.infolist() if not i.is_dir()]
        if not infos or len(infos) > 300:
            raise ValueError("官方技能包文件为空或数量异常")
        clean: dict[str, zipfile.ZipInfo] = {}
        total = 0
        for info in infos:
            mode = (info.external_attr >> 16) & 0o170000
            if mode == 0o120000:
                raise ValueError("压缩包包含符号链接，已拒绝")
            fn = info.filename.replace("\\", "/")
            if fn.startswith("/") or ":" in fn or any(seg in ("", "..") for seg in fn.split("/")):
                raise ValueError(f"压缩包含非法路径：{info.filename}")
            total += int(info.file_size or 0)
            if total > 30 * 1024 * 1024:
                raise ValueError("官方技能包解压后体积过大")
            clean[fn] = info

        skill_entries = sorted([fn for fn in clean if fn.split("/")[-1] == "SKILL.md"], key=lambda f: (f.count("/"), len(f)))
        if not skill_entries:
            raise ValueError("官方技能包内未找到 SKILL.md")
        chosen = skill_entries[0]
        prefix = chosen[: -len("SKILL.md")]

        out: dict[str, bytes] = {}
        for fn in clean:
            if prefix and not fn.startswith(prefix):
                continue
            rel = fn[len(prefix) :]
            is_root_md = rel == "SKILL.md"
            is_ref = (rel.startswith("references/") or rel.startswith("examples/")) and not rel.endswith("/")
            if not (is_root_md or is_ref):
                continue
            from pathlib import Path

            if Path(rel).suffix.lower() not in ALLOWED_PACK_TEXT_EXTS:
                continue
            out[rel] = zf.open(clean[fn], "r").read()
        if "SKILL.md" not in out:
            raise ValueError("提取官方技能包 SKILL.md 失败")
        return out
