import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus } from "@nestjs/common";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { isLlmStreamDegenerateLoopError } from "../../ai/stream-degenerate-loop.util";
import { LlmGatewayError } from "../llm-gateway.errors";
import { mapOpenAiMessages, type GatewayMessage } from "../llm-gateway.openai";
import {
  RESPONSES_MAX_BODY_BYTES,
  RESPONSES_MAX_CONTENT_PARTS,
  RESPONSES_MAX_ERROR_MESSAGE_LENGTH,
  RESPONSES_MAX_INPUT_ITEMS,
  RESPONSES_MAX_INPUT_TEXT_LENGTH,
  RESPONSES_MAX_INPUT_TOTAL_CHARS,
  RESPONSES_MAX_INSTRUCTIONS_LENGTH,
  RESPONSES_MAX_MODEL_LENGTH,
  RESPONSES_MAX_OUTPUT_TOKENS,
  RESPONSES_MAX_USER_LENGTH,
  ResponsesStreamBoundError,
  type ResponsesErrorPayload,
  type ResponsesUsage,
} from "./responses-protocol.types";

/** 请求体允许的字段（其余字段一律 400，不静默忽略）。 */
const ALLOWED_REQUEST_FIELDS: ReadonlySet<string> = new Set([
  "model",
  "input",
  "instructions",
  "max_output_tokens",
  "stream",
  "temperature",
  "top_p",
  "user",
]);

/**
 * 高危字段：这些字段携带工具调用、状态存储、推理配置或服务端副作用语义，
 * 网关不会静默降级忽略——命中时错误消息显式点明「不支持」。
 */
const HIGH_RISK_FIELDS: ReadonlySet<string> = new Set([
  "tools",
  "tool_choice",
  "functions",
  "function_call",
  "parallel_tool_calls",
  "max_tool_calls",
  "previous_response_id",
  "conversation",
  "store",
  "background",
  "reasoning",
  "text",
  "audio",
  "modalities",
  "include",
]);

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const GATEWAY_KEY_RE = /\bacf_[A-Za-z0-9_-]{6,}\b/g;
const X_API_KEY_HEADER_RE = /(x-api-key\s*[:=]\s*)\S+/gi;
const STACK_FRAME_LINE_RE = /\n\s*at\s+[^\n]*/g;
const INLINE_STACK_FRAME_RE =
  /\s+at\s+(?:[^\s()]+\s+)?\(?[^\s()]*:\d+(?::\d+)?\)?/g;

function invalid(detail: string): LlmGatewayError {
  return new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", { detail });
}

/** 不可信字段名 / 类型名进入错误消息前做形状收窄（截断 + 去控制字符）。 */
function safeName(value: string): string {
  const cleaned = value.replace(CONTROL_CHAR_RE, "?").trim();
  return cleaned.length > 40 ? `${cleaned.slice(0, 40)}…` : cleaned || "?";
}

function assertBodySize(body: Record<string, unknown>): void {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(body);
  } catch {
    throw invalid("请求体无法序列化");
  }
  if (
    serialized !== undefined &&
    Buffer.byteLength(serialized, "utf8") > RESPONSES_MAX_BODY_BYTES
  ) {
    throw invalid(
      `请求体超过大小上限 ${RESPONSES_MAX_BODY_BYTES} 字节（请拆分或缩短 input）`,
    );
  }
}

function extractContentText(content: unknown, itemNum: number): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) {
    throw invalid(`第 ${itemNum} 个 input 条目 content 形态错误`);
  }
  if (content.length === 0) {
    throw invalid(`第 ${itemNum} 个 input 条目 content 为空`);
  }
  if (content.length > RESPONSES_MAX_CONTENT_PARTS) {
    throw invalid(
      `第 ${itemNum} 个 input 条目 content 片段数超过上限 ${RESPONSES_MAX_CONTENT_PARTS}`,
    );
  }
  const texts: string[] = [];
  content.forEach((part, partIndex) => {
    const partNum = partIndex + 1;
    if (!part || typeof part !== "object" || Array.isArray(part)) {
      throw invalid(
        `第 ${itemNum} 个 input 条目第 ${partNum} 个 content part 形态错误`,
      );
    }
    const rec = part as Record<string, unknown>;
    const partType = typeof rec.type === "string" ? rec.type.trim() : "";
    if (
      partType !== "input_text" &&
      partType !== "output_text" &&
      partType !== "text"
    ) {
      throw invalid(
        `第 ${itemNum} 个 input 条目第 ${partNum} 个 content part 不支持 type=${safeName(partType || "空")}（仅支持文本片段）`,
      );
    }
    if (typeof rec.text !== "string") {
      throw invalid(
        `第 ${itemNum} 个 input 条目第 ${partNum} 个 content part 缺少 text`,
      );
    }
    texts.push(rec.text);
  });
  return texts.join("");
}

/**
 * 把 Responses `input`（字符串或消息数组）归一为网关 `GatewayMessage[]`。
 *
 * - `developer` 角色归一为 `system`（与 OpenAI 语义一致，AiService 只认 system/user/assistant/tool）；
 * - 仅接受文本 content（`input_text` / `output_text` / `text`），图片 / 文件 / 工具条目显式 400；
 * - 逐条长度、条数与总字符数均有硬上限。
 */
export function normalizeResponsesInput(
  rawInput: unknown,
  instructions?: string,
): GatewayMessage[] {
  const messages: Array<{ role: string; content: string }> = [];
  let totalChars = 0;

  const pushText = (role: string, content: string, where: string): void => {
    if (content.length === 0) throw invalid(`${where} 文本不能为空`);
    if (content.length > RESPONSES_MAX_INPUT_TEXT_LENGTH) {
      throw invalid(
        `${where} 文本超过长度上限 ${RESPONSES_MAX_INPUT_TEXT_LENGTH}`,
      );
    }
    totalChars += content.length;
    if (totalChars > RESPONSES_MAX_INPUT_TOTAL_CHARS) {
      throw invalid(
        `input 文本总长度超过上限 ${RESPONSES_MAX_INPUT_TOTAL_CHARS}`,
      );
    }
    messages.push({ role, content });
  };

  if (typeof instructions === "string" && instructions.trim().length > 0) {
    pushText("system", instructions, "instructions");
  }

  if (typeof rawInput === "string") {
    pushText("user", rawInput, "input");
  } else if (Array.isArray(rawInput)) {
    if (rawInput.length === 0) throw invalid("input 不能为空");
    if (rawInput.length > RESPONSES_MAX_INPUT_ITEMS) {
      throw invalid(`input 条数超过上限 ${RESPONSES_MAX_INPUT_ITEMS}`);
    }
    rawInput.forEach((entry, index) => {
      const itemNum = index + 1;
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw invalid(`第 ${itemNum} 个 input 条目形态错误`);
      }
      const item = entry as Record<string, unknown>;
      const itemType = typeof item.type === "string" ? item.type.trim() : "";
      if (itemType && itemType !== "message") {
        throw invalid(
          `第 ${itemNum} 个 input 条目不支持 type=${safeName(itemType)}（仅支持 message）`,
        );
      }
      const rawRole = typeof item.role === "string" ? item.role.trim() : "";
      if (!rawRole) throw invalid(`第 ${itemNum} 个 input 条目缺少 role`);
      const role = rawRole === "developer" ? "system" : rawRole;
      if (role !== "system" && role !== "user" && role !== "assistant") {
        throw invalid(
          `第 ${itemNum} 个 input 条目 role 不合法：${safeName(rawRole)}`,
        );
      }
      const text = extractContentText(item.content, itemNum);
      pushText(role, text, `第 ${itemNum} 个 input 条目`);
    });
  } else {
    throw invalid("input 仅支持字符串或消息数组");
  }

  if (messages.length === 0) throw invalid("input 不能为空");
  // 复用既有 OpenAI messages 映射（角色 / content 形态校验唯一口径）。
  return mapOpenAiMessages(messages);
}

export interface TranslatedResponsesRequest {
  model: string;
  stream: boolean;
  messages: GatewayMessage[];
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  userId?: string;
}

/**
 * `/v1/responses` 请求体归一与硬边界校验。
 *
 * 直调时（绕过 Nest ValidationPipe）同样拒绝未知 / 高危字段，保证错误口径一致。
 */
export function translateResponsesRequest(
  raw: unknown,
): TranslatedResponsesRequest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw invalid("请求体必须是 JSON 对象");
  }
  const body = raw as Record<string, unknown>;
  assertBodySize(body);

  const unsupported = Object.keys(body).filter(
    (key) => !ALLOWED_REQUEST_FIELDS.has(key),
  );
  if (unsupported.length > 0) {
    const names = unsupported.slice(0, 8).map(safeName).join(", ");
    const suffix =
      unsupported.length > 8 ? ` 等 ${unsupported.length} 个字段` : "";
    if (unsupported.some((key) => HIGH_RISK_FIELDS.has(key))) {
      throw invalid(
        `不支持字段：${names}${suffix}；Responses 网关仅支持文本对话，不支持工具 / 状态存储 / 推理配置等字段`,
      );
    }
    throw invalid(`不支持字段：${names}${suffix}`);
  }

  const rawModel = body.model;
  if (typeof rawModel !== "string") throw invalid("model 不能为空");
  const model = rawModel.trim();
  if (model.length === 0) throw invalid("model 不能为空");
  if (model.length > RESPONSES_MAX_MODEL_LENGTH) {
    throw invalid(`model 超过长度上限 ${RESPONSES_MAX_MODEL_LENGTH}`);
  }
  if (CONTROL_CHAR_RE.test(model)) throw invalid("model 含非法控制字符");

  const rawInstructions = body.instructions;
  if (rawInstructions !== undefined && typeof rawInstructions !== "string") {
    throw invalid("instructions 必须是字符串");
  }
  if (
    typeof rawInstructions === "string" &&
    rawInstructions.length > RESPONSES_MAX_INSTRUCTIONS_LENGTH
  ) {
    throw invalid(
      `instructions 超过长度上限 ${RESPONSES_MAX_INSTRUCTIONS_LENGTH}`,
    );
  }

  let maxTokens: number | undefined;
  if (body.max_output_tokens !== undefined) {
    const v = body.max_output_tokens;
    if (
      typeof v !== "number" ||
      !Number.isInteger(v) ||
      v < 1 ||
      v > RESPONSES_MAX_OUTPUT_TOKENS
    ) {
      throw invalid(
        `max_output_tokens 必须是 1..${RESPONSES_MAX_OUTPUT_TOKENS} 的整数`,
      );
    }
    maxTokens = v;
  }

  if (body.stream !== undefined && typeof body.stream !== "boolean") {
    throw invalid("stream 必须是布尔值");
  }
  const stream = body.stream === true;

  let temperature: number | undefined;
  if (body.temperature !== undefined) {
    const v = body.temperature;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 2) {
      throw invalid("temperature 必须是 0..2 的数字");
    }
    temperature = v;
  }

  let topP: number | undefined;
  if (body.top_p !== undefined) {
    const v = body.top_p;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) {
      throw invalid("top_p 必须是 0..1 的数字");
    }
    topP = v;
  }

  let userId: string | undefined;
  if (body.user !== undefined) {
    if (typeof body.user !== "string") throw invalid("user 必须是字符串");
    const trimmed = body.user.trim();
    if (trimmed.length > RESPONSES_MAX_USER_LENGTH) {
      throw invalid(`user 超过长度上限 ${RESPONSES_MAX_USER_LENGTH}`);
    }
    if (CONTROL_CHAR_RE.test(trimmed)) throw invalid("user 含非法控制字符");
    if (trimmed.length > 0) userId = trimmed;
  }

  const messages = normalizeResponsesInput(
    body.input,
    typeof rawInstructions === "string" ? rawInstructions : undefined,
  );

  return {
    model,
    stream,
    messages,
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(topP !== undefined ? { topP } : {}),
    ...(userId !== undefined ? { userId } : {}),
  };
}

/** 生成 Responses 响应 id（`resp_<32 hex>`）。 */
export function responsesId(): string {
  return `resp_${randomUUID().replace(/-/g, "")}`;
}

/** 生成 assistant message output item id（`msg_<32 hex>`）。 */
export function responsesMessageId(): string {
  return `msg_${randomUUID().replace(/-/g, "")}`;
}

/** 当前 epoch 秒（`created_at` 字段）。 */
export function responsesEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

/** 构造 `usage` 对象（OpenAI Responses 形态）。 */
export function buildResponsesUsage(opts: {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
}): ResponsesUsage {
  const inputTokens = Math.max(0, Math.floor(opts.inputTokens || 0));
  const outputTokens = Math.max(0, Math.floor(opts.outputTokens || 0));
  return {
    input_tokens: inputTokens,
    input_tokens_details: {
      cached_tokens: Math.max(0, Math.floor(opts.cachedInputTokens || 0)),
    },
    output_tokens: outputTokens,
    output_tokens_details: {
      reasoning_tokens: Math.max(0, Math.floor(opts.reasoningTokens || 0)),
    },
    total_tokens: inputTokens + outputTokens,
  };
}

/** 构造 assistant message output item。 */
export function buildResponsesMessageItem(
  messageId: string,
  text: string,
  status: "in_progress" | "completed" = "completed",
): Record<string, unknown> {
  return {
    id: messageId,
    type: "message",
    status,
    role: "assistant",
    content:
      status === "completed"
        ? [{ type: "output_text", text, annotations: [] }]
        : [],
  };
}

/**
 * 构造完整 `response` 对象（非流式响应体、SSE 各事件里的 `response` 字段共用）。
 *
 * `response.failed` 也带完整 response 对象（id / object / created_at / status /
 * model / output / error）——兼容按强类型反序列化的 Responses 客户端。
 */
export function buildResponsesObject(opts: {
  id: string;
  messageId?: string;
  model: string;
  createdAt: number;
  status: "in_progress" | "completed" | "failed";
  text?: string;
  usage?: ResponsesUsage | null;
  error?: ResponsesErrorPayload | null;
}): Record<string, unknown> {
  const text = opts.text ?? "";
  const output =
    opts.status === "completed"
      ? [
          buildResponsesMessageItem(
            opts.messageId ?? responsesMessageId(),
            text,
            "completed",
          ),
        ]
      : [];
  return {
    id: opts.id,
    object: "response",
    created_at: opts.createdAt,
    status: opts.status,
    model: opts.model,
    output,
    output_text: opts.status === "completed" ? text : "",
    usage: opts.usage ?? null,
    error: opts.error ?? null,
  };
}

/** 非流式 / 过滤器错误体（与 LlmGatewayError.openai 同形）。 */
export function buildResponsesErrorBody(
  message: string,
  type: string,
  code: string,
): { error: { message: string; type: string; code: string } } {
  return { error: { message, type, code } };
}

/** 错误消息脱敏：剥离 acf_ 密钥 / x-api-key / Bearer / 高熵凭据并截断长度。 */
export function sanitizeResponsesErrorMessage(
  err: unknown,
  fallback: string,
): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const preScrubbed = trimmed
    .replace(GATEWAY_KEY_RE, "[REDACTED]")
    .replace(X_API_KEY_HEADER_RE, "$1[REDACTED]");
  return sanitizeSecrets(preScrubbed, {
    maxLength: RESPONSES_MAX_ERROR_MESSAGE_LENGTH,
  })
    .replace(STACK_FRAME_LINE_RE, "")
    .replace(INLINE_STACK_FRAME_RE, "");
}

export interface ClassifiedResponsesError {
  status: number;
  type: string;
  code: string;
  message: string;
}

function statusToType(status: number): { type: string; code: string } {
  if (status === HttpStatus.UNAUTHORIZED) {
    return { type: "authentication_error", code: "invalid_api_key" };
  }
  if (status === HttpStatus.FORBIDDEN) {
    return { type: "permission_error", code: "permission_denied" };
  }
  if (status === HttpStatus.NOT_FOUND) {
    return { type: "invalid_request_error", code: "not_found" };
  }
  if (status === HttpStatus.TOO_MANY_REQUESTS) {
    return { type: "rate_limit_error", code: "rate_limit_exceeded" };
  }
  if (status >= 500) {
    return { type: "api_error", code: "gateway_error" };
  }
  return { type: "invalid_request_error", code: "invalid_request" };
}

/** 把任意异常归类为 Responses 错误体三元组（绝不透出内部栈 / 凭据）。 */
export function classifyResponsesError(err: unknown): ClassifiedResponsesError {
  if (err instanceof ResponsesStreamBoundError) {
    return {
      status: HttpStatus.BAD_GATEWAY,
      type: "api_error",
      code: err.code,
      message: sanitizeResponsesErrorMessage(
        err,
        "Responses stream exceeded gateway limits",
      ),
    };
  }
  if (isLlmStreamDegenerateLoopError(err)) {
    return {
      status: HttpStatus.BAD_GATEWAY,
      type: "api_error",
      code: "upstream_stream_aborted",
      message: sanitizeResponsesErrorMessage(
        err,
        "Upstream stream aborted due to degenerate repetition",
      ),
    };
  }
  if (err instanceof LlmGatewayError) {
    return {
      status: err.getStatus(),
      type: err.openai.type,
      code: err.openai.code,
      message: sanitizeResponsesErrorMessage(
        err,
        "Invalid Responses gateway request",
      ),
    };
  }
  if (err instanceof HttpException) {
    const status = err.getStatus();
    const mapped = statusToType(status);
    return {
      status,
      type: mapped.type,
      code: mapped.code,
      message: sanitizeResponsesErrorMessage(err, "Gateway request failed"),
    };
  }
  return {
    status: HttpStatus.BAD_GATEWAY,
    type: "api_error",
    code: "upstream_error",
    message: sanitizeResponsesErrorMessage(err, "Upstream model call failed"),
  };
}
