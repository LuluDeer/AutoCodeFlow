import { LlmGatewayController } from "../llm-gateway.controller";
import { LlmGatewayError } from "../llm-gateway.errors";
import { AiEmbeddingsError } from "../../ai/ai-embeddings.collaborator";
import type { AiService, MultimodalRequest } from "../../ai/ai.service";
import type { LlmGatewayKeyPolicy } from "../entities/llm-gateway-key-policy.entity";
import { MaskingSessionContext } from "../masking/masking.types";
import {
  maskMessages,
  StreamingUnmasker,
  unmaskInboundText,
  unmaskToolCalls,
} from "../masking/reversible-masker.util";
import type { LlmMaskingService } from "../masking/llm-masking.service";

jest.mock("axios");

const TOOL_DEF = {
  type: "function",
  function: {
    name: "get_weather",
    description: "Get weather",
    parameters: { type: "object", properties: {} },
  },
};
const TOOL_CALL = {
  id: "call_1",
  type: "function",
  function: { name: "get_weather", arguments: '{"city":"Shenzhen"}' },
};

const KEY_ID = 7;
const PRINCIPAL = { apiKeyId: KEY_ID } as never;

function makeRes() {
  const res = {
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    chunks: [] as string[],
    ended: false,
    setHeader: jest.fn((k: string, v: string) => {
      res.headers[k] = v;
    }),
    flushHeaders: jest.fn(),
    write: jest.fn((chunk: string) => {
      res.chunks.push(chunk);
      return true;
    }),
    end: jest.fn(() => {
      res.ended = true;
    }),
    json: jest.fn((body: unknown) => {
      res.body = body;
    }),
  };
  return res;
}

function makeController(
  opts: {
    policy?: Partial<LlmGatewayKeyPolicy> | null;
    alias?: {
      providerId: string | null;
      model: string;
      aliasKey?: string | null;
    };
    masking?: LlmMaskingService;
  } = {},
) {
  const ai = {
    chatMultimodal: jest.fn(),
    chatMultimodalStream: jest.fn(),
  };
  const policies = {
    getPolicy: jest.fn().mockResolvedValue(opts.policy ?? null),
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
    resolveRequest: jest.fn().mockResolvedValue({
      providerId: opts.alias?.providerId ?? "openai",
      model: opts.alias?.model ?? "gpt-4o-mini",
      aliasKey: opts.alias?.aliasKey ?? "fast",
      routingVariant: null,
      routingReason: "single",
    }),
  };
  const budget = {
    checkCap: jest.fn().mockResolvedValue({
      preauthorized: false,
      estimateMicroUsd: 0,
      callerRef: "",
      pricingMissing: false,
      windowStart: null,
    }),
    estimateCostMicroUsd: jest
      .fn()
      .mockResolvedValue({ costMicroUsd: 0, pricingVersion: null }),
  };
  const embeddings = {
    createEmbeddings: jest.fn(),
  };
  const aliases = {
    listCatalog: jest.fn().mockResolvedValue([]),
  };
  const controller = new LlmGatewayController(
    ai as unknown as AiService,
    aliases as never,
    policies as never,
    routing as never,
    routingVariants as never,
    budget as never,
    embeddings as never,
    opts.masking,
  );
  return {
    controller,
    ai,
    policies,
    routing,
    routingVariants,
    budget,
    embeddings,
  };
}

async function captureRejection(p: Promise<unknown>): Promise<LlmGatewayError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(LlmGatewayError);
    return err as LlmGatewayError;
  }
  throw new Error("expected rejection");
}

describe("LlmGatewayController.chatCompletions (GW-1 pass-through)", () => {
  it("非流式：透传 tools/tool_choice/response_format/temperature/top_p，回传 tool_calls 与 finish_reason", async () => {
    const { controller, ai, policies } = makeController();
    ai.chatMultimodal.mockResolvedValue({
      content: "",
      toolCalls: [TOOL_CALL],
      usage: { tokensIn: 5, tokensOut: 9 },
      model: "gpt-4o-mini",
    });
    const res = makeRes();
    await controller.chatCompletions(
      { headers: {}, gatewayPrincipal: PRINCIPAL },
      res as never,
      {
        model: "fast",
        messages: [
          { role: "user", content: "天气如何" },
          { role: "assistant", content: null, tool_calls: [TOOL_CALL] },
          { role: "tool", tool_call_id: "call_1", content: "晴" },
        ],
        tools: [TOOL_DEF],
        tool_choice: "required",
        response_format: { type: "json_object" },
        temperature: 0.4,
        top_p: 0.9,
        max_tokens: 512,
      } as never,
    );
    const aiReq = ai.chatMultimodal.mock.calls[0][0] as MultimodalRequest & {
      temperature?: number;
      topP?: number;
    };
    expect(aiReq.provider).toBe("openai/gpt-4o-mini");
    expect(aiReq.tools).toEqual([TOOL_DEF]);
    expect(aiReq.toolChoice).toBe("required");
    expect(aiReq.responseFormat).toBe("json_object");
    expect(aiReq.temperature).toBe(0.4);
    expect(aiReq.topP).toBe(0.9);
    expect(aiReq.maxTokens).toBe(512);
    expect(aiReq.messages[1]).toMatchObject({
      role: "assistant",
      tool_calls: [TOOL_CALL],
    });
    expect(aiReq.messages[2]).toMatchObject({
      role: "tool",
      tool_call_id: "call_1",
    });

    const body = res.body as {
      choices: Array<{
        message: Record<string, unknown>;
        finish_reason: string;
      }>;
    };
    expect(body.choices[0].message.tool_calls).toEqual([TOOL_CALL]);
    expect(body.choices[0].finish_reason).toBe("tool_calls");
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "ok",
        promptTokens: 5,
        completionTokens: 9,
      }),
    );
  });

  it("流式：delta.tool_calls 直出 + finish_reason=tool_calls + [DONE]", async () => {
    const { controller, ai } = makeController();
    ai.chatMultimodalStream.mockImplementation(
      async (
        _req: unknown,
        handlers: {
          onDelta?: (t: string) => void;
          onToolCallDelta?: (d: Record<string, unknown>) => void;
        },
      ) => {
        handlers.onDelta?.("让我查一下");
        handlers.onToolCallDelta?.({
          index: 0,
          id: "call_1",
          name: "get_weather",
          argumentsDelta: '{"city":"SZ"}',
        });
        return {
          content: "让我查一下",
          toolCalls: [TOOL_CALL],
          usage: { tokensIn: 2, tokensOut: 3 },
          model: "gpt-4o-mini",
        };
      },
    );
    const res = makeRes();
    await controller.chatCompletions(
      { headers: {}, gatewayPrincipal: PRINCIPAL },
      res as never,
      {
        model: "fast",
        stream: true,
        messages: [{ role: "user", content: "天气" }],
        tools: [TOOL_DEF],
        tool_choice: { type: "function", function: { name: "get_weather" } },
      } as never,
    );
    const aiReq = ai.chatMultimodalStream.mock.calls[0][0] as MultimodalRequest;
    expect(aiReq.tools).toEqual([TOOL_DEF]);
    expect(aiReq.toolChoice).toEqual({
      type: "function",
      function: { name: "get_weather" },
    });
    const payloads = res.chunks
      .filter((c) => c.startsWith("data: {"))
      .map(
        (c) =>
          JSON.parse(c.replace(/^data: /, "").trim()) as {
            choices: Array<{
              delta: Record<string, unknown>;
              finish_reason: string | null;
            }>;
          },
      );
    const toolChunk = payloads.find((p) => p.choices[0].delta.tool_calls);
    expect(toolChunk?.choices[0].delta.tool_calls).toEqual([
      {
        index: 0,
        id: "call_1",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"SZ"}' },
      },
    ]);
    const final = payloads[payloads.length - 1];
    expect(final.choices[0].finish_reason).toBe("tool_calls");
    expect(res.chunks[res.chunks.length - 1]).toBe("data: [DONE]\n\n");
    expect(res.ended).toBe(true);
  });

  it("tool_choice 缺少 tools 拒绝并记 error 台账", async () => {
    const { controller, policies } = makeController();
    const res = makeRes();
    const err = await captureRejection(
      controller.chatCompletions(
        { headers: {}, gatewayPrincipal: PRINCIPAL },
        res as never,
        {
          model: "fast",
          messages: [{ role: "user", content: "hi" }],
          tool_choice: "auto",
        } as never,
      ),
    );
    expect(err.errorCode).toBe("LLM_GATEWAY_REQUEST_INVALID");
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "error",
        errorCode: "LLM_GATEWAY_REQUEST_INVALID",
      }),
    );
  });
});

describe("LlmGatewayController.createEmbeddings (POST /v1/embeddings)", () => {
  it("成功路径：白名单 / 预算 / 限流 / 台账全链路 + OpenAI 响应体", async () => {
    const { controller, policies, budget, embeddings } = makeController({
      alias: {
        providerId: "openai",
        model: "text-embedding-3-small",
      },
      policy: {
        allowedModels: ["text-embedding-3-small"],
        requestsPerMinute: 30,
        maxConcurrentRequests: 2,
      },
    });
    embeddings.createEmbeddings.mockResolvedValue({
      provider: "openai",
      model: "text-embedding-3-small",
      data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
      usage: { promptTokens: 6, totalTokens: 6 },
    });
    const res = makeRes();
    await controller.createEmbeddings(
      { headers: {}, gatewayPrincipal: PRINCIPAL },
      res as never,
      {
        model: "fast",
        input: "hello world",
        encoding_format: "float",
      } as never,
    );
    expect(budget.checkCap).toHaveBeenCalledWith(
      KEY_ID,
      expect.objectContaining({ allowedModels: ["text-embedding-3-small"] }),
      expect.objectContaining({
        model: "openai/text-embedding-3-small",
        messages: [{ role: "user", content: "hello world" }],
      }),
    );
    expect(policies.claimConcurrency).toHaveBeenCalledWith(KEY_ID, 2);
    expect(policies.reserveCall).toHaveBeenCalledWith(KEY_ID, 30);
    expect(policies.releaseConcurrency).toHaveBeenCalledWith(KEY_ID);
    expect(embeddings.createEmbeddings).toHaveBeenCalledWith({
      providerId: "openai",
      model: "text-embedding-3-small",
      input: "hello world",
      encodingFormat: "float",
      dimensions: undefined,
      user: undefined,
    });
    expect(res.body).toEqual({
      object: "list",
      data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
      model: "text-embedding-3-small",
      usage: { prompt_tokens: 6, total_tokens: 6 },
    });
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "ok",
        promptTokens: 6,
        completionTokens: 0,
      }),
    );
  });

  it("模型不在 Key 白名单：MODEL_DENIED + denied 台账 + 不调用上游", async () => {
    const { controller, policies, embeddings } = makeController({
      policy: { allowedModels: ["other-model"] },
    });
    const res = makeRes();
    const err = await captureRejection(
      controller.createEmbeddings(
        { headers: {}, gatewayPrincipal: PRINCIPAL },
        res as never,
        { model: "fast", input: "hi" } as never,
      ),
    );
    expect(err.errorCode).toBe("LLM_GATEWAY_MODEL_DENIED");
    expect(embeddings.createEmbeddings).not.toHaveBeenCalled();
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "denied",
        errorCode: "LLM_GATEWAY_MODEL_DENIED",
      }),
    );
  });

  it("花费预算超限：LLM_BUDGET_EXCEEDED + rate_limited 台账 + 不调用上游", async () => {
    const { controller, policies, budget, embeddings } = makeController();
    budget.checkCap.mockRejectedValue(
      new LlmGatewayError("LLM_BUDGET_EXCEEDED", {
        period: "day",
        capMicroUsd: 100,
        spendMicroUsd: 100,
        estimateMicroUsd: 5,
        reason: "ledger_exhausted",
      }),
    );
    const res = makeRes();
    const err = await captureRejection(
      controller.createEmbeddings(
        { headers: {}, gatewayPrincipal: PRINCIPAL },
        res as never,
        { model: "fast", input: "hi" } as never,
      ),
    );
    expect(err.errorCode).toBe("LLM_BUDGET_EXCEEDED");
    expect(embeddings.createEmbeddings).not.toHaveBeenCalled();
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "rate_limited",
        errorCode: "LLM_BUDGET_EXCEEDED",
      }),
    );
  });

  it("每分钟限额拒绝：RATE_LIMITED + 释放并发 + rate_limited 台账", async () => {
    const { controller, policies, embeddings, budget } = makeController({
      policy: { requestsPerMinute: 1, maxConcurrentRequests: 1 },
    });
    policies.reserveCall.mockResolvedValue(false);
    const res = makeRes();
    const err = await captureRejection(
      controller.createEmbeddings(
        { headers: {}, gatewayPrincipal: PRINCIPAL },
        res as never,
        { model: "fast", input: "hi" } as never,
      ),
    );
    expect(err.errorCode).toBe("LLM_GATEWAY_RATE_LIMITED");
    expect(embeddings.createEmbeddings).not.toHaveBeenCalled();
    expect(policies.releaseConcurrency).toHaveBeenCalledWith(KEY_ID);
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "rate_limited",
        errorCode: "LLM_GATEWAY_RATE_LIMITED",
      }),
    );
    expect(budget.checkCap).toHaveBeenCalled();
  });

  it("协作者 TARGET_UNKNOWN → 400 LLM_GATEWAY_TARGET_UNKNOWN + error 台账", async () => {
    const { controller, policies, embeddings } = makeController();
    embeddings.createEmbeddings.mockRejectedValue(
      new AiEmbeddingsError("EMBEDDINGS_TARGET_UNKNOWN", "未知 provider「x」", {
        providerId: "x",
        model: "m",
      }),
    );
    const res = makeRes();
    const err = await captureRejection(
      controller.createEmbeddings(
        { headers: {}, gatewayPrincipal: PRINCIPAL },
        res as never,
        { model: "fast", input: "hi" } as never,
      ),
    );
    expect(err.errorCode).toBe("LLM_GATEWAY_TARGET_UNKNOWN");
    expect(err.getStatus()).toBe(400);
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "error",
        errorCode: "LLM_GATEWAY_TARGET_UNKNOWN",
      }),
    );
  });

  it("非法 input 直接 400 REQUEST_INVALID，不调用上游", async () => {
    const { controller, policies, embeddings } = makeController();
    const res = makeRes();
    const err = await captureRejection(
      controller.createEmbeddings(
        { headers: {}, gatewayPrincipal: PRINCIPAL },
        res as never,
        { model: "fast", input: 123 } as never,
      ),
    );
    expect(err.errorCode).toBe("LLM_GATEWAY_REQUEST_INVALID");
    expect(embeddings.createEmbeddings).not.toHaveBeenCalled();
    expect(policies.recordLog).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "error",
        errorCode: "LLM_GATEWAY_REQUEST_INVALID",
      }),
    );
  });

  it("单价缺失时写 x-llm-pricing-missing 响应头", async () => {
    const { controller, budget, embeddings } = makeController();
    budget.checkCap.mockResolvedValue({
      preauthorized: true,
      estimateMicroUsd: 0,
      callerRef: "openai/text-embedding-3-small",
      pricingMissing: true,
      windowStart: null,
    });
    embeddings.createEmbeddings.mockResolvedValue({
      provider: "openai",
      model: "text-embedding-3-small",
      data: [{ object: "embedding", index: 0, embedding: [0.1] }],
      usage: { promptTokens: 1, totalTokens: 1 },
    });
    const res = makeRes();
    await controller.createEmbeddings(
      { headers: {}, gatewayPrincipal: PRINCIPAL },
      res as never,
      { model: "fast", input: "hi" } as never,
    );
    expect(res.headers["x-llm-pricing-missing"]).toBe("1");
  });

  it("PERF-04：请求携带 req.gatewayPolicy（含 null）时直接复用，不重复调用 policies.getPolicy", async () => {
    const { controller, ai, policies, embeddings } = makeController();
    ai.chatMultimodal.mockResolvedValue({
      content: "ok",
      usage: { tokensIn: 1, tokensOut: 1 },
      model: "gpt-4o-mini",
    });
    embeddings.createEmbeddings.mockResolvedValue({
      provider: "openai",
      model: "gpt-4o-mini",
      data: [{ object: "embedding", index: 0, embedding: [0.1] }],
      usage: { promptTokens: 1, totalTokens: 1 },
    });

    await controller.chatCompletions(
      { headers: {}, gatewayPrincipal: PRINCIPAL, gatewayPolicy: null },
      makeRes() as never,
      { model: "fast", messages: [{ role: "user", content: "hi" }] } as never,
    );
    await controller.createEmbeddings(
      {
        headers: {},
        gatewayPrincipal: PRINCIPAL,
        gatewayPolicy: {
          allowedModels: ["gpt-4o-mini"],
          enabled: true,
        } as LlmGatewayKeyPolicy,
      },
      makeRes() as never,
      { model: "fast", input: "hi" } as never,
    );
    await controller.listModels(
      { gatewayPrincipal: PRINCIPAL, gatewayPolicy: null },
      makeRes() as never,
    );

    expect(policies.getPolicy).not.toHaveBeenCalled();
  });

  it("流式 tool_calls 还原：启用 jsonStringEscape，多行 PEM 私钥与引号/反斜杠分片还原后仍构成合法 JSON", async () => {
    const pemKey = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEAlineOne",
      "MIIEowIBAAKCAQEAlineTwo",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n");

    const ctx = new MaskingSessionContext("test-fp");
    const policy = {
      enabled: true,
      mode: "mask" as const,
      categories: {
        secret: "mask" as const,
        email: "off" as const,
        phone: "off" as const,
        cnId: "off" as const,
        bankCard: "off" as const,
        privateIp: "off" as const,
      },
      customGlossary: [],
      allowlistPatterns: [],
      maxReplacementsPerRequest: 200,
    };
    const masking = {
      createRequestSession: jest.fn(async () => ({
        policy,
        policyFingerprint: "test-fp",
        ctx,
        enabled: true,
        maskMessages: (msgs: readonly Record<string, unknown>[]) =>
          maskMessages(msgs as never, policy, ctx),
        maskText: (t: string) => ({
          masked: t,
          stats: {
            totalHits: 0,
            maskedCount: 0,
            warnedCount: 0,
            blockedCount: 0,
            byCategory: {},
          },
          blocked: false,
        }),
        unmaskText: (t: string) => unmaskInboundText(t, ctx),
        unmaskToolCalls: (
          tcs: readonly Record<string, unknown>[] | undefined,
        ) => unmaskToolCalls(tcs as never, ctx),
        createStreamingUnmasker: () => new StreamingUnmasker(ctx),
        destroy: () => ctx.destroy(),
      })),
    } as unknown as LlmMaskingService;

    const { controller, ai } = makeController({ masking });

    ai.chatMultimodalStream.mockImplementation(
      async (
        req: MultimodalRequest,
        cbs: {
          onToolCallDelta?: (d: {
            index: number;
            id?: string;
            name?: string;
            argumentsDelta?: string;
          }) => void;
        },
      ) => {
        // Outbound message must carry placeholder instead of raw PEM
        const userText = String(req.messages[0]?.content ?? "");
        expect(userText).not.toContain("BEGIN RSA PRIVATE KEY");
        const tokenMatch = userText.match(/\[ACF_SECRET_\d+\]/);
        expect(tokenMatch).not.toBeNull();
        const placeholder = tokenMatch![0];

        // Stream tool_call arguments across split chunks around the placeholder
        const rawArgs = JSON.stringify({ key: placeholder, safe: true });
        const splitAt = Math.floor(rawArgs.indexOf(placeholder) + 6);
        cbs.onToolCallDelta?.({
          index: 0,
          id: "call_pem_1",
          name: "deploy_cert",
          argumentsDelta: rawArgs.slice(0, splitAt),
        });
        cbs.onToolCallDelta?.({
          index: 0,
          argumentsDelta: rawArgs.slice(splitAt),
        });

        return {
          content: "",
          toolCalls: [
            {
              id: "call_pem_1",
              type: "function",
              function: { name: "deploy_cert", arguments: rawArgs },
            },
          ],
          usage: { tokensIn: 10, tokensOut: 12 },
          model: "gpt-4o-mini",
        };
      },
    );

    const res = makeRes();
    await controller.chatCompletions(
      { headers: {}, gatewayPrincipal: PRINCIPAL },
      res as never,
      {
        model: "fast",
        stream: true,
        tools: [TOOL_DEF],
        messages: [{ role: "user", content: `Deploy this key:\n${pemKey}` }],
      } as never,
    );

    const argFragments: string[] = [];
    for (const chunk of res.chunks) {
      if (!chunk.startsWith("data: ") || chunk.includes("[DONE]")) continue;
      const frame = JSON.parse(chunk.slice(6)) as {
        choices?: Array<{
          delta?: {
            tool_calls?: Array<{ function?: { arguments?: string } }>;
          };
        }>;
      };
      const deltaArg =
        frame.choices?.[0]?.delta?.tool_calls?.[0]?.function?.arguments;
      if (deltaArg) {
        argFragments.push(deltaArg);
      }
    }

    const reassembledArgs = argFragments.join("");
    const parsedArgs = JSON.parse(reassembledArgs) as {
      key: string;
      safe: boolean;
    };
    expect(parsedArgs.key).toBe(pemKey);
    expect(parsedArgs.safe).toBe(true);
  });
});
