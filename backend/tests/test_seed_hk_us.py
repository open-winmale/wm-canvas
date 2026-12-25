import json
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import app.services.seed as seed_mod
from app.db.models import AppMeta, Card, Page
from app.db.session import Base
from app.services.layout import overlaps

SPEC = json.loads((Path(__file__).resolve().parents[1] / "app" / "presets" / "hk-us" / "board.json").read_text(encoding="utf-8"))

EXPECTED_LAYOUT = {
    "plc-hk-us-kb": (0, 0, 9, 8, 1, 1),
    "plc-hk-us-radar": (9, 0, 15, 8, 8, 6),
    "plc-hk-us-kline": (0, 8, 12, 9, 8, 8),
    "plc-hk-us-hold": (12, 8, 12, 9, 6, 9),
    "plc-hk-us-value": (0, 17, 12, 13, 8, 8),
    "plc-hk-us-rating": (12, 17, 12, 13, 8, 8),
}


def test_hk_us_builtin_page_seeded_with_exact_layout(client):
    c, SessionLocal = client
    pages = c.get("/api/pages").json()
    hk_pages = [p for p in pages if p["id"] == "page-hk-us"]
    assert len(hk_pages) == 1
    assert hk_pages[0]["name"] == "港股美股精选"
    assert hk_pages[0]["cardCount"] == 6

    detail = c.get("/api/pages/page-hk-us").json()
    assert detail["gridConfig"] == SPEC["page"]["gridConfig"]
    assert detail["context"] == SPEC["page"]["context"]
    pl_map = {pl["id"]: pl for pl in detail["placements"]}
    assert set(pl_map) == set(EXPECTED_LAYOUT)
    for pid, expected in EXPECTED_LAYOUT.items():
        pl = pl_map[pid]
        assert (pl["x"], pl["y"], pl["w"], pl["h"], pl["minW"], pl["minH"]) == expected

    raw = [{"x": pl["x"], "y": pl["y"], "w": pl["w"], "h": pl["h"]} for pl in detail["placements"]]
    for i, a in enumerate(raw):
        for b in raw[i + 1:]:
            assert not overlaps(a, b), f"预设布局存在重叠: {a} vs {b}"

    s = SessionLocal()
    try:
        for item in SPEC["cards"]:
            card = s.get(Card, item["cardId"])
            assert card is not None
            assert card.name == item["name"]
            assert card.params_json == item["params"]
            assert card.bindings_json == item["bindings"]
            assert "data-wm-manifest" in card.source_html
    finally:
        s.close()

    # 幂等：重复执行种子不会新增重复看板或改动已有布局
    seed_mod.seed_initial_data()
    pages_after = c.get("/api/pages").json()
    assert len(pages_after) == len(pages)
    assert sum(1 for p in pages_after if p["name"] == "港股美股精选") == 1
    after_detail = c.get("/api/pages/page-hk-us").json()
    assert after_detail["revision"] == detail["revision"]


def test_hk_us_seed_respects_existing_same_name_page(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 't.db'}", connect_args={"check_same_thread": False})
    TestingSession = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    Base.metadata.create_all(bind=engine)
    s = TestingSession()
    s.add(AppMeta(key="initial_seed_v2", value="1"))
    s.add(Page(id="user-hk-us", name="港股美股精选", description="用户自建", theme="dark-cards"))
    s.commit()
    s.close()

    monkeypatch.setattr(seed_mod, "SessionLocal", TestingSession)
    seed_mod.seed_initial_data()

    s = TestingSession()
    try:
        hk_pages = s.query(Page).filter(Page.name == "港股美股精选").all()
        assert len(hk_pages) == 1
        assert hk_pages[0].id == "user-hk-us"
        assert s.get(Page, "page-hk-us") is None
        assert s.get(AppMeta, seed_mod.HK_US_BOARD_META_KEY) is not None
    finally:
        s.close()
