from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.db.models import Card
from app.db.session import get_db
from app.schemas.domain import CardCreate, CardUpdate
from app.services.cards import build_card, card_to_dict, update_card_row

router = APIRouter(prefix="/api/cards", tags=["cards"])


@router.post("", status_code=201)
def create_card_entity(payload: CardCreate, db: Session = Depends(get_db)):
    row = build_card(
        db,
        name=payload.name,
        description=payload.description,
        is_template=False,
        source_html=payload.sourceHtml,
        manifest=payload.manifest,
        params=payload.params,
        bindings=payload.bindings,
        default_layout=payload.defaultLayout,
    )
    db.commit()
    return card_to_dict(row)


@router.get("/{card_id}")
def get_card(card_id: str, db: Session = Depends(get_db)):
    row = db.get(Card, card_id)
    if row is None:
        raise HTTPException(status_code=404, detail={"code": "CARD_NOT_FOUND", "message": "卡片不存在"})
    return card_to_dict(row)


@router.patch("/{card_id}")
def update_card(card_id: str, payload: CardUpdate, db: Session = Depends(get_db)):
    row = db.get(Card, card_id)
    if row is None:
        raise HTTPException(status_code=404, detail={"code": "CARD_NOT_FOUND", "message": "卡片不存在"})
    update_card_row(db, row, payload)
    db.commit()
    return card_to_dict(row)
