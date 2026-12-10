#!/usr/bin/env node
/**
 * 员工工位 v3 · 不依赖真实大模型的 OpenAI 兼容 mock LLM 服务（切片 A，零依赖）。
 *
 * ## 契约对齐（实现前逐字读过 `apps/admin-api/src/modules/ai/ai.service.ts`）
 *
 * 真实出站：`POST ${route.baseUrl}/chat/completions`，header
 * `Authorization: Bearer <apiKey>`，body `{model, messages, max_tokens,
 * tools?, tool_choice?}`；响应读 `choices[0].message.{content, tool_calls}`
 * 与 `usage.{prompt_tokens, completion_tokens}`。本 mock 的请求/响应字段按此形状，
 * 不猜协议。
 *
 * ## 两段确定性响应（按请求内容判阶段，不按时间/随机）
 *
 * - `messages` 里**不存在** `role:"tool"` 的消息 ⇒ 第一段：返回
 *   `tool_calls:[{id, type:"function", function:{name:"notify.send",
 *   arguments: JSON.stringify({title, content})}}]`，`content` 为空串，
 *   `finish_reason:"tool_calls"`；
 * - 存在 `role:"tool"` 的消息 ⇒ 第二段：返回最终答复文本，`finish_reason:"stop"`，
 *   不再产生 `tool_calls`。
 *
 * ## 监听地址（SSRF 契约 ADR-029/ADR-032）
 *
 * loopback（127.0.0.1 / ::1 / localhost）在任何开关状态下恒拒，故本服务**不绑
 * loopback**：默认取宿主私网 IPv4（`scripts/lib/private-ip.mjs` 的
 * `pickPrivateIPv4`），`MOCK_LLM_HOST` 可覆盖；端口 `MOCK_LLM_PORT`，缺省 0
 * （随机端口，启动后打印实际地址）。
 *
 * ## 端点
 *
 * - `POST /v1/chat/completions`（同时接受 `POST /chat/completions`）；
 * - `POST /hook`：通知接收端，只累加计数并回 `204`；
 * - `GET /__stats`：返回 `{chatCalls, hookHits, phases, lastRequestBody}`，供断言；
 * - `POST /__reset`：清零计数与阶段序列（旅程开始前调用）。
 *
 * ## 用法
 *
 *   node scripts/mock-llm-server.mjs
 *   MOCK_LLM_HOST=192.168.1.20 MOCK_LLM_PORT=4100 node scripts/mock-llm-server.mjs
 *
 * 作为模块引入：`startMockServer()` 返回 `{baseUrl, hookUrl, stats(), reset(), close()}`。
 */

import http from "node:http";
import { networkInterfaces } from "node:os";
import { pickPrivateIPv4 } from "./lib/private-ip.mjs";
import { isMainEntry } from "./lib/script-entry.mjs";

/** 第一段工具调用的确定性参数（title/content 均为自由文本，不携带控制面字段）。 */
const NOTIFY_ARGS = Object.freeze({
  title: "值班通知",
  content: "演示工位已就绪（v3 审批闭环旅程）",
});

/** 第二段最终答复文本（不再产生工具调用）。 */
const FINAL_REPLY = "通知已发送，值班人已收到。";

/** 统计与阶段序列（进程内；`/__reset` 清零）。 */
function createStats() {
  return {
    chatCalls: 0,
    hookHits: 0,
    /** notify.send 工具实际外发次数（按正文匹配，排除审批告警等系统通知）。 */
    notifySends: 0,
    /** 审批挂起告警推送次数（系统通知，不是 notify.send 副作用）。 */
    approvalWarnings: 0,
    /** 每次 completions 调用的阶段标记：`tool_call` / `final_text`。 */
    phases: [],
    /** 每次 /hook 接收体留痕（标题/正文/分类/时间），供行级核对。 */
    hookCalls: [],
    /** 最近一次 completions 请求体的脱敏快照（只留形状，不留正文）。 */
    lastRequestBody: null,
  };
}

/**
 * 按 webhook 正文分类入站推送。
 * - `notify_send`：notify.send 工具外发（正文与 mock 工具参数逐字一致）；
 * - `approval_warning`：审批挂起 WARNING 告警（系统通知，不代表工具执行）；
 * - `other`：其余形态。
 */
function classifyHook(body) {
  const title = typeof body?.title === "string" ? body.title : "";
  const content = typeof body?.content === "string" ? body.content : "";
  if (content === NOTIFY_ARGS.content && title.includes(NOTIFY_ARGS.title)) {
    return "notify_send";
  }
  if (title.startsWith("[WARNING] Agent审批:")) {
    return "approval_warning";
  }
  return "other";
}

/**
 * 解析并校验 completions 请求体。形状不符直接抛错（路由层转 400），
 * 不静默回退到错误阶段。
 *
 * @param {unknown} body 已 JSON.parse 的请求体
 * @returns {{ messages: Array<{role: string, content?: unknown, tool_calls?: unknown}>, model?: unknown, tools?: unknown, toolChoice?: unknown, maxTokens?: unknown }}
 */
function parseCompletionsBody(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("request body must be a JSON object");
  }
  const { messages, model, tools, tool_choice, toolChoice, max_tokens, maxTokens, stream } =
    /** @type {Record<string, unknown>} */ (body);
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error("`messages` must be a non-empty array");
  }
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (m === null || typeof m !== "object" || typeof m.role !== "string") {
      throw new Error(`messages[${i}].role must be a string`);
    }
  }
  if (tools !== undefined && !Array.isArray(tools)) {
    throw new Error("`tools` must be an array when present");
  }
  return {
    messages,
    model,
    tools,
    toolChoice: toolChoice ?? tool_choice,
    maxTokens: maxTokens ?? max_tokens,
    stream: stream === true,
  };
}

/** 判断请求是否已带工具结果（第二段阶段）。 */
function hasToolMessage(messages) {
  return messages.some((m) => m.role === "tool");
}

/** 构造 OpenAI 兼容非流式响应。 */
function buildResponse(seq, messages, phase) {
  const base = {
    id: `chatcmpl-mock-${seq}`,
    object: "chat.completion",
    model: "mock-1",
    created: Math.floor(Date.now() / 1000),
  };
  if (phase === "tool_call") {
    return {
      ...base,
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: `call-mock-${seq}`,
                type: "function",
                function: {
                  name: "notify.send",
                  arguments: JSON.stringify(NOTIFY_ARGS),
                },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 8 + messages.length * 4, completion_tokens: 12 },
    };
  }
  return {
    ...base,
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: { role: "assistant", content: FINAL_REPLY, tool_calls: null },
      },
    ],
    usage: { prompt_tokens: 8 + messages.length * 4, completion_tokens: 8 },
  };
}

/**
 * 构造 OpenAI 兼容 SSE 流（`stream:true` 请求体时使用）。
 * 分帧口径对齐 `ai-sse.ts` 的 `parseStreamDelta`：工具调用增量在首帧带齐
 * index/id/function.name/function.arguments，用量在最后一帧，末尾 `[DONE]`。
 */
function buildSseFrames(seq, messages, phase) {
  const usage = {
    prompt_tokens: 8 + messages.length * 4,
    completion_tokens: phase === "tool_call" ? 12 : 8,
  };
  const toolCallDelta = {
    index: 0,
    id: `call-mock-${seq}`,
    type: "function",
    function: { name: "notify.send", arguments: JSON.stringify(NOTIFY_ARGS) },
  };
  const choice =
    phase === "tool_call"
      ? { index: 0, delta: { tool_calls: [toolCallDelta] }, finish_reason: "tool_calls" }
      : { index: 0, delta: { content: FINAL_REPLY }, finish_reason: "stop" };
  const frames = [`data: ${JSON.stringify({ choices: [choice] })}`, `data: ${JSON.stringify({ choices: [], usage })}`, "data: [DONE]"];
  return frames.join("\n\n") + "\n\n";
}

/**
 * 启动 mock 服务。
 *
 * @param {object} [opts]
 * @param {string} [opts.host] 覆盖监听主机（默认私网 IPv4）
 * @param {number|string} [opts.port] 端口（缺省 0 = 随机）
 * @returns {Promise<{baseUrl: string, hookUrl: string, stats(): ReturnType<typeof createStats>, reset(): void, close(): Promise<void>}>}
 */
export function startMockServer(opts = {}) {
  const stats = createStats();
  const host = opts.host ?? process.env.MOCK_LLM_HOST ?? pickPrivateIPv4() ?? "0.0.0.0";
  const port = Number(opts.port ?? process.env.MOCK_LLM_PORT ?? 0);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://${host}`);
    const method = req.method ?? "GET";

    if (method === "POST" && url.pathname === "/hook") {
      stats.hookHits += 1;
      let hookBody = "";
      req.on("data", (chunk) => {
        hookBody += String(chunk);
      });
      req.on("end", () => {
        let parsed = null;
        try {
          parsed = hookBody ? JSON.parse(hookBody) : null;
        } catch {
          parsed = null;
        }
        const kind = classifyHook(parsed);
        if (kind === "notify_send") stats.notifySends += 1;
        else if (kind === "approval_warning") stats.approvalWarnings += 1;
        stats.hookCalls.push({
          at: new Date().toISOString(),
          kind,
          title: parsed?.title ?? null,
          content: parsed?.content ?? null,
        });
        console.log(
          `[mock-llm] /hook #${stats.hookHits} kind=${kind} body=${hookBody.slice(0, 300)}`,
        );
      });
      res.writeHead(204, { "Content-Length": "0" });
      res.end();
      return;
    }

    if (method === "GET" && url.pathname === "/__stats") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(stats));
      return;
    }

    if (method === "POST" && url.pathname === "/__reset") {
      const fresh = createStats();
      Object.assign(stats, fresh);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(stats));
      return;
    }

    const isCompletions =
      method === "POST" &&
      (url.pathname === "/v1/chat/completions" || url.pathname === "/chat/completions");
    if (isCompletions) {
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => {
        raw += chunk;
      });
      req.on("end", () => {
        let body;
        try {
          body = raw.length === 0 ? {} : JSON.parse(raw);
        } catch (err) {
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
          res.end(
            JSON.stringify({
              error: {
                code: "INVALID_REQUEST",
                message: "request body is not valid JSON",
                details: err instanceof Error ? err.message : String(err),
              },
            }),
          );
          return;
        }
        try {
          const parsed = parseCompletionsBody(body);
          const phase = hasToolMessage(parsed.messages) ? "final_text" : "tool_call";
          stats.chatCalls += 1;
          stats.phases.push(phase);
          stats.lastRequestBody = {
            model: parsed.model,
            messageCount: parsed.messages.length,
            roles: parsed.messages.map((m) => m.role),
            hasToolMessage: phase === "final_text",
            toolsCount: Array.isArray(parsed.tools) ? parsed.tools.length : 0,
            toolChoice: parsed.toolChoice ?? null,
            maxTokens: parsed.maxTokens ?? null,
            stream: parsed.stream,
          };
          if (parsed.stream) {
            res.writeHead(200, {
              "Content-Type": "text/event-stream; charset=utf-8",
              "Cache-Control": "no-cache",
              Connection: "keep-alive",
            });
            res.end(buildSseFrames(stats.chatCalls, parsed.messages, phase));
          } else {
            const payload = buildResponse(stats.chatCalls, parsed.messages, phase);
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify(payload));
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`[mock-llm] completions 形状校验失败: ${message}`);
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
          res.end(
            JSON.stringify({
              error: { code: "INVALID_REQUEST", message, details: message },
            }),
          );
        }
      });
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: { code: "NOT_FOUND", message: url.pathname } }));
  });

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === "object" && addr ? addr.port : port;
      const baseUrl = `http://${host}:${actualPort}/v1`;
      const hookUrl = `http://${host}:${actualPort}/hook`;
      resolve({
        baseUrl,
        hookUrl,
        stats: () => stats,
        reset: () => Object.assign(stats, createStats()),
        close: () =>
          new Promise((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

/** 直接执行：起服务并打印实际地址；保持进程常驻。 */
async function main() {
  const mock = await startMockServer();
  console.log(`[mock-llm] listening on ${mock.baseUrl}`);
  console.log(`[mock-llm] hook endpoint ${mock.hookUrl}`);
  console.log(`MOCK_LLM_BASE_URL=${mock.baseUrl}`);
  const stop = () => {
    mock.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

// 仅直接执行时运行（模块引入时不起服务）。
if (isMainEntry(import.meta.url)) {
  main().catch((err) => {
    console.error("[mock-llm] fatal:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}

// 供本机环境探测兜底：列出可用私网 IPv4（自检/排障用，不进生产路径）。
export function listCandidateHosts() {
  const out = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === "IPv4" && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}
