// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1013 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { AddGoalControllerFields1790000000446 } from "../../../../migrations/1790000000446-AddGoalControllerFields";
import type { AuditLogPayload } from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import { GoalControllerController } from "../goal-controller.controller";
import { GoalControllerService } from "../goal-controller.service";
import {
  evaluateGoalTurnVerdict,
  GOAL_CONTROLLER_MAX_NUDGE_LENGTH,
  scrubGoalNudge,
} from "../goal-verdict-evaluator.util";

const SESSION_ID = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE_GOAL_ID = "22222222-2222-4222-8222-222222222222";
const MISSING_SESSION_ID = "99999999-9999-4999-8999-999999999999";

const OWNER_USER: AuthUser = {
  id: 10,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const HANDOVER_USER: AuthUser = {
  id: 20,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const OTHER_USER: AuthUser = {
  id: 30,
  username: "eve",
  email: "eve@example.com",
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

interface StoredGoalRow {
  id: string;
  sessionId: string;
  objective: string;
  phase: "active" | "paused" | "blocked" | "complete";
  blockedReason: string | null;
  maxGoalRounds: number;
  roundsStarted: number;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
  auto_continue: boolean;
  wall_clock_deadline_at: string | null;
  pending_nudge: string | null;
  linked_employee_goal_id: string | null;
  last_verdict_json: unknown;
}

function createHarness(options?: {
  sessionCreatedBy?: string | null;
  sessionAssignedToUserId?: number | null;
  initialGoal?: Partial<StoredGoalRow>;
  steps?: Array<{
    id: string;
    sessionId: string;
    seq: number;
    role: string;
    content: string | null;
    createdAt: Date;
  }>;
  toolCalls?: Array<{
    id: string;
    sessionId: string;
    stepId: string | null;
    status: string;
    createdAt: Date;
  }>;
  forceCasConflict?: boolean;
  queryError?: Error & { code?: string };
}) {
  const goalStore = new Map<string, StoredGoalRow>();
  const sqlLog: Array<{ sql: string; params: unknown[] }> = [];
  const auditLogs: AuditLogPayload[] = [];

  if (options?.initialGoal) {
    const row: StoredGoalRow = {
      id: "33333333-3333-4333-8333-333333333333",
      sessionId: SESSION_ID,
      objective: "Initial objective",
      phase: "active",
      blockedReason: null,
      maxGoalRounds: 6,
      roundsStarted: 1,
      revision: 1,
      createdAt: new Date("2026-12-27T04:00:00.000Z"),
      updatedAt: new Date("2026-12-27T04:00:00.000Z"),
      auto_continue: true,
      wall_clock_deadline_at: "2026-12-27T06:00:00.000Z",
      pending_nudge: null,
      linked_employee_goal_id: null,
      last_verdict_json: null,
      ...options.initialGoal,
    };
    goalStore.set(row.sessionId, row);
  }

  const sessions = new Map<
    string,
    {
      id: string;
      createdBy: string | null;
      assignedToUserId: number | null;
      status: string;
    }
  >([
    [
      SESSION_ID,
      {
        id: SESSION_ID,
        createdBy:
          options?.sessionCreatedBy !== undefined
            ? options.sessionCreatedBy
            : "user:alice",
        assignedToUserId:
          options?.sessionAssignedToUserId !== undefined
            ? options.sessionAssignedToUserId
            : HANDOVER_USER.id,
        status: "running",
      },
    ],
  ]);

  const sessionsRepo = {
    findOne: jest.fn(async ({ where }: { where: { id: string } }) => {
      return sessions.get(where.id) ?? null;
    }),
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      sqlLog.push({ sql, params });
      if (options?.queryError) {
        throw options.queryError;
      }
      const normalized = sql.replace(/\s+/g, " ").trim();

      if (normalized.startsWith("SELECT ")) {
        const sid = String(params[0]);
        const row = goalStore.get(sid);
        return row ? [{ ...row }] : [];
      }

      if (normalized.startsWith('INSERT INTO "agent_session_goals"')) {
        const [
          id,
          sessionId,
          objective,
          maxGoalRounds,
          deadlineIso,
          linkedEmployeeGoalId,
        ] = params as [string, string, string, number, string, string | null];
        const row: StoredGoalRow = {
          id,
          sessionId,
          objective,
          phase: "active",
          blockedReason: null,
          maxGoalRounds,
          roundsStarted: 0,
          revision: 1,
          createdAt: new Date("2026-12-27T05:00:00.000Z"),
          updatedAt: new Date("2026-12-27T05:00:00.000Z"),
          auto_continue: true,
          wall_clock_deadline_at: deadlineIso,
          pending_nudge: null,
          linked_employee_goal_id: linkedEmployeeGoalId,
          last_verdict_json: null,
        };
        goalStore.set(sessionId, row);
        return [{ ...row }];
      }

      if (normalized.startsWith('UPDATE "agent_session_goals"')) {
        if (options?.forceCasConflict) {
          return [];
        }
        const [id, expectedRev, expectedPhase] = params as [
          string,
          number,
          string,
        ];
        const found = [...goalStore.values()].find((r) => r.id === id);
        if (
          !found ||
          found.revision !== expectedRev ||
          found.phase !== expectedPhase
        ) {
          return [];
        }

        if (normalized.includes('SET "objective" = $4')) {
          const [
            ,
            ,
            ,
            objective,
            maxGoalRounds,
            roundsStarted,
            deadlineIso,
            linkedGoalId,
          ] = params as [
            string,
            number,
            string,
            string,
            number,
            number,
            string,
            string | null,
          ];
          const next: StoredGoalRow = {
            ...found,
            objective,
            phase: "active",
            blockedReason: null,
            maxGoalRounds,
            roundsStarted,
            auto_continue: true,
            wall_clock_deadline_at: deadlineIso,
            pending_nudge: null,
            linked_employee_goal_id: linkedGoalId,
            last_verdict_json: null,
            revision: found.revision + 1,
            updatedAt: new Date("2026-12-27T05:05:00.000Z"),
          };
          goalStore.set(found.sessionId, next);
          return [{ ...next }];
        }

        if (normalized.includes('SET "pending_nudge" = $4')) {
          const nudge = params[3] as string;
          const next: StoredGoalRow = {
            ...found,
            pending_nudge: nudge,
            revision: found.revision + 1,
            updatedAt: new Date("2026-12-27T05:06:00.000Z"),
          };
          goalStore.set(found.sessionId, next);
          return [{ ...next }];
        }

        if (normalized.includes('SET "auto_continue" = false')) {
          const clearPending = Boolean(params[3]);
          const next: StoredGoalRow = {
            ...found,
            auto_continue: false,
            pending_nudge: clearPending ? null : found.pending_nudge,
            revision: found.revision + 1,
            updatedAt: new Date("2026-12-27T05:07:00.000Z"),
          };
          goalStore.set(found.sessionId, next);
          return [{ ...next }];
        }

        if (normalized.includes('SET "phase" = $4')) {
          const [
            ,
            ,
            ,
            nextPhase,
            nextBlockedReason,
            nextAutoContinue,
            nextPendingNudge,
            verdictJsonStr,
          ] = params as [
            string,
            number,
            string,
            StoredGoalRow["phase"],
            string | null,
            boolean,
            string | null,
            string,
          ];
          const next: StoredGoalRow = {
            ...found,
            phase: nextPhase,
            blockedReason: nextBlockedReason,
            auto_continue: nextAutoContinue,
            pending_nudge: nextPendingNudge,
            last_verdict_json: JSON.parse(verdictJsonStr),
            revision: found.revision + 1,
            updatedAt: new Date("2026-12-27T05:08:00.000Z"),
          };
          goalStore.set(found.sessionId, next);
          return [{ ...next }];
        }
      }

      throw new Error(`Unexpected SQL in test harness: ${normalized}`);
    }),
  };

  const stepsRepo = {
    find: jest.fn(async () => [...(options?.steps ?? [])]),
    save: jest.fn(),
    insert: jest.fn(),
  };

  const toolCallsRepo = {
    find: jest.fn(async () => [...(options?.toolCalls ?? [])]),
  };

  const auditService = {
    log: jest.fn(async (payload: AuditLogPayload) => {
      auditLogs.push(payload);
    }),
  };

  const service = new GoalControllerService(
    sessionsRepo as never,
    stepsRepo as never,
    toolCallsRepo as never,
    auditService as never,
  );

  return {
    service,
    sessionsRepo,
    stepsRepo,
    toolCallsRepo,
    auditService,
    goalStore,
    sqlLog,
    auditLogs,
  };
}

describe("AddGoalControllerFields1790000000446 (Migration 446)", () => {
  it("adds all 5 columns with ALTER TABLE IF EXISTS and drops them symmetrically in reverse order", async () => {
    const queries: string[] = [];
    const qr = {
      query: async (sql: string) => {
        queries.push(sql);
      },
    };
    const migration = new AddGoalControllerFields1790000000446();
    expect(migration.name).toBe("AddGoalControllerFields1790000000446");

    await migration.up(qr as never);
    expect(queries).toHaveLength(5);
    const upSql = queries.join("\n");
    expect(upSql).toContain('ALTER TABLE IF EXISTS "agent_session_goals"');
    expect(upSql).toContain(
      'ADD COLUMN IF NOT EXISTS "auto_continue" boolean NOT NULL DEFAULT false',
    );
    expect(upSql).toContain(
      'ADD COLUMN IF NOT EXISTS "wall_clock_deadline_at" timestamptz NULL',
    );
    expect(upSql).toContain(
      'ADD COLUMN IF NOT EXISTS "pending_nudge" text NULL',
    );
    expect(upSql).toContain(
      'ADD COLUMN IF NOT EXISTS "linked_employee_goal_id" uuid NULL',
    );
    expect(upSql).toContain(
      'ADD COLUMN IF NOT EXISTS "last_verdict_json" jsonb NULL',
    );

    queries.length = 0;
    await migration.down(qr as never);
    expect(queries).toHaveLength(5);
    expect(queries[0]).toContain('DROP COLUMN IF EXISTS "last_verdict_json"');
    expect(queries[1]).toContain(
      'DROP COLUMN IF EXISTS "linked_employee_goal_id"',
    );
    expect(queries[2]).toContain('DROP COLUMN IF EXISTS "pending_nudge"');
    expect(queries[3]).toContain(
      'DROP COLUMN IF EXISTS "wall_clock_deadline_at"',
    );
    expect(queries[4]).toContain('DROP COLUMN IF EXISTS "auto_continue"');
    for (const sql of queries) {
      expect(sql).toContain('ALTER TABLE IF EXISTS "agent_session_goals"');
    }
  });
});

describe("evaluateGoalTurnVerdict (pure reply verdict evaluator & nudge assembler)", () => {
  const BASE_NOW = Date.parse("2026-12-27T05:00:00.000Z");

  it("enforces wall_clock_exceeded hard stop FIRST even if reply says GOAL_ACHIEVED", () => {
    const result = evaluateGoalTurnVerdict({
      objective: "Ship migration 446",
      assistantReply:
        "[GOAL_ACHIEVED] Deliverable: `apps/admin-api/src/migrations/1790000000446-AddGoalControllerFields.ts` verified.",
      toolCallCount: 4,
      failedToolCount: 0,
      roundsStarted: 1,
      maxGoalRounds: 10,
      nowMs: BASE_NOW,
      wallClockDeadlineMs: BASE_NOW - 1000,
      pendingNudge: "Check edge cases",
    });

    expect(result.verdict).toBe("blocked");
    expect(result.reason).toBe("wall_clock_exceeded");
    expect(result.shouldEnqueueNextTurn).toBe(false);
    expect(result.nudgeConsumed).toBe(false);
    expect(result.nextContinuationPrompt).toBeUndefined();
    expect(result.remainingMinutes).toBe(0);
  });

  it("enforces max_rounds_reached hard stop BEFORE wait_user / achieved / continue", () => {
    const result = evaluateGoalTurnVerdict({
      objective: "Ship migration 446",
      assistantReply: "Awaiting your approval to proceed.",
      toolCallCount: 2,
      failedToolCount: 0,
      roundsStarted: 5,
      maxGoalRounds: 5,
      nowMs: BASE_NOW,
      wallClockDeadlineMs: BASE_NOW + 30 * 60_000,
      pendingNudge: "Keep going",
    });

    expect(result.verdict).toBe("blocked");
    expect(result.reason).toBe("max_rounds_reached");
    expect(result.shouldEnqueueNextTurn).toBe(false);
    expect(result.nudgeConsumed).toBe(false);
    expect(result.remainingRounds).toBe(0);
    expect(result.remainingMinutes).toBe(30);
  });

  it("detects explicit human approval and input waits in English and Chinese", () => {
    const approvalEn = evaluateGoalTurnVerdict({
      objective: "Deploy release",
      assistantReply:
        "Prepared production diff. Awaiting approval before running production rollout.",
      toolCallCount: 2,
      failedToolCount: 0,
      roundsStarted: 1,
      maxGoalRounds: 6,
      nowMs: BASE_NOW,
      wallClockDeadlineMs: BASE_NOW + 20 * 60_000,
    });
    expect(approvalEn.verdict).toBe("wait_user");
    expect(approvalEn.reason).toBe("approval_required");
    expect(approvalEn.shouldEnqueueNextTurn).toBe(false);

    const inputZh = evaluateGoalTurnVerdict({
      objective: "配置告警路由",
      assistantReply:
        "发现两个候选通道，请您确认或提供目标通知群组 ID 后我再继续。",
      toolCallCount: 1,
      failedToolCount: 0,
      roundsStarted: 1,
      maxGoalRounds: 6,
      nowMs: BASE_NOW,
      wallClockDeadlineMs: BASE_NOW + 20 * 60_000,
    });
    expect(inputZh.verdict).toBe("wait_user");
    expect(inputZh.shouldEnqueueNextTurn).toBe(false);
    expect(inputZh.nudgeConsumed).toBe(false);
  });

  it("detects evidence-backed objective completion with zero unresolved blockers (ignoring negated assurance phrases)", () => {
    const result = evaluateGoalTurnVerdict({
      objective: "Implement goal controller endpoints",
      assistantReply: [
        "Objective achieved (no approval required).",
        "Deliverables:",
        "- `apps/admin-api/src/modules/agent/goal-controller/goal-controller.service.ts`",
        "Verification: 18/18 tests passed, 0 failed, zero unresolved blockers.",
      ].join("\n"),
      toolCallCount: 3,
      failedToolCount: 0,
      roundsStarted: 2,
      maxGoalRounds: 8,
      nowMs: BASE_NOW,
      wallClockDeadlineMs: BASE_NOW + 45 * 60_000,
    });

    expect(result.verdict).toBe("achieved");
    expect(result.reason).toBe("objective_achieved");
    expect(result.shouldEnqueueNextTurn).toBe(false);
    expect(result.nudgeConsumed).toBe(false);
    expect(result.evidenceSignals).toContain("completion:explicit_marker");
    expect(result.evidenceSignals).toContain("evidence:deliverable_content");
  });

  it("refuses premature achieved verdict when failedToolCount > 0 or reply lists unresolved blockers or lacks evidence", () => {
    const failedTools = evaluateGoalTurnVerdict({
      objective: "Run migrations and verify",
      assistantReply: "[GOAL_ACHIEVED] Deliverables: migration file created.",
      toolCallCount: 3,
      failedToolCount: 1,
      roundsStarted: 1,
      maxGoalRounds: 5,
      nowMs: BASE_NOW,
      wallClockDeadlineMs: BASE_NOW + 15 * 60_000,
    });
    expect(failedTools.verdict).toBe("continue");
    expect(failedTools.shouldEnqueueNextTurn).toBe(true);
    expect(failedTools.nextContinuationPrompt).toContain(
      "1 tool call(s) failed",
    );

    const bareClaim = evaluateGoalTurnVerdict({
      objective: "Run migrations and verify",
      assistantReply: "Goal achieved.",
      toolCallCount: 0,
      failedToolCount: 0,
      roundsStarted: 1,
      maxGoalRounds: 5,
      nowMs: BASE_NOW,
      wallClockDeadlineMs: BASE_NOW + 15 * 60_000,
    });
    expect(bareClaim.verdict).toBe("continue");
    expect(bareClaim.evidenceSignals).toContain(
      "missing_evidence:deliverable_required",
    );
  });

  it("continues with non-destructive prompt incorporating and scrubbing pendingNudge (<= 1500 chars)", () => {
    const rawNudge =
      "Focus on dark-mode contrast and test Bearer sk-live-secret123456789012345678901234567890 " +
      "x".repeat(2000);
    const scrubbed = scrubGoalNudge(rawNudge);
    expect(scrubbed).not.toBeNull();
    expect(scrubbed!.length).toBeLessThanOrEqual(
      GOAL_CONTROLLER_MAX_NUDGE_LENGTH,
    );
    expect(scrubbed).not.toContain(
      "sk-live-secret123456789012345678901234567890",
    );
    expect(scrubbed).toContain("[REDACTED]");

    const result = evaluateGoalTurnVerdict({
      objective: "Audit dashboard accessibility",
      assistantReply: "Inspected 3 components, moving on to contrast checks.",
      toolCallCount: 2,
      failedToolCount: 0,
      roundsStarted: 2,
      maxGoalRounds: 6,
      nowMs: BASE_NOW,
      wallClockDeadlineMs: BASE_NOW + 25 * 60_000,
      pendingNudge: rawNudge,
    });

    expect(result.verdict).toBe("continue");
    expect(result.reason).toBe("nudge_injected");
    expect(result.shouldEnqueueNextTurn).toBe(true);
    expect(result.nudgeConsumed).toBe(true);
    expect(result.nextContinuationPrompt).toContain("Non-Destructive Resume");
    expect(result.nextContinuationPrompt).toContain(
      "[Mid-Flight Operator Guidance]",
    );
    expect(result.nextContinuationPrompt).toContain("[REDACTED]");
    expect(result.nextContinuationPrompt).not.toContain(
      "sk-live-secret123456789012345678901234567890",
    );
  });

  it("finishes in < 50ms on pathological whitespace/newline replies (ReDoS regression guard)", () => {
    const rawWhitespacePayload = "\n" + " \n".repeat(49990);
    const nonEmptyReDosPayload = `[GOAL_ACHIEVED]${rawWhitespacePayload}end`;

    const startRaw = performance.now();
    const rawResult = evaluateGoalTurnVerdict({
      objective: "Guard regex evaluation against quadratic backtracking",
      assistantReply: rawWhitespacePayload,
      toolCallCount: 0,
      failedToolCount: 0,
      roundsStarted: 1,
      maxGoalRounds: 5,
      nowMs: BASE_NOW,
      wallClockDeadlineMs: BASE_NOW + 30 * 60_000,
    });
    const rawElapsedMs = performance.now() - startRaw;

    expect(rawResult.verdict).toBe("continue");
    expect(rawElapsedMs).toBeLessThan(50);

    const startNonEmpty = performance.now();
    const nonEmptyResult = evaluateGoalTurnVerdict({
      objective: "Guard regex evaluation against quadratic backtracking",
      assistantReply: nonEmptyReDosPayload,
      toolCallCount: 0,
      failedToolCount: 0,
      roundsStarted: 1,
      maxGoalRounds: 5,
      nowMs: BASE_NOW,
      wallClockDeadlineMs: BASE_NOW + 30 * 60_000,
    });
    const nonEmptyElapsedMs = performance.now() - startNonEmpty;

    expect(nonEmptyResult.verdict).toBe("continue");
    expect(nonEmptyResult.evidenceSignals).toContain(
      "missing_evidence:deliverable_required",
    );
    expect(nonEmptyElapsedMs).toBeLessThan(50);

    // Still recognizes legitimate bullet list and markdown table deliverables
    const tableDeliverable = evaluateGoalTurnVerdict({
      objective: "Summarize verification results",
      assistantReply: [
        "[GOAL_ACHIEVED]",
        "  | Check | Status |",
        "  | lint  | pass   |",
      ].join("\n"),
      toolCallCount: 0,
      failedToolCount: 0,
      roundsStarted: 1,
      maxGoalRounds: 5,
      nowMs: BASE_NOW,
      wallClockDeadlineMs: BASE_NOW + 30 * 60_000,
    });
    expect(tableDeliverable.verdict).toBe("achieved");
    expect(tableDeliverable.evidenceSignals).toContain(
      "evidence:deliverable_content",
    );
  });
});

describe("GoalControllerService", () => {
  const NOW = new Date("2026-12-27T05:00:00.000Z");

  it("returns fail-open clean status when no goal row exists yet and enforces read ownership", async () => {
    const { service } = createHarness();

    const ownerStatus = await service.getStatus(SESSION_ID, OWNER_USER, NOW);
    expect(ownerStatus.exists).toBe(false);
    expect(ownerStatus.autoContinue).toBe(false);
    expect(ownerStatus.isAutonomousRunning).toBe(false);
    expect(ownerStatus.degraded).toBe(false);
    expect(ownerStatus.lastVerdict).toBeNull();

    // Handover assignee and ADMIN can read
    const handoverStatus = await service.getStatus(
      SESSION_ID,
      HANDOVER_USER,
      NOW,
    );
    expect(handoverStatus.exists).toBe(false);
    const adminStatus = await service.getStatus(SESSION_ID, ADMIN_USER, NOW);
    expect(adminStatus.exists).toBe(false);

    // Unrelated user or null viewer gets indistinguishable 404
    await expect(
      service.getStatus(SESSION_ID, OTHER_USER, NOW),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    await expect(
      service.getStatus(SESSION_ID, null, NOW),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    await expect(
      service.getStatus(MISSING_SESSION_ID, ADMIN_USER, NOW),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
  });

  it("degrades fail-open on PG 42703 (missing migration column) in getStatus", async () => {
    const pgErr = Object.assign(
      new Error('column "auto_continue" does not exist'),
      {
        code: "42703",
      },
    );
    const { service } = createHarness({ queryError: pgErr });

    const status = await service.getStatus(SESSION_ID, OWNER_USER, NOW);
    expect(status.exists).toBe(false);
    expect(status.degraded).toBe(true);
    expect(status.autoContinue).toBe(false);
  });

  it("enforces confirmed=true, bounds, write ownership, upsert, and audits agent_goal_controller.start", async () => {
    const { service, auditLogs, sqlLog } = createHarness();

    // Handover assignee is read-only and CANNOT start
    await expect(
      service.start(
        SESSION_ID,
        {
          confirmed: true,
          objective: "Autonomous refactor",
          maxGoalRounds: 5,
          maxWallClockMinutes: 30,
        },
        HANDOVER_USER,
        NOW,
      ),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });

    // Missing confirmed: true rejected with 400
    await expect(
      service.start(
        SESSION_ID,
        {
          confirmed: false,
          objective: "Autonomous refactor",
          maxGoalRounds: 5,
          maxWallClockMinutes: 30,
        },
        OWNER_USER,
        NOW,
      ),
    ).rejects.toThrow(BadRequestException);

    // Out-of-bounds maxGoalRounds / maxWallClockMinutes rejected
    await expect(
      service.start(
        SESSION_ID,
        {
          confirmed: true,
          objective: "Autonomous refactor",
          maxGoalRounds: 21,
          maxWallClockMinutes: 30,
        },
        OWNER_USER,
        NOW,
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.start(
        SESSION_ID,
        {
          confirmed: true,
          objective: "Autonomous refactor",
          maxGoalRounds: 5,
          maxWallClockMinutes: 4,
        },
        OWNER_USER,
        NOW,
      ),
    ).rejects.toThrow(BadRequestException);

    // Valid start inserts and arms
    const started = await service.start(
      SESSION_ID,
      {
        confirmed: true,
        objective:
          "Ship goal controller with Bearer sk-secret-1234567890abcdef123456",
        maxGoalRounds: 8,
        maxWallClockMinutes: 45,
        linkedEmployeeGoalId: EMPLOYEE_GOAL_ID,
      },
      OWNER_USER,
      NOW,
    );

    expect(started.exists).toBe(true);
    expect(started.autoContinue).toBe(true);
    expect(started.isAutonomousRunning).toBe(true);
    expect(started.maxGoalRounds).toBe(8);
    expect(started.remainingRounds).toBe(8);
    expect(started.remainingMinutes).toBe(45);
    expect(started.linkedEmployeeGoalId).toBe(EMPLOYEE_GOAL_ID);
    expect(started.objective).toContain("[REDACTED]");
    expect(started.objective).not.toContain("sk-secret-1234567890abcdef123456");

    // Verify exact quoted physical column names used in SQL
    const insertSql = sqlLog.find((entry) =>
      entry.sql.includes('INSERT INTO "agent_session_goals"'),
    )?.sql;
    expect(insertSql).toContain('"sessionId"');
    expect(insertSql).toContain('"maxGoalRounds"');
    expect(insertSql).toContain('"roundsStarted"');
    expect(insertSql).toContain('"auto_continue"');
    expect(insertSql).toContain('"wall_clock_deadline_at"');
    expect(insertSql).toContain('"linked_employee_goal_id"');

    // Audit emitted
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0]).toMatchObject({
      action: "agent_goal_controller.start",
      resource: "agent_session",
      resourceId: SESSION_ID,
      userId: OWNER_USER.id,
      username: OWNER_USER.username,
    });
  });

  it("queues scrubbed pending_nudge without touching agent_steps and drains it on continue evaluateTurn", async () => {
    const { service, stepsRepo, auditLogs, goalStore } = createHarness({
      initialGoal: {
        objective: "Harden API tests",
        maxGoalRounds: 6,
        roundsStarted: 1,
        auto_continue: true,
        wall_clock_deadline_at: "2026-12-27T05:40:00.000Z",
      },
    });

    const nudged = await service.nudge(
      SESSION_ID,
      {
        nudge:
          "Please cover 409 conflicts and redact API_KEY=super_secret_token_value_12345678",
      },
      OWNER_USER,
      NOW,
    );

    expect(nudged.pendingNudge).toContain("409 conflicts");
    expect(nudged.pendingNudge).toContain("[REDACTED]");
    expect(nudged.pendingNudge).not.toContain(
      "super_secret_token_value_12345678",
    );
    // Raw chat steps were NEVER polluted
    expect(stepsRepo.save).not.toHaveBeenCalled();
    expect(stepsRepo.insert).not.toHaveBeenCalled();
    expect(auditLogs[0]).toMatchObject({
      action: "agent_goal_controller.nudge",
      resourceId: SESSION_ID,
    });
    expect(JSON.stringify(auditLogs[0].detail)).not.toContain(
      "super_secret_token_value_12345678",
    );

    // evaluateTurn consumes and drains pending_nudge
    const turnResult = await service.evaluateTurn(
      SESSION_ID,
      {
        assistantReply:
          "Added controller validation; next writing conflict spec.",
        toolCallCount: 2,
        failedToolCount: 0,
      },
      OWNER_USER,
      NOW,
    );

    expect(turnResult.verdict).toBe("continue");
    expect(turnResult.reason).toBe("nudge_injected");
    expect(turnResult.shouldEnqueueNextTurn).toBe(true);
    expect(turnResult.nudgeConsumed).toBe(true);
    expect(turnResult.nextContinuationPrompt).toContain("409 conflicts");
    expect(turnResult.remainingRounds).toBe(5);
    expect(turnResult.remainingMinutes).toBe(40);
    // pending_nudge drained from DB and last_verdict_json persisted
    expect(turnResult.status.pendingNudge).toBeNull();
    expect(goalStore.get(SESSION_ID)?.pending_nudge).toBeNull();
    expect(goalStore.get(SESSION_ID)?.last_verdict_json).toMatchObject({
      verdict: "continue",
      nudgeConsumed: true,
    });
  });

  it("disarms auto_continue cleanly on stop and prevents enqueue or nudge drain afterwards", async () => {
    const { service, auditLogs, goalStore } = createHarness({
      initialGoal: {
        objective: "Migrate workers",
        maxGoalRounds: 6,
        roundsStarted: 1,
        auto_continue: true,
        pending_nudge: "Keep worker concurrency <= 4",
        wall_clock_deadline_at: "2026-12-27T05:30:00.000Z",
      },
    });

    const stopped = await service.stop(
      SESSION_ID,
      { reason: "Operator taking over manually" },
      OWNER_USER,
      NOW,
    );

    expect(stopped.autoContinue).toBe(false);
    expect(stopped.isAutonomousRunning).toBe(false);
    expect(stopped.pendingNudge).toBe("Keep worker concurrency <= 4");
    expect(auditLogs[0]).toMatchObject({
      action: "agent_goal_controller.stop",
      resourceId: SESSION_ID,
    });

    // Evaluating while disarmed does NOT enqueue and does NOT drain pending_nudge
    const evaluated = await service.evaluateTurn(
      SESSION_ID,
      {
        assistantReply: "Still working on worker migration.",
        toolCallCount: 1,
        failedToolCount: 0,
      },
      OWNER_USER,
      NOW,
    );
    expect(evaluated.shouldEnqueueNextTurn).toBe(false);
    expect(evaluated.nextContinuationPrompt).toBeUndefined();
    expect(evaluated.nudgeConsumed).toBe(false);
    expect(goalStore.get(SESSION_ID)?.pending_nudge).toBe(
      "Keep worker concurrency <= 4",
    );
  });

  it("transitions phase to complete on achieved and blocked on wall-clock hard stop", async () => {
    const achievedHarness = createHarness({
      initialGoal: {
        objective: "Complete documentation",
        maxGoalRounds: 5,
        roundsStarted: 2,
        auto_continue: true,
        wall_clock_deadline_at: "2026-12-27T05:20:00.000Z",
      },
    });

    const achieved = await achievedHarness.service.evaluateTurn(
      SESSION_ID,
      {
        assistantReply:
          "[GOAL_ACHIEVED] Deliverables: `docs/api.md` updated and verified. 0 failed checks.",
        toolCallCount: 2,
        failedToolCount: 0,
      },
      OWNER_USER,
      NOW,
    );
    expect(achieved.verdict).toBe("achieved");
    expect(achieved.shouldEnqueueNextTurn).toBe(false);
    expect(achieved.status.phase).toBe("complete");
    expect(achieved.status.autoContinue).toBe(false);

    const expiredHarness = createHarness({
      initialGoal: {
        objective: "Long analysis",
        maxGoalRounds: 5,
        roundsStarted: 1,
        auto_continue: true,
        wall_clock_deadline_at: "2026-12-27T04:55:00.000Z",
      },
    });
    const blocked = await expiredHarness.service.evaluateTurn(
      SESSION_ID,
      {
        assistantReply: "Analyzing next batch...",
        toolCallCount: 1,
        failedToolCount: 0,
      },
      OWNER_USER,
      NOW,
    );
    expect(blocked.verdict).toBe("blocked");
    expect(blocked.reason).toBe("wall_clock_exceeded");
    expect(blocked.shouldEnqueueNextTurn).toBe(false);
    expect(blocked.status.phase).toBe("blocked");
    expect(blocked.status.autoContinue).toBe(false);
    expect(blocked.remainingMinutes).toBe(0);
  });

  it("auto-derives assistantReply, tool counts, and awaiting_approval from session steps and tool calls", async () => {
    const { service } = createHarness({
      initialGoal: {
        objective: "Run production deploy",
        maxGoalRounds: 5,
        roundsStarted: 1,
        auto_continue: true,
        wall_clock_deadline_at: "2026-12-27T05:30:00.000Z",
      },
      steps: [
        {
          id: "step-2",
          sessionId: SESSION_ID,
          seq: 2,
          role: "assistant",
          content: "Submitted deploy request.",
          createdAt: new Date("2026-12-27T04:59:00.000Z"),
        },
        {
          id: "step-1",
          sessionId: SESSION_ID,
          seq: 1,
          role: "user",
          content: "Deploy v2",
          createdAt: new Date("2026-12-27T04:58:00.000Z"),
        },
      ],
      toolCalls: [
        {
          id: "tc-1",
          sessionId: SESSION_ID,
          stepId: "step-2",
          status: "awaiting_approval",
          createdAt: new Date("2026-12-27T04:59:05.000Z"),
        },
      ],
    });

    const result = await service.evaluateTurn(SESSION_ID, {}, OWNER_USER, NOW);
    expect(result.verdict).toBe("wait_user");
    expect(result.reason).toBe("approval_required");
    expect(result.shouldEnqueueNextTurn).toBe(false);
    expect(result.lastVerdict.toolCallCount).toBe(1);
    expect(result.lastVerdict.failedToolCount).toBe(0);
  });

  it("throws SESSION_GOAL_NOT_FOUND on nudge without goal and SESSION_GOAL_REVISION_CONFLICT on CAS miss", async () => {
    const noGoal = createHarness();
    const noGoalErr = await noGoal.service
      .nudge(SESSION_ID, { nudge: "Adjust scope" }, OWNER_USER, NOW)
      .catch((err: unknown) => err);
    expect(noGoalErr).toBeInstanceOf(NotFoundException);
    expect(noGoalErr).toMatchObject({ errorCode: "SESSION_GOAL_NOT_FOUND" });

    // Idempotent stop when no goal row exists succeeds fail-open and audits stop
    const emptyStop = await noGoal.service.stop(
      SESSION_ID,
      {},
      OWNER_USER,
      NOW,
    );
    expect(emptyStop.exists).toBe(false);
    expect(emptyStop.autoContinue).toBe(false);
    expect(noGoal.auditLogs[0]).toMatchObject({
      action: "agent_goal_controller.stop",
      resourceId: SESSION_ID,
    });

    // Re-arming a completed goal via start resets roundsStarted to 0 automatically
    const completedHarness = createHarness({
      initialGoal: {
        objective: "Old completed objective",
        phase: "complete",
        roundsStarted: 4,
        maxGoalRounds: 5,
        auto_continue: false,
      },
    });
    const rearmed = await completedHarness.service.start(
      SESSION_ID,
      {
        confirmed: true,
        objective: "Follow-up objective",
        maxGoalRounds: 6,
        maxWallClockMinutes: 20,
      },
      OWNER_USER,
      NOW,
    );
    expect(rearmed.phase).toBe("active");
    expect(rearmed.autoContinue).toBe(true);
    expect(rearmed.roundsStarted).toBe(0);
    expect(rearmed.remainingRounds).toBe(6);

    const casConflict = createHarness({
      initialGoal: { objective: "Race test" },
      forceCasConflict: true,
    });
    const conflictErr = await casConflict.service
      .nudge(SESSION_ID, { nudge: "Adjust scope" }, OWNER_USER, NOW)
      .catch((err: unknown) => err);
    expect(conflictErr).toBeInstanceOf(ConflictException);
    expect(conflictErr).toMatchObject({
      errorCode: "SESSION_GOAL_REVISION_CONFLICT",
    });
  });

  it("enforces JwtAuthGuard + @Roles(ADMIN, USER) and NO @WriteGuard on GoalControllerController and delegates with fail-closed user ?? null", async () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      GoalControllerController,
    ) as unknown[];
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      GoalControllerController,
    ) as UserRole[];
    const classWriteGuard = Reflect.getMetadata(
      WRITE_GUARD_KEY,
      GoalControllerController,
    );

    expect(guards).toContain(JwtAuthGuard);
    expect(roles).toEqual([UserRole.ADMIN, UserRole.USER]);
    expect(classWriteGuard).toBeUndefined();

    for (const method of [
      "getStatus",
      "start",
      "nudge",
      "stop",
      "evaluateTurn",
    ] as const) {
      const handlerWriteGuard = Reflect.getMetadata(
        WRITE_GUARD_KEY,
        GoalControllerController.prototype[method],
      );
      expect(handlerWriteGuard).toBeUndefined();
    }

    const { service } = createHarness();
    const controller = new GoalControllerController(service);
    await expect(
      controller.getStatus(SESSION_ID, undefined),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    const status = await controller.getStatus(SESSION_ID, OWNER_USER);
    expect(status.sessionId).toBe(SESSION_ID);
    expect(status.exists).toBe(false);
  });
});
