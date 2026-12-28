// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1055 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { randomUUID } from "node:crypto";
import type { MultimodalPart, ToolCall, ToolSchema } from "../../ai/ai.service";
import type { StreamToolCallDelta } from "../../ai/ai-sse";
import { LlmGatewayError } from "../llm-gateway.errors";
import {
  buildGatewayChatRequest,
  type GatewayMessage,
  type GatewayToolChoice,
} from "../llm-gateway.openai";
import {
  ANTHROPIC_REASONING_EFFORTS,
  type AnthropicErrorResponse,
  type AnthropicErrorType,
  type AnthropicMessageResponse,
  type AnthropicReasoningEffort,
  type AnthropicResponseContentBlock,
  type AnthropicSseFrame,
  type AnthropicStopReason,
  type AnthropicUsage,
  type CanonicalAnthropicChatRequest,
  type CanonicalCompletionOutput,
  type TranslatedAnthropicRequest,
} from "./anthropic-protocol.types";

/** Maximum tools accepted in a single Anthropic request. */
export const MAX_ANTHROPIC_TOOLS = 128;

/** Minimum extended-thinking token budget (clamping floor). */
export const MIN_THINKING_BUDGET_TOKENS = 1_024;

/** Maximum extended-thinking token budget (clamping ceiling). */
export const MAX_THINKING_BUDGET_TOKENS = 128_000;

/** Default budget when `thinking: { type: "enabled" }` omits `budget_tokens`. */
export const DEFAULT_THINKING_BUDGET_TOKENS = 8_192;

const ALLOWED_IMAGE_MEDIA_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

const HTTP_URL_RE = /^https?:\/\/\S+$/i;
const CONTROL_CHAR_RE = /[\r\n\0]/;

const EFFORT_RANK: Record<AnthropicReasoningEffort, number> = {
  low: 0,
  medium: 1,
  high: 2,
  max: 3,
};

function invalid(detail: string): LlmGatewayError {
  return new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", { detail });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Generate an Anthropic-format message id (`msg_...`). */
export function anthropicMessageId(): string {
  return `msg_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
}

/** Generate an Anthropic-format tool use id (`toolu_...`). */
export function anthropicToolUseId(): string {
  return `toolu_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
}

function readHeaderValue(
  headers: Record<string, unknown>,
  targetLowerName: string,
): string | null {
  let raw: unknown = headers[targetLowerName];
  if (raw === undefined) {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === targetLowerName) {
        raw = v;
        break;
      }
    }
  }
  if (typeof raw === "string") {
    return raw;
  }
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry === "string" && entry.trim().length > 0) {
        return entry;
      }
    }
  }
  return null;
}

/**
 * Pure gateway credential extractor supporting both `Authorization: Bearer <key>`
 * and Anthropic SDK's `x-api-key: <key>` header (case-insensitive lookup).
 *
 * Precedence:
 *  1. `Authorization: Bearer <token>` (preserves existing OpenAI gateway behavior)
 *  2. `x-api-key: <token>` (Anthropic SDK default header)
 */
export function extractGatewayCredential(
  req: Record<string, unknown> | null | undefined,
): string | null {
  if (!req || typeof req !== "object") return null;
  const headers = req.headers;
  if (!headers || typeof headers !== "object") return null;
  const headerMap = headers as Record<string, unknown>;

  const authHeader = readHeaderValue(headerMap, "authorization");
  if (authHeader) {
    const trimmedAuth = authHeader.trim();
    const spaceIdx = trimmedAuth.indexOf(" ");
    if (spaceIdx > 0) {
      const scheme = trimmedAuth.slice(0, spaceIdx);
      const token = trimmedAuth.slice(spaceIdx + 1).trim();
      if (
        scheme.toLowerCase() === "bearer" &&
        token.length > 0 &&
        !CONTROL_CHAR_RE.test(token)
      ) {
        return token;
      }
    }
  }

  const apiKeyHeader = readHeaderValue(headerMap, "x-api-key");
  if (apiKeyHeader) {
    const trimmedKey = apiKeyHeader.trim();
    if (trimmedKey.length > 0 && !CONTROL_CHAR_RE.test(trimmedKey)) {
      return trimmedKey;
    }
  }

  return null;
}

/** Clamp a positive thinking token budget into `[1024, 128000]`. */
export function clampThinkingBudgetTokens(budgetTokens: number): number {
  if (!Number.isFinite(budgetTokens)) {
    return DEFAULT_THINKING_BUDGET_TOKENS;
  }
  const floored = Math.floor(budgetTokens);
  if (floored < MIN_THINKING_BUDGET_TOKENS) {
    return MIN_THINKING_BUDGET_TOKENS;
  }
  if (floored > MAX_THINKING_BUDGET_TOKENS) {
    return MAX_THINKING_BUDGET_TOKENS;
  }
  return floored;
}

/** Map a normalized thinking token budget to canonical reasoning effort tier. */
export function mapThinkingBudgetToEffort(
  budgetTokens?: number,
): AnthropicReasoningEffort {
  if (budgetTokens === undefined) return "medium";
  const clamped = clampThinkingBudgetTokens(budgetTokens);
  if (clamped <= 4_096) return "low";
  if (clamped <= 16_384) return "medium";
  if (clamped <= 32_768) return "high";
  return "max";
}

/**
 * Clamp a reasoning effort down to an upper ceiling (e.g. clamping `"max"` to
 * `"high"` for upstream providers whose `reasoning_effort` caps at `"high"`).
 */
export function clampReasoningEffort(
  effort: AnthropicReasoningEffort,
  maxEffort: AnthropicReasoningEffort = "max",
): AnthropicReasoningEffort {
  return EFFORT_RANK[effort] <= EFFORT_RANK[maxEffort] ? effort : maxEffort;
}

export interface NormalizedAnthropicThinking {
  enabled: boolean;
  budgetTokens?: number;
  reasoningEffort?: AnthropicReasoningEffort;
}

/** Validate and normalize Anthropic `thinking` configuration. */
export function normalizeAnthropicThinking(
  raw: unknown,
): NormalizedAnthropicThinking {
  if (raw === undefined || raw === null) {
    return { enabled: false };
  }
  if (!isPlainObject(raw)) {
    throw invalid("thinking must be an object");
  }

  const type =
    typeof raw.type === "string" ? raw.type.trim().toLowerCase() : "";
  if (type === "disabled") {
    return { enabled: false };
  }
  if (type !== "enabled" && type !== "adaptive") {
    throw invalid(
      `thinking.type must be "enabled", "adaptive", or "disabled" (got "${type || "empty"}")`,
    );
  }

  let budgetTokens: number | undefined;
  if (raw.budget_tokens !== undefined) {
    if (
      typeof raw.budget_tokens !== "number" ||
      !Number.isFinite(raw.budget_tokens) ||
      raw.budget_tokens <= 0
    ) {
      throw invalid("thinking.budget_tokens must be a positive number");
    }
    budgetTokens = clampThinkingBudgetTokens(raw.budget_tokens);
  } else if (type === "enabled") {
    budgetTokens = DEFAULT_THINKING_BUDGET_TOKENS;
  }

  const reasoningEffort = mapThinkingBudgetToEffort(budgetTokens);
  return {
    enabled: true,
    ...(budgetTokens !== undefined ? { budgetTokens } : {}),
    reasoningEffort,
  };
}

function normalizeSystemPrompt(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "string") {
    return raw.length > 0 ? raw : null;
  }
  if (Array.isArray(raw)) {
    const segments: string[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      const block = raw[i];
      if (!isPlainObject(block) || block.type !== "text") {
        throw invalid(`system[${i}] must be a { type: "text", text } block`);
      }
      if (typeof block.text !== "string") {
        throw invalid(`system[${i}].text must be a string`);
      }
      if (block.text.length > 0) {
        segments.push(block.text);
      }
    }
    return segments.length > 0 ? segments.join("\n\n") : null;
  }
  throw invalid("system must be a string or an array of text blocks");
}

function convertAnthropicImageBlock(
  block: Record<string, unknown>,
  loc: string,
): MultimodalPart {
  const source = block.source;
  if (!isPlainObject(source)) {
    throw invalid(`${loc}.source must be an object`);
  }
  const sourceType = typeof source.type === "string" ? source.type : "";
  if (sourceType === "base64") {
    const mediaType =
      typeof source.media_type === "string"
        ? source.media_type.trim().toLowerCase()
        : "";
    if (!ALLOWED_IMAGE_MEDIA_TYPES.has(mediaType)) {
      throw invalid(
        `${loc}.source.media_type is unsupported: ${mediaType || "empty"}`,
      );
    }
    const data = typeof source.data === "string" ? source.data.trim() : "";
    if (!data) {
      throw invalid(`${loc}.source.data must be a non-empty base64 string`);
    }
    return {
      type: "image_url",
      image_url: { url: `data:${mediaType};base64,${data}` },
    };
  }
  if (sourceType === "url") {
    const url = typeof source.url === "string" ? source.url.trim() : "";
    if (!HTTP_URL_RE.test(url)) {
      throw invalid(`${loc}.source.url must be a valid http(s) URL`);
    }
    return {
      type: "image_url",
      image_url: { url },
    };
  }
  throw invalid(
    `${loc}.source.type must be "base64" or "url" (got "${sourceType || "empty"}")`,
  );
}

function convertToolResultContent(
  rawContent: unknown,
  loc: string,
): { text: string; trailingImages: MultimodalPart[] } {
  if (rawContent === undefined || rawContent === null) {
    return { text: "", trailingImages: [] };
  }
  if (typeof rawContent === "string") {
    return { text: rawContent, trailingImages: [] };
  }
  if (!Array.isArray(rawContent)) {
    throw invalid(`${loc}.content must be a string or array of content blocks`);
  }
  const texts: string[] = [];
  const trailingImages: MultimodalPart[] = [];
  for (let i = 0; i < rawContent.length; i += 1) {
    const sub = rawContent[i];
    if (!isPlainObject(sub)) {
      throw invalid(`${loc}.content[${i}] must be an object`);
    }
    if (sub.type === "text") {
      if (typeof sub.text !== "string") {
        throw invalid(`${loc}.content[${i}].text must be a string`);
      }
      texts.push(sub.text);
      continue;
    }
    if (sub.type === "image") {
      trailingImages.push(
        convertAnthropicImageBlock(sub, `${loc}.content[${i}]`),
      );
      continue;
    }
    throw invalid(
      `${loc}.content[${i}].type is unsupported inside tool_result: ${String(sub.type ?? "")}`,
    );
  }
  return { text: texts.join("\n"), trailingImages };
}

function mapAnthropicMessages(
  rawMessages: unknown,
  systemPrompt: string | null,
): GatewayMessage[] {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    throw invalid("messages must be a non-empty array");
  }

  const out: GatewayMessage[] = [];
  if (systemPrompt !== null) {
    out.push({ role: "system", content: systemPrompt });
  }

  for (let msgIdx = 0; msgIdx < rawMessages.length; msgIdx += 1) {
    const entry = rawMessages[msgIdx];
    const msgLoc = `messages[${msgIdx}]`;
    if (!isPlainObject(entry)) {
      throw invalid(`${msgLoc} must be an object`);
    }
    const role = typeof entry.role === "string" ? entry.role : "";
    if (role !== "user" && role !== "assistant") {
      throw invalid(
        `${msgLoc}.role must be "user" or "assistant" (got "${role || "empty"}")`,
      );
    }

    if (typeof entry.content === "string") {
      out.push({ role, content: entry.content });
      continue;
    }

    if (!Array.isArray(entry.content) || entry.content.length === 0) {
      throw invalid(
        `${msgLoc}.content must be a string or non-empty array of content blocks`,
      );
    }

    if (role === "user") {
      const toolMessages: GatewayMessage[] = [];
      const userParts: MultimodalPart[] = [];

      for (let bIdx = 0; bIdx < entry.content.length; bIdx += 1) {
        const block = entry.content[bIdx];
        const blockLoc = `${msgLoc}.content[${bIdx}]`;
        if (!isPlainObject(block)) {
          throw invalid(`${blockLoc} must be an object`);
        }
        const blockType = typeof block.type === "string" ? block.type : "";
        if (blockType === "text") {
          if (typeof block.text !== "string") {
            throw invalid(`${blockLoc}.text must be a string`);
          }
          userParts.push({ type: "text", text: block.text });
        } else if (blockType === "image") {
          userParts.push(convertAnthropicImageBlock(block, blockLoc));
        } else if (blockType === "tool_result") {
          const toolUseId =
            typeof block.tool_use_id === "string"
              ? block.tool_use_id.trim()
              : "";
          if (!toolUseId) {
            throw invalid(`${blockLoc}.tool_use_id must be a non-empty string`);
          }
          const { text, trailingImages } = convertToolResultContent(
            block.content,
            blockLoc,
          );
          toolMessages.push({
            role: "tool",
            tool_call_id: toolUseId,
            content: text,
          });
          for (const imgPart of trailingImages) {
            userParts.push(imgPart);
          }
        } else {
          throw invalid(
            `${blockLoc}.type "${blockType || "empty"}" is not valid in a user message`,
          );
        }
      }

      // OpenAI canonical protocol requires tool messages to precede follow-up user content.
      for (const tm of toolMessages) {
        out.push(tm);
      }
      if (userParts.length > 0) {
        const hasMedia = userParts.some((p) => p.type !== "text");
        if (hasMedia) {
          out.push({ role: "user", content: userParts });
        } else {
          const joined = userParts
            .map((p) => (p.type === "text" ? p.text : ""))
            .join("\n");
          out.push({ role: "user", content: joined });
        }
      }
      continue;
    }

    // role === "assistant"
    const textSegments: string[] = [];
    const toolCalls: ToolCall[] = [];
    for (let bIdx = 0; bIdx < entry.content.length; bIdx += 1) {
      const block = entry.content[bIdx];
      const blockLoc = `${msgLoc}.content[${bIdx}]`;
      if (!isPlainObject(block)) {
        throw invalid(`${blockLoc} must be an object`);
      }
      const blockType = typeof block.type === "string" ? block.type : "";
      if (blockType === "text") {
        if (typeof block.text !== "string") {
          throw invalid(`${blockLoc}.text must be a string`);
        }
        textSegments.push(block.text);
      } else if (
        blockType === "thinking" ||
        blockType === "redacted_thinking"
      ) {
        // Prior thinking blocks are intentionally omitted from canonical assistant text.
        continue;
      } else if (blockType === "tool_use") {
        const id = typeof block.id === "string" ? block.id.trim() : "";
        const name = typeof block.name === "string" ? block.name.trim() : "";
        if (!id) {
          throw invalid(`${blockLoc}.id must be a non-empty string`);
        }
        if (!name) {
          throw invalid(`${blockLoc}.name must be a non-empty string`);
        }
        const inputVal = block.input === undefined ? {} : block.input;
        if (!isPlainObject(inputVal)) {
          throw invalid(`${blockLoc}.input must be an object`);
        }
        toolCalls.push({
          id,
          type: "function",
          function: {
            name,
            arguments: JSON.stringify(inputVal),
          },
        });
      } else {
        throw invalid(
          `${blockLoc}.type "${blockType || "empty"}" is not valid in an assistant message`,
        );
      }
    }

    out.push({
      role: "assistant",
      content: textSegments.join(""),
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    });
  }

  return out;
}

function mapAnthropicTools(raw: unknown): ToolSchema[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw invalid("tools must be an array");
  }
  if (raw.length === 0) return undefined;
  if (raw.length > MAX_ANTHROPIC_TOOLS) {
    throw invalid(`tools count cannot exceed ${MAX_ANTHROPIC_TOOLS}`);
  }

  return raw.map((entry, idx) => {
    if (!isPlainObject(entry)) {
      throw invalid(`tools[${idx}] must be an object`);
    }
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (!name || name.length > 128) {
      throw invalid(
        `tools[${idx}].name must be a non-empty string (<= 128 chars)`,
      );
    }
    const description =
      typeof entry.description === "string" ? entry.description : "";
    const schema = entry.input_schema;
    if (!isPlainObject(schema)) {
      throw invalid(`tools[${idx}].input_schema must be an object`);
    }
    return {
      type: "function",
      function: {
        name,
        description,
        parameters: schema,
      },
    };
  });
}

function mapAnthropicToolChoice(raw: unknown): GatewayToolChoice | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) {
    throw invalid("tool_choice must be an object");
  }
  const type =
    typeof raw.type === "string" ? raw.type.trim().toLowerCase() : "";
  switch (type) {
    case "auto":
      return "auto";
    case "any":
      return "required";
    case "none":
      return "none";
    case "tool": {
      const name = typeof raw.name === "string" ? raw.name.trim() : "";
      if (!name) {
        throw invalid(
          'tool_choice.name is required when tool_choice.type is "tool"',
        );
      }
      return { type: "function", function: { name } };
    }
    default:
      throw invalid(
        `tool_choice.type must be "auto", "any", "none", or "tool" (got "${type || "empty"}")`,
      );
  }
}

/**
 * Translate an Anthropic `POST /v1/messages` request payload into AutoCodeFlow's
 * canonical OpenAI-compatible gateway chat request + normalized `reasoningEffort`.
 *
 * Automatically strips incompatible sampling parameters (`temperature`, `top_p`,
 * `top_k`) whenever `thinking` is enabled.
 */
export function translateAnthropicRequest(
  raw: unknown,
): TranslatedAnthropicRequest {
  if (!isPlainObject(raw)) {
    throw invalid("request body must be a JSON object");
  }

  const model = typeof raw.model === "string" ? raw.model.trim() : "";
  if (!model || model.length > 128) {
    throw invalid("model must be a non-empty string (<= 128 chars)");
  }

  const maxTokensRaw = raw.max_tokens;
  if (
    typeof maxTokensRaw !== "number" ||
    !Number.isInteger(maxTokensRaw) ||
    maxTokensRaw < 1
  ) {
    throw invalid("max_tokens must be a positive integer");
  }

  const systemPrompt = normalizeSystemPrompt(raw.system);
  const messages = mapAnthropicMessages(raw.messages, systemPrompt);
  const tools = mapAnthropicTools(raw.tools);
  const toolChoice = mapAnthropicToolChoice(raw.tool_choice);
  const thinking = normalizeAnthropicThinking(raw.thinking);

  const strippedParams: string[] = [];
  let temperature: number | undefined;
  let topP: number | undefined;

  if (raw.temperature !== undefined) {
    if (
      typeof raw.temperature !== "number" ||
      !Number.isFinite(raw.temperature) ||
      raw.temperature < 0 ||
      raw.temperature > 2
    ) {
      throw invalid("temperature must be a finite number in [0, 2]");
    }
    if (thinking.enabled) {
      strippedParams.push("temperature");
    } else {
      temperature = raw.temperature;
    }
  }

  if (raw.top_p !== undefined) {
    if (
      typeof raw.top_p !== "number" ||
      !Number.isFinite(raw.top_p) ||
      raw.top_p < 0 ||
      raw.top_p > 1
    ) {
      throw invalid("top_p must be a finite number in [0, 1]");
    }
    if (thinking.enabled) {
      strippedParams.push("top_p");
    } else {
      topP = raw.top_p;
    }
  }

  if (raw.top_k !== undefined && thinking.enabled) {
    strippedParams.push("top_k");
  }

  let stopSequences: string[] | undefined;
  if (raw.stop_sequences !== undefined) {
    if (
      !Array.isArray(raw.stop_sequences) ||
      !raw.stop_sequences.every((s) => typeof s === "string")
    ) {
      throw invalid("stop_sequences must be an array of strings");
    }
    if (raw.stop_sequences.length > 0) {
      stopSequences = raw.stop_sequences;
    }
  }

  let userId: string | undefined;
  if (isPlainObject(raw.metadata) && typeof raw.metadata.user_id === "string") {
    const trimmedUser = raw.metadata.user_id.trim();
    if (trimmedUser.length > 0) {
      userId = trimmedUser.slice(0, 128);
    }
  }

  const baseReq = buildGatewayChatRequest({
    messages,
    maxTokens: maxTokensRaw,
    tools,
    toolChoice,
    temperature,
    topP,
  });

  const request: CanonicalAnthropicChatRequest = {
    ...baseReq,
    ...(thinking.reasoningEffort
      ? { reasoningEffort: thinking.reasoningEffort }
      : {}),
    ...(stopSequences ? { stopSequences } : {}),
  };

  return {
    request,
    model,
    stream: raw.stream === true,
    thinkingEnabled: thinking.enabled,
    ...(thinking.budgetTokens !== undefined
      ? { thinkingBudgetTokens: thinking.budgetTokens }
      : {}),
    ...(thinking.reasoningEffort
      ? { reasoningEffort: thinking.reasoningEffort }
      : {}),
    strippedParams,
    ...(userId ? { userId } : {}),
  };
}

/** Map canonical completion finish metadata into Anthropic `stop_reason`. */
export function mapCanonicalStopReason(opts: {
  toolCalls?: ToolCall[];
  finishReason?: string;
  completionTokens?: number;
  maxTokens?: number;
}): AnthropicStopReason {
  if (opts.toolCalls && opts.toolCalls.length > 0) {
    return "tool_use";
  }
  const normalized = (opts.finishReason ?? "").trim().toLowerCase();
  if (normalized === "tool_calls" || normalized === "tool_use") {
    return "tool_use";
  }
  if (normalized === "length" || normalized === "max_tokens") {
    return "max_tokens";
  }
  if (normalized === "stop_sequence") {
    return "stop_sequence";
  }
  if (
    typeof opts.maxTokens === "number" &&
    opts.maxTokens > 0 &&
    typeof opts.completionTokens === "number" &&
    opts.completionTokens >= opts.maxTokens
  ) {
    return "max_tokens";
  }
  return "end_turn";
}

function safeParseToolArguments(rawArgs: string): Record<string, unknown> {
  const trimmed = (rawArgs ?? "").trim();
  if (!trimmed) return {};
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isPlainObject(parsed)) {
      return parsed;
    }
    return { value: parsed };
  } catch {
    return { _raw: rawArgs };
  }
}

function buildAnthropicUsage(usage: {
  tokensIn?: number;
  tokensOut?: number;
  cachedTokens?: number;
  cacheCreationTokens?: number;
}): AnthropicUsage {
  const toNonNegInt = (v: number | undefined): number =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;

  const inputTokens = toNonNegInt(usage.tokensIn);
  const outputTokens = toNonNegInt(usage.tokensOut);
  const cacheRead = toNonNegInt(usage.cachedTokens);
  const cacheCreation = toNonNegInt(usage.cacheCreationTokens);

  return {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    ...(cacheRead > 0 ? { cache_read_input_tokens: cacheRead } : {}),
    ...(cacheCreation > 0
      ? { cache_creation_input_tokens: cacheCreation }
      : {}),
  };
}

/** Build a non-streaming Anthropic `message` JSON response from canonical output. */
export function buildAnthropicMessageResponse(
  input: CanonicalCompletionOutput,
): AnthropicMessageResponse {
  const content: AnthropicResponseContentBlock[] = [];

  if (typeof input.reasoning === "string" && input.reasoning.length > 0) {
    content.push({
      type: "thinking",
      thinking: input.reasoning,
    });
  }

  const hasToolCalls =
    Array.isArray(input.toolCalls) && input.toolCalls.length > 0;
  if (input.content.length > 0 || (!hasToolCalls && content.length === 0)) {
    content.push({
      type: "text",
      text: input.content,
    });
  }

  if (hasToolCalls && input.toolCalls) {
    for (const tc of input.toolCalls) {
      content.push({
        type: "tool_use",
        id: tc.id && tc.id.trim().length > 0 ? tc.id : anthropicToolUseId(),
        name: tc.function.name,
        input: safeParseToolArguments(tc.function.arguments),
      });
    }
  }

  const stopReason = mapCanonicalStopReason({
    toolCalls: input.toolCalls,
    finishReason: input.finishReason,
    completionTokens: input.usage.tokensOut,
    maxTokens: input.maxTokens,
  });

  const id =
    typeof input.id === "string" && input.id.startsWith("msg_")
      ? input.id
      : anthropicMessageId();

  return {
    id,
    type: "message",
    role: "assistant",
    model: input.model,
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: buildAnthropicUsage(input.usage),
  };
}

/** Build an Anthropic-shaped error JSON payload. */
export function buildAnthropicErrorBody(
  type: AnthropicErrorType,
  message: string,
): AnthropicErrorResponse {
  return {
    type: "error",
    error: {
      type,
      message,
    },
  };
}

/** Serialize an Anthropic SSE frame into wire text (`event: ...\ndata: ...\n\n`). */
export function formatAnthropicSseFrame(frame: AnthropicSseFrame): string {
  return `event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`;
}

interface ActiveToolStreamBlock {
  blockIndex: number;
  id: string;
  name: string;
  closed: boolean;
}

/**
 * Stateful encoder converting incremental canonical stream deltas (reasoning,
 * text, tool_calls) into spec-compliant Anthropic SSE frames:
 * `message_start` -> `content_block_start` / `content_block_delta` /
 * `content_block_stop` -> `message_delta` -> `message_stop`.
 */
export class AnthropicSseStreamEncoder {
  readonly id: string;
  private model: string;
  private started = false;
  private finished = false;
  private nextBlockIndex = 0;

  private activeScalarBlock: {
    type: "thinking" | "text";
    index: number;
  } | null = null;
  private readonly toolBlocks = new Map<number, ActiveToolStreamBlock>();

  constructor(opts: { id?: string; model: string }) {
    this.id =
      opts.id && opts.id.startsWith("msg_") ? opts.id : anthropicMessageId();
    this.model = opts.model;
  }

  setModel(model: string): void {
    if (model && model.trim().length > 0) {
      this.model = model;
    }
  }

  /** Emit the initial `message_start` frame (idempotent). */
  start(usage?: {
    tokensIn?: number;
    cachedTokens?: number;
    cacheCreationTokens?: number;
  }): AnthropicSseFrame[] {
    if (this.started) return [];
    this.started = true;
    const initialUsage = buildAnthropicUsage({
      tokensIn: usage?.tokensIn ?? 0,
      tokensOut: 0,
      cachedTokens: usage?.cachedTokens,
      cacheCreationTokens: usage?.cacheCreationTokens,
    });
    return [
      {
        event: "message_start",
        data: {
          type: "message_start",
          message: {
            id: this.id,
            type: "message",
            role: "assistant",
            model: this.model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: initialUsage,
          },
        },
      },
    ];
  }

  /** Emit thinking block frames for a reasoning delta chunk. */
  pushReasoningDelta(thinking: string): AnthropicSseFrame[] {
    if (!thinking || this.finished) return [];
    const frames: AnthropicSseFrame[] = [...this.start()];

    if (this.activeScalarBlock?.type !== "thinking") {
      this.closeActiveScalarBlock(frames);
      const index = this.nextBlockIndex++;
      this.activeScalarBlock = { type: "thinking", index };
      frames.push({
        event: "content_block_start",
        data: {
          type: "content_block_start",
          index,
          content_block: {
            type: "thinking",
            thinking: "",
          },
        },
      });
    }

    frames.push({
      event: "content_block_delta",
      data: {
        type: "content_block_delta",
        index: this.activeScalarBlock.index,
        delta: {
          type: "thinking_delta",
          thinking,
        },
      },
    });
    return frames;
  }

  /** Emit text block frames for an assistant text delta chunk. */
  pushTextDelta(text: string): AnthropicSseFrame[] {
    if (!text || this.finished) return [];
    const frames: AnthropicSseFrame[] = [...this.start()];

    if (this.activeScalarBlock?.type !== "text") {
      this.closeActiveScalarBlock(frames);
      const index = this.nextBlockIndex++;
      this.activeScalarBlock = { type: "text", index };
      frames.push({
        event: "content_block_start",
        data: {
          type: "content_block_start",
          index,
          content_block: {
            type: "text",
            text: "",
          },
        },
      });
    }

    frames.push({
      event: "content_block_delta",
      data: {
        type: "content_block_delta",
        index: this.activeScalarBlock.index,
        delta: {
          type: "text_delta",
          text,
        },
      },
    });
    return frames;
  }

  /** Emit `tool_use` content block start + `input_json_delta` frames. */
  pushToolCallDelta(delta: StreamToolCallDelta): AnthropicSseFrame[] {
    if (this.finished) return [];
    const frames: AnthropicSseFrame[] = [...this.start()];

    let tracked = this.toolBlocks.get(delta.index);
    if (!tracked) {
      this.closeActiveScalarBlock(frames);
      const blockIndex = this.nextBlockIndex++;
      const id =
        delta.id && delta.id.trim().length > 0
          ? delta.id
          : anthropicToolUseId();
      const name =
        delta.name && delta.name.trim().length > 0 ? delta.name : "tool";
      tracked = { blockIndex, id, name, closed: false };
      this.toolBlocks.set(delta.index, tracked);
      frames.push({
        event: "content_block_start",
        data: {
          type: "content_block_start",
          index: blockIndex,
          content_block: {
            type: "tool_use",
            id,
            name,
            input: {},
          },
        },
      });
    }

    if (
      typeof delta.argumentsDelta === "string" &&
      delta.argumentsDelta.length > 0 &&
      !tracked.closed
    ) {
      frames.push({
        event: "content_block_delta",
        data: {
          type: "content_block_delta",
          index: tracked.blockIndex,
          delta: {
            type: "input_json_delta",
            partial_json: delta.argumentsDelta,
          },
        },
      });
    }

    return frames;
  }

  /** Close any open blocks and emit `message_delta` + `message_stop`. */
  finish(
    opts: {
      stopReason?: AnthropicStopReason;
      finishReason?: string;
      toolCalls?: ToolCall[];
      maxTokens?: number;
      usage?: {
        tokensIn?: number;
        tokensOut?: number;
        cachedTokens?: number;
        cacheCreationTokens?: number;
      };
    } = {},
  ): AnthropicSseFrame[] {
    if (this.finished) return [];
    const frames: AnthropicSseFrame[] = [...this.start(opts.usage)];

    this.closeActiveScalarBlock(frames);

    const openTools = Array.from(this.toolBlocks.values())
      .filter((t) => !t.closed)
      .sort((a, b) => a.blockIndex - b.blockIndex);
    for (const toolBlock of openTools) {
      toolBlock.closed = true;
      frames.push({
        event: "content_block_stop",
        data: {
          type: "content_block_stop",
          index: toolBlock.blockIndex,
        },
      });
    }

    const hasStreamedTools = this.toolBlocks.size > 0;
    const stopReason =
      opts.stopReason ??
      mapCanonicalStopReason({
        toolCalls:
          opts.toolCalls && opts.toolCalls.length > 0
            ? opts.toolCalls
            : hasStreamedTools
              ? [
                  {
                    id: "tool",
                    type: "function",
                    function: { name: "tool", arguments: "{}" },
                  },
                ]
              : undefined,
        finishReason: opts.finishReason,
        completionTokens: opts.usage?.tokensOut,
        maxTokens: opts.maxTokens,
      });

    const usageSummary = buildAnthropicUsage(opts.usage ?? {});
    const deltaUsage: Record<string, number> = {
      output_tokens: usageSummary.output_tokens,
    };
    if (usageSummary.input_tokens > 0) {
      deltaUsage.input_tokens = usageSummary.input_tokens;
    }
    if (usageSummary.cache_read_input_tokens !== undefined) {
      deltaUsage.cache_read_input_tokens = usageSummary.cache_read_input_tokens;
    }
    if (usageSummary.cache_creation_input_tokens !== undefined) {
      deltaUsage.cache_creation_input_tokens =
        usageSummary.cache_creation_input_tokens;
    }

    frames.push({
      event: "message_delta",
      data: {
        type: "message_delta",
        delta: {
          stop_reason: stopReason,
          stop_sequence: null,
        },
        usage: deltaUsage,
      },
    });
    frames.push({
      event: "message_stop",
      data: {
        type: "message_stop",
      },
    });

    this.finished = true;
    return frames;
  }

  /** Build an Anthropic SSE `error` frame. */
  error(type: AnthropicErrorType, message: string): AnthropicSseFrame {
    this.finished = true;
    return {
      event: "error",
      data: buildAnthropicErrorBody(type, message) as unknown as Record<
        string,
        unknown
      >,
    };
  }

  private closeActiveScalarBlock(frames: AnthropicSseFrame[]): void {
    if (!this.activeScalarBlock) return;
    frames.push({
      event: "content_block_stop",
      data: {
        type: "content_block_stop",
        index: this.activeScalarBlock.index,
      },
    });
    this.activeScalarBlock = null;
  }
}

/** Convert a materialized Anthropic message response into a full SSE frame sequence. */
export function encodeAnthropicResponseAsSse(
  response: AnthropicMessageResponse,
): AnthropicSseFrame[] {
  const encoder = new AnthropicSseStreamEncoder({
    id: response.id,
    model: response.model,
  });
  const frames: AnthropicSseFrame[] = [
    ...encoder.start({
      tokensIn: response.usage.input_tokens,
      cachedTokens: response.usage.cache_read_input_tokens,
      cacheCreationTokens: response.usage.cache_creation_input_tokens,
    }),
  ];

  let toolIdx = 0;
  for (const block of response.content) {
    if (block.type === "thinking") {
      frames.push(...encoder.pushReasoningDelta(block.thinking));
    } else if (block.type === "text") {
      if (block.text.length > 0) {
        frames.push(...encoder.pushTextDelta(block.text));
      }
    } else if (block.type === "tool_use") {
      frames.push(
        ...encoder.pushToolCallDelta({
          index: toolIdx++,
          id: block.id,
          name: block.name,
          argumentsDelta: JSON.stringify(block.input ?? {}),
        }),
      );
    }
  }

  frames.push(
    ...encoder.finish({
      stopReason: response.stop_reason ?? "end_turn",
      usage: {
        tokensIn: response.usage.input_tokens,
        tokensOut: response.usage.output_tokens,
        cachedTokens: response.usage.cache_read_input_tokens,
        cacheCreationTokens: response.usage.cache_creation_input_tokens,
      },
    }),
  );

  return frames;
}

export { ANTHROPIC_REASONING_EFFORTS };
