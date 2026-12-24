from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Card, Page, Placement, new_id, utc_now_iso
from app.schemas.domain import CanvasCardCreate, LayoutPut, PageCreate, PageUpdate, PlacementPatch
from app.services.cards import (
    build_card,
    card_to_dict,
    clone_card_instance,
    compact_page_placements,
    default_grid_layout,
    page_to_dict,
    placement_to_dict,
)
from app.services.layout import normalize_and_validate_layout


def get_page_row(db: Session, page_id: str) -> Page | None:
    return db.get(Page, page_id)


def get_page_aggregate(db: Session, page_id: str) -> dict[str, Any] | None:
    page = db.get(Page, page_id)
    if page is None:
        return None
    placements = list(db.scalars(select(Placement).where(Placement.page_id == page_id)).all())
    placements.sort(key=lambda p: (p.y, p.x, p.id))
    card_ids = [p.card_id for p in placements]
    cards_map: dict[str, dict[str, Any]] = {}
    if card_ids:
        for c in db.scalars(select(Card).where(Card.id.in_(card_ids))).all():
            cards_map[c.id] = card_to_dict(c)
    return {
        **page_to_dict(page),
        "placements": [placement_to_dict(p) for p in placements],
        "cards": cards_map,
    }


def create_page(db: Session, payload: PageCreate, *, fixed_id: str | None = None) -> Page:
    row = Page(
        id=fixed_id or new_id(),
        name=payload.name,
        description=payload.description,
        icon=payload.icon or "layout-dashboard",
        theme=payload.theme or "dark-cards",
        grid_config_json=payload.gridConfig or default_grid_layout(),
        context_json=payload.context or {},
        revision=1,
    )
    db.add(row)
    db.flush()
    return row


def update_page(db: Session, row: Page, payload: PageUpdate) -> Page:
    data = payload.model_dump(exclude_unset=True)
    for k in ("name", "description", "icon", "theme"):
        if k in data and data[k] is not None:
            setattr(row, k, data[k])
    if data.get("gridConfig") is not None:
        row.grid_config_json = {**(row.grid_config_json or default_grid_layout()), **data["gridConfig"]}
    if data.get("context") is not None:
        row.context_json = data["context"]
    row.revision = (row.revision or 1) + 1
    row.updated_at = utc_now_iso()
    db.flush()
    return row


def delete_page_cascade(db: Session, page: Page) -> None:
    placements = list(db.scalars(select(Placement).where(Placement.page_id == page.id)).all())
    for pr in placements:
        card = db.get(Card, pr.card_id)
        db.delete(pr)
        if card is not None and not card.is_template:
            db.delete(card)
    db.delete(page)
    db.flush()


BLANK_STARTER = """<style>
  .box { width:100%; height:100%; box-sizing:border-box; padding:22px; color:#e5e5e5; font-family:system-ui,sans-serif; display:flex; flex-direction:column; gap:10px; }
  pre { flex:1; overflow:auto; background:rgba(255,255,255,0.04); border-radius:8px; padding:10px; font-size:12px; color:#9ee6b8; margin:0; }
</style>
<div class="box"><div>MY CUSTOM WIDGET</div><pre id="out">等待数据…</pre></div>
<script>
WmWidget.onData(function(ctx) {
  document.getElementById('out').textContent = JSON.stringify(ctx.data, null, 2);
});
</script>"""


def add_canvas_card(db: Session, page: Page, payload: CanvasCardCreate) -> tuple[Card, Placement]:
    from app.services.datasources.base import DataQueryError

    card: Card | None = None
    if payload.templateId:
        src = db.get(Card, payload.templateId)
        if src is None or not src.is_template:
            raise DataQueryError("指定的模板不存在", status_code=404, code="template_not_found")
        card = clone_card_instance(db, src, name=payload.name or src.name)
    elif payload.sourceCardId:
        src = db.get(Card, payload.sourceCardId)
        if src is None:
            raise DataQueryError("要复制的源卡片不存在", status_code=404, code="source_card_not_found")
        card = clone_card_instance(db, src, name=payload.name or f"{src.name}")
    else:
        card = build_card(
            db,
            name=payload.name or "我的创作卡片",
            description=payload.description or "",
            is_template=False,
            source_html=payload.sourceHtml if payload.sourceHtml is not None else BLANK_STARTER,
            params=payload.params,
            bindings=payload.bindings,
        )

    if payload.params is not None:
        card.params_json = {**(card.params_json or {}), **payload.params}
    if payload.bindings is not None:
        card.bindings_json = {**(card.bindings_json or {}), **payload.bindings}

    dl = card.default_layout_json or {}
    existing = list(db.scalars(select(Placement).where(Placement.page_id == page.id)).all())
    max_y = max((p.y + p.h for p in existing), default=0)

    pr = Placement(
        page_id=page.id,
        card_id=card.id,  # UNIQUE 约束：一张卡只属于一个位置
        x=max(0, int(payload.x)) if payload.x is not None else 0,
        y=max(0, int(payload.y)) if payload.y is not None else max_y,
        w=max(1, int(payload.w or dl.get("w", 8))),
        h=max(1, int(payload.h or dl.get("h", 10))),
        min_w=max(1, int(payload.minW if payload.minW is not None else dl.get("minW", 1))),
        min_h=max(1, int(payload.minH if payload.minH is not None else dl.get("minH", 1))),
        locked=bool(payload.locked),
    )
    db.add(pr)
    page.revision = (page.revision or 1) + 1
    page.updated_at = utc_now_iso()
    db.flush()
    compact_page_placements(db, page.id)
    db.flush()
    return card, pr


def patch_placement(db: Session, page: Page, row: Placement, payload: PlacementPatch) -> Placement:
    data = payload.model_dump(exclude_unset=True)
    for k, col in (
        ("x", "x"), ("y", "y"), ("w", "w"), ("h", "h"),
        ("minW", "min_w"), ("minH", "min_h"), ("locked", "locked"),
    ):
        if k in data and data[k] is not None:
            setattr(row, col, bool(data[k]) if k == "locked" else int(data[k]))
    row.w = max(1, row.w)
    row.h = max(1, row.h)
    page.revision = (page.revision or 1) + 1
    page.updated_at = utc_now_iso()
    row.updated_at = utc_now_iso()
    db.flush()
    return row


def remove_placement_and_card(db: Session, placement_id: str) -> Page | None:
    pr = db.get(Placement, placement_id)
    if pr is None:
        return None
    page_id = pr.page_id
    page = db.get(Page, page_id)
    card = db.get(Card, pr.card_id)
    db.delete(pr)
    if card is not None and not card.is_template:
        db.delete(card)
    db.flush()
    compact_page_placements(db, page_id)
    if page is not None:
        page.revision = (page.revision or 1) + 1
        page.updated_at = utc_now_iso()
    db.flush()
    return page


def apply_layout(db: Session, page: Page, payload: LayoutPut) -> dict[str, Any]:
    from fastapi import HTTPException

    current = get_page_aggregate(db, page.id)
    if payload.baseRevision != page.revision:
        raise HTTPException(
            status_code=409,
            detail={"code": "REVISION_CONFLICT", "message": "看板已被其他操作或窗口修改，已为你拉取最新布局。", "page": current},
        )

    existing_rows = list(db.scalars(select(Placement).where(Placement.page_id == page.id)).all())
    by_id = {r.id: r for r in existing_rows}
    incoming_ids = {it.i for it in payload.items}
    if incoming_ids != set(by_id.keys()) or len(payload.items) != len(by_id):
        raise HTTPException(
            status_code=409,
            detail={"code": "LAYOUT_MEMBERSHIP_MISMATCH", "message": "画布卡片列表已变化，已同步最新看板状态。", "page": current},
        )

    cols = int((page.grid_config_json or {}).get("cols", 24))
    raw_items = []
    for item in payload.items:
        pr = by_id[item.i]
        raw_items.append({
            "i": item.i,
            "x": item.x,
            "y": item.y,
            "w": item.w,
            "h": item.h,
            "minW": max(1, item.minW if item.minW is not None else pr.min_w),
            "minH": max(1, item.minH if item.minH is not None else pr.min_h),
            "static": item.static if item.static is not None else pr.locked,
        })

    try:
        normalized = normalize_and_validate_layout(raw_items, cols, allow_overlap=False, compact=True)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "INVALID_LAYOUT", "message": str(exc)}) from exc

    norm_map = {it["i"]: it for it in normalized}
    for pr in existing_rows:
        n = norm_map[pr.id]
        pr.x, pr.y, pr.w, pr.h = n["x"], n["y"], n["w"], n["h"]
        pr.min_w, pr.min_h = n["minW"], n["minH"]
        pr.locked = n["static"]
        pr.updated_at = utc_now_iso()
    page.revision = (page.revision or 1) + 1
    page.updated_at = utc_now_iso()
    db.flush()
    return get_page_aggregate(db, page.id)
