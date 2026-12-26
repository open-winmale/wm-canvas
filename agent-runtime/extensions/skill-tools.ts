import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const BASE = (process.env.WMCANVAS_API_BASE || "http://127.0.0.1:8000").replace(/\/+$/, "");
const SECTION_SKILLS = "wmcanvas_skills";
const SECTION_RESTORED = "wmcanvas_restored_skills";

export interface SkillCatalogItem {
  name: string;
  description: string;
}

export function xmlEscape(s: string): string {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildSkillsCatalogSection(skills: SkillCatalogItem[]): string {
  const lines = skills.map(
    (s) => `  <skill>\n    <name>${xmlEscape(s.name)}</name>\n    <description>${xmlEscape(s.description)}</description>\n  </skill>`,
  );
  return [
    "以下为本环境可用的扩展技能（Skills，按需加载的领域规范与参考资料包）：",
    "<available_skills>",
    ...lines,
    "</available_skills>",
    "使用规则：",
    "1. 当你的任务与某个技能 description 描述的场景匹配时，在动手前先调用 activate_skill(name) 加载该技能正文，并严格遵循其中的规范；不相关的技能不要加载。",
    "2. 一个任务可同时激活多个技能。本环境没有 read/bash 文件系统工具，不要尝试用文件系统命令读取技能目录。",
    "3. 若技能正文列出了 <skill_resources> 参考文件，需要查阅其中的资料时调用 read_skill_resource(name, path) 读取文本内容。",
  ].join("\n");
}

function isToolResultEntry(entry: any, toolName: string): boolean {
  return Boolean(entry && entry.type === "message" && entry.message && entry.message.role === "toolResult" && entry.message.toolName === toolName);
}

export function collectActivatedSkillNames(entries: any[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of entries || []) {
    if (!isToolResultEntry(entry, "activate_skill")) continue;
    const name = String((entry.message.details as any)?.skillName || "").trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

export function findCompactedSkillNames(allEntries: any[], contextEntries: any[], limit = 3): string[] {
  const activated = collectActivatedSkillNames(allEntries);
  const stillInContext = new Set(collectActivatedSkillNames(contextEntries));
  const missing = activated.filter((n) => !stillInContext.has(n));
  return missing.slice(-limit);
}

async function postJson(path: string, body: unknown, timeoutMs = 20000): Promise<any> {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (!res.ok) {
    const detail = parsed?.detail ?? parsed;
    const msg = typeof detail === "object" && detail?.message ? detail.message : String(detail || res.statusText);
    throw new Error(`${msg} [HTTP ${res.status}]`);
  }
  return parsed;
}

async function getJson(path: string, timeoutMs = 10000): Promise<any> {
  const res = await fetch(`${BASE}${path}`, {
    method: "GET",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "activate_skill",
    label: "激活扩展技能",
    promptSnippet: "加载一个已启用 Skill 的完整 Markdown 指令正文",
    description: "激活并加载指定技能的完整 SKILL.md 正文指令。当任务匹配 <available_skills> 目录中某技能的 description 时调用，name 必须来自该目录。",
    parameters: Type.Object({
      name: Type.String({ description: "技能名称，必须取自当前可用技能目录 <available_skills> 中的 <name>" }),
    }),
    async execute(_id, params, signal) {
      const res = await postJson("/api/agent/skills/runtime/activate", { name: params.name }, 20000);
      const name = String(res.name || params.name);
      return {
        content: [{ type: "text" as const, text: String(res.text || "") }],
        details: { skillName: name },
      };
    },
  });

  pi.registerTool({
    name: "read_skill_resource",
    label: "读取技能参考文件",
    promptSnippet: "读取已激活技能目录内的参考文档/数据文本",
    description: "读取某个已启用技能附带的文本参考文件（如 references/*.md、模板 CSV 等）。path 必须使用该技能 <skill_resources> 清单中列出的相对路径。",
    parameters: Type.Object({
      name: Type.String({ description: "技能名称（来自 <available_skills> 或已激活技能的 name）" }),
      path: Type.String({ description: "技能内参考文件的相对路径，如 references/fields.md，不能包含 .." }),
    }),
    async execute(_id, params, signal) {
      const res = await postJson("/api/agent/skills/runtime/resource", { name: params.name, path: params.path }, 20000);
      return {
        content: [{ type: "text" as const, text: String(res.content || "") }],
        details: { skillName: params.name, path: params.path },
      };
    },
  });

  pi.on("before_agent_start", async (event, ctx) => {
    try {
      const data = await getJson("/api/agent/skills/runtime/catalog", 8000);
      const skills: SkillCatalogItem[] = Array.isArray(data?.skills) ? data.skills : [];
      const enabledNames = new Set(skills.map((s) => s.name));
      const sections: Record<string, string> = { ...(event.systemPromptOptions?.sections || {}) };

      if (skills.length > 0) {
        sections[SECTION_SKILLS] = buildSkillsCatalogSection(skills);
      } else {
        delete sections[SECTION_SKILLS];
      }

      let sm: any = ctx?.sessionManager;
      const allBranch = sm && typeof sm.getBranch === "function" ? sm.getBranch() : [];
      const contextBranch = sm && typeof sm.buildContextEntries === "function" ? sm.buildContextEntries() : allBranch;
      const lost = findCompactedSkillNames(allBranch, contextBranch, 3).filter((n) => enabledNames.has(n));

      if (lost.length > 0) {
        const restoredBlocks: string[] = [];
        for (const name of lost) {
          try {
            const res = await postJson("/api/agent/skills/runtime/activate", { name }, 10000);
            if (res?.text) restoredBlocks.push(String(res.text));
          } catch {
            // 单个技能恢复失败不影响其余技能与本轮对话
          }
        }
        if (restoredBlocks.length > 0) {
          sections[SECTION_RESTORED] =
            "以下技能此前已在本会话中激活，其正文因上下文压缩或会话恢复不再位于近期消息中，现重新附上完整规范，请继续遵循：\n\n" +
            restoredBlocks.join("\n\n");
        } else {
          delete sections[SECTION_RESTORED];
        }
      } else {
        delete sections[SECTION_RESTORED];
      }

      if (event.systemPromptOptions) {
        event.systemPromptOptions.sections = sections;
      }
      return undefined;
    } catch (err: any) {
      console.error("[wmcanvas-skill-tools] before_agent_start 注入技能目录失败:", err?.message || String(err));
    }
    return undefined;
  });
}
