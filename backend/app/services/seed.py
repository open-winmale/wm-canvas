from __future__ import annotations

import json
from pathlib import Path

from sqlalchemy import select

from app.db.models import AppMeta, Card, Page, Placement
from app.db.session import SessionLocal
from app.services.cards import build_card, clone_card_instance, default_grid_layout, extract_manifest_from_html

PRESETS_DIR = Path(__file__).resolve().parent.parent / "presets"

TEMPLATE_SPECS = [
    ("tpl-market-pulse", "market-pulse.html", "Market Pulse 时钟与开闭市", "极简数字时钟与三大市场实时开闭市状态（本地计算、零外部依赖）。"),
    ("tpl-k-station", "k-station.html", "K-Station 多标的 K 线工作站", "多股票切换、日 K 蜡烛图、MA5/MA20 均线与成交量。"),
    ("tpl-market-temp", "market-temp.html", "A股市场温度仪表", "涨跌全景驱动的市场温度弧形仪表与情绪评级。"),
    ("tpl-heat-wall", "heat-wall.html", "Heat Wall 权重热力墙", "按总市值面积与涨跌幅着色的红涨绿跌热力墙。"),
    ("tpl-index-tape", "index-tape.html", "Index Tape 指数走势", "上证 / 深证 / 恒生切换的日 K 与 MA20 走势。"),
    ("tpl-note", "note.html", "自由文本便签", "Markdown 风格投研笔记与说明卡片。"),
    ("tpl-dividend-lab", "dividend-lab.html", "银行分红分析 Bank Dividend", "申万银行股息率 TTM × 派息率 TTM 分布散点、中位数概览与 Top 榜单，支持股息率/派息率切换排序。"),
]


def _place(db, page_id: str, pid: str, card: Card, x: int, y: int, w: int, h: int) -> None:
    db.add(Placement(
        id=pid, page_id=page_id, card_id=card.id, x=x, y=y, w=w, h=h,
        min_w=1, min_h=1, locked=False,
    ))


STALE_NOTE_HINT = "> 可在右上角菜单「编辑卡片」中修改这段文本。"


def migrate_note_markdown_editor(db) -> None:
    if db.get(AppMeta, "preset_note_md_editor_v1") is not None:
        return
    html = (PRESETS_DIR / "note.html").read_text(encoding="utf-8")
    embedded = extract_manifest_from_html(html)
    manifest = {k: v for k, v in embedded.items() if k not in ("defaultParams", "defaultBindings", "defaultLayout")}

    tpl = db.get(Card, "tpl-note")
    if tpl is not None:
        tpl.source_html = html
        tpl.manifest_json = manifest

    legacy_instances = (
        db.query(Card)
        .filter(
            Card.is_template.is_(False),
            Card.source_html.like("%nt-root%"),
            Card.source_html.like("%function md(%"),
            Card.source_html.notlike("%nt-editor%"),
        )
        .all()
    )
    for card in legacy_instances:
        card.source_html = html
        card.manifest_json = manifest
        card.revision = (card.revision or 1) + 1
    db.flush()

    for row in db.query(Card).filter(Card.source_html == html).all():
        params = dict(row.params_json or {})
        content = params.get("content")
        if isinstance(content, str) and STALE_NOTE_HINT in content:
            cleaned = "\n\n".join(
                block for block in content.split("\n\n") if block.strip() != STALE_NOTE_HINT
            )
            params["content"] = cleaned
            row.params_json = params

    db.add(AppMeta(key="preset_note_md_editor_v1", value="1"))
    db.commit()


def migrate_add_dividend_lab_preset(db) -> None:
    if db.get(AppMeta, "preset_dividend_lab_added_v1") is not None:
        return
    tid = "tpl-dividend-lab"
    if db.get(Card, tid) is None:
        html = (PRESETS_DIR / "dividend-lab.html").read_text(encoding="utf-8")
        embedded = extract_manifest_from_html(html)
        build_card(
            db,
            name="银行分红分析 Bank Dividend",
            description="申万银行股息率 TTM × 派息率 TTM 分布散点、中位数概览与 Top 榜单，支持股息率/派息率切换排序。",
            is_template=True,
            source_html=html,
            manifest={k: v for k, v in embedded.items() if k not in ("defaultParams", "defaultBindings", "defaultLayout")},
            params=embedded.get("defaultParams"),
            bindings=embedded.get("defaultBindings"),
            default_layout=embedded.get("defaultLayout"),
            fixed_id=tid,
        )
    db.add(AppMeta(key="preset_dividend_lab_added_v1", value="1"))
    db.commit()


CBOND_BOARD_META_KEY = "preset_cbond_board_v1"
CBOND_PAGE_ID = "page-cbond"


def migrate_add_cbond_board(db) -> None:
    if db.get(AppMeta, CBOND_BOARD_META_KEY) is not None:
        return

    if db.get(Page, CBOND_PAGE_ID) is None:
        existing_same_name = db.query(Page).filter(Page.name == "转债").first()
        if existing_same_name is None:
            spec = json.loads((PRESETS_DIR / "cbond" / "board.json").read_text(encoding="utf-8"))
            p = spec["page"]
            page = Page(
                id=CBOND_PAGE_ID,
                name=p["name"],
                description=p.get("description") or "",
                icon=p.get("icon") or "layout-dashboard",
                theme=p.get("theme") or "dark-cards",
                grid_config_json=p.get("gridConfig") or default_grid_layout(),
                context_json=p.get("context") or {},
                revision=1,
            )
            db.add(page)
            db.flush()

            for item in spec["cards"]:
                html = (PRESETS_DIR / "cbond" / item["htmlFile"]).read_text(encoding="utf-8")
                embedded = extract_manifest_from_html(html)
                manifest = item.get("manifest") or {
                    k: v for k, v in embedded.items()
                    if k not in ("defaultParams", "defaultBindings", "defaultLayout")
                }
                card = build_card(
                    db,
                    name=item["name"],
                    description=item.get("description") or "",
                    is_template=False,
                    source_html=html,
                    manifest=manifest,
                    params=item.get("params"),
                    bindings=item.get("bindings"),
                    default_layout=item.get("defaultLayout"),
                    fixed_id=item["cardId"],
                )
                pl = item["placement"]
                db.add(Placement(
                    id=item["placementId"],
                    page_id=page.id,
                    card_id=card.id,
                    x=pl["x"],
                    y=pl["y"],
                    w=pl["w"],
                    h=pl["h"],
                    min_w=pl.get("minW", 1),
                    min_h=pl.get("minH", 1),
                    locked=bool(pl.get("locked", False)),
                ))

    db.add(AppMeta(key=CBOND_BOARD_META_KEY, value="1"))
    db.commit()


def seed_initial_data() -> None:
    db = SessionLocal()
    try:
        if db.get(AppMeta, "initial_seed_v2") is not None:
            migrate_note_markdown_editor(db)
            migrate_add_dividend_lab_preset(db)
            migrate_add_cbond_board(db)
            db.commit()
            return

        templates: dict[str, Card] = {}
        for tid, fname, name, desc in TEMPLATE_SPECS:
            row = db.get(Card, tid)
            if row is None:
                html = (PRESETS_DIR / fname).read_text(encoding="utf-8")
                embedded = extract_manifest_from_html(html)
                row = build_card(
                    db,
                    name=name,
                    description=desc,
                    is_template=True,
                    source_html=html,
                    manifest={k: v for k, v in embedded.items() if k not in ("defaultParams", "defaultBindings", "defaultLayout")},
                    params=embedded.get("defaultParams"),
                    bindings=embedded.get("defaultBindings"),
                    default_layout=embedded.get("defaultLayout"),
                    fixed_id=tid,
                )
            templates[tid] = row
        db.flush()

        page1 = Page(
            id="page-main", name="金融全景看板", description="多市场行情、涨跌温度与权重热力总览",
            icon="layout-dashboard", theme="dark-cards", grid_config_json=default_grid_layout(),
            context_json={"symbol": "600519"}, revision=1,
        )
        db.add(page1)
        db.flush()

        c_pulse = clone_card_instance(db, templates["tpl-market-pulse"], name="Market Pulse 时钟")
        c_temp = clone_card_instance(db, templates["tpl-market-temp"], name="A股市场温度")
        c_ks = clone_card_instance(db, templates["tpl-k-station"], name="K-Station 多股 K 线")
        c_hw = clone_card_instance(db, templates["tpl-heat-wall"], name="Heat Wall 权重热力墙")
        c_it = clone_card_instance(db, templates["tpl-index-tape"], name="Index Tape 指数走势")

        _place(db, page1.id, "plc-main-pulse", c_pulse, 0, 0, 6, 9)
        _place(db, page1.id, "plc-main-temp", c_temp, 0, 9, 6, 10)
        _place(db, page1.id, "plc-main-ks", c_ks, 6, 0, 18, 19)
        _place(db, page1.id, "plc-main-hw", c_hw, 0, 19, 12, 12)
        _place(db, page1.id, "plc-main-it", c_it, 12, 19, 12, 12)

        page2 = Page(
            id="page-hk-us", name="港股美股精选", description="基于同一批官方模板创建的独立卡片，各改各的互不影响",
            icon="globe", theme="dark-cards", grid_config_json=default_grid_layout(),
            context_json={"symbol": "NVDA"}, revision=1,
        )
        db.add(page2)
        db.flush()

        hk_pulse = clone_card_instance(db, templates["tpl-market-pulse"], name="Market Pulse 时钟（港美）")
        hk_ks = clone_card_instance(db, templates["tpl-k-station"], name="K-Station 美股科技")
        hk_ks.params_json = {
            **(hk_ks.params_json or {}),
            "symbol": "NVDA",
            "symbols": [
                {"symbol": "NVDA", "label": "英伟达"},
                {"symbol": "AAPL", "label": "苹果"},
                {"symbol": "TSLA", "label": "特斯拉"},
                {"symbol": "MSFT", "label": "微软"},
                {"symbol": "00700", "label": "腾讯控股"},
                {"symbol": "09988", "label": "阿里巴巴"},
            ],
        }
        hk_it = clone_card_instance(db, templates["tpl-index-tape"], name="Index Tape 恒生走势")
        hk_it.params_json = {**(hk_it.params_json or {}), "symbol": "hsi"}

        _place(db, page2.id, "plc-hk-pulse", hk_pulse, 0, 0, 6, 13)
        _place(db, page2.id, "plc-hk-ks", hk_ks, 6, 0, 18, 13)
        _place(db, page2.id, "plc-hk-it", hk_it, 0, 13, 12, 11)

        db.add(AppMeta(key='initial_seed_v2', value='1'))
        db.commit()
        migrate_note_markdown_editor(db)
        migrate_add_dividend_lab_preset(db)
        migrate_add_cbond_board(db)
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
