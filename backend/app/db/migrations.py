from __future__ import annotations

import logging
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Callable

from sqlalchemy import JSON, Boolean, Connection, Engine, Integer, String, Text, inspect
from sqlalchemy.schema import CreateIndex, CreateTable

from app.db import models as _db_models  # noqa: F401  确保所有模型表已注册到 Base.metadata
from app.db.session import Base

logger = logging.getLogger(__name__)

MAX_BACKUP_FILES = 10

MigrationFn = Callable[[Connection], None]


def _default_literal_clause(conn: Connection, col) -> str | None:
    dflt = col.default
    val = dflt.arg if (dflt is not None and dflt.is_scalar) else None
    if isinstance(val, bool):
        return "1" if val else "0"
    if isinstance(val, (int, float)):
        return str(val)
    if isinstance(val, str):
        escaped = val.replace("'", "''")
        return f"'{escaped}'"

    # callable 默认值（如 default=dict / default=list / default="文本"）与非空列的类型兜底
    raw_arg = dflt.arg if dflt is not None else None
    if raw_arg is dict or (isinstance(val, dict)):
        return "'{}'"
    if raw_arg is list or isinstance(val, list):
        return "'[]'"
    if isinstance(col.type, JSON):
        if raw_arg is list:
            return "'[]'"
        return "'{}'"
    if isinstance(col.type, Boolean):
        return "0"
    if isinstance(col.type, Integer):
        return "0"
    if isinstance(col.type, (String, Text)) or not col.nullable:
        if isinstance(raw_arg, str):
            return f"'{raw_arg}'"
        if not col.nullable:
            return "''"
    return None


def _add_missing_columns_from_metadata(conn: Connection, table_name: str) -> None:
    insp = inspect(conn)
    existing = {c["name"] for c in insp.get_columns(table_name)}
    table = Base.metadata.tables[table_name]
    for col in table.columns:
        if col.name in existing:
            continue
        type_sql = col.type.compile(dialect=conn.dialect)
        col_sql = f'ALTER TABLE "{table_name}" ADD COLUMN "{col.name}" {type_sql}'
        default_clause = _default_literal_clause(conn, col)
        if default_clause is not None:
            col_sql += f" DEFAULT {default_clause}"
        if not col.nullable and default_clause is None:
            row_cnt = conn.exec_driver_sql(f'SELECT COUNT(*) FROM "{table_name}"').scalar_one()
            if row_cnt > 0:
                raise RuntimeError(
                    f"表 {table_name} 缺少非空列 {col.name} 且无法安全自动补默认值，请在 MIGRATIONS 中编写显式迁移"
                )
        conn.exec_driver_sql(col_sql)
        logger.info("[migrate] 表 %s 补齐缺失列 %s", table_name, col.name)


def _baseline_up(conn: Connection) -> None:
    dialect = conn.dialect
    existing_tables = {t for t in inspect(conn).get_table_names() if not t.startswith("sqlite_")}
    for table_name, table in sorted(Base.metadata.tables.items()):
        if table_name not in existing_tables:
            ddl = str(CreateTable(table, if_not_exists=True).compile(dialect=dialect))
            conn.exec_driver_sql(ddl)
            logger.info("[migrate] 新建缺失表 %s", table_name)

    for table_name in sorted(Base.metadata.tables.keys()):
        _add_missing_columns_from_metadata(conn, table_name)

    for table_name in sorted(Base.metadata.tables.keys()):
        table = Base.metadata.tables[table_name]
        for idx in table.indexes:
            ddl = str(CreateIndex(idx, if_not_exists=True).compile(dialect=dialect))
            conn.exec_driver_sql(ddl)


def _create_table_if_missing(conn: Connection, table_name: str) -> None:
    existing = {t for t in inspect(conn).get_table_names() if not t.startswith("sqlite_")}
    if table_name in existing:
        return
    table = Base.metadata.tables[table_name]
    ddl = str(CreateTable(table, if_not_exists=True).compile(dialect=conn.dialect))
    conn.exec_driver_sql(ddl)
    for idx in table.indexes:
        conn.exec_driver_sql(str(CreateIndex(idx, if_not_exists=True).compile(dialect=conn.dialect)))
    logger.info("[migrate] 新建表 %s", table_name)


def _v2_add_agent_skills(conn: Connection) -> None:
    _create_table_if_missing(conn, "agent_skills")


def _v3_add_agent_mcp_servers(conn: Connection) -> None:
    _create_table_if_missing(conn, "agent_mcp_servers")


def _v4_data_hub_up(conn: Connection) -> None:
    import json

    _create_table_if_missing(conn, "data_sources")
    existing_cols = {c["name"] for c in inspect(conn).get_columns("data_sources")}
    add_specs: list[tuple[str, str]] = [
        ("slug", "VARCHAR(80) DEFAULT '' NOT NULL"),
        ("base_url", "VARCHAR(1000) DEFAULT '' NOT NULL"),
        ("auth_type", "VARCHAR(32) DEFAULT 'none' NOT NULL"),
        ("enabled", "BOOLEAN DEFAULT 1 NOT NULL"),
        ("origin", "VARCHAR(16) DEFAULT 'manual' NOT NULL"),
        ("security_json", "JSON DEFAULT '{}'"),
    ]
    for col_name, ddl in add_specs:
        if col_name not in existing_cols:
            conn.exec_driver_sql(f'ALTER TABLE "data_sources" ADD COLUMN "{col_name}" {ddl}')
            logger.info("[migrate] data_sources 补齐列 %s", col_name)

    rows = conn.exec_driver_sql("SELECT id, config_json FROM data_sources").fetchall()
    for row in rows:
        cfg_raw = row[1]
        cfg: dict = {}
        if isinstance(cfg_raw, dict):
            cfg = cfg_raw
        elif isinstance(cfg_raw, str) and cfg_raw.strip():
            try:
                parsed = json.loads(cfg_raw)
                cfg = parsed if isinstance(parsed, dict) else {}
            except Exception:
                cfg = {}
        base_url = str(cfg.get("url") or cfg.get("baseUrl") or "").strip()[:1000]
        slug = f"ds_{str(row[0])[:8]}"
        conn.exec_driver_sql(
            "UPDATE data_sources SET base_url = ?, slug = CASE WHEN slug IS NULL OR slug = '' THEN ? ELSE slug END WHERE id = ?",
            (base_url, slug, row[0]),
        )

    _create_table_if_missing(conn, "data_operations")
    _create_table_if_missing(conn, "data_source_proposals")


def _v5_winmale_skill_meta(conn: Connection) -> None:
    _create_table_if_missing(conn, "agent_skills")
    existing_cols = {c["name"] for c in inspect(conn).get_columns("agent_skills")}
    specs: list[tuple[str, str]] = [
        ("external_id", "VARCHAR(80) DEFAULT '' NOT NULL"),
        ("version", "VARCHAR(40) DEFAULT '' NOT NULL"),
        ("runtime_mode", "VARCHAR(24) DEFAULT '' NOT NULL"),
    ]
    for col_name, ddl in specs:
        if col_name not in existing_cols:
            conn.exec_driver_sql(f'ALTER TABLE "agent_skills" ADD COLUMN "{col_name}" {ddl}')
            logger.info("[migrate] agent_skills 补齐列 %s", col_name)


# 版本化迁移列表：以后每次改表结构只需在末尾追加一项，例如 (2, "add_card_snapshots", _v2_up)，无需手动改版本号常量。
MIGRATIONS: list[tuple[int, str, MigrationFn]] = [
    (1, "baseline_schema", _baseline_up),
    (2, "add_agent_skills", _v2_add_agent_skills),
    (3, "add_agent_mcp_servers", _v3_add_agent_mcp_servers),
    (4, "data_hub_whitelist", _v4_data_hub_up),
    (5, "winmale_skill_meta", _v5_winmale_skill_meta),
]


def _user_table_names(conn: Connection) -> set[str]:
    rows = conn.exec_driver_sql(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    ).fetchall()
    return {r[0] for r in rows}


def _pragmas_user_version(conn: Connection) -> int:
    return int(conn.exec_driver_sql("PRAGMA user_version").scalar_one())


def _run_in_explicit_transaction(engine: Engine, fn: Callable[[Connection], None]) -> None:
    conn = engine.connect()
    try:
        raw = conn.connection.dbapi_connection
        raw.isolation_level = None
        conn.exec_driver_sql("BEGIN IMMEDIATE")
        try:
            fn(conn)
            conn.exec_driver_sql("COMMIT")
        except Exception:
            conn.exec_driver_sql("ROLLBACK")
            raise
    finally:
        conn.close()


def _backup_sqlite(db_path: Path, from_version: int, to_version: int) -> Path:
    backup_dir = db_path.parent / "backups"
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    dest = backup_dir / f"app-v{from_version}-to-v{to_version}-{stamp}.db"
    seq = 1
    while dest.exists():
        dest = backup_dir / f"app-v{from_version}-to-v{to_version}-{stamp}-{seq}.db"
        seq += 1

    src = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    dst = sqlite3.connect(str(dest))
    try:
        src.backup(dst)
        check = dst.execute("PRAGMA quick_check").fetchone()[0]
        if check != "ok":
            raise RuntimeError(f"迁移前备份完整性校验失败: {check}")
    finally:
        dst.close()
        src.close()

    existing = sorted(backup_dir.glob("app-*-to-*.db"), key=lambda p: p.stat().st_mtime, reverse=True)
    for old in existing[MAX_BACKUP_FILES:]:
        try:
            old.unlink()
        except OSError:
            logger.warning("[migrate] 清理旧备份文件失败: %s", old)

    return dest


def run_migrations(engine: Engine) -> dict:
    target_version = max(v for v, _, _ in MIGRATIONS)
    db_url = str(engine.url)
    is_file_db = engine.url.get_backend_name() == "sqlite" and db_url != "sqlite:///:memory:"
    db_path = Path(str(engine.url.database)) if is_file_db and engine.url.database else None

    with engine.connect() as conn:
        current_version = _pragmas_user_version(conn)
        has_tables = bool(_user_table_names(conn))

    if current_version > target_version:
        logger.warning(
            "[migrate] 数据库 user_version=%s 高于程序支持版本 %s，已跳过自动迁移",
            current_version,
            target_version,
        )
        return {
            "fromVersion": current_version,
            "toVersion": current_version,
            "migrated": False,
            "backupPath": None,
            "applied": [],
            "skippedNewer": True,
        }

    if current_version == target_version and has_tables:
        return {
            "fromVersion": current_version,
            "toVersion": current_version,
            "migrated": False,
            "backupPath": None,
            "applied": [],
            "skippedNewer": False,
        }

    backup_path = None
    if has_tables and db_path is not None and db_path.is_file() and current_version < target_version:
        backup_path = _backup_sqlite(db_path, current_version, target_version)
        logger.info("[migrate] 迁移前已备份数据库到 %s", backup_path)

    applied: list[int] = []
    ordered = sorted(MIGRATIONS, key=lambda m: m[0])
    for version, name, fn in ordered:
        if version <= current_version:
            continue

        def _apply(c: Connection, fn=fn, version=version) -> None:
            fn(c)
            c.exec_driver_sql(f"PRAGMA user_version = {version}")

        _run_in_explicit_transaction(engine, _apply)
        applied.append(version)
        logger.info("[migrate] 已应用 schema 迁移 v%s (%s)", version, name)

    return {
        "fromVersion": current_version,
        "toVersion": target_version,
        "migrated": bool(applied),
        "backupPath": str(backup_path) if backup_path else None,
        "applied": applied,
        "skippedNewer": False,
    }
