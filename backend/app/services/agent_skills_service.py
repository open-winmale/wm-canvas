from __future__ import annotations

import io
import os
import re
import shutil
import uuid
import zipfile
from pathlib import Path
from typing import Any

import yaml
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import DATA_DIR
from app.db.models import AgentSkill

SKILL_NAME_RE = re.compile(r"^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$")
MAX_ZIP_BYTES = 5 * 1024 * 1024
MAX_UNPACK_BYTES = 20 * 1024 * 1024
MAX_ZIP_ENTRIES = 200
MAX_RESOURCE_BYTES = 200 * 1024
MAX_SKILL_BODY_CHARS = 60_000
MAX_RESOURCE_LIST = 150

TEXT_EXTENSIONS = {
    ".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".csv", ".tsv",
    ".py", ".js", ".mjs", ".ts", ".html", ".css", ".xml", ".sql", ".toml", ".ini", ".cfg",
}

ALLOWED_SOURCES = {"builtin", "imported", "custom", "winmale"}


def get_builtin_root() -> Path:
    return Path(__file__).resolve().parent.parent / "builtin_skills"


def get_skills_root() -> Path:
    override = (os.environ.get("WMCANVAS_SKILLS_DIR") or "").strip()
    root = Path(override) if override else (DATA_DIR / "agent-skills")
    root.mkdir(parents=True, exist_ok=True)
    return root


def parse_skill_md(text: str) -> tuple[dict[str, Any], str]:
    raw = (text or "").lstrip("﻿")
    if not raw.startswith("---"):
        raise ValueError("SKILL.md 必须以 YAML frontmatter（--- 包裹的 name/description）开头")
    lines = raw.splitlines()
    end_idx = None
    for i in range(1, min(len(lines), 500)):
        if lines[i].strip() == "---":
            end_idx = i
            break
    if end_idx is None:
        raise ValueError("SKILL.md frontmatter 缺少闭合的 ---")
    fm_raw = "\n".join(lines[1:end_idx])
    try:
        fm = yaml.safe_load(fm_raw) or {}
    except yaml.YAMLError as exc:
        raise ValueError(f"SKILL.md frontmatter YAML 解析失败：{exc}") from exc
    if not isinstance(fm, dict):
        raise ValueError("SKILL.md frontmatter 必须是键值对象")
    name = str(fm.get("name") or "").strip()
    description = str(fm.get("description") or "").strip()
    validate_skill_meta(name, description)
    body = "\n".join(lines[end_idx + 1 :]).strip()
    return {"name": name, "description": description}, body


def validate_skill_meta(name: str, description: str) -> None:
    if not name or len(name) > 64 or not SKILL_NAME_RE.match(name):
        raise ValueError("技能 name 不合法：需为 1~64 位小写字母、数字或连字符（-），且以字母或数字开头和结尾")
    if not description or len(description) > 1024:
        raise ValueError("技能 description 不能为空且不能超过 1024 字符")


def build_skill_md(name: str, description: str, body: str) -> str:
    fm = yaml.safe_dump({"name": name, "description": description}, allow_unicode=True, sort_keys=False).strip()
    return f"---\n{fm}\n---\n\n{body.strip()}\n"


def skill_root_for(row: AgentSkill) -> Path:
    if row.source == "builtin":
        base = get_builtin_root()
        root = (base / row.dir_name).resolve()
        if root != base.resolve() and base.resolve() not in root.parents:
            raise ValueError("内置技能目录越界")
        return root
    base = get_skills_root().resolve()
    root = (base / row.dir_name).resolve()
    if root != base and base not in root.parents:
        raise ValueError("技能目录越界")
    return root


def list_readable_resources(skill_root: Path) -> list[str]:
    if not skill_root.is_dir():
        return []
    out: list[str] = []
    root_real = skill_root.resolve()
    for dirpath, dirnames, filenames in os.walk(root_real):
        rel_dir = Path(dirpath).relative_to(root_real)
        depth = 0 if str(rel_dir) == "." else len(rel_dir.parts)
        dirnames[:] = sorted(d for d in dirnames if not d.startswith(".") and depth < 4)
        for fn in sorted(filenames):
            if fn == "SKILL.md" or fn.startswith("."):
                continue
            p = Path(dirpath) / fn
            if p.suffix.lower() not in TEXT_EXTENSIONS:
                continue
            try:
                rp = p.resolve()
                if root_real not in rp.parents or not rp.is_file():
                    continue
            except OSError:
                continue
            rel = rp.relative_to(root_real).as_posix()
            out.append(rel)
            if len(out) >= MAX_RESOURCE_LIST:
                return out
    return sorted(out)


def read_resource_file(skill_root: Path, rel_path: str) -> str:
    rel = (rel_path or "").strip().replace("\\", "/")
    if not rel or rel.startswith("/") or ":" in rel or any(seg in ("", "..") for seg in rel.split("/")):
        raise ValueError("资源路径不合法：必须是技能目录内的相对路径，不能包含 .. 或盘符")
    suffix = Path(rel).suffix.lower()
    if suffix not in TEXT_EXTENSIONS:
        raise ValueError(f"仅支持读取文本资源文件（如 .md/.json/.csv/.py 等），不支持 {suffix or '无扩展名'}")
    root_real = skill_root.resolve()
    target = (root_real / rel).resolve()
    if target != root_real and root_real not in target.parents:
        raise ValueError("资源路径越界，已拒绝读取")
    if not target.is_file():
        raise ValueError(f"资源文件不存在：{rel}")
    if target.stat().st_size > MAX_RESOURCE_BYTES:
        raise ValueError(f"资源文件超过 {MAX_RESOURCE_BYTES // 1024}KB 大小限制，无法一次性读取")
    try:
        return target.read_text(encoding="utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError("资源文件不是有效的 UTF-8 文本") from exc


def sync_builtin_skills(db: Session) -> None:
    root = get_builtin_root()
    if not root.is_dir():
        return
    seen_names: set[str] = set()
    for child in sorted(root.iterdir()):
        md = child / "SKILL.md"
        if not child.is_dir() or not md.is_file():
            continue
        try:
            meta, _ = parse_skill_md(md.read_text(encoding="utf-8"))
        except Exception:
            continue
        name = meta["name"]
        seen_names.add(name)
        row = db.scalar(select(AgentSkill).where(AgentSkill.name == name))
        if row is None:
            db.add(AgentSkill(
                name=name,
                description=meta["description"],
                source="builtin",
                enabled=True,
                dir_name=child.name,
            ))
        elif row.source == "builtin":
            row.description = meta["description"]
            row.dir_name = child.name
    orphans = list(db.scalars(select(AgentSkill).where(AgentSkill.source == "builtin")).all())
    for row in orphans:
        if row.name not in seen_names:
            db.delete(row)
    db.commit()


def public_skill(row: AgentSkill) -> dict[str, Any]:
    if row.source == "winmale":
        return {
            "id": row.id,
            "name": row.name,
            "description": row.description,
            "source": "winmale",
            "enabled": bool(row.enabled),
            "resourceCount": 0,
            "version": row.version or "",
            "createdAt": row.created_at,
            "updatedAt": row.updated_at,
        }
    try:
        resources = list_readable_resources(skill_root_for(row))
    except Exception:
        resources = []
    return {
        "id": row.id,
        "name": row.name,
        "description": row.description,
        "source": row.source if row.source in ALLOWED_SOURCES else "custom",
        "enabled": bool(row.enabled),
        "resourceCount": len(resources),
        "createdAt": row.created_at,
        "updatedAt": row.updated_at,
    }


def get_skill_detail(row: AgentSkill) -> dict[str, Any]:
    if row.source == "winmale":
        from app.services import winmale_skill_service

        text = winmale_skill_service.build_master_skill_body()
        return {
            **public_skill(row),
            "rawMarkdown": text,
            "resources": [],
        }
    root = skill_root_for(row)
    raw = (root / "SKILL.md").read_text(encoding="utf-8")
    return {
        **public_skill(row),
        "rawMarkdown": raw,
        "resources": list_readable_resources(root),
    }


def list_skills(db: Session) -> list[dict[str, Any]]:
    sync_builtin_skills(db)
    from app.services import winmale_skill_service

    winmale_skill_service.ensure_master_skill(db)
    rows = list(db.scalars(select(AgentSkill).order_by(AgentSkill.source, AgentSkill.name)).all())
    order = {"builtin": 0, "imported": 1, "custom": 2}
    rows.sort(key=lambda r: (order.get(r.source, 3), r.name))
    return [public_skill(r) for r in rows]


def set_skill_enabled(db: Session, skill_id: str, enabled: bool) -> dict[str, Any] | None:
    row = db.get(AgentSkill, skill_id)
    if row is None:
        return None
    row.enabled = bool(enabled)
    db.commit()
    db.refresh(row)
    return public_skill(row)


def delete_skill(db: Session, skill_id: str) -> tuple[bool, str]:
    row = db.get(AgentSkill, skill_id)
    if row is None:
        return False, "技能不存在"
    if row.source in ("builtin", "winmale"):
        return False, "内置技能不可删除，可使用开关将其停用"
    root = skill_root_for(row)
    base = get_skills_root().resolve()
    if root != base and base in root.parents and root.is_dir():
        shutil.rmtree(root, ignore_errors=True)
    db.delete(row)
    db.commit()
    return True, ""


def create_custom_skill(db: Session, name: str, description: str, content: str) -> dict[str, Any]:
    name = (name or "").strip()
    description = (description or "").strip()
    content = (content or "").strip()
    if content.startswith("---"):
        meta, body = parse_skill_md(content)
        name, description, body_text = meta["name"], meta["description"], body
    else:
        validate_skill_meta(name, description)
        body_text = content
    if not body_text:
        raise ValueError("技能正文（Markdown 指令内容）不能为空")

    existing = db.scalar(select(AgentSkill).where(AgentSkill.name == name))
    if existing is not None:
        raise ValueError(f"同名技能 {name} 已存在，请先删除或使用其他名称")

    skills_base = get_skills_root().resolve()
    dir_name = name
    target_dir = (skills_base / dir_name).resolve()
    seq = 1
    while target_dir.exists():
        dir_name = f"{name}-{seq}"
        target_dir = (skills_base / dir_name).resolve()
        seq += 1
    target_dir.mkdir(parents=True, exist_ok=False)
    try:
        (target_dir / "SKILL.md").write_text(build_skill_md(name, description, body_text), encoding="utf-8")
    except Exception:
        shutil.rmtree(target_dir, ignore_errors=True)
        raise

    row = AgentSkill(name=name, description=description, source="custom", enabled=True, dir_name=dir_name)
    db.add(row)
    db.commit()
    db.refresh(row)
    return public_skill(row)


def import_skill_zip(db: Session, data: bytes, overwrite: bool = False) -> dict[str, Any]:
    if len(data) > MAX_ZIP_BYTES:
        raise ValueError("压缩包大小不能超过 5MB")
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as exc:
        raise ValueError("上传的文件不是有效的 zip 压缩包") from exc

    with zf:
        infos = [i for i in zf.infolist() if not i.is_dir()]
        if not infos or len(infos) > MAX_ZIP_ENTRIES:
            raise ValueError("压缩包为空或文件数量超过 200 个上限")
        clean: dict[str, zipfile.ZipInfo] = {}
        total_size = 0
        for info in infos:
            mode = (info.external_attr >> 16) & 0o170000
            if mode == 0o120000:
                raise ValueError("压缩包内不允许包含符号链接")
            fn = info.filename.replace("\\", "/")
            if fn.startswith("/") or ":" in fn or any(seg in ("", "..") for seg in fn.split("/")):
                raise ValueError(f"压缩包包含非法路径：{info.filename}")
            total_size += int(info.file_size or 0)
            if total_size > MAX_UNPACK_BYTES:
                raise ValueError("压缩包解压后总大小超过 20MB 限制")
            clean[fn] = info

        skill_entries = [fn for fn in clean if fn.split("/")[-1] == "SKILL.md"]
        if not skill_entries:
            raise ValueError("压缩包中未找到 SKILL.md 文件")
        skill_entries.sort(key=lambda f: (f.count("/"), len(f)))
        chosen = skill_entries[0]
        prefix = chosen[: -len("SKILL.md")]

        tmp_dir = (get_skills_root().resolve() / f".import-{uuid.uuid4().hex}").resolve()
        tmp_dir.mkdir(parents=True, exist_ok=False)
        try:
            for fn in clean:
                if prefix and not fn.startswith(prefix):
                    continue
                rel = fn[len(prefix) :]
                if not rel or rel.endswith("/"):
                    continue
                out_path = (tmp_dir / rel).resolve()
                if tmp_dir not in out_path.parents:
                    raise ValueError(f"压缩包路径越界：{fn}")
                out_path.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(clean[fn], "r") as src:
                    content_bytes = src.read()
                out_path.write_bytes(content_bytes)

            md_path = tmp_dir / "SKILL.md"
            if not md_path.is_file():
                raise ValueError("SKILL.md 读取失败")
            meta, _ = parse_skill_md(md_path.read_text(encoding="utf-8"))
            name, description = meta["name"], meta["description"]

            existing = db.scalar(select(AgentSkill).where(AgentSkill.name == name))
            if existing is not None:
                if existing.source == "builtin":
                    raise ValueError(f"技能 {name} 与内置技能同名，不允许覆盖内置技能")
                if not overwrite:
                    raise ValueError(f"同名技能 {name} 已存在；如需替换请先删除旧技能或勾选覆盖")

            skills_base = get_skills_root().resolve()
            dir_name = name
            target_dir = (skills_base / dir_name).resolve()
            seq = 1
            while target_dir.exists() and (existing is None or target_dir != skill_root_for(existing).resolve()):
                dir_name = f"{name}-{seq}"
                target_dir = (skills_base / dir_name).resolve()
                seq += 1

            if existing is not None:
                old_root = skill_root_for(existing).resolve()
                if old_root != target_dir and old_root != skills_base and skills_base in old_root.parents and old_root.is_dir():
                    shutil.rmtree(old_root, ignore_errors=True)

            backup_dir: Path | None = None
            if target_dir.exists():
                if target_dir == skills_base or skills_base not in target_dir.parents:
                    raise ValueError("技能目标目录不安全，拒绝覆盖")
                backup_dir = skills_base / f".bak-{uuid.uuid4().hex}"
                os.rename(str(target_dir), str(backup_dir))
            try:
                os.rename(str(tmp_dir), str(target_dir))
            except Exception:
                if backup_dir is not None and backup_dir.exists():
                    os.rename(str(backup_dir), str(target_dir))
                raise
            if backup_dir is not None and backup_dir.exists():
                shutil.rmtree(backup_dir, ignore_errors=True)
            if existing is not None:
                existing.description = description
                existing.dir_name = dir_name
                existing.source = "imported"
                existing.enabled = True
                db.commit()
                db.refresh(existing)
                return public_skill(existing)

            row = AgentSkill(name=name, description=description, source="imported", enabled=True, dir_name=dir_name)
            db.add(row)
            db.commit()
            db.refresh(row)
            return public_skill(row)
        finally:
            if tmp_dir.exists():
                shutil.rmtree(tmp_dir, ignore_errors=True)


def runtime_catalog(db: Session) -> list[dict[str, str]]:
    sync_builtin_skills(db)
    from app.services import winmale_skill_service

    winmale_skill_service.ensure_master_skill(db)
    rows = list(db.scalars(select(AgentSkill).where(AgentSkill.enabled.is_(True)).order_by(AgentSkill.name)).all())
    return [{"name": r.name, "description": r.description} for r in rows]


def activate_skill_for_runtime(db: Session, name: str) -> dict[str, Any]:
    sync_builtin_skills(db)
    row = db.scalar(select(AgentSkill).where(AgentSkill.name == (name or "").strip()))
    if row is not None and row.source == "winmale":
        from app.services import winmale_skill_service

        return winmale_skill_service.activate_master_skill(db, row)
    if row is None:
        avail = [r.name for r in db.scalars(select(AgentSkill).where(AgentSkill.enabled.is_(True), AgentSkill.source != "winmale")).all()]
        raise LookupError(f"技能 {name} 不存在或未启用。当前可用技能：{', '.join(sorted(avail)) or '（无）'}")
    if not row.enabled:
        avail = [r.name for r in db.scalars(select(AgentSkill).where(AgentSkill.enabled.is_(True), AgentSkill.source != "winmale")).all()]
        raise PermissionError(f"技能 {row.name} 当前已被用户禁用，请勿激活。当前可用技能：{', '.join(sorted(avail)) or '（无）'}")

    root = skill_root_for(row)
    raw = (root / "SKILL.md").read_text(encoding="utf-8")
    _, body = parse_skill_md(raw)
    truncated = False
    if len(body) > MAX_SKILL_BODY_CHARS:
        body = body[:MAX_SKILL_BODY_CHARS]
        truncated = True

    parts = [f'<skill_content name="{row.name}">', body]
    if truncated:
        parts.append("\n…（技能正文过长已截断）")
    resources = list_readable_resources(root)
    if resources:
        listing = "\n".join(f"- {rel}" for rel in resources)
        parts.append(
            "\n<skill_resources>\n"
            "本技能附带的参考文件（当前环境无文件系统 read 工具；需要查阅时用 read_skill_resource 工具，name 传本技能名，path 传下面的相对路径）：\n"
            f"{listing}\n"
            "</skill_resources>"
        )
    parts.append("\n</skill_content>")
    text = "\n".join(parts)
    return {
        "name": row.name,
        "text": text,
        "resourceCount": len(resources),
    }
