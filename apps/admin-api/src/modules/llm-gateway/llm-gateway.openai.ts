import { randomUUID } from "node:crypto";
import type { MultimodalMessage, MultimodalPart } from "../ai/ai.service";
import { LlmGatewayError } from "./llm-gateway.errors";

/**
 * W4-1：OpenAI 协议形状的纯转换层（消息映射 / 响应体拼装），零 Nest / DB 依赖。
 *
 * 入参来自 OpenAI 客户端；非法形态在这里抛 `LLM_GATEWAY_REQUEST_INVALID`，
 * 控制器统一落台账。
 */

const OPENAI_ROLES = new Set(["system", "user", "assistant", "tool"]);

/** 生成 OpenAI 风格会话补全 id。 */
export function completionId(): string {
  return `chatcmpl-${randomUUID()}`;
}

/** 当前 epoch 秒（`created` 字段）。 */
export function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

/** 把 OpenAI messages 数组映射为仓内多模态消息；非法形态直接拒绝。 */
export function mapOpenAiMessages(raw: unknown): MultimodalMessage[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
      detail: "messages 为空",
    });
  }
  return raw.map((entry, index) => {
    if (!entry || typeof entry !== "object") {
      throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
        detail: `第 ${index + 1} 条消息形态错误`,
      });
    }
    const msg = entry as Record<string, unknown>;
    const role = typeof msg.role === "string" ? msg.role : "";
    if (!OPENAI_ROLES.has(role)) {
      throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
        detail: `第 ${index + 1} 条消息角色不合法：${role || "空"}`,
      });
    }
    const content = msg.content;
    if (typeof content === "string") {
      return { role: role as MultimodalMessage["role"], content };
    }
    if (Array.isArray(content)) {
      return {
        role: role as MultimodalMessage["role"],
        content: content.map((part, partIndex) =>
          mapPart(part, index + 1, partIndex + 1),
        ),
      };
    }
    throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
      detail: `第 ${index + 1} 条消息 content 形态错误`,
    });
  });
}

function mapPart(
  raw: unknown,
  msgIndex: number,
  partIndex: number,
): MultimodalPart {
  if (!raw || typeof raw !== "object") {
    throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
      detail: `第 ${msgIndex} 条消息第 ${partIndex} 个片段形态错误`,
    });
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
  throw new LlmGatewayError("LLM_GATEWAY_REQUEST_INVALID", {
    detail: `第 ${msgIndex} 条消息第 ${partIndex} 个片段类型不合法`,
  });
}

/** 非流式标准补全体。 */
export function buildCompletionResponse(opts: {
  id: string;
  model: string;
  created: number;
  content: string;
  promptTokens: number;
  completionTokens: number;
}) {
  const total = opts.promptTokens + opts.completionTokens;
  return {
    id: opts.id,
    object: "chat.completion",
    created: opts.created,
    model: opts.model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: opts.content },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: opts.promptTokens,
      completion_tokens: opts.completionTokens,
      total_tokens: total,
    },
  };
}

/** 流式 chunk（delta / finish_reason / usage 可选）。 */
export function buildCompletionChunk(opts: {
  id: string;
  model: string;
  created: number;
  delta?: Record<string, unknown>;
  finishReason?: string | null;
  usage?: { promptTokens: number; completionTokens: number };
}) {
  const chunk: Record<string, unknown> = {
    id: opts.id,
    object: "chat.completion.chunk",
    created: opts.created,
    model: opts.model,
    choices: [
      {
        index: 0,
        delta: opts.delta ?? {},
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
