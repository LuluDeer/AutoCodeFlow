// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1211 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import "reflect-metadata";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  RequestMethod,
} from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import type { ConfigService } from "@nestjs/config";
import type { DataSource, Repository } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { AddAgentArenaVotes1790000000420 } from "../../../../migrations/1790000000420-AddAgentArenaVotes";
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
import {
  ARENA_ELO_BASE,
  ARENA_ELO_K,
  computeArenaLeaderboard,
} from "../arena-elo.util";
import type { AgentArenaRun } from "../entities/agent-arena-run.entity";
import type { AgentArenaVote } from "../entities/agent-arena-vote.entity";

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

interface InMemoryArenaStore {
  runs: Map<string, AgentArenaRun>;
  votes: AgentArenaVote[];
  runRepo: Repository<AgentArenaRun>;
  voteRepo: Repository<AgentArenaVote>;
}

function createInMemoryArenaStore(): InMemoryArenaStore {
  const runs = new Map<string, AgentArenaRun>();
  const votes: AgentArenaVote[] = [];
  let seq = 0;
  const nextUuid = () => {
    seq += 1;
    return `11111111-2222-4333-8444-${String(seq).padStart(12, "0")}`;
  };

  const runRepo = {
    create: jest.fn((partial: Partial<AgentArenaRun>) => ({
      id: partial.id ?? nextUuid(),
      userId: partial.userId ?? 0,
      sessionId: partial.sessionId ?? null,
      blindMode: partial.blindMode ?? false,
      promptPreview: partial.promptPreview ?? "",
      lanesJson: partial.lanesJson ?? [],
      revealedAt: partial.revealedAt ?? null,
      createdAt: partial.createdAt ?? new Date(),
    })),
    save: jest.fn(async (entity: AgentArenaRun) => {
      const saved: AgentArenaRun = {
        ...entity,
        id: entity.id || nextUuid(),
        createdAt: entity.createdAt ?? new Date(),
      };
      runs.set(saved.id, saved);
      return saved;
    }),
    findOne: jest.fn(async (opts?: { where?: { id?: string } }) => {
      const id = opts?.where?.id;
      if (!id) return null;
      return runs.get(id) ?? null;
    }),
    update: jest.fn(
      async (
        criteria: { id: string },
        patch: Partial<AgentArenaRun>,
      ): Promise<void> => {
        const existing = runs.get(criteria.id);
        if (existing) {
          runs.set(criteria.id, { ...existing, ...patch });
        }
      },
    ),
    find: jest.fn(async (opts?: { where?: { id?: unknown } }) => {
      const idCond = opts?.where?.id as
        { _value?: string[] } | string | undefined;
      if (
        idCond &&
        typeof idCond === "object" &&
        Array.isArray(idCond._value)
      ) {
        const set = new Set(idCond._value);
        return Array.from(runs.values()).filter((r) => set.has(r.id));
      }
      return Array.from(runs.values());
    }),
  } as unknown as Repository<AgentArenaRun>;

  const voteRepo = {
    create: jest.fn((partial: Partial<AgentArenaVote>) => ({
      id: partial.id ?? nextUuid(),
      arenaRunId: partial.arenaRunId ?? "",
      userId: partial.userId ?? 0,
      winnerLane: partial.winnerLane ?? "A",
      winnerModelRef: partial.winnerModelRef ?? null,
      loserModelRefsJson: partial.loserModelRefsJson ?? [],
      taskTag: partial.taskTag ?? null,
      note: partial.note ?? null,
      createdAt: partial.createdAt ?? new Date(),
    })),
    save: jest.fn(async (entity: AgentArenaVote) => {
      const dup = votes.find(
        (v) => v.arenaRunId === entity.arenaRunId && v.userId === entity.userId,
      );
      if (dup) {
        const err = new Error(
          "duplicate key value violates unique constraint",
        ) as Error & {
          code?: string;
        };
        err.code = "23505";
        throw err;
      }
      const saved: AgentArenaVote = {
        ...entity,
        id: entity.id || nextUuid(),
        createdAt: entity.createdAt ?? new Date(),
      };
      votes.push(saved);
      return saved;
    }),
    findOne: jest.fn(
      async (opts?: { where?: { arenaRunId?: string; userId?: number } }) => {
        const runId = opts?.where?.arenaRunId;
        const userId = opts?.where?.userId;
        return (
          votes.find((v) => v.arenaRunId === runId && v.userId === userId) ??
          null
        );
      },
    ),
    find: jest.fn(async () => [...votes]),
  } as unknown as Repository<AgentArenaVote>;

  return { runs, votes, runRepo, voteRepo };
}

describe("AgentArenaController Blind/Vote/Leaderboard metadata", () => {
  it("静态路由 leaderboard 声明在参数化路由 runs/:runId/* 之前，且写端点均具备合法 @WriteGuard 且不与 @Roles 共存", () => {
    const proto = AgentArenaController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (k) => k !== "constructor",
    );
    const leaderboardIdx = methodNames.indexOf("getLeaderboard");
    const voteIdx = methodNames.indexOf("voteRun");
    const revealIdx = methodNames.indexOf("revealRun");

    expect(leaderboardIdx).toBeGreaterThanOrEqual(0);
    expect(voteIdx).toBeGreaterThan(leaderboardIdx);
    expect(revealIdx).toBeGreaterThan(leaderboardIdx);

    expect(Reflect.getMetadata(PATH_METADATA, proto.getLeaderboard)).toBe(
      "leaderboard",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, proto.getLeaderboard)).toBe(
      RequestMethod.GET,
    );
    expect(
      Reflect.getMetadata(ROLES_KEY, proto.getLeaderboard),
    ).toBeUndefined();

    expect(Reflect.getMetadata(PATH_METADATA, proto.voteRun)).toBe(
      "runs/:runId/vote",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, proto.voteRun)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, proto.voteRun)).toEqual({
      resource: "agent_arena_run",
      scope: "ownership",
    });
    expect(Reflect.getMetadata(ROLES_KEY, proto.voteRun)).toBeUndefined();

    expect(Reflect.getMetadata(PATH_METADATA, proto.revealRun)).toBe(
      "runs/:runId/reveal",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, proto.revealRun)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(WRITE_GUARD_KEY, proto.revealRun)).toEqual({
      resource: "agent_arena_run",
      scope: "ownership",
    });
    expect(Reflect.getMetadata(ROLES_KEY, proto.revealRun)).toBeUndefined();
  });
});

describe("AgentArenaService Blind Mode, Voting, Reveal & Deterministic Elo Leaderboard", () => {
  it("blindMode=true：持久化脱敏运行记录、分配 A/B 通道并彻底遮罩模型名/Provider/成本，直到投票或揭晓", async () => {
    const store = createInMemoryArenaStore();
    const leakedSecret = "sk-proj-blindPromptSecret1234567890abcdef";

    const aiService = {
      chatMultimodal: jest.fn(
        async (req: MultimodalRequest): Promise<MultimodalResponse> => {
          const isFast = req.provider === "openai/gpt-4o-mini";
          return {
            content: isFast ? "SQL 分区方案一" : "SQL 分区方案二",
            usage: { tokensIn: 800, tokensOut: isFast ? 300 : 600 },
            provider: isFast ? "openai" : "anthropic",
            model: isFast ? "gpt-4o-mini" : "claude-3-5-sonnet",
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
      undefined,
      store.runRepo,
      store.voteRepo,
    );

    const compareRes = await service.compare(
      {
        prompt: `排查慢查询（附临时凭证 ${leakedSecret}）`,
        modelRefs: ["fast", "balanced"],
        blindMode: true,
      },
      OWNER_USER,
    );

    expect(compareRes.arenaRunId).toBeDefined();
    expect(compareRes.blindMode).toBe(true);
    expect(compareRes.revealed).toBe(false);
    expect(compareRes.results).toHaveLength(2);
    expect(compareRes.results.map((r) => r.laneKey)).toEqual(["A", "B"]);
    expect(compareRes.results.map((r) => r.modelRef)).toEqual([
      "Model A",
      "Model B",
    ]);

    for (const lane of compareRes.results) {
      expect(lane.blindMasked).toBe(true);
      expect(lane.resolvedProvider).toBeUndefined();
      expect(lane.resolvedModel).toBeUndefined();
      expect(lane.estimatedCostMicroUsd).toBeUndefined();
    }
    expect(compareRes.summary.cheapestModelRef).toBeUndefined();
    expect(["Model A", "Model B"]).toContain(
      compareRes.summary.fastestModelRef,
    );

    const savedRun = store.runs.get(compareRes.arenaRunId!);
    expect(savedRun).toBeDefined();
    expect(savedRun!.userId).toBe(OWNER_USER.id);
    expect(savedRun!.blindMode).toBe(true);
    expect(savedRun!.revealedAt).toBeNull();
    expect(savedRun!.promptPreview).not.toContain(leakedSecret);
    expect(savedRun!.promptPreview).toContain("[REDACTED]");
    expect(savedRun!.promptPreview.length).toBeLessThanOrEqual(300);
    expect(savedRun!.lanesJson.map((l) => l.laneKey)).toEqual(["A", "B"]);
    expect(new Set(savedRun!.lanesJson.map((l) => l.modelRef))).toEqual(
      new Set(["openai/gpt-4o-mini", "anthropic/claude-3-5-sonnet"]),
    );

    // 非属主尝试揭晓或投票均同形 404
    await expect(
      service.revealRun(compareRes.arenaRunId!, OTHER_USER),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.voteRun(compareRes.arenaRunId!, { winnerLane: "A" }, OTHER_USER),
    ).rejects.toThrow(NotFoundException);

    // 属主不投票主动揭晓（并验证记录 ownership 断言）
    const revealRes = await runOwnershipScope(async () => {
      const out = await service.revealRun(compareRes.arenaRunId!, OWNER_USER);
      expect(hasOwnershipAssertion("agent_arena_run", "write")).toBe(true);
      return out;
    });
    expect(revealRes.arenaRunId).toBe(compareRes.arenaRunId);
    expect(revealRes.voted).toBe(false);
    expect(revealRes.lanes).toHaveLength(2);
    expect(revealRes.lanes.map((l) => l.providerId).sort()).toEqual([
      "anthropic",
      "openai",
    ]);

    // 重复揭晓幂等返回同一 revealedAt
    const revealAgain = await service.revealRun(
      compareRes.arenaRunId!,
      OWNER_USER,
    );
    expect(revealAgain.revealedAt).toBe(revealRes.revealedAt);
  });

  it("voteRun：提交成对投票自动揭晓、返回精确 Elo 增量（1000 -> 1016/984）、脱敏备注且防重复投票 409", async () => {
    const store = createInMemoryArenaStore();
    const runId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    store.runs.set(runId, {
      id: runId,
      userId: OWNER_USER.id,
      sessionId: null,
      blindMode: true,
      promptPreview: "写一条 PostgreSQL 分区清理 SQL",
      lanesJson: [
        {
          laneKey: "A",
          modelRef: "anthropic/claude-3-5-sonnet",
          requestedModelRef: "balanced",
          providerId: "anthropic",
          model: "claude-3-5-sonnet",
          alias: "balanced",
          status: "ok",
          latencyMs: 1120,
          ttftMs: 280,
          costMicroUsd: 14000,
          inputTokens: 900,
          outputTokens: 600,
        },
        {
          laneKey: "B",
          modelRef: "openai/gpt-4o-mini",
          requestedModelRef: "fast",
          providerId: "openai",
          model: "gpt-4o-mini",
          alias: "fast",
          status: "ok",
          latencyMs: 540,
          ttftMs: 120,
          costMicroUsd: 420,
          inputTokens: 900,
          outputTokens: 450,
        },
      ],
      revealedAt: null,
      createdAt: new Date(),
    });

    const service = new AgentArenaService(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      store.runRepo,
      store.voteRepo,
    );

    // 不存在的通道 C 应报 400
    await expect(
      service.voteRun(runId, { winnerLane: "C" }, OWNER_USER),
    ).rejects.toThrow(BadRequestException);

    const noteSecret = "sk-live-voteNoteSecret9876543210xyz";
    const voteRes = await runOwnershipScope(async () => {
      const out = await service.voteRun(
        runId,
        {
          winnerLane: "A",
          taskTag: "SQL",
          note: `A 给出的索引更准确，但附带了 ${noteSecret}`,
        },
        OWNER_USER,
      );
      expect(hasOwnershipAssertion("agent_arena_run", "write")).toBe(true);
      return out;
    });

    expect(voteRes.winnerLane).toBe("A");
    expect(voteRes.winnerModelRef).toBe("anthropic/claude-3-5-sonnet");
    expect(voteRes.loserModelRefs).toEqual(["openai/gpt-4o-mini"]);
    expect(voteRes.taskTag).toBe("sql");
    expect(voteRes.note).not.toContain(noteSecret);
    expect(voteRes.note).toContain("[REDACTED]");
    expect(store.runs.get(runId)!.revealedAt).not.toBeNull();

    expect(voteRes.eloDeltas).toEqual([
      {
        modelRef: "anthropic/claude-3-5-sonnet",
        eloBefore: 1000,
        eloAfter: 1016,
        delta: 16,
      },
      {
        modelRef: "openai/gpt-4o-mini",
        eloBefore: 1000,
        eloAfter: 984,
        delta: -16,
      },
    ]);
    expect(voteRes.revealedLanes[0].eloDelta).toBe(16);
    expect(voteRes.revealedLanes[1].eloDelta).toBe(-16);

    // 重复投票返回 409 Conflict
    await expect(
      service.voteRun(runId, { winnerLane: "B" }, OWNER_USER),
    ).rejects.toThrow(ConflictException);
  });

  it("getLeaderboard：按 (created_at ASC, id ASC) 确定性重放 Elo、聚合延迟/成本/高频标签并输出紧凑 headToHead 矩阵", async () => {
    const store = createInMemoryArenaStore();
    const now = Date.now();
    const t1 = new Date(now - 3 * 60_000);
    const t2 = new Date(now - 2 * 60_000);
    const t3 = new Date(now - 1 * 60_000);

    const run1: AgentArenaRun = {
      id: "00000000-0000-4000-8000-000000000001",
      userId: OWNER_USER.id,
      sessionId: null,
      blindMode: true,
      promptPreview: "sql 1",
      lanesJson: [
        {
          laneKey: "A",
          modelRef: "anthropic/claude-3-5-sonnet",
          providerId: "anthropic",
          model: "claude-3-5-sonnet",
          status: "ok",
          latencyMs: 1200,
          costMicroUsd: 12000,
          inputTokens: 500,
          outputTokens: 500,
        },
        {
          laneKey: "B",
          modelRef: "openai/gpt-4o-mini",
          providerId: "openai",
          model: "gpt-4o-mini",
          status: "ok",
          latencyMs: 400,
          costMicroUsd: 400,
          inputTokens: 500,
          outputTokens: 500,
        },
      ],
      revealedAt: t1,
      createdAt: t1,
    };
    const run2: AgentArenaRun = {
      id: "00000000-0000-4000-8000-000000000002",
      userId: OWNER_USER.id,
      sessionId: null,
      blindMode: true,
      promptPreview: "sql 2",
      lanesJson: [
        {
          laneKey: "A",
          modelRef: "anthropic/claude-3-5-sonnet",
          providerId: "anthropic",
          model: "claude-3-5-sonnet",
          status: "ok",
          latencyMs: 1000,
          costMicroUsd: 10000,
          inputTokens: 500,
          outputTokens: 400,
        },
        {
          laneKey: "B",
          modelRef: "deepseek/deepseek-chat",
          providerId: "deepseek",
          model: "deepseek-chat",
          status: "ok",
          latencyMs: 700,
          costMicroUsd: 600,
          inputTokens: 500,
          outputTokens: 400,
        },
      ],
      revealedAt: t2,
      createdAt: t2,
    };
    const run3: AgentArenaRun = {
      id: "00000000-0000-4000-8000-000000000003",
      userId: OTHER_USER.id,
      sessionId: null,
      blindMode: true,
      promptPreview: "ops triage",
      lanesJson: [
        {
          laneKey: "A",
          modelRef: "openai/gpt-4o-mini",
          providerId: "openai",
          model: "gpt-4o-mini",
          status: "ok",
          latencyMs: 500,
          costMicroUsd: 500,
          inputTokens: 400,
          outputTokens: 300,
        },
        {
          laneKey: "B",
          modelRef: "deepseek/deepseek-chat",
          providerId: "deepseek",
          model: "deepseek-chat",
          status: "ok",
          latencyMs: 800,
          costMicroUsd: 700,
          inputTokens: 400,
          outputTokens: 300,
        },
      ],
      revealedAt: t3,
      createdAt: t3,
    };
    store.runs.set(run1.id, run1);
    store.runs.set(run2.id, run2);
    store.runs.set(run3.id, run3);

    // 故意以乱序插入投票，验证确定性排序不依赖物理存储顺序
    const v3: AgentArenaVote = {
      id: "00000000-0000-4000-8000-000000000030",
      arenaRunId: run3.id,
      userId: OTHER_USER.id,
      winnerLane: "tie",
      winnerModelRef: null,
      loserModelRefsJson: ["openai/gpt-4o-mini", "deepseek/deepseek-chat"],
      taskTag: "ops_triage",
      note: null,
      createdAt: t3,
    };
    const v1: AgentArenaVote = {
      id: "00000000-0000-4000-8000-000000000010",
      arenaRunId: run1.id,
      userId: OWNER_USER.id,
      winnerLane: "A",
      winnerModelRef: "anthropic/claude-3-5-sonnet",
      loserModelRefsJson: ["openai/gpt-4o-mini"],
      taskTag: "sql",
      note: null,
      createdAt: t1,
    };
    const v2: AgentArenaVote = {
      id: "00000000-0000-4000-8000-000000000020",
      arenaRunId: run2.id,
      userId: OWNER_USER.id,
      winnerLane: "A",
      winnerModelRef: "anthropic/claude-3-5-sonnet",
      loserModelRefsJson: ["deepseek/deepseek-chat"],
      taskTag: "sql",
      note: null,
      createdAt: t2,
    };
    store.votes.push(v3, v1, v2);

    const service = new AgentArenaService(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      store.runRepo,
      store.voteRepo,
    );

    const board = await service.getLeaderboard({ rangeDays: 30 });
    expect(board.baseElo).toBe(ARENA_ELO_BASE);
    expect(board.kFactor).toBe(ARENA_ELO_K);
    expect(board.totalVotes).toBe(3);
    expect(board.totalMatches).toBe(3);
    expect(board.models).toHaveLength(3);

    // Claude 2 胜 0 负稳居榜首，且延迟/成本/标签均正确聚合
    const top = board.models[0];
    expect(top.rank).toBe(1);
    expect(top.modelRef).toBe("anthropic/claude-3-5-sonnet");
    expect(top.wins).toBe(2);
    expect(top.losses).toBe(0);
    expect(top.ties).toBe(0);
    expect(top.matches).toBe(2);
    expect(top.winRate).toBe(1);
    expect(top.avgLatencyMs).toBe(1100);
    expect(top.avgCostMicroUsd).toBe(11000);
    expect(top.topTags).toEqual(["sql"]);

    // 零和 Elo 守恒：3 个模型总分近似 3000（允许 ±1 舍入误差）
    const totalElo = board.models.reduce((sum, m) => sum + m.elo, 0);
    expect(Math.abs(totalElo - 3000)).toBeLessThanOrEqual(1);

    // 确定性复算：输入颠倒顺序结果与主结果逐字段一致
    const reversed = computeArenaLeaderboard({
      votes: [v2, v3, v1],
      runsById: store.runs,
    });
    expect(reversed.models).toEqual(board.models);
    expect(reversed.headToHead).toEqual(board.headToHead);

    // 交锋矩阵校验
    const claudeVsGpt = board.headToHead.find(
      (c) =>
        c.modelA === "anthropic/claude-3-5-sonnet" &&
        c.modelB === "openai/gpt-4o-mini",
    );
    expect(claudeVsGpt).toEqual({
      modelA: "anthropic/claude-3-5-sonnet",
      modelB: "openai/gpt-4o-mini",
      wins: 1,
      losses: 0,
      ties: 0,
      matches: 1,
      winRate: 1,
    });

    // 按 taskTag 过滤只保留 sql 票
    const sqlOnly = await service.getLeaderboard({ tag: "SQL", rangeDays: 30 });
    expect(sqlOnly.tag).toBe("sql");
    expect(sqlOnly.totalVotes).toBe(2);
    expect(sqlOnly.models[0].modelRef).toBe("anthropic/claude-3-5-sonnet");

    // 非法 rangeDays 拒绝
    await expect(service.getLeaderboard({ rangeDays: 999 })).rejects.toThrow(
      BadRequestException,
    );
  });

  it("迁移 1790000000420-AddAgentArenaVotes 满足幂等与对称 up/down 约束", async () => {
    const migration = new AddAgentArenaVotes1790000000420();
    expect(migration.name).toBe("AddAgentArenaVotes1790000000420");

    const upSql: string[] = [];
    const downSql: string[] = [];
    await migration.up({
      query: async (sql: string) => {
        upSql.push(sql);
      },
    } as never);
    await migration.down({
      query: async (sql: string) => {
        downSql.push(sql);
      },
    } as never);

    const joinedUp = upSql.join("\n");
    const joinedDown = downSql.join("\n");
    expect(joinedUp).toContain('CREATE TABLE IF NOT EXISTS "agent_arena_runs"');
    expect(joinedUp).toContain(
      'CREATE TABLE IF NOT EXISTS "agent_arena_votes"',
    );
    expect(joinedUp).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_agent_arena_votes_run_user"',
    );
    expect(joinedUp).toContain(
      'CREATE INDEX IF NOT EXISTS "idx_agent_arena_votes_task_tag_created"',
    );
    expect(joinedUp).not.toContain("CONCURRENTLY");

    expect(joinedDown).toContain('DROP TABLE IF EXISTS "agent_arena_votes"');
    expect(joinedDown).toContain('DROP TABLE IF EXISTS "agent_arena_runs"');
    expect(joinedDown).toContain(
      'DROP INDEX IF EXISTS "uq_agent_arena_votes_run_user"',
    );
    expect(joinedDown).toContain(
      'DROP INDEX IF EXISTS "idx_agent_arena_votes_task_tag_created"',
    );
  });
});
