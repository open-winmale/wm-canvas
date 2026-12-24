from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models import Page, Placement
from app.db.session import get_db
from app.schemas.domain import CanvasCardCreate, LayoutPut, PageCreate, PageUpdate, PlacementPatch
from app.services import pages as svc
from app.services.cards import card_to_dict, placement_to_dict

router = APIRouter(prefix="/api", tags=["pages"])


def _not_found():
    return HTTPException(status_code=404, detail={"code": "PAGE_NOT_FOUND", "message": "页面不存在"})


@router.get("/pages")
def list_pages(db: Session = Depends(get_db)):
    rows = list(db.scalars(select(Page).order_by(Page.created_at, Page.id)).all())
    rows.sort(key=lambda p: (0 if p.id == "page-main" else 1, p.created_at or "", p.name))
    out = []
    for p in rows:
        cnt = db.scalar(select(func.count(Placement.id)).where(Placement.page_id == p.id)) or 0
        out.append({**svc.page_to_dict(p), "cardCount": int(cnt)})
    return out


@router.post("/pages", status_code=201)
def create_page(payload: PageCreate, db: Session = Depends(get_db)):
    row = svc.create_page(db, payload)
    db.commit()
    return svc.get_page_aggregate(db, row.id)


@router.get("/pages/{page_id}")
def get_page(page_id: str, db: Session = Depends(get_db)):
    agg = svc.get_page_aggregate(db, page_id)
    if agg is None:
        raise _not_found()
    return agg


@router.patch("/pages/{page_id}")
def update_page(page_id: str, payload: PageUpdate, db: Session = Depends(get_db)):
    row = svc.get_page_row(db, page_id)
    if row is None:
        raise _not_found()
    if payload.baseRevision is not None and payload.baseRevision != row.revision:
        raise HTTPException(
            status_code=409,
            detail={"code": "REVISION_CONFLICT", "message": "页面信息已被修改", "page": svc.get_page_aggregate(db, page_id)},
        )
    svc.update_page(db, row, payload)
    db.commit()
    return svc.get_page_aggregate(db, page_id)


@router.delete("/pages/{page_id}")
def delete_page(page_id: str, db: Session = Depends(get_db)):
    row = svc.get_page_row(db, page_id)
    if row is None:
        raise _not_found()
    svc.delete_page_cascade(db, row)
    db.commit()
    return {"ok": True, "id": page_id}


@router.put("/pages/{page_id}/layout")
def put_layout(page_id: str, payload: LayoutPut, db: Session = Depends(get_db)):
    row = svc.get_page_row(db, page_id)
    if row is None:
        raise _not_found()
    agg = svc.apply_layout(db, row, payload)
    db.commit()
    return agg


@router.post("/pages/{page_id}/cards", status_code=201)
def add_card_to_page(page_id: str, payload: CanvasCardCreate, db: Session = Depends(get_db)):
    page = svc.get_page_row(db, page_id)
    if page is None:
        raise _not_found()
    card, pr = svc.add_canvas_card(db, page, payload)
    db.commit()
    return {
        "card": card_to_dict(card),
        "placement": placement_to_dict(pr),
        "page": svc.get_page_aggregate(db, page_id),
    }


@router.patch("/pages/{page_id}/placements/{placement_id}")
def patch_placement(page_id: str, placement_id: str, payload: PlacementPatch, db: Session = Depends(get_db)):
    page = svc.get_page_row(db, page_id)
    if page is None:
        raise _not_found()
    row = db.get(Placement, placement_id)
    if row is None or row.page_id != page_id:
        raise HTTPException(status_code=404, detail={"code": "PLACEMENT_NOT_FOUND", "message": "摆放位置不存在"})
    svc.patch_placement(db, page, row, payload)
    db.commit()
    return {"placement": placement_to_dict(row), "page": svc.get_page_aggregate(db, page_id)}


@router.delete("/placements/{placement_id}")
def remove_card_from_page(placement_id: str, db: Session = Depends(get_db)):
    page = svc.remove_placement_and_card(db, placement_id)
    if page is None:
        raise HTTPException(status_code=404, detail={"code": "PLACEMENT_NOT_FOUND", "message": "摆放位置不存在或已移除"})
    db.commit()
    return {"ok": True, "page": svc.get_page_aggregate(db, page.id)}
