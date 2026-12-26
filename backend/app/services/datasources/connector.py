from __future__ import annotations

from typing import Any, Protocol

from app.services.datasources.http_whitelist import apply_columns_spec, execute_http_whitelist
from app.services.datasources.http_static_adapters import execute_static
from app.services.datasources.wmshare_adapter import execute_wmshare, infer_shape
from app.services.transforms import build_envelope


class Connector(Protocol):
    source_type: str

    def execute(
        self,
        *,
        source_cfg: dict[str, Any],
        secret: dict[str, Any],
        operation: str,
        mode: str,
        args: dict[str, Any],
        transforms: list[dict[str, Any]] | None,
        market: str | None,
        op_spec: dict[str, Any] | None = None,
        auth_type: str = "none",
        security: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        ...


class WmshareSdkConnector:
    source_type = "wmshare"

    def execute(self, *, source_cfg: dict[str, Any], secret: dict[str, Any], operation: str, mode: str, args: dict[str, Any], transforms: list[dict[str, Any]] | None, market: str | None, op_spec: dict[str, Any] | None = None, auth_type: str = "none", security: dict[str, Any] | None = None) -> dict[str, Any]:
        value, meta = execute_wmshare(operation, args, mode=mode or "api", market=market)
        shape = infer_shape(value)
        return build_envelope(value, shape, meta, transforms)


class HttpRestConnector:
    source_type = "http"

    def execute(self, *, source_cfg: dict[str, Any], secret: dict[str, Any], operation: str, mode: str, args: dict[str, Any], transforms: list[dict[str, Any]] | None, market: str | None, op_spec: dict[str, Any] | None = None, auth_type: str = "none", security: dict[str, Any] | None = None) -> dict[str, Any]:
        if not op_spec:
            raise ValueError("HTTP 自定义源缺少接口白名单配置")
        value, shape, extra_meta, columns_spec = execute_http_whitelist(
            base_url=str(source_cfg.get("url") or source_cfg.get("baseUrl") or ""),
            method=str(op_spec.get("method") or "GET"),
            path=str(op_spec.get("path") or ""),
            request_template=op_spec.get("request_template") or {},
            params_schema=op_spec.get("params_schema") or [],
            response_mapping=op_spec.get("response_mapping") or {},
            auth_type=auth_type,
            config=source_cfg,
            secret=secret,
            security=security,
            validated_args=args,
        )
        meta = {
            **extra_meta,
            "sourceType": "http",
            "sourceId": source_cfg.get("sourceId"),
            "operation": operation,
        }
        env = build_envelope(value, shape, meta, transforms)
        return apply_columns_spec(env, columns_spec)


class StaticDataConnector:
    source_type = "static"

    def execute(self, *, source_cfg: dict[str, Any], secret: dict[str, Any], operation: str, mode: str, args: dict[str, Any], transforms: list[dict[str, Any]] | None, market: str | None, op_spec: dict[str, Any] | None = None, auth_type: str = "none", security: dict[str, Any] | None = None) -> dict[str, Any]:
        value, meta = execute_static(source_cfg, args)
        shape = infer_shape(value)
        meta = {**meta, "sourceType": "static", "sourceId": source_cfg.get("sourceId"), "operation": operation}
        return build_envelope(value, shape, meta, transforms)


CONNECTOR_REGISTRY: dict[str, Connector] = {
    "wmshare": WmshareSdkConnector(),
    "http": HttpRestConnector(),
    "static": StaticDataConnector(),
}
