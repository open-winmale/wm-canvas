from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import Boolean, ForeignKey, Index, Integer, JSON, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.session import Base


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id() -> str:
    return str(uuid.uuid4())


class TimestampMixin:
    created_at: Mapped[str] = mapped_column(String(40), default=utc_now_iso)
    updated_at: Mapped[str] = mapped_column(String(40), default=utc_now_iso, onupdate=utc_now_iso)


class Page(Base, TimestampMixin):
    __tablename__ = "pages"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="")
    icon: Mapped[str] = mapped_column(String(64), default="layout-dashboard")
    theme: Mapped[str] = mapped_column(String(64), default="dark-cards")
    grid_config_json: Mapped[dict] = mapped_column(JSON, default=dict)
    context_json: Mapped[dict] = mapped_column(JSON, default=dict)
    revision: Mapped[int] = mapped_column(Integer, default=1)


class Card(Base, TimestampMixin):
    __tablename__ = "cards"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="")
    is_template: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    kind: Mapped[str] = mapped_column(String(32), default="sandbox")
    entry: Mapped[str] = mapped_column(String(200), default="sandbox")
    source_html: Mapped[str] = mapped_column(Text, default="")
    manifest_json: Mapped[dict] = mapped_column(JSON, default=dict)
    params_json: Mapped[dict] = mapped_column(JSON, default=dict)
    bindings_json: Mapped[dict] = mapped_column(JSON, default=dict)
    default_layout_json: Mapped[dict] = mapped_column(JSON, default=dict)
    revision: Mapped[int] = mapped_column(Integer, default=1)


class Placement(Base, TimestampMixin):
    __tablename__ = "placements"
    __table_args__ = (
        Index("ix_placements_page_id", "page_id"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=new_id)
    page_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("pages.id", ondelete="CASCADE"), nullable=False
    )
    # UNIQUE 约束保证一张卡片实例最多属于一个摆放位置，物理上禁止跨页共享引用
    card_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("cards.id", ondelete="CASCADE"), nullable=False, unique=True
    )
    x: Mapped[int] = mapped_column(Integer, default=0)
    y: Mapped[int] = mapped_column(Integer, default=0)
    w: Mapped[int] = mapped_column(Integer, default=6)
    h: Mapped[int] = mapped_column(Integer, default=8)
    min_w: Mapped[int] = mapped_column(Integer, default=1)
    min_h: Mapped[int] = mapped_column(Integer, default=1)
    locked: Mapped[bool] = mapped_column(Boolean, default=False)


class AppMeta(Base):
    __tablename__ = "app_meta"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[str] = mapped_column(String(200), default="")


class AgentChatSession(Base, TimestampMixin):
    __tablename__ = "agent_chat_sessions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    page_id: Mapped[str] = mapped_column(String(64), index=True)
    title: Mapped[str] = mapped_column(String(200), default="新对话")
    pi_session_file: Mapped[str] = mapped_column(String(1000), default="")
    items_json: Mapped[list] = mapped_column(JSON, default=list)


class AgentProvider(Base, TimestampMixin):
    __tablename__ = "agent_providers"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=new_id)
    slug: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    base_url: Mapped[str] = mapped_column(String(500), nullable=False)
    api: Mapped[str] = mapped_column(String(32), default="openai-completions")
    models_json: Mapped[list] = mapped_column(JSON, default=list)
    compat_json: Mapped[dict] = mapped_column(JSON, default=dict)
    secret_encrypted: Mapped[str] = mapped_column(Text, default="")


class AgentAttachment(Base, TimestampMixin):
    __tablename__ = "agent_attachments"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    filename: Mapped[str] = mapped_column(String(300), default="")
    stored_name: Mapped[str] = mapped_column(String(80), nullable=False)
    text_name: Mapped[str] = mapped_column(String(80), default="")
    mime_type: Mapped[str] = mapped_column(String(100), default="application/octet-stream")
    kind: Mapped[str] = mapped_column(String(16), default="file")
    size: Mapped[int] = mapped_column(Integer, default=0)
    preview_text: Mapped[str] = mapped_column(Text, default="")
    total_chars: Mapped[int] = mapped_column(Integer, default=0)
    summary_info: Mapped[str] = mapped_column(String(500), default="")
    truncated: Mapped[bool] = mapped_column(Boolean, default=False)


class DataSource(Base, TimestampMixin):
    __tablename__ = "data_sources"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=new_id)
    type: Mapped[str] = mapped_column(String(32), nullable=False)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    config_json: Mapped[dict] = mapped_column(JSON, default=dict)
    secret_encrypted: Mapped[str] = mapped_column(Text, default="")
    slug: Mapped[str] = mapped_column(String(80), default="")
    base_url: Mapped[str] = mapped_column(String(1000), default="")
    auth_type: Mapped[str] = mapped_column(String(32), default="none")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    origin: Mapped[str] = mapped_column(String(16), default="manual")
    security_json: Mapped[dict] = mapped_column(JSON, default=dict)


class DataOperation(Base, TimestampMixin):
    __tablename__ = "data_operations"
    __table_args__ = (
        UniqueConstraint("source_id", "operation_key", name="uq_data_operations_source_op"),
        Index("ix_data_operations_source_id", "source_id"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=new_id)
    source_id: Mapped[str] = mapped_column(String(64), ForeignKey("data_sources.id", ondelete="CASCADE"), nullable=False)
    operation_key: Mapped[str] = mapped_column(String(120), nullable=False)
    label: Mapped[str] = mapped_column(String(200), default="")
    description: Mapped[str] = mapped_column(Text, default="")
    method: Mapped[str] = mapped_column(String(10), default="GET")
    path: Mapped[str] = mapped_column(String(1000), default="")
    request_template_json: Mapped[dict] = mapped_column(JSON, default=dict)
    params_schema_json: Mapped[list] = mapped_column(JSON, default=list)
    response_mapping_json: Mapped[dict] = mapped_column(JSON, default=dict)
    default_cache_ttl_sec: Mapped[int] = mapped_column(Integer, default=60)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    last_test_status: Mapped[str] = mapped_column(String(20), default="")
    last_test_at: Mapped[str] = mapped_column(String(40), default="")
    last_test_summary: Mapped[str] = mapped_column(Text, default="")


class DataSourceProposal(Base, TimestampMixin):
    __tablename__ = "data_source_proposals"
    __table_args__ = (
        Index("ix_datasource_proposals_session_id", "session_id"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=new_id)
    session_id: Mapped[str] = mapped_column(String(64), default="")
    page_id: Mapped[str] = mapped_column(String(64), default="")
    target: Mapped[str] = mapped_column(String(32), default="custom")
    status: Mapped[str] = mapped_column(String(20), default="pending", index=True)
    version: Mapped[int] = mapped_column(Integer, default=1)
    draft_json: Mapped[dict] = mapped_column(JSON, default=dict)
    secret_encrypted: Mapped[str] = mapped_column(Text, default="")
    secret_filled_json: Mapped[list] = mapped_column(JSON, default=list)
    test_report_json: Mapped[dict] = mapped_column(JSON, default=dict)
    applied_source_id: Mapped[str] = mapped_column(String(64), default="")
    decision_note: Mapped[str] = mapped_column(Text, default="")


class AgentSkill(Base, TimestampMixin):
    __tablename__ = "agent_skills"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    description: Mapped[str] = mapped_column(Text, default="")
    source: Mapped[str] = mapped_column(String(16), default="custom")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    dir_name: Mapped[str] = mapped_column(String(80), nullable=False)
    external_id: Mapped[str] = mapped_column(String(80), default="")
    version: Mapped[str] = mapped_column(String(40), default="")
    runtime_mode: Mapped[str] = mapped_column(String(24), default="")


class AgentMcpServer(Base, TimestampMixin):
    __tablename__ = "agent_mcp_servers"

    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    transport: Mapped[str] = mapped_column(String(16), default="stdio")
    command: Mapped[str] = mapped_column(String(500), default="")
    args_json: Mapped[list] = mapped_column(JSON, default=list)
    cwd: Mapped[str] = mapped_column(String(500), default="")
    url: Mapped[str] = mapped_column(String(1000), default="")
    env_json: Mapped[dict] = mapped_column(JSON, default=dict)
    headers_json: Mapped[dict] = mapped_column(JSON, default=dict)
    secret_env_encrypted: Mapped[str] = mapped_column(Text, default="")
    secret_headers_encrypted: Mapped[str] = mapped_column(Text, default="")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    exposure: Mapped[str] = mapped_column(String(16), default="direct")
    timeout_sec: Mapped[int] = mapped_column(Integer, default=60)
    allow_insecure_http: Mapped[bool] = mapped_column(Boolean, default=False)
    description: Mapped[str] = mapped_column(String(500), default="")
