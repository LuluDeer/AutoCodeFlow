import { UnauthorizedException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { DataSource } from "typeorm";
import type {
  ApiKeyUser,
  AuthUser,
} from "../../../../common/interfaces/auth-user.interface";
import { DEFAULT_PROJECT_ID } from "../../../project/project.entity";
import { UserRole } from "../../../users/entities/user.entity";
import {
  ExecutionFailureReason,
  ExecutionStatus,
} from "../../entities/task-execution.entity";
import { TaskStatus } from "../../entities/task.entity";
import {
  ExecutorReliabilityBreakdownDto,
  TaskFlakinessQueryDto,
} from "../dto/task-reliability.dto";
import { TaskReliabilityController } from "../task-reliability.controller";
import {
  MAX_ANALYZED_TASKS,
  MAX_EXECUTOR_BREAKDOWN_ROWS,
  MAX_SCANNED_EXECUTIONS,
  TaskReliabilityService,
} from "../task-reliability.service";
import {
  ExecutorReliabilityAggregateInput,
  TaskReliabilityAggregateInput,
  buildTaskFlakinessReport,
  classifyFlakinessGrade,
  computeFlakinessScore,
  computeOutcomeTransitions,
  detectExecutorSkew,
  generateTuningSuggestions,
} from "../task-reliability.util";

const EXEC_A_UUID = "11111111-1111-4111-8111-111111111111";
const EXEC_B_UUID = "22222222-2222-4222-8222-222222222222";
const TASK_1_UUID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TASK_2_UUID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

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
  keyPrefix: "acf_test",
  apiKeyId: 9,
  scope: "readonly",
};

function makeBreakdown(
  overrides: Partial<ExecutorReliabilityBreakdownDto>,
): ExecutorReliabilityBreakdownDto {
  return {
    executorKey: EXEC_A_UUID,
    executorId: EXEC_A_UUID,
    executorAddress: "10.0.0.1:8002",
    executorName: "worker-a",
    totalRuns: 10,
    successCount: 10,
    failedCount: 0,
    timeoutCount: 0,
    failureRate: 0,
    timeoutRate: 0,
    avgDurationMs: 1200,
    ...overrides,
  };
}

function makeTaskAggregate(
  overrides: Partial<TaskReliabilityAggregateInput> = {},
): TaskReliabilityAggregateInput {
  return {
    taskId: TASK_1_UUID,
    taskName: "nightly-sync",
    taskStatus: TaskStatus.ACTIVE,
    triggerType: "cron",
    timeoutSec: 60,
    maxRetry: 1,
    retryDelaySec: 0,
    timeoutAction: null,
    pinnedExecutorId: null,
    totalRuns: 10,
    successCount: 10,
    failedCount: 0,
    timeoutCount: 0,
    transitionCount: 9,
    flipCount: 0,
    retryUsedRuns: 0,
    avgDurationMs: 2500,
    p95DurationMs: 4000,
    maxDurationMs: 5000,
    lastOutcome: "success",
    lastExecutionAt: "2026-12-26T10:00:00.000Z",
    ...overrides,
  };
}

describe("INNOV-15 Task Reliability Engine", () => {
  describe("task-reliability.util pure algorithms", () => {
    it("computes chronological success↔failed flip rate and ignores non-terminal/manual-stop statuses", () => {
      const alternating = computeOutcomeTransitions([
        "success",
        "pending",
        "failed",
        "cancelled",
        "success",
        "timeout",
        "killed",
        "success",
      ]);

      expect(alternating).toEqual({
        totalRuns: 5,
        successCount: 3,
        failedCount: 2,
        timeoutCount: 1,
        transitionCount: 4,
        flipCount: 4,
        flipRate: 1,
      });

      const steadyPass = computeOutcomeTransitions([
        "success",
        "success",
        "success",
      ]);
      expect(steadyPass.flipCount).toBe(0);
      expect(steadyPass.flipRate).toBe(0);

      const steadyFail = computeOutcomeTransitions([
        "failed",
        "timeout",
        "failed",
      ]);
      expect(steadyFail.flipCount).toBe(0);
      expect(steadyFail.flipRate).toBe(0);
      expect(steadyFail.timeoutCount).toBe(1);
    });

    it("scores flakiness strictly within 0..100 with sample-size damping", () => {
      const healthyScore = computeFlakinessScore({
        totalRuns: 20,
        failureRate: 0,
        timeoutRate: 0,
        flipRate: 0,
        executorSkew: null,
      });
      expect(healthyScore).toBe(0);
      expect(classifyFlakinessGrade(healthyScore)).toBe("healthy");

      // Single transient blip out of 20 runs stays healthy
      const singleBlip = computeFlakinessScore({
        totalRuns: 20,
        failureRate: 0.05,
        timeoutRate: 0,
        flipRate: 2 / 19,
        executorSkew: null,
      });
      expect(singleBlip).toBeLessThan(20);
      expect(classifyFlakinessGrade(singleBlip)).toBe("healthy");

      // Classic oscillating flaky task reaches critical
      const criticalFlaky = computeFlakinessScore({
        totalRuns: 12,
        failureRate: 0.5,
        timeoutRate: 0.25,
        flipRate: 1,
        executorSkew: null,
      });
      expect(criticalFlaky).toBeGreaterThanOrEqual(70);
      expect(criticalFlaky).toBeLessThanOrEqual(100);
      expect(classifyFlakinessGrade(criticalFlaky)).toBe("critical");

      // Low sample size (2 runs) is damped below full-confidence 12 runs
      const lowSample = computeFlakinessScore({
        totalRuns: 2,
        failureRate: 0.5,
        timeoutRate: 0,
        flipRate: 1,
        executorSkew: null,
      });
      const fullSample = computeFlakinessScore({
        totalRuns: 12,
        failureRate: 0.5,
        timeoutRate: 0,
        flipRate: 1,
        executorSkew: null,
      });
      expect(lowSample).toBeLessThan(fullSample);
    });

    it("detects executor skew when executor A fails ≥60% and executor B fails ≤15% (with ≥3 runs each)", () => {
      const skew = detectExecutorSkew([
        makeBreakdown({
          executorKey: EXEC_A_UUID,
          executorId: EXEC_A_UUID,
          executorName: "gpu-node-a",
          totalRuns: 10,
          successCount: 2,
          failedCount: 8,
          failureRate: 0.8,
        }),
        makeBreakdown({
          executorKey: EXEC_B_UUID,
          executorId: EXEC_B_UUID,
          executorName: "gpu-node-b",
          totalRuns: 10,
          successCount: 9,
          failedCount: 1,
          failureRate: 0.1,
        }),
      ]);

      expect(skew).not.toBeNull();
      expect(skew?.detected).toBe(true);
      expect(skew?.severity).toBe("high");
      expect(skew?.suspectExecutor.executorName).toBe("gpu-node-a");
      expect(skew?.healthyExecutor.executorName).toBe("gpu-node-b");
      expect(skew?.failureRateDelta).toBeCloseTo(0.7, 4);
      expect(skew?.summaryZh).toContain("gpu-node-a");
      expect(skew?.summaryEn).toContain("gpu-node-b");

      // Exact boundary: 60% vs 15%
      const boundarySkew = detectExecutorSkew([
        makeBreakdown({
          executorKey: EXEC_A_UUID,
          executorId: EXEC_A_UUID,
          totalRuns: 5,
          successCount: 2,
          failedCount: 3,
          failureRate: 0.6,
        }),
        makeBreakdown({
          executorKey: EXEC_B_UUID,
          executorId: EXEC_B_UUID,
          totalRuns: 20,
          successCount: 17,
          failedCount: 3,
          failureRate: 0.15,
        }),
      ]);
      expect(boundarySkew?.detected).toBe(true);
      expect(boundarySkew?.severity).toBe("medium");

      // Below suspect threshold (55% vs 10%) -> no skew
      expect(
        detectExecutorSkew([
          makeBreakdown({
            executorKey: EXEC_A_UUID,
            totalRuns: 20,
            failedCount: 11,
            successCount: 9,
            failureRate: 0.55,
          }),
          makeBreakdown({
            executorKey: EXEC_B_UUID,
            totalRuns: 20,
            failedCount: 2,
            successCount: 18,
            failureRate: 0.1,
          }),
        ]),
      ).toBeNull();

      // Above healthy threshold (80% vs 20%) -> no skew
      expect(
        detectExecutorSkew([
          makeBreakdown({
            executorKey: EXEC_A_UUID,
            totalRuns: 10,
            failedCount: 8,
            successCount: 2,
            failureRate: 0.8,
          }),
          makeBreakdown({
            executorKey: EXEC_B_UUID,
            totalRuns: 10,
            failedCount: 2,
            successCount: 8,
            failureRate: 0.2,
          }),
        ]),
      ).toBeNull();

      // Insufficient samples (< 3 runs) -> no skew
      expect(
        detectExecutorSkew([
          makeBreakdown({
            executorKey: EXEC_A_UUID,
            totalRuns: 2,
            failedCount: 2,
            successCount: 0,
            failureRate: 1,
          }),
          makeBreakdown({
            executorKey: EXEC_B_UUID,
            totalRuns: 2,
            failedCount: 0,
            successCount: 2,
            failureRate: 0,
          }),
        ]),
      ).toBeNull();
    });

    it("generates actionable retry, backoff, timeout, and executor pinning tuning suggestions", () => {
      const skew = detectExecutorSkew([
        makeBreakdown({
          executorKey: EXEC_A_UUID,
          executorId: EXEC_A_UUID,
          executorName: "worker-a",
          totalRuns: 10,
          successCount: 2,
          failedCount: 8,
          failureRate: 0.8,
        }),
        makeBreakdown({
          executorKey: EXEC_B_UUID,
          executorId: EXEC_B_UUID,
          executorName: "worker-b",
          totalRuns: 10,
          successCount: 10,
          failedCount: 0,
          failureRate: 0,
        }),
      ]);

      const suggestions = generateTuningSuggestions({
        totalRuns: 12,
        failedCount: 6,
        timeoutCount: 4,
        failureRate: 0.5,
        timeoutRate: 0.3333,
        flipCount: 8,
        transitionCount: 11,
        flipRate: 0.7273,
        retryUsedRuns: 3,
        avgDurationMs: 42_000,
        p95DurationMs: 59_000,
        maxDurationMs: 60_500,
        currentConfig: {
          timeout: 60,
          maxRetry: 0,
          retryDelay: 0,
          timeoutAction: "kill",
          pinnedExecutorId: null,
        },
        executorSkew: skew,
      });

      const byType = new Map(suggestions.map((s) => [s.type, s]));

      expect(byType.get("executor_pinning")?.recommendedValues.executorId).toBe(
        EXEC_B_UUID,
      );
      expect(byType.get("timeout")?.recommendedValues.timeout).toBeGreaterThan(
        60,
      );
      expect(byType.get("timeout")?.recommendedValues.timeoutAction).toBe(
        "kill_retry",
      );
      expect(byType.get("retry_policy")?.recommendedValues.maxRetry).toBe(3);
      expect(
        byType.get("retry_backoff")?.recommendedValues.retryDelay,
      ).toBeGreaterThanOrEqual(30);
    });

    it("recommends lowering maxRetry for deterministic persistent failures (fail-fast)", () => {
      const suggestions = generateTuningSuggestions({
        totalRuns: 8,
        failedCount: 8,
        timeoutCount: 0,
        failureRate: 1,
        timeoutRate: 0,
        flipCount: 0,
        transitionCount: 7,
        flipRate: 0,
        retryUsedRuns: 8,
        avgDurationMs: 900,
        p95DurationMs: 1100,
        maxDurationMs: 1200,
        currentConfig: {
          timeout: 120,
          maxRetry: 5,
          retryDelay: 10,
          timeoutAction: null,
          pinnedExecutorId: null,
        },
        executorSkew: null,
      });

      expect(suggestions).toHaveLength(1);
      expect(suggestions[0].type).toBe("retry_policy");
      expect(suggestions[0].currentValues.maxRetry).toBe(5);
      expect(suggestions[0].recommendedValues.maxRetry).toBe(1);
    });

    it("sorts report items by flakinessScore DESC and enforces limit while summarizing all analyzed tasks", () => {
      const flakyTask = makeTaskAggregate({
        taskId: TASK_1_UUID,
        taskName: "flaky-etl",
        totalRuns: 10,
        successCount: 5,
        failedCount: 5,
        timeoutCount: 3,
        transitionCount: 9,
        flipCount: 9,
      });
      const healthyTask = makeTaskAggregate({
        taskId: TASK_2_UUID,
        taskName: "stable-report",
        totalRuns: 10,
        successCount: 10,
        failedCount: 0,
        timeoutCount: 0,
        transitionCount: 9,
        flipCount: 0,
      });

      const executorsByTask = new Map<
        string,
        ExecutorReliabilityAggregateInput[]
      >([
        [
          TASK_1_UUID,
          [
            {
              taskId: TASK_1_UUID,
              executorKey: EXEC_A_UUID,
              executorId: EXEC_A_UUID,
              executorAddress: "10.0.0.1:8002",
              executorName: "worker-a",
              totalRuns: 5,
              successCount: 1,
              failedCount: 4,
              timeoutCount: 2,
              avgDurationMs: 55_000,
            },
            {
              taskId: TASK_1_UUID,
              executorKey: EXEC_B_UUID,
              executorId: EXEC_B_UUID,
              executorAddress: "10.0.0.2:8002",
              executorName: "worker-b",
              totalRuns: 5,
              successCount: 5,
              failedCount: 0,
              timeoutCount: 0,
              avgDurationMs: 4_000,
            },
          ],
        ],
      ]);

      const report = buildTaskFlakinessReport(
        [healthyTask, flakyTask],
        executorsByTask,
        {
          now: new Date("2026-12-26T12:00:00.000Z"),
          windowDays: 14,
          limit: 1,
          truncated: false,
        },
      );

      expect(report.summary.analyzedTaskCount).toBe(2);
      expect(report.summary.returnedTaskCount).toBe(1);
      expect(report.summary.flakyTaskCount).toBe(1);
      expect(report.summary.executorSkewTaskCount).toBe(1);
      expect(report.summary.highTimeoutTaskCount).toBe(1);
      expect(report.items).toHaveLength(1);
      expect(report.items[0].taskId).toBe(TASK_1_UUID);
      expect(report.items[0].executorSkew?.detected).toBe(true);
      expect(report.items[0].diagnosisCodes).toEqual(
        expect.arrayContaining([
          "high_state_flip",
          "high_timeout_rate",
          "executor_skew",
        ]),
      );
    });
  });

  describe("TaskReliabilityService SQL scoping & fail-open behavior", () => {
    function createMockDataSource(impl: jest.Mock): {
      dataSource: DataSource;
      query: jest.Mock;
    } {
      return {
        dataSource: { query: impl } as unknown as DataSource,
        query: impl,
      };
    }

    it("rejects unauthenticated requests with UnauthorizedException", async () => {
      const { dataSource, query } = createMockDataSource(jest.fn());
      const service = new TaskReliabilityService(dataSource);

      await expect(service.getFlakinessReport({}, undefined)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(query).not.toHaveBeenCalled();
    });

    it("runs bounded synthetic=false parameterized SQL without owner filter for ADMIN", async () => {
      const queryMock = jest
        .fn()
        .mockResolvedValueOnce([
          {
            taskId: TASK_1_UUID,
            taskName: "sync-orders",
            taskStatus: TaskStatus.ACTIVE,
            triggerType: "cron",
            timeoutSec: 60,
            maxRetry: 1,
            retryDelaySec: 0,
            timeoutAction: null,
            pinnedExecutorId: null,
            totalRuns: 10,
            successCount: 6,
            failedCount: 4,
            timeoutCount: 2,
            transitionCount: 9,
            flipCount: 7,
            retryUsedRuns: 3,
            avgDurationMs: 12_000,
            p95DurationMs: 58_000,
            maxDurationMs: 60_000,
            lastOutcome: "timeout",
            lastExecutionAt: new Date("2026-12-26T11:30:00.000Z"),
            scannedRowCount: 10,
          },
        ])
        .mockResolvedValueOnce([
          {
            taskId: TASK_1_UUID,
            executorKey: EXEC_A_UUID,
            executorId: EXEC_A_UUID,
            executorAddress: "10.0.0.1:8002",
            executorName: "worker-a",
            totalRuns: 5,
            successCount: 1,
            failedCount: 4,
            timeoutCount: 2,
            avgDurationMs: 40_000,
          },
          {
            taskId: TASK_1_UUID,
            executorKey: EXEC_B_UUID,
            executorId: EXEC_B_UUID,
            executorAddress: "10.0.0.2:8002",
            executorName: "worker-b",
            totalRuns: 5,
            successCount: 5,
            failedCount: 0,
            timeoutCount: 0,
            avgDurationMs: 3_000,
          },
        ]);

      const { dataSource } = createMockDataSource(queryMock);
      const service = new TaskReliabilityService(dataSource);
      const now = new Date("2026-12-26T12:00:00.000Z");

      const report = await service.getFlakinessReport(
        { days: 14, limit: 20 },
        ADMIN_USER,
        now,
      );

      expect(queryMock).toHaveBeenCalledTimes(2);

      const [firstSql, firstParams] = queryMock.mock.calls[0] as [
        string,
        unknown[],
      ];
      expect(firstSql).toContain(`e."synthetic" = false`);
      expect(firstSql).toContain(`t."deletedAt" IS NULL`);
      expect(firstSql).toContain(`LIMIT $7`);
      expect(firstSql).toContain(`LIMIT $8`);
      expect(firstSql).not.toContain(`ownerUserId`);
      expect(firstSql).not.toContain(`project_members`);
      expect(firstParams[1]).toBe(ExecutionStatus.SUCCESS);
      expect(firstParams[2]).toBe(ExecutionStatus.FAILED);
      expect(firstParams[3]).toBe(ExecutionStatus.TIMEOUT);
      expect(firstParams[4]).toBe(ExecutionFailureReason.TIMEOUT);
      expect(firstParams[5]).toBe(TaskStatus.DELETED);
      expect(firstParams[6]).toBe(MAX_SCANNED_EXECUTIONS);
      expect(firstParams[7]).toBe(MAX_ANALYZED_TASKS);

      const [secondSql, secondParams] = queryMock.mock.calls[1] as [
        string,
        unknown[],
      ];
      expect(secondSql).toContain(`e."synthetic" = false`);
      expect(secondSql).toContain(`LIMIT $7`);
      expect(secondSql).toContain(`LIMIT $8`);
      expect(secondParams[5]).toEqual([TASK_1_UUID]);
      expect(secondParams[6]).toBe(MAX_SCANNED_EXECUTIONS);
      expect(secondParams[7]).toBe(MAX_EXECUTOR_BREAKDOWN_ROWS);

      expect(report.windowDays).toBe(14);
      expect(report.limit).toBe(20);
      expect(report.items).toHaveLength(1);
      expect(report.items[0].executorSkew?.detected).toBe(true);
      expect(report.items[0].suggestions.length).toBeGreaterThanOrEqual(3);
    });

    it("enforces ownerUserId and project_members scope for regular users and API-Key actors", async () => {
      const queryMock = jest.fn().mockResolvedValue([]);
      const { dataSource } = createMockDataSource(queryMock);
      const service = new TaskReliabilityService(dataSource);

      // Regular JWT user
      const userReport = await service.getFlakinessReport({}, REGULAR_USER);
      expect(userReport.items).toEqual([]);
      // Short-circuits query 2 when query 1 is empty
      expect(queryMock).toHaveBeenCalledTimes(1);

      const [userSql, userParams] = queryMock.mock.calls[0] as [
        string,
        unknown[],
      ];
      expect(userSql).toContain(`t."ownerUserId" = $7`);
      expect(userSql).toContain(`FROM "project_members" pm`);
      expect(userParams[6]).toBe(REGULAR_USER.id);
      expect(userParams[7]).toBe(DEFAULT_PROJECT_ID);

      // API Key user (never gets ADMIN bypass)
      await service.getFlakinessReport({}, API_KEY_USER);
      const [keySql, keyParams] = queryMock.mock.calls[1] as [
        string,
        unknown[],
      ];
      expect(keySql).toContain(`t."ownerUserId" = $7`);
      expect(keyParams[6]).toBe(API_KEY_USER.userId);
      expect(keyParams[7]).toBe(DEFAULT_PROJECT_ID);
    });

    it("marks truncated=true when scan hits cap and fails open if executor breakdown query errors", async () => {
      const queryMock = jest
        .fn()
        .mockResolvedValueOnce([
          {
            taskId: TASK_1_UUID,
            taskName: "heavy-task",
            taskStatus: TaskStatus.ACTIVE,
            triggerType: "cron",
            timeoutSec: 30,
            maxRetry: 2,
            retryDelaySec: 5,
            timeoutAction: null,
            pinnedExecutorId: null,
            totalRuns: 20,
            successCount: 10,
            failedCount: 10,
            timeoutCount: 0,
            transitionCount: 19,
            flipCount: 14,
            retryUsedRuns: 4,
            avgDurationMs: 2_000,
            p95DurationMs: 3_500,
            maxDurationMs: 4_000,
            lastOutcome: "failed",
            lastExecutionAt: "2026-12-26T11:00:00.000Z",
            scannedRowCount: MAX_SCANNED_EXECUTIONS,
          },
        ])
        .mockRejectedValueOnce(new Error("executors relation unavailable"));

      const { dataSource } = createMockDataSource(queryMock);
      const service = new TaskReliabilityService(dataSource);

      const report = await service.getFlakinessReport({}, ADMIN_USER);
      expect(report.summary.truncated).toBe(true);
      expect(report.items).toHaveLength(1);
      expect(report.items[0].executorBreakdown).toEqual([]);
      expect(report.items[0].executorSkew).toBeNull();
      expect(report.items[0].flakinessScore).toBeGreaterThan(40);
    });
  });

  describe("TaskReliabilityController & Query DTO validation", () => {
    it("delegates query and authenticated user to TaskReliabilityService", async () => {
      const stubReport = buildTaskFlakinessReport([], new Map(), {
        windowDays: 7,
        limit: 10,
      });
      const serviceMock = {
        getFlakinessReport: jest.fn().mockResolvedValue(stubReport),
      } as unknown as TaskReliabilityService;

      const controller = new TaskReliabilityController(serviceMock);
      const result = await controller.getFlakinessReport(
        { days: 7, limit: 10 },
        REGULAR_USER,
      );

      expect(result).toBe(stubReport);
      expect(serviceMock.getFlakinessReport).toHaveBeenCalledWith(
        { days: 7, limit: 10 },
        REGULAR_USER,
      );
    });

    it("validates days (1..90) and limit (1..100) query bounds", async () => {
      const valid = plainToInstance(TaskFlakinessQueryDto, {
        days: "14",
        limit: "20",
      });
      expect(await validate(valid)).toHaveLength(0);
      expect(valid.days).toBe(14);
      expect(valid.limit).toBe(20);

      const invalid = plainToInstance(TaskFlakinessQueryDto, {
        days: "0",
        limit: "101",
      });
      const errors = await validate(invalid);
      expect(errors.map((e) => e.property).sort()).toEqual(["days", "limit"]);
    });
  });
});
