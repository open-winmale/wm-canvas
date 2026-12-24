from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Card
from app.db.session import get_db
from app.schemas.domain import CardUpdate, TemplateCreate
from app.services.cards import build_card, card_to_dict, clone_card_instance, update_card_row

router = APIRouter(prefix="/api/templates", tags=["templates"])


def _get_template(db: Session, tid: str) -> Card:
    row = db.get(Card, tid)
    if row is None or not row.is_template:
        raise HTTPException(status_code=404, detail={"code": "TEMPLATE_NOT_FOUND", "message": "模板不存在"})
    return row


@router.get("")
def list_templates(db: Session = Depends(get_db)):
    rows = list(db.scalars(select(Card).where(Card.is_template.is_(True)).order_by(Card.created_at, Card.id)).all())
    return [card_to_dict(r) for r in rows]


@router.post("", status_code=201)
def create_template(payload: TemplateCreate, db: Session = Depends(get_db)):
    if payload.copyFromCardId:
        src = db.get(Card, payload.copyFromCardId)
        if src is None:
            raise HTTPException(status_code=404, detail={"code": "SOURCE_NOT_FOUND", "message": "源卡片不存在"})
        row = clone_card_instance(db, src, name=payload.name, is_template=True)
        row.description = payload.description or src.description or ""
    else:
        row = build_card(
            db,
            name=payload.name,
            description=payload.description,
            is_template=True,
            source_html=payload.sourceHtml,
            manifest=payload.manifest,
            params=payload.params,
            bindings=payload.bindings,
            default_layout=payload.defaultLayout,
        )
    db.commit()
    return card_to_dict(row)


@router.get("/{template_id}")
def get_template(template_id: str, db: Session = Depends(get_db)):
    return card_to_dict(_get_template(db, template_id))


@router.patch("/{template_id}")
def update_template(template_id: str, payload: CardUpdate, db: Session = Depends(get_db)):
    row = _get_template(db, template_id)
    update_card_row(db, row, payload)
    db.commit()
    return card_to_dict(row)


@router.post("/{template_id}/duplicate", status_code=201)
def duplicate_template(template_id: str, body: dict | None = None, db: Session = Depends(get_db)):
    src = _get_template(db, template_id)
    name = (body or {}).get("name") or f"{src.name}（模板副本）"
    row = clone_card_instance(db, src, name=name, is_template=True)
    db.commit()
    return card_to_dict(row)


@router.delete("/{template_id}")
def delete_template(template_id: str, db: Session = Depends(get_db)):
    row = _get_template(db, template_id)
    db.delete(row)
    db.commit()
    return {"ok": True, "id": template_id}
