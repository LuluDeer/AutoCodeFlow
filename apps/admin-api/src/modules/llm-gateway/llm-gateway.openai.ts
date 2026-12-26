import { randomUUID } from "node:crypto";
import type {
  MultimodalMessage,
  MultimodalPart,
  MultimodalRequest,
  ToolCall,
  ToolSchema,
} from "../ai/ai.service";
import type { StreamToolCallDelta } from "../ai/ai-sse";
import { LlmGatewayError } from "./llm-gateway.errors";

/**
 * W4-1：OpenAI 协议形状的纯转换层（消息映射 / 响应体拼装），零 Nest / DB 依赖。
 *
 * 入参来自 OpenAI 客户端；非法形态在这里抛 `LLM_GATEWAY_REQUEST_INVALID`，
 * 控制器统一落台账。
 *
 * Wave 42 GW-1（R3/R6 风格）：补齐 tool-calling 与结构化输出的协议保真度——
 *  · messages 支持 `role: "tool"`（`tool_call_id` / `name`）与 assistant 的
 *    `tool_calls`（含 `content: null` 的常见形态）；
 *  · `tools` / `tool_choice` / `response_format` 归一后透传给 AiService；
 *  · 响应体带 `tool_calls`，finish_reason 准确区分 tool_calls / length / stop；
 *  · 流式 chunk 直出 `delta.tool_calls`（含 index / 增量 arguments）；
 *  · `/v1/embeddings` 的入参校验与响应拼装（与 chat 面同一套错误口径）。
 */

const OPENAI_ROLES = new Set(["system", "user", "assistant", "tool"]);

/** 单次请求允许的工具定义上限（防异常批量拖垮上游请求体）。 */
const MAX_GATEWAY_TOOLS = 128;

/** 生成 OpenAI 风格会话补全 id。 */
export function completionId(): string {
  return `chatcmpl-${randomUUID()}`;
}

/** 当前 epoch 秒（`created` 字段）。 */
export function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

/** 网关消息：在仓内多模态消息之上保留 OpenAI 的 `name` 可选字段。 */
export interface GatewayMessage extends MultimodalMessage {
  /** OpenAI 兼容可选字段（tool / assistant 消息可带）。 */
  name?: string;
}

/** OpenAI `tool_choice` 全形态（AiService 运行时原样写入 body.tool_choice）。 */
export type GatewayToolChoice =
  | "auto"
  | "none"
  | "required"
  | { type: "function"; function: { name: string } };

/**
 * 网关发给 AiService 的扩展请求。
 *
 * `responseFormat` 沿用 AiService 的窄契约（`"json_object"`）；`toolChoice` /
 * `temperature` / `topP` 在运行时由 AiService 原样透传或消费（见
 * {@link toAiServiceRequest} 的说明）。
 */
export interface GatewayChatRequest extends Omit<
  MultimodalRequest,
  "messages" | "toolChoice" | "responseFormat"
> {
  messages: GatewayMessage[];
  toolChoice?: GatewayToolChoice;
  responseFormat?: "json_object";
  temperature?: number;
  topP?: number;
}

/**
 * 把网关扩展请求交给 AiService。
 *
 * 为什么需要断言：`MultimodalRequest.toolChoice` 只声明了 `"auto" | "none"`，
 * 而 `callCompatible` / `openStream` 实际是 `body.tool_choice = req.toolChoice ??
 * "auto"` 逐字透传——`"required"` 与具名工具对象在运行时完全可用；`temperature`
 * / `topP` 作为请求级采样参数随对象传递，AiService 升级消费时零改动即可生效。
 */
export function toAiServiceRequest(req: GatewayChatRequest): MultimodalRequest {
  return req as unknown as MultimodalRequest;
}

function invalid(detail: string): LlmGatewayError {
  return new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", { detail });
}

/** 把 OpenAI messages 数组映射为仓内多模态消息；非法形态直接拒绝。 */
export function mapOpenAiMessages(raw: unknown): GatewayMessage[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw invalid("messages 为空");
  }
  return raw.map((entry, index) => mapOpenAiMessage(entry, index + 1));
}

function mapOpenAiMessage(entry: unknown, msgNum: number): GatewayMessage {
  if (!entry || typeof entry !== "object") {
    throw invalid(`第 ${msgNum} 条消息形态错误`);
  }
  const msg = entry as Record<string, unknown>;
  const role = typeof msg.role === "string" ? msg.role : "";
  if (!OPENAI_ROLES.has(role)) {
    throw invalid(`第 ${msgNum} 条消息角色不合法：${role || "空"}`);
  }
  const toolCalls =
    role === "assistant"
      ? mapAssistantToolCalls(msg.tool_calls, msgNum)
      : undefined;
  const content = mapMessageContent(msg.content, role, msgNum);

  const mapped: GatewayMessage = {
    role: role as MultimodalMessage["role"],
    content,
  };
  if (typeof msg.name === "string" && msg.name.trim().length > 0) {
    mapped.name = msg.name.trim();
  }
  if (role === "tool") {
    const toolCallId =
      typeof msg.tool_call_id === "string" ? msg.tool_call_id.trim() : "";
    if (!toolCallId) {
      throw invalid(`第 ${msgNum} 条消息 role=tool 缺少 tool_call_id`);
    }
    mapped.tool_call_id = toolCallId;
  }
  if (toolCalls && toolCalls.length > 0) {
    mapped.tool_calls = toolCalls;
  }
  return mapped;
}

function mapMessageContent(
  content: unknown,
  role: string,
  msgNum: number,
): string | MultimodalPart[] {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part, partIndex) =>
      mapPart(part, msgNum, partIndex + 1),
    );
  }
  if (content === null || content === undefined) {
    // OpenAI 常见形态：带 tool_calls 的 assistant 消息 content 为 null；
    // tool 消息缺 content 视为空串（不因缺字段拒绝整轮对话）。
    if (role === "assistant" || role === "tool") return "";
  }
  throw invalid(`第 ${msgNum} 条消息 content 形态错误`);
}

/** assistant 历史消息里的 `tool_calls` 归一（参数对象序列化为 JSON 字符串）。 */
function mapAssistantToolCalls(
  raw: unknown,
  msgNum: number,
): ToolCall[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw invalid(`第 ${msgNum} 条消息 tool_calls 必须是数组`);
  }
  const out: ToolCall[] = [];
  raw.forEach((item, callIndex) => {
    const callNum = callIndex + 1;
    if (!item || typeof item !== "object") {
      throw invalid(`第 ${msgNum} 条消息第 ${callNum} 个 tool_call 形态错误`);
    }
    const rec = item as Record<string, unknown>;
    if (rec.type !== undefined && rec.type !== "function") {
      throw invalid(
        `第 ${msgNum} 条消息第 ${callNum} 个 tool_call 仅支持 type=function`,
      );
    }
    const fn = rec.function;
    if (!fn || typeof fn !== "object") {
      throw invalid(
        `第 ${msgNum} 条消息第 ${callNum} 个 tool_call 缺少 function`,
      );
    }
    const fnRec = fn as Record<string, unknown>;
    const name = typeof fnRec.name === "string" ? fnRec.name.trim() : "";
    if (!name) {
      throw invalid(
        `第 ${msgNum} 条消息第 ${callNum} 个 tool_call 缺少 function.name`,
      );
    }
    const rawArgs = fnRec.arguments;
    const args =
      typeof rawArgs === "string"
        ? rawArgs
        : rawArgs === null || rawArgs === undefined
          ? "{}"
          : JSON.stringify(rawArgs);
    const rawId = typeof rec.id === "string" ? rec.id.trim() : "";
    out.push({
      id: rawId || `call_${msgNum}_${callNum}`,
      type: "function",
      function: { name, arguments: args },
    });
  });
  return out.length > 0 ? out : undefined;
}

function mapPart(
  raw: unknown,
  msgIndex: number,
  partIndex: number,
): MultimodalPart {
  if (!raw || typeof raw !== "object") {
    throw invalid(`第 ${msgIndex} 条消息第 ${partIndex} 个片段形态错误`);
  }
  const part = raw as Record<string, unknown>;
  if (part.type === "text") {
    return {
      type: "text",
      text: typeof part.text === "string" ? part.text : "",
    };
  }
  if (part.type === "image_url") {
    const imageUrl = part.image_url as Record<string, unknown> | undefined;
    const url = typeof imageUrl?.url === "string" ? imageUrl.url : "";
    return { type: "image_url", image_url: { url } };
  }
  if (part.type === "video_url") {
    const videoUrl = part.video_url as Record<string, unknown> | undefined;
    const url = typeof videoUrl?.url === "string" ? videoUrl.url : "";
    return { type: "video_url", video_url: { url } };
  }
  throw invalid(`第 ${msgIndex} 条消息第 ${partIndex} 个片段类型不合法`);
}

/**
 * OpenAI `tools` 定义归一为仓内 ToolSchema；缺省 description / parameters
 * 补齐为可被上游接受的最小形态（不丢工具定义）。
 */
export function normalizeToolDefinitions(raw: unknown): ToolSchema[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw invalid("tools 必须是数组");
  if (raw.length === 0) return [];
  if (raw.length > MAX_GATEWAY_TOOLS) {
    throw invalid(`tools 数量超过上限 ${MAX_GATEWAY_TOOLS}`);
  }
  return raw.map((entry, index) => {
    const n = index + 1;
    if (!entry || typeof entry !== "object") {
      throw invalid(`第 ${n} 个 tool 形态错误`);
    }
    const rec = entry as Record<string, unknown>;
    if (rec.type !== undefined && rec.type !== "function") {
      throw invalid(`第 ${n} 个 tool 仅支持 type=function`);
    }
    const fn = rec.function;
    if (!fn || typeof fn !== "object") {
      throw invalid(`第 ${n} 个 tool 缺少 function`);
    }
    const fnRec = fn as Record<string, unknown>;
    const name = typeof fnRec.name === "string" ? fnRec.name.trim() : "";
    if (!name) throw invalid(`第 ${n} 个 tool 缺少 function.name`);
    const description =
      typeof fnRec.description === "string" ? fnRec.description : "";
    let parameters: Record<string, unknown>;
    if (fnRec.parameters === undefined || fnRec.parameters === null) {
      parameters = { type: "object", properties: {} };
    } else if (
      typeof fnRec.parameters === "object" &&
      !Array.isArray(fnRec.parameters)
    ) {
      parameters = fnRec.parameters as Record<string, unknown>;
    } else {
      throw invalid(`第 ${n} 个 tool 的 function.parameters 必须是对象`);
    }
    return {
      type: "function",
      function: { name, description, parameters },
    };
  });
}

/** OpenAI `tool_choice` 归一：auto / none / required / 具名工具对象。 */
export function normalizeToolChoice(
  raw: unknown,
): GatewayToolChoice | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "string") {
    const v = raw.trim();
    if (v === "auto" || v === "none" || v === "required") return v;
    throw invalid(`tool_choice 不合法：${v || "空"}`);
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    if (rec.type !== "function") {
      throw invalid("tool_choice 对象仅支持 type=function");
    }
    const fn = rec.function;
    const name =
      fn &&
      typeof fn === "object" &&
      typeof (fn as Record<string, unknown>).name === "string"
        ? ((fn as Record<string, unknown>).name as string).trim()
        : "";
    if (!name) throw invalid("tool_choice.function.name 不能为空");
    return { type: "function", function: { name } };
  }
  throw invalid("tool_choice 形态错误");
}

/**
 * OpenAI `response_format` 归一为 AiService 窄契约（`json_object` / 缺省）。
 *
 * `text` = 显式默认值（不下发）；`json_schema` 不在 AiService 现有契约内，
 * 明确拒绝而不是静默降级成 json_object（避免给客户端虚假的结构化保证）。
 */
export function normalizeResponseFormat(
  raw: unknown,
): "json_object" | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "string") {
    const v = raw.trim();
    if (v === "text") return undefined;
    if (v === "json_object") return "json_object";
    throw invalid(`response_format 不合法：${v || "空"}`);
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    const type = typeof rec.type === "string" ? rec.type.trim() : "";
    if (type === "text") return undefined;
    if (type === "json_object") return "json_object";
    if (type === "json_schema") {
      throw invalid(
        "response_format.type=json_schema 暂不支持（请使用 json_object 或 text）",
      );
    }
    throw invalid(`response_format.type 不合法：${type || "空"}`);
  }
  throw invalid("response_format 形态错误");
}

/** 构造发给 AiService 的网关聊天请求（缺省字段不下发，避免篡改上游默认值）。 */
export function buildGatewayChatRequest(opts: {
  messages: GatewayMessage[];
  provider?: string;
  maxTokens?: number;
  tools?: ToolSchema[];
  toolChoice?: GatewayToolChoice;
  responseFormat?: "json_object";
  temperature?: number;
  topP?: number;
}): GatewayChatRequest {
  const req: GatewayChatRequest = {
    messages: opts.messages,
    purpose: "agent",
  };
  if (opts.provider) req.provider = opts.provider;
  if (opts.maxTokens !== undefined) req.maxTokens = opts.maxTokens;
  if (opts.tools && opts.tools.length > 0) req.tools = opts.tools;
  if (opts.toolChoice !== undefined) req.toolChoice = opts.toolChoice;
  if (opts.responseFormat !== undefined)
    req.responseFormat = opts.responseFormat;
  if (opts.temperature !== undefined) req.temperature = opts.temperature;
  if (opts.topP !== undefined) req.topP = opts.topP;
  return req;
}

/** 网关 finish_reason 封闭值。 */
export type GatewayFinishReason = "stop" | "length" | "tool_calls";

/**
 * finish_reason 判定：有工具调用 → `tool_calls`；输出打满 max_tokens → `length`；
 * 其余 `stop`（与 OpenAI 语义一致，避免永远回 stop 丢掉截断 / 工具调用信号）。
 */
export function resolveFinishReason(opts: {
  toolCalls?: readonly ToolCall[];
  completionTokens?: number;
  maxTokens?: number;
}): GatewayFinishReason {
  if (opts.toolCalls && opts.toolCalls.length > 0) return "tool_calls";
  const max = opts.maxTokens;
  const out = opts.completionTokens;
  if (
    typeof max === "number" &&
    Number.isFinite(max) &&
    max > 0 &&
    typeof out === "number" &&
    Number.isFinite(out) &&
    out >= max
  ) {
    return "length";
  }
  return "stop";
}

/** 非流式标准补全体（带 tool_calls 时按 OpenAI 形态附带并标 finish_reason）。 */
export function buildCompletionResponse(opts: {
  id: string;
  model: string;
  created: number;
  content: string;
  toolCalls?: ToolCall[];
  finishReason?: GatewayFinishReason;
  promptTokens: number;
  completionTokens: number;
}) {
  const total = opts.promptTokens + opts.completionTokens;
  const toolCalls =
    opts.toolCalls && opts.toolCalls.length > 0 ? opts.toolCalls : undefined;
  const message: Record<string, unknown> = {
    role: "assistant",
    content: opts.content,
  };
  if (toolCalls) {
    message.tool_calls = toolCalls;
  }
  return {
    id: opts.id,
    object: "chat.completion",
    created: opts.created,
    model: opts.model,
    choices: [
      {
        index: 0,
        message,
        finish_reason: opts.finishReason ?? (toolCalls ? "tool_calls" : "stop"),
      },
    ],
    usage: {
      prompt_tokens: opts.promptTokens,
      completion_tokens: opts.completionTokens,
      total_tokens: total,
    },
  };
}

/** 把上游流式工具调用增量翻译为 OpenAI `delta.tool_calls[i]` 形状。 */
export function toOpenAiToolCallDelta(
  delta: StreamToolCallDelta,
): Record<string, unknown> {
  const out: Record<string, unknown> = { index: delta.index };
  if (delta.id) {
    out.id = delta.id;
    out.type = "function";
  } else if (delta.name) {
    out.type = "function";
  }
  const fn: Record<string, unknown> = {};
  if (delta.name) fn.name = delta.name;
  if (delta.argumentsDelta !== undefined) {
    fn.arguments = delta.argumentsDelta;
  }
  if (Object.keys(fn).length > 0) out.function = fn;
  return out;
}

/** 流式 chunk（delta / finish_reason / usage 可选；支持直接挂 tool_call 增量）。 */
export function buildCompletionChunk(opts: {
  id: string;
  model: string;
  created: number;
  delta?: Record<string, unknown>;
  toolCallDelta?: StreamToolCallDelta;
  finishReason?: string | null;
  usage?: { promptTokens: number; completionTokens: number };
}) {
  const delta: Record<string, unknown> = { ...(opts.delta ?? {}) };
  if (opts.toolCallDelta) {
    delta.tool_calls = [toOpenAiToolCallDelta(opts.toolCallDelta)];
  }
  const chunk: Record<string, unknown> = {
    id: opts.id,
    object: "chat.completion.chunk",
    created: opts.created,
    model: opts.model,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: opts.finishReason ?? null,
      },
    ],
  };
  if (opts.usage) {
    chunk.usage = {
      prompt_tokens: opts.usage.promptTokens,
      completion_tokens: opts.usage.completionTokens,
      total_tokens: opts.usage.promptTokens + opts.usage.completionTokens,
    };
  }
  return chunk;
}

/** `/v1/models` 条目。 */
export function buildModelEntry(id: string, ownedBy: string, created: number) {
  return {
    id,
    object: "model",
    created,
    owned_by: ownedBy,
  };
}

// ── `/v1/embeddings` 协议层 ─────────────────────────────────────────────────

/** OpenAI embeddings 允许的输入形态。 */
export type EmbeddingInput = string | string[] | number[] | number[][];

/** 校验并归一 embeddings 入参 `input`（非法形态抛请求非法）。 */
export function normalizeEmbeddingInput(raw: unknown): EmbeddingInput {
  if (typeof raw === "string") {
    if (raw.length === 0) throw invalid("input 不能为空字符串");
    return raw;
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) throw invalid("input 不能为空数组");
    if (raw.every((item) => typeof item === "string")) {
      return raw as string[];
    }
    if (
      raw.every((item) => typeof item === "number" && Number.isFinite(item))
    ) {
      return raw as number[];
    }
    if (
      raw.every(
        (row) =>
          Array.isArray(row) &&
          row.length > 0 &&
          row.every(
            (item) => typeof item === "number" && Number.isFinite(item),
          ),
      )
    ) {
      return raw as number[][];
    }
    throw invalid("input 数组必须是字符串数组、token 数组或 token 数组的数组");
  }
  throw invalid("input 必须是字符串或数组");
}

/** 把 embeddings 输入压成一段文本，供预算闸粗估 prompt token。 */
export function embeddingInputToText(input: EmbeddingInput): string {
  if (typeof input === "string") return input;
  return input
    .map((item) => (Array.isArray(item) ? JSON.stringify(item) : String(item)))
    .join("\n");
}

/** 非流式 OpenAI 兼容向量响应体。 */
export function buildEmbeddingResponse(opts: {
  model: string;
  data: Array<{ object: "embedding"; index: number; embedding: unknown }>;
  promptTokens: number;
  totalTokens: number;
}) {
  return {
    object: "list",
    data: opts.data,
    model: opts.model,
    usage: {
      prompt_tokens: opts.promptTokens,
      total_tokens: opts.totalTokens,
    },
  };
}
