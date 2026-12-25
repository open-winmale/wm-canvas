from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

import app.services.seed as seed_mod
from app.db.models import AppMeta, Card, Page
from app.db.session import Base

EXPECTED_LAYOUT = {
    "plc-cb-quote": (0, 0, 12, 16, 6, 10),
    "plc-cb-event-radar": (12, 0, 8, 8, 6, 8),
    "plc-cb-market-temp": (20, 0, 4, 8, 4, 8),
    "plc-cb-breadth": (12, 8, 12, 8, 6, 8),
    "plc-cb-terms": (0, 16, 10, 10, 6, 8),
    "plc-cb-snapshot": (10, 16, 14, 10, 6, 10),
    "plc-cb-opportunity": (0, 26, 11, 8, 6, 8),
}


def test_cbond_builtin_page_seeded_with_exact_layout(client):
    c, SessionLocal = client
    pages = c.get("/api/pages").json()
    cb_pages = [p for p in pages if p["id"] == "page-cbond"]
    assert len(cb_pages) == 1
    assert cb_pages[0]["name"] == "转债"
    assert cb_pages[0]["cardCount"] == 7

    detail = c.get("/api/pages/page-cbond").json()
    assert detail["gridConfig"]["cols"] == 24
    pl_map = {pl["id"]: pl for pl in detail["placements"]}
    assert set(pl_map) == set(EXPECTED_LAYOUT)
    for pid, expected in EXPECTED_LAYOUT.items():
        pl = pl_map[pid]
        assert (pl["x"], pl["y"], pl["w"], pl["h"], pl["minW"], pl["minH"]) == expected

    s = SessionLocal()
    try:
        quote = s.get(Card, "card-cb-quote")
        assert quote.name == "转债行情与估值"
        assert quote.params_json == {"symbol": "113691", "n": 120}
        assert "cbond.bars" in str(quote.bindings_json)
        assert "data-wm-manifest" in quote.source_html
        assert "card-data-error" in quote.source_html
    finally:
        s.close()

    # 幂等：重复执行种子不会新增重复看板或卡片
    seed_mod.seed_initial_data()
    pages_after = c.get("/api/pages").json()
    assert len(pages_after) == len(pages)
    assert sum(1 for p in pages_after if p["name"] == "转债") == 1


def test_cbond_seed_respects_existing_same_name_page(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 't.db'}", connect_args={"check_same_thread": False})
    TestingSession = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    Base.metadata.create_all(bind=engine)
    s = TestingSession()
    s.add(AppMeta(key="initial_seed_v2", value="1"))
    s.add(Page(id="user-cb", name="转债", description="用户自建", theme="dark-cards"))
    s.commit()
    s.close()

    monkeypatch.setattr(seed_mod, "SessionLocal", TestingSession)
    seed_mod.seed_initial_data()

    s = TestingSession()
    try:
        cb_pages = s.query(Page).filter(Page.name == "转债").all()
        assert len(cb_pages) == 1
        assert cb_pages[0].id == "user-cb"
        assert s.get(Page, "page-cbond") is None
        assert s.get(AppMeta, seed_mod.CBOND_BOARD_META_KEY) is not None
    finally:
        s.close()
