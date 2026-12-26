from __future__ import annotations

import threading
from collections import OrderedDict
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import AgentSkill, utc_now_iso
from app.services import winmale_bridge as bridge
from app.services.agent_skills_service import parse_skill_md

MASTER_NAME = "wm-skillhub"
MASTER_SOURCE = "winmale"

MASTER_DESCRIPTION = (
    "赢麻了（WinMale）官方投研总入口（云端 OpenAPI 实时数据与官方方法论）：A股/港股公司摸底与估值历史分位、"
    "营收利润/现金流/负债质量、分红收息、公告减持雷达、条件选股、策略回测、财务比率口径与买方深度研报编排。"
    "Use when: 用户提出个股摸底、贵不贵/估值、财报分析、分红股息、选股、回测、投研研报，或提到「赢麻了 / WinMale / 金睛 / 研算」时激活。"
)

# 静态兜底索引（官方目录网络拉取失败时仍能让模型找到核心 L1 技能 ID）
FALLBACK_INDEX: list[tuple[str, str, str]] = [
    ("wm-company-card", "公司卡片", "行情、估值分位、成长、质量、股东一页纸摸底，支持多票对比"),
    ("wm-discover", "统一发现", "查证券代码、指标定义公式、SkillHub 官方技能与函数用法（请用 winmale_discover 工具调用）"),
    ("wm-revenue-profit", "营收利润质量", "营收利润水平、增速变化与行业位置"),
    ("wm-cashflow-quality", "现金流质量", "经营现金流与利润对照，检验利润含金量"),
    ("wm-debt-safety", "负债安全", "负债结构与偿债压力、对照行业安全垫"),
    ("wm-dividend-quality", "分红质量", "股息率水平与分红持续性"),
    ("wm-notice-radar", "公告雷达", "公告、减持、回购与大事线索提取"),
    ("wm-screen-index", "条件选股", "按条件筛选股票池与指数估值分位排名"),
    ("wm-backtest", "策略回测", "策略与股票池历史回测出绩效"),
    ("wm-income", "收息分析", "股息排行、单票收息诊断、分红日历与收益拆解"),
    ("wm-watchlist", "自选管理", "关注列表、分组与买卖点备注（需登录凭证）"),
    ("wm-reminder", "研究提醒", "财报或价格提醒（需登录凭证）"),
]

_PACK_LOCK = threading.Lock()
_PACK_CACHE: "OrderedDict[str, dict[str, bytes]]" = OrderedDict()
_MAX_PACK_CACHE = 30


def _master_row(db: Session) -> AgentSkill | None:
    return db.scalar(select(AgentSkill).where(AgentSkill.name == MASTER_NAME))


def ensure_master_skill(db: Session) -> AgentSkill:
    row = _master_row(db)
    if row is None:
        version = ""
        try:
            catalog = bridge.fetch_hub_catalog(force_refresh=False)
            version = next((it.get("version", "") for it in catalog if it["id"] == "wm-skillhub"), "")
        except Exception:
            version = ""
        row = AgentSkill(
            name=MASTER_NAME,
            description=MASTER_DESCRIPTION,
            source=MASTER_SOURCE,
            enabled=True,
            dir_name="",
            external_id=MASTER_NAME,
            version=version,
            runtime_mode="master",
        )
        db.add(row)
        db.commit()
        db.refresh(row)
        return row
    if row.source == MASTER_SOURCE and row.description != MASTER_DESCRIPTION:
        row.description = MASTER_DESCRIPTION
        row.updated_at = utc_now_iso()
        db.commit()
        db.refresh(row)
    return row


def is_master_enabled(db: Session) -> bool:
    row = ensure_master_skill(db)
    return bool(row.enabled)


def assert_master_enabled(db: Session) -> None:
    if not is_master_enabled(db):
        raise PermissionError("WinMale 官方投研技能已被用户在「设置 → Skill 技能」中停用。请告知用户如需使用可在该页面开启后重试。")


def _pack_cache_get(key: str) -> dict[str, bytes] | None:
    with _PACK_LOCK:
        val = _PACK_CACHE.get(key)
        if val is not None:
            _PACK_CACHE.move_to_end(key)
        return val


def _pack_cache_put(key: str, value: dict[str, bytes]) -> None:
    with _PACK_LOCK:
        _PACK_CACHE[key] = value
        _PACK_CACHE.move_to_end(key)
        while len(_PACK_CACHE) > _MAX_PACK_CACHE:
            _PACK_CACHE.popitem(last=False)


def _get_pack_files(item: dict[str, Any]) -> dict[str, bytes]:
    pack_url = item.get("packVersionUrl") or item.get("packUrl")
    version = item.get("version") or "unknown"
    cache_key = f"{item['id']}@{version}"
    cached = _pack_cache_get(cache_key)
    if cached is not None:
        return cached
    files = bridge.download_pack_files(pack_url)
    _pack_cache_put(cache_key, files)
    return files


def find_catalog_item(skill_id: str) -> dict[str, Any] | None:
    sid = (skill_id or "").strip()
    for refresh in (False, True):
        try:
            catalog = bridge.fetch_hub_catalog(force_refresh=refresh)
        except Exception:
            catalog = []
        for it in catalog:
            if it["id"] == sid:
                return it
    return None


def build_tool_mapping_brief() -> str:
    return """[WinMale 专用工具映射速查（禁止执行任何 bash/shell/python/curl，只准用以下工具）]
- 官方 `wm.sh run <id> '<JSON>' [--symbol 600519] [--market cn]` → 工具 `winmale_run_skill(skillId="<id>", args=<JSON对象>, symbol="...", market="...")`（--result 等 CLI 标志不要放进 args）。
- 官方 `$WM discover` / `wm.sh discover` → 工具 `winmale_discover(q="...", domains=[...], market="cn", limit=10)`（wm-discover 不是 run 技能，严禁用 winmale_run_skill 调它）。
- 官方 `wm.sh xs-eval` → 工具 `winmale_xs_eval(code="<XS代码字符串>", symbol="..."或 market="cn")`（@xs:/@file: 本地文件引用不支持，直接把代码本体放入 code）。
- 需要阅读某子技能或 Role 的完整官方用法/参数表/参考文档 → 工具 `winmale_skill_guide(skillId="<官方ID>", resourcePath="<references/...路径，可选>")`。
- 凭证由后端自动处理（自动复用 Wmshare 数据源已配置的 Client ID/API Key 换 OAuth Token，未配置则走匿名公开池）；不要执行 auth/doctor 脚本。"""


def build_master_skill_body() -> str:
    catalog_lines: list[str] = []
    roles_lines: list[str] = []
    hub_ver = ""
    try:
        catalog = bridge.fetch_hub_catalog(force_refresh=False)
        for it in catalog:
            hub_ver = hub_ver or ""
            summary = (it.get("summary") or it.get("description") or "").replace("\n", " ").strip()[:90]
            if it.get("id") == "wm-skillhub" or it.get("id") == "wm-report-extract":
                # 安装管家与本地 PDF 流水线不列入云端路由，避免模型误调
                continue
            line = f"| `{it['id']}` | {it.get('name') or it['id']} | {summary} |"
            if it.get("kind") == "role":
                roles_lines.append(line)
            else:
                catalog_lines.append(line)
    except Exception:
        catalog_lines = []

    if not catalog_lines:
        catalog_lines = [f"| `{i}` | {cn} | {desc} |" for i, cn, desc in FALLBACK_INDEX]

    idx_table = "\n".join(["| 官方 ID | 中文名 | 能力概要 |", "| --- | --- | --- |"] + catalog_lines)
    role_table = ("\n\n### 角色专家包（Role，指导型流程，不可直接 run，先用 winmale_skill_guide 读流程）\n\n| 角色 ID | 名称 | 定位 |\n| --- | --- | --- |\n" + "\n".join(roles_lines)) if roles_lines else ""

    parts = [
        '<winmale_official_master version="live-sync">',
        "# WinMale（赢麻了）官方投研总入口（实时云端同步）",
        "",
        "你已激活 WinMale 官方投研专用通道。所有行情、财务、估值、选股与计算均由 WinMale 云端 OpenAPI 实时提供（跟随官方版本实时更新，无需手动安装或升级子技能）。",
        "",
        "## 一、执行铁律（安全底线）",
        build_tool_mapping_brief(),
        "",
        "## 二、官方可用能力目录索引（实时同步自 SkillHub 官方目录）",
        idx_table,
        role_table,
        "",
        "## 三、标准调用流程（务必按此执行，不要凭经验直接乱传参数）",
        "1. **定位子技能**：从上表按用户需求选最匹配的官方 ID；若拿不准哪个技能或指标/函数名，先调 `winmale_discover(q=用户关键词)` 查一下。",
        "2. **读取该技能的官方说明书**：调用 `winmale_skill_guide(skillId=\"<官方ID>\")` 拉取最新官方 SKILL.md 正文（含精确 args 参数名、include 枚举、单位口径与调用示例）。该说明顶部也附有工具映射规则。若正文提到必须查阅的 `references/xxx.md` 文件，再调 `winmale_skill_guide(skillId=\"<官方ID>\", resourcePath=\"references/xxx.md\")` 读取。",
        "3. **按说明组装参数并执行**：L1 数据技能用 `winmale_run_skill` 调用（例如公司卡片一般传 args={\"include\":\"default\"}、symbol=\"600519\"）。同市场多票尽量一次传 `symbols` 批量查，不要循环单跑；计算型脚本用 `winmale_xs_eval`。",
        "4. **编排复杂任务（可选 Role）**：用户要「深度买方研报 / 公司深读 IC Memo / 金融分析师建模」等复杂任务时，从上方角色表挑匹配 Role，先用 `winmale_skill_guide(skillId=\"role-...\")` 读它的角色分工与编排流程，按它的指引分步调多个 L1 子技能汇总。",
        "",
        "## 四、输出口径与合规（严格遵守）",
        "- **单位口径以子技能官方说明为准**：常见 `percent`/涨跌幅为小数比率（如 -0.0201 展示为 -2.01%，乘 100 并加 %）；`pct_pe_3y` 等分位为 0~1 小数（0.663 即 66.3%）；`total_shares` 单位为股、`total_shares_yi` 为亿股；注意 ADS 与普通股口径差异（`ads_ratio`）。",
        "- **标注数据有效时间与来源**：优先参考返回里的 `freshness`（行情交易日、财报期）信息；对用户关键数字尽量原样附上返回里的 `deeplinks[].markdown` 链接供用户点开官方页面核验；禁止手搓 `panel=` 或 `vs=` 参数拼链接。",
        "- **诚实与免责**：字段为 null 或接口报错时如实说明缺失原因与解决建议（如额度/权限/凭证），绝不外搜来路不明数字硬凑、绝不编造数据填充；投研结论注明「仅供研究参考，不构成投资建议」。",
        "",
        "## 五、与看板卡片联动（可选加分）",
        "如果用户希望把查到的投研指标做成 WmCanvas 看板卡片展示：优先使用能定期更新的已审批数据接口绑定（wmshare 或 HTTP 白名单接口）；若需展示本次 WinMale 查询的特色指标，可把真实返回的数据整理进卡片参数/静态展示并在卡片标题或脚注标明「数据日期 YYYY-MM-DD · 来自 WinMale」，严禁编写假数据。卡片沙箱禁止 fetch 外网。",
        "</winmale_official_master>",
    ]
    return "\n".join(parts)


def activate_master_skill(db: Session, row: AgentSkill | None = None) -> dict[str, Any]:
    body = build_master_skill_body()
    text = (
        f'<skill_content name="{MASTER_NAME}">\n'
        + body
        + "\n</skill_content>"
    )
    return {
        "name": MASTER_NAME,
        "text": text,
        "resourceCount": 0,
        "version": row.version if row else "",
    }


def get_skill_guide(skill_id: str, resource_path: str = "") -> dict[str, Any]:
    item = find_catalog_item(skill_id)
    if item is None:
        raise LookupError(f"官方目录中未找到技能/角色 `{skill_id}`。请用 winmale_discover(q=\"{skill_id}\") 搜索确认正确的官方技能 ID。")

    files = _get_pack_files(item)
    clean_res = (resource_path or "").strip().replace("\\", "/")
    if clean_res:
        parts = clean_res.split("/")
        if clean_res.startswith("/") or ":" in clean_res or any(p in ("", "..") for p in parts):
            raise ValueError("resourcePath 不合法：必须为 references/ 或 examples/ 下的相对路径，不能包含 ..")
        if clean_res not in files:
            avail = sorted(k for k in files if k != "SKILL.md")
            return {
                "skillId": skill_id,
                "found": False,
                "message": f"文件 {clean_res} 在该技能包中不存在或未随知识包分发。可用参考文件见 resourcePaths。",
                "resourcePaths": avail,
            }
        content = files[clean_res].decode("utf-8-sig", errors="replace")
        if len(content) > 30000:
            content = content[:30000] + "\n…（参考文件过长已截断）"
        return {
            "skillId": skill_id,
            "found": True,
            "path": clean_res,
            "version": item.get("version") or "",
            "text": content,
        }

    raw = files["SKILL.md"].decode("utf-8-sig", errors="replace")
    meta, body = parse_skill_md(raw)
    resource_paths = sorted(k for k in files if k != "SKILL.md")
    if len(body) > 45000:
        body = body[:45000] + "\n…（正文过长已截断，可分段用 resourcePath 阅读参考文件）"

    mode = item.get("runtimeMode") or ("role" if skill_id.startswith("role-") else "skill_run")
    guide_text = "\n".join([
        f'<winmale_subskill_guide id="{skill_id}" version="{item.get("version") or ""}" runtime_mode="{mode}">',
        build_tool_mapping_brief(),
        "",
        f"以下为 `{skill_id}` 的官方最新使用说明正文（版本 {item.get('version') or ''}）。正文里提到的 references 参考文件请用 winmale_skill_guide(skillId=\"{skill_id}\", resourcePath=\"路径\") 读取：",
        "",
        body,
        "</winmale_subskill_guide>",
    ])
    return {
        "skillId": skill_id,
        "found": True,
        "version": item.get("version") or "",
        "runtimeMode": mode,
        "kind": item.get("kind"),
        "resourcePaths": resource_paths,
        "text": guide_text,
    }


def run_skill_guarded(db: Session, skill_id: str, args: dict[str, Any], symbol: str, market: str) -> Any:
    assert_master_enabled(db)
    ext_id = (skill_id or "").strip()
    if ext_id == "wm-discover":
        raise ValueError("wm-discover 不是 L1 run 技能，请改用 winmale_discover(q=..., domains=...) 工具。")
    if not bridge.SKILL_ID_RE.match(ext_id):
        raise ValueError(f"skillId 格式不合法：{ext_id}")

    item = find_catalog_item(ext_id)
    skill_version = ""
    if item is not None:
        mode = item.get("runtimeMode") or "skill_run"
        if mode != "skill_run":
            raise ValueError(f"技能 {ext_id} 的 runtime_mode 为 {mode}（非 L1 运行技能），不能直接用 winmale_run_skill。请先用 winmale_skill_guide(skillId=\"{ext_id}\") 阅读它的使用指引。")
        skill_version = item.get("version") or ""
    return bridge.run_remote_skill(ext_id, args, symbol=symbol, market=market, skill_version=skill_version)


def public_status(db: Session) -> dict[str, Any]:
    row = ensure_master_skill(db)
    cap_count = None
    try:
        cat = bridge.fetch_hub_catalog(force_refresh=False)
        cap_count = len([x for x in cat if x["id"] not in ("wm-skillhub", "wm-report-extract")])
    except Exception:
        cap_count = None
    return {
        "skillId": MASTER_NAME,
        "enabled": bool(row.enabled),
        "capabilityCount": cap_count,
        "hubVersion": row.version or "",
    }
