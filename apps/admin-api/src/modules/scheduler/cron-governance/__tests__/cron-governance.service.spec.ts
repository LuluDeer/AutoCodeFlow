import { createHash } from "crypto";
import { BadRequestException, UnauthorizedException } from "@nestjs/common";
import { GUARDS_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { DataSource } from "typeorm";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import {
  ActiveHoursValidationError,
  isWithinActiveHours,
  nextActiveWindowStart,
  parseActiveHoursWindow,
} from "../active-hours.util";
import { CronGovernanceController } from "../cron-governance.controller";
import { CronGovernanceService } from "../cron-governance.service";
import {
  computeDeterministicStaggerMs,
  detectTopOfHourThunderingHerd,
} from "../cron-stagger.util";

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@autocodeflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};

const REGULAR_USER: AuthUser = {
  id: 42,
  username: "alice",
  email: "alice@autocodeflow.local",
  role: UserRole.USER,
  isActive: true,
};

describe("CronGovernance — deterministic stagger, activeHours & fleet clash simulator", () => {
  describe("computeDeterministicStaggerMs (SHA-256 determinism & distribution)", () => {
    it("matches uint32BE(sha256(jobId)) % staggerWindowMs identically across repeated calls", () => {
      const jobId = "task-hourly-billing-001";
      const windowMs = 300_000;
      const expected =
        createHash("sha256").update(jobId).digest().readUInt32BE(0) % windowMs;

      const first = computeDeterministicStaggerMs(jobId, windowMs);
      const second = computeDeterministicStaggerMs(jobId, windowMs);
      const third = computeDeterministicStaggerMs(jobId, windowMs);

      expect(first).toBe(expected);
      expect(second).toBe(first);
      expect(third).toBe(first);
      expect(first).toBeGreaterThanOrEqual(0);
      expect(first).toBeLessThan(windowMs);
    });

    it("returns 0 for disabled or non-positive stagger windows", () => {
      expect(computeDeterministicStaggerMs("job-1", 0)).toBe(0);
      expect(computeDeterministicStaggerMs("job-1", 1)).toBe(0);
      expect(computeDeterministicStaggerMs("job-1", -5000)).toBe(0);
      expect(computeDeterministicStaggerMs("job-1", Number.NaN)).toBe(0);
      expect(
        computeDeterministicStaggerMs("job-1", Number.POSITIVE_INFINITY),
      ).toBe(0);
    });

    it("distributes 500 distinct jobs evenly across 5 one-minute buckets inside a 300000ms window", () => {
      const windowMs = 300_000;
      const buckets = [0, 0, 0, 0, 0];

      for (let i = 0; i < 500; i += 1) {
        const offset = computeDeterministicStaggerMs(
          `fleet-job-${i}`,
          windowMs,
        );
        expect(offset).toBeGreaterThanOrEqual(0);
        expect(offset).toBeLessThan(windowMs);
        const minuteBucket = Math.floor(offset / 60_000);
        buckets[minuteBucket] += 1;
      }

      // Expected mean is 100 per bucket; each bucket should be well-populated without skew.
      for (const count of buckets) {
        expect(count).toBeGreaterThan(60);
        expect(count).toBeLessThan(140);
      }
    });
  });

  describe("activeHours window evaluator (daytime, overnight wrap, 24:00, DST & strict validation)", () => {
    it("evaluates daytime window [09:00, 18:00) in Asia/Shanghai accurately", () => {
      const window = {
        start: "09:00",
        end: "18:00",
        timezone: "Asia/Shanghai",
      };
      // Asia/Shanghai is UTC+8: 01:00Z = 09:00 CST, 10:00Z = 18:00 CST
      expect(
        isWithinActiveHours(new Date("2026-06-01T00:59:00.000Z"), window),
      ).toBe(false);
      expect(
        isWithinActiveHours(new Date("2026-06-01T01:00:00.000Z"), window),
      ).toBe(true);
      expect(
        isWithinActiveHours(new Date("2026-06-01T09:59:59.000Z"), window),
      ).toBe(true);
      expect(
        isWithinActiveHours(new Date("2026-06-01T10:00:00.000Z"), window),
      ).toBe(false);

      // Next window start from 20:00 CST (12:00Z) should be next morning 09:00 CST (01:00Z)
      const next = nextActiveWindowStart(
        new Date("2026-06-01T12:00:00.000Z"),
        window,
      );
      expect(next?.toISOString()).toBe("2026-06-02T01:00:00.000Z");
    });

    it("supports overnight wrap windows (22:00 -> 06:00) across midnight", () => {
      const window = {
        start: "22:00",
        end: "06:00",
        timezone: "UTC",
      };
      expect(parseActiveHoursWindow(window).overnight).toBe(true);

      expect(
        isWithinActiveHours(new Date("2026-06-01T21:59:00.000Z"), window),
      ).toBe(false);
      expect(
        isWithinActiveHours(new Date("2026-06-01T22:00:00.000Z"), window),
      ).toBe(true);
      expect(
        isWithinActiveHours(new Date("2026-06-01T23:59:00.000Z"), window),
      ).toBe(true);
      expect(
        isWithinActiveHours(new Date("2026-06-02T00:00:00.000Z"), window),
      ).toBe(true);
      expect(
        isWithinActiveHours(new Date("2026-06-02T05:59:00.000Z"), window),
      ).toBe(true);
      expect(
        isWithinActiveHours(new Date("2026-06-02T06:00:00.000Z"), window),
      ).toBe(false);
      expect(
        isWithinActiveHours(new Date("2026-06-02T12:00:00.000Z"), window),
      ).toBe(false);

      // From 10:00 UTC -> next active start is same day 22:00 UTC
      expect(
        nextActiveWindowStart(
          new Date("2026-06-02T10:00:00.000Z"),
          window,
        )?.toISOString(),
      ).toBe("2026-06-02T22:00:00.000Z");

      // Already inside overnight window -> returns input timestamp
      expect(
        nextActiveWindowStart(
          new Date("2026-06-02T02:15:00.000Z"),
          window,
        )?.toISOString(),
      ).toBe("2026-06-02T02:15:00.000Z");
    });

    it('allows end "24:00" for full-day and end-of-day windows', () => {
      const fullDay = { start: "00:00", end: "24:00", timezone: "UTC" };
      expect(
        isWithinActiveHours(new Date("2026-06-01T00:00:00.000Z"), fullDay),
      ).toBe(true);
      expect(
        isWithinActiveHours(new Date("2026-06-01T23:59:59.000Z"), fullDay),
      ).toBe(true);

      const evening = { start: "18:00", end: "24:00", timezone: "UTC" };
      expect(
        isWithinActiveHours(new Date("2026-06-01T17:59:00.000Z"), evening),
      ).toBe(false);
      expect(
        isWithinActiveHours(new Date("2026-06-01T23:59:00.000Z"), evening),
      ).toBe(true);
      expect(
        isWithinActiveHours(new Date("2026-06-02T00:00:00.000Z"), evening),
      ).toBe(false);
    });

    it("handles America/New_York DST spring-forward and fall-back transitions safely", () => {
      // 2026 US DST spring-forward: 2026-03-08 02:00 EST (07:00Z) -> 03:00 EDT (07:00Z)
      const businessWindow = {
        start: "09:00",
        end: "17:00",
        timezone: "America/New_York",
      };
      // Before DST (EST = UTC-5): 09:00 EST = 14:00Z
      expect(
        isWithinActiveHours(
          new Date("2026-03-07T13:59:00.000Z"),
          businessWindow,
        ),
      ).toBe(false);
      expect(
        isWithinActiveHours(
          new Date("2026-03-07T14:00:00.000Z"),
          businessWindow,
        ),
      ).toBe(true);
      // After DST (EDT = UTC-4): 09:00 EDT = 13:00Z
      expect(
        isWithinActiveHours(
          new Date("2026-03-09T12:59:00.000Z"),
          businessWindow,
        ),
      ).toBe(false);
      expect(
        isWithinActiveHours(
          new Date("2026-03-09T13:00:00.000Z"),
          businessWindow,
        ),
      ).toBe(true);

      // Spring-forward skipped local wall-clock hour (02:30 never occurs on 2026-03-08)
      const springGapWindow = {
        start: "02:30",
        end: "05:00",
        timezone: "America/New_York",
      };
      const springNext = nextActiveWindowStart(
        new Date("2026-03-08T06:00:00.000Z"), // 01:00 EST
        springGapWindow,
      );
      // 01:59 EST (06:59Z) jumps to 03:00 EDT (07:00Z), which is inside [02:30, 05:00)
      expect(springNext?.toISOString()).toBe("2026-03-08T07:00:00.000Z");

      // Fall-back repeated local hour: 2026-11-01 01:59 EDT (05:59Z) -> 01:00 EST (06:00Z)
      const fallBackWindow = {
        start: "02:00",
        end: "05:00",
        timezone: "America/New_York",
      };
      // 05:30Z = 01:30 EDT; 06:00Z = 01:00 EST (repeated); 07:00Z = 02:00 EST (window starts)
      expect(
        isWithinActiveHours(
          new Date("2026-11-01T06:30:00.000Z"),
          fallBackWindow,
        ),
      ).toBe(false);
      const fallNext = nextActiveWindowStart(
        new Date("2026-11-01T05:30:00.000Z"),
        fallBackWindow,
      );
      expect(fallNext?.toISOString()).toBe("2026-11-01T07:00:00.000Z");
    });

    it("returns null when next active window exceeds maxLookaheadHours", () => {
      const window = { start: "18:00", end: "20:00", timezone: "UTC" };
      const result = nextActiveWindowStart(
        new Date("2026-06-01T08:00:00.000Z"),
        window,
        4,
      );
      expect(result).toBeNull();
    });

    it("strictly rejects invalid IANA timezones, malformed HH:MM, start=24:00, and identical start/end", () => {
      expect(() =>
        parseActiveHoursWindow({
          start: "09:00",
          end: "18:00",
          timezone: "Invalid/Zone",
        }),
      ).toThrow(ActiveHoursValidationError);

      expect(() =>
        parseActiveHoursWindow({
          start: "09:00",
          end: "18:00",
          timezone: "+08:00",
        }),
      ).toThrow(ActiveHoursValidationError);

      expect(() =>
        parseActiveHoursWindow({
          start: "9:00",
          end: "18:00",
          timezone: "UTC",
        }),
      ).toThrow(ActiveHoursValidationError);

      expect(() =>
        parseActiveHoursWindow({
          start: "24:00",
          end: "06:00",
          timezone: "UTC",
        }),
      ).toThrow(ActiveHoursValidationError);

      expect(() =>
        parseActiveHoursWindow({
          start: "09:00",
          end: "24:01",
          timezone: "UTC",
        }),
      ).toThrow(ActiveHoursValidationError);

      expect(() =>
        parseActiveHoursWindow({
          start: "09:00",
          end: "09:00",
          timezone: "UTC",
        }),
      ).toThrow(ActiveHoursValidationError);
    });
  });

  describe("detectTopOfHourThunderingHerd (fleet peak cluster detection & stagger reduction)", () => {
    it("detects minute-0 and minute-30 peak clusters and significantly reduces peak concurrency", () => {
      const jobs = [
        {
          id: "job-top-01",
          name: "Hourly ETL 1",
          cronExpr: "0 * * * *",
          timezone: "UTC",
        },
        {
          id: "job-top-02",
          name: "Hourly ETL 2",
          cronExpr: "0 * * * *",
          timezone: "UTC",
        },
        {
          id: "job-top-03",
          name: "Hourly ETL 3",
          cronExpr: "0 * * * *",
          timezone: "UTC",
        },
        {
          id: "job-top-04",
          name: "Daily 09:00 Billing",
          cronExpr: "0 9 * * *",
          timezone: "UTC",
        },
        {
          id: "job-top-05",
          name: "Daily 09:00 Digest",
          cronExpr: "0 9 * * *",
          timezone: "UTC",
        },
        {
          id: "job-top-06",
          name: "Daily 17:00 CST (=09:00Z)",
          cronExpr: "0 17 * * *",
          timezone: "Asia/Shanghai",
        },
        {
          id: "job-half-01",
          name: "Half-hour Sync 1",
          cronExpr: "0,30 * * * *",
          timezone: "UTC",
        },
        {
          id: "job-half-02",
          name: "Half-hour Sync 2",
          cronExpr: "0,30 * * * *",
          timezone: "UTC",
        },
        {
          id: "job-half-03",
          name: "Minute-30 Audit",
          cronExpr: "30 * * * *",
          timezone: "UTC",
        },
        {
          id: "job-invalid",
          name: "Broken Cron",
          cronExpr: "99 99 * * *",
          timezone: "UTC",
        },
      ];

      const report = detectTopOfHourThunderingHerd(jobs, {
        now: new Date("2026-06-01T00:00:00.000Z"),
        windowHours: 24,
      });

      expect(report.totalJobsScanned).toBe(10);
      expect(report.validCronJobs).toBe(9);
      expect(report.invalidCronJobsSkipped).toBe(1);
      expect(report.topOfHourJobCount).toBe(8);
      expect(report.halfHourJobCount).toBe(3);

      // At 09:00Z: job-top-01..06 (6 jobs, incl. Asia/Shanghai 17:00) + job-half-01..02 (2 jobs) = 8 simultaneous!
      expect(report.peakConcurrencyBefore).toBe(8);
      expect(report.peakConcurrencyAfter).toBeLessThan(
        report.peakConcurrencyBefore,
      );
      expect(report.peakReductionCount).toBe(
        report.peakConcurrencyBefore - report.peakConcurrencyAfter,
      );
      expect(report.peakReductionPercent).toBeGreaterThanOrEqual(50);

      // Both minute-0 (top_of_hour) and minute-30 (half_hour) clusters must be detected
      const topCluster = report.peakClusters.find((c) => c.minute === 0);
      const halfCluster = report.peakClusters.find((c) => c.minute === 30);
      expect(topCluster).toBeDefined();
      expect(topCluster?.category).toBe("top_of_hour");
      expect(topCluster?.peakConcurrent).toBe(8);
      expect(halfCluster).toBeDefined();
      expect(halfCluster?.category).toBe("half_hour");
      expect(halfCluster?.peakConcurrent).toBe(3);

      // Every recommendation must match deterministic SHA-256 stagger formula and respect cadence
      expect(report.recommendations.length).toBeGreaterThanOrEqual(8);
      for (const rec of report.recommendations) {
        expect(rec.recommendedStaggerWindowMs).toBeGreaterThan(0);
        expect(rec.deterministicStaggerMs).toBe(
          computeDeterministicStaggerMs(
            rec.jobId,
            rec.recommendedStaggerWindowMs,
          ),
        );
        if (rec.cronExpr === "0,30 * * * *") {
          // 30-min cadence capped at <= 600,000ms (1/3 of cadence)
          expect(rec.recommendedStaggerWindowMs).toBeLessThanOrEqual(600_000);
        }
      }
    });

    it("returns zero clashes and empty recommendations for empty or single-job fleets", () => {
      const empty = detectTopOfHourThunderingHerd([], {
        now: new Date("2026-06-01T00:00:00.000Z"),
      });
      expect(empty.peakConcurrencyBefore).toBe(0);
      expect(empty.peakConcurrencyAfter).toBe(0);
      expect(empty.peakReductionPercent).toBe(0);
      expect(empty.peakClusters).toEqual([]);
      expect(empty.recommendations).toEqual([]);

      const single = detectTopOfHourThunderingHerd(
        [{ id: "solo", name: "Solo", cronExpr: "0 * * * *", timezone: "UTC" }],
        { now: new Date("2026-06-01T00:00:00.000Z"), windowHours: 24 },
      );
      expect(single.peakConcurrencyBefore).toBe(1);
      expect(single.peakConcurrencyAfter).toBe(1);
      expect(single.peakReductionPercent).toBe(0);
      expect(single.recommendations).toEqual([]);
    });
  });

  describe("CronGovernanceService.simulate", () => {
    const service = new CronGovernanceService();

    it("computes next count fire points with deterministic stagger offset and activeHours skipping", () => {
      const result = service.simulate({
        jobId: "automation-billing-hourly",
        cronExpr: "0 * * * *",
        timezone: "UTC",
        staggerMs: 300_000,
        activeHours: { start: "09:00", end: "12:00", timezone: "UTC" },
        count: 5,
        from: "2026-06-01T06:30:00.000Z",
      });

      const expectedOffset = computeDeterministicStaggerMs(
        "automation-billing-hourly",
        300_000,
      );

      expect(result.staggerWindowMs).toBe(300_000);
      expect(result.staggerOffsetMs).toBe(expectedOffset);
      expect(result.isOvernightWindow).toBe(false);
      expect(result.fromWithinActiveHours).toBe(false);
      expect(result.nextActiveWindowStartAt).toBe("2026-06-01T09:00:00.000Z");
      expect(result.truncated).toBe(false);
      expect(result.fires).toHaveLength(5);

      // 07:00 and 08:00 skipped before 09:00 -> skippedBefore = 2
      expect(result.fires[0].baseFireAt).toBe("2026-06-01T09:00:00.000Z");
      expect(result.fires[0].skippedBefore).toBe(2);
      expect(result.fires[0].staggerOffsetMs).toBe(expectedOffset);
      expect(result.fires[0].effectiveFireAt).toBe(
        new Date(
          Date.parse("2026-06-01T09:00:00.000Z") + expectedOffset,
        ).toISOString(),
      );

      // 10:00 and 11:00 accepted with 0 skips
      expect(result.fires[1].baseFireAt).toBe("2026-06-01T10:00:00.000Z");
      expect(result.fires[1].skippedBefore).toBe(0);
      expect(result.fires[2].baseFireAt).toBe("2026-06-01T11:00:00.000Z");
      expect(result.fires[2].skippedBefore).toBe(0);

      // 12:00..23:00 (12) + 00:00..08:00 (9) = 21 hours skipped before next day 09:00
      expect(result.fires[3].baseFireAt).toBe("2026-06-02T09:00:00.000Z");
      expect(result.fires[3].skippedBefore).toBe(21);
      expect(result.totalSkippedByActiveHours).toBe(23);
    });

    it("supports overnight activeHours wrap during simulation", () => {
      const result = service.simulate({
        jobId: "nightly-maintenance",
        cronExpr: "0 * * * *",
        activeHours: { start: "22:00", end: "02:00", timezone: "UTC" },
        count: 4,
        from: "2026-06-01T20:30:00.000Z",
      });

      expect(result.timezone).toBe("UTC");
      expect(result.isOvernightWindow).toBe(true);
      expect(result.fromWithinActiveHours).toBe(false);
      expect(result.nextActiveWindowStartAt).toBe("2026-06-01T22:00:00.000Z");
      expect(result.fires.map((f) => f.baseFireAt)).toEqual([
        "2026-06-01T22:00:00.000Z",
        "2026-06-01T23:00:00.000Z",
        "2026-06-02T00:00:00.000Z",
        "2026-06-02T01:00:00.000Z",
      ]);
      // Only 21:00 skipped
      expect(result.totalSkippedByActiveHours).toBe(1);
    });

    it("throws BadRequestException (400) for invalid timezone, HH:MM, cronExpr, or out-of-range parameters", () => {
      expect(() =>
        service.simulate({
          jobId: "j1",
          cronExpr: "0 * * * *",
          timezone: "Mars/Olympus",
        }),
      ).toThrow(BadRequestException);

      expect(() =>
        service.simulate({
          jobId: "j1",
          cronExpr: "0 * * * *",
          activeHours: {
            start: "09:00",
            end: "18:00",
            timezone: "Not/ATimezone",
          },
        }),
      ).toThrow(BadRequestException);

      expect(() =>
        service.simulate({
          jobId: "j1",
          cronExpr: "0 * * * *",
          activeHours: {
            start: "25:00",
            end: "18:00",
            timezone: "UTC",
          },
        }),
      ).toThrow(BadRequestException);

      expect(() =>
        service.simulate({
          jobId: "j1",
          cronExpr: "invalid cron",
        }),
      ).toThrow(BadRequestException);

      expect(() =>
        service.simulate({
          jobId: "j1",
          cronExpr: "0 * * * *",
          staggerMs: 4_000_000,
        }),
      ).toThrow(BadRequestException);

      expect(() =>
        service.simulate({
          jobId: "j1",
          cronExpr: "0 * * * *",
          count: 25,
        }),
      ).toThrow(BadRequestException);
    });

    it("truncates safely when cron and activeHours never intersect", () => {
      const result = service.simulate({
        jobId: "impossible-match",
        cronExpr: "0 3 * * *",
        timezone: "UTC",
        activeHours: { start: "09:00", end: "18:00", timezone: "UTC" },
        count: 3,
        from: "2026-06-01T00:00:00.000Z",
      });

      expect(result.truncated).toBe(true);
      expect(result.fires).toEqual([]);
      expect(result.totalSkippedByActiveHours).toBeGreaterThan(300);
    });
  });

  describe("CronGovernanceService.getFleetClashes (parameterized SQL & fail-open missing tables)", () => {
    it("scans both tasks & personal_automations with parameterized SQL and computes fleet peak reduction", async () => {
      const queryMock = jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: "task-1",
            name: "Task A",
            cronExpression: "0 * * * *",
            timezone: "UTC",
          },
          {
            id: "task-2",
            name: "Task B",
            cronExpression: "0 * * * *",
            timezone: "UTC",
          },
          {
            id: "task-3",
            name: "Task C",
            cronExpression: "0 * * * *",
            timezone: "UTC",
          },
        ])
        .mockResolvedValueOnce([
          {
            id: "pa-1",
            name: "Personal Auto 1",
            cronExpression: "0 * * * *",
            timezone: null,
          },
          {
            id: "pa-2",
            name: "Personal Auto 2",
            cronExpression: "0 * * * *",
            timezone: "UTC",
          },
        ]);

      const mockDataSource = { query: queryMock } as unknown as DataSource;
      const service = new CronGovernanceService(mockDataSource);

      const report = await service.getFleetClashes(
        ADMIN_USER,
        { windowHours: 24 },
        new Date("2026-06-01T00:00:00.000Z"),
      );

      expect(queryMock).toHaveBeenCalledTimes(2);
      // Verify parameterized SQL ($1, $2, $3) on both queries
      expect(queryMock.mock.calls[0][0]).toContain('FROM "tasks"');
      expect(queryMock.mock.calls[0][1]).toEqual(["active", "cron", 5000]);
      expect(queryMock.mock.calls[1][0]).toContain(
        'FROM "personal_automations"',
      );
      expect(queryMock.mock.calls[1][1]).toEqual([true, "schedule", 5000]);

      expect(report.sourcesScanned).toEqual({
        tasks: 3,
        personalAutomations: 2,
        degradedSources: [],
      });
      expect(report.peakConcurrencyBefore).toBe(5);
      expect(report.peakConcurrencyAfter).toBeLessThan(5);
      expect(report.peakReductionPercent).toBeGreaterThan(0);
      expect(report.recommendations).toHaveLength(5);
    });

    it("scopes non-admin user queries by ownerUserId/project_members and personal_automations.ownerUserId", async () => {
      const queryMock = jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      const mockDataSource = { query: queryMock } as unknown as DataSource;
      const service = new CronGovernanceService(mockDataSource);

      await service.getFleetClashes(REGULAR_USER, { windowHours: 24 });

      expect(queryMock).toHaveBeenCalledTimes(2);
      expect(queryMock.mock.calls[0][0]).toContain('t."ownerUserId" = $3');
      expect(queryMock.mock.calls[0][1]).toContain(42);
      expect(queryMock.mock.calls[1][0]).toContain('pa."ownerUserId" = $3');
      expect(queryMock.mock.calls[1][1]).toEqual([
        true,
        "schedule",
        "42",
        5000,
      ]);
    });

    it("fails open to empty when personal_automations or tasks tables are missing (SQLSTATE 42P01)", async () => {
      const missingTableErr = Object.assign(
        new Error('relation "personal_automations" does not exist'),
        { code: "42P01" },
      );
      const queryMock = jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: "task-a",
            name: "Task A",
            cronExpression: "0 * * * *",
            timezone: "UTC",
          },
          {
            id: "task-b",
            name: "Task B",
            cronExpression: "0 * * * *",
            timezone: "UTC",
          },
        ])
        .mockRejectedValueOnce(missingTableErr);

      const mockDataSource = { query: queryMock } as unknown as DataSource;
      const service = new CronGovernanceService(mockDataSource);

      const report = await service.getFleetClashes(
        ADMIN_USER,
        { windowHours: 24 },
        new Date("2026-06-01T00:00:00.000Z"),
      );

      expect(report.sourcesScanned).toEqual({
        tasks: 2,
        personalAutomations: 0,
        degradedSources: ["personal_automations"],
      });
      expect(report.peakConcurrencyBefore).toBe(2);
      expect(report.peakConcurrencyAfter).toBe(1);
      expect(report.peakReductionPercent).toBe(50);
    });

    it("fails open cleanly when DataSource is absent or both tables are missing", async () => {
      const noDsService = new CronGovernanceService(undefined);
      const report = await noDsService.getFleetClashes(ADMIN_USER);

      expect(report.totalJobsScanned).toBe(0);
      expect(report.peakConcurrencyBefore).toBe(0);
      expect(report.sourcesScanned.degradedSources).toEqual([
        "tasks",
        "personal_automations",
      ]);
    });

    it("rejects unauthenticated callers with UnauthorizedException", async () => {
      const service = new CronGovernanceService(undefined);
      await expect(service.getFleetClashes(undefined)).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe("CronGovernanceController authz & routing metadata", () => {
    it("declares @Controller('scheduler/cron-governance'), JwtAuthGuard, @Roles(ADMIN, USER), and NO @WriteGuard", () => {
      expect(Reflect.getMetadata(PATH_METADATA, CronGovernanceController)).toBe(
        "scheduler/cron-governance",
      );

      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        CronGovernanceController,
      ) as unknown[];
      expect(guards).toContain(JwtAuthGuard);

      const roles = Reflect.getMetadata(
        ROLES_KEY,
        CronGovernanceController,
      ) as UserRole[];
      expect(roles).toEqual([UserRole.ADMIN, UserRole.USER]);

      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, CronGovernanceController),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(
          WRITE_GUARD_KEY,
          CronGovernanceController.prototype.simulate,
        ),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(
          WRITE_GUARD_KEY,
          CronGovernanceController.prototype.getFleetClashes,
        ),
      ).toBeUndefined();
    });
  });
});
