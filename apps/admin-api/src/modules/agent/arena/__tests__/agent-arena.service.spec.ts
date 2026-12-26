import "reflect-metadata";
import {
  BadRequestException,
  NotFoundException,
  RequestMethod,
} from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import type { ConfigService } from "@nestjs/config";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type { MultimodalStreamHandlers } from "../../../ai/ai-stream.util";
import type {
  AiService,
  MultimodalRequest,
  MultimodalResponse,
} from "../../../ai/ai.service";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentStep } from "../../entities/agent-step.entity";
import type { AgentToolCall } from "../../entities/agent-tool-call.entity";
import type { AvailableModelsResponseDto } from "../../model-preference/dto/session-model-preference.dto";
import type { SessionModelPreferenceService } from "../../model-preference/session-model-preference.service";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { AgentArenaController } from "../agent-arena.controller";
import { AgentArenaService } from "../agent-arena.service";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";

const OWNER_USER: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const OTHER_USER: AuthUser = {
  id: 202,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

function makeCatalog(
  overrides: Partial<AvailableModelsResponseDto> = {},
): AvailableModelsResponseDto {
  return {
    restrictedByPolicy: false,
    defaultSelection: {
      alias: "balanced",
      provider: "openai",
      model: "gpt-4o",
    },
    aliases: [
      {
        alias: "fast",
        label: "极速经济",
        description: "fast tier",
        tier: "fast",
        configured: true,
        healthy: true,
        target: {
          provider: "openai",
          providerLabel: "OpenAI",
          model: "gpt-4o-mini",
        },
        capabilities: {
          vision: true,
          tools: true,
          contextWindow: 128000,
          tier: "fast",
        },
      },
      {
        alias: "balanced",
        label: "均衡主力",
        description: "balanced tier",
        tier: "balanced",
        configured: true,
        healthy: true,
        target: {
          provider: "anthropic",
          providerLabel: "Anthropic",
          model: "claude-3-5-sonnet",
        },
        capabilities: {
          vision: true,
          tools: true,
          contextWindow: 200000,
          tier: "balanced",
        },
      },
      {
        alias: "reasoning",
        label: "深度推理",
        description: "reasoning tier",
        tier: "reasoning",
        configured: false,
        healthy: false,
        target: null,
        capabilities: {
          vision: false,
          tools: false,
          contextWindow: null,
          tier: "reasoning",
        },
      },
    ],
    models: [
      {
        provider: "openai",
        providerLabel: "OpenAI",
        model: "gpt-4o-mini",
        label: "OpenAI / gpt-4o-mini",
        healthy: true,
        inCooldown: false,
        isDefault: true,
        capabilities: {
          vision: true,
          tools: true,
          contextWindow: 128000,
          tier: "fast",
        },
      },
      {
        provider: "anthropic",
        providerLabel: "Anthropic",
        model: "claude-3-5-sonnet",
        label: "Anthropic / claude-3-5-sonnet",
        healthy: true,
        inCooldown: false,
        isDefault: false,
        capabilities: {
          vision: true,
          tools: true,
          contextWindow: 200000,
          tier: "balanced",
        },
      },
      {
        provider: "deepseek",
        providerLabel: "DeepSeek",
        model: "deepseek-chat",
        label: "DeepSeek / deepseek-chat",
        healthy: true,
        inCooldown: false,
        isDefault: false,
        capabilities: {
          vision: false,
          tools: true,
          contextWindow: 64000,
          tier: "balanced",
        },
      },
    ],
    ...overrides,
  };
}

function makePriceDataSource(): DataSource {
  const effectiveFrom = new Date("2026-01-01T00:00:00.000Z");
  return {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('"model_prices"')) {
        return [
          {
            provider: "openai",
            model: "gpt-4o-mini",
            inputMicroUsdPer1k: 150,
            outputMicroUsdPer1k: 600,
            effectiveFrom,
          },
          {
            provider: "anthropic",
            model: "claude-3-5-sonnet",
            inputMicroUsdPer1k: 3000,
            outputMicroUsdPer1k: 15000,
            effectiveFrom,
          },
        ];
      }
      return [];
    }),
  } as unknown as DataSource;
}

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: SESSION_ID,
    createdBy: "user:alice",
    assignedToUserId: null,
    kind: "ops_watch",
    status: "completed",
    title: "排查慢查询",
    triggerSource: "user:alice",
    contextJson: { employeeId: "emp-db-01" },
    createdAt: new Date("2026-12-26T10:00:00.000Z"),
    updatedAt: new Date("2026-12-26T10:01:00.000Z"),
    ...overrides,
  } as AgentSession;
}

function makeStep(overrides: Partial<AgentStep>): AgentStep {
  return {
    id: `step-${overrides.seq ?? 1}`,
    sessionId: SESSION_ID,
    seq: 1,
    role: "user",
    content: "检查数据库慢查询日志",
    reasoning: null,
    toolCallsJson: null,
    toolCallId: null,
    tokensIn: 0,
    tokensOut: 0,
    latencyMs: 0,
    provider: null,
    model: null,
    costMicroUsd: null,
    promptVersion: null,
    summary: null,
    clientMessageId: null,
    createdAt: new Date("2026-12-26T10:00:01.000Z"),
    ...overrides,
  };
}

describe("AgentArenaController metadata", () => {
  it("POST /api/agent/arena/compare 声明 @WriteGuard('agent_session', authenticated) 且不与 @Roles 共存", () => {
    const controllerPath = Reflect.getMetadata(
      PATH_METADATA,
      AgentArenaController,
    );
    const handler = AgentArenaController.prototype.compare;
    const handlerPath = Reflect.getMetadata(PATH_METADATA, handler);
    const method = Reflect.getMetadata(METHOD_METADATA, handler);
    const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);
    const classRoles = Reflect.getMetadata(ROLES_KEY, AgentArenaController);
    const handlerRoles = Reflect.getMetadata(ROLES_KEY, handler);

    expect(controllerPath).toBe("agent/arena");
    expect(handlerPath).toBe("compare");
    expect(method).toBe(RequestMethod.POST);
    expect(writeGuard).toEqual({
      resource: "agent_session",
      scope: "authenticated",
    });
    expect(classRoles).toBeUndefined();
    expect(handlerRoles).toBeUndefined();
  });
});

describe("AgentArenaService", () => {
  it("并行对比多路模型：复用可用模型解析、强制禁用工具、采集 TTFT 与估算成本并计算最快/最省标杆", async () => {
    const capturedRequests: Array<
      MultimodalRequest & { temperature?: number }
    > = [];

    const aiService = {
      chatMultimodalStream: jest.fn(
        async (
          req: MultimodalRequest & { temperature?: number },
          handlers: MultimodalStreamHandlers = {},
        ): Promise<MultimodalResponse & { finishReason?: string }> => {
          capturedRequests.push(req);
          const isFast = req.provider === "openai/gpt-4o-mini";
          await new Promise((r) => setTimeout(r, isFast ? 15 : 55));
          handlers.onDelta?.(isFast ? "快回复" : "深度回复");
          await new Promise((r) => setTimeout(r, isFast ? 5 : 20));
          return {
            content: isFast
              ? "建议使用按月 RANGE 分区表。"
              : "建议先做原生分区表，超过单机 IOPS 瓶颈再拆分库。",
            usage: {
              tokensIn: 1000,
              tokensOut: isFast ? 500 : 1000,
            },
            provider: isFast ? "openai" : "anthropic",
            model: isFast ? "gpt-4o-mini" : "claude-3-5-sonnet",
            finishReason: "stop",
          };
        },
      ),
    } as unknown as AiService;

    const modelPreferences = {
      listAvailableModels: jest.fn(async () => makeCatalog()),
    } as unknown as SessionModelPreferenceService;

    const service = new AgentArenaService(
      aiService,
      undefined,
      modelPreferences,
      undefined,
      makePriceDataSource(),
    );

    const res = await service.compare(
      {
        prompt: "对比 PostgreSQL 分区表与分库分表",
        systemPrompt: "请简明回答",
        // 重复的 fast（含大小写）应被去重为 2 路
        modelRefs: ["fast", "FAST", "balanced"],
        temperature: 0.4,
        maxTokens: 1024,
      },
      OWNER_USER,
    );

    expect(res.results).toHaveLength(2);
    expect(res.results.map((r) => r.modelRef)).toEqual(["fast", "balanced"]);

    const [fastRes, balancedRes] = res.results;
    expect(fastRes.status).toBe("ok");
    expect(fastRes.resolvedProvider).toBe("openai");
    expect(fastRes.resolvedModel).toBe("gpt-4o-mini");
    expect(fastRes.promptTokens).toBe(1000);
    expect(fastRes.completionTokens).toBe(500);
    expect(fastRes.estimatedCostMicroUsd).toBe(450); // 1000*150/1000 + 500*600/1000
    expect(fastRes.ttftMs).toBeGreaterThanOrEqual(0);
    expect(fastRes.finishReason).toBe("stop");

    expect(balancedRes.status).toBe("ok");
    expect(balancedRes.resolvedProvider).toBe("anthropic");
    expect(balancedRes.resolvedModel).toBe("claude-3-5-sonnet");
    expect(balancedRes.estimatedCostMicroUsd).toBe(18000); // 3000 + 15000

    expect(res.summary.succeededCount).toBe(2);
    expect(res.summary.failedCount).toBe(0);
    expect(res.summary.fastestModelRef).toBe("fast");
    expect(res.summary.cheapestModelRef).toBe("fast");
    expect(res.summary.sideEffects).toEqual({
      toolsDisabled: true,
      sessionMutated: false,
    });
    expect(res.summary.totalWallMs).toBeGreaterThanOrEqual(0);

    // 验证每路请求强制零副作用隔离
    expect(capturedRequests).toHaveLength(2);
    for (const req of capturedRequests) {
      expect(req.tools).toEqual([]);
      expect(req.toolChoice).toBe("none");
      expect(req.sessionId).toBeNull();
      expect(req.maxTokens).toBe(1024);
      expect(req.temperature).toBe(0.4);
      expect(req.messages).toEqual([
        { role: "system", content: "请简明回答" },
        { role: "user", content: "对比 PostgreSQL 分区表与分库分表" },
      ]);
    }
  });

  it("单路报错与单路超时互不阻塞，且通过 RuntimeSecretScrubber 兜底脱敏正文与错误文案", async () => {
    const leakedApiKey = "sk-proj-arenaSecretToken9876543210abcdef";
    const leakedBearer =
      "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signatureVal123456";

    const aiService = {
      chatMultimodalStream: jest.fn(
        async (
          req: MultimodalRequest,
          handlers: MultimodalStreamHandlers = {},
        ): Promise<MultimodalResponse> => {
          if (req.provider === "openai/gpt-4o-mini") {
            handlers.onDelta?.("输出");
            return {
              content: `诊断结果：发现凭据 ${leakedApiKey} 与头部 ${leakedBearer}`,
              usage: { tokensIn: 100, tokensOut: 40 },
              provider: "openai",
              model: "gpt-4o-mini",
            };
          }
          if (req.provider === "anthropic/claude-3-5-sonnet") {
            throw new Error(`upstream 401 rejected key=${leakedApiKey}`);
          }
          // deepseek 路模拟永久挂起以触发单路超时
          return new Promise<MultimodalResponse>((_resolve, reject) => {
            handlers.signal?.addEventListener("abort", () => {
              const err = new Error("aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
        },
      ),
    } as unknown as AiService;

    const configService = {
      get: jest.fn((key: string) =>
        key === "agent.arena.laneTimeoutMs" ? 120 : undefined,
      ),
    } as unknown as ConfigService;

    const modelPreferences = {
      listAvailableModels: jest.fn(async () => makeCatalog()),
    } as unknown as SessionModelPreferenceService;

    const service = new AgentArenaService(
      aiService,
      undefined,
      modelPreferences,
      undefined,
      undefined,
      configService,
    );

    const res = await service.compare(
      {
        prompt: "检查故障原因",
        modelRefs: [
          "openai/gpt-4o-mini",
          "anthropic/claude-3-5-sonnet",
          "deepseek/deepseek-chat",
        ],
      },
      OWNER_USER,
    );

    expect(res.results).toHaveLength(3);
    const [okLane, errLane, timeoutLane] = res.results;

    expect(okLane.status).toBe("ok");
    expect(okLane.content).not.toContain(leakedApiKey);
    expect(okLane.content).not.toContain("eyJhbGciOiJIUzI1NiIs");
    expect(okLane.content).toContain("[REDACTED]");

    expect(errLane.status).toBe("error");
    expect(errLane.content).toBe("");
    expect(errLane.errorMessage).toBeDefined();
    expect(errLane.errorMessage).not.toContain(leakedApiKey);
    expect(errLane.errorMessage).toContain("[REDACTED]");

    expect(timeoutLane.status).toBe("error");
    expect(timeoutLane.content).toBe("");
    expect(timeoutLane.errorMessage).toContain("超时");

    expect(res.summary.succeededCount).toBe(1);
    expect(res.summary.failedCount).toBe(2);
    expect(res.summary.fastestModelRef).toBe("openai/gpt-4o-mini");
    expect(res.summary.cheapestModelRef).toBeUndefined();
    expect(res.summary.sideEffects).toEqual({
      toolsDisabled: true,
      sessionMutated: false,
    });
  });

  it("modelRefs 去重后不足 2 路或超过 4 路、prompt 空白或参数越界时拒绝请求", async () => {
    const service = new AgentArenaService();

    await expect(
      service.compare(
        { prompt: "   ", modelRefs: ["fast", "balanced"] },
        OWNER_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.compare(
        { prompt: "hi", modelRefs: ["fast", "fast"] },
        OWNER_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.compare(
        {
          prompt: "hi",
          modelRefs: ["a", "b", "c", "d", "e"],
        },
        OWNER_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.compare(
        {
          prompt: "hi",
          modelRefs: ["fast", "balanced"],
          temperature: 2.5,
        },
        OWNER_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.compare(
        {
          prompt: "hi",
          modelRefs: ["fast", "balanced"],
          maxTokens: 9000,
        },
        OWNER_USER,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it("传入 sessionId 时严格校验属主（非属主同形 404 且不触发模型调用）；属主/管理员只读带入脱敏历史上下文且绝不修改原会话", async () => {
    const capturedMessages: MultimodalRequest["messages"][] = [];
    const aiService = {
      chatMultimodal: jest.fn(
        async (req: MultimodalRequest): Promise<MultimodalResponse> => {
          capturedMessages.push(req.messages);
          expect(req.sessionId).toBeNull();
          expect(req.tools).toEqual([]);
          return {
            content: "基于历史上下文的对比建议",
            usage: { tokensIn: 200, tokensOut: 80 },
            provider: "openai",
            model: "gpt-4o-mini",
          };
        },
      ),
    } as unknown as AiService;

    const secretToken = "sk-live-sessionSecretShouldBeScrubbed999999";
    const steps: AgentStep[] = [
      makeStep({ seq: 1, role: "user", content: "先帮我查订单库慢 SQL" }),
      makeStep({
        seq: 2,
        role: "assistant",
        content: "正在查询慢日志",
        toolCallsJson: [
          {
            id: "tc-1",
            type: "function",
            function: {
              name: "query_slow_log",
              arguments: JSON.stringify({ token: secretToken }),
            },
          },
        ],
      }),
      makeStep({
        seq: 3,
        role: "tool",
        toolCallId: "tc-1",
        content: `slow_log_output auth=${secretToken}`,
      }),
    ];
    const toolCalls: AgentToolCall[] = [];

    const sessions = {
      requireById: jest.fn(async () => makeSession()),
      listSteps: jest.fn(async () => steps),
      listToolCalls: jest.fn(async () => toolCalls),
      appendStep: jest.fn(),
      finish: jest.fn(),
      markRunning: jest.fn(),
    } as unknown as AgentSessionService;

    const modelPreferences = {
      listAvailableModels: jest.fn(async () => makeCatalog()),
    } as unknown as SessionModelPreferenceService;

    const service = new AgentArenaService(
      aiService,
      sessions,
      modelPreferences,
    );

    // 1. 非属主用户同形 404，绝不触发 LLM 调用
    await expect(
      service.compare(
        {
          prompt: "下一步怎么优化索引？",
          modelRefs: ["fast", "balanced"],
          sessionId: SESSION_ID,
        },
        OTHER_USER,
      ),
    ).rejects.toThrow(NotFoundException);
    expect(aiService.chatMultimodal).not.toHaveBeenCalled();

    // 2. 属主用户只读带入脱敏历史上下文
    const ownerRes = await service.compare(
      {
        prompt: "下一步怎么优化索引？",
        modelRefs: ["fast", "balanced"],
        sessionId: SESSION_ID,
      },
      OWNER_USER,
    );

    expect(ownerRes.sessionId).toBe(SESSION_ID);
    expect(ownerRes.contextMessageCount).toBe(3);
    expect(ownerRes.summary.sideEffects).toEqual({
      toolsDisabled: true,
      sessionMutated: false,
    });
    expect(modelPreferences.listAvailableModels).toHaveBeenCalledWith(
      OWNER_USER,
      "emp-db-01",
    );

    // 验证历史消息已脱敏且无 role="tool"（防止 tools=[] 报错）
    expect(capturedMessages).toHaveLength(2);
    const msgs = capturedMessages[0];
    expect(msgs.some((m) => m.role === "tool")).toBe(false);
    expect(JSON.stringify(msgs)).not.toContain(secretToken);
    expect(msgs[msgs.length - 1]).toEqual({
      role: "user",
      content: "下一步怎么优化索引？",
    });

    // 验证绝对没有调用任何会话写方法
    expect(
      (sessions as unknown as { appendStep: jest.Mock }).appendStep,
    ).not.toHaveBeenCalled();
    expect(
      (sessions as unknown as { finish: jest.Mock }).finish,
    ).not.toHaveBeenCalled();
    expect(
      (sessions as unknown as { markRunning: jest.Mock }).markRunning,
    ).not.toHaveBeenCalled();

    // 3. ADMIN 也可只读访问任意会话
    const adminRes = await service.compare(
      {
        prompt: "总结上述排查结论",
        modelRefs: ["fast", "balanced"],
        sessionId: SESSION_ID,
      },
      ADMIN_USER,
    );
    expect(adminRes.summary.succeededCount).toBe(2);
  });

  it("单路引用未配置别名或受企业策略禁止时仅该路返回 error，不影响合法兄弟模型", async () => {
    const aiService = {
      chatMultimodal: jest.fn(async (): Promise<MultimodalResponse> => ({
        content: "合法模型正常回答",
        usage: { tokensIn: 50, tokensOut: 20 },
        provider: "openai",
        model: "gpt-4o-mini",
      })),
    } as unknown as AiService;

    const modelPreferences = {
      listAvailableModels: jest.fn(async () =>
        makeCatalog({ restrictedByPolicy: true }),
      ),
    } as unknown as SessionModelPreferenceService;

    const service = new AgentArenaService(
      aiService,
      undefined,
      modelPreferences,
    );

    const res = await service.compare(
      {
        prompt: "测试局部不可用隔离",
        modelRefs: ["fast", "reasoning", "openai/unlisted-model"],
      },
      OWNER_USER,
    );

    expect(res.results).toHaveLength(3);
    expect(res.results[0].status).toBe("ok");
    expect(res.results[1].status).toBe("error");
    expect(res.results[1].errorMessage).toContain("reasoning");
    expect(res.results[2].status).toBe("error");
    expect(res.results[2].errorMessage).toContain("不在当前策略允许");
    expect(res.summary.succeededCount).toBe(1);
    expect(res.summary.failedCount).toBe(2);
  });
});
