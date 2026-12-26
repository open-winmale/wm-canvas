from __future__ import annotations

import io
import sqlite3
import zipfile
from pathlib import Path

import pytest
from sqlalchemy import create_engine, inspect, text

from app.db import migrations as mig


@pytest.fixture()
def skill_client(client, tmp_path, monkeypatch):
    c, TestingSession = client
    skills_dir = tmp_path / "agent-skills"
    monkeypatch.setenv("WMCANVAS_SKILLS_DIR", str(skills_dir))
    return c, TestingSession, skills_dir


def _make_zip(files: dict[str, str]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, content in files.items():
            zf.writestr(name, content)
    return buf.getvalue()


def test_builtin_skills_catalog_and_activation(skill_client):
    c, _, _ = skill_client
    r = c.get("/api/agent/skills")
    assert r.status_code == 200
    items = r.json()
    craft_names = {"wmcanvas-card-craft", "wmshare-data-playbook", "dashboard-layout-sop"}
    names = {it["name"] for it in items}
    assert craft_names.issubset(names)
    assert all(it["source"] == "builtin" and it["enabled"] for it in items if it["name"] in craft_names)

    cat = c.get("/api/agent/skills/runtime/catalog").json()
    cat_names = {s["name"] for s in cat["skills"]}
    assert "wmcanvas-card-craft" in cat_names
    assert all("description" in s for s in cat["skills"])

    act = c.post("/api/agent/skills/runtime/activate", json={"name": "wmcanvas-card-craft"})
    assert act.status_code == 200
    text_body = act.json()["text"]
    assert '<skill_content name="wmcanvas-card-craft">' in text_body
    assert text_body.strip().endswith("</skill_content>")
    assert "WmWidget.retryData()" in text_body


def test_skill_toggle_hides_from_catalog_and_blocks_activation(skill_client):
    c, _, _ = skill_client
    items = c.get("/api/agent/skills").json()
    target = next(it for it in items if it["name"] == "wmshare-data-playbook")

    r = c.patch(f"/api/agent/skills/{target['id']}", json={"enabled": False})
    assert r.status_code == 200 and r.json()["enabled"] is False

    cat = c.get("/api/agent/skills/runtime/catalog").json()
    assert "wmshare-data-playbook" not in {s["name"] for s in cat["skills"]}

    act = c.post("/api/agent/skills/runtime/activate", json={"name": "wmshare-data-playbook"})
    assert act.status_code == 403

    r2 = c.patch(f"/api/agent/skills/{target['id']}", json={"enabled": True})
    assert r2.json()["enabled"] is True
    assert c.post("/api/agent/skills/runtime/activate", json={"name": "wmshare-data-playbook"}).status_code == 200

    # 内置技能不可删除
    assert c.delete(f"/api/agent/skills/{target['id']}").status_code == 400


def test_custom_skill_create_and_delete(skill_client):
    c, _, _ = skill_client
    r = c.post("/api/agent/skills", json={
        "name": "my-custom-sop",
        "description": "测试自定义投研流程",
        "content": "## 第一步\n先查数据再画图。",
    })
    assert r.status_code == 201, r.text
    sid = r.json()["id"]
    assert r.json()["source"] == "custom"

    # 非法名称拒绝
    bad = c.post("/api/agent/skills", json={"name": "Bad_Name", "description": "x", "content": "正文"})
    assert bad.status_code == 400

    res = c.post("/api/agent/skills/runtime/activate", json={"name": "my-custom-sop"})
    assert res.status_code == 200 and "先查数据再画图" in res.json()["text"]

    assert c.delete(f"/api/agent/skills/{sid}").status_code == 200
    assert c.post("/api/agent/skills/runtime/activate", json={"name": "my-custom-sop"}).status_code == 404


def test_zip_import_and_resource_sandbox(skill_client):
    c, _, skills_dir = skill_client
    payload = _make_zip({
        "outer/my-skill/SKILL.md": "---\nname: zip-skill\ndescription: 来自压缩包的测试技能\n---\n\n正文：参考 references/fields.md\n",
        "outer/my-skill/references/fields.md": "字段说明：alpha = 1",
        "outer/other-ignored/readme.md": "不在技能根下的文件不导入",
    })
    r = c.post("/api/agent/skills/import", files={"file": ("skill.zip", payload, "application/zip")})
    assert r.status_code == 201, r.text
    assert r.json()["name"] == "zip-skill" and r.json()["resourceCount"] == 1

    act = c.post("/api/agent/skills/runtime/activate", json={"name": "zip-skill"}).json()["text"]
    assert "references/fields.md" in act
    assert "skill_resources" in act

    ok_res = c.post("/api/agent/skills/runtime/resource", json={"name": "zip-skill", "path": "references/fields.md"})
    assert ok_res.status_code == 200 and "alpha = 1" in ok_res.json()["content"]

    for evil in ("../SKILL.md", "..\\..\\Windows\\win.ini", "/etc/passwd", "C:/Windows/win.ini", "a/../../b.md"):
        bad = c.post("/api/agent/skills/runtime/resource", json={"name": "zip-skill", "path": evil})
        assert bad.status_code == 400, f"should reject {evil}"

    # Zip Slip 路径穿越拒绝
    evil_zip = _make_zip({"../evil/SKILL.md": "---\nname: evil-s\ndescription: bad\n---\nx"})
    r_evil = c.post("/api/agent/skills/import", files={"file": ("evil.zip", evil_zip, "application/zip")})
    assert r_evil.status_code == 400
    assert not (skills_dir.parent / "evil").exists()

    # 符号链接 entry 拒绝
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        info = zipfile.ZipInfo("sym/SKILL.md")
        info.external_attr = (0o120777 << 16)
        zf.writestr(info, "target")
        zf.writestr("sym/other", "x")
    r_sym = c.post("/api/agent/skills/import", files={"file": ("sym.zip", buf.getvalue(), "application/zip")})
    assert r_sym.status_code == 400

    # 同名冲突与覆盖
    r_dup = c.post("/api/agent/skills/import", files={"file": ("skill.zip", payload, "application/zip")})
    assert r_dup.status_code == 400
    r_over = c.post("/api/agent/skills/import?overwrite=true", files={"file": ("skill.zip", payload, "application/zip")})
    assert r_over.status_code == 201

    # 内置同名不可通过 zip 覆盖
    builtin_zip = _make_zip({"SKILL.md": "---\nname: wmcanvas-card-craft\ndescription: fake override\n---\nhijack"})
    r_bi = c.post("/api/agent/skills/import", files={"file": ("bi.zip", builtin_zip, "application/zip")})
    assert r_bi.status_code == 400


def test_v1_database_migrates_to_latest_with_skill_and_mcp_tables(tmp_path):
    db_file = tmp_path / "old-v1.db"
    eng = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    try:
        with eng.begin() as conn:
            conn.exec_driver_sql("CREATE TABLE pages (id VARCHAR(64) PRIMARY KEY, name VARCHAR(200))")
            conn.exec_driver_sql("INSERT INTO pages (id, name) VALUES ('p1', '旧看板')")
            conn.exec_driver_sql("PRAGMA user_version = 1")

        res = mig.run_migrations(eng)
        assert res["migrated"] is True and res["toVersion"] == mig.MIGRATIONS[-1][0]
        insp = inspect(eng)
        tables = set(insp.get_table_names())
        assert {"pages", "agent_skills", "agent_mcp_servers"}.issubset(tables)
        with eng.connect() as conn:
            assert conn.execute(text("SELECT name FROM pages WHERE id='p1'")).scalar_one() == "旧看板"
            assert conn.exec_driver_sql("PRAGMA user_version").scalar_one() == mig.MIGRATIONS[-1][0]
            assert conn.exec_driver_sql("SELECT COUNT(*) FROM agent_skills").scalar_one() == 0
    finally:
        eng.dispose()



def test_selected_skill_context_preload_and_schema(client):
    from pydantic import ValidationError

    from app.agent.session_manager import build_selected_skills_context
    from app.schemas.domain import AgentMessageCreate

    c, TestingSession = client
    # 触发 master 技能入库
    c.get("/api/agent/skills")

    block, metas = build_selected_skills_context(TestingSession, ["wmcanvas-card-craft", "wm-skillhub", "wmcanvas-card-craft"])
    assert block.startswith("<user_requested_skills>")
    assert block.count('<skill_content name="wmcanvas-card-craft">') == 1
    assert "WinMale" in block or "winmale_official_master" in block
    assert [m["name"] for m in metas] == ["wmcanvas-card-craft", "wm-skillhub"]

    with pytest.raises(ValueError):
        build_selected_skills_context(TestingSession, ["not-existing-skill"])

    ok_msg = AgentMessageCreate(message="", attachmentIds=[], skillNames=["wm-skillhub"])
    assert ok_msg.skillNames == ["wm-skillhub"]
    with pytest.raises(ValidationError):
        AgentMessageCreate(message="", attachmentIds=[], skillNames=[])
