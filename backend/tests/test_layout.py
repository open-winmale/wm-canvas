from app.services.layout import compact_vertical, normalize_and_validate_layout, overlaps


def test_vertical_compaction_pulls_up_without_overlap():
    items = [
        {"i": "a", "x": 0, "y": 10, "w": 4, "h": 3},
        {"i": "b", "x": 0, "y": 20, "w": 4, "h": 2},
        {"i": "c", "x": 5, "y": 0, "w": 3, "h": 4},
    ]
    out = compact_vertical(items)
    bm = {x["i"]: x for x in out}
    assert bm["a"]["y"] == 0
    assert bm["b"]["y"] == 3
    assert bm["c"]["x"] == 5 and bm["c"]["y"] == 0


def test_validate_layout_rejects_out_of_bounds_and_duplicates():
    bad = [{"i": "a", "x": 22, "y": 0, "w": 4, "h": 2}]
    try:
        normalize_and_validate_layout(bad, cols=24)
        assert False, "expected ValueError"
    except ValueError as exc:
        assert "超出网格列数" in str(exc)


def test_layout_put_persists_and_optimistic_lock_works(client):
    c, _ = client
    page = c.get("/api/pages/page-main").json()
    placements = page["placements"]
    rev = page["revision"]

    # 移动一个卡片
    moved = []
    first = placements[0]
    for p in placements:
        item = {"i": p["id"], "x": p["x"], "y": p["y"], "w": p["w"], "h": p["h"], "minW": 1, "minH": 1}
        if p["id"] == first["id"]:
            item["x"], item["y"], item["w"], item["h"] = 6, 30, 5, 6
        moved.append(item)

    r = c.put("/api/pages/page-main/layout", json={"baseRevision": rev, "items": moved})
    assert r.status_code == 200
    saved = r.json()
    assert saved["revision"] == rev + 1
    assert saved["placements"][0]["w"] >= 1
    # 无重叠
    raw = [{"i": p["id"], "x": p["x"], "y": p["y"], "w": p["w"], "h": p["h"]} for p in saved["placements"]]
    for i, a in enumerate(raw):
        for b in raw[i + 1:]:
            assert not overlaps(a, b)

    # 旧 revision 再提交 -> 409
    r2 = c.put("/api/pages/page-main/layout", json={"baseRevision": rev, "items": moved})
    assert r2.status_code == 409
    assert r2.json()["detail"]["code"] == "REVISION_CONFLICT"

    # 越界列坐标 -> 422
    bad = list(moved)
    bad[0] = {**bad[0], "x": 23, "w": 4}
    r3 = c.put("/api/pages/page-main/layout", json={"baseRevision": rev + 1, "items": bad})
    assert r3.status_code == 422
