import sqlite3
from pathlib import Path

import pytest
from sqlalchemy import create_engine, inspect

import app.db.migrations as mig


def _make_engine(path: Path):
    return create_engine(f"sqlite:///{path}", connect_args={"check_same_thread": False})


def _user_version(path: Path) -> int:
    con = sqlite3.connect(str(path))
    try:
        return int(con.execute("PRAGMA user_version").fetchone()[0])
    finally:
        con.close()


def _table_cols(path: Path, table: str) -> set[str]:
    con = sqlite3.connect(str(path))
    try:
        return {r[1] for r in con.execute(f'PRAGMA table_info("{table}")')}
    finally:
        con.close()


def test_fresh_db_creates_latest_schema_without_backup(tmp_path):
    db_file = tmp_path / "fresh.db"
    engine = _make_engine(db_file)
    res = mig.run_migrations(engine)
    assert res["migrated"] is True
    assert res["toVersion"] == mig.MIGRATIONS[-1][0]
    assert res["backupPath"] is None
    assert _user_version(db_file) == mig.MIGRATIONS[-1][0]

    insp = inspect(engine)
    for t in ("pages", "cards", "placements", "app_meta", "agent_providers"):
        assert t in insp.get_table_names()
    engine.dispose()

    # 幂等：第二次运行不再变更也不生成备份
    engine2 = _make_engine(db_file)
    res2 = mig.run_migrations(engine2)
    assert res2["migrated"] is False
    engine2.dispose()
    assert not (tmp_path / "backups").exists()


def test_legacy_db_with_missing_columns_and_uncommitted_wal_is_backed_up_first(tmp_path):
    db_file = tmp_path / "legacy.db"
    con = sqlite3.connect(str(db_file))
    con.execute("PRAGMA journal_mode=WAL")
    # 模拟旧版建表：cards 缺 revision、default_layout_json，缺 pages 表
    con.execute('CREATE TABLE cards (id VARCHAR(64) PRIMARY KEY, name VARCHAR(200) NOT NULL, source_html TEXT)')
    con.execute("INSERT INTO cards (id, name, source_html) VALUES ('c1', '用户原卡', '<div>珍贵内容</div>')")
    con.execute('CREATE TABLE custom_user_table (k TEXT PRIMARY KEY, v TEXT)')
    con.execute("INSERT INTO custom_user_table VALUES ('k1', '别动我')")
    con.commit()
    # 插入一条留在 WAL 中不做 checkpoint 的数据，验证在线 backup 能读到 WAL
    con.execute("INSERT INTO cards (id, name, source_html) VALUES ('c2', 'WAL里的新卡', '<div>wal</div>')")
    con.commit()
    con.close()

    engine = _make_engine(db_file)
    res = mig.run_migrations(engine)
    assert res["migrated"] is True
    assert res["fromVersion"] == 0
    assert res["backupPath"] is not None
    backup_file = Path(res["backupPath"])
    assert backup_file.is_file()
    assert backup_file.parent == tmp_path / "backups"
    engine.dispose()

    # 备份里是迁移前的旧结构 + 完整行（含 WAL 里那行），且不含新补列
    b_con = sqlite3.connect(str(backup_file))
    try:
        b_cols = {r[1] for r in b_con.execute('PRAGMA table_info("cards")')}
        assert "revision" not in b_cols
        assert b_con.execute("SELECT COUNT(*) FROM cards").fetchone()[0] == 2
        assert b_con.execute("SELECT source_html FROM cards WHERE id='c1'").fetchone()[0] == "<div>珍贵内容</div>"
        assert b_con.execute("PRAGMA user_version").fetchone()[0] == 0
    finally:
        b_con.close()

    # 迁移后的库：结构补齐、用户原数据完好、非模型自定义表原样保留
    assert _user_version(db_file) == mig.MIGRATIONS[-1][0]
    cols = _table_cols(db_file, "cards")
    assert {"revision", "default_layout_json", "params_json"} <= cols
    v_con = sqlite3.connect(str(db_file))
    try:
        assert v_con.execute("SELECT COUNT(*) FROM cards").fetchone()[0] == 2
        assert v_con.execute("SELECT source_html FROM cards WHERE id='c1'").fetchone()[0] == "<div>珍贵内容</div>"
        assert v_con.execute("SELECT name FROM cards WHERE id='c2'").fetchone()[0] == "WAL里的新卡"
        assert v_con.execute("SELECT v FROM custom_user_table WHERE k='k1'").fetchone()[0] == "别动我"
        assert v_con.execute("SELECT COUNT(*) FROM pages").fetchone()[0] == 0
        assert v_con.execute('SELECT revision FROM cards WHERE id="c1"').fetchone()[0] == 1
    finally:
        v_con.close()


def test_future_versioned_migration_applies_only_newer_versions(tmp_path, monkeypatch):
    db_file = tmp_path / "v1.db"
    engine = _make_engine(db_file)
    mig.run_migrations(engine)
    engine.dispose()
    base_ver = mig.MIGRATIONS[-1][0]

    def _fake_v_next(conn):
        conn.exec_driver_sql('ALTER TABLE "pages" ADD COLUMN "migration_probe" VARCHAR(20) DEFAULT \'ok\'')

    monkeypatch.setattr(mig, "MIGRATIONS", [*mig.MIGRATIONS, (base_ver + 1, "add_probe", _fake_v_next)])

    engine = _make_engine(db_file)
    res = mig.run_migrations(engine)
    assert res["fromVersion"] == base_ver
    assert res["toVersion"] == base_ver + 1
    assert res["applied"] == [base_ver + 1]
    engine.dispose()
    assert "migration_probe" in _table_cols(db_file, "pages")
    assert Path(res["backupPath"]).is_file()


def test_failed_migration_rolls_back_and_keeps_backup(tmp_path, monkeypatch):
    db_file = tmp_path / "rollback.db"
    engine = _make_engine(db_file)
    mig.run_migrations(engine)
    engine.dispose()
    base_ver = mig.MIGRATIONS[-1][0]

    def _bad_migration(conn):
        conn.exec_driver_sql('CREATE TABLE "half_table" (id INTEGER)')
        conn.exec_driver_sql("THIS IS NOT VALID SQL")

    monkeypatch.setattr(mig, "MIGRATIONS", [*mig.MIGRATIONS, (base_ver + 1, "bad", _bad_migration)])

    engine = _make_engine(db_file)
    with pytest.raises(Exception):
        mig.run_migrations(engine)
    engine.dispose()

    assert _user_version(db_file) == base_ver
    con = sqlite3.connect(str(db_file))
    try:
        tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert "half_table" not in tables, "失败迁移产生的部分 DDL 应被事务回滚"
    finally:
        con.close()
    backups = list((tmp_path / "backups").glob("app-*-to-*.db"))
    assert len(backups) == 1, "迁移失败前生成的安全备份应保留在磁盘上"


def test_newer_database_version_is_not_touched(tmp_path):
    db_file = tmp_path / "future.db"
    engine = _make_engine(db_file)
    mig.run_migrations(engine)
    engine.dispose()
    con = sqlite3.connect(str(db_file))
    con.execute("PRAGMA user_version = 999")
    con.commit()
    con.close()

    engine = _make_engine(db_file)
    res = mig.run_migrations(engine)
    assert res["skippedNewer"] is True
    assert res["migrated"] is False
    engine.dispose()
    assert _user_version(db_file) == 999
