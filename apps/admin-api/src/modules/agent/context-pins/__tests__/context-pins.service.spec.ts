import {
  BadRequestException,
  HttpStatus,
  NotFoundException,
  RequestMethod,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import type { Repository } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type {
  AuditLogPayload,
  AuditService,
} from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSession } from "../../entities/agent-session.entity";
import type {
  AgentStep,
  AgentStepRole,
} from "../../entities/agent-step.entity";
import { ContextPinsController } from "../context-pins.controller";
import { ContextPinsService } from "../context-pins.service";
import {
  buildSessionPackingItems,
  computeSessionTokenBreakdown,
  extractPinnedContextItems,
  simulateContextPacking,
  simulateMultiWindowPacking,
  TOKENS_PER_TOOL_SCHEMA_EST,
  type ContextPackItemInput,
  type PinnedContextItem,
} from "../context-pins.util";
import {
  DEFAULT_RESERVED_OUTPUT_TOKENS,
  MAX_PINNED_CONTENT_CHARS,
  MAX_PINNED_CONTEXT_ITEMS,
  STANDARD_CONTEXT_WINDOWS,
  type PinnedContextItemInputDto,
} from "../dto/context-pins.dto";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const MISSING_SESSION_ID = "99999999-9999-4999-8999-999999999999";

function stepUuid(n: number): string {
  return `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
}

const OWNER_USER: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const HANDOVER_USER: AuthUser = {
  id: 202,
  username: "carol",
  email: "carol@example.com",
  role: UserRole.USER,
  isActive: true,
};

const OTHER_USER: AuthUser = {
  id: 303,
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

function makeStep(seq: number, overrides: Partial<AgentStep> = {}): AgentStep {
  return {
    id: overrides.id ?? stepUuid(seq),
    sessionId: overrides.sessionId ?? SESSION_ID,
    seq,
    role: (overrides.role ??
      (seq % 2 === 1 ? "user" : "assistant")) as AgentStepRole,
    content:
      overrides.content !== undefined
        ? overrides.content
        : `Step ${seq} message content for testing.`,
    reasoning: overrides.reasoning ?? null,
    toolCallsJson: overrides.toolCallsJson ?? null,
    toolCallId: overrides.toolCallId ?? null,
    tokensIn: overrides.tokensIn ?? 0,
    tokensOut: overrides.tokensOut ?? 0,
    latencyMs: overrides.latencyMs ?? 0,
    provider: overrides.provider ?? null,
    model: overrides.model ?? null,
    costMicroUsd: overrides.costMicroUsd ?? null,
    promptVersion: overrides.promptVersion ?? null,
    summary: overrides.summary ?? null,
    clientMessageId: overrides.clientMessageId ?? null,
    createdAt: overrides.createdAt ?? new Date("2026-10-01T00:00:00.000Z"),
  };
}

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: overrides.id ?? SESSION_ID,
    createdBy:
      overrides.createdBy !== undefined ? overrides.createdBy : "user:alice",
    assignedToUserId:
      overrides.assignedToUserId !== undefined
        ? overrides.assignedToUserId
        : HANDOVER_USER.id,
    kind: overrides.kind ?? "incident",
    status: overrides.status ?? "running",
    title: overrides.title ?? "排查生产 API 延迟升高",
    titleSource: overrides.titleSource ?? "user",
    titleGeneratedAt: overrides.titleGeneratedAt ?? null,
    titleMessageSeqs: overrides.titleMessageSeqs ?? [],
    triggerSource: overrides.triggerSource ?? "user:101",
    parentSessionId: overrides.parentSessionId ?? null,
    contextJson:
      overrides.contextJson !== undefined
        ? overrides.contextJson
        : {
            goal: "定位订单接口 P99 飙升根因",
            employeeId: "emp-001",
            compactionPinnedStepIds: [stepUuid(1)],
          },
    reviewKey: overrides.reviewKey ?? null,
    scopeJson: overrides.scopeJson ?? null,
    budgetJson: overrides.budgetJson ?? {
      maxSteps: 30,
      maxTokens: 128000,
      wallClockMs: 600000,
      maxToolCalls: 40,
    },
    resultJson: overrides.resultJson ?? null,
    summary: overrides.summary ?? null,
    totalSteps: overrides.totalSteps ?? 4,
    totalTokensIn: overrides.totalTokensIn ?? 0,
    totalTokensOut: overrides.totalTokensOut ?? 0,
    totalToolCalls: overrides.totalToolCalls ?? 0,
    errorMessage: overrides.errorMessage ?? null,
    autoResumeCount: overrides.autoResumeCount ?? 0,
    backlogReenqueueCount: overrides.backlogReenqueueCount ?? 0,
    contextFoldStreak: overrides.contextFoldStreak ?? 0,
    contextFoldLedger: overrides.contextFoldLedger ?? null,
    waitingFor: overrides.waitingFor ?? null,
    subagentTimeoutAt: overrides.subagentTimeoutAt ?? null,
    startedAt: overrides.startedAt ?? new Date("2026-10-01T00:00:00.000Z"),
    finishedAt: overrides.finishedAt ?? null,
    createdAt: overrides.createdAt ?? new Date("2026-10-01T00:00:00.000Z"),
    updatedAt: overrides.updatedAt ?? new Date("2026-10-01T00:00:00.000Z"),
    cancelledBy: overrides.cancelledBy ?? null,
    cancelReason: overrides.cancelReason ?? null,
    cancelReasonDetail: overrides.cancelReasonDetail ?? null,
  };
}

interface QueryRecord {
  sql: string;
  params: unknown[];
}

function createHarness(
  options: {
    session?: AgentSession | null;
    steps?: AgentStep[];
    auditShouldThrow?: boolean;
  } = {},
) {
  let storedSession: AgentSession | null =
    options.session !== undefined ? options.session : makeSession();
  const storedSteps: AgentStep[] = options.steps ?? [
    makeStep(1, { role: "user", content: "请排查网关超时告警" }),
    makeStep(2, {
      role: "assistant",
      content: "先拉取知识库预案并检查节点指标",
      toolCallsJson: [
        { id: "call-kb-1", function: { name: "kb_search", arguments: "{}" } },
        {
          id: "call-exec-1",
          function: { name: "inspect_executor", arguments: "{}" },
        },
      ],
    }),
    makeStep(3, {
      role: "tool",
      toolCallId: "call-kb-1",
      content:
        "知识库预案：当 P99 超过 2s 时优先核查数据库连接池与慢查询日志。",
    }),
    makeStep(4, {
      role: "tool",
      toolCallId: "call-exec-1",
      content: "executor-03 CPU=84%, active_conns=198/200",
    }),
  ];
  const queries: QueryRecord[] = [];
  const auditLogs: AuditLogPayload[] = [];

  const sessionsRepo = {
    findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
      if (storedSession && storedSession.id === where.id) {
        return {
          ...storedSession,
          contextJson: storedSession.contextJson
            ? JSON.parse(JSON.stringify(storedSession.contextJson))
            : storedSession.contextJson,
        };
      }
      return null;
    }),
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });
      if (
        storedSession &&
        params[0] === storedSession.id &&
        sql.includes("jsonb_set") &&
        sql.includes("{pinnedContextItems}")
      ) {
        const baseObj =
          storedSession.contextJson &&
          typeof storedSession.contextJson === "object" &&
          !Array.isArray(storedSession.contextJson)
            ? { ...storedSession.contextJson }
            : {};
        baseObj.pinnedContextItems = JSON.parse(String(params[1]));
        storedSession = {
          ...storedSession,
          contextJson: baseObj,
          updatedAt: new Date(),
        };
      }
      return [];
    }),
  } as unknown as Repository<AgentSession>;

  const stepsRepo = {
    find: jest.fn(async ({ where }: { where: { sessionId: string } }) => {
      return storedSteps
        .filter((s) => s.sessionId === where.sessionId)
        .sort((a, b) => a.seq - b.seq);
    }),
  } as unknown as Repository<AgentStep>;

  const audit = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      if (options.auditShouldThrow) {
        throw new Error("audit db unavailable");
      }
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const service = new ContextPinsService(sessionsRepo, stepsRepo, audit);

  return {
    service,
    sessionsRepo,
    stepsRepo,
    audit,
    queries,
    auditLogs,
    getStoredSession: () => storedSession,
  };
}

describe("context-pins.util — pure token breakdown & priority knapsack packer", () => {
  it("computes all 8 layers accurately with zero double-counting and exact sum equality", () => {
    const session = makeSession({
      kind: "incident",
      contextJson: {
        workspaceRules: [
          "生产变更必须附回滚方案",
          "禁止在高峰期重启主数据库实例",
        ],
        kbRag: [
          {
            title: "数据库慢查询排查 SOP",
            content:
              "检查 pg_stat_activity 中持续超过 5 秒的查询并抓取执行计划。",
          },
        ],
      },
    });
    const steps: AgentStep[] = [
      makeStep(1, { role: "user", content: "订单服务超时，请定位原因。" }),
      makeStep(2, {
        role: "assistant",
        content: "正在查询知识库与慢日志。",
        toolCallsJson: [
          { id: "tc-kb", function: { name: "knowledge_retrieve" } },
          { id: "tc-log", function: { name: "read_metrics" } },
        ],
      }),
      makeStep(3, {
        role: "tool",
        toolCallId: "tc-kb",
        content: "命中知识库文档：连接池打满时优先扩容只读副本。",
      }),
      makeStep(4, {
        role: "tool",
        toolCallId: "tc-log",
        content: "metrics: db_pool_wait_ms=1850, qps=4200",
      }),
    ];
    const pinned: PinnedContextItem[] = [
      {
        id: "pin-1",
        kind: "rule",
        label: "变更冻结窗口",
        content: "今晚 20:00–22:00 为大促冻结期，禁止任何 DDL 变更。",
        priority: "critical",
        estimatedTokens: 32,
      },
    ];

    const breakdown = computeSessionTokenBreakdown(session, steps, pinned, {
      reservedOutputTokens: 4096,
    });
    const packingItems = buildSessionPackingItems(session, steps, pinned);

    expect(breakdown.systemPrompt).toBeGreaterThan(0);
    expect(breakdown.workspaceRules).toBeGreaterThan(0);
    expect(breakdown.toolSchemas).toBe(2 * TOKENS_PER_TOOL_SCHEMA_EST);
    expect(breakdown.pinnedContext).toBe(32);
    expect(breakdown.kbRag).toBeGreaterThan(0);
    expect(breakdown.conversationHistory).toBeGreaterThan(0);
    expect(breakdown.toolOutputs).toBeGreaterThan(0);
    expect(breakdown.reservedOutput).toBe(4096);

    const layerSum =
      breakdown.systemPrompt +
      breakdown.workspaceRules +
      breakdown.toolSchemas +
      breakdown.pinnedContext +
      breakdown.kbRag +
      breakdown.conversationHistory +
      breakdown.toolOutputs +
      breakdown.reservedOutput;
    expect(breakdown.totalEstimatedTokens).toBe(layerSum);

    // Every layer in packingItems sums exactly to the corresponding breakdown field
    const sumByLayer = (layer: ContextPackItemInput["layer"]) =>
      packingItems
        .filter((item) => item.layer === layer)
        .reduce((acc, item) => acc + item.estimatedTokens, 0);

    expect(sumByLayer("systemPrompt")).toBe(breakdown.systemPrompt);
    expect(sumByLayer("workspaceRules")).toBe(breakdown.workspaceRules);
    expect(sumByLayer("toolSchemas")).toBe(breakdown.toolSchemas);
    expect(sumByLayer("pinnedContext")).toBe(breakdown.pinnedContext);
    expect(sumByLayer("kbRag")).toBe(breakdown.kbRag);
    expect(sumByLayer("conversationHistory")).toBe(
      breakdown.conversationHistory,
    );
    expect(sumByLayer("toolOutputs")).toBe(breakdown.toolOutputs);

    // KB tool step (step 3) went to kbRag/kb_rag, NOT toolOutputs
    const kbStepItem = packingItems.find((i) => i.id === `step:${stepUuid(3)}`);
    const metricStepItem = packingItems.find(
      (i) => i.id === `step:${stepUuid(4)}`,
    );
    expect(kbStepItem?.layer).toBe("kbRag");
    expect(kbStepItem?.tier).toBe("kb_rag");
    expect(metricStepItem?.layer).toBe("toolOutputs");
  });

  it("simulates 32k / 64k / 128k / 200k windows with strict tier priority and pinned protection", () => {
    const items: ContextPackItemInput[] = [
      {
        id: "old-tool-1",
        label: "Old verbose dump",
        layer: "toolOutputs",
        tier: "old_tool_outputs",
        estimatedTokens: 60_000,
      },
      {
        id: "kb-1",
        label: "KB architecture doc",
        layer: "kbRag",
        tier: "kb_rag",
        estimatedTokens: 25_000,
      },
      {
        id: "recent-1",
        label: "Recent user prompt",
        layer: "conversationHistory",
        tier: "recent_turns",
        estimatedTokens: 12_000,
      },
      {
        id: "sys-1",
        label: "System prompt & tool schemas",
        layer: "systemPrompt",
        tier: "system",
        estimatedTokens: 8_000,
      },
      {
        id: "pin-normal",
        label: "Pinned normal fact",
        layer: "pinnedContext",
        tier: "pinned",
        priority: "normal",
        pinnedKind: "fact",
        estimatedTokens: 3_000,
      },
      {
        id: "pin-critical",
        label: "Pinned critical rule",
        layer: "pinnedContext",
        tier: "pinned",
        priority: "critical",
        pinnedKind: "rule",
        estimatedTokens: 5_000,
      },
    ];

    const multi = simulateMultiWindowPacking(
      items,
      STANDARD_CONTEXT_WINDOWS,
      DEFAULT_RESERVED_OUTPUT_TOKENS,
    );

    expect(multi.targetWindows).toEqual([32_000, 64_000, 128_000, 200_000]);
    expect(multi.windows).toHaveLength(4);

    // Total requested = 113,000 + 4,096 reserved = 117,096 => fits completely at 128k and 200k!
    expect(multi.recommendedMinWindowTokens).toBe(128_000);

    // 32k window (available = 27,904):
    // pin-critical (5k) survive -> rem 22,904
    // pin-normal (3k) survive -> rem 19,904
    // sys-1 (8k) survive -> rem 11,904
    // recent-1 (12k) truncated (allocated 11,904, truncated 96) -> rem 0
    // kb-1 (25k) evicted (window_budget_exhausted)
    // old-tool-1 (60k) evicted (window_budget_exhausted)
    const w32 = multi.windows[0];
    expect(w32.targetWindowTokens).toBe(32_000);
    expect(w32.availableBudgetTokens).toBe(27_904);
    expect(w32.fitsCompletely).toBe(false);
    expect(w32.pinnedSurviveCount).toBe(2);
    expect(w32.pinnedTotalCount).toBe(2);
    expect(w32.items.map((i) => i.id)).toEqual([
      "pin-critical",
      "pin-normal",
      "sys-1",
      "recent-1",
      "kb-1",
      "old-tool-1",
    ]);
    expect(w32.items.map((i) => i.status)).toEqual([
      "survive",
      "survive",
      "survive",
      "truncated",
      "evicted",
      "evicted",
    ]);
    expect(w32.items[3].allocatedTokens).toBe(11_904);
    expect(w32.items[3].truncatedTokens).toBe(96);
    expect(w32.items[3].evictionReason).toBe("window_budget_truncated");
    expect(w32.items[4].evictionReason).toBe("window_budget_exhausted");
    expect(w32.items[5].evictionReason).toBe("window_budget_exhausted");
    expect(w32.headroomTokens).toBe(0);
    expect(w32.utilizationPct).toBe(100);

    // 64k window (available = 59,904):
    // pin-critical (5k) + pin-normal (3k) + sys-1 (8k) + recent-1 (12k) + kb-1 (25k) = 53,000 survive -> rem 6,904
    // old-tool-1 (60k) truncated to 6,904
    const w64 = multi.windows[1];
    expect(w64.surviveCount).toBe(5);
    expect(w64.truncatedCount).toBe(1);
    expect(w64.evictedCount).toBe(0);
    expect(w64.fitsCompletely).toBe(false);

    // 128k window (available = 123,904): all 113,000 survive with headroom 10,904
    const w128 = multi.windows[2];
    expect(w128.fitsCompletely).toBe(true);
    expect(w128.surviveCount).toBe(6);
    expect(w128.truncatedCount).toBe(0);
    expect(w128.evictedCount).toBe(0);
    expect(w128.headroomTokens).toBe(128_000 - (113_000 + 4_096));
    expect(w128.utilizationPct).toBe(91.5);

    // 200k window: all survive with larger headroom
    const w200 = multi.windows[3];
    expect(w200.fitsCompletely).toBe(true);
    expect(w200.headroomTokens).toBe(200_000 - (113_000 + 4_096));
  });

  it("protects critical pins over high/normal pins and handles non-truncatable & tiny headroom cleanly", () => {
    const items: ContextPackItemInput[] = [
      {
        id: "pin-n",
        label: "Normal pin",
        layer: "pinnedContext",
        tier: "pinned",
        priority: "normal",
        estimatedTokens: 4_000,
      },
      {
        id: "pin-h",
        label: "High pin",
        layer: "pinnedContext",
        tier: "pinned",
        priority: "high",
        estimatedTokens: 3_000,
      },
      {
        id: "pin-c",
        label: "Critical pin",
        layer: "pinnedContext",
        tier: "pinned",
        priority: "critical",
        estimatedTokens: 4_000,
      },
      {
        id: "kb-atomic",
        label: "Atomic KB snippet",
        layer: "kbRag",
        tier: "kb_rag",
        estimatedTokens: 600,
        truncatable: false,
      },
      {
        id: "kb-small",
        label: "Small KB snippet",
        layer: "kbRag",
        tier: "kb_rag",
        estimatedTokens: 200,
      },
    ];

    // Window 12,000 - reserved 4,096 = 7,904 available
    // pin-c (4000) survive -> 3904
    // pin-h (3000) survive -> 904
    // pin-n (4000) truncated to 904 -> 0
    const tight = simulateContextPacking(items, 12_000, 4_096);
    expect(tight.items[0]).toMatchObject({ id: "pin-c", status: "survive" });
    expect(tight.items[1]).toMatchObject({ id: "pin-h", status: "survive" });
    expect(tight.items[2]).toMatchObject({
      id: "pin-n",
      status: "truncated",
      allocatedTokens: 904,
      evictionReason: "pinned_budget_truncated",
    });
    expect(tight.items[3]).toMatchObject({
      id: "kb-atomic",
      status: "evicted",
      evictionReason: "window_budget_exhausted",
    });

    // Non-truncatable item evicted while smaller subsequent item still fits into remaining headroom
    const nonTrunc = simulateContextPacking(
      [
        {
          id: "kb-atomic",
          label: "Atomic KB",
          layer: "kbRag",
          tier: "kb_rag",
          estimatedTokens: 600,
          truncatable: false,
        },
        {
          id: "kb-small",
          label: "Small KB",
          layer: "kbRag",
          tier: "kb_rag",
          estimatedTokens: 200,
        },
      ],
      4_500, // available = 404
      4_096,
    );
    expect(nonTrunc.items[0]).toMatchObject({
      id: "kb-atomic",
      status: "evicted",
      evictionReason: "non_truncatable_overflow",
    });
    expect(nonTrunc.items[1]).toMatchObject({
      id: "kb-small",
      status: "survive",
      allocatedTokens: 200,
    });
  });

  it("scrubs secrets on read in extractPinnedContextItems and caps at 20 items", () => {
    const rawPins = Array.from({ length: 25 }, (_, i) => ({
      id: `pin-${i + 1}`,
      kind: "fact",
      label: `Secret ${i + 1} Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U`,
      content: `db=postgres://admin:superSecretPass99@db.internal:5432/prod key=sk-ant-api03-1234567890abcdefghijklmnopqrstuvwxyz1234567890`,
      priority: "high",
    }));

    const extracted = extractPinnedContextItems({
      pinnedContextItems: rawPins,
    });

    expect(extracted).toHaveLength(MAX_PINNED_CONTEXT_ITEMS);
    expect(extracted[0].label).not.toContain(
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
    );
    expect(extracted[0].content).not.toContain("superSecretPass99");
    expect(extracted[0].content).not.toContain("sk-ant-api03-1234567890");
  });
});

describe("ContextPinsService — ownership, atomic jsonb_set, caps, scrubbing & audit", () => {
  it("enforces read/write ownership isolation across owner, handover, other user, and admin", async () => {
    const { service } = createHarness();

    // Owner can read breakdown & preview & write pins
    const ownerRes = await service.getSessionBreakdown(
      SESSION_ID,
      {},
      OWNER_USER,
    );
    expect(ownerRes.sessionId).toBe(SESSION_ID);
    expect(ownerRes.windows).toHaveLength(4);

    // Handover user CAN read breakdown and pack-preview(sessionId)
    const handoverRead = await service.getSessionBreakdown(
      SESSION_ID,
      {},
      HANDOVER_USER,
    );
    expect(handoverRead.sessionId).toBe(SESSION_ID);

    const handoverPreview = await service.packPreview(
      { sessionId: SESSION_ID },
      HANDOVER_USER,
    );
    expect(handoverPreview.source).toBe("session");

    // Handover user CANNOT write pins -> uniform 404 AGENT_SESSION_NOT_FOUND
    await expect(
      service.updateSessionPins(SESSION_ID, { items: [] }, HANDOVER_USER),
    ).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });

    // Other user gets uniform 404 AGENT_SESSION_NOT_FOUND on read, preview, and write
    await expect(
      service.getSessionBreakdown(SESSION_ID, {}, OTHER_USER),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service.getSessionBreakdown(SESSION_ID, {}, OTHER_USER),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });

    await expect(
      service.packPreview({ sessionId: SESSION_ID }, OTHER_USER),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });

    await expect(
      service.updateSessionPins(SESSION_ID, { items: [] }, OTHER_USER),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });

    // Missing session returns same AGENT_SESSION_NOT_FOUND code (no existence oracle)
    await expect(
      service.getSessionBreakdown(MISSING_SESSION_ID, {}, ADMIN_USER),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });

    // Admin can write pins on any session
    const adminWrite = await service.updateSessionPins(
      SESSION_ID,
      {
        items: [
          {
            id: "admin-pin",
            kind: "rule",
            label: "审批守则",
            content: "涉及生产流量切换必须由双人复核。",
            priority: "critical",
          },
        ],
      },
      ADMIN_USER,
    );
    expect(adminWrite.pinnedItems).toHaveLength(1);
  });

  it("persists scrubbed pins via atomic jsonb_set preserving sibling contextJson keys and logs audit", async () => {
    const { service, queries, auditLogs, getStoredSession } = createHarness();

    const secretToken =
      "sk-ant-api03-abcdef1234567890abcdef1234567890abcdef1234567890";
    const dbUrl = "postgres://opsuser:TopSecretPwd42@10.0.0.12:5432/acf";

    const updated = await service.updateSessionPins(
      SESSION_ID,
      {
        items: [
          {
            id: "pin-config",
            kind: "file",
            label: `prod.env (${secretToken})`,
            content: `DATABASE_URL=${dbUrl}\nAPI_KEY=${secretToken}\nConnection pool max size is 200`,
            priority: "critical",
          },
          {
            id: "pin-runbook",
            kind: "url",
            label: "故障应急手册",
            content: "https://internal.example.local/runbooks/db-pool",
            priority: "high",
          },
        ],
      },
      OWNER_USER,
    );

    // Response scrubbed & updated breakdown reflects pinnedContext > 0
    expect(updated.pinnedItems).toHaveLength(2);
    expect(updated.pinnedItems[0].label).not.toContain(secretToken);
    expect(updated.pinnedItems[0].content).not.toContain(secretToken);
    expect(updated.pinnedItems[0].content).not.toContain("TopSecretPwd42");
    expect(updated.pinnedItems[0].content).toContain(
      "Connection pool max size is 200",
    );
    expect(updated.breakdown.pinnedContext).toBe(
      updated.pinnedItems[0].estimatedTokens +
        updated.pinnedItems[1].estimatedTokens,
    );
    expect(typeof updated.updatedAt).toBe("string");

    // Atomic jsonb_set SQL check
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('UPDATE "agent_sessions"');
    expect(queries[0].sql).toContain("jsonb_set(");
    expect(queries[0].sql).toContain("'{pinnedContextItems}'");
    expect(queries[0].sql).toContain("$2::jsonb");
    expect(queries[0].sql).toContain('WHERE "id" = $1');
    expect(queries[0].sql).not.toMatch(/"status"\s*=/);
    expect(queries[0].params[0]).toBe(SESSION_ID);

    // Persisted JSON payload is scrubbed and sibling keys are intact
    const persistedJson = String(queries[0].params[1]);
    expect(persistedJson).not.toContain(secretToken);
    expect(persistedJson).not.toContain("TopSecretPwd42");

    const stored = getStoredSession();
    expect(stored?.contextJson?.goal).toBe("定位订单接口 P99 飙升根因");
    expect(stored?.contextJson?.employeeId).toBe("emp-001");
    expect(stored?.contextJson?.compactionPinnedStepIds).toEqual([stepUuid(1)]);
    expect(Array.isArray(stored?.contextJson?.pinnedContextItems)).toBe(true);

    // Audit log recorded with exact action name
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]).toMatchObject({
      userId: OWNER_USER.id,
      username: OWNER_USER.username,
      action: "agent_context.pins_update",
      resource: "agent_session",
      resourceId: SESSION_ID,
      result: "success",
    });
    expect(auditLogs[0].detail).toMatchObject({
      pinnedCount: 2,
      pinnedIds: ["pin-config", "pin-runbook"],
    });
  });

  it("enforces max-20 cap, 8000-char content limit, unique IDs, and valid enums", async () => {
    const { service, queries } = createHarness();

    const twentyOnePins: PinnedContextItemInputDto[] = Array.from(
      { length: MAX_PINNED_CONTEXT_ITEMS + 1 },
      (_, idx) => ({
        id: `pin-${idx + 1}`,
        kind: "fact",
        label: `Fact ${idx + 1}`,
        content: `Content ${idx + 1}`,
        priority: "normal",
      }),
    );

    await expect(
      service.updateSessionPins(
        SESSION_ID,
        { items: twentyOnePins },
        OWNER_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    // Duplicate IDs rejected
    await expect(
      service.updateSessionPins(
        SESSION_ID,
        {
          items: [
            {
              id: "dup-id",
              kind: "fact",
              label: "A",
              content: "hello",
              priority: "high",
            },
            {
              id: "dup-id",
              kind: "rule",
              label: "B",
              content: "world",
              priority: "normal",
            },
          ],
        },
        OWNER_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    // Content > 8000 chars rejected
    await expect(
      service.updateSessionPins(
        SESSION_ID,
        {
          items: [
            {
              id: "too-long",
              kind: "file",
              label: "Huge file",
              content: "a".repeat(MAX_PINNED_CONTENT_CHARS + 1),
              priority: "normal",
            },
          ],
        },
        OWNER_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    // Invalid kind / priority rejected
    await expect(
      service.updateSessionPins(
        SESSION_ID,
        {
          items: [
            {
              id: "bad-kind",
              kind: "unknown" as PinnedContextItemInputDto["kind"],
              label: "Label",
              content: "Text",
              priority: "normal",
            },
          ],
        },
        OWNER_USER,
      ),
    ).rejects.toThrow(BadRequestException);

    // Zero DB writes occurred on validation failures
    expect(queries).toHaveLength(0);
  });

  it("supports inline pack-preview and session + pinsOverride dry-run without persisting", async () => {
    const { service, queries, sessionsRepo } = createHarness();

    // 1) Pure inline mode: zero DB hits, scrubs inline secret labels
    const inlineRes = await service.packPreview(
      {
        items: [
          {
            id: "inline-pin",
            label:
              "API key sk-ant-api03-1234567890abcdefghijklmnopqrstuvwxyz1234567890",
            layer: "pinnedContext",
            tier: "pinned",
            priority: "critical",
            estimatedTokens: 10_000,
          },
          {
            id: "inline-old",
            label: "Old log",
            layer: "toolOutputs",
            tier: "old_tool_outputs",
            estimatedTokens: 30_000,
          },
        ],
      },
      OWNER_USER,
    );

    expect(inlineRes.source).toBe("inline");
    expect(inlineRes.sessionId).toBeNull();
    expect(inlineRes.targetWindows).toEqual([32_000, 64_000, 128_000, 200_000]);
    expect(inlineRes.recommendedMinWindowTokens).toBe(64_000);
    expect(inlineRes.windows[0].items[0].label).not.toContain("sk-ant-api03-");
    expect(sessionsRepo.findOne).not.toHaveBeenCalled();

    // 2) Session + pinsOverride dry-run: reflects override pins without writing DB
    const dryRunRes = await service.packPreview(
      {
        sessionId: SESSION_ID,
        pinsOverride: [
          {
            id: "hypothetical-pin",
            kind: "fact",
            label: "假设新增置顶",
            content: "假设置顶内容，测试预算影响。".repeat(20),
            priority: "critical",
          },
        ],
      },
      OWNER_USER,
    );

    expect(dryRunRes.source).toBe("session");
    expect(dryRunRes.sessionId).toBe(SESSION_ID);
    expect(dryRunRes.breakdown.pinnedContext).toBeGreaterThan(0);
    expect(queries).toHaveLength(0);

    // 3) Neither sessionId nor items => 400
    await expect(service.packPreview({}, OWNER_USER)).rejects.toThrow(
      BadRequestException,
    );
  });

  it("does not fail updateSessionPins when audit logging throws", async () => {
    const { service } = createHarness({ auditShouldThrow: true });
    const res = await service.updateSessionPins(
      SESSION_ID,
      { items: [] },
      OWNER_USER,
    );
    expect(res.pinnedItems).toEqual([]);
    expect(res.breakdown.pinnedContext).toBe(0);
  });
});

describe("ContextPinsController — route ordering & authz metadata", () => {
  it("declares static pack-preview route BEFORE :sessionId routes with Roles and zero WriteGuard/Public", () => {
    const controllerPath = Reflect.getMetadata(
      PATH_METADATA,
      ContextPinsController,
    );
    expect(controllerPath).toBe("agent/context-pins");

    const guards = Reflect.getMetadata(GUARDS_METADATA, ContextPinsController);
    expect(guards).toEqual([JwtAuthGuard]);

    const classRoles = Reflect.getMetadata(ROLES_KEY, ContextPinsController);
    expect(classRoles).toEqual([UserRole.ADMIN, UserRole.USER]);

    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, ContextPinsController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, ContextPinsController),
    ).toBeUndefined();

    // Verify declaration order on prototype: static pack-preview precedes parameterized session routes
    const proto = ContextPinsController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== "constructor",
    );
    const routes = methodNames
      .map((name) => {
        const handler = (proto as unknown as Record<string, object>)[name];
        const path = Reflect.getMetadata(PATH_METADATA, handler) as
          string | undefined;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as
          RequestMethod | undefined;
        const httpCode = Reflect.getMetadata(HTTP_CODE_METADATA, handler) as
          number | undefined;
        const isPublic = Reflect.getMetadata(IS_PUBLIC_KEY, handler) as
          boolean | undefined;
        const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);
        return { name, path, method, httpCode, isPublic, writeGuard };
      })
      .filter((r) => r.method !== undefined);

    expect(routes).toHaveLength(3);

    // Static route FIRST
    expect(routes[0]).toMatchObject({
      name: "packPreview",
      path: "pack-preview",
      method: RequestMethod.POST,
      httpCode: HttpStatus.OK,
      isPublic: undefined,
      writeGuard: undefined,
    });

    // Parameterized routes AFTER static route
    expect(routes[1]).toMatchObject({
      name: "getSessionBreakdown",
      path: "sessions/:sessionId/breakdown",
      method: RequestMethod.GET,
      isPublic: undefined,
      writeGuard: undefined,
    });

    expect(routes[2]).toMatchObject({
      name: "updateSessionPins",
      path: "sessions/:sessionId/pins",
      method: RequestMethod.PUT,
      httpCode: HttpStatus.OK,
      isPublic: undefined,
      writeGuard: undefined,
    });
  });
});
