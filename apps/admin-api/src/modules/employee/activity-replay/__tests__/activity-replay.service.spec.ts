// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1130 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash } from "crypto";
import { PATH_METADATA } from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { DataSource } from "typeorm";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import type {
  AuditLogPayload,
  AuditService,
} from "../../../audit/audit.service";
import { UserRole } from "../../../users/entities/user.entity";
import { EmployeeActivityReplayController } from "../activity-replay.controller";
import {
  EmployeeActivityReplayService,
  isUnavailableRelationError,
  mergeAndPaginateReplayFrames,
  parseReplayLanes,
  sanitizeReplayMetadata,
} from "../activity-replay.service";
import {
  ACTIVITY_REPLAY_AUDIT_ACTION_EXPORT,
  type ApprovalReplayRow,
  type AuditLogReplayRow,
  type EmployeeReplayRow,
  type MemoryReplayRow,
  type SessionReplayRow,
  type ToolCallReplayRow,
  type TriggerRunReplayRow,
} from "../activity-replay.types";
import {
  ActivityReplayExportDto,
  ActivityReplayQueryDto,
} from "../dto/activity-replay.dto";

const EMP_A = "11111111-1111-4111-8111-111111111111";
const TRG_1 = "22222222-2222-4222-8222-222222222222";
const TRUN_1 = "22222222-2222-4222-8222-222222222223";
const SESS_1 = "33333333-3333-4333-8333-333333333333";
const TOOL_1 = "44444444-4444-4444-8444-444444444444";
const APPR_1 = "55555555-5555-4555-8555-555555555555";
const MEM_1 = "66666666-6666-4666-8666-666666666666";
const MEM_PRIV_OTHER = "66666666-6666-4666-8666-666666666667";
const MEM_SENSITIVE = "66666666-6666-4666-8666-666666666668";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "ops-admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: AuthUser = {
  id: 9,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const FIXED_NOW = new Date("2026-12-27T02:00:00.000Z");

interface MockDbConfig {
  employee?: EmployeeReplayRow | null;
  grantExists?: boolean;
  grantError?: Error;
  triggerRuns?: TriggerRunReplayRow[];
  triggerRunsError?: Error;
  sessions?: SessionReplayRow[];
  sessionsError?: Error;
  toolCalls?: ToolCallReplayRow[];
  toolCallsError?: Error;
  approvals?: ApprovalReplayRow[];
  approvalsError?: Error;
  memories?: MemoryReplayRow[];
  memoriesError?: Error;
  auditLogs?: AuditLogReplayRow[];
  auditLogsError?: Error;
  auditWriteError?: Error;
}

function makePgError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

function makePgMissingTableError(table: string): Error & { code: string } {
  return makePgError("42P01", `relation "${table}" does not exist`);
}

function createHarness(cfg: MockDbConfig = {}) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];

  const dataSource = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      queries.push({ sql, params });

      if (sql.includes('FROM "employee"') && !sql.includes("employee_")) {
        if (cfg.employee === null) return [];
        return [
          cfg.employee ?? {
            id: EMP_A,
            name: "Incident Watcher",
            status: "published",
          },
        ];
      }

      if (sql.includes('FROM "employee_grant"')) {
        if (cfg.grantError) throw cfg.grantError;
        return cfg.grantExists ? [{ id: "grant-active-1" }] : [];
      }

      if (sql.includes('FROM "employee_trigger_runs"')) {
        if (cfg.triggerRunsError) throw cfg.triggerRunsError;
        return cfg.triggerRuns ?? [];
      }

      if (sql.includes('FROM "agent_tool_calls"')) {
        if (cfg.toolCallsError) throw cfg.toolCallsError;
        return cfg.toolCalls ?? [];
      }

      if (sql.includes('FROM "agent_approvals"')) {
        if (cfg.approvalsError) throw cfg.approvalsError;
        return cfg.approvals ?? [];
      }

      if (sql.includes('FROM "agent_sessions"')) {
        if (cfg.sessionsError) throw cfg.sessionsError;
        return cfg.sessions ?? [];
      }

      if (sql.includes('FROM "memory"')) {
        if (cfg.memoriesError) throw cfg.memoriesError;
        return cfg.memories ?? [];
      }

      if (sql.includes('FROM "audit_logs"')) {
        if (cfg.auditLogsError) throw cfg.auditLogsError;
        return cfg.auditLogs ?? [];
      }

      return [];
    }),
  } as unknown as DataSource;

  const auditLogMock = jest.fn<Promise<void>, [AuditLogPayload]>(async () => {
    if (cfg.auditWriteError) throw cfg.auditWriteError;
  });
  const audit = { log: auditLogMock } as unknown as AuditService;

  const service = new EmployeeActivityReplayService(dataSource, audit);
  return { service, queries, auditLogMock, dataSource };
}

function sampleSixLaneFixture(): MockDbConfig {
  return {
    grantExists: true,
    triggerRuns: [
      {
        id: TRUN_1,
        triggerId: TRG_1,
        employeeId: EMP_A,
        triggerSource: "cron",
        status: "succeeded",
        skipReason: null,
        startedAt: "2026-12-26T10:00:00.000Z",
        endedAt: "2026-12-26T10:00:12.000Z",
        durationMs: 12_000,
        resultRef: SESS_1,
        errorSummary: null,
        summaryText: "Scheduled sweep completed cleanly",
        createdAt: "2026-12-26T10:00:00.000Z",
      },
    ],
    sessions: [
      {
        id: SESS_1,
        kind: "employee_run",
        status: "succeeded",
        title: "Nightly health sweep",
        triggerSource: "cron",
        createdBy: "system:cron",
        parentSessionId: null,
        summary: "All nodes healthy",
        errorMessage: null,
        waitingFor: null,
        totalSteps: 4,
        totalTokensIn: 1200,
        totalTokensOut: 340,
        totalToolCalls: 2,
        startedAt: "2026-12-26T10:01:00.000Z",
        finishedAt: "2026-12-26T10:02:00.000Z",
        createdAt: "2026-12-26T10:01:00.000Z",
      },
    ],
    toolCalls: [
      {
        id: TOOL_1,
        sessionId: SESS_1,
        stepId: "44444444-4444-4444-8444-444444444401",
        toolCallId: "call_01",
        toolName: "restart_service",
        tier: "write",
        status: "denied",
        errorMessage: "Scope denied by policy gate",
        approvalId: "apr-33333333-abcd1234",
        durationMs: 42,
        resultTruncated: false,
        stateChangedAt: "2026-12-26T10:02:00.000Z",
        createdAt: "2026-12-26T10:02:00.000Z",
      },
    ],
    approvals: [
      {
        id: APPR_1,
        approvalKey: "apr-33333333-abcd1234",
        sessionId: SESS_1,
        toolName: "restart_service",
        reason: "Requires human review before restart",
        status: "denied",
        scope: "once",
        decidedBy: "ops-admin",
        decidedAt: "2026-12-26T10:03:10.000Z",
        consumedAt: null,
        revokedAt: null,
        revokedBy: null,
        requiredApprovers: 1,
        cosignStatus: "none",
        createdAt: "2026-12-26T10:03:00.000Z",
      },
    ],
    memories: [
      {
        id: MEM_1,
        employeeId: EMP_A,
        scope: "role",
        ownerUserId: null,
        kind: "experience",
        outcome: "succeeded",
        content: "Prefer read-only probe before triggering restart",
        sensitivity: "internal",
        sourceType: "work_item",
        sourceId: "wi-100",
        sourceThreadId: null,
        tags: "ops,probe",
        importance: 0.8,
        status: "active",
        accessCount: 5,
        vitality: 0.95,
        createdAt: "2026-12-26T10:04:00.000Z",
        updatedAt: "2026-12-26T10:04:00.000Z",
      },
    ],
    auditLogs: [
      {
        id: 901,
        userId: 1,
        username: "ops-admin",
        action: "employee.grant.revoke",
        resource: "employee",
        resourceId: EMP_A,
        detail: {
          employeeId: EMP_A,
          grantId: "grant-old-1",
          reason: "Quarterly access rotation",
        },
        result: "success",
        createdAt: "2026-12-26T10:05:00.000Z",
      },
    ],
  };
}

describe("EmployeeActivityReplayService", () => {
  describe("Controller authz & route metadata", () => {
    it("declares JwtAuthGuard, @Roles(ADMIN, USER), and NO @WriteGuard on controller or handlers", () => {
      const controllerPath = Reflect.getMetadata(
        PATH_METADATA,
        EmployeeActivityReplayController,
      );
      expect(controllerPath).toBe("employees/:employeeId/activity-replay");

      const classGuards = Reflect.getMetadata(
        "__guards__",
        EmployeeActivityReplayController,
      );
      expect(classGuards).toContain(JwtAuthGuard);

      const classRoles = Reflect.getMetadata(
        ROLES_KEY,
        EmployeeActivityReplayController,
      );
      expect(classRoles).toEqual([UserRole.ADMIN, UserRole.USER]);

      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, EmployeeActivityReplayController),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(
          WRITE_GUARD_KEY,
          EmployeeActivityReplayController.prototype.getActivityReplay,
        ),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(
          WRITE_GUARD_KEY,
          EmployeeActivityReplayController.prototype.exportActivityReplay,
        ),
      ).toBeUndefined();
    });
  });

  describe("DTO validation", () => {
    it("validates ActivityReplayQueryDto bounds and ISO timestamps", async () => {
      const valid = plainToInstance(ActivityReplayQueryDto, {
        from: "2026-12-20T00:00:00.000Z",
        to: "2026-12-27T00:00:00.000Z",
        lanes: "trigger,session,tool",
        limit: "50",
        cursor: "2026-12-26T12:00:00.000Z",
      });
      expect(await validate(valid)).toHaveLength(0);
      expect(valid.limit).toBe(50);

      const validComposite = plainToInstance(ActivityReplayQueryDto, {
        cursor: `2026-12-26T12:00:00.000Z|2|tool:${TOOL_1}`,
      });
      expect(await validate(validComposite)).toHaveLength(0);

      const invalid = plainToInstance(ActivityReplayQueryDto, {
        from: "not-a-date",
        limit: "250",
        cursor: "bad-cursor",
      });
      const errors = await validate(invalid);
      const props = errors.map((e) => e.property).sort();
      expect(props).toEqual(["cursor", "from", "limit"]);

      const invalidCompositeLane = plainToInstance(ActivityReplayQueryDto, {
        cursor: `2026-12-26T12:00:00.000Z|9|tool:${TOOL_1}`,
      });
      expect(await validate(invalidCompositeLane)).toHaveLength(1);
    });

    it("accepts comma-separated string or array lanes on ActivityReplayExportDto and rejects unknown lane/format", async () => {
      const fromCsv = plainToInstance(ActivityReplayExportDto, {
        lanes: "trigger, approval",
        format: "json",
      });
      expect(await validate(fromCsv)).toHaveLength(0);
      expect(fromCsv.lanes).toEqual(["trigger", "approval"]);

      const fromArray = plainToInstance(ActivityReplayExportDto, {
        lanes: ["session", "audit"],
        format: "markdown",
      });
      expect(await validate(fromArray)).toHaveLength(0);

      const invalid = plainToInstance(ActivityReplayExportDto, {
        lanes: "trigger,bogus_lane",
        format: "pdf",
      });
      const errors = await validate(invalid);
      expect(errors.map((e) => e.property).sort()).toEqual(["format", "lanes"]);
    });
  });

  describe("Multi-lane chronological merge & lane filtering", () => {
    it("merges all 6 lanes chronologically descending with accurate counts, statuses, and correlations", async () => {
      const { service, queries } = createHarness(sampleSixLaneFixture());

      const timeline = await service.getActivityReplay(
        EMP_A,
        {},
        ADMIN_USER,
        FIXED_NOW,
      );

      expect(timeline.employeeId).toBe(EMP_A);
      expect(timeline.employeeName).toBe("Incident Watcher");
      expect(timeline.degradedLanes).toEqual([]);
      expect(timeline.totalFrames).toBe(6);
      expect(timeline.nextCursor).toBeNull();
      expect(timeline.laneCounts).toEqual({
        trigger: 1,
        session: 1,
        tool: 1,
        approval: 1,
        memory: 1,
        audit: 1,
      });

      // Chronologically descending: audit (10:05) -> memory (10:04) -> approval (10:03) -> tool (10:02) -> session (10:01) -> trigger (10:00)
      expect(timeline.frames.map((f) => f.lane)).toEqual([
        "audit",
        "memory",
        "approval",
        "tool",
        "session",
        "trigger",
      ]);
      expect(timeline.frames.map((f) => f.status)).toEqual([
        "warn", // employee.grant.revoke
        "ok", // active experience
        "blocked", // approval denied
        "blocked", // tool denied
        "ok", // session succeeded
        "ok", // trigger succeeded
      ]);

      // Verify cross-entity correlation fields
      const approvalFrame = timeline.frames.find((f) => f.lane === "approval")!;
      const toolFrame = timeline.frames.find((f) => f.lane === "tool")!;
      const triggerFrame = timeline.frames.find((f) => f.lane === "trigger")!;
      expect(approvalFrame.correlationId).toBe("apr-33333333-abcd1234");
      expect(toolFrame.correlationId).toBe("apr-33333333-abcd1234");
      expect(toolFrame.sessionId).toBe(SESS_1);
      expect(triggerFrame.sessionId).toBe(SESS_1);
      expect(triggerFrame.correlationId).toBe(TRG_1);

      // ADMIN skips employee_grant lookup
      expect(queries.some((q) => q.sql.includes('FROM "employee_grant"'))).toBe(
        false,
      );
    });

    it("queries ONLY requested lanes when `lanes` filter is provided", async () => {
      const { service, queries } = createHarness(sampleSixLaneFixture());

      const timeline = await service.getActivityReplay(
        EMP_A,
        { lanes: "trigger,approval" },
        ADMIN_USER,
        FIXED_NOW,
      );

      expect(timeline.totalFrames).toBe(2);
      expect(timeline.frames.map((f) => f.lane)).toEqual([
        "approval",
        "trigger",
      ]);
      expect(timeline.laneCounts).toEqual({
        trigger: 1,
        session: 0,
        tool: 0,
        approval: 1,
        memory: 0,
        audit: 0,
      });

      const queriedSql = queries.map((q) => q.sql).join("\n");
      expect(queriedSql).toContain('FROM "employee_trigger_runs"');
      expect(queriedSql).toContain('FROM "agent_approvals"');
      expect(queriedSql).not.toContain('FROM "agent_tool_calls"');
      expect(queriedSql).not.toContain('FROM "memory"');
      expect(queriedSql).not.toContain('FROM "audit_logs"');
    });

    it("rejects unknown lanes and invalid ranges with 400 AppError", async () => {
      const { service } = createHarness(sampleSixLaneFixture());

      await expect(
        service.getActivityReplay(
          EMP_A,
          { lanes: "trigger,nonexistent" },
          ADMIN_USER,
          FIXED_NOW,
        ),
      ).rejects.toMatchObject({
        errorCode: "ACTIVITY_REPLAY_INVALID_LANE",
      });

      await expect(
        service.getActivityReplay(
          EMP_A,
          {
            from: "2026-12-27T00:00:00.000Z",
            to: "2026-12-20T00:00:00.000Z",
          },
          ADMIN_USER,
          FIXED_NOW,
        ),
      ).rejects.toMatchObject({
        errorCode: "ACTIVITY_REPLAY_INVALID_RANGE",
      });
    });
  });

  describe("Keyset ISO cursor pagination", () => {
    it("paginates chronologically descending via ISO timestamp cursor until exhausted", async () => {
      const { service, queries } = createHarness(sampleSixLaneFixture());

      const page1 = await service.getActivityReplay(
        EMP_A,
        { limit: 2 },
        ADMIN_USER,
        FIXED_NOW,
      );
      expect(page1.totalFrames).toBe(2);
      expect(page1.frames.map((f) => f.lane)).toEqual(["audit", "memory"]);
      expect(page1.nextCursor).toBe(
        `2026-12-26T10:04:00.000Z|4|memory:${MEM_1}`,
      );

      const page2 = await service.getActivityReplay(
        EMP_A,
        { limit: 2, cursor: page1.nextCursor! },
        ADMIN_USER,
        FIXED_NOW,
      );
      expect(page2.totalFrames).toBe(2);
      expect(page2.frames.map((f) => f.lane)).toEqual(["approval", "tool"]);
      expect(page2.nextCursor).toBe(
        `2026-12-26T10:02:00.000Z|2|tool:${TOOL_1}`,
      );

      // Verify parameterized cursor predicate was passed to SQL (both < and <= $4)
      const cursorQueries = queries.filter(
        (q) => q.sql.includes("<= $4") || q.sql.includes("< $4"),
      );
      expect(cursorQueries.length).toBeGreaterThanOrEqual(6);

      const page3 = await service.getActivityReplay(
        EMP_A,
        { limit: 2, cursor: page2.nextCursor! },
        ADMIN_USER,
        FIXED_NOW,
      );
      expect(page3.totalFrames).toBe(2);
      expect(page3.frames.map((f) => f.lane)).toEqual(["session", "trigger"]);
      expect(page3.nextCursor).toBeNull();
    });

    it("supports legacy bare ISO timestamp cursors for backward compatibility", async () => {
      const { service } = createHarness(sampleSixLaneFixture());

      const page = await service.getActivityReplay(
        EMP_A,
        { limit: 10, cursor: "2026-12-26T10:03:00.000Z" },
        ADMIN_USER,
        FIXED_NOW,
      );
      expect(page.frames.map((f) => f.lane)).toEqual([
        "tool",
        "session",
        "trigger",
      ]);
      expect(page.nextCursor).toBeNull();
    });

    it("preserves EVERY frame during same-millisecond pagination across and within lanes (P2-1)", async () => {
      const sameTs = "2026-12-26T12:00:00.000Z";
      const base = sampleSixLaneFixture();
      const { service, queries } = createHarness({
        triggerRuns: [
          {
            ...base.triggerRuns![0],
            id: "trg-b",
            startedAt: sameTs,
            createdAt: sameTs,
          },
          {
            ...base.triggerRuns![0],
            id: "trg-a",
            startedAt: sameTs,
            createdAt: sameTs,
          },
        ],
        sessions: [{ ...base.sessions![0], id: "ses-1", createdAt: sameTs }],
        toolCalls: [
          { ...base.toolCalls![0], id: "tool-2", createdAt: sameTs },
          { ...base.toolCalls![0], id: "tool-1", createdAt: sameTs },
        ],
        approvals: [{ ...base.approvals![0], id: "appr-1", createdAt: sameTs }],
        memories: [{ ...base.memories![0], id: "mem-1", createdAt: sameTs }],
        auditLogs: [{ ...base.auditLogs![0], id: 901, createdAt: sameTs }],
      });

      const collected: string[] = [];
      let cursor: string | undefined;
      let pages = 0;

      while (pages < 10) {
        const res = await service.getActivityReplay(
          EMP_A,
          { limit: 2, ...(cursor ? { cursor } : {}) },
          ADMIN_USER,
          FIXED_NOW,
        );
        pages += 1;
        collected.push(...res.frames.map((f) => f.eventId));
        if (!res.nextCursor) break;
        cursor = res.nextCursor;
      }

      // All 8 same-millisecond frames preserved with zero drops and zero duplicates
      expect(collected).toEqual([
        "trigger:trg-b",
        "trigger:trg-a",
        "session:ses-1",
        "tool:tool-2",
        "tool:tool-1",
        "approval:appr-1",
        "memory:mem-1",
        "audit:901",
      ]);
      expect(pages).toBe(4);
      // Confirm composite cursor SQL uses <= $4 on same/subsequent lanes
      expect(queries.some((q) => q.sql.includes("<= $4"))).toBe(true);
    });

    it("breaks identical-millisecond ties deterministically by canonical lane order", () => {
      const ts = "2026-12-26T12:00:00.000Z";
      const result = mergeAndPaginateReplayFrames({
        frames: [
          {
            eventId: "audit:1",
            lane: "audit",
            occurredAt: ts,
            title: "Audit",
            status: "ok",
            summary: "s",
            entityId: "1",
            metadata: {},
          },
          {
            eventId: "trigger:1",
            lane: "trigger",
            occurredAt: ts,
            title: "Trigger",
            status: "ok",
            summary: "s",
            entityId: "1",
            metadata: {},
          },
          {
            eventId: "tool:1",
            lane: "tool",
            occurredAt: ts,
            title: "Tool",
            status: "ok",
            summary: "s",
            entityId: "1",
            metadata: {},
          },
        ],
        fromMs: Date.parse("2026-12-25T00:00:00.000Z"),
        toMs: Date.parse("2026-12-27T00:00:00.000Z"),
        cursorMs: null,
        limit: 10,
      });

      expect(result.frames.map((f) => f.lane)).toEqual([
        "trigger",
        "tool",
        "audit",
      ]);
    });
  });

  describe("Fail-open on missing table (42P01)", () => {
    it("records missing lane tables in degradedLanes while keeping healthy lanes intact", async () => {
      const fixture = sampleSixLaneFixture();
      const { service } = createHarness({
        ...fixture,
        triggerRunsError: makePgMissingTableError("employee_trigger_runs"),
        approvalsError: makePgMissingTableError("agent_approvals"),
      });

      const timeline = await service.getActivityReplay(
        EMP_A,
        {},
        ADMIN_USER,
        FIXED_NOW,
      );

      expect(timeline.degradedLanes).toEqual(["trigger", "approval"]);
      expect(timeline.totalFrames).toBe(4);
      expect(timeline.frames.map((f) => f.lane)).toEqual([
        "audit",
        "memory",
        "tool",
        "session",
      ]);
      expect(timeline.laneCounts.trigger).toBe(0);
      expect(timeline.laneCounts.approval).toBe(0);
    });

    it("propagates non-42P01 database errors instead of swallowing them", async () => {
      const { service } = createHarness({
        ...sampleSixLaneFixture(),
        sessionsError: makePgError("08006", "connection failure"),
      });

      await expect(
        service.getActivityReplay(EMP_A, {}, ADMIN_USER, FIXED_NOW),
      ).rejects.toThrow("connection failure");
    });

    it("detects both direct and driverError 42P01 / 42703 codes", () => {
      expect(
        isUnavailableRelationError({ driverError: { code: "42P01" } }),
      ).toBe(true);
      expect(isUnavailableRelationError({ code: "42703" })).toBe(true);
      expect(isUnavailableRelationError({ code: "23505" })).toBe(false);
    });
  });

  describe("Employee existence & non-ADMIN employee_grant enforcement", () => {
    it("throws 404 when employee does not exist", async () => {
      const { service } = createHarness({ employee: null });

      await expect(
        service.getActivityReplay(EMP_A, {}, ADMIN_USER, FIXED_NOW),
      ).rejects.toMatchObject({
        errorCode: "ACTIVITY_REPLAY_EMPLOYEE_NOT_FOUND",
      });
    });

    it("throws fail-closed 403 for non-ADMIN USER without active employee_grant", async () => {
      const { service, queries } = createHarness({
        ...sampleSixLaneFixture(),
        grantExists: false,
      });

      await expect(
        service.getActivityReplay(EMP_A, {}, REGULAR_USER, FIXED_NOW),
      ).rejects.toMatchObject({
        errorCode: "ACTIVITY_REPLAY_EMPLOYEE_FORBIDDEN",
      });

      // Must NOT proceed to query any activity lane
      expect(queries.some((q) => q.sql.includes('FROM "agent_sessions"'))).toBe(
        false,
      );
    });

    it("fails closed (403) for non-ADMIN USER if employee_grant table itself is missing (42P01)", async () => {
      const { service } = createHarness({
        ...sampleSixLaneFixture(),
        grantError: makePgMissingTableError("employee_grant"),
      });

      await expect(
        service.getActivityReplay(EMP_A, {}, REGULAR_USER, FIXED_NOW),
      ).rejects.toMatchObject({
        errorCode: "ACTIVITY_REPLAY_EMPLOYEE_FORBIDDEN",
      });
    });

    it("allows non-ADMIN USER with active grant and isolates other users' private memories", async () => {
      const fixture = sampleSixLaneFixture();
      const { service, queries } = createHarness({
        ...fixture,
        grantExists: true,
        memories: [
          ...fixture.memories!,
          {
            ...fixture.memories![0],
            id: MEM_PRIV_OTHER,
            scope: "private",
            ownerUserId: 999, // another user's private memory
            content: "Private note belonging to user 999",
            createdAt: "2026-12-26T10:04:30.000Z",
          },
        ],
      });

      const timeline = await service.getActivityReplay(
        EMP_A,
        { lanes: "memory" },
        REGULAR_USER,
        FIXED_NOW,
      );

      expect(timeline.totalFrames).toBe(1);
      expect(timeline.frames[0].entityId).toBe(MEM_1);

      const memQuery = queries.find((q) => q.sql.includes('FROM "memory"'))!;
      expect(memQuery.sql).toContain('"owner_user_id"');
      expect(memQuery.params).toContain(REGULAR_USER.id);
    });

    it("enforces 403 on exportActivityReplay for non-ADMIN without grant and writes NO audit", async () => {
      const { service, auditLogMock } = createHarness({
        ...sampleSixLaneFixture(),
        grantExists: false,
      });

      await expect(
        service.exportActivityReplay(
          EMP_A,
          { format: "json" },
          REGULAR_USER,
          FIXED_NOW,
        ),
      ).rejects.toMatchObject({
        errorCode: "ACTIVITY_REPLAY_EMPLOYEE_FORBIDDEN",
      });
      expect(auditLogMock).not.toHaveBeenCalled();
    });

    it("fails closed with 403 when viewer is null or undefined (P1-2)", async () => {
      const { service, queries, auditLogMock } = createHarness(
        sampleSixLaneFixture(),
      );

      await expect(
        service.getActivityReplay(EMP_A, {}, null, FIXED_NOW),
      ).rejects.toMatchObject({
        errorCode: "ACTIVITY_REPLAY_EMPLOYEE_FORBIDDEN",
      });
      await expect(
        service.getActivityReplay(EMP_A, {}, undefined, FIXED_NOW),
      ).rejects.toMatchObject({
        errorCode: "ACTIVITY_REPLAY_EMPLOYEE_FORBIDDEN",
      });
      await expect(
        service.exportActivityReplay(
          EMP_A,
          { format: "json" },
          null,
          FIXED_NOW,
        ),
      ).rejects.toMatchObject({
        errorCode: "ACTIVITY_REPLAY_EMPLOYEE_FORBIDDEN",
      });

      expect(queries.some((q) => q.sql.includes('FROM "agent_sessions"'))).toBe(
        false,
      );
      expect(auditLogMock).not.toHaveBeenCalled();
    });

    it("scopes session, tool, approval, and audit lanes for non-ADMIN callers to prevent cross-user leaks (P1-2)", async () => {
      const base = sampleSixLaneFixture();
      const { service, queries } = createHarness({
        grantExists: true,
        sessions: [
          {
            ...base.sessions![0],
            id: "sess-alice",
            title: "Alice private inquiry",
            createdBy: "user:alice",
            assignedToUserId: null,
            createdAt: "2026-12-26T10:01:00.000Z",
          },
          {
            ...base.sessions![0],
            id: "sess-handover",
            title: "Handed over to Alice",
            createdBy: "user:bob",
            assignedToUserId: REGULAR_USER.id,
            createdAt: "2026-12-26T10:01:10.000Z",
          },
          {
            ...base.sessions![0],
            id: "sess-system",
            title: "System scheduled check",
            createdBy: "system:cron",
            assignedToUserId: null,
            createdAt: "2026-12-26T10:01:20.000Z",
          },
          {
            ...base.sessions![0],
            id: "sess-bob-private",
            title: "Bob confidential HR discussion",
            createdBy: "user:bob",
            assignedToUserId: null,
            createdAt: "2026-12-26T10:01:30.000Z",
          },
        ],
        toolCalls: [
          {
            ...base.toolCalls![0],
            id: "tool-alice",
            sessionId: "sess-alice",
            sessionCreatedBy: "user:alice",
            sessionAssignedToUserId: null,
            createdAt: "2026-12-26T10:02:00.000Z",
          },
          {
            ...base.toolCalls![0],
            id: "tool-bob-private",
            sessionId: "sess-bob-private",
            sessionCreatedBy: "user:bob",
            sessionAssignedToUserId: null,
            errorMessage: "Bob private secret error",
            createdAt: "2026-12-26T10:02:10.000Z",
          },
        ],
        approvals: [
          {
            ...base.approvals![0],
            id: "appr-alice",
            sessionId: "sess-alice",
            sessionCreatedBy: "user:alice",
            sessionAssignedToUserId: null,
            createdAt: "2026-12-26T10:03:00.000Z",
          },
          {
            ...base.approvals![0],
            id: "appr-bob-private",
            sessionId: "sess-bob-private",
            sessionCreatedBy: "user:bob",
            sessionAssignedToUserId: null,
            reason: "Bob private approval",
            createdAt: "2026-12-26T10:03:10.000Z",
          },
        ],
        auditLogs: [
          {
            ...base.auditLogs![0],
            id: 901,
            userId: 1,
            username: "ops-admin",
            action: "employee.grant.revoke",
            createdAt: "2026-12-26T10:05:00.000Z",
          },
          {
            ...base.auditLogs![0],
            id: 902,
            userId: REGULAR_USER.id,
            username: REGULAR_USER.username,
            action: "employee.activity_replay.export",
            createdAt: "2026-12-26T10:05:10.000Z",
          },
        ],
      });

      const timeline = await service.getActivityReplay(
        EMP_A,
        { lanes: "session,tool,approval,audit" },
        REGULAR_USER,
        FIXED_NOW,
      );

      // Verify Bob's private session/tool/approval and Admin's audit log are excluded
      const eventIds = timeline.frames.map((f) => f.eventId);
      expect(eventIds).toContain("session:sess-alice");
      expect(eventIds).toContain("session:sess-handover");
      expect(eventIds).toContain("session:sess-system");
      expect(eventIds).not.toContain("session:sess-bob-private");
      expect(eventIds).toContain("tool:tool-alice");
      expect(eventIds).not.toContain("tool:tool-bob-private");
      expect(eventIds).toContain("approval:appr-alice");
      expect(eventIds).not.toContain("approval:appr-bob-private");
      expect(eventIds).toContain("audit:902");
      expect(eventIds).not.toContain("audit:901");

      // Verify SQL isolation predicates & canonical owner tokens were passed to Postgres
      const sessionQuery = queries.find((q) =>
        q.sql.includes('FROM "agent_sessions" s'),
      )!;
      expect(sessionQuery.sql).toContain('s."createdBy" = ANY(');
      expect(sessionQuery.sql).toContain('s."assignedToUserId" =');
      expect(sessionQuery.sql).toContain(`s."createdBy" LIKE 'system:%'`);
      expect(sessionQuery.params).toContainEqual(
        expect.arrayContaining(["alice", "user:alice", "9", "user:9"]),
      );
      expect(sessionQuery.params).toContain(REGULAR_USER.id);

      const toolQuery = queries.find((q) =>
        q.sql.includes('FROM "agent_tool_calls" tc'),
      )!;
      expect(toolQuery.sql).toContain('s."createdBy" = ANY(');
      expect(toolQuery.sql).toContain('s."assignedToUserId" =');

      const approvalQuery = queries.find((q) =>
        q.sql.includes('FROM "agent_approvals" ap'),
      )!;
      expect(approvalQuery.sql).toContain('s."createdBy" = ANY(');
      expect(approvalQuery.sql).toContain('s."assignedToUserId" =');

      const auditQuery = queries.find((q) =>
        q.sql.includes('FROM "audit_logs"'),
      )!;
      expect(auditQuery.sql).toContain('"userId" =');
      expect(auditQuery.params).toContain(REGULAR_USER.id);
    });
  });

  describe("Secret scrubbing across titles, summaries, metadata, and sensitive memories", () => {
    it("scrubs Bearer tokens, DSN passwords, API keys, JWTs, and sensitive metadata keys everywhere", async () => {
      const secretBearer = "sk-live-supersecret9876543210abcd";
      const secretDsnPass = "TopSecretDbPass99";
      const secretJwt =
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
      const secretMetaVal = "raw-secret-metadata-value-123";

      const { service } = createHarness({
        employee: {
          id: EMP_A,
          name: `Ops Bot Bearer ${secretBearer}`,
          status: "published",
        },
        sessions: [
          {
            id: SESS_1,
            kind: "employee_run",
            status: "failed",
            title: `Investigate postgres://admin:${secretDsnPass}@db.internal:5432/prod`,
            triggerSource: "manual",
            createdBy: "ops-admin",
            parentSessionId: null,
            summary: null,
            errorMessage: `Upstream rejected Authorization: Bearer ${secretBearer} jwt=${secretJwt}`,
            waitingFor: null,
            totalSteps: 1,
            totalTokensIn: 100,
            totalTokensOut: 50,
            totalToolCalls: 1,
            startedAt: "2026-12-26T10:01:00.000Z",
            finishedAt: "2026-12-26T10:01:05.000Z",
            createdAt: "2026-12-26T10:01:00.000Z",
          },
        ],
        memories: [
          {
            id: MEM_SENSITIVE,
            employeeId: EMP_A,
            scope: "role",
            ownerUserId: null,
            kind: "fact",
            outcome: null,
            content: "Customer SSN 123-45-6789 confidential text",
            sensitivity: "sensitive",
            sourceType: "manual",
            sourceId: null,
            sourceThreadId: null,
            tags: "pii",
            importance: 0.9,
            status: "active",
            accessCount: 1,
            vitality: 1,
            createdAt: "2026-12-26T10:02:00.000Z",
            updatedAt: "2026-12-26T10:02:00.000Z",
          },
        ],
        auditLogs: [
          {
            id: 902,
            userId: 1,
            username: "ops-admin",
            action: "employee.config.update",
            resource: "employee",
            resourceId: EMP_A,
            detail: {
              employeeId: EMP_A,
              apiKey: secretMetaVal,
              nested: {
                password: secretDsnPass,
                note: `Used token ${secretBearer}`,
              },
            },
            result: "success",
            createdAt: "2026-12-26T10:03:00.000Z",
          },
        ],
      });

      const timeline = await service.getActivityReplay(
        EMP_A,
        { lanes: "session,memory,audit" },
        ADMIN_USER,
        FIXED_NOW,
      );

      const serialized = JSON.stringify(timeline);
      expect(serialized).not.toContain(secretBearer);
      expect(serialized).not.toContain(secretDsnPass);
      expect(serialized).not.toContain(secretJwt);
      expect(serialized).not.toContain(secretMetaVal);
      expect(serialized).not.toContain("123-45-6789");

      const memFrame = timeline.frames.find((f) => f.lane === "memory")!;
      expect(memFrame.summary).toBe("[REDACTED_SENSITIVE_MEMORY]");

      const auditFrame = timeline.frames.find((f) => f.lane === "audit")!;
      const detail = auditFrame.metadata.detail as Record<string, unknown>;
      expect(detail.apiKey).toBe("[REDACTED]");
      expect((detail.nested as Record<string, unknown>).password).toBe(
        "[REDACTED]",
      );

      // Export in both Markdown and JSON must also leak zero raw secrets
      const mdDossier = await service.exportActivityReplay(
        EMP_A,
        { lanes: "session,memory,audit", format: "markdown" },
        ADMIN_USER,
        FIXED_NOW,
      );
      expect(mdDossier.content).not.toContain(secretBearer);
      expect(mdDossier.content).not.toContain(secretDsnPass);
      expect(mdDossier.content).not.toContain(secretJwt);
      expect(mdDossier.content).not.toContain(secretMetaVal);

      const jsonDossier = await service.exportActivityReplay(
        EMP_A,
        { lanes: "session,memory,audit", format: "json" },
        ADMIN_USER,
        FIXED_NOW,
      );
      expect(jsonDossier.content).not.toContain(secretBearer);
      expect(jsonDossier.content).not.toContain(secretDsnPass);
      expect(jsonDossier.content).not.toContain(secretJwt);
      expect(jsonDossier.content).not.toContain(secretMetaVal);
      expect(() => JSON.parse(jsonDossier.content)).not.toThrow();
    });

    it("caps deeply nested metadata and masks sensitive keys directly", () => {
      const cleaned = sanitizeReplayMetadata({
        token: "abc",
        authorization: "Bearer xyz",
        safeNote: "hello",
        deep: { a: { b: { c: { d: { e: "too-deep" } } } } },
      });
      expect(cleaned.token).toBe("[REDACTED]");
      expect(cleaned.authorization).toBe("[REDACTED]");
      expect(cleaned.safeNote).toBe("hello");
      expect(JSON.stringify(cleaned.deep)).toContain("[TRUNCATED]");
    });
  });

  describe("Deterministic SHA-256 export dossier & metadata-only audit log", () => {
    it("exports deterministic Markdown and JSON dossiers with matching SHA-256 and metadata-only audit", async () => {
      const { service, auditLogMock } = createHarness(sampleSixLaneFixture());

      const md1 = await service.exportActivityReplay(
        EMP_A,
        { format: "markdown" },
        ADMIN_USER,
        FIXED_NOW,
      );
      const md2 = await service.exportActivityReplay(
        EMP_A,
        { format: "markdown" },
        ADMIN_USER,
        FIXED_NOW,
      );

      expect(md1.format).toBe("markdown");
      expect(md1.scrubbed).toBe(true);
      expect(md1.frameCount).toBe(6);
      expect(md1.filename).toBe("activity-replay-11111111-20261227-020000Z.md");
      expect(md1.content).toBe(md2.content);
      expect(md1.contentSha256).toBe(md2.contentSha256);
      expect(md1.contentSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(md1.contentSha256).toBe(
        createHash("sha256").update(md1.content, "utf8").digest("hex"),
      );
      expect(md1.content).toContain(
        "# Digital Employee Activity Audit Replay Dossier",
      );
      expect(md1.content).toContain("Nightly health sweep");

      // JSON export
      const jsonDossier = await service.exportActivityReplay(
        EMP_A,
        { format: "json", lanes: ["trigger", "tool"] },
        ADMIN_USER,
        FIXED_NOW,
      );
      expect(jsonDossier.format).toBe("json");
      expect(jsonDossier.filename).toBe(
        "activity-replay-11111111-20261227-020000Z.json",
      );
      expect(jsonDossier.frameCount).toBe(2);
      expect(jsonDossier.contentSha256).toBe(
        createHash("sha256").update(jsonDossier.content, "utf8").digest("hex"),
      );
      const parsed = JSON.parse(jsonDossier.content) as {
        frameCount: number;
        scrubbed: boolean;
        lanes: string[];
        frames: Array<{ lane: string }>;
      };
      expect(parsed.frameCount).toBe(2);
      expect(parsed.scrubbed).toBe(true);
      expect(parsed.lanes).toEqual(["trigger", "tool"]);
      expect(parsed.frames.map((f) => f.lane)).toEqual(["tool", "trigger"]);

      // Verify metadata-only audit log entry
      expect(auditLogMock).toHaveBeenCalledTimes(3);
      const auditCall = auditLogMock.mock.calls[0][0];
      expect(auditCall.action).toBe(ACTIVITY_REPLAY_AUDIT_ACTION_EXPORT);
      expect(auditCall.resource).toBe("employee");
      expect(auditCall.resourceId).toBe(EMP_A);
      expect(auditCall.userId).toBe(ADMIN_USER.id);
      expect(auditCall.username).toBe(ADMIN_USER.username);
      expect(auditCall.detail).toEqual({
        employeeId: EMP_A,
        format: "markdown",
        from: "2026-12-13T02:00:00.000Z",
        to: "2026-12-27T02:00:00.000Z",
        lanes: ["trigger", "session", "tool", "approval", "memory", "audit"],
        degradedLanes: [],
        frameCount: 6,
        contentSha256: md1.contentSha256,
        filename: md1.filename,
        scrubbed: true,
      });
      // Must NEVER include raw dossier body or frame text in audit detail
      const auditDetailStr = JSON.stringify(auditCall.detail);
      expect(auditDetailStr).not.toContain("Nightly health sweep");
      expect(auditDetailStr).not.toContain("Scope denied by policy gate");
    });

    it("still succeeds export when audit logging throws (best-effort audit)", async () => {
      const { service } = createHarness({
        ...sampleSixLaneFixture(),
        auditWriteError: new Error("audit table unavailable"),
      });

      const dossier = await service.exportActivityReplay(
        EMP_A,
        { format: "markdown" },
        ADMIN_USER,
        FIXED_NOW,
      );
      expect(dossier.scrubbed).toBe(true);
      expect(dossier.frameCount).toBe(6);
    });

    it("deduplicates and canonicalizes lanes via parseReplayLanes", () => {
      expect(parseReplayLanes("audit,trigger,audit,tool")).toEqual([
        "trigger",
        "tool",
        "audit",
      ]);
      expect(parseReplayLanes(undefined)).toEqual([
        "trigger",
        "session",
        "tool",
        "approval",
        "memory",
        "audit",
      ]);
    });
  });
});
