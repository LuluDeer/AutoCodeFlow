// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1204 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { EventEmitter } from "node:events";
import {
  type ArgumentsHost,
  type ExecutionContext,
  ValidationPipe,
} from "@nestjs/common";
import {
  EXCEPTION_FILTERS_METADATA,
  GUARDS_METADATA,
} from "@nestjs/common/constants";
import type { Response } from "express";
import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { SKIP_TIMEOUT_KEY } from "../../../../common/decorators/skip-timeout.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import type {
  AiService,
  MultimodalRequest,
  MultimodalResponse,
} from "../../../ai/ai.service";
import type { MultimodalStreamHandlers } from "../../../ai/ai-stream.util";
import type { ApiKeysService } from "../../../api-keys/api-keys.service";
import type { LlmGatewayAliasService } from "../../llm-gateway-alias.service";
import type { LlmGatewayBudgetService } from "../../llm-gateway-budget.service";
import {
  LlmGatewayKeyGuard,
  type LlmGatewayPrincipal,
} from "../../llm-gateway-key.guard";
import type { LlmGatewayPolicyService } from "../../llm-gateway-policy.service";
import type { LlmGatewayRoutingService } from "../../llm-gateway-routing.service";
import { LlmGatewayError } from "../../llm-gateway.errors";
import type {
  LlmMaskingService,
  MaskingRequestSession,
} from "../../masking/llm-masking.service";
import {
  AnthropicMessagesController,
  AnthropicMessagesExceptionFilter,
  extractGatewayCredential,
  type AnthropicHttpRequestLike,
} from "../anthropic-messages.controller";
import { AnthropicMessagesRequestDto } from "../anthropic-protocol.types";
import {
  AnthropicSseStreamEncoder,
  buildAnthropicMessageResponse,
  clampReasoningEffort,
  clampThinkingBudgetTokens,
  encodeAnthropicResponseAsSse,
  formatAnthropicSseFrame,
  mapThinkingBudgetToEffort,
  MAX_THINKING_BUDGET_TOKENS,
  MIN_THINKING_BUDGET_TOKENS,
  translateAnthropicRequest,
} from "../anthropic-translator.util";

interface ParsedSseEvent {
  event: string;
  data: Record<string, unknown>;
}

function parseSseWire(raw: string): ParsedSseEvent[] {
  const chunks = raw
    .replace(/\r\n/g, "\n")
    .split("\n\n")
    .filter((b) => b.trim().length > 0);
  return chunks.map((block) => {
    let event = "";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) {
        event = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }
    return {
      event,
      data: JSON.parse(dataLines.join("\n")) as Record<string, unknown>,
    };
  });
}

function createMockResponse() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let jsonBody: unknown = undefined;
  let rawChunks = "";
  let headersSent = false;
  let writableEnded = false;

  const res = {
    get headersSent() {
      return headersSent;
    },
    get writableEnded() {
      return writableEnded;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = String(value);
      return res;
    },
    flushHeaders() {
      headersSent = true;
    },
    json(payload: unknown) {
      headersSent = true;
      writableEnded = true;
      jsonBody = payload;
      return res;
    },
    write(chunk: string) {
      headersSent = true;
      rawChunks += chunk;
      return true;
    },
    end() {
      headersSent = true;
      writableEnded = true;
      return res;
    },
  };

  return {
    res: res as unknown as Response,
    get statusCode() {
      return statusCode;
    },
    get headers() {
      return headers;
    },
    get jsonBody() {
      return jsonBody;
    },
    get rawChunks() {
      return rawChunks;
    },
    get writableEnded() {
      return writableEnded;
    },
  };
}

describe("Anthropic /v1/messages Multi-Protocol Bridge", () => {
  describe("extractGatewayCredential", () => {
    it("extracts Authorization: Bearer credential", () => {
      expect(
        extractGatewayCredential({
          headers: { authorization: "Bearer acf_live_abc123" },
        }),
      ).toBe("acf_live_abc123");
    });

    it("extracts x-api-key credential (case-insensitive)", () => {
      expect(
        extractGatewayCredential({
          headers: { "x-api-key": "acf_anthropic_key_001" },
        }),
      ).toBe("acf_anthropic_key_001");

      expect(
        extractGatewayCredential({
          headers: { "X-Api-Key": "  acf_mixed_case_key  " },
        }),
      ).toBe("acf_mixed_case_key");
    });

    it("prefers Bearer over x-api-key and falls back when Authorization is non-Bearer", () => {
      expect(
        extractGatewayCredential({
          headers: {
            authorization: "Bearer acf_from_bearer",
            "x-api-key": "acf_from_x_api_key",
          },
        }),
      ).toBe("acf_from_bearer");

      expect(
        extractGatewayCredential({
          headers: {
            authorization: "Basic dXNlcjpwYXNz",
            "x-api-key": "acf_fallback_key",
          },
        }),
      ).toBe("acf_fallback_key");
    });

    it("handles array headers and rejects blank / control-char credentials", () => {
      expect(
        extractGatewayCredential({
          headers: { "x-api-key": ["", "acf_array_key"] },
        }),
      ).toBe("acf_array_key");

      expect(
        extractGatewayCredential({
          headers: { "x-api-key": "acf_bad\r\ninjected" },
        }),
      ).toBeNull();

      expect(extractGatewayCredential({ headers: {} })).toBeNull();
      expect(extractGatewayCredential(null)).toBeNull();
    });
  });

  describe("Anthropic request translation & thinking effort clamping", () => {
    it("translates system blocks, text, base64/url images, tool_use, tool_result, tools, and tool_choice", () => {
      const translated = translateAnthropicRequest({
        model: "anthropic/claude-sonnet-4-5",
        max_tokens: 2048,
        temperature: 0.4,
        top_p: 0.9,
        system: [
          { type: "text", text: "You are an engineer." },
          { type: "text", text: "Always verify tests." },
        ],
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Inspect this screenshot." },
              {
                type: "image",
                source: {
                  type: "base64",
                  media_type: "image/png",
                  data: "iVBORw0KGgo=",
                },
              },
              {
                type: "image",
                source: {
                  type: "url",
                  url: "https://example.com/diagram.webp",
                },
              },
            ],
          },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "internal scratchpad" },
              { type: "text", text: "Calling weather tool." },
              {
                type: "tool_use",
                id: "toolu_01",
                name: "get_weather",
                input: { city: "Shanghai" },
              },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "toolu_01",
                content: [{ type: "text", text: '{"tempC":22}' }],
              },
              { type: "text", text: "Summarize briefly." },
            ],
          },
        ],
        tools: [
          {
            name: "get_weather",
            description: "Fetch city weather",
            input_schema: {
              type: "object",
              properties: { city: { type: "string" } },
              required: ["city"],
            },
          },
        ],
        tool_choice: { type: "tool", name: "get_weather" },
        metadata: { user_id: "user-42" },
      });

      expect(translated.model).toBe("anthropic/claude-sonnet-4-5");
      expect(translated.thinkingEnabled).toBe(false);
      expect(translated.strippedParams).toEqual([]);
      expect(translated.request.temperature).toBe(0.4);
      expect(translated.request.topP).toBe(0.9);
      expect(translated.request.maxTokens).toBe(2048);
      expect(translated.userId).toBe("user-42");

      // System message + user multimodal + assistant tool_calls + tool result + follow-up user
      expect(translated.request.messages).toHaveLength(5);
      expect(translated.request.messages[0]).toEqual({
        role: "system",
        content: "You are an engineer.\n\nAlways verify tests.",
      });
      expect(translated.request.messages[1]).toEqual({
        role: "user",
        content: [
          { type: "text", text: "Inspect this screenshot." },
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,iVBORw0KGgo=" },
          },
          {
            type: "image_url",
            image_url: { url: "https://example.com/diagram.webp" },
          },
        ],
      });
      expect(translated.request.messages[2]).toEqual({
        role: "assistant",
        content: "Calling weather tool.",
        tool_calls: [
          {
            id: "toolu_01",
            type: "function",
            function: {
              name: "get_weather",
              arguments: '{"city":"Shanghai"}',
            },
          },
        ],
      });
      expect(translated.request.messages[3]).toEqual({
        role: "tool",
        tool_call_id: "toolu_01",
        content: '{"tempC":22}',
      });
      expect(translated.request.messages[4]).toEqual({
        role: "user",
        content: "Summarize briefly.",
      });

      expect(translated.request.tools).toEqual([
        {
          type: "function",
          function: {
            name: "get_weather",
            description: "Fetch city weather",
            parameters: {
              type: "object",
              properties: { city: { type: "string" } },
              required: ["city"],
            },
          },
        },
      ]);
      expect(translated.request.toolChoice).toEqual({
        type: "function",
        function: { name: "get_weather" },
      });
    });

    it("maps tool_choice auto / any / none accurately", () => {
      const base = {
        model: "balanced",
        max_tokens: 512,
        messages: [{ role: "user", content: "hi" }],
      };
      expect(
        translateAnthropicRequest({ ...base, tool_choice: { type: "auto" } })
          .request.toolChoice,
      ).toBe("auto");
      expect(
        translateAnthropicRequest({ ...base, tool_choice: { type: "any" } })
          .request.toolChoice,
      ).toBe("required");
      expect(
        translateAnthropicRequest({ ...base, tool_choice: { type: "none" } })
          .request.toolChoice,
      ).toBe("none");
    });

    it("normalizes thinking budget_tokens, clamps boundaries, maps effort tiers, and strips temperature/top_p", () => {
      // Floor & ceiling clamping
      expect(clampThinkingBudgetTokens(256)).toBe(MIN_THINKING_BUDGET_TOKENS);
      expect(clampThinkingBudgetTokens(999_999)).toBe(
        MAX_THINKING_BUDGET_TOKENS,
      );

      // Tier mapping
      expect(mapThinkingBudgetToEffort(1_024)).toBe("low");
      expect(mapThinkingBudgetToEffort(4_096)).toBe("low");
      expect(mapThinkingBudgetToEffort(10_000)).toBe("medium");
      expect(mapThinkingBudgetToEffort(24_000)).toBe("high");
      expect(mapThinkingBudgetToEffort(64_000)).toBe("max");

      // Effort ceiling clamping
      expect(clampReasoningEffort("max", "high")).toBe("high");
      expect(clampReasoningEffort("high", "high")).toBe("high");
      expect(clampReasoningEffort("low", "high")).toBe("low");

      // Auto-strip incompatible temperature / top_p / top_k when thinking enabled
      const translated = translateAnthropicRequest({
        model: "reasoning",
        max_tokens: 8192,
        temperature: 0.7,
        top_p: 0.95,
        top_k: 40,
        thinking: { type: "enabled", budget_tokens: 500_000 },
        messages: [{ role: "user", content: "Prove P != NP" }],
      });

      expect(translated.thinkingEnabled).toBe(true);
      expect(translated.thinkingBudgetTokens).toBe(MAX_THINKING_BUDGET_TOKENS);
      expect(translated.reasoningEffort).toBe("max");
      expect(translated.request.reasoningEffort).toBe("max");
      expect(translated.request.temperature).toBeUndefined();
      expect(translated.request.topP).toBeUndefined();
      expect(translated.strippedParams).toEqual([
        "temperature",
        "top_p",
        "top_k",
      ]);

      // Thinking explicitly disabled preserves temperature/top_p
      const disabled = translateAnthropicRequest({
        model: "balanced",
        max_tokens: 1024,
        temperature: 0.3,
        top_p: 0.8,
        thinking: { type: "disabled" },
        messages: [{ role: "user", content: "Hello" }],
      });
      expect(disabled.thinkingEnabled).toBe(false);
      expect(disabled.reasoningEffort).toBeUndefined();
      expect(disabled.request.temperature).toBe(0.3);
      expect(disabled.request.topP).toBe(0.8);
      expect(disabled.strippedParams).toEqual([]);
    });

    it("rejects malformed Anthropic payloads with LlmGatewayError", () => {
      expect(() =>
        translateAnthropicRequest({
          model: "claude",
          max_tokens: 100,
          messages: [],
        }),
      ).toThrow(LlmGatewayError);

      expect(() =>
        translateAnthropicRequest({
          model: "claude",
          max_tokens: 100,
          messages: [
            {
              role: "user",
              content: [{ type: "tool_use", id: "t1", name: "x", input: {} }],
            },
          ],
        }),
      ).toThrow(LlmGatewayError);

      expect(() =>
        translateAnthropicRequest({
          model: "claude",
          max_tokens: 100,
          thinking: { type: "enabled", budget_tokens: -10 },
          messages: [{ role: "user", content: "hi" }],
        }),
      ).toThrow(LlmGatewayError);
    });
  });

  describe("Anthropic response JSON & SSE framing", () => {
    it("builds Anthropic message JSON with thinking, text, tool_use, stop_reason, and cache usage", () => {
      const response = buildAnthropicMessageResponse({
        model: "claude-sonnet-4-5",
        reasoning: "Checking tool parameters first.",
        content: "I will fetch the forecast.",
        toolCalls: [
          {
            id: "call_wx_1",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"Tokyo"}' },
          },
          {
            id: "call_malformed",
            type: "function",
            function: { name: "fallback_tool", arguments: "{not-json" },
          },
        ],
        usage: {
          tokensIn: 120,
          tokensOut: 45,
          cachedTokens: 80,
          cacheCreationTokens: 20,
        },
      });

      expect(response.id).toMatch(/^msg_[a-f0-9]{24}$/);
      expect(response.type).toBe("message");
      expect(response.role).toBe("assistant");
      expect(response.model).toBe("claude-sonnet-4-5");
      expect(response.stop_reason).toBe("tool_use");
      expect(response.stop_sequence).toBeNull();
      expect(response.usage).toEqual({
        input_tokens: 120,
        output_tokens: 45,
        cache_read_input_tokens: 80,
        cache_creation_input_tokens: 20,
      });
      expect(response.content).toEqual([
        { type: "thinking", thinking: "Checking tool parameters first." },
        { type: "text", text: "I will fetch the forecast." },
        {
          type: "tool_use",
          id: "call_wx_1",
          name: "get_weather",
          input: { city: "Tokyo" },
        },
        {
          type: "tool_use",
          id: "call_malformed",
          name: "fallback_tool",
          input: { _raw: "{not-json" },
        },
      ]);

      // max_tokens stop_reason mapping
      const truncated = buildAnthropicMessageResponse({
        model: "claude-sonnet-4-5",
        content: "partial output",
        finishReason: "length",
        usage: { tokensIn: 10, tokensOut: 100 },
      });
      expect(truncated.stop_reason).toBe("max_tokens");
    });

    it("encodes incremental reasoning, text, and tool_use deltas into ordered Anthropic SSE frames", () => {
      const encoder = new AnthropicSseStreamEncoder({
        id: "msg_teststream00000000000001",
        model: "claude-sonnet-4-5",
      });

      const frames = [
        ...encoder.start({ tokensIn: 50, cachedTokens: 10 }),
        ...encoder.pushReasoningDelta("Step 1. "),
        ...encoder.pushReasoningDelta("Step 2."),
        ...encoder.pushTextDelta("Hello "),
        ...encoder.pushTextDelta("world!"),
        ...encoder.pushToolCallDelta({
          index: 0,
          id: "toolu_abc",
          name: "search_docs",
          argumentsDelta: '{"q":',
        }),
        ...encoder.pushToolCallDelta({
          index: 0,
          argumentsDelta: '"gateway"}',
        }),
        ...encoder.finish({
          usage: { tokensIn: 50, tokensOut: 33, cachedTokens: 10 },
        }),
      ];

      const wire = frames.map(formatAnthropicSseFrame).join("");
      const parsed = parseSseWire(wire);

      expect(parsed.map((f) => f.event)).toEqual([
        "message_start",
        "content_block_start", // index 0: thinking
        "content_block_delta",
        "content_block_delta",
        "content_block_stop", // index 0
        "content_block_start", // index 1: text
        "content_block_delta",
        "content_block_delta",
        "content_block_stop", // index 1
        "content_block_start", // index 2: tool_use
        "content_block_delta",
        "content_block_delta",
        "content_block_stop", // index 2
        "message_delta",
        "message_stop",
      ]);

      expect(parsed[0].data.message).toMatchObject({
        id: "msg_teststream00000000000001",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-5",
      });
      expect(parsed[1].data).toMatchObject({
        index: 0,
        content_block: { type: "thinking", thinking: "" },
      });
      expect(parsed[5].data).toMatchObject({
        index: 1,
        content_block: { type: "text", text: "" },
      });
      expect(parsed[9].data).toMatchObject({
        index: 2,
        content_block: {
          type: "tool_use",
          id: "toolu_abc",
          name: "search_docs",
          input: {},
        },
      });
      expect(parsed[10].data).toMatchObject({
        index: 2,
        delta: { type: "input_json_delta", partial_json: '{"q":' },
      });
      expect(parsed[13].data).toMatchObject({
        type: "message_delta",
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: {
          output_tokens: 33,
          input_tokens: 50,
          cache_read_input_tokens: 10,
        },
      });
      expect(parsed[14].data).toEqual({ type: "message_stop" });

      // Materialized response round-trip helper produces valid SSE events too
      const materialized = buildAnthropicMessageResponse({
        model: "claude-sonnet-4-5",
        content: "Done",
        usage: { tokensIn: 12, tokensOut: 4 },
      });
      const sseFromMaterialized = encodeAnthropicResponseAsSse(materialized);
      expect(sseFromMaterialized.map((f) => f.event)).toEqual([
        "message_start",
        "content_block_start",
        "content_block_delta",
        "content_block_stop",
        "message_delta",
        "message_stop",
      ]);
    });
  });

  describe("AnthropicMessagesController", () => {
    it("declares @Public(), LlmGatewayKeyGuard, AnthropicMessagesExceptionFilter, SkipTimeout, WriteGuard(scope=token), and NO @Roles", () => {
      const isPublic = Reflect.getMetadata(
        IS_PUBLIC_KEY,
        AnthropicMessagesController,
      );
      expect(isPublic).toBe(true);

      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        AnthropicMessagesController,
      ) as unknown[];
      expect(guards).toContain(LlmGatewayKeyGuard);

      const filters = Reflect.getMetadata(
        EXCEPTION_FILTERS_METADATA,
        AnthropicMessagesController,
      ) as unknown[];
      expect(filters).toContain(AnthropicMessagesExceptionFilter);

      const classRoles = Reflect.getMetadata(
        ROLES_KEY,
        AnthropicMessagesController,
      );
      expect(classRoles).toBeUndefined();

      const handler = AnthropicMessagesController.prototype.createMessage;
      const handlerRoles = Reflect.getMetadata(ROLES_KEY, handler);
      expect(handlerRoles).toBeUndefined();

      const skipTimeout = Reflect.getMetadata(SKIP_TIMEOUT_KEY, handler);
      expect(skipTimeout).toBe(true);

      const classWriteGuard = Reflect.getMetadata(
        WRITE_GUARD_KEY,
        AnthropicMessagesController,
      );
      const handlerWriteGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);
      expect(classWriteGuard).toBeUndefined();
      expect(handlerWriteGuard).toMatchObject({
        resource: "llm-gateway",
        scope: "token",
      });
    });

    it("authenticates x-api-key & Bearer acf_* via LlmGatewayKeyGuard and rejects plain USER JWT with Anthropic error JSON", async () => {
      const mockApiKeys = {
        authenticate: jest.fn(async (raw: string) => {
          if (raw === "acf_valid_x_api_key" || raw === "acf_valid_bearer_key") {
            return {
              apiKey: {
                id: 77,
                userId: 12,
                keyPrefix: raw.slice(0, 12),
                scope: "manage",
              },
              failure: null,
            };
          }
          return { apiKey: null, failure: "not_found" };
        }),
      } as unknown as ApiKeysService;

      const mockPolicies = {
        getPolicy: jest.fn(async () => ({
          apiKeyId: 77,
          enabled: true,
          allowedModels: ["claude-sonnet-4-5"],
          requestsPerMinute: 60,
          maxConcurrentRequests: 4,
          spendCapPeriod: null,
          spendCapMicroUsd: null,
        })),
      } as unknown as LlmGatewayPolicyService;

      const guard = new LlmGatewayKeyGuard(mockApiKeys, mockPolicies);
      const makeCtx = (req: Record<string, unknown>): ExecutionContext =>
        ({
          switchToHttp: () => ({ getRequest: () => req }),
        }) as unknown as ExecutionContext;

      // 1. x-api-key: acf_* succeeds
      const xApiKeyReq: Record<string, unknown> = {
        headers: { "x-api-key": "acf_valid_x_api_key" },
      };
      await expect(guard.canActivate(makeCtx(xApiKeyReq))).resolves.toBe(true);
      expect(xApiKeyReq.gatewayPrincipal).toMatchObject({
        apiKeyId: 77,
        userId: 12,
      });

      // 2. Authorization: Bearer acf_* succeeds
      const bearerReq: Record<string, unknown> = {
        headers: { authorization: "Bearer acf_valid_bearer_key" },
      };
      await expect(guard.canActivate(makeCtx(bearerReq))).resolves.toBe(true);
      expect(bearerReq.gatewayPrincipal).toMatchObject({
        apiKeyId: 77,
        userId: 12,
      });

      // 3. Plain USER JWT is rejected (401 authentication_error in Anthropic JSON)
      const userJwtReq: Record<string, unknown> = {
        headers: {
          authorization:
            "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOjEyLCJyb2xlIjoidXNlciJ9.signature",
        },
      };
      let caughtJwtErr: unknown;
      try {
        await guard.canActivate(makeCtx(userJwtReq));
      } catch (err) {
        caughtJwtErr = err;
      }
      expect(caughtJwtErr).toBeInstanceOf(LlmGatewayError);
      expect((caughtJwtErr as LlmGatewayError).errorCode).toBe(
        "LLM_GATEWAY_KEY_INVALID",
      );

      const filter = new AnthropicMessagesExceptionFilter();
      const filterRes = createMockResponse();
      const host = {
        switchToHttp: () => ({ getResponse: () => filterRes.res }),
      } as unknown as ArgumentsHost;
      filter.catch(caughtJwtErr, host);
      expect(filterRes.statusCode).toBe(401);
      expect(filterRes.jsonBody).toMatchObject({
        type: "error",
        error: {
          type: "authentication_error",
        },
      });
    });

    it("enforces policy (enabled, allowedModels, rate/concurrency), budget pre-check, routing & post-call usage/cost logging", async () => {
      const principal: LlmGatewayPrincipal = {
        apiKeyId: 88,
        userId: 15,
        keyPrefix: "acf_88test",
        scope: "manage",
      };
      const basePolicy = {
        apiKeyId: 88,
        enabled: true,
        allowedModels: ["claude-sonnet-4-5"],
        requestsPerMinute: 30,
        maxConcurrentRequests: 2,
        spendCapPeriod: "month" as const,
        spendCapMicroUsd: 5_000_000,
      };

      const recordLog = jest.fn(async () => undefined);
      const claimConcurrency = jest.fn(async () => true);
      const releaseConcurrency = jest.fn(async () => undefined);
      const reserveCall = jest.fn(async () => true);
      const getPolicy = jest.fn(async () => basePolicy);
      const mockPolicies = {
        getPolicy,
        recordLog,
        claimConcurrency,
        releaseConcurrency,
        reserveCall,
      } as unknown as LlmGatewayPolicyService;

      const checkCap = jest.fn(async () => ({ pricingMissing: false }));
      const estimateCostMicroUsd = jest.fn(async () => ({
        costMicroUsd: 4200,
        cacheSavingsMicroUsd: 300,
        pricingVersion: "v1",
      }));
      const mockBudget = {
        checkCap,
        estimateCostMicroUsd,
      } as unknown as LlmGatewayBudgetService;

      const resolveSticky = jest.fn(async () => null);
      const assessTarget = jest.fn(async () => ({
        eligible: true,
        reason: null,
      }));
      const saveBinding = jest.fn(async () => undefined);
      const mockRouting = {
        resolveSticky,
        assessTarget,
        saveBinding,
      } as unknown as LlmGatewayRoutingService;

      const mockAi = {
        chatMultimodal: jest.fn(async () => ({
          content: "Governed reply",
          model: "claude-sonnet-4-5",
          provider: "anthropic",
          usage: { tokensIn: 100, tokensOut: 40, cachedTokens: 20 },
        })),
      } as unknown as AiService;

      const controller = new AnthropicMessagesController(
        mockAi,
        undefined,
        undefined,
        mockPolicies,
        mockBudget,
        mockRouting,
      );

      // A. Happy path with x-api-key principal records cost/usage & releases concurrency
      const okRes = createMockResponse();
      await controller.createMessage(
        {
          model: "anthropic/claude-sonnet-4-5",
          max_tokens: 1024,
          messages: [{ role: "user", content: "Hello" }],
        } as AnthropicMessagesRequestDto,
        {
          headers: { "x-api-key": "acf_88test_secret" },
          gatewayPrincipal: principal,
          gatewayPolicy: basePolicy as never,
        },
        okRes.res,
      );
      expect(okRes.statusCode).toBe(200);
      expect(checkCap).toHaveBeenCalledTimes(1);
      expect(claimConcurrency).toHaveBeenCalledWith(88, 2);
      expect(reserveCall).toHaveBeenCalledWith(88, 30);
      expect(releaseConcurrency).toHaveBeenCalledWith(88);
      expect(estimateCostMicroUsd).toHaveBeenCalledTimes(1);
      expect(recordLog).toHaveBeenCalledWith(
        expect.objectContaining({
          apiKeyId: 88,
          modelRequested: "anthropic/claude-sonnet-4-5",
          modelResolved: "claude-sonnet-4-5",
          status: "ok",
          promptTokens: 100,
          completionTokens: 40,
          cachedInputTokens: 20,
          costMicroUsd: 4200,
          cacheSavingsMicroUsd: 300,
          pricingVersion: "v1",
        }),
      );

      // B. Disallowed model returns 403 Anthropic permission_error & logs denied
      const deniedRes = createMockResponse();
      await controller.createMessage(
        {
          model: "openai/gpt-4o",
          max_tokens: 512,
          messages: [{ role: "user", content: "Hello" }],
        } as AnthropicMessagesRequestDto,
        {
          headers: { authorization: "Bearer acf_88test_secret" },
          gatewayPrincipal: principal,
          gatewayPolicy: basePolicy as never,
        },
        deniedRes.res,
      );
      expect(deniedRes.statusCode).toBe(403);
      expect(deniedRes.jsonBody).toMatchObject({
        type: "error",
        error: { type: "permission_error" },
      });
      expect(recordLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          apiKeyId: 88,
          status: "denied",
          errorCode: "LLM_GATEWAY_MODEL_DENIED",
        }),
      );

      // C. Disabled policy returns 403 Anthropic permission_error
      const disabledRes = createMockResponse();
      await controller.createMessage(
        {
          model: "anthropic/claude-sonnet-4-5",
          max_tokens: 512,
          messages: [{ role: "user", content: "Hello" }],
        } as AnthropicMessagesRequestDto,
        {
          headers: {},
          gatewayPrincipal: principal,
          gatewayPolicy: { ...basePolicy, enabled: false } as never,
        },
        disabledRes.res,
      );
      expect(disabledRes.statusCode).toBe(403);
      expect(disabledRes.jsonBody).toMatchObject({
        type: "error",
        error: { type: "permission_error" },
      });

      // D. Budget cap exceeded returns 429 Anthropic rate_limit_error & logs rate_limited
      checkCap.mockRejectedValueOnce(
        new LlmGatewayError("LLM_BUDGET_EXCEEDED", { period: "month" }),
      );
      const budgetRes = createMockResponse();
      await controller.createMessage(
        {
          model: "anthropic/claude-sonnet-4-5",
          max_tokens: 512,
          messages: [{ role: "user", content: "Hello" }],
        } as AnthropicMessagesRequestDto,
        {
          headers: {},
          gatewayPrincipal: principal,
          gatewayPolicy: basePolicy as never,
        },
        budgetRes.res,
      );
      expect(budgetRes.statusCode).toBe(429);
      expect(budgetRes.jsonBody).toMatchObject({
        type: "error",
        error: { type: "rate_limit_error" },
      });
      expect(recordLog).toHaveBeenLastCalledWith(
        expect.objectContaining({
          apiKeyId: 88,
          status: "rate_limited",
          errorCode: "LLM_BUDGET_EXCEEDED",
        }),
      );

      // E. Missing gatewayPrincipal when governance services are wired fails closed (401)
      const unauthRes = createMockResponse();
      await controller.createMessage(
        {
          model: "anthropic/claude-sonnet-4-5",
          max_tokens: 512,
          messages: [{ role: "user", content: "Hello" }],
        } as AnthropicMessagesRequestDto,
        { headers: {} } as AnthropicHttpRequestLike,
        unauthRes.res,
      );
      expect(unauthRes.statusCode).toBe(401);
      expect(unauthRes.jsonBody).toMatchObject({
        type: "error",
        error: { type: "authentication_error" },
      });
    });

    it("passes global ValidationPipe with whitelist + forbidNonWhitelisted on valid DTO", async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });

      const validated = await pipe.transform(
        {
          model: "claude-sonnet-4-5",
          max_tokens: 1024,
          system: [{ type: "text", text: "Be concise." }],
          messages: [{ role: "user", content: "Hello" }],
          thinking: { type: "enabled", budget_tokens: 4096 },
          stream: false,
        },
        { type: "body", metatype: AnthropicMessagesRequestDto },
      );

      expect(validated).toBeInstanceOf(AnthropicMessagesRequestDto);
      expect(validated.model).toBe("claude-sonnet-4-5");
      expect(validated.max_tokens).toBe(1024);

      await expect(
        pipe.transform(
          {
            model: "claude-sonnet-4-5",
            max_tokens: 1024,
            messages: [{ role: "user", content: "Hello" }],
            unknown_extra_field: true,
          },
          { type: "body", metatype: AnthropicMessagesRequestDto },
        ),
      ).rejects.toThrow();
    });

    it("handles non-streaming POST /v1/messages with alias resolution + reversible masking", async () => {
      const receivedRequests: MultimodalRequest[] = [];
      const mockAi = {
        chatMultimodal: jest.fn(async (req: MultimodalRequest) => {
          receivedRequests.push(req);
          return {
            content: "Reply for [MASKED_EMAIL_1]",
            model: "claude-sonnet-4-5",
            usage: { tokensIn: 30, tokensOut: 12, cachedTokens: 5 },
          } as MultimodalResponse;
        }),
      } as unknown as AiService;

      const destroy = jest.fn();
      const mockSession = {
        enabled: true,
        maskMessages: jest.fn((msgs) => ({
          blocked: false,
          masked: msgs.map((m: Record<string, unknown>) => ({
            ...m,
            content:
              typeof m.content === "string"
                ? m.content.replace("alice@corp.test", "[MASKED_EMAIL_1]")
                : m.content,
          })),
          stats: { totalReplacements: 1 },
        })),
        unmaskText: jest.fn((text: string) =>
          text.replace("[MASKED_EMAIL_1]", "alice@corp.test"),
        ),
        unmaskToolCalls: jest.fn((tc) => tc),
        destroy,
      } as unknown as MaskingRequestSession;

      const mockMasking = {
        createRequestSession: jest.fn(async () => mockSession),
      } as unknown as LlmMaskingService;

      const mockAliases = {
        resolve: jest.fn(async () => ({
          providerId: "anthropic",
          model: "claude-sonnet-4-5",
          aliasKey: "reasoning",
        })),
      } as unknown as LlmGatewayAliasService;

      const controller = new AnthropicMessagesController(
        mockAi,
        mockMasking,
        mockAliases,
      );
      const mockRes = createMockResponse();

      await controller.createMessage(
        {
          model: "reasoning",
          max_tokens: 4096,
          temperature: 0.9, // stripped because thinking is enabled
          thinking: { type: "enabled", budget_tokens: 64_000 }, // max -> clamped to #high on provider ref
          messages: [{ role: "user", content: "Contact alice@corp.test" }],
        } as AnthropicMessagesRequestDto,
        { headers: {} },
        mockRes.res,
      );

      expect(mockRes.statusCode).toBe(200);
      expect(receivedRequests).toHaveLength(1);
      // Provider ref gets #high (max clamped to provider-ref ceiling)
      expect(receivedRequests[0].provider).toBe(
        "anthropic/claude-sonnet-4-5#high",
      );
      // Outbound message was masked
      expect(receivedRequests[0].messages[0].content).toBe(
        "Contact [MASKED_EMAIL_1]",
      );
      // Temperature was stripped due to thinking enabled
      expect(
        (receivedRequests[0] as unknown as Record<string, unknown>).temperature,
      ).toBeUndefined();

      // Inbound response was unmasked and formatted in Anthropic message shape
      expect(mockRes.jsonBody).toMatchObject({
        type: "message",
        role: "assistant",
        model: "claude-sonnet-4-5",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "Reply for alice@corp.test" }],
        usage: {
          input_tokens: 30,
          output_tokens: 12,
          cache_read_input_tokens: 5,
        },
      });
      expect(destroy).toHaveBeenCalledTimes(1);
    });

    it("streams Anthropic SSE frames for reasoning + text + tool_use deltas", async () => {
      const mockAi = {
        chatMultimodalStream: jest.fn(
          async (
            _req: MultimodalRequest,
            handlers: MultimodalStreamHandlers,
          ) => {
            handlers.onReasoningDelta?.("Thinking...");
            handlers.onDelta?.("Checking ");
            handlers.onDelta?.("status.");
            handlers.onToolCallDelta?.({
              index: 0,
              id: "toolu_status_1",
              name: "get_status",
              argumentsDelta: '{"service":"api"}',
            });
            return {
              content: "Checking status.",
              toolCalls: [
                {
                  id: "toolu_status_1",
                  type: "function",
                  function: {
                    name: "get_status",
                    arguments: '{"service":"api"}',
                  },
                },
              ],
              usage: { tokensIn: 40, tokensOut: 25, cachedTokens: 15 },
              model: "claude-sonnet-4-5",
            } as MultimodalResponse;
          },
        ),
      } as unknown as AiService;

      const controller = new AnthropicMessagesController(mockAi);
      const mockRes = createMockResponse();
      const mockReq = new EventEmitter();

      await controller.createMessage(
        {
          model: "anthropic/claude-sonnet-4-5",
          max_tokens: 1024,
          stream: true,
          messages: [{ role: "user", content: "Check API status" }],
        } as AnthropicMessagesRequestDto,
        mockReq,
        mockRes.res,
      );

      expect(mockRes.headers["content-type"]).toContain("text/event-stream");
      expect(mockRes.writableEnded).toBe(true);

      const events = parseSseWire(mockRes.rawChunks);
      expect(events.map((e) => e.event)).toEqual([
        "message_start",
        "content_block_start", // thinking
        "content_block_delta",
        "content_block_stop",
        "content_block_start", // text
        "content_block_delta",
        "content_block_delta",
        "content_block_stop",
        "content_block_start", // tool_use
        "content_block_delta",
        "content_block_stop",
        "message_delta",
        "message_stop",
      ]);
      expect(events[events.length - 2].data).toMatchObject({
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: {
          output_tokens: 25,
          input_tokens: 40,
          cache_read_input_tokens: 15,
        },
      });
    });

    it("aborts upstream stream early on degenerate loop (single-pass with degenerateLoopGuard=false) and emits sanitized SSE error frame", async () => {
      let abortedDuringStream = false;
      let passedDegenerateLoopGuard: unknown = undefined;
      const mockAi = {
        chatMultimodalStream: jest.fn(
          async (
            _req: MultimodalRequest,
            handlers: MultimodalStreamHandlers,
          ) => {
            passedDegenerateLoopGuard = handlers.degenerateLoopGuard;
            for (let i = 0; i < 20; i += 1) {
              if (handlers.signal?.aborted) {
                abortedDuringStream = true;
                throw handlers.signal.reason ?? new Error("Aborted");
              }
              handlers.onDelta?.("repeating-token-");
            }
            return {
              content: "",
              usage: { tokensIn: 10, tokensOut: 10 },
              model: "claude-sonnet-4-5",
            } as MultimodalResponse;
          },
        ),
      } as unknown as AiService;

      const controller = new AnthropicMessagesController(mockAi);
      const mockRes = createMockResponse();

      await controller.createMessage(
        {
          model: "claude-sonnet-4-5",
          max_tokens: 1024,
          stream: true,
          messages: [{ role: "user", content: "Generate text" }],
        } as AnthropicMessagesRequestDto,
        new EventEmitter(),
        mockRes.res,
      );

      expect(passedDegenerateLoopGuard).toBe(false);
      expect(abortedDuringStream).toBe(true);
      expect(mockRes.writableEnded).toBe(true);
      const events = parseSseWire(mockRes.rawChunks);
      const errorEvent = events[events.length - 1];
      expect(errorEvent.event).toBe("error");
      expect(errorEvent.data).toMatchObject({
        type: "error",
        error: {
          type: "api_error",
        },
      });
      expect(
        String((errorEvent.data.error as Record<string, unknown>).message),
      ).toContain("degenerate loop");
    });

    it("sanitizes leaked secrets in upstream error messages (JSON & SSE) and handles missing AiService", async () => {
      const secretLeak =
        "Upstream failed with Authorization: Bearer sk-ant-secret12345678901234567890 and key=acf_secret_9999999999999999";

      const failingAi = {
        chatMultimodal: jest.fn(async () => {
          throw new Error(secretLeak);
        }),
        chatMultimodalStream: jest.fn(async () => {
          throw new Error(secretLeak);
        }),
      } as unknown as AiService;

      const controller = new AnthropicMessagesController(failingAi);

      // Non-streaming error hygiene
      const jsonRes = createMockResponse();
      await controller.createMessage(
        {
          model: "claude-sonnet-4-5",
          max_tokens: 256,
          messages: [{ role: "user", content: "hi" }],
        } as AnthropicMessagesRequestDto,
        { headers: {} },
        jsonRes.res,
      );
      expect(jsonRes.statusCode).toBe(502);
      const jsonErrMsg = (jsonRes.jsonBody as { error: { message: string } })
        .error.message;
      expect(jsonErrMsg).not.toContain("sk-ant-secret");
      expect(jsonErrMsg).not.toContain("acf_secret_");
      expect(jsonErrMsg).toContain("[REDACTED]");

      // Streaming error hygiene
      const sseRes = createMockResponse();
      await controller.createMessage(
        {
          model: "claude-sonnet-4-5",
          max_tokens: 256,
          stream: true,
          messages: [{ role: "user", content: "hi" }],
        } as AnthropicMessagesRequestDto,
        new EventEmitter(),
        sseRes.res,
      );
      const events = parseSseWire(sseRes.rawChunks);
      const last = events[events.length - 1];
      expect(last.event).toBe("error");
      const sseErrMsg = String(
        (last.data.error as Record<string, unknown>).message,
      );
      expect(sseErrMsg).not.toContain("sk-ant-secret");
      expect(sseErrMsg).not.toContain("acf_secret_");
      expect(sseErrMsg).toContain("[REDACTED]");

      // Missing AiService returns 503 Anthropic error JSON
      const noAiController = new AnthropicMessagesController(undefined);
      const unavailRes = createMockResponse();
      await noAiController.createMessage(
        {
          model: "claude-sonnet-4-5",
          max_tokens: 256,
          messages: [{ role: "user", content: "hi" }],
        } as AnthropicMessagesRequestDto,
        { headers: {} },
        unavailRes.res,
      );
      expect(unavailRes.statusCode).toBe(503);
      expect(unavailRes.jsonBody).toMatchObject({
        type: "error",
        error: { type: "api_error" },
      });
    });
  });
});
