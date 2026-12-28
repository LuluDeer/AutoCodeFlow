import "reflect-metadata";
import { UnauthorizedException } from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { DataSource } from "typeorm";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import {
  ApiKeyUser,
  AuthUser,
} from "../../../../common/interfaces/auth-user.interface";
import { DEFAULT_PROJECT_ID } from "../../../project/project.entity";
import { UserRole } from "../../../users/entities/user.entity";
import { isValidCronExpression } from "../../dto/cron-expression.constraint";
import {
  ExecuteMode,
  TaskPriority,
  TaskStatus,
  TaskTriggerType,
} from "../../entities/task.entity";
import { ScheduleHeatmapQueryDto } from "../dto/schedule-advisor.dto";
import { ScheduleAdvisorController } from "../schedule-advisor.controller";
import { ScheduleAdvisorService } from "../schedule-advisor.service";
import {
  ExecutorCapacityInfo,
  MutexGroupCapacityInfo,
  ScheduleTaskInput,
  buildScheduleHeatmap,
  parseCron5FieldStrict,
} from "../schedule-advisor.util";

const FIXED_NOW = new Date("2026-05-04T00:00:00.000Z"); // Monday 00:00 UTC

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

const API_KEY_USER: ApiKeyUser = {
  type: "apiKey",
  userId: 77,
  keyPrefix: "acf_live",
  apiKeyId: 9,
  scope: "read" as ApiKeyUser["scope"],
};

describe("ScheduleAdvisor (INNOV-3)", () => {
  describe("parseCron5FieldStrict", () => {
    it("parses standard 5-field numeric cron expressions and normalizes POSIX n/step & Sunday=7", () => {
      const p1 = parseCron5FieldStrict("0 0 * * *");
      expect(p1).not.toBeNull();
      expect(p1?.canonical).toBe("0 0 * * *");
      expect(Array.from(p1!.minute)).toEqual([0]);

      const p2 = parseCron5FieldStrict("12/20 * * * 7");
      expect(p2).not.toBeNull();
      expect(p2?.canonical).toBe("12-59/20 * * * 7");
      expect(Array.from(p2!.minute)).toEqual([12, 32, 52]);
      expect(p2?.dayOfWeek.has(0)).toBe(true);
    });

    it("rejects invalid, 6-field, named, out-of-bounds, and impossible calendar expressions", () => {
      const invalid = [
        "",
        "   ",
        null,
        undefined,
        "0 0 0 * * *", // 6-field
        "0 12 * * MON", // named weekday
        "70 * * * *", // out of bounds
        "12-5 * * * *", // reversed range
        "*/0 * * * *", // zero step
        "0 0 31 2 *", // impossible calendar date
        "@hourly",
      ];
      for (const expr of invalid) {
        expect(parseCron5FieldStrict(expr)).toBeNull();
      }
    });
  });

  describe("buildScheduleHeatmap — projection & mathematical invariants", () => {
    it("returns empty 24h / 96-quarter grid when no tasks exist", () => {
      const report = buildScheduleHeatmap([], {
        now: FIXED_NOW,
        windowHours: 24,
        displayTimeZone: "UTC",
      });

      expect(report.generatedAt).toBe(FIXED_NOW.toISOString());
      expect(report.windowHours).toBe(24);
      expect(report.totalScheduledTasks).toBe(0);
      expect(report.totalProjectedRuns).toBe(0);
      expect(report.peakConcurrency).toBe(0);
      expect(report.peakSlotLabel).toBe("");
      expect(report.hourlyBuckets).toHaveLength(24);
      expect(report.quarterBuckets).toHaveLength(96);
      expect(report.hotspots).toEqual([]);
      expect(report.estimatedPeakReductionPct).toBe(0);
      expect(report.unparseableTasksCount).toBe(0);
    });

    it("preserves exact bucket aggregation invariants and counts unparseable tasks safely", () => {
      const tasks: ScheduleTaskInput[] = [
        { id: "t-1", name: "Hourly ETL", cronExpression: "15 * * * *" },
        { id: "t-2", name: "Quarter Sync", cronExpression: "*/15 * * * *" },
        { id: "t-bad", name: "Broken Cron", cronExpression: "0 0 31 2 *" },
      ];

      const report = buildScheduleHeatmap(tasks, {
        now: FIXED_NOW,
        windowHours: 48,
        displayTimeZone: "UTC",
      });

      expect(report.windowHours).toBe(48);
      expect(report.totalScheduledTasks).toBe(3);
      expect(report.unparseableTasksCount).toBe(1);
      // 48h: t-1 fires 48 times, t-2 fires 48 * 4 = 192 times => 240 total runs
      expect(report.totalProjectedRuns).toBe(240);

      const hourlySum = report.hourlyBuckets.reduce(
        (acc, b) => acc + b.runCount,
        0,
      );
      const quarterSum = report.quarterBuckets.reduce(
        (acc, b) => acc + b.runCount,
        0,
      );
      const hourlyPeak = Math.max(
        ...report.hourlyBuckets.map((b) => b.peakMinuteCount),
      );
      const quarterPeak = Math.max(
        ...report.quarterBuckets.map((b) => b.peakMinuteCount),
      );

      expect(hourlySum).toBe(report.totalProjectedRuns);
      expect(quarterSum).toBe(report.totalProjectedRuns);
      expect(hourlyPeak).toBe(report.peakConcurrency);
      expect(quarterPeak).toBe(report.peakConcurrency);
      expect(report.peakConcurrency).toBe(2);
      expect(report.peakSlotLabel).toBe("00:15");
      // Quarter slot 1 (00:15) should have 4 runs over 48h (2 days × 2 tasks)
      expect(report.quarterBuckets[1].label).toBe("00:15");
      expect(report.quarterBuckets[1].runCount).toBe(4);
      expect(report.quarterBuckets[1].peakMinuteCount).toBe(2);
    });

    it("detects cross-timezone physical instant collisions (UTC 00:00 vs Asia/Shanghai 08:00)", () => {
      const tasks: ScheduleTaskInput[] = [
        {
          id: "t-utc",
          name: "UTC Midnight Report",
          cronExpression: "0 0 * * *",
          timezone: "UTC",
        },
        {
          id: "t-sh",
          name: "Shanghai Morning Report",
          cronExpression: "0 8 * * *",
          timezone: "Asia/Shanghai",
        },
        {
          id: "t-utc-2",
          name: "UTC Billing Rollup",
          cronExpression: "0 0 * * *",
          timezone: "UTC",
        },
      ];

      const report = buildScheduleHeatmap(tasks, {
        now: FIXED_NOW,
        windowHours: 24,
        displayTimeZone: "UTC",
      });

      expect(report.peakConcurrency).toBe(3);
      expect(report.peakSlotLabel).toBe("00:00");
      expect(report.hotspots.length).toBeGreaterThanOrEqual(1);
      expect(report.hotspots[0].minuteLabel).toBe("00:00");
      expect(report.hotspots[0].concurrentCount).toBe(3);
      expect(report.estimatedPeakReductionPct).toBe(67);
    });
  });

  describe("buildScheduleHeatmap — collision detection & auto-stagger", () => {
    it("resolves midnight thundering herd with valid, distinct stagger crons and accurate peak reduction", () => {
      const tasks: ScheduleTaskInput[] = [
        {
          id: "t-1",
          name: "Critical Settlement",
          cronExpression: "0 0 * * *",
          priority: TaskPriority.CRITICAL,
        },
        {
          id: "t-2",
          name: "Daily Backup",
          cronExpression: "0 0 * * *",
          priority: TaskPriority.NORMAL,
        },
        {
          id: "t-3",
          name: "Log Archive",
          cronExpression: "0 0 * * *",
          priority: TaskPriority.NORMAL,
        },
        {
          id: "t-4",
          name: "BI Refresh",
          cronExpression: "0 0 * * *",
          priority: TaskPriority.LOW,
        },
      ];

      const report = buildScheduleHeatmap(tasks, {
        now: FIXED_NOW,
        windowHours: 24,
        displayTimeZone: "UTC",
      });

      expect(report.peakConcurrency).toBe(4);
      expect(report.peakSlotLabel).toBe("00:00");
      expect(report.hotspots).toHaveLength(1);

      const hs = report.hotspots[0];
      expect(hs.severity).toBe("medium");
      expect(hs.minuteLabel).toBe("00:00");
      expect(hs.concurrentCount).toBe(4);
      // Highest priority t-1 remains anchored; other 3 get staggered
      expect(hs.affectedTasks).toHaveLength(3);
      expect(hs.affectedTasks.map((t) => t.taskId)).not.toContain("t-1");

      const suggestedSet = new Set<string>();
      for (const item of hs.affectedTasks) {
        expect(item.currentCron).toBe("0 0 * * *");
        expect(item.suggestedCron).not.toBe(item.currentCron);
        expect(isValidCronExpression(item.suggestedCron)).toBe(true);
        expect(item.reasonZh.length).toBeGreaterThan(0);
        expect(item.reasonEn.length).toBeGreaterThan(0);
        suggestedSet.add(item.suggestedCron);
      }
      // Every staggered task must land on a distinct quiet minute (no new collision!)
      expect(suggestedSet.size).toBe(3);
      // Peak drops from 4 -> 1 => 75% reduction
      expect(report.estimatedPeakReductionPct).toBe(75);
    });

    it("flags pinned executor capacity overflow as high severity and staggers peers", () => {
      const execId = "11111111-1111-4111-8111-111111111111";
      const executors = new Map<string, ExecutorCapacityInfo>([
        [
          execId,
          {
            id: execId,
            name: "rpa-worker-01",
            status: "online",
            maxConcurrentTasks: 2,
          },
        ],
      ]);

      const tasks: ScheduleTaskInput[] = [
        {
          id: "e-1",
          name: "Invoice Crawl A",
          cronExpression: "0 9 * * *",
          executorId: execId,
          priority: TaskPriority.HIGH,
        },
        {
          id: "e-2",
          name: "Invoice Crawl B",
          cronExpression: "0 9 * * *",
          executorId: execId,
          priority: TaskPriority.NORMAL,
        },
        {
          id: "e-3",
          name: "Invoice Crawl C",
          cronExpression: "0 9 * * *",
          executorId: execId,
          priority: TaskPriority.NORMAL,
        },
      ];

      const report = buildScheduleHeatmap(tasks, {
        now: FIXED_NOW,
        windowHours: 24,
        displayTimeZone: "UTC",
        executors,
      });

      expect(report.hotspots).toHaveLength(1);
      const hs = report.hotspots[0];
      expect(hs.severity).toBe("high");
      expect(hs.executorId).toBe(execId);
      expect(hs.executorName).toBe("rpa-worker-01");
      expect(hs.mutexGroupId).toBeNull();
      expect(hs.concurrentCount).toBe(3);
      expect(hs.affectedTasks).toHaveLength(2);
      for (const t of hs.affectedTasks) {
        expect(isValidCronExpression(t.suggestedCron)).toBe(true);
        expect(t.suggestedCron).not.toBe("0 9 * * *");
      }
      expect(report.estimatedPeakReductionPct).toBe(67);
    });

    it("flags mutex group collisions as high severity and staggers stepped crons preserving cadence", () => {
      const mutexId = "22222222-2222-4222-8222-222222222222";
      const mutexGroups = new Map<string, MutexGroupCapacityInfo>([
        [
          mutexId,
          {
            id: mutexId,
            name: "browser-session-lock",
            maxConcurrentPerDevice: 1,
            scope: "global",
          },
        ],
      ]);

      const tasks: ScheduleTaskInput[] = [
        {
          id: "m-1",
          name: "Store Sync A",
          cronExpression: "*/15 * * * *",
          mutexGroupId: mutexId,
          priority: TaskPriority.HIGH,
        },
        {
          id: "m-2",
          name: "Store Sync B",
          cronExpression: "*/15 * * * *",
          mutexGroupId: mutexId,
          priority: TaskPriority.NORMAL,
        },
      ];

      const report = buildScheduleHeatmap(tasks, {
        now: FIXED_NOW,
        windowHours: 24,
        displayTimeZone: "UTC",
        mutexGroups,
      });

      expect(report.peakConcurrency).toBe(2);
      expect(report.hotspots.length).toBeGreaterThanOrEqual(1);
      const hs = report.hotspots[0];
      expect(hs.severity).toBe("high");
      expect(hs.mutexGroupId).toBe(mutexId);
      expect(hs.mutexGroupName).toBe("browser-session-lock");
      expect(hs.affectedTasks).toHaveLength(1);

      const suggestion = hs.affectedTasks[0];
      expect(suggestion.taskId).toBe("m-2");
      expect(suggestion.suggestedCron).toMatch(/^\d+-59\/15 \* \* \* \*$/);
      expect(isValidCronExpression(suggestion.suggestedCron)).toBe(true);

      // Verify exact cadence preservation (4 runs per hour)
      const parsedSuggested = parseCron5FieldStrict(suggestion.suggestedCron);
      expect(parsedSuggested?.minute.size).toBe(4);
      expect(report.estimatedPeakReductionPct).toBe(50);

      // All hotspots for the same task must share the exact same winning suggestedCron
      for (const otherHs of report.hotspots) {
        for (const t of otherHs.affectedTasks) {
          if (t.taskId === "m-2") {
            expect(t.suggestedCron).toBe(suggestion.suggestedCron);
          }
        }
      }
    });

    it("handles non-staggerable every-minute crons without fabricating cadence-breaking suggestions", () => {
      const tasks: ScheduleTaskInput[] = [
        { id: "f-1", name: "Probe 1", cronExpression: "* * * * *" },
        { id: "f-2", name: "Probe 2", cronExpression: "* * * * *" },
        { id: "f-3", name: "Probe 3", cronExpression: "* * * * *" },
      ];

      const report = buildScheduleHeatmap(tasks, {
        now: FIXED_NOW,
        windowHours: 1,
        displayTimeZone: "UTC",
      });

      expect(report.peakConcurrency).toBe(3);
      expect(report.hotspots.length).toBeGreaterThan(0);
      expect(report.hotspots[0].affectedTasks.length).toBe(3);
      expect(report.hotspots[0].affectedTasks[0].suggestedCron).toBe(
        "* * * * *",
      );
      expect(report.estimatedPeakReductionPct).toBe(0);
    });
  });

  describe("ScheduleAdvisorService — RBAC & parameterized SQL isolation", () => {
    it("allows ADMIN to query global active cron tasks without owner/project restriction", async () => {
      const queryMock = jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: "t-a",
            name: "Admin Task A",
            cronExpression: "0 0 * * *",
            timezone: "UTC",
            executorId: null,
            applicationId: null,
            priority: "normal",
            executeMode: ExecuteMode.SINGLE,
            mutexGroupId: null,
          },
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);

      const service = new ScheduleAdvisorService({
        query: queryMock,
      } as unknown as DataSource);

      const res = await service.getHeatmap(
        { hours: 24 },
        ADMIN_USER,
        FIXED_NOW,
      );

      expect(res.totalScheduledTasks).toBe(1);
      expect(queryMock).toHaveBeenCalledTimes(3);
      const [taskSql, taskParams] = queryMock.mock.calls[0] as [
        string,
        unknown[],
      ];
      expect(taskSql).toContain(`t."status" = $1`);
      expect(taskSql).toContain(`t."triggerType" = $2`);
      expect(taskSql).toContain(`t."deletedAt" IS NULL`);
      expect(taskSql).not.toContain(`"project_members"`);
      expect(taskParams[0]).toBe(TaskStatus.ACTIVE);
      expect(taskParams[1]).toBe(TaskTriggerType.CRON);
    });

    it("restricts non-admin users to owned tasks or authorized project_members tasks via parameterized SQL", async () => {
      const execFilter = "33333333-3333-4333-8333-333333333333";
      const queryMock = jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: "t-u1",
            name: "User Task 1",
            cronExpression: "0 8 * * *",
            timezone: "UTC",
            executorId: execFilter,
            applicationId: "app-1",
            priority: "high",
            executeMode: ExecuteMode.BROADCAST,
            mutexGroupId: "mg-ignored-for-broadcast",
          },
        ])
        .mockResolvedValueOnce([
          {
            id: execFilter,
            appName: "node-exec-1",
            status: "online",
            maxConcurrentTasks: 4,
          },
        ])
        .mockResolvedValueOnce([]);

      const service = new ScheduleAdvisorService({
        query: queryMock,
      } as unknown as DataSource);

      const res = await service.getHeatmap(
        { hours: 12, executorId: execFilter },
        REGULAR_USER,
        FIXED_NOW,
      );

      expect(res.windowHours).toBe(12);
      expect(res.totalScheduledTasks).toBe(1);

      const [taskSql, taskParams] = queryMock.mock.calls[0] as [
        string,
        unknown[],
      ];
      expect(taskSql).toContain(`t."executorId"::text = $3`);
      expect(taskSql).toContain(`t."ownerUserId" = $4`);
      expect(taskSql).toContain(`FROM "project_members" pm`);
      expect(taskSql).toContain(`COALESCE(t."projectId", $5::uuid)`);
      expect(taskParams).toEqual([
        TaskStatus.ACTIVE,
        TaskTriggerType.CRON,
        execFilter,
        REGULAR_USER.id,
        DEFAULT_PROJECT_ID,
        5000,
      ]);

      // Executors query also scoped to executorId
      const [execSql, execParams] = queryMock.mock.calls[1] as [
        string,
        unknown[],
      ];
      expect(execSql).toContain(`WHERE e."id"::text = $1`);
      expect(execParams).toEqual([execFilter]);
    });

    it("treats API Key principals as non-admin and isolates by userId", async () => {
      const queryMock = jest.fn().mockResolvedValueOnce([]);
      const service = new ScheduleAdvisorService({
        query: queryMock,
      } as unknown as DataSource);

      const res = await service.getHeatmap({}, API_KEY_USER, FIXED_NOW);
      expect(res.totalScheduledTasks).toBe(0);
      // Short-circuits secondary executor/mutex lookups when 0 tasks returned
      expect(queryMock).toHaveBeenCalledTimes(1);
      const [taskSql, taskParams] = queryMock.mock.calls[0] as [
        string,
        unknown[],
      ];
      expect(taskSql).toContain(`"project_members"`);
      expect(taskParams).toContain(API_KEY_USER.userId);
    });

    it("throws UnauthorizedException when caller identity is missing", async () => {
      const service = new ScheduleAdvisorService({
        query: jest.fn(),
      } as unknown as DataSource);

      await expect(service.getHeatmap({}, undefined)).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it("degrades gracefully if optional executor or mutex capacity queries fail", async () => {
      const queryMock = jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: "t-1",
            name: "Task 1",
            cronExpression: "0 0 * * *",
            timezone: "UTC",
            executorId: null,
            applicationId: null,
            priority: "normal",
            executeMode: ExecuteMode.SINGLE,
            mutexGroupId: null,
          },
          {
            id: "t-2",
            name: "Task 2",
            cronExpression: "0 0 * * *",
            timezone: "UTC",
            executorId: null,
            applicationId: null,
            priority: "normal",
            executeMode: ExecuteMode.SINGLE,
            mutexGroupId: null,
          },
          {
            id: "t-3",
            name: "Task 3",
            cronExpression: "0 0 * * *",
            timezone: "UTC",
            executorId: null,
            applicationId: null,
            priority: "normal",
            executeMode: ExecuteMode.SINGLE,
            mutexGroupId: null,
          },
        ])
        .mockRejectedValueOnce(new Error("executors timeout"))
        .mockRejectedValueOnce(new Error("mutex_groups timeout"));

      const service = new ScheduleAdvisorService({
        query: queryMock,
      } as unknown as DataSource);

      const res = await service.getHeatmap(
        { hours: 24 },
        ADMIN_USER,
        FIXED_NOW,
      );
      expect(res.totalScheduledTasks).toBe(3);
      expect(res.peakConcurrency).toBe(3);
      expect(res.hotspots).toHaveLength(1);
    });
  });

  describe("ScheduleAdvisorController & ScheduleHeatmapQueryDto", () => {
    it("protects the controller with JwtAuthGuard and delegates getHeatmap", async () => {
      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        ScheduleAdvisorController,
      );
      expect(guards).toContain(JwtAuthGuard);

      const fakeResult = buildScheduleHeatmap([], { now: FIXED_NOW });
      const serviceStub = {
        getHeatmap: jest.fn().mockResolvedValue(fakeResult),
      } as unknown as ScheduleAdvisorService;
      const controller = new ScheduleAdvisorController(serviceStub);

      const query: ScheduleHeatmapQueryDto = { hours: 24 };
      const out = await controller.getHeatmap(query, ADMIN_USER);
      expect(out).toBe(fakeResult);
      expect(serviceStub.getHeatmap).toHaveBeenCalledWith(query, ADMIN_USER);
    });

    it("validates hours (1..48) and executorId UUID shape in ScheduleHeatmapQueryDto", async () => {
      const validDto = plainToInstance(ScheduleHeatmapQueryDto, {
        hours: "24",
        executorId: DEFAULT_PROJECT_ID,
      });
      expect(await validate(validDto)).toHaveLength(0);

      const emptyExecDto = plainToInstance(ScheduleHeatmapQueryDto, {
        hours: "1",
        executorId: "   ",
      });
      expect(await validate(emptyExecDto)).toHaveLength(0);
      expect(emptyExecDto.executorId).toBeUndefined();

      const outOfRangeDto = plainToInstance(ScheduleHeatmapQueryDto, {
        hours: "72",
      });
      expect((await validate(outOfRangeDto)).length).toBeGreaterThan(0);

      const badUuidDto = plainToInstance(ScheduleHeatmapQueryDto, {
        executorId: "not-a-uuid",
      });
      expect((await validate(badUuidDto)).length).toBeGreaterThan(0);
    });
  });
});
