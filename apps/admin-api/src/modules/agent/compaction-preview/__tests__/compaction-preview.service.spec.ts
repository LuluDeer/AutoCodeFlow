// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1046 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  RequestMethod,
} from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import type { EntityManager, Repository } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import {
  WRITE_GUARD_KEY,
  type WriteGuardMetadata,
} from "../../../../common/decorators/write-guard.decorator";
import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../../common/guards/ownership-assertion.store";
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
import type { MultimodalMessage } from "../../../ai/ai.service";
import { AgentRuntimeService } from "../../runtime/agent-runtime.service";
import { CompactionPreviewController } from "../compaction-preview.controller";
import {
  applyManualCompactionToSteps,
  buildCompactionPreviewPlan,
  COMPACTION_CHECKPOINT_PREFIX,
  CONTEXT_JSON_LAST_COMPACTION_KEY,
  CONTEXT_JSON_PINNED_STEPS_KEY,
  estimatePreviewStepTokens,
} from "../compaction-preview.planner";
import {
  CompactionPreviewService,
  type LastManualCompactionMetadata,
} from "../compaction-preview.service";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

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
        : `步骤 ${seq} 的上下文内容`,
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

interface HarnessOptions {
  session?: Partial<AgentSession> | null;
  steps?: AgentStep[];
  auditShouldThrow?: boolean;
  failFirstInsertWithUniqueConflict?: boolean;
}

function createHarness(opts: HarnessOptions = {}) {
  const sessionRow: AgentSession | null =
    opts.session === null
      ? null
      : ({
          id: SESSION_ID,
          createdBy: "user:alice",
          assignedToUserId: HANDOVER_USER.id,
          kind: "ops_watch",
          status: "waiting_input",
          title: "排查执行器超时",
          totalSteps: (opts.steps ?? []).length,
          updatedAt: new Date("2026-10-01T00:00:00.000Z"),
          contextJson: {
            goal: "排查执行器节点心跳超时根因",
            employeeId: "emp-ops-1",
          },
          ...opts.session,
        } as AgentSession);

  const stepsStore: AgentStep[] = [...(opts.steps ?? [])];
  const auditLogs: AuditLogPayload[] = [];
  const contextQueries: Array<{ sql: string; params: unknown[] }> = [];
  let insertAttempts = 0;

  const sessionsRepo = {
    findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
      if (!sessionRow || where.id !== sessionRow.id) return null;
      return {
        ...sessionRow,
        contextJson: sessionRow.contextJson
          ? { ...sessionRow.contextJson }
          : sessionRow.contextJson,
      };
    }),
    query: jest.fn(async (sql: string, params: unknown[]) => {
      contextQueries.push({ sql, params });
      if (sessionRow && params[0] === sessionRow.id) {
        const patch = JSON.parse(String(params[1])) as Record<string, unknown>;
        const base =
          sessionRow.contextJson &&
          typeof sessionRow.contextJson === "object" &&
          !Array.isArray(sessionRow.contextJson)
            ? sessionRow.contextJson
            : {};
        sessionRow.contextJson = { ...base, ...patch };
        if (sql.includes('"totalSteps"') && typeof params[2] === "number") {
          sessionRow.totalSteps = Math.max(
            Number(sessionRow.totalSteps ?? 0),
            params[2],
          );
        }
        if (sql.includes('"updatedAt"')) {
          sessionRow.updatedAt = new Date();
        }
      }
      return [];
    }),
  } as unknown as Repository<AgentSession>;

  const createTxEntityManager = (): EntityManager => {
    const em = {
      createQueryBuilder: jest.fn((entity?: unknown) => {
        if (entity) {
          return {
            select: jest.fn().mockReturnThis(),
            where: jest.fn().mockReturnThis(),
            getRawOne: jest.fn(async () => {
              const maxSeq = stepsStore.reduce(
                (max, s) => (s.seq > max ? s.seq : max),
                0,
              );
              return { maxSeq };
            }),
          };
        }
        let pendingValues: Record<string, unknown> | null = null;
        const insertChain = {
          insert: jest.fn().mockReturnThis(),
          into: jest.fn().mockReturnThis(),
          values: jest.fn((vals: Record<string, unknown>) => {
            pendingValues = vals;
            return insertChain;
          }),
          execute: jest.fn(async () => {
            insertAttempts += 1;
            if (
              opts.failFirstInsertWithUniqueConflict &&
              insertAttempts === 1
            ) {
              const conflictErr = new Error("duplicate key value") as Error & {
                code: string;
              };
              conflictErr.code = "23505";
              throw conflictErr;
            }
            if (pendingValues) {
              stepsStore.push({
                ...(pendingValues as unknown as AgentStep),
                createdAt: new Date(),
              });
            }
            return { identifiers: [{ id: pendingValues?.id }] };
          }),
        };
        return insertChain;
      }),
    };
    return em as unknown as EntityManager;
  };

  const stepsRepo = {
    find: jest.fn(
      async (options: {
        where: { sessionId: string; id?: { _value?: string[] } };
      }) => {
        const targetSessionId = options.where.sessionId;
        const idFilter = options.where.id?._value;
        return stepsStore
          .filter((s) => s.sessionId === targetSessionId)
          .filter((s) => !idFilter || idFilter.includes(s.id))
          .sort((a, b) => a.seq - b.seq);
      },
    ),
    manager: {
      transaction: jest.fn(
        async <T>(cb: (em: EntityManager) => Promise<T>): Promise<T> =>
          cb(createTxEntityManager()),
      ),
    },
  } as unknown as Repository<AgentStep>;

  const auditService = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      if (opts.auditShouldThrow) {
        throw new Error("audit db unavailable");
      }
      auditLogs.push(payload);
    }),
  } as unknown as AuditService;

  const service = new CompactionPreviewService(
    sessionsRepo,
    stepsRepo,
    auditService,
  );

  return {
    service,
    sessionRow,
    stepsStore,
    auditLogs,
    contextQueries,
    sessionsRepo,
    stepsRepo,
    auditService,
    getInsertAttempts: () => insertAttempts,
  };
}

describe("CompactionPreviewService & Planner", () => {
  describe("路由与鉴权装饰器自洽（route-authz-matrix / write-guard-coverage）", () => {
    it("类级仅挂 JwtAuthGuard 不挂 @Roles；GET 走 @Roles，PUT/POST 走 @WriteGuard ownership 且无 @Roles", () => {
      expect(
        Reflect.getMetadata(PATH_METADATA, CompactionPreviewController),
      ).toBe("agent/sessions/:sessionId/compaction");
      expect(
        Reflect.getMetadata(ROLES_KEY, CompactionPreviewController),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(IS_PUBLIC_KEY, CompactionPreviewController),
      ).toBeUndefined();

      const proto = CompactionPreviewController.prototype;

      // GET preview
      expect(Reflect.getMetadata(METHOD_METADATA, proto.preview)).toBe(
        RequestMethod.GET,
      );
      expect(Reflect.getMetadata(PATH_METADATA, proto.preview)).toBe("preview");
      expect(Reflect.getMetadata(ROLES_KEY, proto.preview)).toEqual([
        UserRole.ADMIN,
        UserRole.USER,
      ]);
      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, proto.preview),
      ).toBeUndefined();

      // PUT pins
      expect(Reflect.getMetadata(METHOD_METADATA, proto.updatePins)).toBe(
        RequestMethod.PUT,
      );
      expect(Reflect.getMetadata(PATH_METADATA, proto.updatePins)).toBe("pins");
      expect(Reflect.getMetadata(ROLES_KEY, proto.updatePins)).toBeUndefined();
      expect(
        Reflect.getMetadata(
          WRITE_GUARD_KEY,
          proto.updatePins,
        ) as WriteGuardMetadata,
      ).toEqual({
        resource: "agent-session",
        scope: "ownership",
      });

      // POST apply
      expect(Reflect.getMetadata(METHOD_METADATA, proto.applyCompaction)).toBe(
        RequestMethod.POST,
      );
      expect(Reflect.getMetadata(PATH_METADATA, proto.applyCompaction)).toBe(
        "apply",
      );
      expect(
        Reflect.getMetadata(ROLES_KEY, proto.applyCompaction),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(
          WRITE_GUARD_KEY,
          proto.applyCompaction,
        ) as WriteGuardMetadata,
      ).toEqual({
        resource: "agent-session",
        scope: "ownership",
      });
    });
  });

  describe("归属校验与运行时写面落证（ownership enforcement）", () => {
    it("非属主、空主体、不存在会话均同形拒绝 404（AGENT_SESSION_NOT_FOUND）且不落写面证据", async () => {
      const steps = Array.from({ length: 4 }, (_, i) => makeStep(i + 1));
      const { service, contextQueries } = createHarness({ steps });

      await expect(
        service.preview(SESSION_ID, {}, OTHER_USER),
      ).rejects.toMatchObject({
        errorCode: "AGENT_SESSION_NOT_FOUND",
      });
      await expect(service.preview(SESSION_ID, {}, null)).rejects.toMatchObject(
        {
          errorCode: "AGENT_SESSION_NOT_FOUND",
        },
      );

      await runOwnershipScope(async () => {
        await expect(
          service.updatePins(
            SESSION_ID,
            { pinnedStepIds: [stepUuid(1)] },
            OTHER_USER,
          ),
        ).rejects.toThrow(NotFoundException);
        await expect(
          service.updatePins(
            SESSION_ID,
            { pinnedStepIds: [stepUuid(1)] },
            OTHER_USER,
          ),
        ).rejects.toMatchObject({
          errorCode: "AGENT_SESSION_NOT_FOUND",
        });
        expect(hasOwnershipAssertion("agent-session", "write")).toBe(false);
      });

      await runOwnershipScope(async () => {
        await expect(
          service.applyCompaction(SESSION_ID, { dryRun: false }, OTHER_USER),
        ).rejects.toMatchObject({
          errorCode: "AGENT_SESSION_NOT_FOUND",
        });
        expect(hasOwnershipAssertion("agent-session", "write")).toBe(false);
      });

      expect(contextQueries).toHaveLength(0);

      const missing = createHarness({ session: null });
      await expect(
        missing.service.preview(SESSION_ID, {}, ADMIN_USER),
      ).rejects.toMatchObject({
        errorCode: "AGENT_SESSION_NOT_FOUND",
      });
    });

    it("交接接收人（assignedToUserId）可读 preview，但不得写 pins 或 apply", async () => {
      const steps = Array.from({ length: 4 }, (_, i) => makeStep(i + 1));
      const { service } = createHarness({ steps });

      const preview = await service.preview(SESSION_ID, {}, HANDOVER_USER);
      expect(preview.totalSteps).toBe(4);

      await runOwnershipScope(async () => {
        await expect(
          service.updatePins(
            SESSION_ID,
            { pinnedStepIds: [stepUuid(1)] },
            HANDOVER_USER,
          ),
        ).rejects.toMatchObject({
          errorCode: "AGENT_SESSION_NOT_FOUND",
        });
        expect(hasOwnershipAssertion("agent-session", "write")).toBe(false);
      });

      await runOwnershipScope(async () => {
        await expect(
          service.applyCompaction(SESSION_ID, { dryRun: true }, HANDOVER_USER),
        ).rejects.toMatchObject({
          errorCode: "AGENT_SESSION_NOT_FOUND",
        });
        expect(hasOwnershipAssertion("agent-session", "write")).toBe(false);
      });
    });

    it("原属主与 ADMIN 均可通过写面校验并落 agent-session:write 运行时证据", async () => {
      const steps = Array.from({ length: 6 }, (_, i) => makeStep(i + 1));
      const { service } = createHarness({ steps });

      await runOwnershipScope(async () => {
        const res = await service.updatePins(
          SESSION_ID,
          { pinnedStepIds: [stepUuid(1)] },
          OWNER_USER,
        );
        expect(res.pinnedStepIds).toEqual([stepUuid(1)]);
        expect(hasOwnershipAssertion("agent-session", "write")).toBe(true);
      });

      await runOwnershipScope(async () => {
        const res = await service.applyCompaction(
          SESSION_ID,
          { dryRun: true, keepRecentSteps: 2 },
          ADMIN_USER,
        );
        expect(res.dryRun).toBe(true);
        expect(hasOwnershipAssertion("agent-session", "write")).toBe(true);
      });
    });
  });

  describe("Token 估算（CJK + Latin 混排与工具调用载荷）", () => {
    it("准确区分中文（~1 token/字）、英文（~4 chars/token）、混排与 toolCallsJson", () => {
      // 4 个中文汉字 + 4 消息开销 = 8
      const cjkTokens = estimatePreviewStepTokens(
        makeStep(1, { content: "你好世界" }),
      );
      expect(cjkTokens).toBe(8);

      // 16 个 ASCII 字符（ceil(16/4)=4）+ 4 消息开销 = 8
      const latinTokens = estimatePreviewStepTokens(
        makeStep(2, { content: "hello world test" }),
      );
      expect(latinTokens).toBe(8);

      // 混排：4 汉字 + 11 ASCII(" deploy_v2 ") -> 4 + ceil(11/4)=3 -> 7 + 4 = 11
      const mixedTokens = estimatePreviewStepTokens(
        makeStep(3, { content: "检查 deploy_v2 日志" }),
      );
      expect(mixedTokens).toBe(11);

      // 带 toolCallsJson 的 assistant 步 token 严格高于无工具调用的同文步
      const withTools = estimatePreviewStepTokens(
        makeStep(4, {
          role: "assistant",
          content: "开始巡检",
          toolCallsJson: [
            {
              id: "call_1",
              type: "function",
              function: {
                name: "query_executor_metrics",
                arguments: JSON.stringify({
                  executor: "node-01",
                  window: "15m",
                }),
              },
            },
          ],
        }),
      );
      const withoutTools = estimatePreviewStepTokens(
        makeStep(4, { role: "assistant", content: "开始巡检" }),
      );
      expect(withTools).toBeGreaterThan(withoutTools);
    });
  });

  describe("置顶保留（PUT /pins）与 JSONB 无损合并", () => {
    it("原子 JSONB 合并写入 compactionPinnedStepIds，绝不覆盖既有 contextJson 键，并支持去重与清空", async () => {
      const steps = Array.from({ length: 12 }, (_, i) => makeStep(i + 1));
      const { service, sessionRow, contextQueries } = createHarness({ steps });

      const updated = await service.updatePins(
        SESSION_ID,
        { pinnedStepIds: [stepUuid(2), stepUuid(5), stepUuid(2)] },
        OWNER_USER,
      );
      expect(updated).toEqual({
        sessionId: SESSION_ID,
        pinnedStepIds: [stepUuid(2), stepUuid(5)],
      });

      // 验证 SQL 走参数化 JSONB 合并且保留其它键
      expect(contextQueries).toHaveLength(1);
      expect(contextQueries[0].sql).toContain("|| $2::jsonb");
      expect(sessionRow?.contextJson).toMatchObject({
        goal: "排查执行器节点心跳超时根因",
        employeeId: "emp-ops-1",
        [CONTEXT_JSON_PINNED_STEPS_KEY]: [stepUuid(2), stepUuid(5)],
      });

      // 空数组清空置顶，但仍保留既有上下文键
      const cleared = await service.updatePins(
        SESSION_ID,
        { pinnedStepIds: [] },
        OWNER_USER,
      );
      expect(cleared.pinnedStepIds).toEqual([]);
      expect(sessionRow?.contextJson).toMatchObject({
        goal: "排查执行器节点心跳超时根因",
        employeeId: "emp-ops-1",
        [CONTEXT_JSON_PINNED_STEPS_KEY]: [],
      });
    });

    it("拒绝超过 50 个置顶、非法 UUID 及不属于当前会话的步骤 ID", async () => {
      const steps = Array.from({ length: 5 }, (_, i) => makeStep(i + 1));
      const { service } = createHarness({ steps });

      const fiftyOne = Array.from({ length: 51 }, (_, i) => stepUuid(i + 1));
      await expect(
        service.updatePins(SESSION_ID, { pinnedStepIds: fiftyOne }, OWNER_USER),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.updatePins(
          SESSION_ID,
          { pinnedStepIds: ["not-a-uuid"] },
          OWNER_USER,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.updatePins(
          SESSION_ID,
          { pinnedStepIds: [stepUuid(1), stepUuid(999)] },
          OWNER_USER,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("旧历史中被置顶的步骤始终为 keep_pinned，绝不降级为 summarize 或 drop_redundant", async () => {
      const steps = Array.from({ length: 14 }, (_, i) =>
        makeStep(i + 1, {
          content: `历史排查记录 #${i + 1}：节点 executor-0${(i % 3) + 1} 延迟波动分析与指标汇总。`,
        }),
      );
      const { service } = createHarness({
        steps,
        session: {
          contextJson: {
            goal: "保留关键结论",
            [CONTEXT_JSON_PINNED_STEPS_KEY]: [stepUuid(1), stepUuid(3)],
          },
        },
      });

      const preview = await service.preview(
        SESSION_ID,
        { keepRecentSteps: 4, targetRatio: 0.2 },
        OWNER_USER,
      );

      expect(preview.pinnedStepIds).toEqual([stepUuid(1), stepUuid(3)]);
      const bySeq = new Map(preview.steps.map((s) => [s.seq, s]));
      expect(bySeq.get(1)?.pinned).toBe(true);
      expect(bySeq.get(1)?.disposition).toBe("keep_pinned");
      expect(bySeq.get(3)?.pinned).toBe(true);
      expect(bySeq.get(3)?.disposition).toBe("keep_pinned");
      expect(bySeq.get(2)?.pinned).toBe(false);
      expect(bySeq.get(2)?.disposition).toBe("summarize");
      expect(bySeq.get(14)?.disposition).toBe("keep_recent");
    });
  });

  describe("工具调用成组保护、targetRatio 与冗余步骤丢弃", () => {
    it("尾部保留边界不拆分 assistant(tool_calls) 与紧随 tool 回复，且识别空步/确认回执/重复旧步为 drop_redundant", () => {
      const steps: AgentStep[] = [
        makeStep(1, { role: "user", content: "检查集群状态" }),
        makeStep(2, { role: "assistant", content: "   " }), // 空步 -> drop_redundant
        makeStep(3, { role: "tool", content: "ok", toolCallId: "tc_old" }), // 低信息量 ack -> drop_redundant
        makeStep(4, { role: "user", content: "重复轮询心跳状态" }), // 与 seq 7 重复 -> drop_redundant
        makeStep(5, {
          role: "assistant",
          content: "发现 executor-03 队列积压达到阈值 42，准备深入分析根因。",
        }),
        makeStep(6, {
          role: "assistant",
          content: "调用诊断工具",
          toolCallsJson: [
            {
              id: "tc_tail",
              type: "function",
              function: { name: "inspect_node", arguments: '{"node":"03"}' },
            },
          ],
        }),
        makeStep(7, {
          role: "tool",
          content: '{"queueDepth":42}',
          toolCallId: "tc_tail",
        }),
        makeStep(8, { role: "user", content: "重复轮询心跳状态" }),
      ];

      // keepRecentSteps=2 时尾部为 seq 8 与 seq 7；因为 seq 7 属于 seq 6 的工具调用组，
      // 边界自动向上对齐到 seq 6，保护 (seq 6, seq 7) 不可拆分。
      const { preview } = buildCompactionPreviewPlan(SESSION_ID, steps, [], {
        keepRecentSteps: 2,
      });

      const disp = Object.fromEntries(
        preview.steps.map((s) => [s.seq, s.disposition]),
      );
      expect(disp[1]).toBe("summarize");
      expect(disp[2]).toBe("drop_redundant");
      expect(disp[3]).toBe("drop_redundant");
      expect(disp[4]).toBe("drop_redundant");
      expect(disp[5]).toBe("summarize");
      expect(disp[6]).toBe("keep_recent");
      expect(disp[7]).toBe("keep_recent");
      expect(disp[8]).toBe("keep_recent");
      expect(preview.steps.find((s) => s.seq === 6)?.kind).toBe("tool_call");
      expect(preview.steps.find((s) => s.seq === 7)?.kind).toBe("tool_result");
    });

    it("较大的 targetRatio 会额外保留更多紧邻历史步骤，紧凑 targetRatio 则全量压缩旧段", () => {
      const steps = Array.from({ length: 16 }, (_, i) =>
        makeStep(i + 1, {
          content: `第 ${i + 1} 轮分析输出：${"详细排查诊断上下文日志条目 ".repeat(12)}`,
        }),
      );

      const gentle = buildCompactionPreviewPlan(SESSION_ID, steps, [], {
        keepRecentSteps: 4,
        targetRatio: 0.85,
      });
      const aggressive = buildCompactionPreviewPlan(SESSION_ID, steps, [], {
        keepRecentSteps: 4,
        targetRatio: 0.25,
      });

      expect(gentle.keptSteps.length).toBeGreaterThan(
        aggressive.keptSteps.length,
      );
      expect(aggressive.preview.estimatedSavedTokens).toBeGreaterThan(0);
      expect(aggressive.preview.estimatedSavingsPct).toBeGreaterThan(0);
      expect(aggressive.preview.estimatedSavingsPct).toBeLessThanOrEqual(100);
    });
  });

  describe("干跑与真实应用（dryRun vs live apply）", () => {
    it("默认 dryRun=true 不写步骤、不改 contextJson、不写审计日志，summaryStepId 为 null", async () => {
      const steps = Array.from({ length: 12 }, (_, i) =>
        makeStep(i + 1, {
          content: `第 ${i + 1} 步详细分析：${"排查任务执行日志细节与指标上下文 ".repeat(10)}`,
        }),
      );
      const { service, stepsStore, auditLogs, contextQueries } = createHarness({
        steps,
      });

      const res = await service.applyCompaction(
        SESSION_ID,
        { keepRecentSteps: 4 },
        OWNER_USER,
      );

      expect(res.sessionId).toBe(SESSION_ID);
      expect(res.dryRun).toBe(true);
      expect(res.summarizedStepCount).toBe(8);
      expect(res.keptStepCount).toBe(4);
      expect(res.estimatedSavedTokens).toBeGreaterThan(0);
      expect(res.summaryStepId).toBeNull();
      expect(stepsStore).toHaveLength(12);
      expect(contextQueries).toHaveLength(0);
      expect(auditLogs).toHaveLength(0);
    });

    it("dryRun=false 生成脱敏结构化摘要步骤、写入 contextJson.lastManualCompaction 并落 agent.compaction.apply 审计日志", async () => {
      const steps = Array.from({ length: 12 }, (_, i) =>
        makeStep(i + 1, {
          content: `第 ${i + 1} 步排查结论：${"节点心跳超时与队列重试记录详述 ".repeat(10)}`,
        }),
      );
      const { service, sessionRow, stepsStore, auditLogs, getInsertAttempts } =
        createHarness({
          steps,
          session: {
            contextJson: {
              goal: "保持既有业务上下文不被覆盖",
              [CONTEXT_JSON_PINNED_STEPS_KEY]: [stepUuid(2)],
            },
          },
          failFirstInsertWithUniqueConflict: true,
        });

      const res = await service.applyCompaction(
        SESSION_ID,
        { keepRecentSteps: 4, dryRun: false },
        OWNER_USER,
      );

      expect(res.dryRun).toBe(false);
      expect(res.summarizedStepCount).toBe(7); // 12 - 4 recent - 1 pinned
      expect(res.keptStepCount).toBe(5); // 4 recent + 1 pinned
      expect(res.estimatedSavedTokens).toBeGreaterThan(0);
      expect(res.summaryStepId).toEqual(expect.any(String));
      expect(getInsertAttempts()).toBe(2); // 首次 23505 冲突自动重试成功

      // 新摘要步骤追加在 seq=13，含结构化检查点前缀并保留置顶 seq #2 引用
      expect(stepsStore).toHaveLength(13);
      const summaryStep = stepsStore.find((s) => s.id === res.summaryStepId);
      expect(summaryStep).toBeDefined();
      expect(summaryStep?.seq).toBe(13);
      expect(summaryStep?.content).toContain(COMPACTION_CHECKPOINT_PREFIX);
      expect(summaryStep?.content).toContain("#2");
      expect(summaryStep?.summary).toBe(summaryStep?.content);

      // contextJson 原子合并写入 lastManualCompaction，且未覆盖 goal 与 compactionPinnedStepIds
      expect(sessionRow?.contextJson?.goal).toBe("保持既有业务上下文不被覆盖");
      expect(sessionRow?.contextJson?.[CONTEXT_JSON_PINNED_STEPS_KEY]).toEqual([
        stepUuid(2),
      ]);
      const meta = sessionRow?.contextJson?.[
        CONTEXT_JSON_LAST_COMPACTION_KEY
      ] as LastManualCompactionMetadata;
      expect(meta).toMatchObject({
        appliedBy: "user:alice",
        keepRecentSteps: 4,
        pinnedStepIds: [stepUuid(2)],
        summarizedStepCount: 7,
        keptStepCount: 5,
        summaryStepId: res.summaryStepId,
      });

      // 审计日志准确记录 agent.compaction.apply
      expect(auditLogs).toHaveLength(1);
      expect(auditLogs[0]).toMatchObject({
        userId: OWNER_USER.id,
        username: OWNER_USER.username,
        action: "agent.compaction.apply",
        resource: "agent_session",
        resourceId: SESSION_ID,
        result: "success",
      });
    });

    it("审计落库异常不会阻断 dryRun=false 压缩主流程；全部步骤均保留时不插入冗余摘要步骤", async () => {
      const steps = Array.from({ length: 4 }, (_, i) => makeStep(i + 1));
      const { service, stepsStore } = createHarness({
        steps,
        auditShouldThrow: true,
      });

      const res = await service.applyCompaction(
        SESSION_ID,
        { keepRecentSteps: 8, dryRun: false },
        OWNER_USER,
      );

      expect(res.dryRun).toBe(false);
      expect(res.summarizedStepCount).toBe(0);
      expect(res.keptStepCount).toBe(4);
      expect(res.estimatedSavedTokens).toBe(0);
      expect(res.summaryStepId).toBeNull();
      expect(stepsStore).toHaveLength(4);
    });
  });

  describe("敏感凭据脱敏（preview、摘要检查点与元数据全链路零泄露）", () => {
    it("preview 摘要、检查点步骤与 lastManualCompaction 均彻底抹除 Bearer / sk- / DSN / DB_PASSWORD / JWT", async () => {
      const fakeBearer =
        "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.secretSig987654321";
      const fakeOpenAi = "sk-liveSecretKey9876543210abcdef";
      const fakeDsn = "postgres://ops:SuperSecretPass123@db.internal:5432/acf";
      const fakeEnv = "DB_PASSWORD=TopSecretValue999";

      const steps: AgentStep[] = [
        makeStep(1, {
          role: "user",
          content: `连接失败：${fakeDsn} 且 env 包含 ${fakeEnv}`,
        }),
        makeStep(2, {
          role: "assistant",
          content: `调用头部 ${fakeBearer} 与密钥 ${fakeOpenAi} 返回 401`,
        }),
        makeStep(3, { role: "user", content: "请继续检查服务状态" }),
        makeStep(4, { role: "assistant", content: "已定位配置异常并恢复" }),
      ];

      const { service, sessionRow, stepsStore, auditLogs } = createHarness({
        steps,
      });

      const preview = await service.preview(
        SESSION_ID,
        { keepRecentSteps: 2 },
        OWNER_USER,
      );
      const previewBlob = JSON.stringify(preview);
      expect(previewBlob).not.toContain("SuperSecretPass123");
      expect(previewBlob).not.toContain("TopSecretValue999");
      expect(previewBlob).not.toContain("secretSig987654321");
      expect(previewBlob).not.toContain("sk-liveSecretKey9876543210abcdef");
      expect(previewBlob).toContain("[REDACTED]");

      const applied = await service.applyCompaction(
        SESSION_ID,
        { keepRecentSteps: 2, dryRun: false },
        OWNER_USER,
      );
      expect(applied.summaryStepId).not.toBeNull();

      const summaryStep = stepsStore.find(
        (s) => s.id === applied.summaryStepId,
      );
      const persistedBlob = JSON.stringify({
        summaryStep,
        lastManualCompaction:
          sessionRow?.contextJson?.[CONTEXT_JSON_LAST_COMPACTION_KEY],
        auditLogs,
      });
      expect(persistedBlob).not.toContain("SuperSecretPass123");
      expect(persistedBlob).not.toContain("TopSecretValue999");
      expect(persistedBlob).not.toContain("secretSig987654321");
      expect(persistedBlob).not.toContain("sk-liveSecretKey9876543210abcdef");
      expect(summaryStep?.content).toContain("[REDACTED]");
    });
  });

  describe("参数边界校验与控制器委托", () => {
    it("越界 targetRatio / keepRecentSteps 抛 400 BadRequestException", async () => {
      const { service } = createHarness({ steps: [makeStep(1)] });

      await expect(
        service.preview(SESSION_ID, { targetRatio: 0.05 }, OWNER_USER),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.preview(SESSION_ID, { targetRatio: 0.95 }, OWNER_USER),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.preview(SESSION_ID, { keepRecentSteps: 1 }, OWNER_USER),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.preview(SESSION_ID, { keepRecentSteps: 41 }, OWNER_USER),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.applyCompaction(SESSION_ID, { keepRecentSteps: 1 }, OWNER_USER),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("CompactionPreviewController 三个端点正确转发 sessionId、参数与当前用户", async () => {
      const steps = Array.from({ length: 4 }, (_, i) => makeStep(i + 1));
      const { service } = createHarness({ steps });
      const controller = new CompactionPreviewController(service);

      const preview = await controller.preview(
        SESSION_ID,
        { keepRecentSteps: 2 },
        OWNER_USER,
      );
      expect(preview.sessionId).toBe(SESSION_ID);

      const pins = await controller.updatePins(
        SESSION_ID,
        { pinnedStepIds: [stepUuid(1)] },
        OWNER_USER,
      );
      expect(pins.pinnedStepIds).toEqual([stepUuid(1)]);

      const applied = await controller.applyCompaction(
        SESSION_ID,
        { keepRecentSteps: 2, dryRun: true },
        OWNER_USER,
      );
      expect(applied.dryRun).toBe(true);
      expect(applied.keptStepCount).toBe(3); // 2 recent + 1 pinned
      expect(applied.summarizedStepCount).toBe(1);
    });
  });

  describe("Wave 55 修复：终态/未结工具调用拒绝、totalSteps 同步与 rebuildMessages 真实缩减", () => {
    it.each(["succeeded", "failed", "aborted", "budget_exceeded"] as const)(
      "终态会话 (%s) 拒绝 applyCompaction({ dryRun: false }) 返回 409 Conflict，dryRun=true 仍可只读预览",
      async (terminalStatus) => {
        const steps = Array.from({ length: 10 }, (_, i) => makeStep(i + 1));
        const { service, stepsStore, contextQueries } = createHarness({
          steps,
          session: { status: terminalStatus },
        });

        await expect(
          service.applyCompaction(
            SESSION_ID,
            { keepRecentSteps: 4, dryRun: false },
            OWNER_USER,
          ),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(stepsStore).toHaveLength(10);
        expect(contextQueries).toHaveLength(0);

        const dryRes = await service.applyCompaction(
          SESSION_ID,
          { keepRecentSteps: 4, dryRun: true },
          OWNER_USER,
        );
        expect(dryRes.dryRun).toBe(true);
        expect(dryRes.summarizedStepCount).toBe(6);
      },
    );

    it("最新步骤含未应答 toolCallsJson（直接末尾或部分多调用未齐）时拒绝 applyCompaction({ dryRun: false }) 返回 409", async () => {
      // 场景 1：最新步就是带 toolCallsJson 的 assistant 步
      const unresolvedTail = [
        makeStep(1, { role: "user", content: "检查节点" }),
        makeStep(2, { role: "assistant", content: "收到" }),
        makeStep(3, {
          role: "assistant",
          content: "正在查询",
          toolCallsJson: [
            {
              id: "call_pending_1",
              type: "function",
              function: { name: "get_status", arguments: "{}" },
            },
          ],
        }),
      ];
      const h1 = createHarness({ steps: unresolvedTail });
      await expect(
        h1.service.applyCompaction(
          SESSION_ID,
          { keepRecentSteps: 2, dryRun: false },
          OWNER_USER,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(h1.stepsStore).toHaveLength(3);

      // 场景 2：多工具调用只回了一半
      const partialTail = [
        makeStep(1, { role: "user", content: "并发查两个节点" }),
        makeStep(2, {
          role: "assistant",
          content: "",
          toolCallsJson: [
            {
              id: "call_a",
              type: "function",
              function: { name: "check", arguments: '{"id":"a"}' },
            },
            {
              id: "call_b",
              type: "function",
              function: { name: "check", arguments: '{"id":"b"}' },
            },
          ],
        }),
        makeStep(3, {
          role: "tool",
          toolCallId: "call_a",
          content: "node a ok",
        }),
      ];
      const h2 = createHarness({ steps: partialTail });
      await expect(
        h2.service.applyCompaction(
          SESSION_ID,
          { keepRecentSteps: 2, dryRun: false },
          OWNER_USER,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(h2.stepsStore).toHaveLength(3);
    });

    it("dryRun=false 写入 compactedUpToSeq/checkpointSeq 并原子同步 agent_sessions.totalSteps 与 updatedAt", async () => {
      const steps = Array.from({ length: 12 }, (_, i) =>
        makeStep(i + 1, {
          content: `排查日志 #${i + 1} ${"详情文本 ".repeat(12)}`,
        }),
      );
      const initialUpdatedAt = new Date("2026-10-01T00:00:00.000Z");
      const { service, sessionRow, contextQueries } = createHarness({
        steps,
        session: {
          totalSteps: 12,
          updatedAt: initialUpdatedAt,
          contextJson: {
            goal: "验证 totalSteps 同步",
            [CONTEXT_JSON_PINNED_STEPS_KEY]: [stepUuid(2)],
          },
        },
      });

      const applied = await service.applyCompaction(
        SESSION_ID,
        { keepRecentSteps: 4, dryRun: false },
        OWNER_USER,
      );
      expect(applied.summaryStepId).not.toBeNull();

      const meta = sessionRow?.contextJson?.[
        CONTEXT_JSON_LAST_COMPACTION_KEY
      ] as LastManualCompactionMetadata;
      expect(meta.compactedUpToSeq).toBe(8);
      expect(meta.checkpointSeq).toBe(13);
      expect(meta.pinnedStepIds).toEqual([stepUuid(2)]);

      expect(sessionRow?.totalSteps).toBe(13);
      expect(sessionRow?.updatedAt.getTime()).toBeGreaterThan(
        initialUpdatedAt.getTime(),
      );
      expect(contextQueries[0].sql).toContain('"totalSteps"');
      expect(contextQueries[0].sql).toContain('"updatedAt"');
    });

    it("AgentRuntimeService.rebuildMessages 读取 lastManualCompaction 后真实缩减消息条数，保留置顶步并维持 assistant(tool_calls)->tool 配对完整", async () => {
      const steps: AgentStep[] = [
        makeStep(1, { role: "user", content: "第 1 步初始背景" }),
        makeStep(2, {
          role: "assistant",
          content: "第 2 步关键结论（置顶）",
        }),
        // 非置顶旧工具调用对（seq 3-4）：应整对跳过，不产生孤立 tool 消息
        makeStep(3, {
          role: "assistant",
          content: "调用旧只读工具",
          toolCallsJson: [
            {
              id: "call_old_pair",
              type: "function",
              function: { name: "list_nodes", arguments: "{}" },
            },
          ],
        }),
        makeStep(4, {
          role: "tool",
          toolCallId: "call_old_pair",
          content: "node-1,node-2",
        }),
        // 置顶的 assistant(tool_calls) 与其紧随 tool（seq 5-6）：应整对保留
        makeStep(5, {
          role: "assistant",
          content: "调用关键诊断工具（置顶）",
          toolCallsJson: [
            {
              id: "call_pinned_pair",
              type: "function",
              function: { name: "inspect_core", arguments: "{}" },
            },
          ],
        }),
        makeStep(6, {
          role: "tool",
          toolCallId: "call_pinned_pair",
          content: "core diagnostics payload",
        }),
        makeStep(7, { role: "user", content: "第 7 步待压缩提问" }),
        makeStep(8, { role: "assistant", content: "第 8 步待压缩回答" }),
        // keepRecentSteps = 2 -> 保留 seq 9, 10
        makeStep(9, { role: "user", content: "最近问题 #9" }),
        makeStep(10, { role: "assistant", content: "最近回答 #10" }),
      ];

      const { service, sessionRow, stepsStore } = createHarness({
        steps,
        session: {
          contextJson: {
            goal: "rebuildMessages 手动压缩集成验证",
            [CONTEXT_JSON_PINNED_STEPS_KEY]: [stepUuid(2), stepUuid(5)],
          },
        },
      });

      const runtime = new AgentRuntimeService(
        {
          requireById: jest.fn(async () => sessionRow!),
          listSteps: jest.fn(async () => [...stepsStore]),
          listToolCalls: jest.fn(async () => []),
        } as never,
        {} as never,
        {} as never,
      );
      const callRebuild = () =>
        (
          runtime as unknown as {
            rebuildMessages(id: string): Promise<MultimodalMessage[]>;
          }
        ).rebuildMessages(SESSION_ID);

      // 压缩前：1 system + 10 steps = 11 条消息
      const beforeMessages = await callRebuild();
      expect(beforeMessages).toHaveLength(11);

      const applied = await service.applyCompaction(
        SESSION_ID,
        { keepRecentSteps: 2, dryRun: false },
        OWNER_USER,
      );
      expect(applied.summaryStepId).not.toBeNull();
      // stepsStore 现含 11 步（10 原步 + seq=11 摘要检查点）
      expect(stepsStore).toHaveLength(11);

      // 压缩后 rebuildMessages 跳过 seq 1, 3, 4, 7, 8（5 步）：
      // 保留 system + seq 2(pinned) + seq 5&6(pinned tool pair) + seq 9&10(recent) + seq 11(checkpoint) = 7 条消息
      const afterMessages = await callRebuild();
      expect(afterMessages).toHaveLength(7);
      expect(afterMessages.length).toBeLessThan(beforeMessages.length);

      // 验证置顶内容与配对 tool 消息完好，且无孤立 tool 消息
      const contents = afterMessages.map((m) => String(m.content));
      expect(contents).toContain("第 2 步关键结论（置顶）");
      expect(contents).toContain("调用关键诊断工具（置顶）");
      expect(contents).toContain("core diagnostics payload");
      expect(contents).toContain("最近问题 #9");
      expect(contents).toContain("最近回答 #10");
      expect(
        contents.some((c) => c.includes(COMPACTION_CHECKPOINT_PREFIX)),
      ).toBe(true);
      expect(contents).not.toContain("第 1 步初始背景");
      expect(contents).not.toContain("node-1,node-2");
      expect(contents).not.toContain("第 7 步待压缩提问");

      // 协议不变量：每条 role=tool 消息前均存在声明同 tool_call_id 的 assistant 消息
      const declaredCallIds = new Set<string>();
      for (const msg of afterMessages) {
        if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
          for (const call of msg.tool_calls) {
            declaredCallIds.add(call.id);
          }
        }
        if (msg.role === "tool") {
          expect(declaredCallIds.has(msg.tool_call_id ?? "")).toBe(true);
        }
      }

      // 纯函数边界：若 checkpointSeq 缺失（例如分支截断），fail-open 原样返回
      const filteredWithoutCheckpoint = applyManualCompactionToSteps(
        sessionRow,
        stepsStore.filter((s) => s.seq !== 11),
      );
      expect(filteredWithoutCheckpoint).toHaveLength(10);
    });
  });
});
