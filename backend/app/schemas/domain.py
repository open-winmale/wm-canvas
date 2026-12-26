from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


class APIModel(BaseModel):
    model_config = ConfigDict(extra="allow", populate_by_name=True)


class QuerySpec(APIModel):
    sourceType: str = "wmshare"
    sourceId: str | None = None
    mode: str = "api"
    operation: str
    args: dict[str, Any] = Field(default_factory=dict)
    transforms: list[dict[str, Any]] = Field(default_factory=list)
    cacheTtlSec: int | None = None
    market: str | None = None


class DataQueryRequest(APIModel):
    query: QuerySpec
    params: dict[str, Any] = Field(default_factory=dict)
    context: dict[str, Any] = Field(default_factory=dict)
    resolvedArgs: dict[str, Any] | None = None
    forceRefresh: bool = False


class DataBatchRequest(APIModel):
    items: list[DataQueryRequest] = Field(max_length=200)
    forceRefresh: bool = False


class LayoutItemIn(APIModel):
    i: str = Field(min_length=1, max_length=80)
    x: int = Field(ge=0, le=100000)
    y: int = Field(ge=0, le=100000)
    w: int = Field(ge=1, le=1000)
    h: int = Field(ge=1, le=10000)
    minW: int | None = Field(default=None, ge=1)
    minH: int | None = Field(default=None, ge=1)
    maxW: int | None = Field(default=None, ge=1)
    maxH: int | None = Field(default=None, ge=1)
    static: bool | None = None


class LayoutPut(APIModel):
    baseRevision: int = Field(ge=0)
    items: list[LayoutItemIn] = Field(max_length=500)


class PageCreate(APIModel):
    name: str = Field(min_length=1, max_length=200)
    description: str = ""
    icon: str = "layout-dashboard"
    theme: str = "dark-cards"
    gridConfig: dict[str, Any] | None = None
    context: dict[str, Any] = Field(default_factory=dict)


class PageUpdate(APIModel):
    name: str | None = None
    description: str | None = None
    icon: str | None = None
    theme: str | None = None
    gridConfig: dict[str, Any] | None = None
    context: dict[str, Any] | None = None
    baseRevision: int | None = None


class CanvasCardCreate(APIModel):
    """向页面添加一张全新的独立卡片：来源可以是模板、另一张卡片副本，或直接给源码。"""

    templateId: str | None = None
    sourceCardId: str | None = None
    name: str | None = None
    description: str | None = None
    sourceHtml: str | None = None
    params: dict[str, Any] | None = None
    bindings: dict[str, Any] | None = None
    x: int | None = None
    y: int | None = None
    w: int | None = None
    h: int | None = None
    minW: int | None = None
    minH: int | None = None
    locked: bool = False


class CardCreate(APIModel):
    """创建独立的卡片实体（非模板）。"""

    name: str = Field(min_length=1, max_length=200)
    description: str = ""
    sourceHtml: str = ""
    manifest: dict[str, Any] = Field(default_factory=dict)
    params: dict[str, Any] | None = None
    bindings: dict[str, Any] | None = None
    defaultLayout: dict[str, Any] | None = None


class TemplateCreate(APIModel):
    name: str = Field(min_length=1, max_length=200)
    description: str = ""
    copyFromCardId: str | None = None
    sourceHtml: str = ""
    manifest: dict[str, Any] = Field(default_factory=dict)
    params: dict[str, Any] | None = None
    bindings: dict[str, Any] | None = None
    defaultLayout: dict[str, Any] | None = None


class CardUpdate(APIModel):
    name: str | None = None
    description: str | None = None
    sourceHtml: str | None = None
    manifest: dict[str, Any] | None = None
    params: dict[str, Any] | None = None
    bindings: dict[str, Any] | None = None
    defaultLayout: dict[str, Any] | None = None


class PlacementPatch(APIModel):
    x: int | None = None
    y: int | None = None
    w: int | None = None
    h: int | None = None
    minW: int | None = None
    minH: int | None = None
    locked: bool | None = None


class WmSettingsUpdate(APIModel):
    baseUrl: str = "https://api.winmale.com"
    clientId: str = ""
    apiKey: str | None = None
    defaultMarket: str = "cn"

    @model_validator(mode="after")
    def check_market(self):
        if self.defaultMarket not in ("cn", "hk", "us"):
            raise ValueError("defaultMarket 仅支持 cn / hk / us")
        return self


class DataSourceCreate(APIModel):
    type: Literal["http", "static"]
    name: str = Field(min_length=1, max_length=200)
    config: dict[str, Any] = Field(default_factory=dict)
    secret: dict[str, Any] | None = None
    baseUrl: str = ""
    authType: str = "none"
    slug: str = ""
    enabled: bool = True
    security: dict[str, Any] = Field(default_factory=dict)


class DataSourceUpdate(APIModel):
    name: str | None = None
    config: dict[str, Any] | None = None
    secret: dict[str, Any] | None = None
    baseUrl: str | None = None
    authType: str | None = None
    enabled: bool | None = None
    security: dict[str, Any] | None = None
    clearSecret: bool = False


class DataSourceTest(APIModel):
    type: Literal["http", "static"] | None = None
    config: dict[str, Any] = Field(default_factory=dict)
    secret: dict[str, Any] | None = None
    baseUrl: str = ""
    authType: str = "none"
    security: dict[str, Any] = Field(default_factory=dict)
    sourceId: str | None = None


AgentApiType = Literal["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"]


def _validate_http_url(value: str) -> str:
    from urllib.parse import urlparse

    v = (value or "").strip().rstrip("/")
    parsed = urlparse(v)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("Base URL 必须是合法的 http(s):// 地址")
    return v


class AgentModelSpec(APIModel):
    id: str = Field(min_length=1, max_length=200)
    name: str | None = Field(default=None, max_length=200)
    contextWindow: int = Field(default=1000000, ge=1024, le=10_000_000)
    maxTokens: int = Field(default=128000, ge=256, le=2_000_000)
    reasoning: bool = False
    image: bool = False
    api: AgentApiType | None = None

    @model_validator(mode="after")
    def strip_fields(self):
        self.id = self.id.strip()
        if not self.id:
            raise ValueError("模型 ID 不能为空")
        if self.name is not None:
            self.name = self.name.strip() or None
        return self


class AgentProviderCreate(APIModel):
    name: str = Field(min_length=1, max_length=200)
    baseUrl: str = Field(min_length=1, max_length=500)
    api: AgentApiType = "openai-completions"
    apiKey: str | None = None
    models: list[AgentModelSpec] = Field(min_length=1, max_length=100)
    compat: dict[str, Any] = Field(default_factory=dict)
    activate: bool = False

    @model_validator(mode="after")
    def normalize_fields(self):
        self.name = self.name.strip()
        self.baseUrl = _validate_http_url(self.baseUrl)
        ids = [m.id for m in self.models]
        if len(ids) != len(set(ids)):
            raise ValueError("同一供应商下模型 ID 不能重复")
        return self


class AgentProviderUpdate(APIModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    baseUrl: str | None = Field(default=None, min_length=1, max_length=500)
    api: AgentApiType | None = None
    apiKey: str | None = None
    models: list[AgentModelSpec] | None = Field(default=None, min_length=1, max_length=100)
    compat: dict[str, Any] | None = None

    @model_validator(mode="after")
    def normalize_fields(self):
        if self.name is not None:
            self.name = self.name.strip() or None
        if self.baseUrl is not None:
            self.baseUrl = _validate_http_url(self.baseUrl)
        if self.models is not None:
            ids = [m.id for m in self.models]
            if len(ids) != len(set(ids)):
                raise ValueError("同一供应商下模型 ID 不能重复")
        return self


class AgentProviderTestRequest(APIModel):
    providerId: str | None = None
    baseUrl: str = Field(min_length=1, max_length=500)
    api: AgentApiType = "openai-completions"
    apiKey: str | None = None
    model: str = Field(min_length=1, max_length=200)
    compat: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def normalize_fields(self):
        self.baseUrl = _validate_http_url(self.baseUrl)
        self.model = self.model.strip()
        return self


class AgentActiveUpdate(APIModel):
    providerId: str = Field(min_length=1, max_length=64)
    model: str = Field(min_length=1, max_length=200)


class AgentDefaultsUpdate(APIModel):
    defaultContextWindow: int | None = Field(default=None, ge=1024, le=10_000_000)
    defaultMaxTokens: int | None = Field(default=None, ge=256, le=2_000_000)


class AgentSessionCreate(APIModel):
    pageId: str = Field(min_length=1, max_length=64)
    name: str | None = Field(default=None, max_length=200)


class AgentMessageCreate(APIModel):
    message: str = Field(default="", max_length=32000)
    attachmentIds: list[str] = Field(default_factory=list, max_length=8)
    skillNames: list[str] = Field(default_factory=list, max_length=6)

    @model_validator(mode="after")
    def check_not_empty(self):
        clean_skills = [s for s in self.skillNames if str(s).strip()]
        if not self.message.strip() and not self.attachmentIds and not clean_skills:
            raise ValueError("消息、技能与附件不能同时为空")
        return self
