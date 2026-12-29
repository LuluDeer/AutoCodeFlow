// ALLOW: Wave 59 A1 Responses 网关治理/流式/脱敏单测集中本文件（非注释行 914 > 900），拆分属后续独立重构任务，先登记行内豁免。
import {
  RequestMethod,
  ValidationPipe,
  type ExecutionContext,
} from "@nestjs/common";
import { randomBytes } from "node:crypto";
import {
  EXCEPTION_FILTERS_METADATA,
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { IS_PUBLIC_KEY } from "../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { SKIP_TIMEOUT_KEY } from "../../../common/decorators/skip-timeout.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { LlmGatewayKeyGuard } from "../llm-gateway-key.guard";
import { LlmGatewayError } from "../llm-gateway.errors";
import {
  ResponsesController,
  ResponsesExceptionFilter,
} from "../responses/responses.controller";
import {
  RESPONSES_MAX_DELTA_CHARS,
  ResponsesRequestDto,
  ResponsesResponseDto,
} from "../responses/responses-protocol.types";

const KEY_ID = 7;
const PRINCIPAL = {
  apiKeyId: KEY_ID,
  userId: 42,
  keyPrefix: "acf_abcdef123456",
  scope: "read_write",
};
const POLICY = {
  apiKeyId: KEY_ID,
  enabled: true,
  allowedModels: [],
  requestsPerMinute: 60,
  maxConcurrentRequests: 2,
  spendCapPeriod: null,
  spendCapMicroUsd: null,
};

function makeRes() {
  const res = {
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    statusCode: 200,
    chunks: [] as string[],
    headersSent: false,
    writableEnded: false,
    setHeader: jest.fn((k: string, v: string) => {
      res.headers[k.toLowerCase()] = v;
    }),
    flushHeaders: jest.fn(() => {
      res.headersSent = true;
    }),
    status: jest.fn((code: number) => {
      res.statusCode = code;
      return res;
    }),
    write: jest.fn((chunk: string) => {
      res.headersSent = true;
      res.chunks.push(chunk);
      return true;
    }),
    end: jest.fn(() => {
      res.headersSent = true;
      res.writableEnded = true;
    }),
    json: jest.fn((body: unknown) => {
      res.headersSent = true;
      res.writableEnded = true;
      res.body = body;
    }),
  };
  return res;
}

function makeMaskingSession(
  opts: { enabled?: boolean; blocked?: boolean } = {},
) {
  const enabled = opts.enabled !== false;
  return {
    enabled,
    policy: {},
    policyFingerprint: "fp",
    ctx: {},
    maskMessages: jest.fn(
      (messages: Array<{ role: string; content: string }>) => {
        if (opts.blocked) {
          return {
            masked: messages,
            stats: { maskedCount: 0 },
            blocked: true,
            blockedReason: "blocked by acf_secret123456 policy",
          };
        }
        return {
          masked: messages.map((m) => ({
            ...m,
            content: m.content.replace(/SECRET/g, "[MASKED]"),
          })),
          stats: { maskedCount: 1 },
          blocked: false,
        };
      },
    ),
    maskText: jest.fn((t: string) => ({ text: t, stats: {} })),
    unmaskText: jest.fn((text: string) =>
      text.replace(/\[MASKED\]/g, "SECRET"),
    ),
    unmaskToolCalls: jest.fn(),
    createStreamingUnmasker: jest.fn(() => ({
      push: jest.fn((chunk: string) => chunk.replace(/\[MASKED\]/g, "SECRET")),
      flush: jest.fn(() => ""),
    })),
    destroy: jest.fn(),
  };
}

function makeHarness(
  opts: {
    policy?: Record<string, unknown> | null;
    maskingSession?: ReturnType<typeof makeMaskingSession> | null;
    chatResult?: Record<string, unknown>;
    streamImpl?: jest.Mock;
    routingResolved?: Record<string, unknown>;
  } = {},
) {
  const ai = {
    chatMultimodal: jest.fn().mockResolvedValue(
      opts.chatResult ?? {
        content: "Hello from model",
        usage: { tokensIn: 10, tokensOut: 5, cachedTokens: 2 },
        model: "gpt-4o-mini",
        provider: "openai",
      },
    ),
    chatMultimodalStream: opts.streamImpl ?? jest.fn(),
  };
  const policies = {
    getPolicy: jest.fn().mockResolvedValue(opts.policy ?? POLICY),
    recordLog: jest.fn().mockResolvedValue(undefined),
    claimConcurrency: jest.fn().mockResolvedValue(true),
    reserveCall: jest.fn().mockResolvedValue(true),
    releaseConcurrency: jest.fn().mockResolvedValue(undefined),
  };
  const routing = {
    resolveSticky: jest.fn().mockResolvedValue(null),
    assessTarget: jest.fn().mockResolvedValue({ eligible: true, reason: null }),
    saveBinding: jest.fn().mockResolvedValue(undefined),
  };
  const routingVariants = {
    resolveRequest: jest.fn().mockResolvedValue(
      opts.routingResolved ?? {
        providerId: "openai",
        model: "gpt-4o-mini",
        aliasKey: "fast",
        routingVariant: null,
        routingReason: "single",
      },
    ),
  };
  const budget = {
    checkCap: jest.fn().mockResolvedValue({
      preauthorized: false,
      estimateMicroUsd: 0,
      callerRef: "",
      pricingMissing: false,
      windowStart: null,
    }),
    estimateCostMicroUsd: jest.fn().mockResolvedValue({
      costMicroUsd: 12,
      pricingVersion: "v1",
      cacheSavingsMicroUsd: 0,
    }),
  };
  const aliases = {
    resolve: jest.fn().mockResolvedValue({
      providerId: "openai",
      model: "gpt-4o-mini",
      aliasKey: null,
    }),
  };
  const maskingService = opts.maskingSession
    ? {
        createRequestSession: jest.fn().mockResolvedValue(opts.maskingSession),
      }
    : undefined;
  const controller = new ResponsesController(
    ai as never,
    maskingService as never,
    aliases as never,
    policies as never,
    budget as never,
    routing as never,
    routingVariants as never,
  );
  return {
    controller,
    ai,
    policies,
    routing,
    routingVariants,
    budget,
    aliases,
    masking: maskingService,
  };
}

function makeReq(overrides: Record<string, unknown> = {}) {
  return {
    headers: {} as Record<string, unknown>,
    gatewayPrincipal: PRINCIPAL,
    ...overrides,
  };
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

describe("ResponsesController /api/v1/responses", () => {
  it("declares @Public(), LlmGatewayKeyGuard, local exception filter, SkipTimeout, WriteGuard(scope=token) and Swagger 200 type", () => {
    const handler = ResponsesController.prototype.createResponse;
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, ResponsesController)).toBe(true);
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      ResponsesController,
    ) as unknown[];
    expect(guards).toContain(LlmGatewayKeyGuard);
    const filters = Reflect.getMetadata(
      EXCEPTION_FILTERS_METADATA,
      ResponsesController,
    ) as unknown[];
    expect(filters).toContain(ResponsesExceptionFilter);
    expect(Reflect.getMetadata(PATH_METADATA, ResponsesController)).toBe(
      "v1/responses",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(SKIP_TIMEOUT_KEY, handler)).toBe(true);
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toMatchObject({
      resource: "llm-gateway",
      scope: "token",
      reason: expect.any(String),
    });
    expect(Reflect.getMetadata(ROLES_KEY, ResponsesController)).toBeUndefined();
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
    expect(Reflect.getMetadata("swagger/apiOperation", handler)).toBeDefined();
    const apiResponse = Reflect.getMetadata(
      "swagger/apiResponse",
      handler,
    ) as Record<string, { type?: unknown }>;
    expect(apiResponse["200"]?.type).toBe(ResponsesResponseDto);
  });

  it("LlmGatewayKeyGuard authenticates Bearer acf_* keys, attaches principal/policy and rejects missing or disabled keys", async () => {
    const req: Record<string, unknown> = {
      headers: { authorization: "Bearer acf_valid_key_123456" },
    };
    const apiKeys = {
      authenticate: jest.fn(async (raw: string) =>
        raw === "acf_valid_key_123456"
          ? {
              apiKey: {
                id: KEY_ID,
                userId: 42,
                keyPrefix: "acf_valid",
                scope: "read_write",
              },
              failure: null,
            }
          : { apiKey: null, failure: "not_found" },
      ),
    };
    const policyService = {
      getPolicy: jest.fn().mockResolvedValue({ ...POLICY }),
    };
    const guard = new LlmGatewayKeyGuard(
      apiKeys as never,
      policyService as never,
    );
    const ctx = {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(req.gatewayPrincipal).toMatchObject({
      apiKeyId: KEY_ID,
      userId: 42,
    });
    expect(req.gatewayPolicy).toMatchObject({ enabled: true });

    const missingReq: Record<string, unknown> = { headers: {} };
    const missingCtx = {
      switchToHttp: () => ({ getRequest: () => missingReq }),
    } as unknown as ExecutionContext;
    await expect(guard.canActivate(missingCtx)).rejects.toMatchObject({
      errorCode: "LLM_GATEWAY_KEY_INVALID",
    });

    const disabledGuard = new LlmGatewayKeyGuard(
      apiKeys as never,
      {
        getPolicy: jest.fn().mockResolvedValue({ ...POLICY, enabled: false }),
      } as never,
    );
    await expect(guardless(disabledGuard)).rejects.toMatchObject({
      errorCode: "LLM_GATEWAY_POLICY_DISABLED",
    });
    async function guardless(g: LlmGatewayKeyGuard) {
      const r: Record<string, unknown> = {
        headers: { authorization: "Bearer acf_valid_key_123456" },
      };
      return g.canActivate({
        switchToHttp: () => ({ getRequest: () => r }),
      } as unknown as ExecutionContext);
    }
  });

  it("ValidationPipe(DTO) forbids unknown / high-risk fields before reaching the handler", async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    });
    const ok = await pipe.transform(
      { model: "fast", input: "hi", stream: true, max_output_tokens: 64 },
      { type: "body", metatype: ResponsesRequestDto },
    );
    expect(ok).toMatchObject({ model: "fast", stream: true });
    await expect(
      pipe.transform(
        { model: "fast", input: "hi", tools: [] },
        { type: "body", metatype: ResponsesRequestDto },
      ),
    ).rejects.toThrow();
  });

  it("non-stream: runs routing/budget/rate governance, forwards folded messages, records ok ledger with cost, returns Responses shape", async () => {
    const { controller, ai, policies, routing, routingVariants, budget } =
      makeHarness();
    const res = makeRes();
    await controller.createResponse(
      {
        model: "fast",
        input: "hello",
        instructions: "be brief",
        max_output_tokens: 64,
        temperature: 0.3,
        top_p: 0.8,
        user: "user-42",
      },
      makeReq() as never,
      res as never,
    );

    expect(routingVariants.resolveRequest).toHaveBeenCalledWith(
      "fast",
      KEY_ID,
      "u:user-42",
      expect.objectContaining({
        maxTokens: 64,
        hasVision: false,
        hasTools: false,
      }),
    );
    expect(routing.resolveSticky).toHaveBeenCalledWith(
      "u:user-42:m:fast",
      KEY_ID,
    );
    expect(routing.assessTarget).toHaveBeenCalledWith(
      "openai",
      "gpt-4o-mini",
      expect.any(Array),
    );
    expect(routing.saveBinding).toHaveBeenCalledWith(
      "u:user-42:m:fast",
      KEY_ID,
      { providerId: "openai", model: "gpt-4o-mini" },
      null,
    );
    expect(budget.checkCap).toHaveBeenCalledWith(KEY_ID, POLICY, {
      model: "openai/gpt-4o-mini",
      maxTokens: 64,
      messages: [
        { role: "system", content: "be brief" },
        { role: "user", content: "hello" },
      ],
    });
    expect(policies.claimConcurrency).toHaveBeenCalledWith(KEY_ID, 2);
    expect(policies.reserveCall).toHaveBeenCalledWith(KEY_ID, 60);
    expect(ai.chatMultimodal).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [
          { role: "system", content: "be brief" },
          { role: "user", content: "hello" },
        ],
        provider: "openai/gpt-4o-mini",
        maxTokens: 64,
        temperature: 0.3,
        topP: 0.8,
      }),
    );
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKeyId: KEY_ID,
        modelRequested: "fast",
        modelResolved: "gpt-4o-mini",
        status: "ok",
        promptTokens: 10,
        completionTokens: 5,
        cachedInputTokens: 2,
        costMicroUsd: 12,
        pricingVersion: "v1",
        providerId: "openai",
        routingVariant: null,
        routingReason: "single",
        decisionTrace: expect.objectContaining({
          protocol: "openai_responses",
        }),
      }),
    );
    expect(policies.releaseConcurrency).toHaveBeenCalledWith(KEY_ID);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      object: "response",
      status: "completed",
      model: "gpt-4o-mini",
      output_text: "Hello from model",
      error: null,
    });
    const body = res.body as Record<string, unknown>;
    expect(body.id).toMatch(/^resp_/);
    expect(body.output).toEqual([
      expect.objectContaining({
        type: "message",
        role: "assistant",
        status: "completed",
        content: [
          { type: "output_text", text: "Hello from model", annotations: [] },
        ],
      }),
    ]);
    expect(body.usage).toEqual({
      input_tokens: 10,
      input_tokens_details: { cached_tokens: 2 },
      output_tokens: 5,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 15,
    });
  });

  it("non-stream: maps messages-array input (developer→system) into gateway messages", async () => {
    const { controller, ai } = makeHarness();
    const res = makeRes();
    await controller.createResponse(
      {
        model: "fast",
        input: [
          { role: "developer", content: "dev rule" },
          { role: "user", content: [{ type: "input_text", text: "hi" }] },
          { role: "assistant", content: "hello" },
        ],
      },
      makeReq() as never,
      res as never,
    );
    const call = ai.chatMultimodal.mock.calls[0][0] as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(call.messages).toEqual([
      { role: "system", content: "dev rule" },
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ]);
  });

  it("rejects unsupported high-risk fields with 400, records error ledger, never calls upstream", async () => {
    const { controller, ai, policies } = makeHarness();
    const res = makeRes();
    await controller.createResponse(
      {
        model: "fast",
        input: "hi",
        tools: [],
        previous_response_id: "resp_old",
      } as never,
      makeReq() as never,
      res as never,
    );
    expect(ai.chatMultimodal).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({
      error: {
        type: "invalid_request_error",
        code: "invalid_request",
      },
    });
    expect(
      (res.body as { error: { message: string } }).error.message,
    ).toContain("tools");
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "error",
        errorCode: "LLM_GATEWAY_REQUEST_INVALID",
      }),
    );
  });

  it("rejects invalid input shapes and out-of-range parameters with 400 before upstream call", async () => {
    const { controller, ai } = makeHarness();
    for (const body of [
      {
        model: "fast",
        input: [{ role: "user", content: [{ type: "input_image" }] }],
      },
      { model: "fast", input: "hi", max_output_tokens: 999999 },
      { model: "fast", input: "hi", stream: "yes" },
      { model: "", input: "hi" },
    ]) {
      const res = makeRes();
      await controller.createResponse(
        body as never,
        makeReq() as never,
        res as never,
      );
      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        error: { type: "invalid_request_error", code: "invalid_request" },
      });
    }
    expect(ai.chatMultimodal).not.toHaveBeenCalled();
  });

  it("model policy denial returns 403 model_not_allowed and logs denied ledger", async () => {
    const { controller, ai, policies } = makeHarness({
      policy: { ...POLICY, allowedModels: ["other-model"] },
    });
    const res = makeRes();
    await controller.createResponse(
      { model: "fast", input: "hi" },
      makeReq() as never,
      res as never,
    );
    expect(ai.chatMultimodal).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(
      new LlmGatewayError("LLM_GATEWAY_MODEL_DENIED").getStatus(),
    );
    expect(res.body).toMatchObject({
      error: { code: "model_not_allowed", type: "invalid_request_error" },
    });
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "denied",
        errorCode: "LLM_GATEWAY_MODEL_DENIED",
        modelResolved: "gpt-4o-mini",
      }),
    );
    expect(policies.releaseConcurrency).not.toHaveBeenCalled();
  });

  it("budget cap rejection returns 429 budget_exceeded and records rate_limited ledger", async () => {
    const { controller, ai, policies, budget } = makeHarness();
    budget.checkCap.mockRejectedValueOnce(
      new LlmGatewayError("LLM_BUDGET_EXCEEDED"),
    );
    const res = makeRes();
    await controller.createResponse(
      { model: "fast", input: "hi" },
      makeReq() as never,
      res as never,
    );
    expect(ai.chatMultimodal).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);
    expect(res.body).toMatchObject({
      error: { code: "budget_exceeded", type: "rate_limit_error" },
    });
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "rate_limited",
        errorCode: "LLM_BUDGET_EXCEEDED",
      }),
    );
    expect(policies.claimConcurrency).not.toHaveBeenCalled();
  });

  it("per-minute rate limit denial returns 429, logs rate_limited and releases held concurrency", async () => {
    const { controller, ai, policies } = makeHarness();
    policies.reserveCall.mockResolvedValueOnce(false);
    const res = makeRes();
    await controller.createResponse(
      { model: "fast", input: "hi" },
      makeReq() as never,
      res as never,
    );
    expect(ai.chatMultimodal).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);
    expect(res.body).toMatchObject({
      error: { code: "rate_limit_exceeded", type: "rate_limit_error" },
    });
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "rate_limited",
        errorCode: "LLM_GATEWAY_RATE_LIMITED",
      }),
    );
    expect(policies.releaseConcurrency).toHaveBeenCalledTimes(1);
  });

  it("masking: outbound messages are masked, response is unmasked, stats recorded in decisionTrace and session destroyed", async () => {
    const masking = makeMaskingSession();
    const { controller, ai, policies } = makeHarness({
      maskingSession: masking,
      chatResult: {
        content: "token [MASKED] end",
        usage: { tokensIn: 3, tokensOut: 3 },
        model: "gpt-4o-mini",
      },
    });
    const res = makeRes();
    await controller.createResponse(
      { model: "fast", input: "my key SECRET" },
      makeReq() as never,
      res as never,
    );
    expect(masking.maskMessages).toHaveBeenCalledWith([
      { role: "user", content: "my key SECRET" },
    ]);
    const call = ai.chatMultimodal.mock.calls[0][0] as {
      messages: Array<{ content: string }>;
    };
    expect(call.messages[0].content).toBe("my key [MASKED]");
    expect((res.body as Record<string, unknown>).output_text).toBe(
      "token SECRET end",
    );
    expect(masking.unmaskText).toHaveBeenCalledWith("token [MASKED] end");
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "ok",
        decisionTrace: expect.objectContaining({
          masking: { maskedCount: 1 },
        }),
      }),
    );
    expect(masking.destroy).toHaveBeenCalled();
  });

  it("masking block returns sanitized 400 and never calls upstream", async () => {
    const masking = makeMaskingSession({ blocked: true });
    const { controller, ai } = makeHarness({ maskingSession: masking });
    const res = makeRes();
    await controller.createResponse(
      { model: "fast", input: "hi" },
      makeReq() as never,
      res as never,
    );
    expect(ai.chatMultimodal).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    const message = (res.body as { error: { message: string } }).error.message;
    expect(message).not.toContain("acf_secret123456");
    expect(masking.destroy).toHaveBeenCalled();
  });

  it("missing principal with governance services wired fails closed with 401", async () => {
    const { controller, ai } = makeHarness();
    const res = makeRes();
    await controller.createResponse(
      { model: "fast", input: "hi" },
      { headers: {} } as never,
      res as never,
    );
    expect(ai.chatMultimodal).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body).toMatchObject({
      error: { code: "invalid_api_key", type: "invalid_request_error" },
    });
  });

  it("returns 503 gateway_unavailable when AiService is not wired", async () => {
    const controller = new ResponsesController();
    const res = makeRes();
    await controller.createResponse(
      { model: "fast", input: "hi" },
      makeReq() as never,
      res as never,
    );
    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject({
      error: { code: "gateway_unavailable", type: "api_error" },
    });
  });

  it("stream: emits standard Responses SSE sequence, unmasked deltas, completed response with usage, and ok ledger", async () => {
    const masking = makeMaskingSession();
    const streamImpl = jest.fn(
      async (
        _req: unknown,
        handlers: {
          onDelta?: (text: string) => void;
        },
      ) => {
        handlers.onDelta?.("Hel[MASKED] ");
        handlers.onDelta?.("lo");
        return {
          content: "Hel[MASKED] lo",
          usage: { tokensIn: 4, tokensOut: 2 },
          model: "gpt-4o-mini",
          provider: "openai",
        };
      },
    );
    const { controller, policies } = makeHarness({
      maskingSession: masking,
      streamImpl,
    });
    const res = makeRes();
    await controller.createResponse(
      { model: "fast", input: "hi", stream: true },
      makeReq() as never,
      res as never,
    );

    expect(res.headers["content-type"]).toBe(
      "text/event-stream; charset=utf-8",
    );
    expect(res.headers["x-accel-buffering"]).toBe("no");
    expect(res.writableEnded).toBe(true);
    const events = parseSse(res.chunks.join(""));
    expect(events.map((e) => e.event)).toEqual([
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
    expect(events.map((e) => e.data.sequence_number)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(events[3].data.delta).toBe("HelSECRET ");
    expect(events[4].data.delta).toBe("lo");
    const completed = events[8].data.response as Record<string, unknown>;
    expect(completed).toMatchObject({
      object: "response",
      status: "completed",
      model: "gpt-4o-mini",
      output_text: "HelSECRET lo",
    });
    expect(completed.usage).toMatchObject({
      input_tokens: 4,
      output_tokens: 2,
      total_tokens: 6,
    });
    expect(res.chunks.join("")).not.toContain("[DONE]");
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "ok",
        promptTokens: 4,
        completionTokens: 2,
        costMicroUsd: 12,
      }),
    );
    expect(policies.releaseConcurrency).toHaveBeenCalledWith(KEY_ID);
    expect(masking.destroy).toHaveBeenCalled();
  });

  it("stream: mid-stream upstream error emits response.failed with whole response and sanitized message; logs error ledger", async () => {
    const streamImpl = jest.fn(
      async (
        _req: unknown,
        handlers: {
          onDelta?: (text: string) => void;
        },
      ) => {
        handlers.onDelta?.("partial");
        throw new Error(
          "boom Authorization: Bearer sk-live-SECRET123456 at /internal/file.ts:12:3",
        );
      },
    );
    const { controller, policies } = makeHarness({ streamImpl });
    const res = makeRes();
    await controller.createResponse(
      { model: "fast", input: "hi", stream: true },
      makeReq() as never,
      res as never,
    );
    const events = parseSse(res.chunks.join(""));
    expect(events[0].event).toBe("response.created");
    expect(events[3]).toMatchObject({
      event: "response.output_text.delta",
      data: { delta: "partial" },
    });
    const last = events[events.length - 1];
    expect(last.event).toBe("response.failed");
    const failed = last.data.response as Record<string, unknown>;
    expect(failed).toMatchObject({
      object: "response",
      status: "failed",
      model: "gpt-4o-mini",
      output: [],
    });
    expect(typeof failed.id).toBe("string");
    expect(typeof failed.created_at).toBe("number");
    const error = failed.error as {
      code: string;
      message: string;
      type: string;
    };
    expect(error.code).toBe("upstream_error");
    expect(error.type).toBe("api_error");
    expect(error.message).not.toContain("sk-live-SECRET123456");
    expect(error.message).not.toContain("/internal/file.ts");
    expect(res.writableEnded).toBe(true);
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "error",
        errorCode: "LLM_GATEWAY_UPSTREAM_ERROR",
      }),
    );
    expect(policies.releaseConcurrency).toHaveBeenCalledWith(KEY_ID);
  });

  it("stream: oversized delta is fail-closed with response.failed(stream_output_limit_exceeded) and never echoes the chunk", async () => {
    const huge = randomBytes(RESPONSES_MAX_DELTA_CHARS).toString("hex");
    const streamImpl = jest.fn(
      async (
        _req: unknown,
        handlers: {
          onDelta?: (text: string) => void;
        },
      ) => {
        handlers.onDelta?.(huge);
        return {
          content: huge,
          usage: { tokensIn: 1, tokensOut: 1 },
          model: "gpt-4o-mini",
        };
      },
    );
    const { controller, policies } = makeHarness({ streamImpl });
    const res = makeRes();
    await controller.createResponse(
      { model: "fast", input: "hi", stream: true },
      makeReq() as never,
      res as never,
    );
    const events = parseSse(res.chunks.join(""));
    const last = events[events.length - 1];
    expect(last.event).toBe("response.failed");
    const failed = last.data.response as {
      status: string;
      error: { code: string };
    };
    expect(failed.status).toBe("failed");
    expect(failed.error.code).toBe("stream_output_limit_exceeded");
    expect(res.chunks.join("")).not.toContain(huge.slice(0, 64));
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "error",
        errorCode: "stream_output_limit_exceeded",
      }),
    );
  });

  it("stream: upstream tool-call delta is rejected as response.failed instead of silently dropped", async () => {
    const streamImpl = jest.fn(
      async (
        _req: unknown,
        handlers: {
          onDelta?: (text: string) => void;
          onToolCallDelta?: (delta: Record<string, unknown>) => void;
        },
      ) => {
        handlers.onDelta?.("ok");
        handlers.onToolCallDelta?.({ index: 0, id: "call_1", name: "f" });
        return {
          content: "ok",
          usage: { tokensIn: 1, tokensOut: 1 },
          model: "gpt-4o-mini",
        };
      },
    );
    const { controller } = makeHarness({ streamImpl });
    const res = makeRes();
    await controller.createResponse(
      { model: "fast", input: "hi", stream: true },
      makeReq() as never,
      res as never,
    );
    const events = parseSse(res.chunks.join(""));
    const last = events[events.length - 1];
    expect(last.event).toBe("response.failed");
    const failed = last.data.response as {
      error: { code: string; message: string };
    };
    expect(failed.error.code).toBe("upstream_error");
    expect(failed.error.message).toContain("工具调用");
    expect(res.chunks.join("")).not.toContain("response.output_text.done");
  });

  it("ResponsesExceptionFilter writes sanitized OpenAI-style error body and ends already-started streams", () => {
    const filter = new ResponsesExceptionFilter();
    const res = makeRes();
    const host = {
      switchToHttp: () => ({ getResponse: () => res }),
    };
    filter.catch(new LlmGatewayError("LLM_GATEWAY_KEY_INVALID"), host as never);
    expect(res.statusCode).toBe(401);
    expect(res.body).toMatchObject({
      error: { code: "invalid_api_key", type: "invalid_request_error" },
    });

    const streamed = makeRes();
    streamed.headersSent = true;
    const streamHost = {
      switchToHttp: () => ({ getResponse: () => streamed }),
    };
    filter.catch(new Error("boom"), streamHost as never);
    expect(streamed.writableEnded).toBe(true);
    expect(streamed.body).toBeUndefined();
  });
});
