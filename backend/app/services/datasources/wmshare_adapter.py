from __future__ import annotations

import datetime as dt
import inspect
import json
import math
import threading
import time
import warnings
from functools import lru_cache
from typing import Any

import pandas as pd
import wmshare

from app.config import read_env_values
from app.services.datasources.base import DataQueryError

_LOCAL = threading.local()
_META_LOCK = threading.Lock()
_META_CLIENT: Any = None


def _get_catalog():
    global _META_CLIENT
    with _META_LOCK:
        if _META_CLIENT is None:
            _META_CLIENT = wmshare.load()
        return _META_CLIENT


def get_settings_snapshot(overrides: dict[str, Any] | None = None) -> dict[str, Any]:
    env = read_env_values()
    if overrides:
        if overrides.get("baseUrl"):
            env["WMSHARE_BASE_URL"] = str(overrides["baseUrl"]).strip()
        if overrides.get("clientId") is not None:
            env["WMSHARE_CLIENT_ID"] = str(overrides["clientId"]).strip()
        if overrides.get("apiKey"):
            env["WMSHARE_CLIENT_SECRET"] = str(overrides["apiKey"]).strip()
        if overrides.get("defaultMarket"):
            env["WMSHARE_DEFAULT_MARKET"] = str(overrides["defaultMarket"]).strip()
    return {
        "base_url": (env.get("WMSHARE_BASE_URL") or "https://api.winmale.com").strip(),
        "client_id": (env.get("WMSHARE_CLIENT_ID") or "").strip(),
        "client_secret": (env.get("WMSHARE_CLIENT_SECRET") or "").strip(),
        "market": (env.get("WMSHARE_DEFAULT_MARKET") or "cn").strip(),
    }


def get_client(market: str | None = None, overrides: dict[str, Any] | None = None, *, validate: bool = True):
    snap = get_settings_snapshot(overrides)
    mkt = (market or snap["market"] or "cn").lower()
    key = (snap["base_url"], snap["client_id"], snap["client_secret"], mkt, bool(validate))
    pool = getattr(_LOCAL, "wm_clients", None)
    if pool is None:
        pool = {}
        _LOCAL.wm_clients = pool
    if key not in pool:
        cid = snap["client_id"] or None
        sec = snap["client_secret"] or None
        if bool(cid) != bool(sec):
            raise DataQueryError(
                "WMSHARE_CLIENT_ID 与 WMSHARE_CLIENT_SECRET 必须成对填写",
                status_code=400,
                code="credential_pair_required",
                hint="请在设置中同时填写 Client ID 和 API Key，或全部留空使用匿名公共池。",
            )
        kw: dict[str, Any] = {"base_url": snap["base_url"], "market": mkt, "timeout": 25.0, "validate": bool(validate)}
        if cid and sec:
            kw["client_id"] = cid
            kw["client_secret"] = sec
        else:
            kw["_public_pool"] = True
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            pool[key] = wmshare.Client(**kw)
    return pool[key]


def clear_client_cache() -> None:
    pool = getattr(_LOCAL, "wm_clients", None)
    if pool is not None:
        pool.clear()


def sanitize_value(v: Any) -> Any:
    if v is None:
        return None
    if isinstance(v, float):
        return v if math.isfinite(v) else None
    if isinstance(v, (str, int, bool)):
        return v
    if isinstance(v, (dt.datetime, dt.date, pd.Timestamp)):
        return v.isoformat()
    if isinstance(v, pd.Timedelta):
        return str(v)
    if isinstance(v, dict):
        return {str(k): sanitize_value(val) for k, val in v.items()}
    if isinstance(v, (list, tuple, set)):
        return [sanitize_value(x) for x in v]
    if hasattr(v, "item") and callable(v.item):
        try:
            return sanitize_value(v.item())
        except Exception:
            pass
    if isinstance(v, BaseException):
        return str(v)
    return str(v)


def infer_shape(v: Any) -> str:
    if isinstance(v, list):
        return "table"
    if isinstance(v, dict):
        if "x" in v and "values" in v:
            return "series"
        return "object"
    return "scalar"


def normalize_raw(raw: Any) -> tuple[Any, dict[str, Any]]:
    """Convert SDK outputs (DataFrame / list / dict / scalar) into JSON-safe values + meta."""
    if isinstance(raw, pd.DataFrame):
        df = raw.copy()
        if df.index.name is not None and str(df.index.name) not in df.columns:
            df = df.reset_index()
        records: list[dict[str, Any]] = []
        for row in df.to_dict(orient="records"):
            records.append({str(k): sanitize_value(v) for k, v in row.items()})
        return records, {"shape_hint": "table"}
    return sanitize_value(raw), {}


def normalize_batch_result(raw: Any) -> tuple[Any, dict[str, Any]]:
    if type(raw).__name__ == "BatchResult" or (hasattr(raw, "results") and hasattr(raw, "errors")):
        results = getattr(raw, "results", {})
        errors = getattr(raw, "errors", {}) or {}
        records: list[dict[str, Any]] = []
        if isinstance(results, dict):
            for k, val in results.items():
                d = dict(val) if isinstance(val, dict) else {"value": sanitize_value(val)}
                d.setdefault("symbol", k)
                records.append(sanitize_value(d))
        elif isinstance(results, list):
            records = [sanitize_value(x) for x in results]
        extra = {
            "batch": True,
            "requested": sanitize_value(getattr(raw, "requested", len(records))),
            "errors": {str(k): str(v) for k, v in (errors.items() if isinstance(errors, dict) else [])},
            "truncated": bool(getattr(raw, "truncated", False)),
            "ecCost": sanitize_value(getattr(raw, "ec_cost", None)),
        }
        return records, extra
    return normalize_raw(raw)


def _build_friendly_routes_cached() -> list[dict[str, Any]]:
    client = get_client()
    routes: list[dict[str, Any]] = []
    for ns in sorted(dir(client)):
        if ns.startswith("_"):
            continue
        try:
            obj = getattr(client, ns)
        except Exception:
            continue
        if type(obj).__name__.endswith("Api"):
            for m in sorted(dir(obj)):
                if m.startswith("_"):
                    continue
                fn = getattr(obj, m, None)
                if not callable(fn):
                    continue
                try:
                    sig = inspect.signature(fn)
                except (TypeError, ValueError):
                    continue
                params = []
                for pname, p in sig.parameters.items():
                    if pname.startswith("_") or p.kind in (inspect.Parameter.VAR_KEYWORD, inspect.Parameter.VAR_POSITIONAL):
                        continue
                    default = None if p.default is inspect.Parameter.empty else sanitize_value(p.default)
                    ann = p.annotation
                    if isinstance(ann, type):
                        ann_str = ann.__name__
                    else:
                        ann_str = str(ann).replace("'", "").replace("typing.", "") if ann is not inspect.Parameter.empty else "any"
                    params.append({
                        "name": pname,
                        "required": p.default is inspect.Parameter.empty,
                        "default": default,
                        "type": ann_str,
                    })
                doc = inspect.getdoc(fn) or ""
                lines = [ln.strip() for ln in doc.splitlines() if ln.strip()]
                desc = lines[0] if lines else ""
                if desc.startswith(f"{ns}.{m}"):
                    desc = lines[1] if len(lines) > 1 else desc
                short_cn = desc.split("。")[0][:80] if desc else f"{ns}.{m}"
                routes.append({
                    "target": f"{ns}.{m}",
                    "kind": "api",
                    "mode": "api",
                    "domain": ns,
                    "cn": short_cn,
                    "description": desc,
                    "parameters": params,
                })
    return routes


def list_friendly_routes() -> list[dict[str, Any]]:
    # Cache on function attribute; refresh only per process
    cached = getattr(list_friendly_routes, "_cache", None)
    if cached is None:
        cached = _build_friendly_routes_cached()
        list_friendly_routes._cache = cached  # type: ignore[attr-defined]
    return cached


def search_catalog(q: str, limit: int = 40, mode: str = "all") -> list[dict[str, Any]]:
    q_clean = (q or "").strip().lower()
    out: list[dict[str, Any]] = []
    if mode in ("all", "api"):
        scored = []
        for r in list_friendly_routes():
            hay = f"{r['target']} {r['cn']} {r['description']}".lower()
            if not q_clean:
                score = 1
            else:
                tokens = q_clean.split()
                hits = sum(1 for t in tokens if t in hay)
                if hits == 0 and q_clean not in hay:
                    continue
                score = (10 if r["target"].lower() == q_clean else 0) + (5 if r["target"].lower().startswith(q_clean) else 0) + (3 if q_clean in r["target"].lower() else 0) + hits
            scored.append((score, r))
        scored.sort(key=lambda x: (-x[0], x[1]["target"]))
        out.extend(r for _, r in scored[:limit])

    if mode in ("all", "catalog") and q_clean:
        try:
            cat = _get_catalog()
            for row in cat.search(q, kind="function", limit=limit):
                fn_info = cat.function(row["name"])
                raw_params = fn_info.get("params") or []
                params = []
                for p in raw_params:
                    default = sanitize_value(p.get("default"))
                    required = bool(p.get("required")) if p.get("required") is not None else p.get("default") is None
                    params.append({
                        "name": p.get("name"),
                        "required": required and default is None,
                        "default": default,
                        "type": p.get("type", "any"),
                    })
                out.append({
                    "target": row["name"],
                    "kind": "catalog",
                    "mode": "catalog",
                    "domain": row.get("domain", ""),
                    "cn": row.get("cn") or row["name"],
                    "description": fn_info.get("cn") or row.get("cn") or "",
                    "parameters": params,
                })
        except Exception:
            pass
    return out[: max(limit, 10)]


def get_operation_contract(operation: str, mode: str = "api") -> dict[str, Any]:
    if mode == "catalog":
        try:
            cat = _get_catalog()
            fn = cat.function(operation)
        except Exception as exc:
            raise DataQueryError(f"未知目录函数 {operation}: {exc}", status_code=404, code="operation_not_found") from exc
        params = []
        for p in fn.get("params") or []:
            default = sanitize_value(p.get("default"))
            params.append({
                "name": p.get("name"),
                "required": bool(p.get("required")) and default is None,
                "default": default,
                "type": p.get("type", "any"),
            })
        return {
            "operation": operation,
            "mode": "catalog",
            "cn": fn.get("cn") or operation,
            "description": fn.get("cn") or "",
            "parameters": params,
        }
    for r in list_friendly_routes():
        if r["target"] == operation:
            return {
                "operation": operation,
                "mode": "api",
                "cn": r["cn"],
                "description": r["description"],
                "parameters": r["parameters"],
            }
    # Allow direct ns.method not pre-indexed if valid callable on client
    if "." in operation:
        ns, method = operation.split(".", 1)
        try:
            client = get_client()
            obj = getattr(client, ns)
            fn = getattr(obj, method)
            if callable(fn) and not method.startswith("_"):
                sig = inspect.signature(fn)
                params = []
                for pname, p in sig.parameters.items():
                    if pname.startswith("_") or p.kind in (inspect.Parameter.VAR_KEYWORD, inspect.Parameter.VAR_POSITIONAL):
                        continue
                    params.append({
                        "name": pname,
                        "required": p.default is inspect.Parameter.empty,
                        "default": None if p.default is inspect.Parameter.empty else sanitize_value(p.default),
                        "type": str(p.annotation),
                    })
                return {"operation": operation, "mode": "api", "cn": operation, "description": inspect.getdoc(fn) or "", "parameters": params}
        except Exception:
            pass
    raise DataQueryError(f"未知接口 {operation}，请通过接口搜索确认函数名", status_code=404, code="operation_not_found")


SYMBOL_LIST_PARAMS = {"symbol", "symbols", "syms", "codes", "tickers", "stocks"}


def _is_magnitude_guard_error(exc: Exception) -> bool:
    msg = str(exc)
    return "超出声明范围" in msg or "量级守护" in msg


def _detect_symbol_market(sym: str) -> str | None:
    s = str(sym).strip().upper()
    if not s:
        return None
    if s.endswith(".HK"):
        return "hk"
    if s.endswith(".US"):
        return "us"
    if s.endswith((".SH", ".SZ", ".BJ")):
        return "cn"
    if s.startswith(("SH", "SZ", "BJ")) and s[2:].isdigit():
        return "cn"
    if s.isdigit():
        if len(s) == 5 or (len(s) < 5 and s.startswith("0")):
            return "hk"
        if len(s) == 6:
            return "cn"
        return None
    if s.isalpha() and 1 <= len(s) <= 5 and s not in ("HSI", "HSCEI"):
        return "us"
    return None


def _call_sdk_once(operation: str, clean_args: dict[str, Any], mode: str, market: str | None, validate: bool) -> Any:
    client = get_client(market=market, validate=validate)
    if mode == "catalog":
        return client.call(operation, **clean_args)
    if "." not in operation:
        raise DataQueryError(f"友好接口名需要包含命名空间，例如 kline.bars；当前为 {operation!r}", status_code=400, code="invalid_operation")
    ns, method = operation.split(".", 1)
    if method.startswith("_"):
        raise DataQueryError("禁止调用私有方法", status_code=400, code="forbidden_method")
    ns_obj = getattr(client, ns, None)
    fn = getattr(ns_obj, method, None) if ns_obj is not None else None
    if not callable(fn):
        raise DataQueryError(f"SDK 中不存在接口 {operation}", status_code=400, code="operation_not_found")
    return fn(**clean_args)


def _merge_market_groups(values: list, symbol_order: list, extra_metas: list[dict[str, Any]]) -> tuple[list, dict[str, Any]]:
    records: list[Any] = []
    for v in values:
        if isinstance(v, list):
            records.extend(v)
        elif isinstance(v, dict):
            records.append(v)
        else:
            records.append({"value": v})

    remaining = list(records)
    ordered: list[Any] = []
    for sym in symbol_order:
        su = str(sym).strip().upper()
        match_idx = None
        for idx, r in enumerate(remaining):
            if isinstance(r, dict) and str(r.get("symbol", "")).strip().upper() == su:
                match_idx = idx
                break
        if match_idx is not None:
            ordered.append(remaining.pop(match_idx))
    ordered.extend(remaining)

    merged_meta: dict[str, Any] = {}
    errors: dict[str, Any] = {}
    warnings_list: list[str] = []
    ec_total = 0
    has_ec = False
    for m in extra_metas:
        for k, v in m.items():
            if k in ("errors", "ecCost", "warning", "requested"):
                continue
            merged_meta[k] = v
        if isinstance(m.get("errors"), dict):
            errors.update(m["errors"])
        if isinstance(m.get("ecCost"), (int, float)):
            ec_total += m["ecCost"]
            has_ec = True
        if m.get("warning"):
            warnings_list.append(str(m["warning"]))

    merged_meta["batch"] = True
    merged_meta["requested"] = len(symbol_order)
    merged_meta["errors"] = errors
    merged_meta["truncated"] = any(bool(m.get("truncated")) for m in extra_metas)
    if has_ec:
        merged_meta["ecCost"] = ec_total
    if warnings_list:
        merged_meta["warning"] = "；".join(dict.fromkeys(warnings_list))
        merged_meta["guardsOff"] = True
    return ordered, merged_meta


def _execute_internal(
    operation: str,
    clean_args: dict[str, Any],
    mode: str,
    market: str | None,
    *,
    allow_split: bool = True,
) -> tuple[Any, dict[str, Any]]:
    if allow_split:
        for pname, pval in clean_args.items():
            if pname not in SYMBOL_LIST_PARAMS or not isinstance(pval, list) or len(pval) < 2:
                continue
            if not all(isinstance(x, str) for x in pval):
                continue
            mkts = [_detect_symbol_market(x) for x in pval]
            if any(m is None for m in mkts) or len(set(mkts)) <= 1:
                continue
            groups: dict[str, list[str]] = {}
            for sym, mkt in zip(pval, mkts):
                groups.setdefault(str(mkt), []).append(sym)
            all_syms = list(pval)
            vals, extras = [], []
            for mkt, syms in groups.items():
                sub_args = dict(clean_args)
                sub_args[pname] = syms
                v, meta_ex = _execute_internal(operation, sub_args, mode, mkt, allow_split=False)
                vals.append(v)
                extras.append(meta_ex)
            merged_val, merged_extra = _merge_market_groups(vals, all_syms, extras)
            merged_extra["autoSplitMarkets"] = sorted(groups.keys())
            return merged_val, merged_extra

    try:
        raw = _call_sdk_once(operation, clean_args, mode, market, validate=True)
    except DataQueryError:
        raise
    except Exception as exc:
        if _is_magnitude_guard_error(exc):
            try:
                raw2 = _call_sdk_once(operation, clean_args, mode, market, validate=False)
                value, extra = normalize_batch_result(raw2)
                extra = {**extra, "guardsOff": True, "warning": "标的数值超出目录默认量级上限，已跳过量级上限守护取数（单位仍按基础口径换算）"}
                return value, extra
            except DataQueryError:
                raise
            except Exception as exc2:
                raise _map_error(exc2) from exc2
        raise _map_error(exc) from exc

    value, extra_meta = normalize_batch_result(raw)
    return value, extra_meta


APPLY_KEY_URL = "https://open.winmale.com/sdk-api"

QUOTA_CODES = frozenset({
    "EC_BALANCE_EXHAUSTED",
    "DAILY_EC_CAP_EXCEEDED",
    "INSIGHT_CREDIT_EXHAUSTED",
    "DAILY_INSIGHT_CREDIT_CAP_EXCEEDED",
})


def _is_public_pool_mode() -> bool:
    try:
        snap = get_settings_snapshot()
        return not (snap.get("client_id") and snap.get("client_secret"))
    except Exception:
        return True


def _map_error(exc: Exception, *, public_pool: bool | None = None) -> DataQueryError:
    if public_pool is None:
        public_pool = _is_public_pool_mode()
    msg = str(exc) or type(exc).__name__
    code = getattr(exc, "code", None)
    code_s = str(code or "")
    low = msg.lower()
    cls_name = type(exc).__name__
    status_attr = getattr(exc, "status", None)
    http_status = status_attr if isinstance(status_attr, int) else None

    if _is_magnitude_guard_error(exc):
        return DataQueryError(msg, status_code=400, code="magnitude_guard", hint="字段数值超出目录声明范围。", retryable=False)

    is_quota_terminal = (
        code_s in QUOTA_CODES
        or cls_name == "QuotaError"
        or "免注册试用额度已用完" in msg
        or "配额耗尽" in msg
        or ("exhausted" in low and (http_status == 429 or "quota" in low))
    )
    if is_quota_terminal:
        if public_pool:
            return DataQueryError(
                msg,
                status_code=429,
                code="public_pool_quota_exhausted",
                hint=f"匿名公共池免费试用额度已用完（全体用户共享），重试无法恢复。请到 {APPLY_KEY_URL} 免费申请专属 API Key，并在「设置 → Wmshare 数据源」填入 Client ID 与 API Key。",
                retryable=False,
            )
        return DataQueryError(
            msg,
            status_code=429,
            code="quota_exhausted",
            hint=f"当前专属凭证配额已耗尽（如周额度或当日上限），可更换默认应用凭证或前往 {APPLY_KEY_URL} 升级/充值额度。",
            retryable=False,
        )

    if code_s == "ip_banned" or code_s == "IP_BANNED" or "已被禁止免注册访问" in msg:
        return DataQueryError(
            msg,
            status_code=403,
            code="public_pool_blocked",
            hint=f"当前网络已被禁止访问匿名公共池，配置专属 Client ID / API Key 后不受此限制。请到 {APPLY_KEY_URL} 申请并填入「设置 → Wmshare 数据源」。",
            retryable=False,
        )
    if code_s == "ip_rate_limited" or "免注册请求次数已达上限" in msg:
        return DataQueryError(
            msg,
            status_code=429,
            code="public_pool_rate_limited",
            hint=f"本网络的匿名公共池请求频次已达上限，可稍后重试或降低刷新频率；申请专属 API Key 可获得独立额度：{APPLY_KEY_URL}",
            retryable=True,
        )
    if code_s == "pool_unavailable" or code_s == "APP_SUSPENDED" or "免注册访问暂不可用" in msg:
        return DataQueryError(
            msg,
            status_code=429,
            code="public_pool_unavailable",
            hint=f"匿名公共池暂时暂停服务，可稍后重试；配置专属凭证可立即避开公共池限制：{APPLY_KEY_URL}",
            retryable=True,
        )

    is_auth_err = (
        code_s in ("oauth_denied", "credential_error")
        or cls_name == "AuthError"
        or http_status in (401, 403)
        or "401" in msg or "403" in msg or "credential" in low or "unauthorized" in low or "forbidden" in low
    )
    if is_auth_err:
        if public_pool:
            return DataQueryError(
                msg,
                status_code=http_status or 403,
                code="public_pool_denied",
                hint=f"匿名公共池访问被拒绝，重试通常无效。建议到 {APPLY_KEY_URL} 免费申请专属 API Key，并填入「设置 → Wmshare 数据源」。",
                retryable=False,
            )
        return DataQueryError(
            msg,
            status_code=http_status or 401,
            code="credential_error",
            hint=f"请检查设置里的 Client ID / API Key 是否正确且未过期；如需申请新凭证可访问 {APPLY_KEY_URL}，或全部留空切回匿名公共池。",
            retryable=False,
        )

    if http_status == 429 or code_s.lower() in ("rate_limited", "limit") or "429" in msg or "limit" in code_s.lower() or "限流" in msg:
        hint = (
            f"触发请求频次限流，建议降低刷新频率、使用批量查询或稍后重试；经常遇到可前往 {APPLY_KEY_URL} 申请专属 API Key 提升额度。"
            if public_pool
            else "触发请求频次限流；请降低刷新频率、使用批量查询或稍后重试。"
        )
        return DataQueryError(msg, status_code=429, code="rate_limited", hint=hint, retryable=True)

    if "timeout" in low or "timed out" in low or isinstance(exc, TimeoutError):
        return DataQueryError(f"接口请求超时: {msg}", status_code=504, code="timeout", hint="网络请求超时，可稍后重试。", retryable=True)
    if "catalog" in code_s.lower() or "unknown" in low or "未知函数" in msg or "参数" in msg or "UsageError" in type(exc).__name__:
        return DataQueryError(msg, status_code=400, code="usage_error", hint="请检查接口参数名与类型。", retryable=False)
    return DataQueryError(msg, status_code=502, code="upstream_error", hint="上游数据接口返回异常，可点击重试查看是否恢复。", retryable=True)


def execute_wmshare(
    operation: str,
    args: dict[str, Any],
    *,
    mode: str = "api",
    market: str | None = None,
) -> tuple[Any, dict[str, Any]]:
    clean_args = {str(k): v for k, v in (args or {}).items() if not str(k).startswith("_") or str(k) == "_fields"}
    value, extra_meta = _execute_internal(operation, clean_args, mode, market)

    meta: dict[str, Any] = {
        "sourceType": "wmshare",
        "operation": operation,
        "mode": mode,
        "units": "比例/涨跌幅为小数(如0.01=1%)，金额=元，数量=股",
    }
    meta.update(extra_meta)
    if isinstance(value, dict):
        inner_meta = value.get("meta") if isinstance(value.get("meta"), dict) else {}
        if inner_meta:
            for k in ("units", "data_as_of", "dataAsOf", "rows_total", "next_action", "nextAction", "date"):
                if k in inner_meta:
                    meta[k] = sanitize_value(inner_meta[k])
        if value.get("kline_date"):
            meta["dataAsOf"] = str(value["kline_date"])
        elif value.get("date"):
            meta["dataAsOf"] = str(value["date"])
    if isinstance(value, list) and value and isinstance(value[0], dict):
        for dk in ("date", "kline_date", "trade_date", "datetime"):
            if dk in value[0]:
                dates = [str(r[dk]) for r in value if isinstance(r, dict) and r.get(dk)]
                if dates:
                    meta["dataAsOf"] = max(dates)
                break
    return value, meta


def test_connection(overrides: dict[str, Any] | None = None) -> dict[str, Any]:
    t0 = time.perf_counter()
    try:
        snap = get_settings_snapshot(overrides)
        client = get_client(market=snap["market"], overrides=overrides)
        cat = _get_catalog()
        fn_count = len(getattr(cat, "_functions", {}) or {}) or 0
        sample = client.kline.bars(symbol="600519", n=1)
        records, _ = normalize_batch_result(sample)
        latency = int((time.perf_counter() - t0) * 1000)
        auth_mode = getattr(client, "auth_mode", "credentials" if snap["client_id"] else "public_pool")
        return {
            "ok": True,
            "authMode": auth_mode,
            "sdkVersion": getattr(wmshare, "__version__", "unknown"),
            "catalogFunctions": fn_count,
            "latencyMs": latency,
            "market": snap["market"],
            "sample": sanitize_value(records[0] if records else None),
            "message": "连接成功，Python SDK 直连可用" if auth_mode == "credentials" else "匿名公共池连接可用（未配置专属凭证）",
            "hint": None,
        }
    except Exception as exc:
        snap_for_auth = get_settings_snapshot(overrides)
        is_public = not (snap_for_auth.get("client_id") and snap_for_auth.get("client_secret"))
        err = _map_error(exc, public_pool=is_public)
        return {
            "ok": False,
            "authMode": None,
            "sdkVersion": getattr(wmshare, "__version__", "unknown"),
            "latencyMs": int((time.perf_counter() - t0) * 1000),
            "message": err.message,
            "hint": err.hint,
        }


def get_connection_status() -> dict[str, Any]:
    snap = get_settings_snapshot()
    return {
        "authMode": "credentials" if snap["client_id"] and snap["client_secret"] else ("partial" if snap["client_id"] or snap["client_secret"] else "public_pool"),
        "clientIdPreview": _mask(snap["client_id"], keep_start=10, keep_end=4) if snap["client_id"] else "",
        "hasApiKey": bool(snap["client_secret"]),
        "sdkVersion": getattr(wmshare, "__version__", "unknown"),
    }


def _mask(val: str, keep_start: int = 6, keep_end: int = 4) -> str:
    if len(val) <= keep_start + keep_end:
        return val[:2] + "***"
    return f"{val[:keep_start]}•••{val[-keep_end:]}"
