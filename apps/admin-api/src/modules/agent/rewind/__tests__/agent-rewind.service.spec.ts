import { BadRequestException, RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import type { QueryRunner, Repository } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import {
  WRITE_GUARD_KEY,
  type WriteGuardMetadata,
} from "../../../../common/decorators/write-guard.decorator";
import type { AppError } from "../../../../common/errors/app-error";
import {
  hasOwnershipAssertion,
  runOwnershipScope,
} from "../../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { AddAgentRewindCheckpoints1790000000430 } from "../../../../migrations/1790000000430-AddAgentRewindCheckpoints";
import type { AuditService } from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import {
  AGENT_TERMINAL_STATUSES,
  type AgentSession,
  type AgentSessionStatus,
} from "../../entities/agent-session.entity";
import type { AgentStep } from "../../entities/agent-step.entity";
import type { AgentToolCall } from "../../entities/agent-tool-call.entity";
import {
  type AgentSessionService,
  AppendStepRejectedError,
  type AppendStepInput,
  type CreateSessionInput,
} from "../../runtime/agent-session.service";
import { AgentRewindController } from "../agent-rewind.controller";
import {
  AGENT_REWIND_AUDIT_ACTIONS,
  AgentRewindService,
} from "../agent-rewind.service";
import type { AgentRewindCheckpoint } from "../entities/agent-rewind-checkpoint.entity";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION_ID = "22222222-2222-4222-8222-222222222222";

const OWNER: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const ASSIGNEE: AuthUser = {
  id: 202,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const STRANGER: AuthUser = {
  id: 303,
  username: "charlie",
  email: "charlie@example.com",
  role: UserRole.USER,
  isActive: true,
};

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

class InMemoryCheckpointRepo {
  rows: AgentRewindCheckpoint[] = [];
  private seq = 0;

  create(partial: Partial<AgentRewindCheckpoint>): AgentRewindCheckpoint {
    this.seq += 1;
    return {
      id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(this.seq).padStart(12, "0")}`,
      sessionId: partial.sessionId ?? "",
      stepSeq: partial.stepSeq ?? 0,
      label: partial.label ?? "",
      kind: partial.kind ?? "manual",
      summary: partial.summary ?? null,
      affectedArtifacts: partial.affectedArtifacts ?? [],
      metadata: partial.metadata ?? {},
      createdBy: partial.createdBy ?? null,
      createdAt: partial.createdAt ?? new Date(1700000000000 + this.seq * 1000),
    };
  }

  async save(row: AgentRewindCheckpoint): Promise<AgentRewindCheckpoint> {
    this.rows.push(row);
    return row;
  }

  async find(opts: {
    where?: { sessionId?: string };
    order?: { createdAt?: "ASC" | "DESC"; stepSeq?: "ASC" | "DESC" };
  }): Promise<AgentRewindCheckpoint[]> {
    const filtered = this.rows.filter(
      (r) => !opts.where?.sessionId || r.sessionId === opts.where.sessionId,
    );
    return filtered.sort((a, b) => {
      const timeDiff = b.createdAt.getTime() - a.createdAt.getTime();
      if (timeDiff !== 0) return timeDiff;
      return b.stepSeq - a.stepSeq;
    });
  }
}

interface HarnessOptions {
  status?: AgentSessionStatus;
  title?: string;
  assignedToUserId?: number | null;
  steps?: AgentStep[];
  toolCalls?: AgentToolCall[];
}

function makeStep(
  overrides: Partial<AgentStep> & { id: string; seq: number },
): AgentStep {
  return {
    sessionId: SESSION_ID,
    role: "assistant",
    content: `step-${overrides.seq}`,
    reasoning: null,
    toolCallsJson: null,
    toolCallId: null,
    tokensIn: 10,
    tokensOut: 20,
    latencyMs: 50,
    provider: "openai",
    model: "gpt-4o",
    costMicroUsd: null,
    promptVersion: "unversioned",
    summary: null,
    clientMessageId: null,
    createdAt: new Date(1700000000000 + overrides.seq * 1000),
    ...overrides,
  };
}

function makeToolCall(
  overrides: Partial<AgentToolCall> & {
    id: string;
    toolName: string;
    tier: AgentToolCall["tier"];
    status: AgentToolCall["status"];
  },
): AgentToolCall {
  return {
    sessionId: SESSION_ID,
    stepId: null,
    toolCallId: null,
    argsJson: null,
    resultJson: null,
    resultTruncated: false,
    errorMessage: null,
    approvalId: null,
    durationMs: 12,
    stateChangedAt: new Date(1700000005000),
    createdAt: new Date(1700000005000),
    ...overrides,
  };
}

function createHarness(opts: HarnessOptions = {}) {
  const checkpointRepo = new InMemoryCheckpointRepo();
  const sessionsMap = new Map<string, AgentSession>();
  const stepsBySession = new Map<string, AgentStep[]>();
  const toolCallsBySession = new Map<string, AgentToolCall[]>();
  const auditCalls: Array<Record<string, unknown>> = [];
  let createdCounter = 0;

  const baseSession: AgentSession = {
    id: SESSION_ID,
    createdBy: "user:alice",
    assignedToUserId: opts.assignedToUserId ?? ASSIGNEE.id,
    kind: "chat",
    status: opts.status ?? "running",
    title: opts.title ?? "部署排查会话",
    titleSource: "user",
    titleGeneratedAt: null,
    titleMessageSeqs: [],
    triggerSource: "user:101",
    parentSessionId: null,
    contextJson: { projectId: "proj-1", env: "staging" },
    reviewKey: null,
    scopeJson: { projectIds: ["proj-1"] },
    budgetJson: {
      maxSteps: 30,
      maxTokens: 100000,
      wallClockMs: 300000,
      maxToolCalls: 50,
    },
    resultJson: null,
    summary: null,
    errorMessage: null,
    waitingFor: null,
    totalSteps: (opts.steps ?? []).length,
    totalTokensIn: 0,
    totalTokensOut: 0,
    totalToolCalls: (opts.toolCalls ?? []).length,
    autoResumeCount: 0,
    backlogReenqueueCount: 0,
    contextFoldStreak: 0,
    contextFoldLedger: [],
    startedAt: new Date(1700000000000),
    finishedAt: null,
    subagentTimeoutAt: null,
    createdAt: new Date(1700000000000),
    updatedAt: new Date(1700000000000),
    cancelledBy: null,
    cancelReason: null,
    cancelReasonDetail: null,
  };

  sessionsMap.set(SESSION_ID, baseSession);
  stepsBySession.set(
    SESSION_ID,
    opts.steps ?? [
      makeStep({
        id: "step-1",
        seq: 1,
        role: "user",
        content: "检查配置并发布",
      }),
      makeStep({
        id: "step-2",
        seq: 2,
        role: "assistant",
        content: "先读取配置并输出草稿",
      }),
      makeStep({
        id: "step-3",
        seq: 3,
        role: "assistant",
        content: "已修改文件并触发部署",
      }),
      makeStep({
        id: "step-4",
        seq: 4,
        role: "assistant",
        content: "尝试删除旧镜像被策略拒绝",
      }),
    ],
  );
  toolCallsBySession.set(
    SESSION_ID,
    opts.toolCalls ?? [
      makeToolCall({
        id: "tc-1",
        stepId: "step-2",
        toolCallId: "call_read_1",
        toolName: "read_config",
        tier: "read",
        status: "ok",
        argsJson: { filePath: "config/app.yaml" },
        resultJson: { artifactPath: "reports/plan-v1.md" },
      }),
      makeToolCall({
        id: "tc-2",
        stepId: "step-3",
        toolCallId: "call_write_1",
        toolName: "write_file",
        tier: "write",
        status: "ok",
        argsJson: { path: "deploy/release.yaml" },
        resultJson: {
          writtenFiles: ["deploy/release.yaml", "deploy/checksum.txt"],
        },
      }),
      makeToolCall({
        id: "tc-3",
        stepId: "step-3",
        toolCallId: "call_deploy_1",
        toolName: "deploy_release",
        tier: "dangerous",
        status: "timeout",
        argsJson: { target: "staging-cluster" },
      }),
      makeToolCall({
        id: "tc-4",
        stepId: "step-4",
        toolCallId: "call_delete_1",
        toolName: "delete_image",
        tier: "dangerous",
        status: "denied",
        argsJson: { path: "images/old.tar" },
      }),
    ],
  );

  const sessionRepo = {
    update: jest.fn(
      async (
        criteria: { id: string; status?: unknown },
        patch: Partial<AgentSession>,
      ): Promise<{ affected: number }> => {
        const existing = sessionsMap.get(criteria.id);
        if (!existing) return { affected: 0 };
        if (
          criteria.status !== undefined &&
          AGENT_TERMINAL_STATUSES.includes(existing.status)
        ) {
          return { affected: 0 };
        }
        Object.assign(existing, patch);
        return { affected: 1 };
      },
    ),
  } as unknown as Repository<AgentSession>;

  const sessionsService = {
    findById: jest.fn(async (id: string) => sessionsMap.get(id) ?? null),
    listSteps: jest.fn(async (id: string) => [
      ...(stepsBySession.get(id) ?? []),
    ]),
    listToolCalls: jest.fn(async (id: string) => [
      ...(toolCallsBySession.get(id) ?? []),
    ]),
    create: jest.fn(
      async (input: CreateSessionInput): Promise<AgentSession> => {
        createdCounter += 1;
        const newId = `99999999-9999-4999-8999-${String(createdCounter).padStart(12, "0")}`;
        const created: AgentSession = {
          ...baseSession,
          id: newId,
          status: "pending",
          kind: input.kind,
          triggerSource: input.triggerSource,
          title: input.title ?? null,
          parentSessionId: input.parentSessionId ?? null,
          contextJson: input.context ?? null,
          scopeJson: input.scope ?? {},
          budgetJson: input.budget ?? baseSession.budgetJson,
          createdBy: input.createdBy ?? null,
          totalSteps: 0,
          totalToolCalls: 0,
        };
        sessionsMap.set(newId, created);
        stepsBySession.set(newId, []);
        toolCallsBySession.set(newId, []);
        return created;
      },
    ),
    appendStep: jest.fn(
      async (sessionId: string, input: AppendStepInput): Promise<AgentStep> => {
        const target = sessionsMap.get(sessionId);
        if (!target || AGENT_TERMINAL_STATUSES.includes(target.status)) {
          throw new AppendStepRejectedError(sessionId, target?.status ?? null);
        }
        const list = stepsBySession.get(sessionId) ?? [];
        const maxSeq = list.reduce((max, s) => Math.max(max, s.seq), 0);
        const appended = makeStep({
          id: `appended-${sessionId}-${maxSeq + 1}`,
          sessionId,
          seq: maxSeq + 1,
          role: input.role,
          content: input.content ?? null,
          reasoning: input.reasoning ?? null,
          toolCallsJson: input.toolCallsJson ?? null,
          toolCallId: input.toolCallId ?? null,
          tokensIn: input.tokensIn ?? 0,
          tokensOut: input.tokensOut ?? 0,
          latencyMs: input.latencyMs ?? 0,
          provider: input.provider ?? null,
          model: input.model ?? null,
          summary: input.summary ?? null,
        });
        list.push(appended);
        stepsBySession.set(sessionId, list);
        target.totalSteps = list.length;
        return appended;
      },
    ),
  } as unknown as AgentSessionService;

  const auditService = {
    log: jest.fn(async (payload: Record<string, unknown>) => {
      auditCalls.push(payload);
    }),
  } as unknown as AuditService;

  const service = new AgentRewindService(
    checkpointRepo as unknown as Repository<AgentRewindCheckpoint>,
    sessionRepo,
    sessionsService,
    auditService,
  );

  return {
    service,
    checkpointRepo,
    sessionRepo,
    sessionsService,
    sessionsMap,
    stepsBySession,
    toolCallsBySession,
    auditCalls,
  };
}

async function expectValidationFailed400(
  promise: Promise<unknown>,
): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err: unknown) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(BadRequestException);
  expect((caught as AppError).errorCode).toBe("VALIDATION_FAILED");
  expect((caught as AppError).getStatus()).toBe(400);
}

describe("AgentRewindService & Controller", () => {
  describe("Migration 1790000000430-AddAgentRewindCheckpoints", () => {
    it("declares integer created_by, check constraints, DDL indexes, and symmetric up/down", async () => {
      const migration = new AddAgentRewindCheckpoints1790000000430();
      expect(migration.name).toBe("AddAgentRewindCheckpoints1790000000430");

      const upSql: string[] = [];
      const downSql: string[] = [];
      const upRunner = {
        query: jest.fn(async (sql: string) => {
          upSql.push(sql);
        }),
      } as unknown as QueryRunner;
      const downRunner = {
        query: jest.fn(async (sql: string) => {
          downSql.push(sql);
        }),
      } as unknown as QueryRunner;

      await migration.up(upRunner);
      await migration.down(downRunner);

      const joinedUp = upSql.join("\n");
      expect(joinedUp).toContain(
        'CREATE TABLE IF NOT EXISTS "agent_rewind_checkpoints"',
      );
      expect(joinedUp).toContain('"created_by" integer NULL');
      expect(joinedUp).not.toContain('"created_by" uuid');
      expect(joinedUp).not.toContain("CONCURRENTLY");
      expect(joinedUp).toContain(
        "idx_agent_rewind_checkpoints_session_created_at",
      );
      expect(joinedUp).toContain(
        "idx_agent_rewind_checkpoints_session_step_seq",
      );
      expect(joinedUp).toContain("idx_agent_rewind_checkpoints_created_by");

      const joinedDown = downSql.join("\n");
      expect(joinedDown).toContain(
        'DROP INDEX IF EXISTS "idx_agent_rewind_checkpoints_created_by"',
      );
      expect(joinedDown).toContain(
        'DROP INDEX IF EXISTS "idx_agent_rewind_checkpoints_session_step_seq"',
      );
      expect(joinedDown).toContain(
        'DROP INDEX IF EXISTS "idx_agent_rewind_checkpoints_session_created_at"',
      );
      expect(joinedDown).toContain(
        'DROP TABLE IF EXISTS "agent_rewind_checkpoints"',
      );
    });
  });

  describe("Controller AuthZ metadata contract", () => {
    it("enforces strict @Roles vs @WriteGuard separation without coexistence", () => {
      const classRoles = Reflect.getMetadata(ROLES_KEY, AgentRewindController);
      expect(classRoles).toBeUndefined();

      const proto = AgentRewindController.prototype as unknown as Record<
        string,
        object
      >;

      const getMeta = (methodName: string) => {
        const handler = proto[methodName];
        return {
          httpMethod: Reflect.getMetadata(METHOD_METADATA, handler),
          path: Reflect.getMetadata(PATH_METADATA, handler),
          roles: Reflect.getMetadata(ROLES_KEY, handler) as
            UserRole[] | undefined,
          writeGuard: Reflect.getMetadata(WRITE_GUARD_KEY, handler) as
            WriteGuardMetadata | undefined,
        };
      };

      expect(getMeta("listCheckpoints")).toEqual({
        httpMethod: RequestMethod.GET,
        path: "checkpoints",
        roles: [UserRole.ADMIN, UserRole.USER],
        writeGuard: undefined,
      });

      expect(getMeta("createCheckpoint")).toEqual({
        httpMethod: RequestMethod.POST,
        path: "checkpoints",
        roles: undefined,
        writeGuard: { resource: "agent-session", scope: "ownership" },
      });

      expect(getMeta("previewRewind")).toEqual({
        httpMethod: RequestMethod.POST,
        path: "preview",
        roles: [UserRole.ADMIN, UserRole.USER],
        writeGuard: undefined,
      });

      expect(getMeta("executeRewind")).toEqual({
        httpMethod: RequestMethod.POST,
        path: "execute",
        roles: undefined,
        writeGuard: { resource: "agent-session", scope: "ownership" },
      });
    });
  });

  describe("Ownership & WriteGuard enforcement", () => {
    it("blocks unrelated users with uniform 404 on read and write routes without recording ownership assertion", async () => {
      const { service } = createHarness();

      await expect(
        service.listCheckpoints(SESSION_ID, STRANGER),
      ).rejects.toMatchObject({
        errorCode: "AGENT_SESSION_NOT_FOUND",
      });
      await expect(
        service.previewRewind(SESSION_ID, STRANGER, { targetStepSeq: 2 }),
      ).rejects.toMatchObject({
        errorCode: "AGENT_SESSION_NOT_FOUND",
      });

      await runOwnershipScope(async () => {
        await expect(
          service.createCheckpoint(SESSION_ID, STRANGER, {
            stepSeq: 2,
            label: "unauthorized",
          }),
        ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
        expect(hasOwnershipAssertion("agent-session", "write")).toBe(false);

        await expect(
          service.executeRewind(SESSION_ID, STRANGER, {
            targetStepSeq: 2,
            mode: "fork_clean",
          }),
        ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
        expect(hasOwnershipAssertion("agent-session", "write")).toBe(false);
      });
    });

    it("allows handover assignee read-only access (list & preview) while rejecting write actions (create & execute)", async () => {
      const { service } = createHarness();

      const list = await service.listCheckpoints(SESSION_ID, ASSIGNEE);
      expect(list).toEqual({ items: [], total: 0 });

      const preview = await service.previewRewind(SESSION_ID, ASSIGNEE, {
        targetStepSeq: 2,
      });
      expect(preview.sessionId).toBe(SESSION_ID);

      await runOwnershipScope(async () => {
        await expect(
          service.createCheckpoint(SESSION_ID, ASSIGNEE, {
            stepSeq: 2,
            label: "assignee-blocked",
          }),
        ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
        expect(hasOwnershipAssertion("agent-session", "write")).toBe(false);

        await expect(
          service.executeRewind(SESSION_ID, ASSIGNEE, {
            targetStepSeq: 2,
            mode: "fork_clean",
          }),
        ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
        expect(hasOwnershipAssertion("agent-session", "write")).toBe(false);
      });
    });

    it("returns 404 for missing session and records ownership assertion for owner & admin writes", async () => {
      const { service } = createHarness();

      await expect(
        service.listCheckpoints(OTHER_SESSION_ID, ADMIN),
      ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });

      await runOwnershipScope(async () => {
        await service.createCheckpoint(SESSION_ID, OWNER, {
          stepSeq: 2,
          label: "owner-cp",
        });
        expect(hasOwnershipAssertion("agent-session", "write")).toBe(true);
      });

      await runOwnershipScope(async () => {
        await service.executeRewind(SESSION_ID, ADMIN, {
          targetStepSeq: 2,
          mode: "fork_clean",
        });
        expect(hasOwnershipAssertion("agent-session", "write")).toBe(true);
      });
    });
  });

  describe("Checkpoints create & list", () => {
    it("pins checkpoint to valid stepSeq, captures summary and artifacts up to stepSeq only", async () => {
      const { service, auditCalls } = createHarness();

      const created = await service.createCheckpoint(SESSION_ID, OWNER, {
        stepSeq: 2,
        label: "发布前稳定点",
        kind: "post_plan",
        metadata: { ticket: "OPS-42" },
      });

      expect(created.sessionId).toBe(SESSION_ID);
      expect(created.stepSeq).toBe(2);
      expect(created.label).toBe("发布前稳定点");
      expect(created.kind).toBe("post_plan");
      expect(created.createdBy).toBe(OWNER.id);
      expect(created.summary).toContain("step #2");
      expect(created.affectedArtifacts).toEqual([
        "config/app.yaml",
        "reports/plan-v1.md",
      ]);
      // Artifacts from step 3 must NOT leak into step 2 checkpoint
      expect(created.affectedArtifacts).not.toContain("deploy/release.yaml");
      expect(created.metadata).toMatchObject({
        ticket: "OPS-42",
        stepCount: 2,
        toolCallCount: 1,
        lastStepRole: "assistant",
      });

      const listed = await service.listCheckpoints(SESSION_ID, OWNER);
      expect(listed.total).toBe(1);
      expect(listed.items[0].id).toBe(created.id);

      expect(auditCalls).toContainEqual(
        expect.objectContaining({
          action: AGENT_REWIND_AUDIT_ACTIONS.createCheckpoint,
          resourceId: created.id,
        }),
      );
    });

    it("rejects invalid stepSeq (negative, out-of-range, non-integer) with 400 VALIDATION_FAILED", async () => {
      const { service } = createHarness();

      for (const badSeq of [-1, 5, 99, 1.5, Number.NaN]) {
        await expectValidationFailed400(
          service.createCheckpoint(SESSION_ID, OWNER, {
            stepSeq: badSeq,
            label: "bad",
          }),
        );
      }
    });
  });

  describe("Impact preview engine", () => {
    it("computes sideEffectWarning, artifactsAfterTarget, reversible=false, and warning accurately", async () => {
      const { service } = createHarness();

      const preview = await service.previewRewind(SESSION_ID, OWNER, {
        targetStepSeq: 2,
      });

      expect(preview).toEqual({
        sessionId: SESSION_ID,
        currentMaxSeq: 4,
        targetStepSeq: 2,
        stepsToUndoCount: 2,
        toolCallsAfterTarget: [
          { toolName: "write_file", status: "ok", sideEffectWarning: true },
          {
            toolName: "deploy_release",
            status: "timeout",
            sideEffectWarning: true,
          },
          {
            toolName: "delete_image",
            status: "denied",
            sideEffectWarning: false,
          },
        ],
        artifactsAfterTarget: ["deploy/release.yaml", "deploy/checksum.txt"],
        reversible: false,
        warning: expect.stringContaining("write_file, deploy_release"),
      });
    });

    it("marks preview reversible=true and warning=null when only read/denied calls exist after target", async () => {
      const { service } = createHarness();

      const preview = await service.previewRewind(SESSION_ID, OWNER, {
        targetStepSeq: 3,
      });

      expect(preview.stepsToUndoCount).toBe(1);
      expect(preview.toolCallsAfterTarget).toEqual([
        {
          toolName: "delete_image",
          status: "denied",
          sideEffectWarning: false,
        },
      ]);
      expect(preview.artifactsAfterTarget).toEqual([]);
      expect(preview.reversible).toBe(true);
      expect(preview.warning).toBeNull();
    });

    it("rejects out-of-range targetStepSeq with 400 VALIDATION_FAILED", async () => {
      const { service } = createHarness();

      await expectValidationFailed400(
        service.previewRewind(SESSION_ID, OWNER, { targetStepSeq: 10 }),
      );
    });
  });

  describe("Execute rewind", () => {
    it("fork_clean (default) non-destructively clones steps up to targetStepSeq, sets contextJson lineage, and audits", async () => {
      const {
        service,
        sessionsMap,
        stepsBySession,
        toolCallsBySession,
        auditCalls,
      } = createHarness();

      const originalStepsBefore = [...(stepsBySession.get(SESSION_ID) ?? [])];
      const originalToolsBefore = [
        ...(toolCallsBySession.get(SESSION_ID) ?? []),
      ];

      const result = await service.executeRewind(SESSION_ID, OWNER, {
        targetStepSeq: 2,
        reason: "从方案步重新分支",
      });

      expect(result.mode).toBe("fork_clean");
      expect(result.sourceSessionId).toBe(SESSION_ID);
      expect(result.targetStepSeq).toBe(2);
      expect(result.previousMaxSeq).toBe(4);
      expect(result.stepsToUndoCount).toBe(2);
      expect(result.reversible).toBe(false);
      expect(result.newSessionId).toBeTruthy();
      expect(result.copiedSteps).toBe(2);
      expect(result.markerStepId).toBeNull();
      expect(result.markerStepSeq).toBeNull();
      expect(result.contextCursorStepSeq).toBe(2);

      // Original session history & tool calls remain completely untouched
      expect(stepsBySession.get(SESSION_ID)).toEqual(originalStepsBefore);
      expect(toolCallsBySession.get(SESSION_ID)).toEqual(originalToolsBefore);

      // New forked session has exact cloned prefix + lineage fields in contextJson
      const forked = sessionsMap.get(result.newSessionId!);
      expect(forked).toBeDefined();
      expect(forked!.parentSessionId).toBe(SESSION_ID);
      expect(forked!.contextJson).toMatchObject({
        projectId: "proj-1",
        rewoundFromSessionId: SESSION_ID,
        rewoundToStepSeq: 2,
      });

      const forkedSteps = stepsBySession.get(result.newSessionId!) ?? [];
      expect(forkedSteps.map((s) => s.seq)).toEqual([1, 2]);
      expect(forkedSteps.map((s) => s.content)).toEqual([
        "检查配置并发布",
        "先读取配置并输出草稿",
      ]);

      expect(auditCalls).toContainEqual(
        expect.objectContaining({
          action: AGENT_REWIND_AUDIT_ACTIONS.execute,
          resourceId: SESSION_ID,
          detail: expect.objectContaining({
            mode: "fork_clean",
            newSessionId: result.newSessionId,
            targetStepSeq: 2,
            copiedSteps: 2,
          }),
        }),
      );
    });

    it("mark_rewind appends structured rewind_marker step and updates contextJson cursor without deleting audit rows", async () => {
      const {
        service,
        sessionsMap,
        stepsBySession,
        toolCallsBySession,
        auditCalls,
      } = createHarness();

      const result = await service.executeRewind(SESSION_ID, OWNER, {
        targetStepSeq: 2,
        mode: "mark_rewind",
        reason: "标记回退上下文游标",
      });

      expect(result.mode).toBe("mark_rewind");
      expect(result.newSessionId).toBeNull();
      expect(result.copiedSteps).toBeNull();
      expect(result.markerStepId).toBeTruthy();
      expect(result.markerStepSeq).toBe(5);
      expect(result.contextCursorStepSeq).toBe(2);

      // All 4 original steps preserved + 1 appended marker step (no physical deletion)
      const steps = stepsBySession.get(SESSION_ID) ?? [];
      expect(steps).toHaveLength(5);
      expect(steps.slice(0, 4).map((s) => s.seq)).toEqual([1, 2, 3, 4]);
      expect(toolCallsBySession.get(SESSION_ID)).toHaveLength(4);

      const markerStep = steps[4];
      expect(markerStep.role).toBe("system");
      expect(markerStep.summary).toContain("[rewind_marker]");
      const parsedMarker = JSON.parse(markerStep.content ?? "{}") as Record<
        string,
        unknown
      >;
      expect(parsedMarker).toMatchObject({
        kind: "rewind_marker",
        sessionId: SESSION_ID,
        targetStepSeq: 2,
        previousMaxSeq: 4,
        stepsToUndoCount: 2,
        reason: "标记回退上下文游标",
        rewoundByUserId: OWNER.id,
      });

      const updatedSession = sessionsMap.get(SESSION_ID)!;
      expect(updatedSession.contextJson).toMatchObject({
        projectId: "proj-1",
        rewindCursorStepSeq: 2,
        rewoundToStepSeq: 2,
        rewindMarkerStepSeq: 5,
      });

      expect(auditCalls).toContainEqual(
        expect.objectContaining({
          action: AGENT_REWIND_AUDIT_ACTIONS.execute,
          resourceId: SESSION_ID,
          detail: expect.objectContaining({
            mode: "mark_rewind",
            markerStepSeq: 5,
            targetStepSeq: 2,
          }),
        }),
      );
    });

    it("rejects mark_rewind on a terminal session with 400 VALIDATION_FAILED suggesting fork_clean", async () => {
      const { service } = createHarness({ status: "succeeded" });

      await expectValidationFailed400(
        service.executeRewind(SESSION_ID, OWNER, {
          targetStepSeq: 2,
          mode: "mark_rewind",
        }),
      );
    });

    it("rejects invalid targetStepSeq on executeRewind with 400 VALIDATION_FAILED", async () => {
      const { service } = createHarness();

      await expectValidationFailed400(
        service.executeRewind(SESSION_ID, OWNER, {
          targetStepSeq: -3,
          mode: "fork_clean",
        }),
      );
    });

    it("clips a 255-char source session title in fork_clean so forked title stays <= 255 chars", async () => {
      const longTitle = "A".repeat(255);
      const { service, sessionsMap } = createHarness({ title: longTitle });

      const result = await service.executeRewind(SESSION_ID, OWNER, {
        targetStepSeq: 2,
        mode: "fork_clean",
      });

      expect(result.newSessionId).toBeTruthy();
      const forked = sessionsMap.get(result.newSessionId!);
      expect(forked).toBeDefined();
      expect(forked!.title.length).toBeLessThanOrEqual(255);
      expect(forked!.title.length).toBe(255);
      expect(forked!.title.endsWith(" · rewind @2")).toBe(true);
    });
  });
});
