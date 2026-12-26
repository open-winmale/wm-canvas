import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const BASE = (process.env.WMCANVAS_API_BASE || "http://127.0.0.1:8000").replace(/\/+$/, "");
const SESSION_ID = (process.env.WMCANVAS_SESSION_ID || "").trim();

function clipJson(value: unknown, limit = 6000): string {
  let s: string;
  try {
    s = JSON.stringify(value, null, 1);
  } catch {
    s = String(value);
  }
  return s.length > limit ? s.slice(0, limit) + `\n…（结果过长已截断，总长 ${s.length} 字）` : s;
}

function okResult(data: unknown, limit = 6000) {
  return {
    content: [{ type: "text" as const, text: typeof data === "string" ? data : clipJson(data, limit) }],
    details: {},
  };
}

async function callApi(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<any> {
  const timeoutSignal = AbortSignal.timeout(120000);
  const combined = signal && typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (SESSION_ID) headers["X-WmCanvas-Session-Id"] = SESSION_ID;

  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: Object.keys(headers).length ? headers : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: combined,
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
    const detail = (parsed as any)?.detail ?? parsed;
    const msg = typeof detail === "object" && detail?.message ? detail.message : String(detail || res.statusText).slice(0, 400);
    const hint = typeof detail === "object" && detail?.hint ? `（建议：${detail.hint}）` : "";
    const code = typeof detail === "object" && detail?.code ? ` [${detail.code}]` : "";
    throw new Error(`${msg}${hint} [HTTP ${res.status}]${code}`);
  }
  return parsed;
}

const FreeDict = Type.Record(Type.String(), Type.Any());
function OptionalDict(description: string) {
  return Type.Optional(Type.Record(Type.String(), Type.Any(), { description }));
}

const EndpointSchema = Type.Object({
  operation: Type.String({ description: "接口标识，小驼峰或下划线英文名（字母开头），如 current_weather、daily_price" }),
  label: Type.String({ description: "中文显示名，如 实时天气、日线行情" }),
  description: Type.Optional(Type.String({ description: "接口用途与数据口径说明（帮助后续选用）" })),
  method: Type.Optional(Type.String({ description: "仅支持 GET（默认）或 POST（只读查询）" })),
  path: Type.String({ description: "相对路径，如 /v1/forecast 或 /coins/{symbol}（路径参数写 {参数名}）" }),
  requestTemplate: Type.Optional(Type.Object({
    query: Type.Optional(FreeDict),
    headers: Type.Optional(FreeDict),
    body: Type.Optional(FreeDict),
  }, { description: "固定请求参数/头/体模板。密钥用 {{secret.token}} 或 {{secret.apiKey}} 占位，参数也可用 {{param.xxx}} 引用" })),
  paramsSchema: Type.Optional(Type.Array(Type.Object({
    name: Type.String({ description: "允许卡片传入的业务参数名（禁止 method/path/headers/body/timeout）" }),
    type: Type.Optional(Type.String({ description: "string（默认）/ number / integer / boolean" })),
    in: Type.Optional(Type.String({ description: "query（默认）/ path / body" })),
    required: Type.Optional(Type.Boolean({ description: "是否必填" })),
    default: Type.Optional(Type.Any({ description: "默认值" })),
  }), { description: "参数白名单契约：只有在此声明的参数才允许卡片 args 传入" })),
  responseMapping: Type.Optional(Type.Object({
    format: Type.Optional(Type.String({ description: "json（默认）或 csv" })),
    recordsPath: Type.Optional(Type.String({ description: "提取表格行数组的 JMESPath 路径，如 data.list；数组本身就在顶层时写 @ 或留空" })),
    zipPath: Type.Optional(Type.String({ description: "若接口返回列式 JSON（对象内多个等长数组如 daily.time/daily.temp），指向该对象的 JMESPath 如 daily，自动按下标合并成表格行" })),
    valuePath: Type.Optional(Type.String({ description: "提取单个对象/数值的 JMESPath，如 current" })),
    columns: Type.Optional(Type.Array(Type.Object({
      key: Type.String({ description: "行内字段名" }),
      label: Type.Optional(Type.String({ description: "中文列名" })),
      type: Type.Optional(Type.String({ description: "string/number/boolean" })),
      unit: Type.Optional(Type.String({ description: "单位如 °C、%（可选）" })),
    }), { description: "可选：声明输出列顺序、中文名与单位；声明后只输出这些列" })),
  }, { description: "响应映射配置（把上游原始 JSON 清洗成统一 DataEnvelope）" })),
  defaultCacheTtlSec: Type.Optional(Type.Number({ description: "默认缓存秒数，默认 60" })),
});

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "fetch_web_page",
    label: "读取网页与接口文档",
    promptSnippet: "联网抓取接口文档网页、llms.txt 或 OpenAPI 文件并提取为可读 Markdown",
    description: "通过后端受控代理联网读取网页/文档（支持文档 Markdown 内容协商、HTML 参数表与代码块转 Markdown、llms.txt 和 OpenAPI JSON 原文）。用于根据用户给的接口文档 URL 自主调研参数与鉴权；长内容用 offset 分页续读直到 nextOffset 为 null。",
    parameters: Type.Object({
      url: Type.String({ description: "要读取的完整网页或文档 URL，如 https://example.com/docs/api 或 https://example.com/llms.txt" }),
      offset: Type.Optional(Type.Number({ description: "字符偏移量（续读时传上次返回的 nextOffset），默认 0" })),
      maxChars: Type.Optional(Type.Number({ description: "本次返回的最大字符数，默认 12000，最大 20000" })),
    }),
    async execute(_id, params, signal) {
      const res = await callApi("/api/agent/web-fetch", "POST", {
        url: params.url,
        offset: params.offset || 0,
        maxChars: params.maxChars || 12000,
      }, signal);
      return okResult(res, 18000);
    },
  });

  pi.registerTool({
    name: "probe_http_sample",
    label: "试取候选接口样本",
    promptSnippet: "提案前试取候选公开 HTTP 接口，查看真实 JSON 结构与建议 JMESPath 路径",
    description: "在提案前对候选 HTTP GET/POST 接口做一次只读试取（受严格 SSRF 防护，不访问内网地址），返回真实响应样本和自动探测到的数组路径候选（suggestedRecordsPaths），用于编写准确的 responseMapping。",
    parameters: Type.Object({
      url: Type.String({ description: "完整接口 URL（https 或公开地址；需要路径参数替换好的 URL）" }),
      method: Type.Optional(Type.String({ description: "GET（默认）或 POST" })),
      query: Type.Optional(FreeDict),
      headers: Type.Optional(FreeDict),
      body: Type.Optional(FreeDict),
      recordsPath: Type.Optional(Type.String({ description: "可选：验证你的 JMESPath 列表提取表达式是否正确" })),
    }),
    async execute(_id, params, signal) {
      const res = await callApi("/api/agent/datasource-proposals/probe", "POST", {
        url: params.url,
        method: params.method || "GET",
        query: params.query || {},
        headers: params.headers || {},
        body: params.body,
        recordsPath: params.recordsPath || "",
      }, signal);
      return okResult(res);
    },
  });

  pi.registerTool({
    name: "propose_datasource",
    label: "发起数据源配置申请",
    promptSnippet: "提交一份新数据源或 wmshare 凭证配置提案，生成确认卡片等待用户批准",
    description: "创建数据源配置提案并自动试取测试，把确认卡片推送到当前对话。用户点击「允许添加」后才会真正写入白名单并生效。密钥一律放在 secret 参数里传，绝不写进 requestTemplate 固定值。调用后请向用户说明需要确认什么、填什么并结束本轮等待。",
    parameters: Type.Object({
      target: Type.Optional(Type.String({ description: "custom（新增自定义 HTTP 数据源，默认）或 wmshare_builtin（配置内置 wmshare 的 Client ID / API Key）" })),
      name: Type.String({ description: "数据源名称，如 公共天气接口 或 Wmshare 行情数据源" }),
      baseUrl: Type.Optional(Type.String({ description: "Base URL，如 https://api.open-meteo.com；wmshare_builtin 可省略" })),
      authType: Type.Optional(Type.String({ description: "none（默认）/ bearer / api_key_header / api_key_query / basic / template" })),
      secret: OptionalDict("本次已知密钥键值对（如 {token:'xxx'} 或 {clientId:'...', apiKey:'...'}），后端加密存储不回显明文"),
      requiredSecrets: Type.Optional(Type.Array(Type.String(), { description: "必填密钥键名列表，如 ['token'] 或 ['clientId','apiKey']；不传则根据鉴权方式与模板自动推断" })),
      endpoints: Type.Optional(Type.Array(EndpointSchema, { description: "接口白名单草案列表（最多 8 个核心接口）" })),
      security: Type.Optional(Type.Object({
        allowPrivateNetwork: Type.Optional(Type.Boolean()),
        allowInsecureHttp: Type.Optional(Type.Boolean()),
      }, { description: "安全选项（默认 false；内网地址需用户在卡片上勾选确认）" })),
    }),
    async execute(_id, params, signal) {
      const res = await callApi("/api/agent/datasource-proposals", "POST", { ...params, pageId: process.env.WMCANVAS_CURRENT_PAGE_ID || "" }, signal);
      return okResult(res);
    },
  });

  pi.registerTool({
    name: "supplement_datasource_proposal",
    label: "补充配置提案内容",
    promptSnippet: "把用户发来的密钥或补充内容合并进未批准提案并重新弹出确认卡片（支持数据源/MCP/Skill 提案）",
    description: "当用户通过聊天发来密钥或要求修改未批准的提案时调用（同样适用于 MCP 与 Skill 提案）。重新试取/校验并在对话底部推送新版确认卡片（旧卡片自动作废）。MCP 环境变量密钥放 secretEnv、请求头密钥放 secretHeaders；Skill 修改传 skillMarkdown。已批准/已拒绝的提案不能补充，需新建。",
    parameters: Type.Object({
      proposalId: Type.String({ description: "要补充的提案 ID" }),
      secret: OptionalDict("通用补充密钥键值对（数据源/wmshare 用，如 {apiKey: '...'}）"),
      secretEnv: OptionalDict("MCP 提案专用：补充的环境变量密钥，如 {API_KEY: '...'}"),
      secretHeaders: OptionalDict("MCP 提案专用：补充的请求头密钥，如 {Authorization: 'Bearer ...'}"),
      skillMarkdown: Type.Optional(Type.String({ description: "Skill 提案专用：替换后的完整 SKILL.md Markdown 文本" })),
      draftPatch: OptionalDict("可选的草稿字段更新（如 baseUrl、authType、command、args、url、endpoints、requiredSecrets）"),
    }),
    async execute(_id, params, signal) {
      const body: Record<string, any> = {
        secret: params.secret || {},
        draftPatch: params.draftPatch || {},
      };
      if (params.secretEnv) body.secretEnv = params.secretEnv;
      if (params.secretHeaders) body.secretHeaders = params.secretHeaders;
      if (params.skillMarkdown) body.skillMarkdown = params.skillMarkdown;
      const res = await callApi(`/api/agent/datasource-proposals/${encodeURIComponent(params.proposalId)}/supplement`, "POST", body, signal);
      return okResult(res);
    },
  });

  pi.registerTool({
    name: "propose_mcp_server",
    label: "发起 MCP 服务添加申请",
    promptSnippet: "提交一份 MCP 服务配置提案，自动测试连接并生成确认卡片等待用户批准",
    description: "将用户提供的 MCP 配置（支持 mcpServers JSON、单个 server 配置、command/args/env 或 url/headers）提交为待审批提案。后端会自动脱敏剥离字面值密钥加密存储并真实试连测试（列出发现的工具），在对话中推送「允许添加」确认卡片。用户点击允许后才正式写入 MCP 设置。调用后向用户说明确认内容与缺失密钥并结束本轮等待。",
    parameters: Type.Object({
      name: Type.Optional(Type.String({ description: "MCP 服务标识名（字母/数字/_/-），不填则从 mcpServers 配置 key 自动取" })),
      mcpServers: OptionalDict("直接粘贴的 mcpServers 字典，如 {\"my-mcp\": {\"command\":\"npx\",\"args\":[...]}}（可选）"),
      config: OptionalDict("单个 server 的配置对象，如 { command:'npx', args:[...] } 或 { url:'https://...' }（可选，若未用 mcpServers）"),
      transport: Type.Optional(Type.String({ description: "stdio 或 http（若给了 url 自动按 http）" })),
      command: Type.Optional(Type.String({ description: "stdio 启动命令（可选）" })),
      args: Type.Optional(Type.Array(Type.String({ description: "stdio 启动参数项（每个元素是一个参数）" }))),
      url: Type.Optional(Type.String({ description: "Streamable HTTP MCP 地址（可选）" })),
      env: OptionalDict("普通环境变量（字面值密钥请尽量放 secretEnv，放在 env 里含 token/key 字面值也会被自动剥离加密）"),
      headers: OptionalDict("普通请求头（Authorization 等敏感值会自动剥离到加密存储）"),
      secretEnv: OptionalDict("密钥环境变量（加密存储），如 {API_KEY: 'xxx'}"),
      secretHeaders: OptionalDict("敏感请求头（加密存储），如 {Authorization: 'Bearer xxx'}"),
      requiredSecrets: Type.Optional(Type.Array(Type.String({ description: "必须由用户补充的密钥键名，如 API_KEY" }))),
      exposure: Type.Optional(Type.String({ description: "direct（默认）/ deferred / codemode" })),
      timeoutSec: Type.Optional(Type.Number({ description: "超时秒数，默认 60" })),
      allowInsecureHttp: Type.Optional(Type.Boolean({ description: "非本机内网 HTTP 地址是否允许（需用户可信内网，默认 false）" })),
      description: Type.Optional(Type.String({ description: "一句话用途说明" })),
    }),
    async execute(_id, params, signal) {
      const body: Record<string, any> = { target: "mcp_server", ...params };
      if (params.mcpServers) body.config = { mcpServers: params.mcpServers };
      const res = await callApi("/api/agent/datasource-proposals", "POST", body, signal);
      return okResult(res);
    },
  });

  pi.registerTool({
    name: "propose_skill",
    label: "发起 Skill 导入申请",
    promptSnippet: "提交一份合规 SKILL.md 文本提案，生成确认卡片让用户批准导入",
    description: "把整理好的完整 SKILL.md（必须含合法 YAML frontmatter，name 为 1~64 位小写字母/数字/连字符，description 写清做什么与何时使用）提交为导入提案，生成对话确认卡片。用户点击「允许添加」后才真正写入并启用。若用户给的是技能网页链接，先 fetch_web_page 读懂内容并整理为规范的 SKILL.md 再调用本工具；若同名非内置技能已存在，用户批准后会覆盖更新，不可覆盖平台内置或 WinMale 内置技能。",
    parameters: Type.Object({
      skillMarkdown: Type.String({ description: "完整的 SKILL.md 文本（含 --- frontmatter --- 与 Markdown 正文）" }),
      overwrite: Type.Optional(Type.Boolean({ description: "同名普通技能已存在时是否允许用户确认后覆盖，默认 true" })),
    }),
    async execute(_id, params, signal) {
      const res = await callApi("/api/agent/datasource-proposals", "POST", {
        target: "skill_md",
        skillMarkdown: params.skillMarkdown,
        overwrite: params.overwrite !== false,
      }, signal);
      return okResult(res);
    },
  });

  pi.registerTool({
    name: "list_data_sources",
    label: "查询已接入数据源",
    promptSnippet: "列出当前白名单内所有数据源及其可用接口",
    description: "列出设置中已有的数据源（含启用状态、sourceId、鉴权方式）及每个 HTTP 源下已批准开放的接口白名单（operation、中文名、参数）。绑定自定义接口前先查它拿 sourceId。",
    parameters: Type.Object({}),
    async execute(_id, _params, signal) {
      const sources = await callApi("/api/datasources", "GET", undefined, signal);
      const out: any[] = [];
      for (const s of (Array.isArray(sources) ? sources : [])) {
        let ops: any[] = [];
        if (s.type === "http") {
          try {
            const rows = await callApi(`/api/datasources/${encodeURIComponent(s.id)}/operations`, "GET", undefined, signal);
            ops = (Array.isArray(rows) ? rows : []).map((op: any) => ({
              operation: op.operation,
              label: op.label,
              enabled: op.enabled,
              method: op.method,
              params: (op.paramsSchema || []).map((p: any) => `${p.name}${p.required ? "*" : ""}`),
            }));
          } catch {
            ops = [];
          }
        }
        out.push({
          sourceId: s.id,
          sourceType: s.type,
          name: s.name,
          baseUrl: s.baseUrl,
          enabled: s.enabled,
          authType: s.authType,
          operations: ops,
        });
      }
      return okResult(out);
    },
  });
}
