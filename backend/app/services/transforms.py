from __future__ import annotations

import ast
import math
import operator
from typing import Any

_ALLOWED_BINOPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
}


def _safe_eval(node: ast.AST, row: dict[str, Any]) -> Any:
    if isinstance(node, ast.Expression):
        return _safe_eval(node.body, row)
    if isinstance(node, ast.Constant):
        if isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
            return node.value
        raise ValueError("表达式常量仅允许数值")
    if isinstance(node, ast.Name):
        if node.id.startswith("_"):
            raise ValueError(f"非法字段名: {node.id}")
        if node.id in row:
            val = row[node.id]
            return 0 if val is None else val
        raise ValueError(f"字段不存在: {node.id}")
    if isinstance(node, ast.BinOp):
        op_type = type(node.op)
        left = _safe_eval(node.left, row)
        right = _safe_eval(node.right, row)
        if op_type is ast.Pow:
            if not isinstance(right, (int, float)) or abs(right) > 10:
                raise ValueError("幂指数绝对值不能超过 10")
            return pow(left, right)
        fn = _ALLOWED_BINOPS.get(op_type)
        if fn is None:
            raise ValueError(f"不支持的运算符: {op_type.__name__}")
        return fn(left, right)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
        val = _safe_eval(node.operand, row)
        return val if isinstance(node.op, ast.UAdd) else -val
    raise ValueError(f"表达式包含不允许的语法: {type(node).__name__}")


def safe_eval_expr(expr: str, row: dict[str, Any]) -> Any:
    if not isinstance(expr, str) or len(expr) > 500 or not expr.strip():
        raise ValueError("derive 表达式不能为空且长度需小于 500")
    tree = ast.parse(expr, mode="eval")
    for node in ast.walk(tree):
        if isinstance(node, ast.Name) and node.id.startswith("_"):
            raise ValueError("表达式禁止访问下划线名称")
    return _safe_eval(tree, row)


def _sort_key(value: Any):
    if value is None:
        return (1, 0, "")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return (0, value, "")
    return (0, 0, str(value))


def _num(v: Any) -> float | int:
    if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v):
        return v
    raise ValueError(f"聚合字段包含非数值: {v!r}")


def apply_transforms(value: Any, shape: str, transforms: list[dict[str, Any]]) -> tuple[Any, str]:
    for step in transforms or []:
        op = str(step.get("op") or "").strip()
        if not op:
            continue

        if op == "rename":
            mapping = step.get("map") or {}
            if shape == "table" and isinstance(value, list):
                value = [
                    {mapping.get(k, k): v for k, v in row.items()} if isinstance(row, dict) else row
                    for row in value
                ]
            elif isinstance(value, dict):
                value = {mapping.get(k, k): v for k, v in value.items()}

        elif op == "select":
            fields = [str(f) for f in (step.get("fields") or [])]
            if shape == "table" and isinstance(value, list):
                value = [
                    {f: row.get(f) for f in fields if f in row}
                    for row in value
                    if isinstance(row, dict)
                ]

        elif op == "filter":
            field = str(step.get("field") or "")
            cmp_op = str(step.get("compare") or step.get("cmp") or "eq")
            target = step.get("value")
            allowed_ops = {"eq", "neq", "gt", "gte", "lt", "lte", "contains", "in", "truthy", "notEmpty"}
            if cmp_op not in allowed_ops:
                raise ValueError(f"filter 不支持的比较方式: {cmp_op}")

            def keep(row: Any) -> bool:
                if not isinstance(row, dict):
                    return False
                v = row.get(field)
                try:
                    if cmp_op == "eq":
                        return v == target
                    if cmp_op == "neq":
                        return v != target
                    if cmp_op == "gt":
                        return v is not None and v > target
                    if cmp_op == "gte":
                        return v is not None and v >= target
                    if cmp_op == "lt":
                        return v is not None and v < target
                    if cmp_op == "lte":
                        return v is not None and v <= target
                    if cmp_op == "contains":
                        return str(target) in str(v)
                    if cmp_op == "in":
                        return isinstance(target, list) and v in target
                    if cmp_op == "truthy":
                        return bool(v)
                    if cmp_op == "notEmpty":
                        return v is not None and v != ""
                except TypeError:
                    return False
                return True

            if shape == "table" and isinstance(value, list):
                value = [r for r in value if keep(r)]
            elif isinstance(value, dict) and not keep(value):
                value = []
                shape = "table"

        elif op == "sort":
            by = str(step.get("by") or step.get("field") or "")
            desc = str(step.get("order", "asc")).lower() == "desc"
            if shape == "table" and isinstance(value, list):
                value = sorted(value, key=lambda r: _sort_key(r.get(by) if isinstance(r, dict) else r), reverse=desc)

        elif op == "limit":
            count = max(0, int(step.get("count", 20)))
            from_end = str(step.get("from", "start")) == "end"
            if shape == "table" and isinstance(value, list):
                if count == 0:
                    value = []
                elif from_end:
                    value = value[-count:]
                else:
                    value = value[:count]

        elif op == "derive":
            field = str(step.get("field") or "")
            expr = str(step.get("expr") or "")
            if not field:
                raise ValueError("derive 步骤需要 field")
            if shape == "table" and isinstance(value, list):
                out = []
                for idx, row in enumerate(value):
                    if not isinstance(row, dict):
                        out.append(row)
                        continue
                    try:
                        out.append({**row, field: safe_eval_expr(expr, row)})
                    except Exception as exc:
                        raise ValueError(f"第 {idx + 1} 行 derive '{expr}' 计算失败: {exc}") from exc
                value = out

        elif op == "aggregate":
            agg_op = str(step.get("agg") or step.get("method") or "count")
            field = step.get("field")
            rows = value if isinstance(value, list) else ([value] if isinstance(value, dict) else [])
            if agg_op == "count":
                result: Any = len(rows)
            else:
                vals = []
                for r in rows:
                    raw = r.get(field) if isinstance(r, dict) else r
                    if raw is None:
                        continue
                    vals.append(_num(raw))
                if not vals:
                    result = None
                elif agg_op == "sum":
                    result = sum(vals)
                elif agg_op == "avg":
                    result = sum(vals) / len(vals)
                elif agg_op == "min":
                    result = min(vals)
                elif agg_op == "max":
                    result = max(vals)
                else:
                    raise ValueError(f"不支持的聚合方式: {agg_op}")
            value = result
            shape = "scalar"

        elif op in ("extract", "toScalar"):
            field = str(step.get("field") or step.get("key") or "")
            if isinstance(value, list):
                first = value[0] if value else {}
                value = first.get(field) if isinstance(first, dict) else None
            elif isinstance(value, dict):
                value = value.get(field)
            if isinstance(value, list):
                shape = "table"
            elif isinstance(value, dict):
                shape = "object"
            else:
                shape = "scalar"

        elif op == "firstRow":
            if isinstance(value, list):
                value = value[0] if value else {}
                shape = "object" if isinstance(value, dict) else "scalar"

        elif op == "toSeries":
            x_field = str(step.get("xField") or "date")
            y_fields = step.get("yFields")
            if isinstance(y_fields, str):
                y_fields = [y_fields]
            rows = value if isinstance(value, list) else []
            if not y_fields and rows and isinstance(rows[0], dict):
                y_fields = [
                    k for k, v in rows[0].items()
                    if k != x_field and isinstance(v, (int, float)) and not isinstance(v, bool)
                ]
            y_fields = list(y_fields or [])
            value = {
                "x": [(r.get(x_field) if isinstance(r, dict) else None) for r in rows],
                "values": {
                    yf: [(r.get(yf) if isinstance(r, dict) else None) for r in rows]
                    for yf in y_fields
                },
            }
            shape = "series"

        else:
            raise ValueError(f"不支持的 transform 算子: {op}")

    return value, shape


def infer_columns(rows: list[Any], units: dict[str, str] | None = None) -> list[dict[str, Any]]:
    units = units or {}
    keys: list[str] = []
    seen: set[str] = set()
    for r in rows:
        if isinstance(r, dict):
            for k in r.keys():
                if k not in seen:
                    seen.add(k)
                    keys.append(k)
    cols: list[dict[str, Any]] = []
    for k in keys:
        sample = None
        for r in rows[:100]:
            if isinstance(r, dict) and r.get(k) is not None:
                sample = r.get(k)
                break
        if isinstance(sample, bool):
            t = "boolean"
        elif isinstance(sample, (int, float)):
            t = "number"
        elif sample is not None and ("date" in k.lower() or "time" in k.lower()):
            t = "date"
        else:
            t = "string" if not isinstance(sample, (dict, list)) else "json"
        cols.append({"key": k, "label": k, "type": t, "unit": units.get(k)})
    return cols


def build_envelope(value: Any, shape: str, meta: dict[str, Any], transforms: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    value, shape = apply_transforms(value, shape, transforms or [])
    meta = dict(meta)
    units = meta.get("units") if isinstance(meta.get("units"), dict) else {}

    if shape == "series" and isinstance(value, dict) and "x" in value:
        env = {"shape": "series", "columns": [], "rows": [], "value": None, "series": value}
    elif isinstance(value, list):
        rows = [r if isinstance(r, dict) else {"value": r} for r in value]
        env = {"shape": "table", "columns": infer_columns(rows, units), "rows": rows, "value": value, "series": None}
    elif isinstance(value, dict):
        env = {"shape": "object", "columns": infer_columns([value], units), "rows": [value], "value": value, "series": None}
    else:
        env = {
            "shape": "scalar",
            "columns": [{"key": "value", "label": "value", "type": "number" if isinstance(value, (int, float)) else "string"}],
            "rows": [{"value": value}],
            "value": value,
            "series": None,
        }
    env["meta"] = meta
    return env
