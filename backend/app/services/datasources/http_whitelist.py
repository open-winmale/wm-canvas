from __future__ import annotations

import base64
import csv
import io
import json
import re
from typing import Any
from urllib.parse import quote

import jmespath

from app.services.datasources.base import DataQueryError
from app.services.datasources.param_validator import validate_params_schema
from app.services.datasources.ssrf_guard import safe_http_request
from app.services.datasources.wmshare_adapter import infer_shape, sanitize_value

_WHOLE_TOKEN_RE = re.compile(r"^\{\{\s*(secret|param)\.([A-Za-z0-9_]+)\s*\}\}$")
_INLINE_TOKEN_RE = re.compile(r"\{\{\s*(secret|param)\.([A-Za-z0-9_]+)\s*\}\}")


def render_template(value: Any, secret: dict[str, Any], params: dict[str, Any]) -> Any:
    if isinstance(value, str):
        whole = _WHOLE_TOKEN_RE.match(value)
        if whole:
            ns, key = whole.group(1), whole.group(2)
            src = secret if ns == "secret" else params
            if key not in src or src.get(key) is None or str(src.get(key)) == "":
                raise DataQueryError(f"模板引用的 {ns}.{key} 尚未配置值", status_code=400, code="credential_missing" if ns == "secret" else "param_missing")
            return src[key]
        if "{{" in value and "secret." in value:
            for m in _INLINE_TOKEN_RE.finditer(value):
                if m.group(1) == "secret" and not secret.get(m.group(2)):
                    raise DataQueryError(f"模板引用的密钥 secret.{m.group(2)} 尚未配置", status_code=400, code="credential_missing")

        def _sub(m: re.Match) -> str:
            ns, key = m.group(1), m.group(2)
            src = secret if ns == "secret" else params
            v = src.get(key)
            return "" if v is None else str(v)

        return _INLINE_TOKEN_RE.sub(_sub, value)
    if isinstance(value, dict):
        return {str(k): render_template(v, secret, params) for k, v in value.items()}
    if isinstance(value, list):
        return [render_template(v, secret, params) for v in value]
    return value


def render_path_template(path: str, validated_args: dict[str, Any], path_param_names: set[str]) -> str:
    p = str(path or "").strip()
    if "://" in p or p.startswith("//"):
        raise DataQueryError("接口 path 必须是相对路径，不能写完整 URL 覆盖数据源域名", code="invalid_op_path")
    for name in path_param_names:
        if name in validated_args and validated_args[name] is not None:
            encoded = quote(str(validated_args[name]), safe="")
            p = p.replace("{" + name + "}", encoded).replace("{{param." + name + "}}", encoded)
    if re.search(r"\{[A-Za-z_][A-Za-z0-9_]*\}", p):
        missing = re.findall(r"\{([A-Za-z_][A-Za-z0-9_]*)\}", p)[0]
        raise DataQueryError(f"路径模板占位 {{{missing}}} 没有对应参数值", code="path_param_missing")
    return p


def apply_auth(auth_type: str, config: dict[str, Any], secret: dict[str, Any], headers: dict[str, str], query: dict[str, Any]) -> None:
    at = (auth_type or "none").strip()
    tok = str(secret.get("token") or secret.get("apiKey") or secret.get("api_key") or "").strip()
    if at in ("", "none"):
        return
    if at == "bearer":
        if not tok:
            raise DataQueryError("该数据源需要 Bearer Token 密钥，但尚未填入", status_code=400, code="credential_missing")
        headers["Authorization"] = f"Bearer {tok}"
    elif at == "api_key_header":
        if not tok:
            raise DataQueryError("该数据源需要 API Key 密钥，但尚未填入", status_code=400, code="credential_missing")
        header_name = str(config.get("authKeyName") or config.get("authHeaderName") or "X-API-KEY").strip()
        headers[header_name] = tok
    elif at == "api_key_query":
        if not tok:
            raise DataQueryError("该数据源需要 API Key 密钥，但尚未填入", status_code=400, code="credential_missing")
        q_name = str(config.get("authQueryName") or "api_key").strip()
        query[q_name] = tok
    elif at == "basic":
        user = str(secret.get("username") or "").strip()
        pwd = str(secret.get("password") or "")
        if not user:
            raise DataQueryError("Basic 鉴权缺少 username，请在密钥中填写 username 与 password", status_code=400, code="credential_missing")
        raw = f"{user}:{pwd}".encode("utf-8")
        headers["Authorization"] = "Basic " + base64.b64encode(raw).decode("ascii")
    elif at == "template":
        return
    else:
        raise DataQueryError(f"不支持的鉴权类型：{at}", code="unsupported_auth_type")


def _coerce_rows_list(val: Any) -> list[Any]:
    if isinstance(val, list):
        return val
    raise DataQueryError("响应映射 recordsPath 提取结果不是数组，请检查 JMESPath 表达式", code="mapping_not_array")


def apply_response_mapping(raw_json: Any, text: str, content_type: str, mapping: dict[str, Any] | None) -> tuple[Any, str, dict[str, Any], list[dict[str, Any]] | None]:
    m = dict(mapping or {})
    fmt = str(m.get("format") or "").strip().lower()
    is_csv = fmt == "csv" or (not fmt and ("text/csv" in (content_type or "").lower() or "application/csv" in (content_type or "").lower()))

    if is_csv:
        if not text.strip():
            return [], "table", {}, None
        reader = csv.DictReader(io.StringIO(text))
        rows: list[dict[str, Any]] = []
        for r in reader:
            rows.append({str(k): v for k, v in r.items() if k is not None})
        return rows, "table", {"format": "csv"}, None

    records_path = str(m.get("recordsPath") or "").strip()
    value_path = str(m.get("valuePath") or "").strip()
    zip_path = str(m.get("zipPath") or "").strip()

    if zip_path:
        try:
            target = jmespath.search(zip_path, raw_json)
        except Exception as exc:
            raise DataQueryError(f"JMESPath zipPath 表达式无效：{exc}", code="invalid_jmespath") from exc
        if not isinstance(target, dict):
            raise DataQueryError(f"zipPath 路径 `{zip_path}` 未匹配到对象，请指向列式 JSON 的数组容器字段", code="mapping_path_not_found")
        array_cols = {k: v for k, v in target.items() if isinstance(v, list)}
        if not array_cols:
            raise DataQueryError(f"zipPath 路径 `{zip_path}` 下没有数组字段可用于组合表格", code="mapping_not_array")
        min_len = min(len(arr) for arr in array_cols.values())
        rows = [{k: (arr[i] if i < len(arr) else None) for k, arr in array_cols.items()} for i in range(min_len)]
        value = rows
        shape = "table"
    elif records_path:
        try:
            extracted = jmespath.search(records_path, raw_json)
        except Exception as exc:
            raise DataQueryError(f"JMESPath recordsPath 表达式无效：{exc}", code="invalid_jmespath") from exc
        if extracted is None:
            raise DataQueryError(f"JMESPath 路径 `{records_path}` 未匹配到任何数据（返回 null），请核对响应结构", code="mapping_path_not_found")
        rows = _coerce_rows_list(extracted)
        shape = "table"
        value: Any = rows
    elif value_path:
        try:
            value = jmespath.search(value_path, raw_json)
        except Exception as exc:
            raise DataQueryError(f"JMESPath valuePath 表达式无效：{exc}", code="invalid_jmespath") from exc
        shape = infer_shape(value)
    else:
        value = raw_json
        shape = infer_shape(value)

    columns_spec = m.get("columns") if isinstance(m.get("columns"), list) else None
    if columns_spec and rows is not None and isinstance(value, list):
        projected: list[dict[str, Any]] = []
        keys = [str(c.get("key") or "").strip() for c in columns_spec if isinstance(c, dict) and str(c.get("key") or "").strip()]
        for r in value:
            src = r if isinstance(r, dict) else {"value": r}
            projected.append({k: src.get(k) for k in keys})
        value = projected
        rows = projected

    return value, shape, {}, columns_spec


def apply_columns_spec(envelope: dict[str, Any], columns_spec: list[dict[str, Any]] | None) -> dict[str, Any]:
    if not columns_spec:
        return envelope
    existing_by_key = {str(c.get("key")): c for c in (envelope.get("columns") or []) if isinstance(c, dict)}
    new_cols: list[dict[str, Any]] = []
    for spec in columns_spec:
        if not isinstance(spec, dict):
            continue
        key = str(spec.get("key") or "").strip()
        if not key:
            continue
        base = dict(existing_by_key.get(key) or {"key": key, "type": spec.get("type") or "string"})
        base["label"] = str(spec.get("label") or base.get("label") or key)
        if spec.get("type"):
            base["type"] = str(spec["type"])
        if spec.get("unit") is not None and spec.get("unit") != "":
            base["unit"] = str(spec["unit"])
        new_cols.append(base)
    if new_cols:
        envelope["columns"] = new_cols
    return envelope


def execute_http_whitelist(
    *,
    base_url: str,
    method: str,
    path: str,
    request_template: dict[str, Any] | None,
    params_schema: list[dict[str, Any]] | None,
    response_mapping: dict[str, Any] | None,
    auth_type: str,
    config: dict[str, Any],
    secret: dict[str, Any],
    security: dict[str, Any] | None,
    validated_args: dict[str, Any],
    timeout_sec: float | None = None,
) -> tuple[Any, str, dict[str, Any], list[dict[str, Any]] | None]:
    m = (method or "GET").upper()
    if m not in ("GET", "POST"):
        raise DataQueryError(f"接口白名单方法仅允许 GET 或 POST，不支持 {m}", code="method_not_allowed")

    schema = validate_params_schema(params_schema or [])
    path_param_names = {p["name"] for p in schema if p.get("in") == "path"}

    clean_path = render_path_template(path, validated_args, path_param_names)
    base = (base_url or config.get("url") or config.get("baseUrl") or "").strip().rstrip("/")
    if not base:
        raise DataQueryError("数据源缺少 Base URL 配置", code="http_url_missing")
    url = base + "/" + clean_path.lstrip("/") if clean_path else base

    tmpl = request_template or {}
    query = dict(render_template(tmpl.get("query") or {}, secret, validated_args) or {})
    headers = {str(k): str(v) for k, v in (render_template(tmpl.get("headers") or {}, secret, validated_args) or {}).items()}
    body_template = render_template(tmpl.get("body"), secret, validated_args) if tmpl.get("body") is not None else None

    extra_body: dict[str, Any] = {}
    for p in schema:
        name = p["name"]
        if name not in validated_args or validated_args[name] is None:
            continue
        loc = p.get("in", "query")
        if loc == "query":
            query[name] = validated_args[name]
        elif loc == "body":
            extra_body[name] = validated_args[name]

    body_out = body_template
    if m == "POST":
        if isinstance(body_out, dict) and extra_body:
            body_out = {**body_out, **extra_body}
        elif body_out is None and extra_body:
            body_out = extra_body
    elif body_out is None and extra_body and m != "GET":
        body_out = extra_body

    apply_auth(auth_type, config, secret, headers, query)
    headers.setdefault("User-Agent", "WmCanvas-DataHub/1.0")

    status_code, content_type, content_bytes = safe_http_request(
        m,
        url,
        headers=headers,
        params=query or None,
        json_body=body_out if m == "POST" else None,
        security=security,
        timeout_sec=timeout_sec or float(config.get("timeout") or 20.0),
    )

    text = content_bytes.decode("utf-8", errors="replace")
    raw_json: Any = None
    try:
        raw_json = json.loads(text) if text.strip() else None
    except Exception:
        raw_json = None

    value, shape, map_meta, columns_spec = apply_response_mapping(raw_json, text, content_type, response_mapping)
    clean_value = sanitize_value(value)
    extra_meta = {
        "sourceType": "http",
        "httpStatus": status_code,
        "contentType": content_type[:80],
        **map_meta,
    }
    return clean_value, shape, extra_meta, columns_spec


def op_row_to_spec(op_row: Any) -> dict[str, Any]:
    return {
        "operation": op_row.operation_key,
        "label": op_row.label or op_row.operation_key,
        "description": op_row.description or "",
        "method": op_row.method or "GET",
        "path": op_row.path or "",
        "request_template": op_row.request_template_json or {},
        "params_schema": op_row.params_schema_json or [],
        "response_mapping": op_row.response_mapping_json or {},
        "default_cache_ttl_sec": op_row.default_cache_ttl_sec or 60,
        "enabled": bool(op_row.enabled),
    }
