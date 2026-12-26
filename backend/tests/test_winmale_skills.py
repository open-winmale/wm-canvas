from __future__ import annotations

import io
import sqlite3
import zipfile
from pathlib import Path

import pytest
from sqlalchemy import create_engine, inspect, select, text

from app.db import migrations as mig
from app.db.models import AgentSkill
from app.services import winmale_bridge as bridge
from app.services import winmale_skill_service as svc


def _make_pack_zip(files: dict[str, str]) -> dict[str, bytes]:
    return {k: v.encode("utf-8") for k, v in files.items()}


@pytest.fixture()
def wm_env(client, tmp_path, monkeypatch):
    c, TestingSession = client
    skills_dir = tmp_path / "skills"
    monkeypatch.setenv("WMCANVAS_SKILLS_DIR", str(skills_dir))

    fake_catalog = [
        {"id": "wm-skillhub", "kind": "skill", "name": "管家", "version": "1.3.9", "summary": "官方管家", "description": "管家", "category": "", "packUrl": "https://res.winmale.com/a.zip", "packVersionUrl": "https://res.winmale.com/a.zip", "runtimeMode": "hub", "anonymous": True, "samplePrompts": []},
        {"id": "wm-company-card", "kind": "skill", "name": "公司卡片", "version": "1.6.2", "summary": "公司一页纸摸底", "description": "公司一页纸", "category": "行情", "packUrl": "https://res.winmale.com/wm-company-card.zip", "packVersionUrl": "https://res.winmale.com/wm-company-card-1.6.2.zip", "runtimeMode": "skill_run", "anonymous": True, "samplePrompts": []},
        {"id": "role-check", "kind": "role", "name": "核对专家", "version": "0.5.0", "summary": "角色编排", "description": "个股核对专家", "category": "角色", "packUrl": "https://res.winmale.com/role.zip", "packVersionUrl": "https://res.winmale.com/role.zip", "runtimeMode": "role", "anonymous": True, "samplePrompts": []},
    ]
    monkeypatch.setattr(bridge, "fetch_hub_catalog", lambda force_refresh=False: fake_catalog)
    monkeypatch.setattr(bridge, "download_pack_files", lambda url: {
        "SKILL.md": b"---\nname: wm-company-card\ndescription: mock card\n---\nmock body",
    })
    monkeypatch.setattr(bridge, "_CATALOG_CACHE", {"fetched_at": 0.0, "items": []})
    monkeypatch.setattr(svc, "_PACK_CACHE", svc.OrderedDict())

    return c, TestingSession, fake_catalog


def test_master_skill_single_entry_lifecycle_and_master_switch(wm_env):
    c, TestingSession, _ = wm_env
    r = c.get("/api/agent/skills")
    assert r.status_code == 200
    items = r.json()
    winmale_items = [x for x in items if x["source"] == "winmale"]
    assert len(winmale_items) == 1 and winmale_items[0]["name"] == "wm-skillhub" and winmale_items[0]["enabled"] is True
    row_id = winmale_items[0]["id"]

    # 通用运行时目录只多出这一条总技能（不铺 47 个子技能）
    cat = c.get("/api/agent/skills/runtime/catalog").json()["skills"]
    assert [x for x in cat if x["name"] == "wm-skillhub"] and len([x for x in cat if x["name"].startswith("wm-")]) == 1

    # 通用激活入口激活总技能 → 返回动态生成的工具映射与目录索引
    act = c.post("/api/agent/skills/runtime/activate", json={"name": "wm-skillhub"})
    assert act.status_code == 200
    text_body = act.json()["text"]
    assert "winmale_run_skill" in text_body and "winmale_skill_guide" in text_body
    assert "wm-company-card" in text_body and "role-check" in text_body

    # 内置官方总技能不可删除
    assert c.delete(f"/api/agent/skills/{row_id}").status_code == 400

    # 总开关关闭后：目录隐藏 + 运行时接口全部 403 拦截
    r_off = c.patch(f"/api/agent/skills/{row_id}", json={"enabled": False})
    assert r_off.status_code == 200 and r_off.json()["enabled"] is False
    # 再次 ensure 也不覆盖用户的关闭状态
    db = TestingSession()
    svc.ensure_master_skill(db)
    assert svc.is_master_enabled(db) is False
    db.close()

    cat2 = c.get("/api/agent/skills/runtime/catalog").json()["skills"]
    assert not any(x["name"] == "wm-skillhub" for x in cat2)

    assert c.post("/api/agent/winmale-skills/runtime/run", json={"skillId": "wm-company-card", "args": {}}).status_code == 403
    assert c.post("/api/agent/winmale-skills/runtime/discover", json={"q": "茅台"}).status_code == 403
    assert c.post("/api/agent/winmale-skills/runtime/guide", json={"skillId": "wm-company-card"}).status_code == 403

    # 重新开启后恢复可用
    c.patch(f"/api/agent/skills/{row_id}", json={"enabled": True})
    assert c.post("/api/agent/winmale-skills/runtime/guide", json={"skillId": "wm-company-card"}).status_code == 200


def test_skill_guide_reads_pack_from_versioned_cache_and_follows_official_update(wm_env, monkeypatch):
    _, TestingSession, fake_catalog = wm_env
    download_calls: list[str] = []

    def fake_download(url: str):
        download_calls.append(url)
        return _make_pack_zip({
            "SKILL.md": "---\nname: wm-company-card\ndescription: 公司一页纸\nversion: 1.6.2\n---\n\n正文参数 include 说明。\n",
            "references/units.md": "单位口径：percent 为小数",
        })

    monkeypatch.setattr(bridge, "download_pack_files", fake_download)

    g1 = svc.get_skill_guide("wm-company-card", "")
    assert g1["version"] == "1.6.2" and "正文参数 include" in g1["text"]
    assert "references/units.md" in g1["resourcePaths"]

    # 同一版本第二次读命中缓存，不重复下载
    svc.get_skill_guide("wm-company-card", "")
    assert len(download_calls) == 1

    # 读取参考文件也从缓存读，不重复下载
    ref = svc.get_skill_guide("wm-company-card", "references/units.md")
    assert ref["found"] is True and "percent 为小数" in ref["text"]
    assert len(download_calls) == 1

    # 路径穿越拒绝
    with pytest.raises(ValueError):
        svc.get_skill_guide("wm-company-card", "../other/SKILL.md")

    # 官方升级到 1.6.3：版本缓存 key 变化自动拉新包，无需用户手动更新
    fake_catalog[1]["version"] = "1.6.3"
    fake_catalog[1]["packVersionUrl"] = "https://res.winmale.com/wm-company-card-1.6.3.zip"
    g2 = svc.get_skill_guide("wm-company-card", "")
    assert g2["version"] == "1.6.3"
    assert len(download_calls) == 2 and "1.6.3" in download_calls[-1]


def test_run_skill_guard_validates_mode_and_injects_latest_version(wm_env, monkeypatch):
    c, _, _ = wm_env
    captured: dict = {}

    def fake_remote(external_id, args, symbol="", market="", skill_version=""):
        captured.update({"id": external_id, "args": args, "symbol": symbol, "market": market, "version": skill_version})
        return {"ok": True}

    monkeypatch.setattr(bridge, "run_remote_skill", fake_remote)

    r = c.post("/api/agent/winmale-skills/runtime/run", json={"skillId": "wm-company-card", "args": {"include": "quote"}, "symbol": "600519"})
    assert r.status_code == 200
    assert captured["version"] == "1.6.2" and captured["symbol"] == "600519"

    # Role 角色包不能走 run
    r_role = c.post("/api/agent/winmale-skills/runtime/run", json={"skillId": "role-check", "args": {}})
    assert r_role.status_code == 400 and "runtime_mode" in r_role.json()["detail"]["message"]

    # discover 不能走 run
    r_disc = c.post("/api/agent/winmale-skills/runtime/run", json={"skillId": "wm-discover", "args": {}})
    assert r_disc.status_code == 400 and "winmale_discover" in r_disc.json()["detail"]["message"]


def test_bridge_token_cache_and_pack_download_cleaning(monkeypatch):
    from app.services.datasources.base import DataQueryError

    # pack 解包只保留 SKILL.md 与 references/examples 文本，丢弃 scripts 和 install.md
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("wm-x/SKILL.md", "---\nname: wm-x\ndescription: x\n---\nbody")
        zf.writestr("wm-x/install.md", "install guide")
        zf.writestr("wm-x/scripts/run.py", "print('hi')")
        zf.writestr("wm-x/references/guide.md", "guide content")
    import httpx

    class FakeResp:
        status_code = 200
        content = buf.getvalue()

    class FakeClient:
        def __init__(self, *a, **kw): pass
        def __enter__(self): return self
        def __exit__(self, *a): pass
        def get(self, url): return FakeResp()

    monkeypatch.setattr(httpx, "Client", FakeClient)
    files = bridge.download_pack_files("https://res.winmale.com/wm-x.zip")
    assert set(files.keys()) == {"SKILL.md", "references/guide.md"}


def test_v4_to_v5_migration_adds_external_columns(tmp_path):
    db_file = tmp_path / "v4.db"
    eng = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    with eng.begin() as conn:
        conn.exec_driver_sql(
            "CREATE TABLE agent_skills (id VARCHAR(64) PRIMARY KEY, name VARCHAR(64) NOT NULL, description TEXT, "
            "source VARCHAR(16), enabled BOOLEAN, dir_name VARCHAR(80), created_at VARCHAR(40), updated_at VARCHAR(40))"
        )
        conn.exec_driver_sql("PRAGMA user_version = 4")
    mig.run_migrations(eng)
    cols = {c["name"] for c in inspect(eng).get_columns("agent_skills")}
    eng.dispose()
    assert {"external_id", "version", "runtime_mode"}.issubset(cols)
