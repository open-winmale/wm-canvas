from __future__ import annotations

import math
import re
from typing import Any

from app.services.datasources.base import DataQueryError

RESERVED_ARG_NAMES = {"method", "path", "url", "headers", "body", "timeout"}
PARAM_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
ALLOWED_PARAM_TYPES = {"string", "number", "integer", "boolean"}
ALLOWED_PARAM_LOCATIONS = {"query", "path", "body"}


def validate_params_schema(params_schema: Any) -> list[dict[str, Any]]:
    if params_schema is None:
        return []
    if not isinstance(params_schema, list):
        raise DataQueryError("paramsSchema 必须是参数对象数组", code="invalid_params_schema")
    cleaned: list[dict[str, Any]] = []
    seen: set[str] = set()
    for raw in params_schema:
        if not isinstance(raw, dict):
            raise DataQueryError("paramsSchema 中的每个参数必须是对象", code="invalid_params_schema")
        name = str(raw.get("name") or "").strip()
        if not PARAM_NAME_RE.match(name):
            raise DataQueryError(f"参数名不合法：{name}（需为字母/下划线开头的标识符）", code="invalid_params_schema")
        if name in RESERVED_ARG_NAMES:
            raise DataQueryError(f"参数名 {name} 是系统保留字，不允许作为业务参数", code="invalid_params_schema")
        if name in seen:
            raise DataQueryError(f"参数名重复：{name}", code="invalid_params_schema")
        seen.add(name)
        ptype = str(raw.get("type") or "string").strip()
        if ptype not in ALLOWED_PARAM_TYPES:
            raise DataQueryError(f"参数 {name} 的类型 {ptype} 不支持（仅支持 string/number/integer/boolean）", code="invalid_params_schema")
        loc = str(raw.get("in") or "query").strip()
        if loc not in ALLOWED_PARAM_LOCATIONS:
            raise DataQueryError(f"参数 {name} 的位置 {loc} 不支持（仅支持 query/path/body）", code="invalid_params_schema")
        item: dict[str, Any] = {
            "name": name,
            "label": str(raw.get("label") or name)[:100],
            "type": ptype,
            "in": loc,
            "required": bool(raw.get("required", False)),
            "description": str(raw.get("description") or "")[:300],
        }
        if "default" in raw and raw["default"] is not None:
            item["default"] = _coerce_single_value(name, raw["default"], ptype)
        if raw.get("enum"):
            if not isinstance(raw["enum"], list):
                raise DataQueryError(f"参数 {name} 的 enum 必须是数组", code="invalid_params_schema")
            item["enum"] = [_coerce_single_value(name, v, ptype) for v in raw["enum"]]
        for k in ("min", "max"):
            if raw.get(k) is not None and ptype in ("number", "integer"):
                try:
                    item[k] = float(raw[k])
                except Exception as exc:
                    raise DataQueryError(f"参数 {name} 的 {k} 必须是数字", code="invalid_params_schema") from exc
        if raw.get("pattern"):
            pat = str(raw["pattern"])[:300]
            try:
                re.compile(pat)
            except re.error as exc:
                raise DataQueryError(f"参数 {name} 的 pattern 正则无效：{exc}", code="invalid_params_schema") from exc
            item["pattern"] = pat
        cleaned.append(item)
    return cleaned


def _coerce_single_value(name: str, value: Any, ptype: str) -> Any:
    if value is None:
        return None
    if ptype == "string":
        if isinstance(value, (list, dict, bool)):
            raise DataQueryError(f"参数 {name} 需要字符串", code="invalid_param_type")
        return str(value)[:2000]
    if ptype in ("number", "integer"):
        if isinstance(value, bool):
            raise DataQueryError(f"参数 {name} 需要数字", code="invalid_param_type")
        try:
            f = float(value)
        except Exception as exc:
            raise DataQueryError(f"参数 {name} 需要数字，收到：{str(value)[:50]}", code="invalid_param_type") from exc
        if not math.isfinite(f):
            raise DataQueryError(f"参数 {name} 不能为 NaN 或无穷大", code="invalid_param_type")
        if ptype == "integer":
            if not f.is_integer():
                raise DataQueryError(f"参数 {name} 需要整数", code="invalid_param_type")
            return int(f)
        return f
    if ptype == "boolean":
        if isinstance(value, bool):
            return value
        s = str(value).strip().lower()
        if s in ("true", "1", "yes"):
            return True
        if s in ("false", "0", "no"):
            return False
        raise DataQueryError(f"参数 {name} 需要布尔值（true/false）", code="invalid_param_type")
    return value


def validate_and_coerce_args(params_schema: list[dict[str, Any]] | None, raw_args: dict[str, Any] | None) -> dict[str, Any]:
    schema = validate_params_schema(params_schema or [])
    raw = dict(raw_args or {})
    if not isinstance(raw, dict):
        raise DataQueryError("args 必须是对象", code="invalid_args")

    declared_names = {p["name"] for p in schema}
    for key in raw.keys():
        if key in RESERVED_ARG_NAMES:
            raise DataQueryError(f"参数 {key} 为系统保留字段，禁止通过 args 覆盖请求配置", code="reserved_arg_forbidden")
        if key not in declared_names:
            raise DataQueryError(f"参数 {key} 未在数据源接口白名单中声明", code="arg_not_allowed")

    out: dict[str, Any] = {}
    for p in schema:
        name = p["name"]
        ptype = p["type"]
        val = raw.get(name)
        is_missing = val is None or (ptype == "string" and isinstance(val, str) and val.strip() == "" and p.get("required"))
        if is_missing:
            if "default" in p:
                val = p["default"]
            elif p.get("required"):
                raise DataQueryError(f"缺少必填参数：{p.get('label') or name}（{name}）", code="missing_required_arg")
            else:
                continue
        val = _coerce_single_value(name, val, ptype)
        if "enum" in p and val not in p["enum"]:
            raise DataQueryError(f"参数 {name} 的值不在允许范围内：{val}（允许：{', '.join(str(x) for x in p['enum'][:20])}）", code="param_enum_violation")
        if ptype in ("number", "integer"):
            if p.get("min") is not None and val < p["min"]:
                raise DataQueryError(f"参数 {name} 不能小于 {p['min']}", code="param_range_violation")
            if p.get("max") is not None and val > p["max"]:
                raise DataQueryError(f"参数 {name} 不能大于 {p['max']}", code="param_range_violation")
        if p.get("pattern") and ptype == "string":
            if not re.fullmatch(p["pattern"], str(val)):
                raise DataQueryError(f"参数 {name} 格式不符合要求（{p['pattern']}）", code="param_pattern_violation")
        out[name] = val
    return out
