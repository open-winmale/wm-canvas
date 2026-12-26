import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import vm from "node:vm";

const BASE = (process.env.WMCANVAS_API_BASE || "http://127.0.0.1:8000").replace(/\/+$/, "");
const MAX_TEXT = 6000;

function pageIdOrDefault(pageId?: string): string {
  const v = (pageId || process.env.WMCANVAS_CURRENT_PAGE_ID || "").trim();
  if (!v) throw new Error("缺少 pageId，且当前环境未配置默认页面 ID");
  return encodeURIComponent(v);
}

function clipJson(value: unknown, limit = MAX_TEXT): string {
  let s: string;
  try {
    s = JSON.stringify(value, null, 1);
  } catch {
    s = String(value);
  }
  return s.length > limit ? s.slice(0, limit) + `\n…（结果过长已截断，总长 ${s.length} 字）` : s;
}

function okResult(data: unknown, limit = MAX_TEXT) {
  return {
    content: [{ type: "text" as const, text: typeof data === "string" ? data : clipJson(data, limit) }],
    details: {},
  };
}

async function callApi(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<any> {
  const timeoutSignal = AbortSignal.timeout(30000);
  const combined = signal && typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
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
    const codeRaw = typeof detail === "object" && detail?.code ? String(detail.code) : "";
    const code = codeRaw ? ` [${codeRaw}]` : "";
    throw new Error(`${msg}${hint} [HTTP ${res.status}]${code}`);
  }
  return parsed;
}

function extractManifest(html: string): Record<string, any> {
  const m = html.match(/<script[^>]*data-wm-manifest[^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return {};
  try {
    const parsed = JSON.parse(m[1].trim());
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function validateHtml(html: string): void {
  if (!html || typeof html !== "string" || html.trim().length < 20) {
    throw new Error("HTML 源码过短或为空，请提供完整的单文件 HTML");
  }
  const externalScript = html.match(/<script[^>]+\bsrc\s*=\s*["'](?:https?:)?\/\/[^"']+["']/i);
  if (externalScript) {
    throw new Error(`沙箱 CSP 禁止加载外部脚本：${externalScript[0].slice(0, 120)}。请使用内联 JS 或预载的全局 window.echarts。`);
  }

  const manifestRe = /<script([^>]*data-wm-manifest[^>]*)>([\s\S]*?)<\/script>/gi;
  let mm: RegExpExecArray | null;
  while ((mm = manifestRe.exec(html)) !== null) {
    try {
      const obj = JSON.parse(mm[2].trim());
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("manifest 根节点必须是 JSON 对象");
    } catch (err: any) {
      throw new Error(`data-wm-manifest JSON 解析失败：${err?.message || err}`);
    }
  }

  const scriptRe = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
  let sm: RegExpExecArray | null;
  let idx = 0;
  while ((sm = scriptRe.exec(html)) !== null) {
    idx += 1;
    const attrs = sm[1] || "";
    const code = sm[2] || "";
    if (attrs.includes("data-wm-manifest") || /type\s*=\s*["']application\/json["']/i.test(attrs) || /\bsrc\s*=/i.test(attrs)) {
      continue;
    }
    try {
      new vm.Script(code, { filename: `card-inline-script-${idx}.js` });
    } catch (err: any) {
      throw new Error(`内联脚本 #${idx} JS 语法错误：${err?.message || err}。请修复后重试。`);
    }
    const withoutComments = code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    if (/(?:^|[^\w.])fetch\s*\(/.test(withoutComments)) {
      throw new Error("卡片沙箱 CSP (connect-src 'none') 禁止卡片内直接调用 fetch()。请通过 defaultBindings 绑定数据接口并使用 WmWidget.onData 接收数据。");
    }
  }
}

function compactCardSummary(page: any) {
  const cardsMap = page.cards || {};
  const items = (page.placements || []).map((p: any) => {
    const c = cardsMap[p.cardId] || {};
    const manifest = c.manifest || {};
    return {
      placementId: p.id,
      cardId: p.cardId,
      name: c.name,
      description: c.description,
      pos: { x: p.x, y: p.y, w: p.w, h: p.h, locked: p.locked },
      params: c.params || {},
      bindingPorts: Object.keys(c.bindings || {}),
      inputPorts: Object.keys(manifest.inputs || {}),
      operations: Object.values(c.bindings || {})
        .map((b: any) => b?.query?.operation)
        .filter(Boolean),
    };
  });
  return {
    pageId: page.id,
    name: page.name,
    description: page.description,
    gridConfig: page.gridConfig,
    cardCount: items.length,
    cards: items,
  };
}

const FreeDict = Type.Record(Type.String(), Type.Any());

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "search_data_interfaces",
    label: "检索 wmshare 数据接口",
    promptSnippet: "搜索可用的 wmshare 行情/财务/板块/宏观等数据接口",
    description: "按中文或英文关键词检索 wmshare 数据接口目录以及已接入白名单的自定义数据源接口。返回接口 operation、sourceType、自定义源的 sourceId、模式 mode、中文名与参数提示。设计数据卡片前先调用它找接口。",
    parameters: Type.Object({
      keyword: Type.String({ description: "搜索关键词，如 日K、行情快照、涨跌家数、财务指标、板块资金流" }),
      mode: Type.Optional(Type.String({ description: "检索模式：all（默认，全部）、api（友好接口）或 catalog（目录函数）" })),
      limit: Type.Optional(Type.Number({ description: "返回条数，默认 20，最多 50", minimum: 1, maximum: 50 })),
    }),
    async execute(_id, params, signal) {
      const mode = params.mode || "all";
      const limit = Math.min(Math.max(params.limit || 20, 1), 50);
      const res = await callApi(`/api/data/catalog?q=${encodeURIComponent(params.keyword)}&limit=${limit}&mode=${mode}`, "GET", undefined, signal);
      const list = (Array.isArray(res) ? res : []).map((it: any) => ({
        operation: it.operation || it.target,
        sourceType: it.sourceType || "wmshare",
        sourceId: it.sourceId || undefined,
        sourceName: it.sourceName || undefined,
        mode: it.mode,
        kind: it.kind,
        cn: it.cn,
        description: it.description,
        requiredParams: (it.parameters || []).filter((p: any) => p.required).map((p: any) => p.name),
        paramNames: (it.parameters || []).slice(0, 15).map((p: any) => p.name),
      }));
      return okResult({ count: list.length, items: list });
    },
  });

  pi.registerTool({
    name: "get_interface_contract",
    label: "查看数据接口参数契约",
    promptSnippet: "查询 wmshare 或已接入自定义源接口的参数契约与绑定模板",
    description: "查询接口的精确参数列表、类型、是否必填、默认值，以及可直接参考的 exampleQuery / exampleDefaultParams。自定义数据源接口必须同时传 sourceId（来自 search_data_interfaces 或 list_data_sources）。",
    parameters: Type.Object({
      operation: Type.String({ description: "接口 operation 名称，如 kline.bars 或自定义接口标识" }),
      mode: Type.Optional(Type.String({ description: "接口模式：wmshare 用 api（默认）或 catalog；自定义源忽略此参数" })),
      sourceId: Type.Optional(Type.String({ description: "自定义数据源 ID（自定义 HTTP 接口必填；内置 wmshare 不传）" })),
    }),
    async execute(_id, params, signal) {
      const mode = params.mode || "api";
      let url = `/api/data/contract?operation=${encodeURIComponent(params.operation)}&mode=${mode}`;
      if (params.sourceId) url += `&sourceId=${encodeURIComponent(params.sourceId)}`;
      const res = await callApi(url, "GET", undefined, signal);
      return okResult({
        operation: res.operation || params.operation,
        sourceType: res.sourceType || "wmshare",
        sourceId: res.sourceId,
        mode: res.mode || mode,
        cn: res.cn || res.label,
        description: res.description,
        parameters: res.parameters || [],
        shapeHint: res.shapeHint,
        exampleQuery: res.exampleQuery,
        exampleDefaultParams: res.exampleDefaultParams,
      });
    },
  });

  pi.registerTool({
    name: "preview_data",
    label: "试取数据验证返回结构",
    promptSnippet: "用 QuerySpec 试取真实数据，查看 shape、列名和样本行",
    description: "试取一次真实接口数据（支持内置 wmshare 与已批准自定义数据源），返回 DataEnvelope 的 shape、columns、样本数据与 meta。自定义源在 query 里传 {sourceType:'http', sourceId:'<源ID>', operation:'<接口标识>', args:{...}}。",
    parameters: Type.Object({
      query: Type.Object({
        sourceType: Type.Optional(Type.String({ description: "wmshare（默认）或 http / static（自定义源）" })),
        sourceId: Type.Optional(Type.String({ description: "自定义数据源 ID（自定义源必填）" })),
        mode: Type.Optional(Type.String({ description: "接口模式：api（默认）或 catalog（wmshare 用）" })),
        operation: Type.String({ description: "接口 operation 名或自定义接口 operation_key" }),
        args: Type.Optional(FreeDict),
      }),
    }),
    async execute(_id, params, signal) {
      const query = { sourceType: "wmshare", mode: "api", ...(params.query as any) };
      const res = await callApi("/api/data/query", "POST", { query }, signal);
      const sample: any = {
        shape: res.shape,
        columns: (res.columns || []).map((c: any) => ({ key: c.key, label: c.label, type: c.type, unit: c.unit })),
        meta: {
          dataAsOf: res.meta?.dataAsOf,
          units: res.meta?.units,
          warning: res.meta?.warning,
          durationMs: res.meta?.durationMs,
        },
      };
      if (Array.isArray(res.rows)) {
        sample.rowCountSampled = res.rows.length;
        sample.sampleRows = res.rows.slice(0, 5);
      }
      if (res.value !== undefined && res.value !== null) {
        sample.valuePreview = Array.isArray(res.value) ? res.value.slice(0, 5) : res.value;
      }
      if (res.series !== undefined && res.series !== null) {
        sample.seriesPreview = summarizeSeries(res.series);
      }
      return okResult(sample, 7000);
    },
  });

  function summarizeSeries(series: any) {
    try {
      const s = JSON.stringify(series);
      return s.length > 1500 ? s.slice(0, 1500) + "…" : series;
    } catch {
      return "[series]";
    }
  }

  pi.registerTool({
    name: "get_board_state",
    label: "查看当前看板状态",
    promptSnippet: "查看指定页面的卡片列表、坐标尺寸、参数与绑定概况",
    description: "获取页面（Page）的名称、网格配置、每张卡片的 placementId/cardId、位置尺寸 x/y/w/h、params、已绑定端口和接口名。用于了解现状与规划布局。",
    parameters: Type.Object({
      pageId: Type.Optional(Type.String({ description: "页面 ID，省略则查当前看板页面" })),
    }),
    async execute(_id, params, signal) {
      const pid = pageIdOrDefault(params.pageId);
      const page = await callApi(`/api/pages/${pid}`, "GET", undefined, signal);
      return okResult(compactCardSummary(page), 9000);
    },
  });

  pi.registerTool({
    name: "get_card_source",
    label: "读取卡片源码与绑定",
    promptSnippet: "读取单张卡片完整的 HTML 源码、manifest、params 和 bindings",
    description: "获取指定卡片的完整 sourceHtml、manifest、params、bindings 和 defaultLayout。修改已有卡片前先调用它，在原代码基础上修改而不是盲目重写。",
    parameters: Type.Object({
      cardId: Type.String({ description: "卡片 ID（从 get_board_state 的 cardId 获取）" }),
    }),
    async execute(_id, params, signal) {
      const card = await callApi(`/api/cards/${encodeURIComponent(params.cardId)}`, "GET", undefined, signal);
      return okResult({
        id: card.id,
        name: card.name,
        description: card.description,
        revision: card.revision,
        defaultLayout: card.defaultLayout,
        params: card.params,
        bindings: card.bindings,
        sourceHtml: card.sourceHtml,
      }, 60000);
    },
  });

  pi.registerTool({
    name: "create_page",
    label: "新建看板页面",
    promptSnippet: "新建一个独立的看板页面 Page",
    description: "创建一个新的空白看板页面。返回新页面 pageId 与跳转路径（用户在浏览器顶栏或访问 /p/<pageId> 查看）。",
    parameters: Type.Object({
      name: Type.String({ description: "页面名称" }),
      description: Type.Optional(Type.String({ description: "页面描述" })),
    }),
    async execute(_id, params, signal) {
      const page = await callApi("/api/pages", "POST", { name: params.name, description: params.description || "" }, signal);
      return okResult({ ok: true, pageId: page.id, name: page.name, openUrl: `/p/${page.id}` });
    },
  });

  pi.registerTool({
    name: "add_card",
    label: "向页面添加卡片",
    promptSnippet: "从模板克隆或写入内联 HTML 源码创建独立卡片并放入页面",
    description: "向指定页面添加一张全新独立卡片。三种来源三选一：templateId（模板库 ID）、或 sourceHtml（内联单文件 HTML，会静态校验 JS/manifest/CSP）。不指定 x/y 时自动放到页面底部并紧凑排列。",
    parameters: Type.Object({
      pageId: Type.Optional(Type.String({ description: "目标页面 ID，默认当前看板" })),
      templateId: Type.Optional(Type.String({ description: "模板 ID（可选，来自模板库）" })),
      name: Type.Optional(Type.String({ description: "卡片名称" })),
      description: Type.Optional(Type.String({ description: "卡片描述" })),
      sourceHtml: Type.Optional(Type.String({ description: "完整单文件 HTML 源码（内联 CSS/JS，可含 data-wm-manifest）" })),
      params: Type.Optional(FreeDict),
      bindings: Type.Optional(FreeDict),
      x: Type.Optional(Type.Number({ minimum: 0, maximum: 23 })),
      y: Type.Optional(Type.Number({ minimum: 0 })),
      w: Type.Optional(Type.Number({ minimum: 2, maximum: 24, description: "宽度占 24 列中的列数" })),
      h: Type.Optional(Type.Number({ minimum: 2, maximum: 80, description: "高度行数（每行约 46px 含间距）" })),
    }),
    async execute(_id, params, signal) {
      if (!params.templateId && !params.sourceHtml) {
        throw new Error("必须提供 sourceHtml 或 templateId 其中之一");
      }
      if (params.sourceHtml) validateHtml(params.sourceHtml);
      const pid = pageIdOrDefault(params.pageId);
      const body: Record<string, unknown> = {};
      for (const k of ["templateId", "name", "description", "sourceHtml", "params", "bindings", "x", "y", "w", "h"] as const) {
        if ((params as any)[k] !== undefined) body[k] = (params as any)[k];
      }
      const res = await callApi(`/api/pages/${pid}/cards`, "POST", body, signal);
      return okResult({
        ok: true,
        cardId: res.card?.id,
        placementId: res.placement?.id,
        placement: { x: res.placement?.x, y: res.placement?.y, w: res.placement?.w, h: res.placement?.h },
        name: res.card?.name,
      });
    },
  });

  pi.registerTool({
    name: "update_card",
    label: "更新卡片代码/参数/绑定",
    promptSnippet: "修改已有卡片的 HTML 源码、名称、参数或数据绑定",
    description: "更新一张已有卡片。若传 sourceHtml 会先静态校验语法与 CSP；内嵌 manifest 的 defaultParams/defaultBindings 会自动合并进卡片（部分 params/bindings 浅合并，不会误删其它端口）。若要调整已在画布上的卡片大小/位置，请另外调用 move_card。",
    parameters: Type.Object({
      cardId: Type.String({ description: "卡片 ID" }),
      name: Type.Optional(Type.String()),
      description: Type.Optional(Type.String()),
      sourceHtml: Type.Optional(Type.String({ description: "新的完整 HTML 源码" })),
      params: Type.Optional(FreeDict),
      bindings: Type.Optional(FreeDict),
      defaultLayout: Type.Optional(Type.Object({
        w: Type.Optional(Type.Number()),
        h: Type.Optional(Type.Number()),
        minW: Type.Optional(Type.Number()),
        minH: Type.Optional(Type.Number()),
      })),
    }),
    async execute(_id, params, signal) {
      const cid = encodeURIComponent(params.cardId);
      const existing = await callApi(`/api/cards/${cid}`, "GET", undefined, signal);
      const body: Record<string, unknown> = {};
      if (params.name !== undefined) body.name = params.name;
      if (params.description !== undefined) body.description = params.description;
      if (params.sourceHtml !== undefined) {
        validateHtml(params.sourceHtml);
        body.sourceHtml = params.sourceHtml;
      }

      if (params.sourceHtml !== undefined || params.params !== undefined) {
        const embedded = params.sourceHtml !== undefined ? extractManifest(params.sourceHtml) : {};
        const mergedParams = {
          ...(existing.params || {}),
          ...((embedded.defaultParams as Record<string, any>) || {}),
          ...((params.params as Record<string, any>) || {}),
        };
        body.params = mergedParams;
      }
      if (params.sourceHtml !== undefined || params.bindings !== undefined) {
        const embedded = params.sourceHtml !== undefined ? extractManifest(params.sourceHtml) : {};
        const mergedBindings = {
          ...(existing.bindings || {}),
          ...((embedded.defaultBindings as Record<string, any>) || {}),
          ...((params.bindings as Record<string, any>) || {}),
        };
        body.bindings = mergedBindings;
      }
      if (params.defaultLayout !== undefined) body.defaultLayout = params.defaultLayout;

      const updated = await callApi(`/api/cards/${cid}`, "PATCH", body, signal);
      return okResult({ ok: true, cardId: updated.id, revision: updated.revision, name: updated.name });
    },
  });

  pi.registerTool({
    name: "move_card",
    label: "移动或缩放卡片",
    promptSnippet: "修改卡片在 24 列网格上的位置 x/y、宽高 w/h 或锁定状态",
    description: "调整页面上某个 placement 的位置与尺寸（24 列逻辑网格）。页面重排冲突时后端会紧凑处理。",
    parameters: Type.Object({
      placementId: Type.String({ description: "摆放位置 ID（从 get_board_state 获取）" }),
      pageId: Type.Optional(Type.String({ description: "所在页面 ID，默认当前看板" })),
      x: Type.Optional(Type.Number({ minimum: 0, maximum: 23 })),
      y: Type.Optional(Type.Number({ minimum: 0 })),
      w: Type.Optional(Type.Number({ minimum: 1, maximum: 24 })),
      h: Type.Optional(Type.Number({ minimum: 1, maximum: 120 })),
      locked: Type.Optional(Type.Boolean()),
    }),
    async execute(_id, params, signal) {
      const pid = pageIdOrDefault(params.pageId);
      const body: Record<string, unknown> = {};
      for (const k of ["x", "y", "w", "h", "locked"] as const) {
        if ((params as any)[k] !== undefined) body[k] = (params as any)[k];
      }
      const res = await callApi(`/api/pages/${pid}/placements/${encodeURIComponent(params.placementId)}`, "PATCH", body, signal);
      return okResult({ ok: true, placement: { x: res.placement?.x, y: res.placement?.y, w: res.placement?.w, h: res.placement?.h } });
    },
  });

  pi.registerTool({
    name: "remove_card",
    label: "从页面移除卡片",
    promptSnippet: "从页面移除指定卡片及其摆放位置（不可恢复，操作前确认用户意图）",
    description: "从页面上删除一张卡片（同时删除该卡片实例与摆放位置）。仅在用户明确要求删除或替换某卡片时调用。",
    parameters: Type.Object({
      placementId: Type.String({ description: "要移除的 placementId（从 get_board_state 获取）" }),
    }),
    async execute(_id, params, signal) {
      await callApi(`/api/placements/${encodeURIComponent(params.placementId)}`, "DELETE", undefined, signal);
      return okResult({ ok: true, removedPlacementId: params.placementId });
    },
  });

  pi.registerTool({
    name: "save_as_template",
    label: "另存为模板",
    promptSnippet: "把一张现有卡片保存为可复用的模板",
    description: "将页面上的某张独立卡片保存为模板库中的新模板（不影响原卡片）。",
    parameters: Type.Object({
      cardId: Type.String({ description: "源卡片 ID" }),
      name: Type.String({ description: "模板名称" }),
      description: Type.Optional(Type.String({ description: "模板描述" })),
    }),
    async execute(_id, params, signal) {
      const tpl = await callApi("/api/templates", "POST", {
        name: params.name,
        description: params.description || "",
        copyFromCardId: params.cardId,
      }, signal);
      return okResult({ ok: true, templateId: tpl.id, name: tpl.name });
    },
  });

  pi.registerTool({
    name: "read_attachment",
    label: "读取上传文件内容",
    promptSnippet: "按附件 ID 分段读取用户上传的文本/CSV/Excel/PDF 提取文本",
    description: "读取用户消息附件块中 attachmentId 对应的完整提取文本或后续分段。用于预览之后继续读取大文件内容；图片附件请直接视觉查看，不要调用此工具。",
    parameters: Type.Object({
      attachmentId: Type.String({ description: "消息附件 <attachment id=\"...\"> 中的 id 值" }),
      offset: Type.Optional(Type.Integer({ minimum: 0, description: "起始字符偏移，默认 0" })),
      limit: Type.Optional(Type.Integer({ minimum: 200, maximum: 20000, description: "本次读取字符数，默认 6000，最大 20000" })),
    }),
    async execute(_id, params, signal) {
      const offset = Math.max(0, Math.floor(params.offset ?? 0));
      const limit = Math.max(200, Math.min(20000, Math.floor(params.limit ?? 6000)));
      const data = await callApi(
        `/api/agent/attachments/${encodeURIComponent(params.attachmentId)}/text?offset=${offset}&limit=${limit}`,
        "GET",
        undefined,
        signal,
      );
      return okResult(data, Math.min(28000, limit + 2000));
    },
  });
}
