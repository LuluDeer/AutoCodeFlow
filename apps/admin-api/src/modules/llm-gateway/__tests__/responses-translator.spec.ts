import { HttpException, HttpStatus } from "@nestjs/common";
import { LlmGatewayError } from "../llm-gateway.errors";
import {
  RESPONSES_MAX_DELTA_CHARS,
  RESPONSES_MAX_INPUT_ITEMS,
  RESPONSES_MAX_INPUT_TEXT_LENGTH,
  RESPONSES_MAX_OUTPUT_TOKENS,
  RESPONSES_MAX_SSE_EVENTS,
  ResponsesStreamBoundError,
} from "../responses/responses-protocol.types";
import {
  ResponsesSseEncoder,
  formatResponsesSseFrame,
  type ResponsesSseFrame,
} from "../responses/responses-sse.util";
import {
  buildResponsesObject,
  buildResponsesUsage,
  classifyResponsesError,
  normalizeResponsesInput,
  sanitizeResponsesErrorMessage,
  translateResponsesRequest,
} from "../responses/responses-translator.util";
import { LlmStreamDegenerateLoopError } from "../../ai/stream-degenerate-loop.util";

function expectGatewayError(fn: () => unknown): LlmGatewayError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(LlmGatewayError);
    const gwErr = err as LlmGatewayError;
    expect(gwErr.errorCode).toBe("LLM_GATEWAY_REQUEST_INVALID");
    return gwErr;
  }
  throw new Error("expected LlmGatewayError");
}

function parseSse(
  raw: string,
): Array<{ event: string; data: Record<string, unknown> }> {
  return raw
    .split("\n\n")
    .filter((block) => block.trim().length > 0)
    .map((block) => {
      let event = "";
      let dataRaw = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        if (line.startsWith("data:")) dataRaw += line.slice(5).trim();
      }
      return { event, data: JSON.parse(dataRaw) as Record<string, unknown> };
    });
}

describe("Responses /v1/responses translator", () => {
  it("string input becomes a single user message; model trimmed; stream defaults false", () => {
    const translated = translateResponsesRequest({
      model: "  fast  ",
      input: "hello world",
    });
    expect(translated.model).toBe("fast");
    expect(translated.stream).toBe(false);
    expect(translated.messages).toEqual([
      { role: "user", content: "hello world" },
    ]);
    expect(translated.maxTokens).toBeUndefined();
  });

  it("instructions fold into leading system message; developer role maps to system; text parts concatenate", () => {
    const translated = translateResponsesRequest({
      model: "fast",
      instructions: "You are terse.",
      max_output_tokens: 256,
      temperature: 0.2,
      top_p: 0.9,
      user: "user-42",
      input: [
        {
          type: "message",
          role: "developer",
          content: [{ type: "input_text", text: "Dev rule." }],
        },
        {
          role: "user",
          content: [
            { type: "input_text", text: "Hi " },
            { type: "input_text", text: "there" },
          ],
        },
        { role: "assistant", content: "Hello!" },
      ],
    });
    expect(translated.maxTokens).toBe(256);
    expect(translated.temperature).toBe(0.2);
    expect(translated.topP).toBe(0.9);
    expect(translated.userId).toBe("user-42");
    expect(translated.messages).toEqual([
      { role: "system", content: "You are terse." },
      { role: "system", content: "Dev rule." },
      { role: "user", content: "Hi there" },
      { role: "assistant", content: "Hello!" },
    ]);
  });

  it("rejects high-risk unsupported fields instead of silently ignoring them", () => {
    const err = expectGatewayError(() =>
      translateResponsesRequest({
        model: "fast",
        input: "hi",
        tools: [],
        previous_response_id: "resp_123",
        store: true,
      }),
    );
    expect(err.message).toContain("tools");
    expect(err.message).toContain("previous_response_id");
    expect(err.message).toContain("不支持");
  });

  it("rejects unknown fields (no silent drop) and accepts only supported fields", () => {
    const err = expectGatewayError(() =>
      translateResponsesRequest({
        model: "fast",
        input: "hi",
        mystery_field: 1,
      }),
    );
    expect(err.message).toContain("mystery_field");
  });

  it("rejects non-string input, empty input, bad roles and non-text content parts", () => {
    expect(() =>
      translateResponsesRequest({ model: "fast", input: 42 }),
    ).toThrow(LlmGatewayError);
    expect(() =>
      translateResponsesRequest({ model: "fast", input: "" }),
    ).toThrow(LlmGatewayError);
    expect(() =>
      translateResponsesRequest({ model: "fast", input: [] }),
    ).toThrow(LlmGatewayError);
    expect(() =>
      translateResponsesRequest({
        model: "fast",
        input: [{ role: "tool", content: "x" }],
      }),
    ).toThrow(/role 不合法/);
    expect(() =>
      translateResponsesRequest({
        model: "fast",
        input: [
          {
            role: "user",
            content: [{ type: "input_image", image_url: "https://x" }],
          },
        ],
      }),
    ).toThrow(/仅支持文本片段/);
    expect(() =>
      translateResponsesRequest({
        model: "fast",
        input: [{ type: "function_call", name: "f", arguments: "{}" }],
      }),
    ).toThrow(/仅支持 message/);
  });

  it("enforces input length, item-count, and max_output_tokens bounds", () => {
    expect(() =>
      translateResponsesRequest({
        model: "fast",
        input: "x".repeat(RESPONSES_MAX_INPUT_TEXT_LENGTH + 1),
      }),
    ).toThrow(/长度上限/);
    expect(() =>
      translateResponsesRequest({
        model: "fast",
        input: Array.from({ length: RESPONSES_MAX_INPUT_ITEMS + 1 }, () => ({
          role: "user",
          content: "x",
        })),
      }),
    ).toThrow(/条数超过上限/);
    expect(() =>
      translateResponsesRequest({
        model: "fast",
        input: "hi",
        max_output_tokens: RESPONSES_MAX_OUTPUT_TOKENS + 1,
      }),
    ).toThrow(/max_output_tokens/);
    expect(() =>
      translateResponsesRequest({
        model: "fast",
        input: "hi",
        max_output_tokens: 1.5,
      }),
    ).toThrow(/max_output_tokens/);
    expect(() =>
      translateResponsesRequest({ model: "fast", input: "hi", stream: "yes" }),
    ).toThrow(/stream/);
    expect(() =>
      translateResponsesRequest({
        model: "fast",
        input: "hi",
        instructions: "x".repeat(40000),
      }),
    ).toThrow(/instructions/);
  });

  it("enforces request body byte bound (1 MiB)", () => {
    const huge = "x".repeat(600_000);
    expect(() =>
      translateResponsesRequest({
        model: "fast",
        input: [
          { role: "user", content: huge },
          { role: "user", content: huge },
        ],
      }),
    ).toThrow(/请求体超过大小上限/);
  });

  it("normalizeResponsesInput returns GatewayMessage[] with role/content preserved", () => {
    const messages = normalizeResponsesInput("just text");
    expect(messages).toEqual([{ role: "user", content: "just text" }]);
  });

  it("buildResponsesUsage builds nested token details and total", () => {
    const usage = buildResponsesUsage({
      inputTokens: 10,
      outputTokens: 5,
      cachedInputTokens: 2,
      reasoningTokens: 1,
    });
    expect(usage).toEqual({
      input_tokens: 10,
      input_tokens_details: { cached_tokens: 2 },
      output_tokens: 5,
      output_tokens_details: { reasoning_tokens: 1 },
      total_tokens: 15,
    });
  });

  it("buildResponsesObject covers completed / in_progress / failed shapes", () => {
    const completed = buildResponsesObject({
      id: "resp_1",
      messageId: "msg_1",
      model: "gpt-4o-mini",
      createdAt: 1700000000,
      status: "completed",
      text: "hi",
      usage: buildResponsesUsage({ inputTokens: 1, outputTokens: 2 }),
    });
    expect(completed).toMatchObject({
      id: "resp_1",
      object: "response",
      created_at: 1700000000,
      status: "completed",
      model: "gpt-4o-mini",
      output_text: "hi",
      error: null,
    });
    expect(completed.output).toEqual([
      {
        id: "msg_1",
        type: "message",
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: "hi", annotations: [] }],
      },
    ]);

    const inProgress = buildResponsesObject({
      id: "resp_2",
      model: "m",
      createdAt: 1,
      status: "in_progress",
    });
    expect(inProgress).toMatchObject({
      status: "in_progress",
      output: [],
      usage: null,
      error: null,
    });

    const failed = buildResponsesObject({
      id: "resp_3",
      model: "m",
      createdAt: 1,
      status: "failed",
      error: { code: "upstream_error", message: "boom", type: "api_error" },
    });
    expect(failed).toMatchObject({
      id: "resp_3",
      object: "response",
      created_at: 1,
      status: "failed",
      model: "m",
      output: [],
      error: { code: "upstream_error", message: "boom", type: "api_error" },
    });
  });

  it("classifyResponsesError maps gateway / http / degenerate / unknown errors to safe codes", () => {
    const gw = classifyResponsesError(
      new LlmGatewayError("LLM_GATEWAY_MODEL_DENIED", { model: "x" }),
    );
    expect(gw.type).toBe("invalid_request_error");
    expect(gw.code).toBe("model_not_allowed");
    expect(gw.status).toBeGreaterThanOrEqual(400);

    const http = classifyResponsesError(
      new HttpException("too many", HttpStatus.TOO_MANY_REQUESTS),
    );
    expect(http).toMatchObject({
      status: 429,
      type: "rate_limit_error",
      code: "rate_limit_exceeded",
    });

    const loop = classifyResponsesError(
      new LlmStreamDegenerateLoopError({
        reason: "cyclic_repetition",
        channel: "text",
        repeatCount: 4,
        totalCharsObserved: 100,
      }),
    );
    expect(loop).toMatchObject({ status: 502, type: "api_error" });

    const bound = classifyResponsesError(
      new ResponsesStreamBoundError("stream bound"),
    );
    expect(bound).toMatchObject({
      status: 502,
      type: "api_error",
      code: "stream_output_limit_exceeded",
    });

    const unknown = classifyResponsesError(new Error("internal secret leak"));
    expect(unknown).toMatchObject({
      status: 502,
      type: "api_error",
      code: "upstream_error",
    });
  });

  it("sanitizeResponsesErrorMessage redacts acf_ keys, bearer tokens, x-api-key headers and truncates", () => {
    const msg = sanitizeResponsesErrorMessage(
      new Error(
        `failed: Authorization: Bearer sk-live-SECRET1234567890 acf_abcdef123456 x-api-key: abcdef stack\n at /internal/file.ts:1:1 ${"y".repeat(2000)}`,
      ),
      "fallback",
    );
    expect(msg).not.toContain("sk-live-SECRET1234567890");
    expect(msg).not.toContain("acf_abcdef123456");
    expect(msg).not.toContain("abcdef stack");
    expect(msg.length).toBeLessThanOrEqual(500);
    expect(sanitizeResponsesErrorMessage("", "fallback")).toBe("fallback");
  });
});

describe("ResponsesSseEncoder", () => {
  it("emits standard event sequence with monotonically increasing sequence_number", () => {
    const encoder = new ResponsesSseEncoder({
      id: "resp_fixed",
      messageId: "msg_fixed",
      model: "gpt-4o-mini",
      createdAt: 1700000000,
    });
    const frames: ResponsesSseFrame[] = [
      ...encoder.start(),
      ...encoder.pushTextDelta("Hel"),
      ...encoder.pushTextDelta("lo"),
      ...encoder.finish({
        text: "Hello",
        usage: buildResponsesUsage({ inputTokens: 3, outputTokens: 2 }),
      }),
    ];
    expect(frames.map((f) => f.event)).toEqual([
      "response.created",
      "response.output_item.added",
      "response.content_part.added",
      "response.output_text.delta",
      "response.output_text.delta",
      "response.output_text.done",
      "response.content_part.done",
      "response.output_item.done",
      "response.completed",
    ]);
    expect(frames.map((f) => f.data.sequence_number)).toEqual(
      frames.map((_, index) => index),
    );
    expect(frames[3].data).toMatchObject({
      type: "response.output_text.delta",
      item_id: "msg_fixed",
      output_index: 0,
      content_index: 0,
      delta: "Hel",
    });
    const completed = frames[8].data.response as Record<string, unknown>;
    expect(completed).toMatchObject({
      id: "resp_fixed",
      object: "response",
      status: "completed",
      model: "gpt-4o-mini",
      output_text: "Hello",
    });
    expect(completed.usage).toMatchObject({
      input_tokens: 3,
      output_tokens: 2,
      total_tokens: 5,
    });
    const wire = formatResponsesSseFrame(frames[0]);
    expect(wire).toMatch(
      /^event: response\.created\ndata: \{.*"type":"response\.created".*\}\n\n$/s,
    );
    const parsed = parseSse(frames.map(formatResponsesSseFrame).join(""));
    expect(parsed).toHaveLength(9);
    expect(parsed[0].event).toBe("response.created");
  });

  it("response.failed carries a whole response object (id/object/created_at/status/model/output/error)", () => {
    const encoder = new ResponsesSseEncoder({
      id: "resp_fail",
      model: "m",
      createdAt: 1700000001,
    });
    encoder.start();
    encoder.pushTextDelta("partial");
    const frames = encoder.fail({
      code: "upstream_error",
      message: "boom",
      type: "api_error",
    });
    expect(frames).toHaveLength(1);
    expect(frames[0].event).toBe("response.failed");
    expect(typeof frames[0].data.sequence_number).toBe("number");
    expect(frames[0].data.response).toMatchObject({
      id: "resp_fail",
      object: "response",
      created_at: 1700000001,
      status: "failed",
      model: "m",
      output: [],
      error: { code: "upstream_error", message: "boom", type: "api_error" },
    });
    // terminal state: no further frames
    expect(
      encoder.fail({ code: "x", message: "y", type: "api_error" }),
    ).toEqual([]);
    expect(encoder.pushTextDelta("late")).toEqual([]);
  });

  it("bounds delta length, accumulated output text and total event count", () => {
    const encoder = new ResponsesSseEncoder({ model: "m" });
    encoder.start();
    expect(() =>
      encoder.pushTextDelta("x".repeat(RESPONSES_MAX_DELTA_CHARS + 1)),
    ).toThrow(ResponsesStreamBoundError);

    const second = new ResponsesSseEncoder({ model: "m" });
    second.start();
    let thrown: unknown = null;
    try {
      for (let i = 0; i < RESPONSES_MAX_SSE_EVENTS + 10; i += 1) {
        second.pushTextDelta("a");
      }
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ResponsesStreamBoundError);
  });
});
