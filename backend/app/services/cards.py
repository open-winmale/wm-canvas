from __future__ import annotations

import json
import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Card, Placement, new_id, utc_now_iso

MANIFEST_RE = re.compile(r'<script[^>]*data-wm-manifest[^>]*>([\s\S]*?)</script>', re.IGNORECASE)


def extract_manifest_from_html(html: str) -> dict[str, Any]:
    if not html:
        return {}
    m = MANIFEST_RE.search(html)
    if not m:
        return {}
    try:
        data = json.loads(m.group(1).strip())
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def default_grid_layout() -> dict[str, Any]:
    return {"cols": 24, "rowHeight": 28, "marginX": 20, "marginY": 18, "paddingX": 16, "paddingY": 16}


def card_to_dict(row: Card) -> dict[str, Any]:
    return {
        "id": row.id,
        "name": row.name,
        "description": row.description or "",
        "isTemplate": bool(row.is_template),
        "kind": row.kind or "sandbox",
        "entry": row.entry or "sandbox",
        "sourceHtml": row.source_html or "",
        "manifest": row.manifest_json or {},
        "params": row.params_json or {},
        "bindings": row.bindings_json or {},
        "defaultLayout": row.default_layout_json or {"w": 8, "h": 10, "minW": 1, "minH": 1},
        "revision": row.revision or 1,
        "createdAt": row.created_at,
        "updatedAt": row.updated_at,
    }


def placement_to_dict(r: Placement) -> dict[str, Any]:
    return {
        "id": r.id,
        "pageId": r.page_id,
        "cardId": r.card_id,
        "x": r.x,
        "y": r.y,
        "w": r.w,
        "h": r.h,
        "minW": r.min_w,
        "minH": r.min_h,
        "locked": bool(r.locked),
        "createdAt": r.created_at,
        "updatedAt": r.updated_at,
    }


def _merge_manifest(base: dict, extra: dict) -> dict:
    out = dict(base or {})
    for k, v in (extra or {}).items():
        if k in ("inputs", "paramsSchema") and isinstance(out.get(k), dict) and isinstance(v, dict):
            out[k] = {**out[k], **v}
        else:
            out[k] = v
    return out


def compose_card_defaults(
    source_html: str,
    explicit_manifest: dict[str, Any] | None,
    explicit_params: dict[str, Any] | None,
    explicit_bindings: dict[str, Any] | None,
    explicit_layout: dict[str, Any] | None,
    base_manifest: dict[str, Any] | None = None,
    base_params: dict[str, Any] | None = None,
    base_bindings: dict[str, Any] | None = None,
    base_layout: dict[str, Any] | None = None,
) -> tuple[dict, dict, dict, dict]:
    embedded = extract_manifest_from_html(source_html)
    manifest = _merge_manifest(base_manifest or {}, embedded)
    manifest = _merge_manifest(manifest, explicit_manifest or {})

    params: dict[str, Any] = {}
    for k, spec in (manifest.get("paramsSchema") or {}).items():
        if isinstance(spec, dict) and "default" in spec:
            params[k] = spec["default"]
    params.update(embedded.get("defaultParams") or {})
    params.update(base_params or {})
    if explicit_params is not None:
        params = {**params, **explicit_params}

    bindings = dict(embedded.get("defaultBindings") or {})
    bindings.update(base_bindings or {})
    if explicit_bindings is not None:
        bindings.update(explicit_bindings)

    layout = {"w": 8, "h": 10, "minW": 1, "minH": 1}
    layout.update(embedded.get("defaultLayout") or {})
    layout.update(base_layout or {})
    if explicit_layout is not None:
        layout.update(explicit_layout)

    return manifest, params, bindings, layout


def build_card(
    db: Session,
    *,
    name: str,
    description: str = "",
    is_template: bool = False,
    source_html: str = "",
    manifest: dict[str, Any] | None = None,
    params: dict[str, Any] | None = None,
    bindings: dict[str, Any] | None = None,
    default_layout: dict[str, Any] | None = None,
    fixed_id: str | None = None,
    base_manifest: dict[str, Any] | None = None,
    base_params: dict[str, Any] | None = None,
    base_bindings: dict[str, Any] | None = None,
    base_layout: dict[str, Any] | None = None,
) -> Card:
    m, p, b, dl = compose_card_defaults(
        source_html, manifest, params, bindings, default_layout,
        base_manifest=base_manifest, base_params=base_params, base_bindings=base_bindings, base_layout=base_layout,
    )
    row = Card(
        id=fixed_id or new_id(),
        name=name,
        description=description,
        is_template=is_template,
        kind="sandbox",
        entry="sandbox",
        source_html=source_html,
        manifest_json=m,
        params_json=p,
        bindings_json=b,
        default_layout_json=dl,
        revision=1,
    )
    db.add(row)
    db.flush()
    return row


def clone_card_instance(db: Session, src: Card, *, name: str | None = None, is_template: bool = False) -> Card:
    return build_card(
        db,
        name=name or src.name,
        description=src.description or "",
        is_template=is_template,
        source_html=src.source_html,
        manifest=src.manifest_json,
        params=dict(src.params_json or {}),
        bindings=dict(src.bindings_json or {}),
        default_layout=dict(src.default_layout_json or {"w": 8, "h": 10, "minW": 1, "minH": 1}),
    )


def update_card_row(db: Session, row: Card, payload) -> Card:
    data = payload.model_dump(exclude_unset=True)
    if data.get("name") is not None:
        row.name = data["name"]
    if data.get("description") is not None:
        row.description = data["description"]

    html_changed = data.get("sourceHtml") is not None
    if html_changed:
        row.source_html = data["sourceHtml"]

    manifest = dict(row.manifest_json or {})
    if "manifest" in data and data["manifest"] is not None:
        manifest = _merge_manifest(manifest, data["manifest"])
    if html_changed:
        manifest = _merge_manifest(manifest, extract_manifest_from_html(row.source_html))

    schema_defaults = {
        k: spec["default"]
        for k, spec in (manifest.get("paramsSchema") or {}).items()
        if isinstance(spec, dict) and "default" in spec
    }
    # 显式传入 params / bindings 时整体替换（支持删键）；否则保留卡片已有的值
    params = dict(schema_defaults | data["params"]) if "params" in data and data["params"] is not None else {**schema_defaults, **(row.params_json or {})}
    bindings = dict(data["bindings"]) if "bindings" in data and data["bindings"] is not None else dict(row.bindings_json or {})
    default_layout = dict(row.default_layout_json or {"w": 8, "h": 10, "minW": 1, "minH": 1})
    if "defaultLayout" in data and data["defaultLayout"] is not None:
        default_layout.update(data["defaultLayout"])

    row.manifest_json = manifest
    row.params_json = params
    row.bindings_json = bindings
    row.default_layout_json = default_layout
    row.revision = (row.revision or 1) + 1
    row.updated_at = utc_now_iso()
    db.flush()
    return row


def compact_page_placements(db: Session, page_id: str) -> None:
    from app.services.layout import compact_vertical

    rows = list(db.scalars(select(Placement).where(Placement.page_id == page_id)).all())
    payload = [{"i": r.id, "x": r.x, "y": r.y, "w": r.w, "h": r.h, "static": bool(r.locked)} for r in rows]
    compacted = {it["i"]: it for it in compact_vertical(payload)}
    for r in rows:
        r.x = compacted[r.id]["x"]
        r.y = compacted[r.id]["y"]


def page_to_dict(p) -> dict[str, Any]:
    return {
        "id": p.id,
        "name": p.name,
        "description": p.description or "",
        "icon": p.icon or "layout-dashboard",
        "theme": p.theme or "dark-cards",
        "gridConfig": p.grid_config_json or default_grid_layout(),
        "context": p.context_json or {},
        "revision": p.revision or 1,
        "createdAt": p.created_at,
        "updatedAt": p.updated_at,
    }
