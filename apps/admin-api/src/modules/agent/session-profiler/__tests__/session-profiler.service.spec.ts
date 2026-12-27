import "reflect-metadata";
import { createHash } from "crypto";
import { NotFoundException, RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from "@nestjs/common/constants";
import type { DataSource, Repository } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentApproval } from "../../entities/agent-approval.entity";
import type { AgentSession } from "../../entities/agent-session.entity";
import type { AgentStep } from "../../entities/agent-step.entity";
import type { AgentToolCall } from "../../entities/agent-tool-call.entity";
import { SessionProfilerController } from "../session-profiler.controller";
import { SessionProfilerService } from "../session-profiler.service";
import {
  SESSION_PROFILE_EXPORT_SCHEMA_VERSION,
  SESSION_PROFILE_SCHEMA_VERSION,
  type SessionProfilerApprovalInput,
  type SessionProfilerSessionInput,
  type SessionProfilerStepInput,
  type SessionProfilerToolCallInput,
  type SessionProfilerUsageRowInput,
} from "../session-profiler.types";
import {
  buildSessionFlamegraph,
  computeMarkdownSha256,
  computeSessionProfileSha256,
  renderSessionProfileMarkdown,
} from "../session-profiler.util";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const BASE_TIME = Date.parse("2026-12-20T10:00:00.000Z");

function ts(offsetMs: number): Date {
  return new Date(BASE_TIME + offsetMs);
}

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.test",
  role: UserRole.ADMIN,
  isActive: true,
};

const OWNER_USER: AuthUser = {
  id: 10,
  username: "alice",
  email: "alice@example.test",
  role: UserRole.USER,
  isActive: true,
};

const ASSIGNEE_USER: AuthUser = {
  id: 42,
  username: "bob",
  email: "bob@example.test",
  role: UserRole.USER,
  isActive: true,
};

const OUTSIDER_USER: AuthUser = {
  id: 99,
  username: "mallory",
  email: "mallory@example.test",
  role: UserRole.USER,
  isActive: true,
};

function makeSession(
  overrides: Partial<
    SessionProfilerSessionInput & {
      createdBy?: string | null;
      assignedToUserId?: number | null;
    }
  > = {},
): SessionProfilerSessionInput & {
  createdBy: string | null;
  assignedToUserId: number | null;
} {
  return {
    id: SESSION_ID,
    kind: "incident",
    status: "completed",
    title: "Investigate checkout latency spike",
    startedAt: ts(0),
    finishedAt: ts(85_000),
    createdAt: ts(0),
    updatedAt: ts(85_000),
    totalSteps: 4,
    totalTokensIn: 30_000,
    totalTokensOut: 1_200,
    totalToolCalls: 6,
    createdBy: "user:alice",
    assignedToUserId: 42,
    ...overrides,
  };
}

describe("buildSessionFlamegraph (pure engine)", () => {
  it("builds ordered 4-lane flamegraph spans, tool bottlenecks, token/cache curve, and deterministic profileSha256", () => {
    const session = makeSession();
    const steps: SessionProfilerStepInput[] = [
      {
        id: "step-u1",
        seq: 1,
        role: "user",
        tokensIn: 0,
        tokensOut: 0,
        latencyMs: 0,
        provider: null,
        model: null,
        costMicroUsd: null,
        createdAt: ts(100),
      },
      {
        id: "step-a2",
        seq: 2,
        role: "assistant",
        tokensIn: 2_000,
        tokensOut: 300,
        latencyMs: 1_200,
        provider: "openai",
        model: "gpt-5-mini",
        costMicroUsd: 1_500,
        createdAt: ts(2_200),
      },
      {
        id: "step-a3",
        seq: 3,
        role: "assistant",
        tokensIn: 6_000,
        tokensOut: 400,
        latencyMs: 1_800,
        provider: "openai",
        model: "gpt-5-mini",
        costMicroUsd: 4_500,
        createdAt: ts(10_000),
      },
      {
        id: "step-a4",
        seq: 4,
        role: "assistant",
        tokensIn: 14_000,
        tokensOut: 500,
        latencyMs: 2_500,
        provider: "openai",
        model: "gpt-5-mini",
        costMicroUsd: 9_000,
        createdAt: ts(84_000),
      },
    ];

    const toolCalls: SessionProfilerToolCallInput[] = [
      {
        id: "tc-1",
        stepId: "step-a2",
        toolName: "list_tasks",
        tier: "read",
        status: "ok",
        errorMessage: null,
        approvalId: null,
        durationMs: 400,
        stateChangedAt: ts(2_700),
        createdAt: ts(2_300),
      },
      {
        id: "tc-2",
        stepId: "step-a2",
        toolName: "query_logs",
        tier: "read",
        status: "timeout",
        errorMessage: "upstream query timed out",
        approvalId: null,
        durationMs: 3_000,
        stateChangedAt: ts(5_800),
        createdAt: ts(2_800),
      },
      {
        id: "tc-3",
        stepId: "step-a3",
        toolName: "query_logs",
        tier: "read",
        status: "error",
        errorMessage: "HTTP 503 service unavailable",
        approvalId: null,
        durationMs: 1_200,
        stateChangedAt: ts(11_400),
        createdAt: ts(10_200),
      },
      {
        id: "tc-4",
        stepId: "step-a3",
        toolName: "query_logs",
        tier: "read",
        status: "ok",
        errorMessage: null,
        approvalId: null,
        durationMs: 800,
        stateChangedAt: ts(13_200),
        createdAt: ts(12_400),
      },
      {
        id: "tc-5",
        stepId: "step-a4",
        toolName: "restart_service",
        tier: "write",
        status: "ok",
        errorMessage: null,
        approvalId: "apr-key-1",
        durationMs: 1_500,
        stateChangedAt: ts(81_500),
        createdAt: ts(20_000),
      },
    ];

    const usageRows: SessionProfilerUsageRowInput[] = [
      {
        id: "u-1",
        purpose: "agent",
        providerId: "openai",
        model: "gpt-5-mini",
        status: "succeeded",
        tokensIn: "2000",
        tokensOut: "300",
        cachedTokens: "200",
        callCount: 1,
        latencyMs: 1_200,
        errorKind: null,
        stepSeq: 2,
        attemptCount: 1,
        createdAt: ts(2_200),
      },
      {
        id: "u-2-fail",
        purpose: "agent",
        providerId: "openai",
        model: "gpt-5-mini",
        status: "failed",
        tokensIn: "6000",
        tokensOut: "0",
        cachedTokens: "0",
        callCount: 1,
        latencyMs: 500,
        errorKind: "http_429",
        stepSeq: 3,
        attemptCount: 1,
        createdAt: ts(7_000),
      },
      {
        id: "u-2-ok",
        purpose: "agent",
        providerId: "openai",
        model: "gpt-5-mini",
        status: "succeeded",
        tokensIn: "6000",
        tokensOut: "400",
        cachedTokens: "600",
        callCount: 1,
        latencyMs: 1_800,
        errorKind: null,
        stepSeq: 3,
        attemptCount: 1,
        createdAt: ts(10_000),
      },
      {
        id: "u-3-ok",
        purpose: "agent",
        providerId: "openai",
        model: "gpt-5-mini",
        status: "succeeded",
        tokensIn: "14000",
        tokensOut: "500",
        cachedTokens: "1200",
        callCount: 1,
        latencyMs: 2_500,
        errorKind: null,
        stepSeq: 4,
        attemptCount: 1,
        createdAt: ts(84_000),
      },
    ];

    const approvals: SessionProfilerApprovalInput[] = [
      {
        id: "apr-row-1",
        approvalKey: "apr-key-1",
        toolName: "restart_service",
        status: "consumed",
        scope: "once",
        createdAt: ts(20_000),
        decidedAt: ts(80_000),
        consumedAt: ts(80_050),
      },
    ];

    const resultA = buildSessionFlamegraph({
      session,
      steps,
      toolCalls,
      usageRows,
      approvals,
      now: ts(90_000),
    });
    const resultB = buildSessionFlamegraph({
      session,
      steps,
      toolCalls,
      usageRows,
      approvals,
      now: ts(120_000),
    });

    // Deterministic SHA-256 excludes generatedAt
    expect(resultA.schemaVersion).toBe(SESSION_PROFILE_SCHEMA_VERSION);
    expect(resultA.profileSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(resultA.profileSha256).toBe(resultB.profileSha256);

    // Recomputing canonical SHA-256 from response fields matches byte-for-byte
    const recomputed = computeSessionProfileSha256({
      schemaVersion: resultA.schemaVersion,
      session: resultA.session,
      summary: resultA.summary,
      spans: resultA.spans,
      toolBottlenecks: resultA.toolBottlenecks,
      tokenCurve: resultA.tokenCurve,
      optimizationHints: resultA.optimizationHints,
      degradedSources: resultA.degradedSources,
    });
    expect(recomputed).toBe(resultA.profileSha256);

    // All 4 lanes are represented and spans are ordered by offsetMs ASC
    const lanes = new Set(resultA.spans.map((s) => s.lane));
    expect(lanes).toEqual(
      new Set(["llm_turn", "tool_call", "approval_wait", "retry_gap"]),
    );
    for (let i = 1; i < resultA.spans.length; i++) {
      expect(resultA.spans[i].offsetMs).toBeGreaterThanOrEqual(
        resultA.spans[i - 1].offsetMs,
      );
    }

    // Parenting: tool_call spans reference parent llm_turn span
    const tc1Span = resultA.spans.find((s) => s.spanId === "tool:tc-1");
    expect(tc1Span).toBeDefined();
    expect(tc1Span?.parentId).toBe("llm:step-2");
    expect(tc1Span?.toolName).toBe("list_tasks");

    // Approval wait = 60_000 ms
    const approvalSpan = resultA.spans.find(
      (s) => s.lane === "approval_wait" && s.toolName === "restart_service",
    );
    expect(approvalSpan?.durationMs).toBe(60_000);
    expect(approvalSpan?.status).toBe("ok");

    // Retry gaps cover both LLM retry (7_000 -> 8_200 = 1_200ms) and tool retries on query_logs
    const retrySpans = resultA.spans.filter((s) => s.lane === "retry_gap");
    expect(retrySpans.length).toBeGreaterThanOrEqual(3);

    // Tool bottleneck leaderboard sorted by totalMs DESC
    expect(resultA.toolBottlenecks.map((t) => t.toolName)).toEqual([
      "query_logs",
      "restart_service",
      "list_tasks",
    ]);
    const queryLogs = resultA.toolBottlenecks[0];
    expect(queryLogs.callCount).toBe(3);
    expect(queryLogs.errorCount).toBe(2);
    expect(queryLogs.errorRatePct).toBe(66.67);
    expect(queryLogs.totalMs).toBe(5_000);
    expect(queryLogs.avgMs).toBe(1_666.67);
    expect(queryLogs.p95Ms).toBe(3_000);
    expect(queryLogs.maxMs).toBe(3_000);
    expect(queryLogs.shareOfToolTimePct).toBe(72.46);

    // Per-turn token growth & cache hit curve
    expect(resultA.tokenCurve).toHaveLength(3);
    expect(resultA.tokenCurve[0]).toMatchObject({
      stepSeq: 2,
      tokensIn: 2_000,
      cumulativeTokensIn: 2_000,
      tokensOut: 300,
      cacheReadTokens: 200,
      cacheHitPct: 10,
      costMicroUsd: 1_500,
    });
    expect(resultA.tokenCurve[2]).toMatchObject({
      stepSeq: 4,
      tokensIn: 14_000,
      cumulativeTokensIn: 22_000,
      tokensOut: 500,
      cacheReadTokens: 1_200,
      cacheHitPct: 8.57,
      costMicroUsd: 9_000,
      cumulativeCostMicroUsd: 15_000,
    });

    // Summary totals
    expect(resultA.summary.totalTokensIn).toBe(22_000);
    expect(resultA.summary.totalTokensOut).toBe(1_200);
    expect(resultA.summary.totalCacheReadTokens).toBe(2_000);
    expect(resultA.summary.overallCacheHitPct).toBe(9.09);
    expect(resultA.summary.totalCostMicroUsd).toBe(15_000);
    expect(resultA.summary.bottleneckToolName).toBe("query_logs");
    expect(resultA.summary.usageLedgerAvailable).toBe(true);

    // Optimization hints include high_retry_tool, low_prompt_cache_hit, context_bloat_growth, long_approval_wait
    const hintCodes = resultA.optimizationHints.map((h) => h.code);
    expect(hintCodes).toContain("high_retry_tool");
    expect(hintCodes).toContain("low_prompt_cache_hit");
    expect(hintCodes).toContain("context_bloat_growth");
    expect(hintCodes).toContain("long_approval_wait");
  });

  it("emits serial_read_batch_candidate recommending PTC across consecutive read-only turns", () => {
    const session = makeSession({ finishedAt: ts(15_000) });
    const steps: SessionProfilerStepInput[] = [
      {
        id: "s1",
        seq: 1,
        role: "assistant",
        tokensIn: 1_500,
        tokensOut: 120,
        latencyMs: 500,
        createdAt: ts(1_000),
      },
      {
        id: "s2",
        seq: 2,
        role: "assistant",
        tokensIn: 1_800,
        tokensOut: 120,
        latencyMs: 500,
        createdAt: ts(3_000),
      },
      {
        id: "s3",
        seq: 3,
        role: "assistant",
        tokensIn: 2_100,
        tokensOut: 120,
        latencyMs: 500,
        createdAt: ts(5_000),
      },
      {
        id: "s4",
        seq: 4,
        role: "assistant",
        tokensIn: 2_400,
        tokensOut: 120,
        latencyMs: 500,
        createdAt: ts(7_000),
      },
    ];
    const toolCalls: SessionProfilerToolCallInput[] = [
      {
        id: "r1",
        stepId: "s1",
        toolName: "list_tasks",
        tier: "read",
        status: "ok",
        durationMs: 120,
        createdAt: ts(1_100),
      },
      {
        id: "r2",
        stepId: "s2",
        toolName: "get_execution_summary",
        tier: "read",
        status: "ok",
        durationMs: 180,
        createdAt: ts(3_100),
      },
      {
        id: "r3",
        stepId: "s3",
        toolName: "search_kb",
        tier: "read",
        status: "ok",
        durationMs: 220,
        createdAt: ts(5_100),
      },
      {
        id: "r4",
        stepId: "s4",
        toolName: "get_fleet_clashes",
        tier: "read",
        status: "ok",
        durationMs: 150,
        createdAt: ts(7_100),
      },
    ];

    const profile = buildSessionFlamegraph({
      session,
      steps,
      toolCalls,
      usageRows: [],
      degradedSources: ["ai_usage_ledger"],
    });

    const ptcHint = profile.optimizationHints.find(
      (h) => h.code === "serial_read_batch_candidate",
    );
    expect(ptcHint).toBeDefined();
    expect(ptcHint?.recommendation).toContain("PTC");
    expect(ptcHint?.evidence.serialReadTurns).toBe(4);
    expect(ptcHint?.evidence.estimatedSavedTurns).toBe(3);

    // Must NOT emit false-positive low_prompt_cache_hit when ai_usage_ledger degraded
    expect(
      profile.optimizationHints.some((h) => h.code === "low_prompt_cache_hit"),
    ).toBe(false);
    expect(profile.summary.usageLedgerAvailable).toBe(false);
  });

  it("derives approval_wait spans from AgentToolCall alone when approvals list is omitted", () => {
    const session = makeSession({ finishedAt: ts(50_000) });
    const steps: SessionProfilerStepInput[] = [
      {
        id: "s1",
        seq: 1,
        role: "assistant",
        tokensIn: 1_000,
        tokensOut: 100,
        latencyMs: 800,
        createdAt: ts(1_000),
      },
    ];
    const toolCalls: SessionProfilerToolCallInput[] = [
      {
        id: "tc-approve",
        stepId: "s1",
        toolName: "deploy_release",
        tier: "dangerous",
        status: "ok",
        approvalId: "apr-fallback-1",
        durationMs: 2_000,
        createdAt: ts(2_000),
        stateChangedAt: ts(44_000),
      },
    ];

    const profile = buildSessionFlamegraph({
      session,
      steps,
      toolCalls,
      usageRows: [],
    });

    const approvalWait = profile.spans.find((s) => s.lane === "approval_wait");
    expect(approvalWait).toBeDefined();
    // stateChangedAt (44s) - createdAt (2s) - execDuration (2s) = 40_000ms wait
    expect(approvalWait?.durationMs).toBe(40_000);
    expect(approvalWait?.toolName).toBe("deploy_release");
    expect(
      profile.optimizationHints.some((h) => h.code === "long_approval_wait"),
    ).toBe(true);
  });

  it("scrubs secrets from title/tool errors and never leaks raw prompts or secrets into spans or Markdown", () => {
    const secretOpenAi = "sk-testSecretKeyValue9988776655";
    const secretBearer =
      "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.signatureTokenPayload1234";
    const secretEnv = "DB_PASSWORD=super_secret_prod_pwd";
    const rawPromptSentinel = "TOP_SECRET_USER_PROMPT_SHOULD_NEVER_APPEAR";
    const rawArgsSentinel = "TOP_SECRET_TOOL_ARG_PAYLOAD";

    const session = makeSession({
      title: `Debug prod with ${secretOpenAi} and ${secretEnv}`,
    });
    const steps = [
      {
        id: "s1",
        seq: 1,
        role: "assistant",
        content: rawPromptSentinel,
        reasoning: rawPromptSentinel,
        tokensIn: 1_200,
        tokensOut: 200,
        latencyMs: 900,
        provider: "openai",
        model: "gpt-5-mini",
        costMicroUsd: 500,
        createdAt: ts(2_000),
      },
    ] as unknown as SessionProfilerStepInput[];

    const toolCalls = [
      {
        id: "tc-secret",
        stepId: "s1",
        toolName: "http_probe",
        tier: "read",
        status: "error",
        argsJson: { secret: rawArgsSentinel },
        resultJson: { body: rawArgsSentinel },
        errorMessage: `Auth failed using ${secretBearer} and ${secretOpenAi}`,
        durationMs: 350,
        createdAt: ts(2_100),
      },
    ] as unknown as SessionProfilerToolCallInput[];

    const profile = buildSessionFlamegraph({
      session,
      steps,
      toolCalls,
      usageRows: [],
    });

    const markdown = renderSessionProfileMarkdown(profile);
    const serialized = JSON.stringify(profile) + "\n" + markdown;

    expect(serialized).not.toContain(secretOpenAi);
    expect(serialized).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(serialized).not.toContain("super_secret_prod_pwd");
    expect(serialized).not.toContain(rawPromptSentinel);
    expect(serialized).not.toContain(rawArgsSentinel);

    // profileSha256 (64-char hex) MUST remain intact in Markdown (not redacted!)
    expect(markdown).toContain(`\`${profile.profileSha256}\``);
  });
});

describe("SessionProfilerService", () => {
  function createHarness(
    opts: {
      session?: ReturnType<typeof makeSession> | null;
      steps?: SessionProfilerStepInput[];
      toolCalls?: SessionProfilerToolCallInput[];
      approvals?: SessionProfilerApprovalInput[];
      approvalsError?: Error;
      usageQueryImpl?: (sql: string, params?: unknown[]) => Promise<unknown>;
      omitDataSource?: boolean;
    } = {},
  ) {
    const sessionRow =
      opts.session === undefined ? makeSession() : opts.session;

    const sessionRepo = {
      findOne: jest.fn().mockResolvedValue(sessionRow),
    } as unknown as Repository<AgentSession>;

    const stepRepo = {
      find: jest.fn().mockResolvedValue(
        opts.steps ?? [
          {
            id: "s1",
            seq: 1,
            role: "assistant",
            tokensIn: 1_000,
            tokensOut: 200,
            latencyMs: 600,
            provider: "openai",
            model: "gpt-5-mini",
            costMicroUsd: 800,
            createdAt: ts(1_000),
          },
        ],
      ),
    } as unknown as Repository<AgentStep>;

    const toolCallRepo = {
      find: jest.fn().mockResolvedValue(
        opts.toolCalls ?? [
          {
            id: "tc-1",
            stepId: "s1",
            toolName: "list_tasks",
            tier: "read",
            status: "ok",
            errorMessage: null,
            approvalId: null,
            durationMs: 250,
            stateChangedAt: ts(1_350),
            createdAt: ts(1_100),
          },
        ],
      ),
    } as unknown as Repository<AgentToolCall>;

    const approvalRepo = {
      find: opts.approvalsError
        ? jest.fn().mockRejectedValue(opts.approvalsError)
        : jest.fn().mockResolvedValue(opts.approvals ?? []),
    } as unknown as Repository<AgentApproval>;

    const defaultUsageQuery = jest.fn().mockResolvedValue([
      {
        id: "u1",
        purpose: "agent",
        providerId: "openai",
        model: "gpt-5-mini",
        status: "succeeded",
        tokensIn: "1000",
        tokensOut: "200",
        cachedTokens: "500",
        callCount: 1,
        latencyMs: 600,
        errorKind: null,
        stepSeq: 1,
        attemptCount: 1,
        createdAt: ts(1_000),
      },
    ]);

    const dataSource = opts.omitDataSource
      ? null
      : ({
          query: opts.usageQueryImpl
            ? jest.fn(opts.usageQueryImpl)
            : defaultUsageQuery,
        } as unknown as DataSource);

    const service = new SessionProfilerService(
      sessionRepo,
      stepRepo,
      toolCallRepo,
      approvalRepo,
      dataSource,
    );

    return {
      service,
      sessionRepo,
      stepRepo,
      toolCallRepo,
      approvalRepo,
      dataSource,
    };
  }

  it("enforces fail-closed read ownership (rejects null, undefined, outsider USER, and missing session with identical 404)", async () => {
    const h = createHarness();

    await expect(h.service.getSessionProfile(SESSION_ID, null)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      h.service.getSessionProfile(SESSION_ID, undefined),
    ).rejects.toThrow(NotFoundException);
    await expect(
      h.service.getSessionProfile(SESSION_ID, OUTSIDER_USER),
    ).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });

    // Unauthorized callers must NOT trigger downstream step/tool/usage queries
    expect(h.stepRepo.find).not.toHaveBeenCalled();
    expect(h.toolCallRepo.find).not.toHaveBeenCalled();
    expect(h.dataSource?.query).not.toHaveBeenCalled();

    // Missing session returns identical AGENT_SESSION_NOT_FOUND
    const missing = createHarness({ session: null });
    await expect(
      missing.service.getSessionProfile(SESSION_ID, ADMIN_USER),
    ).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
  });

  it("allows owner USER, read-handoff assignee USER, and ADMIN", async () => {
    const h = createHarness();

    const ownerProfile = await h.service.getSessionProfile(
      SESSION_ID,
      OWNER_USER,
    );
    const assigneeProfile = await h.service.getSessionProfile(
      SESSION_ID,
      ASSIGNEE_USER,
    );
    const adminProfile = await h.service.getSessionProfile(
      SESSION_ID,
      ADMIN_USER,
    );

    expect(ownerProfile.session.sessionId).toBe(SESSION_ID);
    expect(assigneeProfile.profileSha256).toBe(ownerProfile.profileSha256);
    expect(adminProfile.profileSha256).toBe(ownerProfile.profileSha256);
    expect(ownerProfile.summary.overallCacheHitPct).toBe(50);
  });

  it("falls back to base ai_usage_ledger columns on PG 42703 without degrading", async () => {
    let calls = 0;
    const h = createHarness({
      usageQueryImpl: async (sql: string) => {
        calls += 1;
        if (calls === 1) {
          expect(sql).toContain('"stepSeq"');
          const err = new Error('column "stepSeq" does not exist') as Error & {
            code: string;
          };
          err.code = "42703";
          throw err;
        }
        expect(sql).not.toContain('"stepSeq"');
        return [
          {
            id: "u-base",
            purpose: "agent",
            providerId: "openai",
            model: "gpt-5-mini",
            status: "succeeded",
            tokensIn: "1000",
            tokensOut: "200",
            cachedTokens: "400",
            callCount: 1,
            latencyMs: 600,
            errorKind: null,
            createdAt: ts(1_000),
          },
        ];
      },
    });

    const profile = await h.service.getSessionProfile(SESSION_ID, OWNER_USER);
    expect(calls).toBe(2);
    expect(profile.degradedSources).toEqual([]);
    expect(profile.summary.usageLedgerAvailable).toBe(true);
    expect(profile.summary.totalCacheReadTokens).toBe(400);
  });

  it("fails open cleanly when ai_usage_ledger or agent_approvals query degrades", async () => {
    const h = createHarness({
      usageQueryImpl: async () => {
        const err = new Error(
          'relation "ai_usage_ledger" does not exist',
        ) as Error & {
          code: string;
        };
        err.code = "42P01";
        throw err;
      },
      approvalsError: new Error('relation "agent_approvals" does not exist'),
    });

    const profile = await h.service.getSessionProfile(SESSION_ID, OWNER_USER);
    expect(profile.degradedSources).toEqual([
      "agent_approvals",
      "ai_usage_ledger",
    ]);
    expect(profile.summary.usageLedgerAvailable).toBe(false);
    expect(profile.spans.length).toBe(2); // 1 llm_turn + 1 tool_call
  });

  it("exports deterministic scrubbed Markdown + JSON summary with matching profileSha256 and markdownSha256", async () => {
    const h = createHarness();

    const profile = await h.service.getSessionProfile(SESSION_ID, OWNER_USER);
    const exported = await h.service.exportSessionProfile(
      SESSION_ID,
      OWNER_USER,
    );

    expect(exported.schemaVersion).toBe(SESSION_PROFILE_EXPORT_SCHEMA_VERSION);
    expect(exported.sessionId).toBe(SESSION_ID);
    expect(exported.filename).toBe("session-profile-11111111.md");
    expect(exported.profileSha256).toBe(profile.profileSha256);

    const expectedMdSha = createHash("sha256")
      .update(exported.markdown, "utf8")
      .digest("hex");
    expect(exported.markdownSha256).toBe(expectedMdSha);
    expect(exported.markdownSha256).toBe(
      computeMarkdownSha256(exported.markdown),
    );
    expect(exported.markdown).toContain(
      `# Session Execution Profile — ${SESSION_ID}`,
    );
    expect(exported.markdown).toContain(`\`${profile.profileSha256}\``);
  });
});

describe("SessionProfilerController metadata & authz invariants", () => {
  it("declares @Controller('agent/session-profiler'), @UseGuards(JwtAuthGuard), @Roles(ADMIN, USER), NO @WriteGuard, NO @Public, and ParseUuidShapePipe", () => {
    const ctrlPath = Reflect.getMetadata(
      PATH_METADATA,
      SessionProfilerController,
    );
    expect(ctrlPath).toBe("agent/session-profiler");

    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      SessionProfilerController,
    );
    expect(guards).toContain(JwtAuthGuard);

    const roles = Reflect.getMetadata(ROLES_KEY, SessionProfilerController);
    expect(roles).toEqual([UserRole.ADMIN, UserRole.USER]);

    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, SessionProfilerController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, SessionProfilerController),
    ).toBeUndefined();

    const proto = SessionProfilerController.prototype;
    for (const handlerName of [
      "exportSessionProfile",
      "getSessionProfile",
    ] as const) {
      const handler = proto[handlerName];
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
        RequestMethod.GET,
      );
      expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toBeUndefined();
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();

      const argsMeta = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        SessionProfilerController,
        handlerName,
      ) as Record<string, { pipes?: unknown[] }>;
      const allPipes = Object.values(argsMeta).flatMap((a) => a.pipes ?? []);
      expect(allPipes).toContain(ParseUuidShapePipe);
    }

    expect(Reflect.getMetadata(PATH_METADATA, proto.exportSessionProfile)).toBe(
      ":sessionId/export",
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.getSessionProfile)).toBe(
      ":sessionId",
    );
  });

  it("delegates controller calls with fail-closed null fallback when user is omitted", async () => {
    const getSessionProfile = jest.fn().mockResolvedValue({ ok: "profile" });
    const exportSessionProfile = jest.fn().mockResolvedValue({ ok: "export" });
    const controller = new SessionProfilerController({
      getSessionProfile,
      exportSessionProfile,
    } as unknown as SessionProfilerService);

    await controller.getSessionProfile(SESSION_ID, undefined);
    expect(getSessionProfile).toHaveBeenCalledWith(SESSION_ID, null);

    await controller.exportSessionProfile(SESSION_ID, OWNER_USER);
    expect(exportSessionProfile).toHaveBeenCalledWith(SESSION_ID, OWNER_USER);
  });
});
