import {
  RESPONSES_MAX_DELTA_CHARS,
  RESPONSES_MAX_OUTPUT_TEXT_LENGTH,
  RESPONSES_MAX_SSE_BYTES,
  RESPONSES_MAX_SSE_EVENTS,
  ResponsesStreamBoundError,
  type ResponsesErrorPayload,
  type ResponsesUsage,
} from "./responses-protocol.types";
import {
  buildResponsesMessageItem,
  buildResponsesObject,
  responsesEpoch,
  responsesId,
  responsesMessageId,
} from "./responses-translator.util";

export type ResponsesSseEventName =
  | "response.created"
  | "response.output_item.added"
  | "response.content_part.added"
  | "response.output_text.delta"
  | "response.output_text.done"
  | "response.content_part.done"
  | "response.output_item.done"
  | "response.completed"
  | "response.failed";

export interface ResponsesSseFrame {
  event: ResponsesSseEventName;
  data: Record<string, unknown>;
}

/** 序列化一帧 Responses SSE（`event:` + `data:` 双行，空行分隔）。 */
export function formatResponsesSseFrame(frame: ResponsesSseFrame): string {
  return `event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`;
}

export interface ResponsesSseEncoderOptions {
  id?: string;
  messageId?: string;
  model: string;
  createdAt?: number;
}

/**
 * OpenAI Responses 语义的 SSE 事件编码器（有界）。
 *
 * 事件序列：
 *   `response.created` → `response.output_item.added` → `response.content_part.added`
 *   → 若干 `response.output_text.delta`
 *   → `response.output_text.done` → `response.content_part.done`
 *   → `response.output_item.done` → `response.completed`
 *
 * 失败时以 `response.failed` 收尾（携带完整 response 对象：id / object /
 * created_at / status / model / output / error，以及 sequence_number）。
 *
 * 事件条数、累计字节数、单次增量与累计输出文本均受硬上限约束：越界抛
 * {@link ResponsesStreamBoundError}，由控制器 fail-closed 成 `response.failed`。
 */
export class ResponsesSseEncoder {
  readonly id: string;
  readonly messageId: string;
  readonly createdAt: number;
  private model: string;
  private sequence = 0;
  private eventCount = 0;
  private byteCount = 0;
  private textChars = 0;
  private completed = false;
  private failed = false;

  constructor(opts: ResponsesSseEncoderOptions) {
    this.id = opts.id ?? responsesId();
    this.messageId = opts.messageId ?? responsesMessageId();
    this.createdAt = opts.createdAt ?? responsesEpoch();
    this.model = opts.model;
  }

  /** 当前已分配的下一个序号（供失败兜底帧复用）。 */
  get sequenceNumber(): number {
    return this.sequence;
  }

  setModel(model: string): void {
    if (model) this.model = model;
  }

  start(): ResponsesSseFrame[] {
    return [
      this.frame("response.created", {
        response: buildResponsesObject({
          id: this.id,
          messageId: this.messageId,
          model: this.model,
          createdAt: this.createdAt,
          status: "in_progress",
        }),
      }),
      this.frame("response.output_item.added", {
        output_index: 0,
        item: buildResponsesMessageItem(this.messageId, "", "in_progress"),
      }),
      this.frame("response.content_part.added", {
        item_id: this.messageId,
        output_index: 0,
        content_index: 0,
        part: { type: "output_text", text: "", annotations: [] },
      }),
    ];
  }

  pushTextDelta(delta: string): ResponsesSseFrame[] {
    if (!delta || this.completed || this.failed) return [];
    if (delta.length > RESPONSES_MAX_DELTA_CHARS) {
      throw new ResponsesStreamBoundError(
        `单次文本增量超过上限 ${RESPONSES_MAX_DELTA_CHARS} 字符`,
      );
    }
    this.textChars += delta.length;
    if (this.textChars > RESPONSES_MAX_OUTPUT_TEXT_LENGTH) {
      throw new ResponsesStreamBoundError(
        `输出文本超过上限 ${RESPONSES_MAX_OUTPUT_TEXT_LENGTH} 字符`,
      );
    }
    return [
      this.frame("response.output_text.delta", {
        item_id: this.messageId,
        output_index: 0,
        content_index: 0,
        delta,
        logprobs: [],
      }),
    ];
  }

  finish(opts: { text: string; usage: ResponsesUsage }): ResponsesSseFrame[] {
    if (this.completed || this.failed) return [];
    if (opts.text.length > RESPONSES_MAX_OUTPUT_TEXT_LENGTH) {
      throw new ResponsesStreamBoundError(
        `输出文本超过上限 ${RESPONSES_MAX_OUTPUT_TEXT_LENGTH} 字符`,
      );
    }
    const frames = [
      this.frame("response.output_text.done", {
        item_id: this.messageId,
        output_index: 0,
        content_index: 0,
        text: opts.text,
        logprobs: [],
      }),
      this.frame("response.content_part.done", {
        item_id: this.messageId,
        output_index: 0,
        content_index: 0,
        part: { type: "output_text", text: opts.text, annotations: [] },
      }),
      this.frame("response.output_item.done", {
        output_index: 0,
        item: buildResponsesMessageItem(this.messageId, opts.text, "completed"),
      }),
      this.frame("response.completed", {
        response: buildResponsesObject({
          id: this.id,
          messageId: this.messageId,
          model: this.model,
          createdAt: this.createdAt,
          status: "completed",
          text: opts.text,
          usage: opts.usage,
        }),
      }),
    ];
    this.completed = true;
    return frames;
  }

  fail(error: ResponsesErrorPayload): ResponsesSseFrame[] {
    if (this.completed || this.failed) return [];
    const frames = [
      this.frame("response.failed", {
        response: buildResponsesObject({
          id: this.id,
          messageId: this.messageId,
          model: this.model,
          createdAt: this.createdAt,
          status: "failed",
          error,
        }),
      }),
    ];
    this.failed = true;
    return frames;
  }

  private frame(
    event: ResponsesSseEventName,
    payload: Record<string, unknown>,
  ): ResponsesSseFrame {
    this.eventCount += 1;
    if (this.eventCount > RESPONSES_MAX_SSE_EVENTS) {
      throw new ResponsesStreamBoundError(
        `SSE 事件数超过上限 ${RESPONSES_MAX_SSE_EVENTS}`,
      );
    }
    const data: Record<string, unknown> = {
      type: event,
      sequence_number: this.sequence,
      ...payload,
    };
    const frame: ResponsesSseFrame = { event, data };
    const serialized = formatResponsesSseFrame(frame);
    this.byteCount += Buffer.byteLength(serialized, "utf8");
    if (this.byteCount > RESPONSES_MAX_SSE_BYTES) {
      throw new ResponsesStreamBoundError(
        `SSE 累计字节数超过上限 ${RESPONSES_MAX_SSE_BYTES}`,
      );
    }
    this.sequence += 1;
    return frame;
  }
}
