import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const args = process.argv.slice(2);
function argVal(flag) {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
}

const traceFile = process.env.FAKE_PI_TRACE || "";
let seq = 0;
let sessionSeq = 0;
const state = {
  sessionFile: argVal("--session") || `/tmp/fake-session-${process.pid}.jsonl`,
  provider: argVal("--provider") || "fake-provider",
  model: argVal("--model") || "fake-model",
  isStreaming: false,
  stallActive: false,
};

function trace(entry) {
  if (!traceFile) return;
  try {
    fs.appendFileSync(traceFile, JSON.stringify(entry) + "\n");
  } catch {}
}

trace({
  event: "startup",
  args,
  agentDir: process.env.PI_CODING_AGENT_DIR || null,
  pageId: process.env.WMCANVAS_CURRENT_PAGE_ID || null,
  hasKeyEnv: Object.keys(process.env).filter((k) => k.startsWith("WMCANVAS_KEY_")).map((k) => [k, process.env[k]]),
  providerModel: [argVal("--provider"), argVal("--model")],
});

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function respond(cmd, data, success = true, error) {
  const r = { id: cmd.id, type: "response", command: cmd.type, success };
  if (data !== undefined) r.data = data;
  if (error) r.error = error;
  send(r);
}

function modelObj() {
  return {
    id: state.model,
    provider: state.provider,
    api: "openai-completions",
    baseUrl: "http://fake.local",
    contextWindow: 1000000,
    maxTokens: 128000,
    reasoning: false,
    input: ["text"],
  };
}

function runNormalTurn(text) {
  state.isStreaming = true;
  send({ type: "agent_start" });
  send({ type: "message_start", message: { role: "assistant", content: [] } });
  setTimeout(() => {
    send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "你好，" } });
  }, 20);
  setTimeout(() => {
    send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "看板已更新。" } });
  }, 40);
  setTimeout(() => {
    if (text.includes("TOOL")) {
      send({ type: "tool_execution_start", toolCallId: "tc-1", toolName: "update_card", args: { cardId: "card-demo-1", sourceHtml: "<html>...".repeat(20) } });
      send({ type: "tool_execution_end", toolCallId: "tc-1", toolName: "update_card", isError: false, result: { content: [{ type: "text", text: '{"ok":true,"cardId":"card-demo-1"}' }] } });
    }
  }, 60);
  setTimeout(() => {
    send({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "你好，看板已更新。" }], stopReason: "stop" },
    });
    state.isStreaming = false;
    state.stallActive = false;
    send({ type: "agent_settled" });
  }, 90);
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let cmd;
  try {
    cmd = JSON.parse(trimmed);
  } catch {
    return;
  }
  trace({
    event: "cmd",
    type: cmd.type,
    id: cmd.id,
    message: cmd.message,
    streamingBehavior: cmd.streamingBehavior,
    imagesCount: Array.isArray(cmd.images) ? cmd.images.length : 0,
    images: Array.isArray(cmd.images) ? cmd.images.map((im) => ({ mimeType: im.mimeType, data: im.data })) : [],
  });

  switch (cmd.type) {
    case "get_state":
      respond(cmd, {
        sessionFile: state.sessionFile,
        sessionId: `fake-sess-${process.pid}`,
        isStreaming: state.isStreaming,
        model: modelObj(),
        messageCount: 0,
        pendingMessageCount: 0,
      });
      break;
    case "set_model":
      state.provider = cmd.provider || state.provider;
      state.model = cmd.modelId || state.model;
      respond(cmd, modelObj());
      break;
    case "new_session":
      sessionSeq += 1;
      state.sessionFile = `/tmp/fake-session-${process.pid}-new${sessionSeq}.jsonl`;
      state.isStreaming = false;
      respond(cmd, { cancelled: false });
      break;
    case "clear_queue":
      respond(cmd, undefined);
      break;
    case "abort": {
      respond(cmd, undefined);
      const wasStreaming = state.isStreaming;
      state.isStreaming = false;
      state.stallActive = false;
      if (wasStreaming) {
        setTimeout(() => send({ type: "agent_settled" }), 15);
      }
      break;
    }
    case "prompt": {
      const text = String(cmd.message || "");
      respond(cmd, { disposition: cmd.streamingBehavior ? "queued" : "started" });
      if (cmd.streamingBehavior === "steer") {
        setTimeout(() => {
          send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "[已追加引导]" } });
        }, 15);
        break;
      }
      if (text.includes("MOCK_ERROR")) {
        state.isStreaming = true;
        send({ type: "agent_start" });
        setTimeout(() => {
          send({ type: "message_end", message: { role: "assistant", content: [], stopReason: "error", errorMessage: "401 Invalid API key from upstream" } });
          state.isStreaming = false;
          send({ type: "agent_settled" });
        }, 25);
        break;
      }
      if (text.includes("STALL")) {
        state.isStreaming = true;
        state.stallActive = true;
        send({ type: "agent_start" });
        setTimeout(() => {
          if (state.stallActive) {
            send({ type: "message_start", message: { role: "assistant", content: [] } });
            send({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "处理中…" } });
          }
        }, 15);
        break;
      }
      runNormalTurn(text);
      break;
    }
    default:
      respond(cmd, undefined, true);
  }
});

rl.on("close", () => {
  process.exit(0);
});
