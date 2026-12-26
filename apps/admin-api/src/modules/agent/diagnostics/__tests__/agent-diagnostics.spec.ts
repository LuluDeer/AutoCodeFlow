import "reflect-metadata";
import { BadRequestException, NotFoundException } from "@nestjs/common";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { ExtendUsageLedgerTraceMetrics1790000000407 } from "../../../../migrations/1790000000407-ExtendUsageLedgerTraceMetrics";
import type { AiService, MultimodalRequest } from "../../../ai/ai.service";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentStep } from "../../entities/agent-step.entity";
import type { AgentToolCall } from "../../entities/agent-tool-call.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { AgentDiagnosticsController } from "../agent-diagnostics.controller";
import { AgentLlmTraceService } from "../agent-llm-trace.service";
import { AgentReplayDryRunService } from "../agent-replay-dry-run.service";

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

const ASSIGNED_USER: AuthUser = {
  id: 303,
  username: "carol",
  email: "carol@example.com",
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

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: SESSION_ID,
    createdBy: "user:alice",
    assignedToUserId: 303,
    kind: "ops_watch",
    status: "completed",
    title: "检查 executor-03 离线原因",
    triggerSource: "user:alice",
    contextJson: { executor: "executor-03" },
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
    content: "检查 executor-03 心跳",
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

describe("ExtendUsageLedgerTraceMetrics1790000000407", () => {
  const migration = new ExtendUsageLedgerTraceMetrics1790000000407();
  const normalize = (queries: string[]) =>
    queries.map((q) => q.replace(/\s+/g, " ").trim());

  it("up() / down() 幂等对称且无 DML 或外键", async () => {
    const upQueries: string[] = [];
    const upRunner = {
      query: jest.fn(async (sql: string) => {
        upQueries.push(sql);
        return [];
      }),
    };
    await migration.up(upRunner as never);

    expect(migration.name).toBe("ExtendUsageLedgerTraceMetrics1790000000407");
    const upSql = normalize(upQueries);
    expect(upSql).toEqual([
      `ALTER TABLE "ai_usage_ledger" ADD COLUMN IF NOT EXISTS "stepSeq" integer NULL`,
      `ALTER TABLE "ai_usage_ledger" ADD COLUMN IF NOT EXISTS "ttftMs" integer NULL`,
      `ALTER TABLE "ai_usage_ledger" ADD COLUMN IF NOT EXISTS "generationDurationMs" integer NULL`,
      `ALTER TABLE "ai_usage_ledger" ADD COLUMN IF NOT EXISTS "attemptCount" smallint NOT NULL DEFAULT 1`,
      `ALTER TABLE "ai_usage_ledger" ADD COLUMN IF NOT EXISTS "fallbackHops" smallint NOT NULL DEFAULT 0`,
      `ALTER TABLE "ai_usage_ledger" ADD COLUMN IF NOT EXISTS "keyFingerprint" varchar(16) NULL`,
      `CREATE INDEX IF NOT EXISTS "idx_ai_usage_ledger_session_created" ON "ai_usage_ledger" ("sessionId", "createdAt" ASC)`,
    ]);
    expect(upSql.some((s) => /^(INSERT|UPDATE|DELETE)\b/i.test(s))).toBe(false);
    expect(upSql.some((s) => /REFERENCES|FOREIGN KEY/i.test(s))).toBe(false);

    const downQueries: string[] = [];
    const downRunner = {
      query: jest.fn(async (sql: string) => {
        downQueries.push(sql);
        return [];
      }),
    };
    await migration.down(downRunner as never);
    expect(normalize(downQueries)).toEqual([
      `DROP INDEX IF EXISTS "idx_ai_usage_ledger_session_created"`,
      `ALTER TABLE "ai_usage_ledger" DROP COLUMN IF EXISTS "keyFingerprint"`,
      `ALTER TABLE "ai_usage_ledger" DROP COLUMN IF EXISTS "fallbackHops"`,
      `ALTER TABLE "ai_usage_ledger" DROP COLUMN IF EXISTS "attemptCount"`,
      `ALTER TABLE "ai_usage_ledger" DROP COLUMN IF EXISTS "generationDurationMs"`,
      `ALTER TABLE "ai_usage_ledger" DROP COLUMN IF EXISTS "ttftMs"`,
      `ALTER TABLE "ai_usage_ledger" DROP COLUMN IF EXISTS "stepSeq"`,
    ]);
  });
});

describe("AgentLlmTraceService", () => {
  const session = makeSession();
  const steps: AgentStep[] = [
    makeStep({ seq: 1, role: "user", content: "检查 executor-03" }),
    makeStep({
      seq: 2,
      role: "assistant",
      content: "先拉取心跳记录",
      tokensIn: 1000,
      tokensOut: 200,
      latencyMs: 2500,
      provider: "openai",
      model: "gpt-4o-mini",
      costMicroUsd: 500,
    }),
    makeStep({
      seq: 3,
      role: "assistant",
      content: "结论：网络抖动",
      tokensIn: 2000,
      tokensOut: 400,
      latencyMs: 4000,
      provider: "openai",
      model: "gpt-4o-mini",
      costMicroUsd: 1000,
    }),
  ];

  function createService(ledgerRows: unknown[], priceRows: unknown[] = []) {
    const sessions = {
      requireById: jest.fn().mockResolvedValue(session),
      listSteps: jest.fn().mockResolvedValue(steps),
    } as unknown as AgentSessionService;

    const dataSource = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('"ai_usage_ledger"')) return ledgerRows;
        if (sql.includes('"model_prices"')) return priceRows;
        if (sql.includes('"system_configs"')) return [];
        return [];
      }),
    };

    return {
      service: new AgentLlmTraceService(sessions, dataSource as never),
      sessions,
      dataSource,
    };
  }

  it("非属主访问抛出同形 404 (AGENT_SESSION_NOT_FOUND)，交接接收人与管理员可读", async () => {
    const { service } = createService([]);
    await expect(
      service.getSessionLlmTrace(SESSION_ID, OTHER_USER),
    ).rejects.toThrow(NotFoundException);
    await expect(service.getSessionLlmTrace(SESSION_ID, null)).rejects.toThrow(
      NotFoundException,
    );

    const assignedView = await service.getSessionLlmTrace(
      SESSION_ID,
      ASSIGNED_USER,
    );
    expect(assignedView.sessionId).toBe(SESSION_ID);

    const adminView = await service.getSessionLlmTrace(SESSION_ID, ADMIN_USER);
    expect(adminView.sessionId).toBe(SESSION_ID);
  });

  it("数据库尚未迁移扩展列（PG 42703）时自动回退基础列查询且 outputTps 为 null", async () => {
    const sessions = {
      requireById: jest.fn().mockResolvedValue(session),
      listSteps: jest.fn().mockResolvedValue(steps),
    } as unknown as AgentSessionService;

    let ledgerAttempts = 0;
    const dataSource = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('"ai_usage_ledger"')) {
          ledgerAttempts++;
          if (ledgerAttempts === 1) {
            const err = new Error('column "ttftMs" does not exist') as Error & {
              code: string;
            };
            err.code = "42703";
            throw err;
          }
          return [
            {
              id: "legacy-1",
              purpose: "agent",
              providerId: "openai",
              model: "gpt-4o-mini",
              status: "succeeded",
              tokensIn: "1000",
              tokensOut: "200",
              cachedTokens: "0",
              callCount: 1,
              latencyMs: 2500,
              errorKind: null,
              createdAt: new Date("2026-12-26T10:00:05.000Z"),
            },
          ];
        }
        return [];
      }),
    };

    const service = new AgentLlmTraceService(sessions, dataSource as never);
    const res = await service.getSessionLlmTrace(SESSION_ID, OWNER_USER);
    expect(res.calls).toHaveLength(1);
    expect(res.calls[0].outputTps).toBeNull();
    expect(res.calls[0].attemptCount).toBe(1);
    expect(res.calls[0].retries).toBe(0);
    expect(res.calls[0].stepSeq).toBe(2);
    expect(res.calls[0].estimatedCostMicroUsd).toBe(500);
  });

  it("严格按 generationDurationMs 计算 outputTps（绝不混用 latencyMs）并正确汇总指标", async () => {
    const { service } = createService(
      [
        {
          id: "call-1",
          purpose: "agent",
          providerId: "openai",
          model: "gpt-4o-mini",
          status: "succeeded",
          tokensIn: "1000",
          tokensOut: "200",
          cachedTokens: "600",
          callCount: 1,
          latencyMs: 2500,
          errorKind: null,
          createdAt: new Date("2026-12-26T10:00:05.000Z"),
          stepSeq: 2,
          ttftMs: 500,
          generationDurationMs: 2000, // 200 / 2s = 100 TPS (NOT 200 / 2.5s = 80!)
          attemptCount: 2,
          fallbackHops: 1,
          keyFingerprint: "fp_aaa111",
        },
        {
          id: "call-2",
          purpose: "agent",
          providerId: "openai",
          model: "gpt-4o-mini",
          status: "succeeded",
          tokensIn: "2000",
          tokensOut: "400",
          cachedTokens: "1200",
          callCount: 1,
          latencyMs: 4000,
          errorKind: null,
          createdAt: new Date("2026-12-26T10:00:12.000Z"),
          stepSeq: 3,
          ttftMs: 700,
          generationDurationMs: null, // 缺失时必须为 null，严禁用 latencyMs=4000 替代
          attemptCount: 1,
          fallbackHops: 0,
          keyFingerprint: "fp_bbb222",
        },
      ],
      [
        {
          provider: "openai",
          model: "gpt-4o-mini",
          inputMicroUsdPer1k: "150",
          outputMicroUsdPer1k: "600",
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        },
      ],
    );

    const res = await service.getSessionLlmTrace(SESSION_ID, OWNER_USER);
    expect(res.calls).toHaveLength(2);
    expect(res.calls[0].outputTps).toBe(100);
    expect(res.calls[0].cacheHitRate).toBe(0.6);
    expect(res.calls[0].retries).toBe(1);
    expect(res.calls[0].fallbackHops).toBe(1);
    expect(res.calls[0].estimatedCostMicroUsd).toBe(270); // ceil(1000*150/1000) + ceil(200*600/1000)
    expect(res.calls[0].stepSummary?.seq).toBe(2);

    expect(res.calls[1].outputTps).toBeNull();
    expect(res.calls[1].cacheHitRate).toBe(0.6);
    expect(res.calls[1].estimatedCostMicroUsd).toBe(540);

    expect(res.summary).toMatchObject({
      totalCalls: 2,
      succeededCalls: 2,
      failedCalls: 0,
      quotaRejectedCalls: 0,
      totalTokensIn: 3000,
      totalTokensOut: 600,
      totalCachedTokens: 1800,
      avgTtftMs: 600,
      avgOutputTps: 100, // 仅统计有效 generationDurationMs 样本
      overallCacheHitRate: 0.6,
      totalRetries: 1,
      totalFallbackHops: 1,
      totalCostMicroUsd: 810,
      pricedCallCount: 2,
      unpricedCallCount: 0,
    });
  });
});

describe("AgentReplayDryRunService", () => {
  const session = makeSession();
  const steps: AgentStep[] = [
    makeStep({
      seq: 1,
      role: "user",
      content: "请用 token sk-live-secret1234567890abcd 检查节点",
    }),
    makeStep({
      seq: 2,
      role: "assistant",
      content: "原始回复：节点在线。\n一切正常。",
      tokensIn: 500,
      tokensOut: 40,
      latencyMs: 1200,
      provider: "openai",
      model: "gpt-4o-mini",
      costMicroUsd: 200,
    }),
  ];
  const toolCalls: AgentToolCall[] = [];

  function makeSessionsMock() {
    return {
      requireById: jest.fn().mockResolvedValue(session),
      listSteps: jest.fn().mockResolvedValue(steps),
      listToolCalls: jest.fn().mockResolvedValue(toolCalls),
      appendStep: jest.fn(),
    } as unknown as AgentSessionService & { appendStep: jest.Mock };
  }

  it("非属主或只读交接接收人发起 replayDryRun 同形 404，属主落写面断言证据", async () => {
    const sessions = makeSessionsMock();
    const service = new AgentReplayDryRunService(
      sessions,
      undefined,
      undefined,
    );

    await expect(
      service.replayDryRun(SESSION_ID, { upToStepSeq: 2 }, OTHER_USER),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.replayDryRun(SESSION_ID, { upToStepSeq: 2 }, ASSIGNED_USER),
    ).rejects.toThrow(NotFoundException);

    let asserted = false;
    const res = await runOwnershipScope(async () => {
      const out = await service.replayDryRun(
        SESSION_ID,
        { upToStepSeq: 2 },
        OWNER_USER,
      );
      asserted = hasOwnershipAssertion("agent-session", "write");
      return out;
    });

    expect(asserted).toBe(true);
    expect(res.executed).toBe(false);
    expect(res.status).toBe("unavailable");
    expect(res.unavailableReason).toContain("AiService");
    expect(res.sideEffects).toEqual({
      databaseMutations: 0,
      toolExecutions: 0,
      toolsDisabled: true,
      ledgerSessionPolluted: false,
    });
    expect(sessions.appendStep).not.toHaveBeenCalled();
    // 验证预览文本已脱敏，不含原始密钥
    const joinedPreview = res.promptPreview.messages
      .map((m) => m.content)
      .join("\n");
    expect(joinedPreview).not.toContain("sk-live-secret1234567890abcd");
  });

  it("发起隔离单轮预测：强制 tools=[] / sessionId=null，测算 TTFT 与并排对比差异", async () => {
    const sessions = makeSessionsMock();
    const capturedReqs: MultimodalRequest[] = [];
    const aiMock = {
      getActiveRoute: jest
        .fn()
        .mockResolvedValue({ provider: "openai", model: "gpt-4o" }),
      chatMultimodalStream: jest.fn(
        async (
          req: MultimodalRequest,
          handlers?: { onDelta?: (text: string) => void },
        ) => {
          capturedReqs.push(req);
          handlers?.onDelta?.("候选回复：节点离线。\n建议检查网络。");
          return {
            content: "候选回复：节点离线。\n建议检查网络。",
            usage: { tokensIn: 520, tokensOut: 55, cachedTokens: 260 },
            model: "gpt-4o",
            provider: "openai",
          };
        },
      ),
    } as unknown as AiService;

    const service = new AgentReplayDryRunService(sessions, aiMock, undefined);
    const res = await service.replayDryRun(
      SESSION_ID,
      {
        upToStepSeq: 2,
        overrideProviderRef: "openai/gpt-4o",
        overrideTemperature: 0.2,
        overrideSystemPrompt: "你是资深 SRE 诊断助手。",
      },
      OWNER_USER,
    );

    expect(capturedReqs).toHaveLength(1);
    expect(capturedReqs[0].tools).toEqual([]);
    expect(capturedReqs[0].toolChoice).toBe("none");
    expect(capturedReqs[0].sessionId).toBeNull();
    expect(capturedReqs[0].provider).toBe("openai/gpt-4o");
    expect(capturedReqs[0].messages[0]).toEqual({
      role: "system",
      content: "你是资深 SRE 诊断助手。",
    });
    // assistant 目标步之前的上下文不含 seq=2 本身，避免模型续写原答复
    expect(res.promptPreview.contextStepSeqs).toEqual([1]);

    expect(res.executed).toBe(true);
    expect(res.status).toBe("completed");
    expect(res.candidate).not.toBeNull();
    expect(res.candidate?.ttftMs).toEqual(expect.any(Number));
    expect(res.candidate?.tokensIn).toBe(520);
    expect(res.candidate?.tokensOut).toBe(55);
    expect(res.candidate?.cacheHitRate).toBe(0.5);

    expect(res.comparison).not.toBeNull();
    expect(res.comparison?.tokensInDelta).toBe(20);
    expect(res.comparison?.tokensOutDelta).toBe(15);
    expect(res.comparison?.textDiff.identical).toBe(false);
    expect(res.comparison?.textDiff.addedLines).toBeGreaterThan(0);
    expect(res.comparison?.textDiff.removedLines).toBeGreaterThan(0);
    expect(sessions.appendStep).not.toHaveBeenCalled();
  });

  it("upToStepSeq 不存在或 overrideProviderRef 格式非法时返回 400", async () => {
    const sessions = makeSessionsMock();
    const service = new AgentReplayDryRunService(
      sessions,
      undefined,
      undefined,
    );

    await expect(
      service.replayDryRun(SESSION_ID, { upToStepSeq: 99 }, OWNER_USER),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.replayDryRun(
        SESSION_ID,
        { upToStepSeq: 2, overrideProviderRef: "bad///ref###" },
        OWNER_USER,
      ),
    ).rejects.toThrow(BadRequestException);
  });
});

describe("AgentDiagnosticsController 元数据与守卫纪律", () => {
  it("POST replay-dry-run 声明 @WriteGuard(ownership) 且不与 @Roles 共存", () => {
    const classRoles = Reflect.getMetadata(
      ROLES_KEY,
      AgentDiagnosticsController,
    );
    expect(classRoles).toBeUndefined();

    const replayHandler = AgentDiagnosticsController.prototype.replayDryRun;
    const replayRoles = Reflect.getMetadata(ROLES_KEY, replayHandler);
    const replayGuard = Reflect.getMetadata(WRITE_GUARD_KEY, replayHandler);

    expect(replayRoles).toBeUndefined();
    expect(replayGuard).toEqual({
      resource: "agent-session",
      scope: "ownership",
    });
  });
});
