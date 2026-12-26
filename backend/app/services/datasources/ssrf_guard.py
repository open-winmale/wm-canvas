from __future__ import annotations

import ipaddress
import socket
from typing import Any
from urllib.parse import urljoin, urlsplit, urlunsplit

import httpx

from app.services.datasources.base import DataQueryError

DEFAULT_SECURITY: dict[str, Any] = {
    "allowPrivateNetwork": False,
    "allowInsecureHttp": False,
    "allowedHosts": [],
    "maxResponseBytes": 5 * 1024 * 1024,
    "maxTimeoutSec": 30.0,
}

SENSITIVE_HEADERS = {"authorization", "cookie", "proxy-authorization", "x-api-key", "x-auth-token"}
BLOCKED_HOSTNAMES = {"metadata.google.internal", "metadata.google", "169.254.169.254"}


def _normalize_security(security: dict[str, Any] | None) -> dict[str, Any]:
    out = dict(DEFAULT_SECURITY)
    for k, v in (security or {}).items():
        out[k] = v
    return out


def _is_private_ip(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return True
    mapped = getattr(ip, "ipv4_mapped", None)
    if mapped is not None:
        ip = mapped
    return bool(ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified)


def _check_host_ip(host: str, allow_private: bool) -> None:
    if host.lower() in BLOCKED_HOSTNAMES or host.lower().startswith("169.254."):
        raise DataQueryError("目标地址属于云元数据或链路本地保留地址，禁止访问", status_code=403, code="ssrf_blocked_host")
    try:
        infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise DataQueryError(f"无法解析域名 {host}，请检查地址是否正确", status_code=400, code="dns_resolve_failed") from exc
    ips = sorted({info[4][0] for info in infos if info and info[4]})
    for ip_s in ips:
        if not allow_private and _is_private_ip(ip_s):
            raise DataQueryError(
                f"目标地址 {host} 解析到内网/回环 IP（{ip_s}），默认禁止访问；如确为本机或内网可信服务，请在配置中显式勾选允许内网访问",
                status_code=403,
                code="ssrf_private_ip_blocked",
            )


def validate_url_security(url: str, security: dict[str, Any] | None = None) -> str:
    sec = _normalize_security(security)
    raw = (url or "").strip()
    try:
        parts = urlsplit(raw)
    except Exception as exc:
        raise DataQueryError(f"URL 解析失败：{exc}", status_code=400, code="invalid_url") from exc
    scheme = (parts.scheme or "").lower()
    if scheme not in ("http", "https"):
        raise DataQueryError("仅允许 http/https 协议的 URL", status_code=400, code="url_scheme_not_allowed")
    host = (parts.hostname or "").lower()
    if not host:
        raise DataQueryError("URL 缺少主机名", status_code=400, code="invalid_url")
    if parts.username or parts.password:
        raise DataQueryError("URL 中不允许内嵌用户名或密码（userinfo）", status_code=400, code="url_userinfo_forbidden")

    allow_private = bool(sec.get("allowPrivateNetwork"))
    allow_http = bool(sec.get("allowInsecureHttp"))
    is_loopback = host in ("localhost", "127.0.0.1", "::1")

    if scheme == "http" and not (allow_http or (is_loopback and allow_private)):
        raise DataQueryError("非加密 HTTP 请求默认禁止（存在明文泄露风险），请使用 HTTPS，或由用户在审批中显式允许 HTTP", status_code=400, code="insecure_http_forbidden")

    allowed_hosts = [str(h).strip().lower() for h in (sec.get("allowedHosts") or []) if str(h).strip()]
    if allowed_hosts and host not in allowed_hosts:
        raise DataQueryError(f"目标域名 {host} 不在该数据源允许的域名白名单内", status_code=403, code="host_not_in_allowlist")

    _check_host_ip(host, allow_private)

    clean = urlunsplit((scheme, parts.netloc, parts.path or "", parts.query, ""))
    return clean


def safe_http_request(
    method: str,
    url: str,
    *,
    headers: dict[str, str] | None = None,
    params: dict[str, Any] | None = None,
    json_body: Any = None,
    security: dict[str, Any] | None = None,
    timeout_sec: float | None = None,
    extra_allowed_hosts: list[str] | None = None,
) -> tuple[int, str, bytes]:
    m = (method or "GET").upper()
    if m not in ("GET", "POST"):
        raise DataQueryError("白名单数据网关仅允许 GET 或 POST 只读取数方法", status_code=405, code="method_not_allowed")

    sec = _normalize_security(security)
    parts = urlsplit(url.strip())
    initial_host = (parts.hostname or "").lower()
    allowed = {str(h).strip().lower() for h in (sec.get("allowedHosts") or []) if str(h).strip()}
    allowed.add(initial_host)
    for h in (extra_allowed_hosts or []):
        allowed.add(str(h).strip().lower())

    eff_sec = {**sec, "allowedHosts": sorted(allowed)}
    current_url = validate_url_security(url, eff_sec)
    max_bytes = int(sec.get("maxResponseBytes") or DEFAULT_SECURITY["maxResponseBytes"])
    max_bytes = max(4096, min(max_bytes, 20 * 1024 * 1024))
    timeout = float(timeout_sec or sec.get("maxTimeoutSec") or 20.0)
    timeout = max(2.0, min(timeout, float(sec.get("maxTimeoutSec") or 30.0)))

    cur_headers = {str(k): str(v) for k, v in (headers or {}).items()}
    cur_method = m
    cur_json = json_body

    try:
        with httpx.Client(follow_redirects=False, timeout=timeout) as client:
            for hop in range(4):
                req_kwargs: dict[str, Any] = {"headers": cur_headers}
                if hop == 0:
                    if params:
                        req_kwargs["params"] = params
                if cur_method == "POST" and cur_json is not None:
                    req_kwargs["json"] = cur_json

                with client.stream(cur_method, current_url, **req_kwargs) as resp:
                    if resp.status_code in (301, 302, 303, 307, 308):
                        location = resp.headers.get("location") or ""
                        if not location:
                            raise DataQueryError("上游返回重定向但缺少 Location", status_code=502, code="redirect_missing_location")
                        next_url = urljoin(current_url, location)
                        next_parts = urlsplit(next_url)
                        next_host = (next_parts.hostname or "").lower()
                        next_url = validate_url_security(next_url, eff_sec)
                        if next_host != (urlsplit(current_url).hostname or "").lower():
                            cur_headers = {k: v for k, v in cur_headers.items() if k.lower() not in SENSITIVE_HEADERS}
                            if next_method_for_303(cur_method, resp.status_code):
                                cur_method = "GET"
                                cur_json = None
                        current_url = next_url
                        continue

                    content_type = resp.headers.get("content-type", "")
                    chunks: list[bytes] = []
                    total = 0
                    for chunk in resp.iter_bytes():
                        total += len(chunk)
                        if total > max_bytes:
                            raise DataQueryError(
                                f"上游响应超过大小上限（{max_bytes // 1024}KB），已中止读取以保护服务",
                                status_code=502,
                                code="response_too_large",
                            )
                        chunks.append(chunk)
                    body = b"".join(chunks)
                    if resp.status_code >= 400:
                        preview = body.decode("utf-8", errors="replace")[:200].strip()
                        raise DataQueryError(
                            f"上游接口返回 HTTP {resp.status_code}{('：' + preview) if preview else ''}",
                            status_code=502,
                            code="http_status_error",
                            retryable=resp.status_code >= 500 or resp.status_code == 429,
                        )
                    return resp.status_code, content_type, body

            raise DataQueryError("上游重定向次数超过 3 次，已停止跟随", status_code=502, code="too_many_redirects")
    except DataQueryError:
        raise
    except httpx.TimeoutException as exc:
        raise DataQueryError("请求上游数据接口超时", status_code=504, code="timeout", hint="可增大超时或稍后重试", retryable=True) from exc
    except httpx.HTTPError as exc:
        raise DataQueryError(f"请求上游接口网络错误：{type(exc).__name__}", status_code=502, code="http_network_error", retryable=True) from exc


def next_method_for_303(method: str, status_code: int) -> bool:
    return status_code == 303 and method == "POST"
