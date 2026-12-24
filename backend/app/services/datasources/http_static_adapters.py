from __future__ import annotations

import csv
import io
import json
from typing import Any

import httpx

from app.services.datasources.base import DataQueryError
from app.services.datasources.wmshare_adapter import infer_shape, sanitize_value


def execute_http(
    config: dict[str, Any],
    secret: dict[str, Any],
    args: dict[str, Any],
) -> tuple[Any, dict[str, Any]]:
    base_url = str(config.get("url") or config.get("baseUrl") or "").strip()
    if not base_url:
        raise DataQueryError("HTTP 数据源缺少 url 配置", status_code=400, code="http_url_missing")

    method = str(args.get("method") or config.get("method") or "GET").upper()
    path = str(args.get("path") or "")
    url = base_url.rstrip("/") + "/" + path.lstrip("/") if path else base_url

    headers = {str(k): str(v) for k, v in (config.get("headers") or {}).items()}
    headers.update({str(k): str(v) for k, v in (secret.get("headers") or {}).items()})
    if secret.get("token") and "Authorization" not in headers:
        headers["Authorization"] = f"Bearer {secret['token']}"
    if args.get("headers") and isinstance(args["headers"], dict):
        headers.update({str(k): str(v) for k, v in args["headers"].items()})

    timeout = float(args.get("timeout") or config.get("timeout") or 20.0)
    special = {"method", "path", "headers", "timeout", "body", "params"}

    try:
        with httpx.Client(timeout=timeout, follow_redirects=True) as client:
            if method in ("GET", "DELETE"):
                params = dict(args.get("params") or args.get("query") or {k: v for k, v in args.items() if k not in special})
                resp = client.request(method, url, params=params, headers=headers)
            else:
                body = args.get("body") if "body" in args else config.get("body", {k: v for k, v in args.items() if k not in special})
                resp = client.request(method, url, json=body, headers=headers)
    except httpx.TimeoutException as exc:
        raise DataQueryError("HTTP 数据源请求超时", status_code=504, code="timeout", hint="增大 timeout 或稍后重试", retryable=True) from exc
    except httpx.HTTPError as exc:
        raise DataQueryError(f"HTTP 网络错误: {exc}", status_code=502, code="http_network_error", retryable=True) from exc

    if resp.status_code >= 400:
        raise DataQueryError(
            f"HTTP {resp.status_code}: {resp.text[:300]}",
            status_code=502,
            code="http_status_error",
            hint="请检查接口地址、鉴权参数与请求方法",
            retryable=resp.status_code >= 500 or resp.status_code == 429,
        )

    try:
        val = resp.json()
    except Exception:
        val = resp.text
    return sanitize_value(val), {"sourceType": "http", "operation": url, "httpStatus": resp.status_code}


def execute_static(config: dict[str, Any], args: dict[str, Any]) -> tuple[Any, dict[str, Any]]:
    raw = args["data"] if "data" in args else config.get("data")
    fmt = str(config.get("format") or "").lower()
    if isinstance(raw, str):
        s = raw.strip()
        if fmt == "csv" or (not fmt and "\n" in s and "," in s.splitlines()[0]):
            try:
                reader = csv.DictReader(io.StringIO(s))
                rows = list(reader)
                return sanitize_value(rows), {"sourceType": "static"}
            except Exception:
                pass
        if not fmt or fmt == "json":
            try:
                return sanitize_value(json.loads(s)), {"sourceType": "static"}
            except json.JSONDecodeError as exc:
                if fmt == "json":
                    raise DataQueryError(f"静态 JSON 解析失败: {exc}", status_code=400, code="static_json_invalid") from exc
        return raw, {"sourceType": "static"}
    return sanitize_value(raw), {"sourceType": "static"}


def extract_static_or_http_envelope(value: Any, meta: dict[str, Any]):
    return value, infer_shape(value), meta
