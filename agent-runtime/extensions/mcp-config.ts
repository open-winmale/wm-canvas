import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const BASE = (process.env.WMCANVAS_API_BASE || "http://127.0.0.1:8000").replace(/\/+$/, "");
const VALID_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}[A-Za-z0-9]$/;

function hasBangCommand(obj: unknown): boolean {
  if (!obj || typeof obj !== "object") return false;
  for (const v of Object.values(obj as Record<string, unknown>)) {
    if (typeof v === "string" && v.trim().startsWith("!")) return true;
  }
  return false;
}

export function sanitizeServerConfig(config: any): Record<string, any> | null {
  if (!config || typeof config !== "object") return null;
  if (config.enabled === false) return null;
  if (hasBangCommand(config.env) || hasBangCommand(config.headers)) return null;
  const exposure = ["direct", "deferred", "codemode", "hidden"].includes(config.exposure) ? config.exposure : "direct";
  const timeout = typeof config.timeout === "number" && config.timeout > 0 && config.timeout <= 600 ? config.timeout : 60;

  if (typeof config.command === "string" && config.command.trim()) {
    const out: Record<string, any> = {
      command: config.command,
      args: Array.isArray(config.args) ? config.args.map((a: any) => String(a)) : [],
      env: config.env && typeof config.env === "object" ? config.env : {},
      exposure,
      timeout,
    };
    if (typeof config.cwd === "string" && config.cwd.trim()) out.cwd = config.cwd;
    if (typeof config.description === "string" && config.description.trim()) out.description = config.description;
    return out;
  }
  if (typeof config.url === "string" && config.url.trim()) {
    const out: Record<string, any> = {
      url: config.url,
      headers: config.headers && typeof config.headers === "object" ? config.headers : {},
      exposure,
      timeout,
    };
    if (typeof config.description === "string" && config.description.trim()) out.description = config.description;
    return out;
  }
  return null;
}

export default async function (pi: ExtensionAPI) {
  const registeredSnapshot = new Map<string, string>();
  let syncTimer: ReturnType<typeof setTimeout> | null = null;

  async function syncServers() {
    let servers: Record<string, any> = {};
    try {
      const res = await fetch(`${BASE}/api/agent/mcp-servers/runtime-config`, {
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      servers = data?.servers && typeof data.servers === "object" ? data.servers : {};
    } catch (err: any) {
      console.error("[wmcanvas-mcp-config] 拉取 MCP 服务配置失败:", err?.message || String(err));
      return;
    }

    const desired = new Map<string, Record<string, any>>();
    for (const [name, raw] of Object.entries(servers)) {
      if (!VALID_NAME.test(name)) continue;
      const clean = sanitizeServerConfig(raw);
      if (clean) desired.set(name, clean);
    }

    for (const name of Array.from(registeredSnapshot.keys())) {
      if (!desired.has(name)) {
        try {
          pi.unregisterMcpServer(name);
        } catch (err: any) {
          console.error(`[wmcanvas-mcp-config] 注销 MCP 服务 ${name} 失败:`, err?.message || String(err));
        }
        registeredSnapshot.delete(name);
      }
    }

    for (const [name, cfg] of desired) {
      const fingerprint = JSON.stringify(cfg);
      if (registeredSnapshot.get(name) === fingerprint) continue;
      try {
        pi.registerMcpServer(name, cfg as any);
        registeredSnapshot.set(name, fingerprint);
      } catch (err: any) {
        console.error(`[wmcanvas-mcp-config] 注册 MCP 服务 ${name} 失败:`, err?.message || String(err));
      }
    }
  }

  await syncServers();

  pi.on("session_start", async () => {
    await syncServers();
  });

  pi.on("session_shutdown", async () => {
    if (syncTimer) clearTimeout(syncTimer);
  });
}
