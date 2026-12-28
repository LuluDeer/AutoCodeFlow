// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1090 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
  RequestMethod,
} from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import type { Repository } from "typeorm";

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
import type { AgentSession } from "../../../agent/entities/agent-session.entity";
import type {
  AuditLogPayload,
  AuditService,
} from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentPlanError } from "../../agent-plan.errors";
import type {
  AgentPlanCard,
  AgentPlanCardStatus,
  AgentPlanScope,
} from "../../entities/agent-plan-card.entity";
import {
  checkWithinPlanGrant,
  computeGrantHash,
  computePlanDigest,
  resolvePlanGrantSecret,
  type PlanGrantSnapshot,
} from "../../plan-grant-guard";
import { StepDecisionsController } from "../step-decisions.controller";
import {
  STEP_DECISIONS_AUDIT_ACTION,
  STEP_PROGRESS_AUDIT_ACTION,
  StepDecisionsService,
} from "../step-decisions.service";
import {
  applyPlanStepDecisions,
  computeApprovedStepsDigest,
  computeTightenedAllowedTools,
  MAX_STEP_DETAIL_LENGTH,
  MAX_STEP_NOTE_LENGTH,
  normalizePlanSteps,
  type PlanChecklistStep,
} from "../step-decisions.util";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const CARD_ID = "22222222-2222-4222-8222-222222222222";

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

interface HarnessOptions {
  cardStatus?: AgentPlanCardStatus;
  cardVersion?: number;
  steps?: unknown[];
  allowedScope?: AgentPlanScope;
  sessionCreatedBy?: string | null;
  sessionAssignedToUserId?: number | null;
  sessionContextJson?: Record<string, unknown> | null;
  useTransaction?: boolean;
  casAffected?: number;
  auditShouldFail?: boolean;
  cardMissing?: boolean;
  sessionMissing?: boolean;
}

function makeHarness(opts: HarnessOptions = {}) {
  const defaultSteps: PlanChecklistStep[] = [
    {
      id: "step-1",
      title: "检查服务配置",
      detail: "只读检查 config/app.yaml",
      status: "proposed",
      requiredTools: ["read_file", "grep_search"],
      riskTier: "read",
    },
    {
      id: "step-2",
      title: "修改接口代码",
      detail: "更新控制器参数校验",
      status: "proposed",
      requiredTools: ["read_file", "edit_file"],
      riskTier: "write",
    },
    {
      id: "step-3",
      title: "清理历史数据表",
      detail: "执行高风险删除操作",
      status: "proposed",
      requiredTools: ["edit_file", "db_drop_table"],
      riskTier: "high_risk",
    },
  ];

  const initialSteps = (opts.steps ?? defaultSteps) as AgentPlanCard["steps"];
  const allowedScope: AgentPlanScope = opts.allowedScope ?? {
    tools: [
      "read_file",
      "grep_search",
      "edit_file",
      "db_drop_table",
      "list_dir",
    ],
    pathPrefixes: ["/src"],
  };

  let storedCard: AgentPlanCard = {
    id: CARD_ID,
    sessionId: SESSION_ID,
    planDigest: computePlanDigest(initialSteps, ["src"], ["write"]),
    version: opts.cardVersion ?? 3,
    status: opts.cardStatus ?? "proposed",
    baseMode: "build",
    steps: initialSteps,
    resources: ["src"],
    sideEffects: ["write"],
    allowedScope,
    approvedBy: opts.cardStatus === "approved" ? "user:101" : null,
    approvedAt: opts.cardStatus === "approved" ? new Date() : null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
  };

  let storedSession: AgentSession = {
    id: SESSION_ID,
    createdBy:
      opts.sessionCreatedBy !== undefined ? opts.sessionCreatedBy : "user:101",
    assignedToUserId:
      opts.sessionAssignedToUserId !== undefined
        ? opts.sessionAssignedToUserId
        : HANDOVER_USER.id,
    contextJson:
      opts.sessionContextJson !== undefined ? opts.sessionContextJson : null,
  } as AgentSession;

  const sessionQueries: Array<{ sql: string; params: unknown[] }> = [];
  const applySessionJsonbPatch = (sql: string, params: unknown[]) => {
    sessionQueries.push({ sql, params });
    if (
      sql.includes('UPDATE "agent_sessions"') &&
      typeof params[1] === "string"
    ) {
      const patch = JSON.parse(params[1]) as Record<string, unknown>;
      storedSession = {
        ...storedSession,
        contextJson: {
          ...(storedSession.contextJson ?? {}),
          ...patch,
        },
      } as AgentSession;
    }
  };

  const findOneCard = jest.fn(async () =>
    opts.cardMissing ? null : { ...storedCard },
  );
  const saveCard = jest.fn(async () => {
    throw new Error("cardsRepo.save must never be called (ADR-026)");
  });
  const updateCard = jest.fn(
    async (
      criteria: Record<string, unknown>,
      patch: Record<string, unknown>,
    ) => {
      const affected = opts.casAffected ?? 1;
      if (affected > 0) {
        const { version, ...rest } = patch;
        expect(typeof version).toBe("function");
        expect((version as () => string)()).toBe("version + 1");
        storedCard = {
          ...storedCard,
          ...(rest as Partial<AgentPlanCard>),
          version: storedCard.version + 1,
          updatedAt: new Date(),
        };
      }
      return { affected, raw: [], generatedMaps: [] };
    },
  );

  const findOneSession = jest.fn(async () =>
    opts.sessionMissing ? null : { ...storedSession },
  );
  const updateSession = jest.fn(
    async (
      _criteria: Record<string, unknown>,
      patch: Partial<AgentSession>,
    ) => {
      storedSession = {
        ...storedSession,
        ...patch,
      } as AgentSession;
      return { affected: 1, raw: [], generatedMaps: [] };
    },
  );

  const txQueryMock = jest.fn(async (sql: string, params: unknown[] = []) => {
    applySessionJsonbPatch(sql, params);
    return [];
  });
  const txMock = jest.fn(
    async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => {
      const em = {
        getRepository: (entity: { name?: string }) =>
          entity?.name === "AgentSession"
            ? { findOne: findOneSession, update: updateSession }
            : { findOne: findOneCard, update: updateCard, save: saveCard },
        query: txQueryMock,
      };
      return fn(em);
    },
  );

  const cardsRepo = {
    findOne: findOneCard,
    update: updateCard,
    save: saveCard,
    ...(opts.useTransaction ? { manager: { transaction: txMock } } : {}),
  } as unknown as Repository<AgentPlanCard>;

  const sessionsRepo = {
    findOne: findOneSession,
    update: updateSession,
  } as unknown as Repository<AgentSession>;

  const auditLogs: AuditLogPayload[] = [];
  const auditLogMock = jest.fn(async (payload: AuditLogPayload) => {
    if (opts.auditShouldFail) {
      throw new Error("audit storage temporarily unavailable");
    }
    auditLogs.push(payload);
  });
  const audit = {
    log: auditLogMock,
  } as unknown as AuditService;

  const service = new StepDecisionsService(cardsRepo, sessionsRepo, audit);
  return {
    service,
    getStoredCard: () => storedCard,
    getStoredSession: () => storedSession,
    findOneCard,
    updateCard,
    saveCard,
    findOneSession,
    updateSession,
    txMock,
    txQueryMock,
    sessionQueries,
    auditLogs,
    auditLogMock,
  };
}

describe("StepDecisionsController metadata & authz contract", () => {
  it("declares route prefix without class-level @Roles or @Public and strictly separates @Roles vs @WriteGuard", () => {
    expect(Reflect.getMetadata(PATH_METADATA, StepDecisionsController)).toBe(
      "agent-plan/cards/:cardId",
    );
    expect(
      Reflect.getMetadata(ROLES_KEY, StepDecisionsController),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, StepDecisionsController),
    ).toBeUndefined();

    const proto = StepDecisionsController.prototype as unknown as Record<
      string,
      object
    >;

    // GET checklist: @Roles(ADMIN, USER), no @WriteGuard, not @Public
    expect(Reflect.getMetadata(METHOD_METADATA, proto.getChecklist)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.getChecklist)).toBe(
      "checklist",
    );
    expect(Reflect.getMetadata(ROLES_KEY, proto.getChecklist)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, proto.getChecklist),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, proto.getChecklist),
    ).toBeUndefined();

    // POST step-decisions: @WriteGuard("agent-session", { scope: "ownership" }), NO @Roles, NOT @Public
    expect(Reflect.getMetadata(METHOD_METADATA, proto.applyStepDecisions)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.applyStepDecisions)).toBe(
      "step-decisions",
    );
    expect(
      Reflect.getMetadata(ROLES_KEY, proto.applyStepDecisions),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, proto.applyStepDecisions),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        WRITE_GUARD_KEY,
        proto.applyStepDecisions,
      ) as WriteGuardMetadata,
    ).toEqual({ resource: "agent-session", scope: "ownership" });

    // PATCH steps/:stepId/progress: @WriteGuard("agent-session", { scope: "ownership" }), NO @Roles, NOT @Public
    expect(Reflect.getMetadata(METHOD_METADATA, proto.updateStepProgress)).toBe(
      RequestMethod.PATCH,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.updateStepProgress)).toBe(
      "steps/:stepId/progress",
    );
    expect(
      Reflect.getMetadata(ROLES_KEY, proto.updateStepProgress),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, proto.updateStepProgress),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        WRITE_GUARD_KEY,
        proto.updateStepProgress,
      ) as WriteGuardMetadata,
    ).toEqual({ resource: "agent-session", scope: "ownership" });
  });
});

describe("StepDecisionsService — ownership enforcement", () => {
  it("allows owner, admin, and handover assignee to read checklist, but rejects other users and null viewer with 404", async () => {
    const { service } = makeHarness();

    const ownerView = await service.getChecklist(CARD_ID, OWNER_USER);
    expect(ownerView.cardId).toBe(CARD_ID);
    expect(ownerView.sessionId).toBe(SESSION_ID);
    expect(ownerView.totalSteps).toBe(3);

    const adminView = await service.getChecklist(CARD_ID, ADMIN_USER);
    expect(adminView.totalSteps).toBe(3);

    const handoverView = await service.getChecklist(CARD_ID, HANDOVER_USER);
    expect(handoverView.totalSteps).toBe(3);

    await expect(service.getChecklist(CARD_ID, OTHER_USER)).rejects.toThrow(
      expect.objectContaining({ status: 404 }),
    );
    await expect(service.getChecklist(CARD_ID, null)).rejects.toThrow(
      expect.objectContaining({ status: 404 }),
    );
  });

  it("enforces write ownership and records agent-session:write assertion on applyStepDecisions", async () => {
    const { service, updateCard } = makeHarness();

    // 非本人、交接只读接收人、null 均按 404 拒绝且不得落证或写库
    for (const deniedViewer of [OTHER_USER, HANDOVER_USER, null]) {
      let recorded = false;
      await expect(
        runOwnershipScope(async () => {
          try {
            await service.applyStepDecisions(
              CARD_ID,
              { stepDecisions: [{ stepId: "step-1", decision: "approve" }] },
              deniedViewer,
            );
          } finally {
            recorded = hasOwnershipAssertion("agent-session", "write");
          }
        }),
      ).rejects.toThrow(expect.objectContaining({ status: 404 }));
      expect(recorded).toBe(false);
    }
    expect(updateCard).not.toHaveBeenCalled();

    // 发起人通过校验并落 agent-session:write 证据
    let ownerRecorded = false;
    await runOwnershipScope(async () => {
      await service.applyStepDecisions(
        CARD_ID,
        {
          stepDecisions: [
            { stepId: "step-1", decision: "approve" },
            { stepId: "step-2", decision: "skip" },
            { stepId: "step-3", decision: "skip" },
          ],
        },
        OWNER_USER,
      );
      ownerRecorded = hasOwnershipAssertion("agent-session", "write");
    });
    expect(ownerRecorded).toBe(true);

    // 管理员同样通过校验并落证
    let adminRecorded = false;
    await runOwnershipScope(async () => {
      await service.applyStepDecisions(
        CARD_ID,
        {
          stepDecisions: [{ stepId: "step-1", decision: "approve" }],
        },
        ADMIN_USER,
      );
      adminRecorded = hasOwnershipAssertion("agent-session", "write");
    });
    expect(adminRecorded).toBe(true);
  });

  it("enforces write ownership and records agent-session:write assertion on updateStepProgress", async () => {
    const { service, updateCard } = makeHarness({
      cardStatus: "approved",
      steps: [
        {
          id: "step-1",
          title: "执行检查",
          detail: "只读扫描",
          status: "approved",
        },
      ],
    });

    for (const deniedViewer of [OTHER_USER, HANDOVER_USER, null]) {
      let recorded = false;
      await expect(
        runOwnershipScope(async () => {
          try {
            await service.updateStepProgress(
              CARD_ID,
              "step-1",
              { status: "in_progress" },
              deniedViewer,
            );
          } finally {
            recorded = hasOwnershipAssertion("agent-session", "write");
          }
        }),
      ).rejects.toThrow(expect.objectContaining({ status: 404 }));
      expect(recorded).toBe(false);
    }
    expect(updateCard).not.toHaveBeenCalled();

    let recorded = false;
    await runOwnershipScope(async () => {
      await service.updateStepProgress(
        CARD_ID,
        "step-1",
        { status: "in_progress" },
        OWNER_USER,
      );
      recorded = hasOwnershipAssertion("agent-session", "write");
    });
    expect(recorded).toBe(true);
  });

  it("returns 404 when card or parent session does not exist", async () => {
    const missingCard = makeHarness({ cardMissing: true });
    await expect(
      missingCard.service.getChecklist(CARD_ID, ADMIN_USER),
    ).rejects.toBeInstanceOf(AgentPlanError);

    const missingSession = makeHarness({ sessionMissing: true });
    await expect(
      missingSession.service.getChecklist(CARD_ID, ADMIN_USER),
    ).rejects.toBeInstanceOf(AgentPlanError);
  });
});

describe("StepDecisionsService — step decisions, tool tightening & validation", () => {
  it("normalizes legacy steps deterministically and computes counts on GET checklist", async () => {
    const { service } = makeHarness({
      cardStatus: "proposed",
      steps: [
        { title: "旧步骤一", detail: "无 id 无 status" },
        { title: "旧步骤二" },
      ],
    });

    const checklist = await service.getChecklist(CARD_ID, OWNER_USER);
    expect(checklist.steps).toEqual([
      {
        id: "step-1",
        title: "旧步骤一",
        detail: "无 id 无 status",
        status: "proposed",
      },
      {
        id: "step-2",
        title: "旧步骤二",
        detail: "",
        status: "proposed",
      },
    ]);
    expect(checklist.totalSteps).toBe(2);
    expect(checklist.approvedCount).toBe(0);
    expect(checklist.skippedCount).toBe(0);
    expect(checklist.approvedStepsDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects approving 0 steps with 400 and performs zero DB updates or audit writes", async () => {
    const { service, updateCard, auditLogs } = makeHarness();

    // 全部跳过 -> 0 个批准 -> 400
    await expect(
      service.applyStepDecisions(
        CARD_ID,
        {
          stepDecisions: [
            { stepId: "step-1", decision: "skip" },
            { stepId: "step-2", decision: "skip" },
            { stepId: "step-3", decision: "skip" },
          ],
        },
        OWNER_USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // 仅跳过 1 步且其余仍处于 proposed -> 0 个批准 -> 400
    await expect(
      service.applyStepDecisions(
        CARD_ID,
        {
          stepDecisions: [{ stepId: "step-3", decision: "skip" }],
        },
        OWNER_USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // 空决策列表 -> 400
    await expect(
      service.applyStepDecisions(CARD_ID, { stepDecisions: [] }, OWNER_USER),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(updateCard).not.toHaveBeenCalled();
    expect(auditLogs).toHaveLength(0);
  });

  it("rejects unknown or duplicate stepId with 400", async () => {
    const { service, updateCard, auditLogs } = makeHarness();

    await expect(
      service.applyStepDecisions(
        CARD_ID,
        {
          stepDecisions: [
            { stepId: "step-1", decision: "approve" },
            { stepId: "non-existent-step", decision: "skip" },
          ],
        },
        OWNER_USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.applyStepDecisions(
        CARD_ID,
        {
          stepDecisions: [
            { stepId: "step-1", decision: "approve" },
            { stepId: "step-1", decision: "skip" },
          ],
        },
        OWNER_USER,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(updateCard).not.toHaveBeenCalled();
    expect(auditLogs).toHaveLength(0);
  });

  it("tightens allowed tools by removing ONLY tools exclusively referenced by skipped steps", async () => {
    const { service, getStoredCard } = makeHarness();

    // step-1 (approved): read_file, grep_search
    // step-2 (approved): read_file, edit_file
    // step-3 (skipped):  edit_file (shared!), db_drop_table (exclusive to skipped!)
    // base scope also includes list_dir (not referenced by any skipped step)
    const res = await service.applyStepDecisions(
      CARD_ID,
      {
        stepDecisions: [
          { stepId: "step-1", decision: "approve" },
          { stepId: "step-2", decision: "approve" },
          { stepId: "step-3", decision: "skip" },
        ],
      },
      OWNER_USER,
    );

    expect(res.totalSteps).toBe(3);
    expect(res.approvedCount).toBe(2);
    expect(res.skippedCount).toBe(1);
    expect(res.completedCount).toBe(0);
    expect(res.failedCount).toBe(0);

    // db_drop_table 被移除；edit_file 因 step-2 仍需使用而保留；list_dir 未被跳过步骤独占而保留
    expect(res.tightenedAllowedTools).toEqual([
      "read_file",
      "grep_search",
      "edit_file",
      "list_dir",
    ]);
    expect(res.tightenedAllowedTools).not.toContain("db_drop_table");

    // directive 显式禁止跳过步骤并列出撤销工具与完整 digest
    expect(res.approvedStepsDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(res.checklistDirective).toContain(res.approvedStepsDigest);
    expect(res.checklistDirective).toContain("FORBIDDEN / SKIPPED STEPS (1)");
    expect(res.checklistDirective).toContain("[step-3] 清理历史数据表");
    expect(res.checklistDirective).toContain("EXPLICITLY SKIPPED BY USER");
    expect(res.checklistDirective).toContain("db_drop_table");

    // P1-4: 持久化收紧后的 allowedScope.tools（保留 pathPrefixes 等其余约束），且版本递增为 4
    expect(getStoredCard().version).toBe(4);
    expect(getStoredCard().allowedScope.tools).toEqual([
      "read_file",
      "grep_search",
      "edit_file",
      "list_dir",
    ]);
    expect(getStoredCard().allowedScope.tools).not.toContain("db_drop_table");
    expect(getStoredCard().allowedScope.pathPrefixes).toEqual(["/src"]);
  });

  it("atomically tightens and re-signs session.contextJson.planGrant when skipping tools on an approved card (P1-4)", async () => {
    const initialTools = [
      "read_file",
      "grep_search",
      "edit_file",
      "db_drop_table",
      "list_dir",
    ];
    const initialScope: AgentPlanScope = {
      tools: initialTools,
      pathPrefixes: ["/src"],
    };
    const initialDigest = "a".repeat(64);
    const initialGrant: PlanGrantSnapshot = {
      cardId: CARD_ID,
      digest: initialDigest,
      version: 3,
      allowedScope: initialScope,
      approvedBy: "user:101",
      approvedAt: "2026-12-26T00:00:00.000Z",
      grantHash: "",
    };
    initialGrant.grantHash = computeGrantHash(
      initialGrant,
      SESSION_ID,
      resolvePlanGrantSecret(),
    );

    const { service, getStoredCard, getStoredSession, txMock, txQueryMock } =
      makeHarness({
        cardStatus: "approved",
        cardVersion: 3,
        allowedScope: initialScope,
        sessionContextJson: {
          planIdentity: "plan",
          planGrant: initialGrant,
        },
        useTransaction: true,
      });

    // Before skipping step-3, db_drop_table was allowed by PlanGrantGuard
    expect(
      checkWithinPlanGrant({
        contextJson: getStoredSession().contextJson,
        sessionId: SESSION_ID,
        sessionKind: "plan",
        toolName: "db_drop_table",
        tier: "write",
        args: { path: "/src/schema.sql" },
      }).allowed,
    ).toBe(true);

    const res = await service.applyStepDecisions(
      CARD_ID,
      {
        stepDecisions: [
          { stepId: "step-1", decision: "approve" },
          { stepId: "step-2", decision: "approve" },
          { stepId: "step-3", decision: "skip" },
        ],
      },
      OWNER_USER,
    );

    expect(txMock).toHaveBeenCalledTimes(1);
    expect(txQueryMock).toHaveBeenCalledTimes(1);
    expect(res.tightenedAllowedTools).not.toContain("db_drop_table");

    // 1. Persisted card.allowedScope.tools drops skipped tool
    expect(getStoredCard().version).toBe(4);
    expect(getStoredCard().allowedScope.tools).toEqual([
      "read_file",
      "grep_search",
      "edit_file",
      "list_dir",
    ]);

    // 2. Persisted session.contextJson.planGrant drops skipped tool & re-signs HMAC
    const updatedGrant = getStoredSession().contextJson
      ?.planGrant as PlanGrantSnapshot;
    expect(updatedGrant).toBeDefined();
    expect(updatedGrant.version).toBe(4);
    expect(updatedGrant.allowedScope.tools).toEqual([
      "read_file",
      "grep_search",
      "edit_file",
      "list_dir",
    ]);
    expect(updatedGrant.allowedScope.pathPrefixes).toEqual(["/src"]);
    expect(updatedGrant.grantHash).not.toBe(initialGrant.grantHash);

    // 3. PlanGrantGuard immediately denies revoked tool with SCOPE_DENIED (NOT TAMPERED!)
    const deniedVerdict = checkWithinPlanGrant({
      contextJson: getStoredSession().contextJson,
      sessionId: SESSION_ID,
      sessionKind: "plan",
      toolName: "db_drop_table",
      tier: "write",
      args: { path: "/src/schema.sql" },
    });
    expect(deniedVerdict.allowed).toBe(false);
    expect(deniedVerdict.reasonCode).toBe("PLAN_GRANT_SCOPE_DENIED");

    // 4. PlanGrantGuard still allows non-skipped tools under valid re-signed HMAC
    const allowedVerdict = checkWithinPlanGrant({
      contextJson: getStoredSession().contextJson,
      sessionId: SESSION_ID,
      sessionKind: "plan",
      toolName: "edit_file",
      tier: "write",
      args: { path: "/src/app.ts" },
    });
    expect(allowedVerdict.allowed).toBe(true);
  });

  it("also tightens planGrant via repository fallback when manager.transaction is absent", async () => {
    const initialScope: AgentPlanScope = {
      tools: ["read_file", "edit_file", "db_drop_table"],
      pathPrefixes: ["/src"],
    };
    const initialGrant: PlanGrantSnapshot = {
      cardId: CARD_ID,
      digest: "b".repeat(64),
      version: 3,
      allowedScope: initialScope,
      approvedBy: "user:101",
      approvedAt: "2026-12-26T00:00:00.000Z",
      grantHash: "",
    };
    initialGrant.grantHash = computeGrantHash(
      initialGrant,
      SESSION_ID,
      resolvePlanGrantSecret(),
    );

    const { service, getStoredCard, getStoredSession, updateSession } =
      makeHarness({
        cardStatus: "approved",
        cardVersion: 3,
        allowedScope: initialScope,
        sessionContextJson: {
          planIdentity: "plan",
          planGrant: initialGrant,
        },
        useTransaction: false,
      });

    await service.applyStepDecisions(
      CARD_ID,
      {
        stepDecisions: [
          { stepId: "step-1", decision: "approve" },
          { stepId: "step-2", decision: "approve" },
          { stepId: "step-3", decision: "skip" },
        ],
      },
      OWNER_USER,
    );

    expect(updateSession).toHaveBeenCalledTimes(1);
    expect(getStoredCard().allowedScope.tools).not.toContain("db_drop_table");
    const verdict = checkWithinPlanGrant({
      contextJson: getStoredSession().contextJson,
      sessionId: SESSION_ID,
      sessionKind: "plan",
      toolName: "db_drop_table",
      tier: "write",
      args: { path: "/src/app.ts" },
    });
    expect(verdict.allowed).toBe(false);
    expect(verdict.reasonCode).toBe("PLAN_GRANT_SCOPE_DENIED");
  });

  it("never widens an explicit empty allowedScope.tools whitelist and derives from steps when tools is undefined", () => {
    const steps = normalizePlanSteps([
      {
        id: "s1",
        title: "Read",
        detail: "",
        status: "approved",
        requiredTools: ["read_file"],
      },
      {
        id: "s2",
        title: "Drop",
        detail: "",
        status: "skipped",
        requiredTools: ["db_drop"],
      },
    ]);

    expect(computeTightenedAllowedTools(steps, [])).toEqual({
      tightenedAllowedTools: [],
      removedTools: [],
    });

    expect(computeTightenedAllowedTools(steps, undefined)).toEqual({
      tightenedAllowedTools: ["read_file"],
      removedTools: ["db_drop"],
    });
  });

  it("scrubs secrets from editedDetail, enforces 2000-char limit, marks editedByUser, and writes audit log", async () => {
    const { service, auditLogs, updateCard, saveCard } = makeHarness();

    const longSuffix = "x".repeat(2500);
    const rawDetail =
      `使用 Authorization: Bearer topsecret_token_value_99999 ` +
      `与 api_key=sk-live-1234567890abcdef123456 排查，附加 ${longSuffix}`;

    const res = await service.applyStepDecisions(
      CARD_ID,
      {
        stepDecisions: [
          {
            stepId: "step-1",
            decision: "approve",
            editedDetail: rawDetail,
          },
          { stepId: "step-2", decision: "skip" },
          { stepId: "step-3", decision: "skip" },
        ],
      },
      OWNER_USER,
    );

    const step1 = res.steps.find((s) => s.id === "step-1")!;
    expect(step1.editedByUser).toBe(true);
    expect(step1.detail.length).toBeLessThanOrEqual(MAX_STEP_DETAIL_LENGTH);
    expect(step1.detail).not.toContain("topsecret_token_value_99999");
    expect(step1.detail).not.toContain("sk-live-1234567890abcdef123456");
    expect(step1.detail).toContain("[REDACTED]");
    expect(res.checklistDirective).not.toContain("topsecret_token_value_99999");
    expect(res.checklistDirective).not.toContain(
      "sk-live-1234567890abcdef123456",
    );

    // 仅走条件 UPDATE，绝不调用 save
    expect(updateCard).toHaveBeenCalledTimes(1);
    expect(saveCard).not.toHaveBeenCalled();

    // 审计日志按约定 action 落账且不泄露明文密钥
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]).toMatchObject({
      userId: OWNER_USER.id,
      username: OWNER_USER.username,
      action: STEP_DECISIONS_AUDIT_ACTION,
      resource: "agent_plan_card",
      resourceId: CARD_ID,
      result: "success",
      detail: expect.objectContaining({
        sessionId: SESSION_ID,
        totalSteps: 3,
        approvedCount: 1,
        skippedCount: 2,
        editedCount: 1,
        approvedStepsDigest: res.approvedStepsDigest,
        tightenedAllowedTools: ["read_file", "grep_search", "list_dir"],
        removedTools: ["edit_file", "db_drop_table"],
      }),
    });
    expect(JSON.stringify(auditLogs[0])).not.toContain(
      "topsecret_token_value_99999",
    );
  });

  it("throws 409 on CAS version conflict or terminal card status and skips audit log", async () => {
    const conflictHarness = makeHarness({ casAffected: 0 });
    await expect(
      conflictHarness.service.applyStepDecisions(
        CARD_ID,
        { stepDecisions: [{ stepId: "step-1", decision: "approve" }] },
        OWNER_USER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(conflictHarness.auditLogs).toHaveLength(0);

    for (const terminalStatus of ["rejected", "exited"] as const) {
      const terminalHarness = makeHarness({ cardStatus: terminalStatus });
      await expect(
        terminalHarness.service.applyStepDecisions(
          CARD_ID,
          { stepDecisions: [{ stepId: "step-1", decision: "approve" }] },
          OWNER_USER,
        ),
      ).rejects.toBeInstanceOf(AgentPlanError);
      expect(terminalHarness.updateCard).not.toHaveBeenCalled();
    }
  });

  it("fails open when AuditService.log throws after CAS commit", async () => {
    const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation();
    const { service } = makeHarness({ auditShouldFail: true });

    const res = await service.applyStepDecisions(
      CARD_ID,
      { stepDecisions: [{ stepId: "step-1", decision: "approve" }] },
      OWNER_USER,
    );

    expect(res.approvedCount).toBe(1);
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("produces deterministic approvedStepsDigest sensitive to edits and skips", () => {
    const baseSteps = normalizePlanSteps([
      {
        id: "step-1",
        title: "Check",
        detail: "Detail A",
        status: "proposed",
        requiredTools: ["read_file"],
      },
      {
        id: "step-2",
        title: "Edit",
        detail: "Detail B",
        status: "proposed",
        requiredTools: ["edit_file"],
      },
    ]);

    const r1 = applyPlanStepDecisions({
      steps: baseSteps,
      stepDecisions: [
        { stepId: "step-1", decision: "approve" },
        { stepId: "step-2", decision: "skip" },
      ],
      nowIso: "2026-12-27T00:00:00.000Z",
    });
    const r2 = applyPlanStepDecisions({
      steps: baseSteps,
      stepDecisions: [
        { stepId: "step-1", decision: "approve" },
        { stepId: "step-2", decision: "skip" },
      ],
      nowIso: "2026-12-27T01:00:00.000Z",
    });
    const rEdited = applyPlanStepDecisions({
      steps: baseSteps,
      stepDecisions: [
        { stepId: "step-1", decision: "approve", editedDetail: "Detail A2" },
        { stepId: "step-2", decision: "skip" },
      ],
    });

    expect(r1.approvedStepsDigest).toBe(r2.approvedStepsDigest);
    expect(r1.approvedStepsDigest).not.toBe(rEdited.approvedStepsDigest);
    expect(computeApprovedStepsDigest(r1.steps)).toBe(r1.approvedStepsDigest);
  });
});

describe("StepDecisionsService — live step progress & forbidden skipped transitions", () => {
  it("transitions approved steps across in_progress -> completed/failed, scrubs note, and keeps approvedStepsDigest stable", async () => {
    const { service, auditLogs, getStoredCard } = makeHarness({
      cardStatus: "approved",
      steps: [
        {
          id: "step-1",
          title: "检查配置",
          detail: "只读",
          status: "approved",
          requiredTools: ["read_file"],
        },
        {
          id: "step-2",
          title: "修改代码",
          detail: "写入",
          status: "approved",
          requiredTools: ["edit_file"],
        },
        {
          id: "step-3",
          title: "高风险删除",
          detail: "已跳过",
          status: "skipped",
          requiredTools: ["db_drop_table"],
        },
      ],
    });

    const before = await service.getChecklist(CARD_ID, OWNER_USER);
    expect(before.approvedCount).toBe(2);
    expect(before.skippedCount).toBe(1);
    expect(before.completedCount).toBe(0);

    // step-1: approved -> in_progress with secret-bearing note
    const notePayload =
      `连接到 postgres://app:SuperSecretPass123@db.internal:5432/prod 校验中 ` +
      "n".repeat(1200);
    const inProgress = await service.updateStepProgress(
      CARD_ID,
      "step-1",
      { status: "in_progress", note: notePayload },
      OWNER_USER,
    );

    expect(inProgress.updatedStep.status).toBe("in_progress");
    expect(inProgress.updatedStep.note).toBeDefined();
    expect(inProgress.updatedStep.note!.length).toBeLessThanOrEqual(
      MAX_STEP_NOTE_LENGTH,
    );
    expect(inProgress.updatedStep.note).not.toContain("SuperSecretPass123");
    expect(inProgress.updatedStep.note).toContain("[REDACTED]");
    expect(inProgress.approvedStepsDigest).toBe(before.approvedStepsDigest);
    expect(inProgress.approvedCount).toBe(2);
    expect(inProgress.completedCount).toBe(0);

    // step-1: in_progress -> completed
    const completed = await service.updateStepProgress(
      CARD_ID,
      "step-1",
      { status: "completed", note: "配置核验通过" },
      OWNER_USER,
    );
    expect(completed.updatedStep.status).toBe("completed");
    expect(completed.completedCount).toBe(1);
    expect(completed.approvedCount).toBe(2);
    expect(completed.approvedStepsDigest).toBe(before.approvedStepsDigest);

    // step-2: approved -> failed -> in_progress (retry) -> completed
    const failed = await service.updateStepProgress(
      CARD_ID,
      "step-2",
      { status: "failed", note: "首次构建超时" },
      OWNER_USER,
    );
    expect(failed.failedCount).toBe(1);
    expect(failed.completedCount).toBe(1);

    const retried = await service.updateStepProgress(
      CARD_ID,
      "step-2",
      { status: "in_progress" },
      OWNER_USER,
    );
    expect(retried.failedCount).toBe(0);
    expect(retried.updatedStep.status).toBe("in_progress");

    // 已经落库版本应从 3 递增到 7（4 次 CAS 更新）
    expect(getStoredCard().version).toBe(7);
    expect(auditLogs[auditLogs.length - 1]?.action).toBe(
      STEP_PROGRESS_AUDIT_ACTION,
    );
  });

  it("rejects ANY progress transition on a skipped step with 409 Conflict", async () => {
    const { service, updateCard } = makeHarness({
      cardStatus: "approved",
      steps: [
        {
          id: "step-1",
          title: "已批准步骤",
          detail: "",
          status: "approved",
        },
        {
          id: "step-2",
          title: "已跳过步骤",
          detail: "",
          status: "skipped",
        },
      ],
    });

    for (const targetStatus of [
      "in_progress",
      "completed",
      "failed",
    ] as const) {
      await expect(
        service.updateStepProgress(
          CARD_ID,
          "step-2",
          { status: targetStatus },
          OWNER_USER,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    }

    expect(updateCard).not.toHaveBeenCalled();
  });

  it("rejects progress transitions on unapproved proposed steps (409), completed regression (409), and unknown stepId (404)", async () => {
    const { service, updateCard } = makeHarness({
      cardStatus: "proposed",
      steps: [
        { id: "step-1", title: "待批准", detail: "", status: "proposed" },
        { id: "step-2", title: "已完成", detail: "", status: "completed" },
      ],
    });

    // proposed -> 409
    await expect(
      service.updateStepProgress(
        CARD_ID,
        "step-1",
        { status: "in_progress" },
        OWNER_USER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    // completed -> in_progress / failed -> 409
    await expect(
      service.updateStepProgress(
        CARD_ID,
        "step-2",
        { status: "in_progress" },
        OWNER_USER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.updateStepProgress(
        CARD_ID,
        "step-2",
        { status: "failed" },
        OWNER_USER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    // unknown stepId -> 404
    await expect(
      service.updateStepProgress(
        CARD_ID,
        "does-not-exist",
        { status: "in_progress" },
        OWNER_USER,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(updateCard).not.toHaveBeenCalled();
  });

  it("rejects skipping a step that has already started execution (409)", async () => {
    const { service, updateCard } = makeHarness({
      cardStatus: "approved",
      steps: [
        { id: "step-1", title: "进行中", detail: "", status: "in_progress" },
        { id: "step-2", title: "已批准", detail: "", status: "approved" },
      ],
    });

    await expect(
      service.applyStepDecisions(
        CARD_ID,
        {
          stepDecisions: [
            { stepId: "step-1", decision: "skip" },
            { stepId: "step-2", decision: "approve" },
          ],
        },
        OWNER_USER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(updateCard).not.toHaveBeenCalled();
  });
});
