import "reflect-metadata";
import { NotFoundException } from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentApproval } from "../../entities/agent-approval.entity";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentStep } from "../../entities/agent-step.entity";
import type { AgentToolCall } from "../../entities/agent-tool-call.entity";
import type { AgentApprovalsService } from "../../runtime/agent-approvals.service";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import type { AgentLlmTraceService } from "../agent-llm-trace.service";
import { AgentTraceWaterfallController } from "../agent-trace-waterfall.controller";
import { AgentTraceWaterfallService } from "../agent-trace-waterfall.service";
import type {
  LlmTraceCallItemDto,
  SessionLlmTraceResponseDto,
} from "../dto/agent-diagnostics.dto";
import {
  buildSessionTraceWaterfall,
  computeCriticalPathAndBottleneck,
  mergeCoveredIntervalsMs,
  resolveLlmPhaseSplit,
} from "../trace-waterfall.util";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const SUBAGENT_ID = "22222222-2222-4222-8222-222222222222";
const FORK_BRANCH_ID = "33333333-3333-4333-8333-333333333333";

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
    status: "succeeded",
    title: "排查 executor-03 告警",
    triggerSource: "user:alice",
    parentSessionId: null,
    contextJson: { executor: "executor-03" },
    summary: "已定位磁盘告警",
    errorMessage: null,
    totalSteps: 4,
    totalToolCalls: 2,
    totalTokensIn: 3200,
    totalTokensOut: 520,
    startedAt: new Date("2026-12-26T10:00:00.000Z"),
    finishedAt: new Date("2026-12-26T10:00:16.000Z"),
    createdAt: new Date("2026-12-26T10:00:00.000Z"),
    updatedAt: new Date("2026-12-26T10:00:16.000Z"),
    ...overrides,
  } as AgentSession;
}

function makeStep(overrides: Partial<AgentStep>): AgentStep {
  return {
    id: `step-${overrides.seq ?? 1}`,
    sessionId: SESSION_ID,
    seq: 1,
    role: "assistant",
    content: "检查节点日志",
    reasoning: null,
    toolCallsJson: null,
    toolCallId: null,
    tokensIn: 0,
    tokensOut: 0,
    latencyMs: 0,
    provider: "openai",
    model: "gpt-4o-mini",
    costMicroUsd: null,
    promptVersion: null,
    summary: null,
    clientMessageId: null,
    createdAt: new Date("2026-12-26T10:00:02.000Z"),
    ...overrides,
  };
}

function makeLlmCall(
  overrides: Partial<LlmTraceCallItemDto> = {},
): LlmTraceCallItemDto {
  return {
    id: "ledger-1",
    stepSeq: 2,
    purpose: "agent",
    providerId: "openai",
    model: "gpt-4o-mini",
    status: "succeeded",
    tokensIn: 1600,
    tokensOut: 320,
    cachedTokens: 800,
    callCount: 1,
    latencyMs: 2000,
    ttftMs: 500,
    generationDurationMs: 1500,
    outputTps: 213.33,
    cacheHitRate: 0.5,
    attemptCount: 1,
    retries: 0,
    fallbackHops: 0,
    keyFingerprint: "k_11223344",
    errorKind: null,
    estimatedCostMicroUsd: 620,
    createdAt: "2026-12-26T10:00:02.000Z",
    stepSummary: null,
    ...overrides,
  };
}

function makeLlmTrace(
  calls: LlmTraceCallItemDto[],
  overrides: Partial<SessionLlmTraceResponseDto> = {},
): SessionLlmTraceResponseDto {
  const priced = calls.filter((c) => c.estimatedCostMicroUsd !== null);
  const totalCost =
    priced.length > 0
      ? priced.reduce((acc, c) => acc + (c.estimatedCostMicroUsd ?? 0), 0)
      : calls.length === 0
        ? 0
        : null;
  return {
    sessionId: SESSION_ID,
    sessionKind: "ops_watch",
    sessionStatus: "succeeded",
    summary: {
      totalCalls: calls.length,
      succeededCalls: calls.filter((c) => c.status === "succeeded").length,
      failedCalls: calls.filter((c) => c.status === "failed").length,
      quotaRejectedCalls: calls.filter((c) => c.status === "quota_rejected")
        .length,
      totalTokensIn: calls.reduce((a, c) => a + c.tokensIn, 0),
      totalTokensOut: calls.reduce((a, c) => a + c.tokensOut, 0),
      totalCachedTokens: calls.reduce((a, c) => a + c.cachedTokens, 0),
      totalLatencyMs: calls.reduce((a, c) => a + c.latencyMs, 0),
      avgLatencyMs: null,
      avgTtftMs: null,
      avgOutputTps: null,
      overallCacheHitRate: null,
      totalRetries: calls.reduce((a, c) => a + c.retries, 0),
      totalFallbackHops: calls.reduce((a, c) => a + c.fallbackHops, 0),
      totalCostMicroUsd: totalCost,
      pricedCallCount: priced.length,
      unpricedCallCount: calls.length - priced.length,
    },
    calls,
    steps: [],
    ...overrides,
  };
}

function makeToolCall(overrides: Partial<AgentToolCall> = {}): AgentToolCall {
  return {
    id: "tc-row-1",
    sessionId: SESSION_ID,
    stepId: "step-2",
    toolCallId: "call_1",
    toolName: "get_executor_status",
    tier: "read",
    argsJson: { executorId: "executor-03" },
    resultJson: { status: "online" },
    resultTruncated: false,
    status: "ok",
    errorMessage: null,
    approvalId: null,
    durationMs: 800,
    stateChangedAt: new Date("2026-12-26T10:00:02.900Z"),
    createdAt: new Date("2026-12-26T10:00:02.100Z"),
    ...overrides,
  };
}

function makeApproval(overrides: Partial<AgentApproval> = {}): AgentApproval {
  return {
    id: "apr-row-1",
    approvalKey: "apr-11111111-abcd1234",
    sessionId: SESSION_ID,
    toolName: "call_mcp_tool",
    reason: "外部 MCP 写操作需人工放行",
    argsDigest: "deadbeef",
    preview: null,
    status: "consumed",
    scope: "once",
    policyFingerprint: "fp1",
    expiresAt: null,
    decidedBy: "user:alice",
    decidedAt: new Date("2026-12-26T10:00:07.500Z"),
    consumedAt: new Date("2026-12-26T10:00:08.000Z"),
    revokedAt: null,
    revokedBy: null,
    requiredApprovers: 1,
    cosignStatus: "none",
    createdAt: new Date("2026-12-26T10:00:02.100Z"),
    ...overrides,
  };
}

describe("trace-waterfall.util", () => {
  it("resolveLlmPhaseSplit 正确处理双段/单段/历史缺省与失败调用", () => {
    expect(
      resolveLlmPhaseSplit(
        makeLlmCall({
          latencyMs: 2400,
          ttftMs: 600,
          generationDurationMs: 1800,
        }),
      ),
    ).toEqual({ ttftSegmentMs: 600, generationSegmentMs: 1800 });

    expect(
      resolveLlmPhaseSplit(
        makeLlmCall({
          latencyMs: 2400,
          ttftMs: 700,
          generationDurationMs: null,
        }),
      ),
    ).toEqual({ ttftSegmentMs: 700, generationSegmentMs: 1700 });

    expect(
      resolveLlmPhaseSplit(
        makeLlmCall({
          latencyMs: 2400,
          ttftMs: null,
          generationDurationMs: 1500,
        }),
      ),
    ).toEqual({ ttftSegmentMs: 900, generationSegmentMs: 1500 });

    // 历史成功行双缺失 -> 归入生成段；失败行双缺失 -> 归入 TTFT 等待段
    expect(
      resolveLlmPhaseSplit(
        makeLlmCall({
          latencyMs: 1800,
          ttftMs: null,
          generationDurationMs: null,
          tokensOut: 120,
          status: "succeeded",
        }),
      ),
    ).toEqual({ ttftSegmentMs: 0, generationSegmentMs: 1800 });

    expect(
      resolveLlmPhaseSplit(
        makeLlmCall({
          latencyMs: 1200,
          ttftMs: null,
          generationDurationMs: null,
          tokensOut: 0,
          status: "failed",
        }),
      ),
    ).toEqual({ ttftSegmentMs: 1200, generationSegmentMs: 0 });
  });

  it("mergeCoveredIntervalsMs 正确去重并发重叠区间", () => {
    const covered = mergeCoveredIntervalsMs(
      [
        [1000, 3000],
        [2000, 4500],
        [5000, 6000],
      ],
      1000,
      7000,
    );
    expect(covered).toBe(4500);
  });

  it("computeCriticalPathAndBottleneck 识别最长非重叠关键路径及头号瓶颈", () => {
    const { criticalIds, bottleneckSpanId } = computeCriticalPathAndBottleneck([
      { id: "llm-1", startMs: 0, endMs: 1500, durationMs: 1500 },
      { id: "tool-fast", startMs: 1500, endMs: 2200, durationMs: 700 },
      { id: "tool-slow", startMs: 1500, endMs: 5500, durationMs: 4000 },
      { id: "llm-2", startMs: 5500, endMs: 7000, durationMs: 1500 },
    ]);

    expect([...criticalIds].sort()).toEqual(["llm-1", "llm-2", "tool-slow"]);
    expect(bottleneckSpanId).toBe("tool-slow");
  });

  it("端到端合成 LLM 两段、MCP 审批后执行、子代理委派（排除用户分支）与精确 breakdownMs", () => {
    const session = makeSession();
    const steps: AgentStep[] = [
      makeStep({ id: "step-2", seq: 2, role: "assistant" }),
      makeStep({ id: "step-4", seq: 4, role: "assistant" }),
    ];
    const llmCalls: LlmTraceCallItemDto[] = [
      // [0ms, 2000ms]: TTFT 500ms + Gen 1500ms
      makeLlmCall({
        id: "ledger-1",
        stepSeq: 2,
        latencyMs: 2000,
        ttftMs: 500,
        generationDurationMs: 1500,
        estimatedCostMicroUsd: 620,
        createdAt: "2026-12-26T10:00:02.000Z",
      }),
      // [13000ms, 15500ms]: 失败 LLM 调用 2500ms
      makeLlmCall({
        id: "ledger-2",
        stepSeq: 4,
        status: "failed",
        errorKind: "http_429",
        tokensOut: 0,
        latencyMs: 2500,
        ttftMs: null,
        generationDurationMs: null,
        outputTps: null,
        attemptCount: 3,
        retries: 2,
        fallbackHops: 1,
        estimatedCostMicroUsd: 180,
        createdAt: "2026-12-26T10:00:15.500Z",
      }),
    ];

    const approval = makeApproval({
      // 审批等待 [2100ms, 8000ms] = 5900ms (人工 5400ms + 恢复 500ms)
      createdAt: new Date("2026-12-26T10:00:02.100Z"),
      decidedAt: new Date("2026-12-26T10:00:07.500Z"),
      consumedAt: new Date("2026-12-26T10:00:08.000Z"),
    });

    const toolCalls: AgentToolCall[] = [
      // MCP 写工具：审批通过后于 [8000ms, 9200ms] 执行 1200ms
      makeToolCall({
        id: "tc-mcp",
        stepId: "step-2",
        toolCallId: "call_mcp",
        toolName: "call_mcp_tool",
        tier: "write",
        argsJson: { serverId: "srv-1", toolName: "restart_service" },
        approvalId: approval.approvalKey,
        durationMs: 1200,
        createdAt: new Date("2026-12-26T10:00:02.100Z"),
        stateChangedAt: new Date("2026-12-26T10:00:09.200Z"),
        errorMessage:
          "upstream Authorization: Bearer secret-token-99999 failed",
        status: "error",
      }),
      // 并行 spawn_subagent 工具：[9200ms, 9300ms] = 100ms
      makeToolCall({
        id: "tc-spawn",
        stepId: "step-2",
        toolCallId: "call_spawn",
        toolName: "spawn_subagent",
        tier: "read",
        argsJson: { prompt: "check disk" },
        resultJson: { sessionId: SUBAGENT_ID },
        durationMs: 100,
        createdAt: new Date("2026-12-26T10:00:09.200Z"),
        stateChangedAt: new Date("2026-12-26T10:00:09.300Z"),
      }),
    ];

    const childSessions: AgentSession[] = [
      // 真实子代理委派：[9300ms, 12800ms] = 3500ms
      makeSession({
        id: SUBAGENT_ID,
        parentSessionId: SESSION_ID,
        triggerSource: `agent:${SESSION_ID}`,
        contextJson: { subagent: true },
        title: "磁盘诊断子代理",
        status: "succeeded",
        startedAt: new Date("2026-12-26T10:00:09.300Z"),
        finishedAt: new Date("2026-12-26T10:00:12.800Z"),
        createdAt: new Date("2026-12-26T10:00:09.300Z"),
      }),
      // 用户对话分支（非子代理）：必须被排除！
      makeSession({
        id: FORK_BRANCH_ID,
        parentSessionId: SESSION_ID,
        triggerSource: "user:alice",
        contextJson: {
          branchMeta: { forkedFromSessionId: SESSION_ID, forkedAtStepSeq: 2 },
        },
        title: "用户分叉探索",
        status: "succeeded",
        startedAt: new Date("2026-12-26T10:00:05.000Z"),
        finishedAt: new Date("2026-12-26T10:00:14.000Z"),
      }),
    ];

    const result = buildSessionTraceWaterfall({
      session,
      llmTrace: makeLlmTrace(llmCalls),
      steps,
      toolCalls,
      approvals: [approval],
      childSessions,
    });

    expect(result.sessionId).toBe(SESSION_ID);
    expect(result.startedAt).toBe("2026-12-26T10:00:00.000Z");
    expect(result.finishedAt).toBe("2026-12-26T10:00:16.000Z");
    expect(result.totalDurationMs).toBe(16_000);
    expect(result.totalCostMicroUsd).toBe(800);
    // 审批等待 5900ms 是头号瓶颈
    expect(result.bottleneckSpanId).toBe("approval:apr-row-1");

    expect(result.breakdownMs).toEqual({
      llmTtftMs: 500 + 2500,
      llmGenerationMs: 1500,
      toolExecMs: 1200 + 100,
      approvalWaitMs: 5900,
      subagentMs: 3500,
      // 间隙：[2000,2100]=100 + [12800,13000]=200 + [15500,16000]=500 = 800ms
      overheadMs: 800,
    });

    // 用户分叉被排除，总计 6 个 Span：2 LLM + 1 Approval + 2 Tool + 1 Subagent
    expect(result.spans.map((s) => s.id)).toEqual([
      "llm:ledger-1",
      "approval:apr-row-1",
      "tool:tc-mcp",
      "tool:tc-spawn",
      `subagent:${SUBAGENT_ID}`,
      "llm:ledger-2",
    ]);

    const llm1 = result.spans.find((s) => s.id === "llm:ledger-1")!;
    expect(llm1.segments).toEqual([
      { kind: "llm_ttft", offsetMs: 0, durationMs: 500 },
      { kind: "llm_generation", offsetMs: 500, durationMs: 1500 },
    ]);

    const mcpSpan = result.spans.find((s) => s.id === "tool:tc-mcp")!;
    expect(mcpSpan.offsetMs).toBe(8000);
    expect(mcpSpan.durationMs).toBe(1200);
    expect(mcpSpan.label).toBe("MCP · restart_service");
    expect(mcpSpan.tool?.isMcp).toBe(true);
    expect(mcpSpan.tool?.mcpRemoteToolName).toBe("restart_service");
    expect(mcpSpan.parentSpanId).toBe("llm:ledger-1");
    expect(mcpSpan.depth).toBe(1);
    // 敏感 Bearer token 已被脱敏
    expect(mcpSpan.tool?.errorMessage).not.toContain("secret-token-99999");

    const aprSpan = result.spans.find((s) => s.id === "approval:apr-row-1")!;
    expect(aprSpan.isBottleneck).toBe(true);
    expect(aprSpan.isCriticalPath).toBe(true);
    expect(aprSpan.approval?.decisionWaitMs).toBe(5400);
    expect(aprSpan.approval?.resumeWaitMs).toBe(500);

    const subSpan = result.spans.find(
      (s) => s.id === `subagent:${SUBAGENT_ID}`,
    )!;
    expect(subSpan.parentSpanId).toBe("tool:tc-spawn");
    expect(subSpan.depth).toBe(2);

    const failedLlm = result.spans.find((s) => s.id === "llm:ledger-2")!;
    expect(failedLlm.status).toBe("error");
    expect(failedLlm.llm?.isSlowOrFailed).toBe(true);
    expect(failedLlm.stepSeq).toBe(4);
  });

  it("空会话安全返回空 spans 与零值拆解", () => {
    const emptySession = makeSession({
      status: "pending",
      startedAt: null,
      finishedAt: null,
      createdAt: new Date("2026-12-26T10:00:00.000Z"),
    });
    const result = buildSessionTraceWaterfall({
      session: emptySession,
      llmTrace: makeLlmTrace([]),
      steps: [],
      toolCalls: [],
      approvals: [],
      childSessions: [],
    });

    expect(result.spans).toEqual([]);
    expect(result.bottleneckSpanId).toBeNull();
    expect(result.totalDurationMs).toBe(0);
    expect(result.totalCostMicroUsd).toBe(0);
    expect(result.breakdownMs).toEqual({
      llmTtftMs: 0,
      llmGenerationMs: 0,
      toolExecMs: 0,
      approvalWaitMs: 0,
      subagentMs: 0,
      overheadMs: 0,
    });
  });
});

describe("AgentTraceWaterfallService & Controller", () => {
  function createHarness(session: AgentSession = makeSession()) {
    const sessions = {
      requireById: jest.fn(async () => session),
      listSteps: jest.fn(async () => []),
      listToolCalls: jest.fn(async () => []),
      findChildren: jest.fn(async () => []),
    } as unknown as AgentSessionService;

    const llmTrace = {
      getSessionLlmTrace: jest.fn(async () => makeLlmTrace([makeLlmCall()])),
    } as unknown as AgentLlmTraceService;

    const approvals = {
      listForSession: jest.fn(async () => []),
    } as unknown as AgentApprovalsService;

    const service = new AgentTraceWaterfallService(
      sessions,
      llmTrace,
      approvals,
    );
    const controller = new AgentTraceWaterfallController(service);
    return { service, controller, sessions, llmTrace, approvals };
  }

  it("属主、只读交接接收人与管理员均可访问，非属主与匿名同形 404 且短路下游查询", async () => {
    const { service, llmTrace, sessions, approvals } = createHarness();

    await expect(
      service.getSessionTraceWaterfall(SESSION_ID, OWNER_USER),
    ).resolves.toMatchObject({
      sessionId: SESSION_ID,
      bottleneckSpanId: "llm:ledger-1",
    });

    await expect(
      service.getSessionTraceWaterfall(SESSION_ID, ASSIGNED_USER),
    ).resolves.toMatchObject({ sessionId: SESSION_ID });

    await expect(
      service.getSessionTraceWaterfall(SESSION_ID, ADMIN_USER),
    ).resolves.toMatchObject({ sessionId: SESSION_ID });

    jest.clearAllMocks();

    await expect(
      service.getSessionTraceWaterfall(SESSION_ID, OTHER_USER),
    ).rejects.toBeInstanceOf(NotFoundException);

    await expect(
      service.getSessionTraceWaterfall(SESSION_ID, null),
    ).rejects.toBeInstanceOf(NotFoundException);

    // 鉴权失败时绝不触达任何下游表查询
    expect(llmTrace.getSessionLlmTrace).not.toHaveBeenCalled();
    expect(sessions.listSteps).not.toHaveBeenCalled();
    expect(sessions.listToolCalls).not.toHaveBeenCalled();
    expect(approvals.listForSession).not.toHaveBeenCalled();
    expect(sessions.findChildren).not.toHaveBeenCalled();
  });

  it("Controller 绑定 JwtAuthGuard、无 @Roles 共存且正确透传当前用户", async () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      AgentTraceWaterfallController,
    );
    expect(guards).toEqual([JwtAuthGuard]);
    expect(
      Reflect.getMetadata(ROLES_KEY, AgentTraceWaterfallController),
    ).toBeUndefined();

    const { controller } = createHarness();
    const res = await controller.getTraceWaterfall(SESSION_ID, OWNER_USER);
    expect(res.sessionId).toBe(SESSION_ID);
    expect(res.spans).toHaveLength(1);
  });
});
