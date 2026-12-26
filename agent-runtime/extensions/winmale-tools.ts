import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const BASE = (process.env.WMCANVAS_API_BASE || "http://127.0.0.1:8000").replace(/\/+$/, "");
const FreeDict = Type.Record(Type.String(), Type.Any());

async function callApi(path: string, method = "GET", body?: unknown, timeoutMs = 120000): Promise<any> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: Object.keys(headers).length ? headers : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: timeoutSignal,
    });
  } catch (err: any) {
    throw new Error(`无法连接 WmCanvas 后端 (${BASE})：${err?.message || String(err)}`);
  }
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!res.ok) {
    const detail = parsed?.detail ?? parsed;
    const msg = typeof detail === "object" && detail?.message ? detail.message : String(detail || res.statusText).slice(0, 400);
    const hint = typeof detail === "object" && detail?.hint ? `（建议：${detail.hint}）` : "";
    const code = typeof detail === "object" && detail?.code ? ` [${detail.code}]` : "";
    throw new Error(`${msg}${hint} [HTTP ${res.status}]${code}`);
  }
  return parsed;
}

function okJson(data: unknown, limit = 22000) {
  let s: string;
  try {
    s = JSON.stringify(data, null, 1);
  } catch {
    s = String(data);
  }
  if (s.length > limit) s = s.slice(0, limit) + `\n…（结果过长已截断，总长 ${s.length} 字符）`;
  return { content: [{ type: "text" as const, text: s }], details: {} };
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "winmale_skill_guide",
    label: "读取赢麻了技能说明",
    promptSnippet: "读取指定 WinMale 官方子技能或 Role 的最新使用说明与参考文档",
    description: "按需拉取 WinMale 官方子技能（如 wm-company-card）或角色包（如 role-company-research-memo）的官方最新使用说明正文（含参数表、口径规范与示例），或读取其参考文件（传 resourcePath）。仅在已激活 wm-skillhub 总技能后使用。",
    parameters: Type.Object({
      skillId: Type.String({ description: "官方技能或角色 ID（来自 wm-skillhub 总技能目录索引，如 wm-company-card 或 role-...）" }),
      resourcePath: Type.Optional(Type.String({ description: "可选：要读取的参考文件相对路径，如 references/units-and-values.md（从该技能说明给出的 resourcePaths 里选）" })),
    }),
    async execute(_id, params) {
      const res = await callApi("/api/agent/winmale-skills/runtime/guide", "POST", {
        skillId: params.skillId,
        resourcePath: params.resourcePath || "",
      });
      if (res.text) {
        return {
          content: [{ type: "text" as const, text: String(res.text) }],
          details: { skillName: `winmale-guide:${params.skillId}` },
        };
      }
      return okJson(res);
    },
  });

  pi.registerTool({
    name: "winmale_run_skill",
    label: "运行赢麻了云端技能",
    promptSnippet: "调用 WinMale 云端 L1 投研技能获取真实数据",
    description: "在 WinMale 云端运行一个 L1 业务技能（替代官方 wm.sh run）。只能调用 runtime_mode=skill_run 的 L1 技能（不要调 wm-discover 或 role-*，它们的用法先用 winmale_skill_guide 读取）。参数名以 winmale_skill_guide 返回的官方说明为准。",
    parameters: Type.Object({
      skillId: Type.String({ description: "L1 官方技能 ID，如 wm-company-card、wm-debt-safety" }),
      args: Type.Optional(FreeDict),
      symbol: Type.Optional(Type.String({ description: "单个标的裸代码，如 600519、00700（可选）" })),
      market: Type.Optional(Type.String({ description: "市场：cn / hk / us（可选）" })),
    }),
    async execute(_id, params) {
      const res = await callApi("/api/agent/winmale-skills/runtime/run", "POST", {
        skillId: params.skillId,
        args: params.args || {},
        symbol: params.symbol || "",
        market: params.market || "",
      }, 120000);
      return okJson(res.data);
    },
  });

  pi.registerTool({
    name: "winmale_discover",
    label: "赢麻了能力检索",
    promptSnippet: "检索 WinMale 官方技能、证券代码、指标定义与函数用法",
    description: "调用 WinMale 的 discover 能力（替代官方 $WM discover）：找官方子技能 ID、公司/证券代码、财务指标定义公式与域库函数示例。",
    parameters: Type.Object({
      q: Type.String({ description: "自然语言关键词，如 历史股息、ROE、贵州茅台" }),
      domains: Type.Optional(Type.Array(Type.String({ description: "检索域数组，如 [\"skill\"] 或 [\"symbol\",\"metric\"]，不传用官方默认域" }))),
      market: Type.Optional(Type.String({ description: "市场 cn / hk / us（可选）" })),
      limit: Type.Optional(Type.Number({ description: "返回条数，默认 10，最多 50" })),
    }),
    async execute(_id, params) {
      const res = await callApi("/api/agent/winmale-skills/runtime/discover", "POST", {
        q: params.q,
        domains: params.domains,
        market: params.market || "",
        limit: params.limit || 10,
      }, 45000);
      return okJson(res.data);
    },
  });

  pi.registerTool({
    name: "winmale_xs_eval",
    label: "赢麻了 XS 计算",
    promptSnippet: "在 WinMale 云端执行 XS 表达式计算",
    description: "在 WinMale 云端执行一段 XS 表达式（替代官方 wm.sh xs-eval）。把 XS 代码本体作为 code 字符串传入，不要传文件路径。",
    parameters: Type.Object({
      code: Type.String({ description: "XS 代码字符串内容" }),
      symbol: Type.Optional(Type.String({ description: "标的代码，如 600519（与 market 至少一个）" })),
      market: Type.Optional(Type.String({ description: "市场 cn / hk / us（未传 symbol 时默认 cn）" })),
    }),
    async execute(_id, params) {
      const res = await callApi("/api/agent/winmale-skills/runtime/xs-eval", "POST", {
        code: params.code,
        symbol: params.symbol || "",
        market: params.market || "",
      }, 90000);
      return okJson(res.data);
    },
  });
}
