from __future__ import annotations

import json
import os
import uuid
from datetime import datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import DATA_DIR
from app.db.models import AgentAttachment, AgentChatSession
from app.services.datasources.base import DataQueryError

IMAGE_EXTENSIONS = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}

TEXT_EXTENSIONS = {
    ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".jsonl", ".log",
    ".xml", ".html", ".htm", ".py", ".sql", ".js", ".ts", ".yaml", ".yml", ".ini", ".cfg",
}

MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_EXTRACT_CHARS = 2_000_000
PREVIEW_CHARS = 4_000
DEFAULT_SLICE_LIMIT = 6_000
MAX_SLICE_LIMIT = 20_000
ORPHAN_TTL_HOURS = 24

SCANNED_PDF_NOTICE = "该 PDF 未提取到文字层（可能是扫描件），无法按文本读取。请把相关页面截图后以图片方式发送。"


def get_attachment_dir() -> Path:
    override = (os.environ.get("WMCANVAS_ATTACHMENT_DIR") or "").strip()
    d = Path(override) if override else (DATA_DIR / "agent-attachments")
    d.mkdir(parents=True, exist_ok=True)
    return d


def attachment_to_meta(row: AgentAttachment) -> dict[str, Any]:
    return {
        "id": row.id,
        "url": f"/api/agent/attachments/{row.id}",
        "name": row.filename,
        "mimeType": row.mime_type,
        "size": row.size,
        "kind": row.kind,
        "summaryInfo": row.summary_info,
    }


def _clean_display_name(filename: str | None) -> str:
    raw = (filename or "").replace("\\", "/").split("/")[-1].strip()
    raw = raw.replace("\r", "").replace("\n", "") or "未命名附件"
    return raw[:300]


def _validate_image_magic(raw: bytes, mime: str) -> bool:
    if mime == "image/png":
        return raw.startswith(b"\x89PNG\r\n\x1a\n")
    if mime == "image/jpeg":
        return raw.startswith(b"\xff\xd8\xff")
    if mime == "image/webp":
        return len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"
    return False


def _decode_text_bytes(raw: bytes) -> str:
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        return raw.decode("gb18030", errors="replace")


def _extract_file_text(ext: str, raw: bytes) -> tuple[str, str, bool]:
    if ext in TEXT_EXTENSIONS:
        text = _decode_text_bytes(raw)
        line_count = text.count("\n") + (1 if text and not text.endswith("\n") else 0)
        summary = f"约 {line_count} 行文本"
        return text, summary, False
    elif ext == ".xlsx":
        import pandas as pd

        try:
            xl = pd.ExcelFile(BytesIO(raw), engine="openpyxl")
        except Exception as exc:
            raise DataQueryError(f"Excel 文件读取失败：{exc}", status_code=400, code="invalid_excel", hint="请确认文件是未损坏的 .xlsx 文件") from exc
        names = list(xl.sheet_names)
        shown = ", ".join(names[:5])
        more = f" 等" if len(names) > 5 else ""
        summary = f"共 {len(names)} 个 Sheet（{shown}{more}）"[:450]
        parts: list[str] = []
        total_len = 0
        truncated = False
        for name in names:
            if truncated:
                break
            try:
                df = xl.parse(name)
            except Exception as exc:
                parts.append(f"## Sheet: {name}\n[读取失败：{exc}]")
                continue
            block = f"## Sheet: {name}（{len(df)} 行 × {len(df.columns)} 列）\n" + df.to_csv(index=False, sep="\t")
            remaining = MAX_EXTRACT_CHARS - total_len
            if len(block) > remaining:
                parts.append(block[:max(0, remaining)])
                truncated = True
            else:
                parts.append(block)
                total_len += len(block)
        full = "\n\n".join(parts)
        if truncated and not full.endswith("\n"):
            full += "\n"
        return full, summary, truncated
    elif ext == ".pdf":
        from pypdf import PdfReader

        try:
            reader = PdfReader(BytesIO(raw))
            n_pages = len(reader.pages)
        except Exception as exc:
            raise DataQueryError(f"PDF 文件解析失败：{exc}", status_code=400, code="invalid_pdf", hint="请确认是未加密损坏的 PDF 文件") from exc
        summary = f"共 {n_pages} 页"
        parts = []
        joined_len = 0
        truncated = False
        non_ws_chars = 0
        for i, page in enumerate(reader.pages):
            if truncated:
                break
            try:
                txt = page.extract_text() or ""
            except Exception:
                txt = ""
            non_ws_chars += len("".join(txt.split()))
            block = f"--- 第 {i + 1} 页 ---\n{txt}"
            remaining = MAX_EXTRACT_CHARS - joined_len
            if len(block) > remaining:
                parts.append(block[:max(0, remaining)])
                truncated = True
            else:
                parts.append(block)
                joined_len += len(block)
        full = "\n\n".join(parts)
        if non_ws_chars < 2:
            full = SCANNED_PDF_NOTICE
            truncated = False
        return full, summary, truncated
    raise DataQueryError(f"不支持的文件类型：{ext}", status_code=400, code="unsupported_file_type")


def save_upload(db: Session, filename: str | None, raw: bytes) -> AgentAttachment:
    display = _clean_display_name(filename)
    ext = Path(display).suffix.lower()

    if ext in IMAGE_EXTENSIONS:
        mime = IMAGE_EXTENSIONS[ext]
        if len(raw) > MAX_IMAGE_BYTES:
            raise DataQueryError("图片超过 20MB 大小上限", status_code=413, code="file_too_large")
        if not _validate_image_magic(raw, mime):
            raise DataQueryError("图片内容校验失败：文件内容与图片格式不符", status_code=400, code="invalid_image_magic", hint="仅支持真实的 PNG、JPEG、WebP 图片文件")
        uid = uuid.uuid4().hex
        stored_name = f"{uid}{ext}"
        (get_attachment_dir() / stored_name).write_bytes(raw)
        row = AgentAttachment(
            id=uid,
            filename=display,
            stored_name=stored_name,
            text_name="",
            mime_type=mime,
            kind="image",
            size=len(raw),
            preview_text="",
            total_chars=0,
            summary_info=f"图片（{round(len(raw) / 1024)} KB）",
            truncated=False,
        )
        db.add(row)
        db.commit()
        return row

    if ext == ".xls":
        raise DataQueryError("暂不支持旧版 .xls 格式，请先另存为 .xlsx 后上传", status_code=400, code="unsupported_file_type", hint="请先在 Excel 中另存为 .xlsx 后再上传")
    if ext == ".doc" or ext == ".docx":
        raise DataQueryError("本期暂不支持 Word 文档上传，可先复制正文为文本或 CSV 上传", status_code=400, code="unsupported_file_type", hint="可先复制正文为文本/CSV 上传")
    if ext not in TEXT_EXTENSIONS and ext not in (".xlsx", ".pdf"):
        raise DataQueryError(f"不支持的文件类型：{ext or '无扩展名'}", status_code=400, code="unsupported_file_type", hint="支持图片（PNG/JPEG/WebP）、文本/CSV/JSON、Excel(.xlsx) 与 PDF")
    if len(raw) > MAX_FILE_BYTES:
        raise DataQueryError("文件超过 10MB 大小上限", status_code=413, code="file_too_large")
    if not raw:
        raise DataQueryError("文件内容为空", status_code=400, code="empty_file")

    if ext == ".pdf" and not raw.startswith(b"%PDF-"):
        raise DataQueryError("PDF 文件头校验失败", status_code=400, code="invalid_pdf_magic")

    text, summary, truncated = _extract_file_text(ext, raw)
    if len(text) > MAX_EXTRACT_CHARS:
        text = text[:MAX_EXTRACT_CHARS]
        truncated = True

    uid = uuid.uuid4().hex
    stored_name = f"{uid}{ext}"
    text_name = f"{uid}.txt"
    d = get_attachment_dir()
    (d / stored_name).write_bytes(raw)
    (d / text_name).write_text(text, encoding="utf-8")

    row = AgentAttachment(
        id=uid,
        filename=display,
        stored_name=stored_name,
        text_name=text_name,
        mime_type=mime_for_ext(ext),
        kind="file",
        size=len(raw),
        preview_text=text[:PREVIEW_CHARS],
        total_chars=len(text),
        summary_info=summary,
        truncated=truncated,
    )
    db.add(row)
    db.commit()
    return row


def mime_for_ext(ext: str) -> str:
    mapping = {
        ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".pdf": "application/pdf",
        ".csv": "text/csv",
        ".tsv": "text/tab-separated-values",
        ".json": "application/json",
        ".jsonl": "application/x-ndjson",
        ".md": "text/markdown",
        ".markdown": "text/markdown",
        ".html": "text/html",
        ".htm": "text/html",
        ".xml": "application/xml",
    }
    return mapping.get(ext, "text/plain" if ext in TEXT_EXTENSIONS else "application/octet-stream")


def resolve_stored_path(row: AgentAttachment) -> Path:
    base = get_attachment_dir().resolve()
    name = row.stored_name
    if Path(name).name != name or "/" in name or "\\" in name:
        raise DataQueryError("附件路径不合法", status_code=400, code="invalid_attachment_path")
    target = (base / name).resolve()
    if base not in target.parents:
        raise DataQueryError("附件路径越界", status_code=400, code="invalid_attachment_path")
    if not target.is_file():
        raise DataQueryError("附件文件已不存在", status_code=404, code="attachment_file_missing")
    return target


def read_full_text(row: AgentAttachment) -> str:
    if not row.text_name:
        return ""
    base = get_attachment_dir().resolve()
    if Path(row.text_name).name != row.text_name:
        return ""
    p = (base / row.text_name).resolve()
    if base not in p.parents or not p.is_file():
        return ""
    return p.read_text(encoding="utf-8", errors="replace")


def read_text_slice(row: AgentAttachment, offset: int = 0, limit: int = DEFAULT_SLICE_LIMIT) -> dict[str, Any]:
    offset = max(0, int(offset or 0))
    limit = max(200, min(int(limit or DEFAULT_SLICE_LIMIT), MAX_SLICE_LIMIT))
    text = read_full_text(row)
    total = len(text)
    content = text[offset:offset + limit] if offset < total else ""
    next_pos = offset + len(content)
    next_offset = next_pos if next_pos < total and content else None
    return {
        "offset": offset,
        "limit": limit,
        "totalChars": total,
        "nextOffset": next_offset,
        "truncatedBySourceCap": bool(row.truncated),
        "content": content,
    }


def build_prompt_context(rows: list[AgentAttachment]) -> str:
    blocks: list[str] = []
    for row in rows:
        if row.kind != "file":
            continue
        preview = row.preview_text or ""
        trunc_note = "（注：原始提取文本超过 200 万字符上限已截断）" if row.truncated else ""
        blocks.append(
            f'<attachment id="{row.id}" name="{_clean_display_name(row.filename)}" kind="file" size="{row.size}">\n'
            f"文件摘要：{row.summary_info or '文本文件'}；已提取文本 {row.total_chars} 字符{trunc_note}。\n"
            f"以下是文件前 {len(preview)} 字符预览；如需更多或完整内容，请调用 read_attachment 工具并传入 attachmentId=\"{row.id}\"（可用 offset/limit 分段读取），不要凭空猜测未读取部分。\n"
            f"<preview>\n{preview}\n</preview>\n"
            f"</attachment>"
        )
    return "\n\n".join(blocks)


def cleanup_orphan_attachments(db: Session) -> int:
    try:
        rows = list(db.scalars(select(AgentAttachment)).all())
        if not rows:
            return 0
        refs: list[str] = []
        for r in db.scalars(select(AgentChatSession)).all():
            try:
                refs.append(json.dumps(r.items_json or [], ensure_ascii=False))
            except Exception:
                continue
        blob = "\n".join(refs)
        now = datetime.now(timezone.utc)
        removed = 0
        for row in rows:
            if row.id in blob:
                continue
            try:
                created = datetime.fromisoformat(str(row.created_at).replace("Z", "+00:00"))
                if created.tzinfo is None:
                    created = created.replace(tzinfo=timezone.utc)
            except Exception:
                continue
            if now - created < timedelta(hours=ORPHAN_TTL_HOURS):
                continue
            base = get_attachment_dir()
            for name in (row.stored_name, row.text_name):
                if name and Path(name).name == name:
                    p = base / name
                    try:
                        if p.is_file():
                            p.unlink()
                    except Exception:
                        pass
            db.delete(row)
            removed += 1
        if removed:
            db.commit()
        return removed
    except Exception:
        db.rollback()
        return 0
