import pytest
from sqlalchemy.exc import IntegrityError

from app.db.models import Placement


def test_seed_instances_are_independent_and_db_forbids_sharing(client):
    c, SessionLocal = client
    pages = c.get("/api/pages").json()
    assert len(pages) == 3
    assert pages[0]["id"] == "page-main"

    p1 = c.get("/api/pages/page-main").json()
    p2 = c.get("/api/pages/page-hk-us").json()
    assert len(p1["placements"]) == 5
    assert len(p2["placements"]) == 6

    tpl_ids = {t["id"] for t in c.get("/api/templates").json()}
    assert len(tpl_ids) == 7
    assert "tpl-dividend-lab" in tpl_ids
    assert tpl_ids.isdisjoint({"tpl-data-table", "tpl-blank", "tpl-stat-card"})

    ids1 = {p["cardId"] for p in p1["placements"]}
    ids2 = {p["cardId"] for p in p2["placements"]}
    assert ids1.isdisjoint(ids2), "独立副本模型下，不同页面的卡片实例不能共享 card_id"
    for p in p1["placements"]:
        assert p1["cards"][p["cardId"]]["isTemplate"] is False

    # 数据库层 UNIQUE 约束禁止把同一张卡片再挂到另一个位置
    db = SessionLocal()
    with pytest.raises(IntegrityError):
        db.add(Placement(page_id="page-hk-us", card_id=p1["placements"][0]["cardId"], x=0, y=40, w=4, h=4))
        db.flush()
    db.rollback()
    db.close()


def test_add_from_same_template_twice_creates_independent_copies(client):
    c, _ = client
    r1 = c.post("/api/pages/page-main/cards", json={"templateId": "tpl-k-station"})
    r2 = c.post("/api/pages/page-main/cards", json={"templateId": "tpl-k-station"})
    assert r1.status_code == 201 and r2.status_code == 201
    c1, c2 = r1.json()["card"], r2.json()["card"]
    assert c1["id"] != c2["id"]
    assert c1["sourceHtml"] == c2["sourceHtml"]

    c.patch(f"/api/cards/{c1['id']}", json={"name": "只改第一张", "params": {**c1["params"], "symbol": "600519"}})
    c2_after = c.get(f"/api/cards/{c2['id']}").json()
    tpl_after = c.get("/api/templates/tpl-k-station").json()
    assert c2_after["name"] == c2["name"]
    assert c2_after["params"]["symbol"] == c1["params"]["symbol"] or c2_after["params"]["symbol"] != "600519"
    assert tpl_after["name"] == "K-Station 多标的 K 线工作站"


def test_template_updates_and_deletion_never_affect_placed_cards(client):
    c, _ = client
    tpl = c.post("/api/templates", json={
        "name": "临时模板A",
        "sourceHtml": '<div style="color:#fff;padding:20px">V1</div>',
        "params": {"symbol": "00700"},
    }).json()

    placed = c.post("/api/pages/page-main/cards", json={"templateId": tpl["id"]}).json()
    cid = placed["card"]["id"]
    pid = placed["placement"]["id"]

    # 修改模板 -> 已放在页面上的卡片不受影响
    upd = c.patch(f"/api/templates/{tpl['id']}", json={"sourceHtml": "<div>V2</div>"})
    assert upd.status_code == 200
    assert c.get(f"/api/cards/{cid}").json()["sourceHtml"].find("V1") >= 0

    # 删除模板 -> 已在页面上的卡片继续存在
    assert c.delete(f"/api/templates/{tpl['id']}").status_code == 200
    assert c.get(f"/api/cards/{cid}").status_code == 200

    # 移除摆放 -> 专属卡片实例一并删除
    rm = c.delete(f"/api/placements/{pid}")
    assert rm.status_code == 200
    assert all(p["id"] != pid for p in rm.json()["page"]["placements"])
    assert c.get(f"/api/cards/{cid}").status_code == 404


def test_copy_card_to_another_page_is_independent(client):
    c, _ = client
    src = c.get("/api/pages/page-main").json()
    ks_pl = [p for p in src["placements"] if p["cardId"] in [k for k, v in src["cards"].items() if "K-Station" in v["name"]]][0]
    src_card = src["cards"][ks_pl["cardId"]]

    copy_res = c.post("/api/pages/page-hk-us/cards", json={"sourceCardId": src_card["id"]})
    assert copy_res.status_code == 201
    copy_card = copy_res.json()["card"]
    assert copy_card["id"] != src_card["id"]
    assert copy_card["sourceHtml"] == src_card["sourceHtml"]
    assert copy_card["params"] == src_card["params"]

    c.patch(f"/api/cards/{copy_card['id']}", json={"name": "港美专属K线副本"})
    assert c.get(f"/api/cards/{src_card['id']}").json()["name"] == src_card["name"]


def test_page_delete_cascades_owned_cards_and_placements(client):
    c, _ = client
    page = c.post("/api/pages", json={"name": "临时页面级联测试"}).json()
    created = c.post(f"/api/pages/{page['id']}/cards", json={
        "name": "专属卡",
        "sourceHtml": '<script type="application/json" data-wm-manifest>{"paramsSchema":{"symbol":{"default":"600519"}}}</script><div>ok</div>',
    }).json()
    cid = created["card"]["id"]
    assert created["card"]["params"]["symbol"] == "600519"

    assert c.delete(f"/api/pages/{page['id']}").status_code == 200
    assert c.get(f"/api/pages/{page['id']}").status_code == 404
    assert c.get(f"/api/cards/{cid}").status_code == 404
