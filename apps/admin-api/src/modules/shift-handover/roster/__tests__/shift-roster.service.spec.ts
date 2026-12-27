import { createHash, randomUUID } from "node:crypto";
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { PATH_METADATA } from "@nestjs/common/constants";
import type { DataSource, QueryRunner, Repository } from "typeorm";

import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import type { RequestUser } from "../../../../common/interfaces/auth-user.interface";
import { AddEmployeeShiftRosters1790000000449 } from "../../../../migrations/1790000000449-AddEmployeeShiftRosters";
import type { AuditService } from "../../../audit/audit.service";
import type { ProjectMember } from "../../../project/entities/project-member.entity";
import { UserRole } from "../../../users/entities/user.entity";
import type { EmployeeShiftHandoffBrief } from "../entities/employee-shift-handoff-brief.entity";
import type { EmployeeShiftRoster } from "../entities/employee-shift-roster.entity";
import { ShiftRosterController } from "../shift-roster.controller";
import {
  SHIFT_ROSTER_AUDIT_RESOURCE,
  SHIFT_ROSTER_CREATE_AUDIT_ACTION,
  SHIFT_ROSTER_DELETE_AUDIT_ACTION,
  SHIFT_ROSTER_HANDOFF_GENERATE_AUDIT_ACTION,
  SHIFT_ROSTER_UPDATE_AUDIT_ACTION,
  ShiftRosterService,
} from "../shift-roster.service";
import {
  EMPLOYEE_WEEKLY_OVERLOAD_HOURS,
  evaluateWeeklyCoverage,
  isValidIanaTimezone,
  synthesizeShiftHandoffBrief,
} from "../shift-roster.util";

const DEFAULT_PROJECT_ID = "00000000-0000-0000-0000-000000000000";
const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const PROJECT_B = "22222222-2222-4222-8222-222222222222";
const EMP_ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const EMP_BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const ADMIN_USER: RequestUser = {
  id: 1,
  username: "ops-admin",
  email: "ops-admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: RequestUser = {
  id: 42,
  username: "sre-operator",
  email: "sre-operator@example.com",
  role: UserRole.USER,
  isActive: true,
};

interface Harness {
  service: ShiftRosterService;
  rostersStore: EmployeeShiftRoster[];
  briefsStore: EmployeeShiftHandoffBrief[];
  projectMembersStore: Array<{
    projectId: string;
    userId: number;
    role: string;
  }>;
  dataSourceQuery: jest.Mock;
  auditLog: jest.Mock;
}

function matchesWhere<T extends Record<string, unknown>>(
  row: T,
  where: unknown,
): boolean {
  if (!where) return true;
  if (Array.isArray(where)) {
    return where.some((clause) => matchesWhere(row, clause));
  }
  const obj = where as Record<string, unknown>;
  for (const [key, expected] of Object.entries(obj)) {
    if (expected === undefined) continue;
    const actual = row[key];
    if (
      expected &&
      typeof expected === "object" &&
      "_type" in expected &&
      (expected as { _type: unknown })._type === "in" &&
      "_value" in expected &&
      Array.isArray((expected as { _value: unknown })._value)
    ) {
      const values = (expected as { _value: unknown[] })._value;
      if (!values.includes(actual)) return false;
    } else if (actual !== expected) {
      return false;
    }
  }
  return true;
}

function createHarness(): Harness {
  const rostersStore: EmployeeShiftRoster[] = [];
  const briefsStore: EmployeeShiftHandoffBrief[] = [];
  const projectMembersStore: Array<{
    projectId: string;
    userId: number;
    role: string;
  }> = [];

  const rostersRepo = {
    create: jest.fn((partial: Partial<EmployeeShiftRoster>) => ({
      id: randomUUID(),
      createdAt: new Date("2026-12-27T00:00:00.000Z"),
      updatedAt: new Date("2026-12-27T00:00:00.000Z"),
      ...partial,
    })),
    save: jest.fn(async (entity: EmployeeShiftRoster) => {
      const idx = rostersStore.findIndex((r) => r.id === entity.id);
      const next: EmployeeShiftRoster = {
        ...entity,
        updatedAt: new Date("2026-12-27T01:00:00.000Z"),
      };
      if (idx >= 0) {
        rostersStore[idx] = next;
      } else {
        rostersStore.push(next);
      }
      return next;
    }),
    findOne: jest.fn(
      async (opts: { where: Record<string, unknown> }) =>
        rostersStore.find((r) =>
          matchesWhere(r as unknown as Record<string, unknown>, opts.where),
        ) ?? null,
    ),
    find: jest.fn(async (opts?: { where?: unknown }) =>
      rostersStore.filter((r) =>
        matchesWhere(r as unknown as Record<string, unknown>, opts?.where),
      ),
    ),
    findAndCount: jest.fn(async (opts?: { where?: unknown; take?: number }) => {
      const filtered = rostersStore.filter((r) =>
        matchesWhere(r as unknown as Record<string, unknown>, opts?.where),
      );
      const sliced =
        typeof opts?.take === "number"
          ? filtered.slice(0, opts.take)
          : filtered;
      return [sliced, filtered.length] as [EmployeeShiftRoster[], number];
    }),
    delete: jest.fn(async (criteria: { id: string }) => {
      const idx = rostersStore.findIndex((r) => r.id === criteria.id);
      if (idx >= 0) rostersStore.splice(idx, 1);
      return { affected: idx >= 0 ? 1 : 0 };
    }),
  } as unknown as Repository<EmployeeShiftRoster>;

  const briefsRepo = {
    create: jest.fn((partial: Partial<EmployeeShiftHandoffBrief>) => ({
      id: randomUUID(),
      createdAt: new Date("2026-12-27T06:00:00.000Z"),
      ...partial,
    })),
    save: jest.fn(async (entity: EmployeeShiftHandoffBrief) => {
      briefsStore.push(entity);
      return entity;
    }),
    findAndCount: jest.fn(async (opts?: { where?: unknown; take?: number }) => {
      const filtered = briefsStore.filter((b) =>
        matchesWhere(b as unknown as Record<string, unknown>, opts?.where),
      );
      const sliced =
        typeof opts?.take === "number"
          ? filtered.slice(0, opts.take)
          : filtered;
      return [sliced, filtered.length] as [EmployeeShiftHandoffBrief[], number];
    }),
  } as unknown as Repository<EmployeeShiftHandoffBrief>;

  const projectMembersRepo = {
    find: jest.fn(async (opts?: { where?: { userId?: number } }) => {
      const userId = opts?.where?.userId;
      return projectMembersStore.filter((m) =>
        userId === undefined ? true : m.userId === userId,
      );
    }),
  } as unknown as Repository<ProjectMember>;

  const dataSourceQuery = jest.fn(async (sql: string) => {
    if (sql.includes('FROM "employee"')) {
      return [
        { id: EMP_ALICE, name: "SRE-Alpha" },
        { id: EMP_BOB, name: "SRE-Bravo" },
      ];
    }
    return [];
  });

  const dataSource = {
    query: dataSourceQuery,
  } as unknown as DataSource;

  const auditLog = jest.fn(async () => undefined);
  const auditService = {
    log: auditLog,
  } as unknown as AuditService;

  const service = new ShiftRosterService(
    rostersRepo,
    briefsRepo,
    projectMembersRepo,
    dataSource,
    auditService,
  );

  return {
    service,
    rostersStore,
    briefsStore,
    projectMembersStore,
    dataSourceQuery,
    auditLog,
  };
}

describe("shift-roster.util (Pure Coverage & Handoff Engine)", () => {
  it("validates IANA timezones accurately", () => {
    expect(isValidIanaTimezone("UTC")).toBe(true);
    expect(isValidIanaTimezone("Asia/Shanghai")).toBe(true);
    expect(isValidIanaTimezone("America/New_York")).toBe(true);
    expect(isValidIanaTimezone("Mars/Olympus_Mons")).toBe(false);
    expect(isValidIanaTimezone("")).toBe(false);
    expect(isValidIanaTimezone("UTC +8")).toBe(false);
  });

  it("computes 100% coverage with zero gaps and overload warning for 24x7 single employee", () => {
    const result = evaluateWeeklyCoverage(
      [
        {
          id: "shift-1",
          name: "Always On",
          employeeId: EMP_ALICE,
          employeeName: "SRE-Alpha",
          roleSlot: "primary_oncall",
          timezone: "UTC",
          daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
          startMinute: 0,
          endMinute: 1440,
          enabled: true,
        },
      ],
      {
        targetTimezone: "UTC",
        referenceDate: new Date("2026-12-27T12:00:00.000Z"),
        now: new Date("2026-12-27T12:00:00.000Z"),
      },
    );

    expect(result.totalHours).toBe(168);
    expect(result.coveredHours).toBe(168);
    expect(result.uncoveredHours).toBe(0);
    expect(result.overlapHours).toBe(0);
    expect(result.coveragePct).toBe(100);
    expect(result.gapRanges).toHaveLength(0);
    expect(result.overlapRanges).toHaveLength(0);
    expect(result.employeeLoads).toEqual([
      expect.objectContaining({
        employeeId: EMP_ALICE,
        hoursPerWeek: 168,
        overloadWarning: true,
      }),
    ]);
    expect(result.overloadedEmployeeIds).toEqual([EMP_ALICE]);
  });

  it("handles overnight wrap (including Saturday -> Sunday rollover) and detects gaps & overlaps", () => {
    const result = evaluateWeeklyCoverage(
      [
        {
          id: "shift-night",
          name: "Sat Night Ops",
          employeeId: EMP_ALICE,
          employeeName: "SRE-Alpha",
          roleSlot: "night_ops",
          timezone: "UTC",
          daysOfWeek: [6], // Saturday 22:00 -> Sunday 06:00 (8h)
          startMinute: 22 * 60,
          endMinute: 6 * 60,
          enabled: true,
        },
        {
          id: "shift-overlap",
          name: "Sun Early Overlap",
          employeeId: EMP_BOB,
          employeeName: "SRE-Bravo",
          roleSlot: "night_ops",
          timezone: "UTC",
          daysOfWeek: [0], // Sunday 04:00 -> 08:00 (overlaps 04:00..05:59 = 2h)
          startMinute: 4 * 60,
          endMinute: 8 * 60,
          enabled: true,
        },
        {
          id: "shift-disabled",
          name: "Disabled Shift",
          employeeId: EMP_BOB,
          roleSlot: "night_ops",
          timezone: "UTC",
          daysOfWeek: [1, 2, 3, 4, 5],
          startMinute: 0,
          endMinute: 1440,
          enabled: false,
        },
      ],
      {
        targetTimezone: "UTC",
        slotFilter: "night_ops",
        referenceDate: new Date("2026-12-27T00:00:00.000Z"),
        now: new Date("2026-12-27T00:00:00.000Z"),
      },
    );

    // Saturday 22..23 (slots 166,167) + Sunday 00..07 (slots 0..7) = 10 covered hours
    expect(result.coveredHours).toBe(10);
    expect(result.uncoveredHours).toBe(158);
    expect(result.overlapHours).toBe(2);
    expect(result.activeShiftCount).toBe(2);

    // Sunday 00:00..03:59 covered by shift-night only
    expect(result.cells[0].status).toBe("covered");
    expect(result.cells[0].shifts[0].shiftId).toBe("shift-night");
    // Sunday 04:00..05:59 overlapped by both shifts
    expect(result.cells[4].status).toBe("overlap");
    expect(result.cells[5].status).toBe("overlap");
    expect(result.overlapRanges).toEqual([
      {
        startSlot: 4,
        endSlot: 6,
        startDayOfWeek: 0,
        startHour: 4,
        endDayOfWeek: 0,
        endHour: 6,
        durationHours: 2,
        maxConcurrency: 2,
        shiftIds: ["shift-night", "shift-overlap"],
      },
    ]);
    // Contiguous gap from Sun 08:00 (slot 8) through Sat 22:00 (slot 166)
    expect(result.gapRanges).toEqual([
      {
        startSlot: 8,
        endSlot: 166,
        startDayOfWeek: 0,
        startHour: 8,
        endDayOfWeek: 6,
        endHour: 22,
        durationHours: 158,
      },
    ]);
    // Per-employee hours: Alice = 8h, Bob = 4h (neither > 84)
    expect(result.overloadedEmployeeIds).toEqual([]);
    expect(
      result.employeeLoads.find((e) => e.employeeId === EMP_ALICE)
        ?.hoursPerWeek,
    ).toBe(8);
    expect(
      result.employeeLoads.find((e) => e.employeeId === EMP_BOB)?.hoursPerWeek,
    ).toBe(4);
  });

  it("projects shifts DST-safely across America/New_York EST vs EDT into UTC", () => {
    const nyShift = {
      id: "ny-day",
      name: "US East Business",
      employeeId: EMP_ALICE,
      roleSlot: "primary_oncall" as const,
      timezone: "America/New_York",
      daysOfWeek: [1], // Monday 09:00..17:00 local
      startMinute: 9 * 60,
      endMinute: 17 * 60,
      enabled: true,
    };

    // Winter (EST = UTC-5): Mon 09:00 NY = Mon 14:00 UTC (slot 24 + 14 = 38)
    const winter = evaluateWeeklyCoverage([nyShift], {
      targetTimezone: "UTC",
      referenceDate: new Date("2026-01-12T12:00:00.000Z"),
    });
    expect(winter.coveredHours).toBe(8);
    expect(winter.cells[24 + 13].status).toBe("uncovered");
    expect(winter.cells[24 + 14].status).toBe("covered");
    expect(winter.cells[24 + 21].status).toBe("covered");
    expect(winter.cells[24 + 22].status).toBe("uncovered");

    // Summer (EDT = UTC-4): Mon 09:00 NY = Mon 13:00 UTC (slot 24 + 13 = 37)
    const summer = evaluateWeeklyCoverage([nyShift], {
      targetTimezone: "UTC",
      referenceDate: new Date("2026-07-13T12:00:00.000Z"),
    });
    expect(summer.coveredHours).toBe(8);
    expect(summer.cells[24 + 12].status).toBe("uncovered");
    expect(summer.cells[24 + 13].status).toBe("covered");
    expect(summer.cells[24 + 20].status).toBe("covered");
    expect(summer.cells[24 + 21].status).toBe("uncovered");
  });

  it("flags employee weekly duty load strictly above 84h/wk threshold", () => {
    const atThreshold = evaluateWeeklyCoverage(
      [
        {
          id: "shift-84",
          name: "12h x 7",
          employeeId: EMP_ALICE,
          roleSlot: "primary_oncall",
          timezone: "UTC",
          daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
          startMinute: 0,
          endMinute: 12 * 60,
          enabled: true,
        },
      ],
      { targetTimezone: "UTC" },
    );
    expect(EMPLOYEE_WEEKLY_OVERLOAD_HOURS).toBe(84);
    expect(atThreshold.employeeLoads[0].hoursPerWeek).toBe(84);
    expect(atThreshold.employeeLoads[0].overloadWarning).toBe(false);

    const overThreshold = evaluateWeeklyCoverage(
      [
        {
          id: "shift-91",
          name: "13h x 7",
          employeeId: EMP_ALICE,
          roleSlot: "primary_oncall",
          timezone: "UTC",
          daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
          startMinute: 0,
          endMinute: 13 * 60,
          enabled: true,
        },
      ],
      { targetTimezone: "UTC" },
    );
    expect(overThreshold.employeeLoads[0].hoursPerWeek).toBe(91);
    expect(overThreshold.employeeLoads[0].overloadWarning).toBe(true);
    expect(overThreshold.overloadedEmployeeIds).toEqual([EMP_ALICE]);
  });

  it("deterministically compiles scrubbed handoff briefs with exact sha256(utf8(markdown))", () => {
    const secretToken = "ghp_1234567890abcdef1234567890abcdef1234";
    const dbCred = "postgres://admin:UltraSecretPass123@db.internal:5432/prod";
    const fixedTime = "2026-12-27T06:00:00.000Z";

    const brief1 = synthesizeShiftHandoffBrief({
      outgoingEmployee: { id: EMP_ALICE, name: "SRE-Alpha" },
      incomingEmployee: { id: EMP_BOB, name: "SRE-Bravo" },
      windowHours: 12,
      roleSlot: "primary_oncall",
      outgoingNote: `Watch DB pool; do not use ${dbCred}`,
      openWarRooms: [
        {
          id: "wr-2",
          title: "Cache lag",
          severity: "SEV3",
          status: "monitoring",
          updatedAt: fixedTime,
        },
        {
          id: "wr-1",
          title: `API gateway 5xx leak ${secretToken}`,
          severity: "SEV1",
          status: "open",
          summary: `Token ${secretToken} rejected`,
          updatedAt: fixedTime,
        },
      ],
      pendingApprovals: [
        {
          id: "apr-1",
          toolName: "shell_exec",
          sessionId: "sess-1",
          waitingMinutes: 45,
          reason: `Restart worker using ${secretToken}`,
        },
      ],
      failedTasks: [
        {
          executionId: "exec-1",
          taskId: "task-1",
          taskName: "nightly-backup",
          exitCode: 1,
          failedAt: fixedTime,
          errorPreview: `Connection error ${dbCred}`,
        },
      ],
      recentDutyItems: [
        {
          id: "wi-1",
          title: "Verify replica failover",
          state: "blocked",
          employeeId: EMP_ALICE,
          priority: 10,
          slaAt: "2026-12-27T12:00:00.000Z",
          updatedAt: fixedTime,
        },
      ],
      degradedSources: ["work_item"],
      generatedAt: fixedTime,
    });

    // Reverse war room order -> must produce identical deterministic output and SHA-256
    const brief2 = synthesizeShiftHandoffBrief({
      outgoingEmployee: { id: EMP_ALICE, name: "SRE-Alpha" },
      incomingEmployee: { id: EMP_BOB, name: "SRE-Bravo" },
      windowHours: 12,
      roleSlot: "primary_oncall",
      outgoingNote: `Watch DB pool; do not use ${dbCred}`,
      openWarRooms: [
        {
          id: "wr-1",
          title: `API gateway 5xx leak ${secretToken}`,
          severity: "SEV1",
          status: "open",
          summary: `Token ${secretToken} rejected`,
          updatedAt: fixedTime,
        },
        {
          id: "wr-2",
          title: "Cache lag",
          severity: "SEV3",
          status: "monitoring",
          updatedAt: fixedTime,
        },
      ],
      pendingApprovals: [
        {
          id: "apr-1",
          toolName: "shell_exec",
          sessionId: "sess-1",
          waitingMinutes: 45,
          reason: `Restart worker using ${secretToken}`,
        },
      ],
      failedTasks: [
        {
          executionId: "exec-1",
          taskId: "task-1",
          taskName: "nightly-backup",
          exitCode: 1,
          failedAt: fixedTime,
          errorPreview: `Connection error ${dbCred}`,
        },
      ],
      recentDutyItems: [
        {
          id: "wi-1",
          title: "Verify replica failover",
          state: "blocked",
          employeeId: EMP_ALICE,
          priority: 10,
          slaAt: "2026-12-27T12:00:00.000Z",
          updatedAt: fixedTime,
        },
      ],
      degradedSources: ["work_item"],
      generatedAt: fixedTime,
    });

    const expectedSha = createHash("sha256")
      .update(brief1.summaryMarkdown, "utf8")
      .digest("hex");

    expect(brief1.contentSha256).toBe(expectedSha);
    expect(brief1.contentSha256).toBe(brief2.contentSha256);
    expect(brief1.summaryMarkdown).toBe(brief2.summaryMarkdown);
    expect(brief1.riskLevel).toBe("critical");
    expect(brief1.briefJson.openIncidents[0].id).toBe("wr-1");

    // Zero secret leakage in Markdown OR structured JSON
    const serialized = `${brief1.summaryMarkdown}\n${JSON.stringify(brief1.briefJson)}`;
    expect(serialized).not.toContain(secretToken);
    expect(serialized).not.toContain("UltraSecretPass123");
  });
});

describe("ShiftRosterService", () => {
  it("supports ADMIN shift CRUD with secret scrubbing, DEFAULT_PROJECT_ID, and audits", async () => {
    const h = createHarness();

    const created = await h.service.createShift(ADMIN_USER, {
      name: "APAC Primary ghp_1234567890abcdef1234567890abcdef1234",
      projectId: DEFAULT_PROJECT_ID,
      employeeId: EMP_ALICE,
      roleSlot: "primary_oncall",
      timezone: "Asia/Shanghai",
      daysOfWeek: [5, 1, 3, 1],
      startMinute: 9 * 60,
      endMinute: 18 * 60,
      handoffChannel:
        "#ops-handoff-sk-proj-abcdefghijklmnopqrstuvwxyz0123456789",
    });

    expect(created.projectId).toBe(DEFAULT_PROJECT_ID);
    expect(created.employeeName).toBe("SRE-Alpha");
    expect(created.daysOfWeek).toEqual([1, 3, 5]);
    expect(created.name).not.toContain(
      "ghp_1234567890abcdef1234567890abcdef1234",
    );
    expect(created.handoffChannel).not.toContain(
      "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789",
    );
    expect(h.auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: SHIFT_ROSTER_CREATE_AUDIT_ACTION,
        resource: SHIFT_ROSTER_AUDIT_RESOURCE,
        resourceId: created.id,
      }),
    );

    const updated = await h.service.updateShift(ADMIN_USER, created.id, {
      enabled: false,
      startMinute: 22 * 60,
      endMinute: 6 * 60,
    });
    expect(updated.enabled).toBe(false);
    expect(updated.startMinute).toBe(1320);
    expect(updated.endMinute).toBe(360);
    expect(h.auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: SHIFT_ROSTER_UPDATE_AUDIT_ACTION,
        resourceId: created.id,
      }),
    );

    const deleted = await h.service.deleteShift(ADMIN_USER, created.id);
    expect(deleted).toEqual({ deleted: true, id: created.id });
    expect(h.auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: SHIFT_ROSTER_DELETE_AUDIT_ACTION,
        resourceId: created.id,
      }),
    );

    await expect(h.service.deleteShift(ADMIN_USER, created.id)).rejects.toThrow(
      NotFoundException,
    );
  });

  it("enforces ADMIN-only mutations and rejects invalid timezones", async () => {
    const h = createHarness();

    await expect(
      h.service.createShift(REGULAR_USER, {
        name: "Unauthorized",
        employeeId: EMP_ALICE,
        startMinute: 0,
        endMinute: 480,
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      h.service.createShift(ADMIN_USER, {
        name: "Bad TZ",
        employeeId: EMP_ALICE,
        timezone: "Invalid/Zone",
        startMinute: 0,
        endMinute: 480,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it("scopes listShifts and getCoverage by project membership / creator for non-ADMIN", async () => {
    const h = createHarness();
    h.projectMembersStore.push({
      projectId: PROJECT_A,
      userId: REGULAR_USER.id,
      role: "viewer",
    });

    await h.service.createShift(ADMIN_USER, {
      name: "Project A Primary",
      projectId: PROJECT_A,
      employeeId: EMP_ALICE,
      startMinute: 0,
      endMinute: 8 * 60,
      daysOfWeek: [1],
    });
    await h.service.createShift(ADMIN_USER, {
      name: "Project B Secret Primary",
      projectId: PROJECT_B,
      employeeId: EMP_BOB,
      startMinute: 8 * 60,
      endMinute: 16 * 60,
      daysOfWeek: [1],
    });

    const userShifts = await h.service.listShifts(REGULAR_USER);
    expect(userShifts.total).toBe(1);
    expect(userShifts.items[0].name).toBe("Project A Primary");

    const userCoverage = await h.service.getCoverage(REGULAR_USER, {
      timezone: "UTC",
    });
    expect(userCoverage.activeShiftCount).toBe(1);
    expect(userCoverage.coveredHours).toBe(8);

    const adminShifts = await h.service.listShifts(ADMIN_USER);
    expect(adminShifts.total).toBe(2);
  });

  it("generates handoff brief with fail-open 42P01 degradation, optional persist, and audit", async () => {
    const h = createHarness();
    const pg42P01 = Object.assign(
      new Error('relation "work_item" does not exist'),
      {
        code: "42P01",
      },
    );

    h.dataSourceQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM "employee"')) {
        return [
          { id: EMP_ALICE, name: "SRE-Alpha" },
          { id: EMP_BOB, name: "SRE-Bravo" },
        ];
      }
      if (sql.includes('FROM "incident_war_rooms"')) {
        return [
          {
            id: "wr-live-1",
            title: "Queue backlog spike",
            severity: "SEV2",
            status: "mitigating",
            summary: "Worker pool scaling up",
            updatedAt: "2026-12-27T05:30:00.000Z",
          },
        ];
      }
      if (sql.includes('FROM "agent_approvals"')) {
        return [
          {
            id: "apr-live-1",
            toolName: "k8s_rollout_restart",
            sessionId: "sess-live-1",
            reason: "Restart stale consumer pod",
            createdAt: "2026-12-27T05:15:00.000Z",
          },
        ];
      }
      if (sql.includes('FROM "task_executions"')) {
        return [
          {
            executionId: "exec-live-1",
            taskId: "task-live-1",
            taskName: "sync-billing",
            exitCode: 137,
            failedAt: "2026-12-27T04:50:00.000Z",
            errorText: "OOMKilled",
          },
        ];
      }
      if (sql.includes('FROM "work_item"')) {
        throw pg42P01;
      }
      return [];
    });

    const fixedNow = new Date("2026-12-27T06:00:00.000Z");

    // 1. Dry-run (persist: false)
    const dryRun = await h.service.generateHandoffBrief(
      ADMIN_USER,
      {
        outgoingEmployeeId: EMP_ALICE,
        incomingEmployeeId: EMP_BOB,
        windowHours: 12,
        persist: false,
      },
      fixedNow,
    );

    expect(dryRun.persisted).toBe(false);
    expect(dryRun.id).toBeNull();
    expect(h.briefsStore).toHaveLength(0);
    expect(dryRun.briefJson.openIncidents).toHaveLength(1);
    expect(dryRun.briefJson.pendingApprovals).toHaveLength(1);
    expect(dryRun.briefJson.failedRuns).toHaveLength(1);
    expect(dryRun.briefJson.recentDutyItems).toHaveLength(0);
    expect(dryRun.briefJson.degradedSources).toEqual(["work_item"]);
    expect(dryRun.riskLevel).toBe("high");
    expect(dryRun.contentSha256).toBe(
      createHash("sha256").update(dryRun.summaryMarkdown, "utf8").digest("hex"),
    );

    // 2. Persisted run (default persist: true)
    const persisted = await h.service.generateHandoffBrief(
      ADMIN_USER,
      {
        outgoingEmployeeId: EMP_ALICE,
        incomingEmployeeId: EMP_BOB,
        projectId: PROJECT_A,
        windowHours: 24,
        persist: true,
      },
      fixedNow,
    );

    expect(persisted.persisted).toBe(true);
    expect(persisted.id).toBeTruthy();
    expect(h.briefsStore).toHaveLength(1);
    expect(h.auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: SHIFT_ROSTER_HANDOFF_GENERATE_AUDIT_ACTION,
        resource: SHIFT_ROSTER_AUDIT_RESOURCE,
        resourceId: persisted.id,
      }),
    );

    // 3. List handoff briefs scoping
    const userBeforeMembership =
      await h.service.listHandoffBriefs(REGULAR_USER);
    expect(userBeforeMembership.total).toBe(0);

    h.projectMembersStore.push({
      projectId: PROJECT_A,
      userId: REGULAR_USER.id,
      role: "viewer",
    });
    const userAfterMembership = await h.service.listHandoffBriefs(REGULAR_USER);
    expect(userAfterMembership.total).toBe(1);
    expect(userAfterMembership.items[0].id).toBe(persisted.id);

    // 4. Non-ADMIN denied when requesting handoff generation for unauthorized project
    await expect(
      h.service.generateHandoffBrief(
        REGULAR_USER,
        {
          incomingEmployeeId: EMP_BOB,
          projectId: PROJECT_B,
        },
        fixedNow,
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe("ShiftRosterController route ordering & authz hygiene", () => {
  it("declares all static routes before :id routes and uses @Roles without @WriteGuard or @Public", () => {
    const proto = ShiftRosterController.prototype;
    const methodNames = Object.getOwnPropertyNames(proto).filter(
      (name) => name !== "constructor",
    );

    let seenParamRoute = false;
    for (const methodName of methodNames) {
      const handler = (proto as unknown as Record<string, object>)[methodName];
      const routePath = Reflect.getMetadata(PATH_METADATA, handler) as
        string | undefined;
      if (routePath === undefined) continue;

      const isParam = routePath.includes(":");
      if (isParam) {
        seenParamRoute = true;
      } else {
        expect(seenParamRoute).toBe(false);
      }

      const roles = Reflect.getMetadata(ROLES_KEY, handler) as
        UserRole[] | undefined;
      const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, handler);
      const isPublic = Reflect.getMetadata(IS_PUBLIC_KEY, handler);

      expect(Array.isArray(roles) && roles.length > 0).toBe(true);
      expect(writeGuard).toBeUndefined();
      expect(isPublic).toBeUndefined();
    }

    expect(Reflect.getMetadata(ROLES_KEY, proto.createShift)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.updateShift)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.deleteShift)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.listShifts)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.getCoverage)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.generateHandoffBrief)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.listHandoffBriefs)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
  });
});

describe("AddEmployeeShiftRosters1790000000449 migration symmetry", () => {
  it("executes idempotent up() and symmetric down() DDL", async () => {
    const migration = new AddEmployeeShiftRosters1790000000449();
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

    expect(
      upSql.some((s) =>
        s.includes('CREATE TABLE IF NOT EXISTS "employee_shift_rosters"'),
      ),
    ).toBe(true);
    expect(
      upSql.some((s) =>
        s.includes(
          'CREATE TABLE IF NOT EXISTS "employee_shift_handoff_briefs"',
        ),
      ),
    ).toBe(true);
    expect(
      downSql.some((s) =>
        s.includes('DROP TABLE IF EXISTS "employee_shift_rosters"'),
      ),
    ).toBe(true);
    expect(
      downSql.some((s) =>
        s.includes('DROP TABLE IF EXISTS "employee_shift_handoff_briefs"'),
      ),
    ).toBe(true);
    expect(upSql.every((s) => !s.includes("CONCURRENTLY"))).toBe(true);
  });
});
