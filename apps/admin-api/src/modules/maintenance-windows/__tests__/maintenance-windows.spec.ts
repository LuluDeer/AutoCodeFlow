import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import type { DataSource, Repository } from "typeorm";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AddMaintenanceWindows1790000000414 } from "../../../migrations/1790000000414-AddMaintenanceWindows";
import type { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  MaintenanceWindow,
  MaintenanceWindowMode,
  MaintenanceWindowScheduleType,
} from "../entities/maintenance-window.entity";
import {
  type MaintenanceWindowSpec,
  type ScheduledTaskSpec,
  analyzeScheduleCollisions,
  evaluateWindowsAt,
  expandCronFireTimes,
  expandWindowOccurrences,
} from "../maintenance-window-schedule.util";
import { MaintenanceWindowsController } from "../maintenance-windows.controller";
import { MaintenanceWindowsService } from "../maintenance-windows.service";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: AuthUser = {
  id: 42,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const PROJECT_B = "22222222-2222-4222-8222-222222222222";

function makeWindowSpec(
  overrides: Partial<MaintenanceWindowSpec> = {},
): MaintenanceWindowSpec {
  return {
    id: overrides.id ?? "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    name: overrides.name ?? "Release Freeze",
    mode: overrides.mode ?? MaintenanceWindowMode.FREEZE_BLOCK,
    scheduleType:
      overrides.scheduleType ?? MaintenanceWindowScheduleType.ONE_TIME,
    enabled: overrides.enabled ?? true,
    timezone: overrides.timezone ?? "UTC",
    startsAt:
      overrides.startsAt !== undefined
        ? overrides.startsAt
        : new Date("2026-05-01T10:00:00.000Z"),
    endsAt:
      overrides.endsAt !== undefined
        ? overrides.endsAt
        : new Date("2026-05-01T12:00:00.000Z"),
    cronExpr: overrides.cronExpr ?? null,
    durationMinutes: overrides.durationMinutes ?? null,
    projectId: overrides.projectId !== undefined ? overrides.projectId : null,
    taskTags: overrides.taskTags ?? [],
    allowEmergencyOverride: overrides.allowEmergencyOverride ?? false,
  };
}

function makeEntityRow(
  overrides: Partial<MaintenanceWindow> = {},
): MaintenanceWindow {
  const now = new Date("2026-05-01T00:00:00.000Z");
  return Object.assign(new MaintenanceWindow(), {
    id: overrides.id ?? "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    name: overrides.name ?? "DB Maintenance",
    description: overrides.description ?? null,
    mode: overrides.mode ?? MaintenanceWindowMode.FREEZE_BLOCK,
    scheduleType:
      overrides.scheduleType ?? MaintenanceWindowScheduleType.ONE_TIME,
    enabled: overrides.enabled ?? true,
    timezone: overrides.timezone ?? "UTC",
    startsAt:
      overrides.startsAt !== undefined
        ? overrides.startsAt
        : new Date("2026-05-01T10:00:00.000Z"),
    endsAt:
      overrides.endsAt !== undefined
        ? overrides.endsAt
        : new Date("2026-05-01T12:00:00.000Z"),
    cronExpr: overrides.cronExpr ?? null,
    durationMinutes: overrides.durationMinutes ?? null,
    projectId: overrides.projectId !== undefined ? overrides.projectId : null,
    taskTags: overrides.taskTags ?? [],
    allowEmergencyOverride: overrides.allowEmergencyOverride ?? false,
    createdBy: overrides.createdBy ?? 1,
    updatedBy: overrides.updatedBy ?? 1,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
  });
}

describe("MaintenanceWindows — migration, schedule engine, service & controller", () => {
  describe("AddMaintenanceWindows1790000000414 migration", () => {
    it("declares matching name and symmetrical up/down DDL", async () => {
      const migration = new AddMaintenanceWindows1790000000414();
      expect(migration.name).toBe("AddMaintenanceWindows1790000000414");

      const upSql: string[] = [];
      const downSql: string[] = [];
      await migration.up({
        query: async (sql: string) => {
          upSql.push(sql);
        },
      } as never);
      await migration.down({
        query: async (sql: string) => {
          downSql.push(sql);
        },
      } as never);

      expect(
        upSql.some((s) =>
          s.includes('CREATE TABLE IF NOT EXISTS "maintenance_windows"'),
        ),
      ).toBe(true);
      expect(
        upSql.filter((s) => s.includes("CREATE INDEX IF NOT EXISTS")),
      ).toHaveLength(3);
      expect(
        downSql.filter((s) => s.includes("DROP INDEX IF EXISTS")),
      ).toHaveLength(3);
      expect(downSql[downSql.length - 1]).toContain(
        'DROP TABLE IF EXISTS "maintenance_windows"',
      );
    });
  });

  describe("Cron & Timezone expansion", () => {
    it("handles fractional-hour timezone (Asia/Kolkata UTC+05:30)", () => {
      // 2026-05-01T00:00:00Z = 05:30 IST; cron "30 6 * * *" fires at 06:30 IST = 01:00:00Z
      const hits = expandCronFireTimes(
        "30 6 * * *",
        "Asia/Kolkata",
        Date.parse("2026-05-01T00:00:00.000Z"),
        Date.parse("2026-05-02T00:00:00.000Z"),
      );
      expect(hits.map((ms) => new Date(ms).toISOString())).toEqual([
        "2026-05-01T01:00:00.000Z",
      ]);
    });

    it("handles America/New_York spring-forward DST cleanly (skips nonexistent 02:30)", () => {
      // 2026-03-08 America/New_York springs forward at 02:00 EST -> 03:00 EDT
      const hits = expandCronFireTimes(
        "30 1,2,3 * * *",
        "America/New_York",
        Date.parse("2026-03-08T05:00:00.000Z"), // 00:00 EST
        Date.parse("2026-03-08T10:00:00.000Z"), // 06:00 EDT
      );
      expect(hits.map((ms) => new Date(ms).toISOString())).toEqual([
        "2026-03-08T06:30:00.000Z", // 01:30 EST
        "2026-03-08T07:30:00.000Z", // 03:30 EDT (02:30 skipped!)
      ]);
    });

    it("captures recurring window occurrence that started before rangeStart", () => {
      // Recurring window every day at 23:00 UTC for 180 min -> [23:00, 02:00 next day)
      const w = makeWindowSpec({
        scheduleType: MaintenanceWindowScheduleType.RECURRING,
        startsAt: null,
        endsAt: null,
        cronExpr: "0 23 * * *",
        durationMinutes: 180,
        timezone: "UTC",
      });
      const occs = expandWindowOccurrences(
        w,
        Date.parse("2026-05-02T00:30:00.000Z"),
        Date.parse("2026-05-02T06:00:00.000Z"),
      );
      expect(occs).toHaveLength(1);
      expect(new Date(occs[0].occurrenceStartsAtMs).toISOString()).toBe(
        "2026-05-01T23:00:00.000Z",
      );
      expect(new Date(occs[0].startsAtMs).toISOString()).toBe(
        "2026-05-02T00:30:00.000Z",
      );
      expect(new Date(occs[0].endsAtMs).toISOString()).toBe(
        "2026-05-02T02:00:00.000Z",
      );
    });
  });

  describe("Active window policy evaluation", () => {
    it("enforces half-open [startsAt, endsAt), scope matching, and strictness precedence", () => {
      const windows: MaintenanceWindowSpec[] = [
        makeWindowSpec({
          id: "w-advisory",
          name: "Global Advisory",
          mode: MaintenanceWindowMode.ADVISORY,
          allowEmergencyOverride: false,
          startsAt: new Date("2026-05-01T09:00:00.000Z"),
          endsAt: new Date("2026-05-01T13:00:00.000Z"),
        }),
        makeWindowSpec({
          id: "w-freeze-billing",
          name: "Project A Billing Freeze",
          mode: MaintenanceWindowMode.FREEZE_BLOCK,
          projectId: PROJECT_A,
          taskTags: ["Billing", "Payroll"],
          allowEmergencyOverride: true,
          startsAt: new Date("2026-05-01T10:00:00.000Z"),
          endsAt: new Date("2026-05-01T12:00:00.000Z"),
        }),
        makeWindowSpec({
          id: "w-disabled",
          name: "Disabled Block",
          enabled: false,
          mode: MaintenanceWindowMode.FREEZE_BLOCK,
          startsAt: new Date("2026-05-01T08:00:00.000Z"),
          endsAt: new Date("2026-05-01T15:00:00.000Z"),
        }),
      ];

      // At 10:00:00Z (inclusive start) for Project A + tag "billing" (case-insensitive):
      // matches both freeze_block and advisory -> effectiveMode = freeze_block, override = true (strictest layer allows it)
      const atStart = evaluateWindowsAt(
        windows,
        PROJECT_A,
        ["billing"],
        new Date("2026-05-01T10:00:00.000Z"),
      );
      expect(atStart.active).toBe(true);
      expect(atStart.effectiveMode).toBe(MaintenanceWindowMode.FREEZE_BLOCK);
      expect(atStart.blocked).toBe(true);
      expect(atStart.requiresApproval).toBe(false);
      expect(atStart.allowEmergencyOverride).toBe(true);
      expect(atStart.matchedWindows.map((w) => w.id)).toEqual([
        "w-freeze-billing",
        "w-advisory",
      ]);
      expect(atStart.nextClearAt).toBe("2026-05-01T13:00:00.000Z");

      // At 12:00:00Z (exclusive end of freeze_block): only advisory remains
      const atFreezeEnd = evaluateWindowsAt(
        windows,
        PROJECT_A,
        ["billing"],
        new Date("2026-05-01T12:00:00.000Z"),
      );
      expect(atFreezeEnd.active).toBe(true);
      expect(atFreezeEnd.effectiveMode).toBe(MaintenanceWindowMode.ADVISORY);
      expect(atFreezeEnd.blocked).toBe(false);
      expect(atFreezeEnd.matchedWindows.map((w) => w.id)).toEqual([
        "w-advisory",
      ]);

      // Different project (Project B) never matches Project A's freeze window
      const projB = evaluateWindowsAt(
        windows,
        PROJECT_B,
        ["billing"],
        new Date("2026-05-01T11:00:00.000Z"),
      );
      expect(projB.effectiveMode).toBe(MaintenanceWindowMode.ADVISORY);
      expect(projB.blocked).toBe(false);
    });

    it("denies emergency override if any strictest-layer active window forbids it", () => {
      const windows = [
        makeWindowSpec({
          id: "w-1",
          mode: MaintenanceWindowMode.FREEZE_BLOCK,
          allowEmergencyOverride: true,
        }),
        makeWindowSpec({
          id: "w-2",
          mode: MaintenanceWindowMode.FREEZE_BLOCK,
          allowEmergencyOverride: false,
        }),
      ];
      const res = evaluateWindowsAt(
        windows,
        null,
        [],
        new Date("2026-05-01T10:30:00.000Z"),
      );
      expect(res.blocked).toBe(true);
      expect(res.allowEmergencyOverride).toBe(false);
    });
  });

  describe("Schedule collision analysis (cron + fixed_rate + overlapping dedup)", () => {
    it("deduplicates overlapping windows and counts cron & fixed_rate collisions accurately", () => {
      const windows: MaintenanceWindowSpec[] = [
        makeWindowSpec({
          id: "w-block",
          name: "Hard Freeze",
          mode: MaintenanceWindowMode.FREEZE_BLOCK,
          startsAt: new Date("2026-05-01T10:00:00.000Z"),
          endsAt: new Date("2026-05-01T12:00:00.000Z"),
        }),
        makeWindowSpec({
          id: "w-approval",
          name: "Extended Approval Window",
          mode: MaintenanceWindowMode.REQUIRE_APPROVAL,
          startsAt: new Date("2026-05-01T11:00:00.000Z"),
          endsAt: new Date("2026-05-01T14:00:00.000Z"),
        }),
      ];

      const tasks: ScheduledTaskSpec[] = [
        {
          id: "task-hourly",
          name: "Hourly Ledger Sync",
          projectId: PROJECT_A,
          triggerType: "cron",
          cronExpression: "0 * * * *",
          fixedRate: null,
          timezone: "UTC",
          lastTriggerTime: null,
          tags: ["finance"],
        },
        {
          id: "task-fixed",
          name: "30m Heartbeat Check",
          projectId: PROJECT_A,
          triggerType: "fixed_rate",
          cronExpression: null,
          fixedRate: 1800, // every 30 min
          timezone: null,
          lastTriggerTime: new Date("2026-05-01T09:00:00.000Z"),
          tags: ["infra"],
        },
      ];

      const res = analyzeScheduleCollisions({
        windows,
        tasks,
        rangeStartMs: Date.parse("2026-05-01T09:00:00.000Z"),
        rangeEndMs: Date.parse("2026-05-01T15:00:00.000Z"),
      });

      // Hourly cron fires at 09, 10, 11, 12, 13, 14 (6 runs total)
      // Collisions: 10 (block), 11 (block - wins over approval!), 12 (approval), 13 (approval) -> 4 colliding (2 blocked, 2 approval)
      const hourly = res.collidingTasks.find(
        (t) => t.taskId === "task-hourly",
      )!;
      expect(hourly.totalScheduledRunsInRange).toBe(6);
      expect(hourly.collidingRunsCount).toBe(4);
      expect(hourly.blockedRunsCount).toBe(2);
      expect(hourly.approvalRequiredRunsCount).toBe(2);
      expect(hourly.advisoryRunsCount).toBe(0);
      expect(hourly.matchedWindowIds.sort()).toEqual(["w-approval", "w-block"]);

      // 30m fixed_rate fires at 09:00, 09:30, 10:00, 10:30, 11:00, 11:30, 12:00, 12:30, 13:00, 13:30, 14:00, 14:30 (12 runs)
      // [10:00, 12:00) -> 4 blocked (10:00, 10:30, 11:00, 11:30)
      // [12:00, 14:00) -> 4 approval (12:00, 12:30, 13:00, 13:30)
      const fixed = res.collidingTasks.find((t) => t.taskId === "task-fixed")!;
      expect(fixed.totalScheduledRunsInRange).toBe(12);
      expect(fixed.collidingRunsCount).toBe(8);
      expect(fixed.blockedRunsCount).toBe(4);
      expect(fixed.approvalRequiredRunsCount).toBe(4);

      expect(res.summary.collidingTaskCount).toBe(2);
      expect(res.summary.totalCollidingExecutions).toBe(12);
      expect(res.summary.blockedExecutions).toBe(6);
      expect(res.summary.approvalRequiredExecutions).toBe(6);
      expect(res.dailyBuckets).toHaveLength(1);
      expect(res.dailyBuckets[0].date).toBe("2026-05-01");
      expect(res.dailyBuckets[0].collidingExecutionCount).toBe(12);
    });
  });

  describe("MaintenanceWindowsService CRUD, preview & impact", () => {
    function buildService(options?: {
      rows?: MaintenanceWindow[];
      taskRows?: Record<string, unknown>[];
      memberProjectIds?: string[];
      projectExists?: boolean;
      updateAffected?: number;
    }) {
      const store = [...(options?.rows ?? [])];
      const auditCalls: unknown[] = [];

      const updateQb = {
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue({
          affected: options?.updateAffected ?? 1,
        }),
      };

      const selectQb = {
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockImplementation(async () => [...store]),
        getManyAndCount: jest
          .fn()
          .mockImplementation(async () => [store, store.length]),
      };

      const repo = {
        create: jest.fn((data: Partial<MaintenanceWindow>) =>
          Object.assign(new MaintenanceWindow(), data),
        ),
        insert: jest.fn(async (entity: MaintenanceWindow) => {
          store.push(entity);
          return { identifiers: [{ id: entity.id }] };
        }),
        findOne: jest.fn(
          async ({ where }: { where: { id: string } }) =>
            store.find((r) => r.id === where.id) ?? null,
        ),
        delete: jest.fn(async ({ id }: { id: string }) => {
          const idx = store.findIndex((r) => r.id === id);
          if (idx === -1) return { affected: 0 };
          store.splice(idx, 1);
          return { affected: 1 };
        }),
        createQueryBuilder: jest.fn((alias?: string) =>
          alias ? selectQb : updateQb,
        ),
      } as unknown as Repository<MaintenanceWindow>;

      const dataSource = {
        query: jest.fn(async (sql: string) => {
          if (sql.includes('FROM "projects"')) {
            return options?.projectExists === false ? [] : [{ ok: 1 }];
          }
          if (sql.includes('FROM "project_members"')) {
            return (options?.memberProjectIds ?? []).map((projectId) => ({
              projectId,
            }));
          }
          if (sql.includes('FROM "tasks"')) {
            return options?.taskRows ?? [];
          }
          return [];
        }),
      } as unknown as DataSource;

      const audit = {
        log: jest.fn(async (payload: unknown) => {
          auditCalls.push(payload);
        }),
      } as unknown as AuditService;

      const service = new MaintenanceWindowsService(repo, dataSource, audit);
      return { service, repo, dataSource, auditCalls, store };
    }

    it("creates recurring window with inferred scheduleType, normalized cron, and audit trail", async () => {
      const { service, auditCalls } = buildService();
      const created = await service.create(
        {
          name: "  Friday Release Freeze  ",
          mode: MaintenanceWindowMode.FREEZE_BLOCK,
          timezone: "Asia/Shanghai",
          cronExpr: "0 22 * * 5",
          durationMinutes: 180,
          taskTags: [" prod ", "Billing", "PROD"],
          allowEmergencyOverride: true,
        },
        ADMIN_USER,
      );

      expect(created.name).toBe("Friday Release Freeze");
      expect(created.scheduleType).toBe(
        MaintenanceWindowScheduleType.RECURRING,
      );
      expect(created.cronExpr).toBe("0 22 * * 5");
      expect(created.durationMinutes).toBe(180);
      expect(created.taskTags).toEqual(["prod", "Billing"]);
      expect(created.allowEmergencyOverride).toBe(true);
      expect(auditCalls).toHaveLength(1);
    });

    it("rejects non-admin create with 403 and invalid schedule with 400", async () => {
      const { service } = buildService();

      await expect(
        service.create(
          {
            name: "Unauthorized Freeze",
            startsAt: "2026-05-01T10:00:00.000Z",
            endsAt: "2026-05-01T12:00:00.000Z",
          },
          REGULAR_USER,
        ),
      ).rejects.toMatchObject({
        errorCode: "MAINTENANCE_WINDOW_ADMIN_ONLY",
      });

      await expect(
        service.create(
          {
            name: "Reversed Dates",
            startsAt: "2026-05-01T12:00:00.000Z",
            endsAt: "2026-05-01T10:00:00.000Z",
          },
          ADMIN_USER,
        ),
      ).rejects.toMatchObject({
        errorCode: "MAINTENANCE_WINDOW_INVALID_SCHEDULE",
      });
    });

    it("throws 409 on optimistic concurrency conflict during update", async () => {
      const existing = makeEntityRow();
      const { service } = buildService({
        rows: [existing],
        updateAffected: 0,
      });

      await expect(
        service.update(existing.id, { enabled: false }, ADMIN_USER),
      ).rejects.toMatchObject({
        errorCode: "MAINTENANCE_WINDOW_CONFLICT_UPDATE",
      });
    });

    it("previews candidate draft window conflicts and enforces 31-day limit", async () => {
      const { service } = buildService({
        taskRows: [
          {
            id: "task-1",
            name: "Nightly Billing",
            projectId: PROJECT_A,
            triggerType: "cron",
            cronExpression: "0 2 * * *",
            fixedRate: null,
            timezone: "UTC",
            lastTriggerTime: null,
            executorTags: "billing,prod",
            executorAffinityTags: null,
          },
        ],
      });

      const preview = await service.previewConflicts(
        {
          start: "2026-05-01T00:00:00.000Z",
          end: "2026-05-08T00:00:00.000Z",
          candidateWindow: {
            name: "Draft Daily Maintenance",
            mode: MaintenanceWindowMode.FREEZE_BLOCK,
            cronExpr: "0 1 * * *",
            durationMinutes: 120,
            timezone: "UTC",
            taskTags: ["billing"],
          },
        },
        ADMIN_USER,
      );

      expect(preview.previewSource).toBe("candidate");
      expect(preview.summary.totalOccurrences).toBe(7);
      expect(preview.summary.collidingTaskCount).toBe(1);
      expect(preview.summary.blockedExecutions).toBe(7);

      await expect(
        service.previewConflicts(
          {
            start: "2026-05-01T00:00:00.000Z",
            end: "2026-06-15T00:00:00.000Z",
          },
          ADMIN_USER,
        ),
      ).rejects.toMatchObject({
        errorCode: "MAINTENANCE_WINDOW_INVALID_RANGE",
      });
    });

    it("estimates 7-day and 30-day dry-run impact even for a disabled window", async () => {
      const disabledDaily = makeEntityRow({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        name: "Disabled Nightly Freeze",
        enabled: false,
        mode: MaintenanceWindowMode.REQUIRE_APPROVAL,
        scheduleType: MaintenanceWindowScheduleType.RECURRING,
        startsAt: null,
        endsAt: null,
        cronExpr: "0 2 * * *",
        durationMinutes: 60,
        timezone: "UTC",
      });

      const { service } = buildService({
        rows: [disabledDaily],
        taskRows: [
          {
            id: "task-2",
            name: "Daily ETL",
            projectId: PROJECT_A,
            triggerType: "cron",
            cronExpression: "30 2 * * *",
            fixedRate: null,
            timezone: "UTC",
            lastTriggerTime: null,
            executorTags: null,
            executorAffinityTags: null,
          },
        ],
      });

      const impact = await service.estimateImpact(
        disabledDaily.id,
        { days: 7, from: "2026-05-01T00:00:00.000Z" },
        ADMIN_USER,
      );

      expect(impact.window.enabled).toBe(false);
      expect(impact.next7Days.windowOccurrences).toBe(7);
      expect(impact.next7Days.affectedExecutionCount).toBe(7);
      expect(impact.next7Days.approvalRequiredExecutionCount).toBe(7);
      expect(impact.next30Days.windowOccurrences).toBe(30);
      expect(impact.next30Days.affectedExecutionCount).toBe(30);
      expect(impact.affectedTasks).toHaveLength(1);
      expect(impact.affectedTasks[0].collidingRunsCount).toBe(7);
    });
  });

  describe("MaintenanceWindowsController route order & auth metadata", () => {
    it("declares static routes before :id routes and never mixes @Roles with @WriteGuard", () => {
      const proto = MaintenanceWindowsController.prototype as unknown as Record<
        string,
        unknown
      >;
      const methods = Object.getOwnPropertyNames(proto).filter(
        (k) => k !== "constructor" && typeof proto[k] === "function",
      );

      const routes = methods
        .map((name) => {
          const fn = proto[name] as object;
          const method = Reflect.getMetadata(METHOD_METADATA, fn) as
            RequestMethod | undefined;
          const routePath = Reflect.getMetadata(PATH_METADATA, fn) as
            string | undefined;
          const roles = Reflect.getMetadata(ROLES_KEY, fn) as
            UserRole[] | undefined;
          const writeGuard = Reflect.getMetadata(WRITE_GUARD_KEY, fn);
          return { name, method, routePath, roles, writeGuard };
        })
        .filter((r) => r.method !== undefined);

      // Static routes must appear before :id routes
      const activeIdx = routes.findIndex((r) => r.routePath === "active");
      const calendarIdx = routes.findIndex((r) => r.routePath === "calendar");
      const previewIdx = routes.findIndex(
        (r) => r.routePath === "conflict-preview",
      );
      const paramIdx = routes.findIndex((r) => r.routePath === ":id");
      expect(activeIdx).toBeGreaterThanOrEqual(0);
      expect(calendarIdx).toBeGreaterThanOrEqual(0);
      expect(previewIdx).toBeGreaterThanOrEqual(0);
      expect(paramIdx).toBeGreaterThan(activeIdx);
      expect(paramIdx).toBeGreaterThan(calendarIdx);
      expect(paramIdx).toBeGreaterThan(previewIdx);

      // Every write method has EITHER @Roles OR @WriteGuard (never both, never neither)
      const writeMethods = new Set([
        RequestMethod.POST,
        RequestMethod.PUT,
        RequestMethod.PATCH,
        RequestMethod.DELETE,
      ]);
      for (const r of routes) {
        const hasRoles = Array.isArray(r.roles) && r.roles.length > 0;
        const hasWriteGuard = r.writeGuard !== undefined;
        expect(hasRoles && hasWriteGuard).toBe(false);
        if (writeMethods.has(r.method!)) {
          expect(hasRoles || hasWriteGuard).toBe(true);
        }
      }
    });
  });
});
