import "reflect-metadata";
import {
  Controller,
  Get,
  Module,
  NotFoundException,
  Param,
  ValidationPipe,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import request from "supertest";
import type { Repository } from "typeorm";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type {
  ApiKeyUser,
  AuthUser,
} from "../../../../common/interfaces/auth-user.interface";
import { ParseUuidShapePipe } from "../../../../common/pipes/parse-uuid-shape.pipe";
import type {
  ProjectAccessService,
  ProjectRoleResolution,
} from "../../../project/project-access.service";
import { UserRole } from "../../../users/entities/user.entity";
import type { Task } from "../../entities/task.entity";
import {
  ExecutionStatus,
  type TaskExecution,
} from "../../entities/task-execution.entity";
import type { TaskService } from "../../task.service";
import { CompareExecutionsQueryDto } from "../dto/execution-diff.dto";
import { ExecutionDiffController } from "../execution-diff.controller";
import { ExecutionDiffService } from "../execution-diff.service";
import {
  buildExecutionDeltas,
  buildExecutionSummary,
  buildSummaryBullets,
  computeLogDiff,
  diffParams,
  isSensitiveParamKey,
  normalizeLogLine,
} from "../execution-diff.util";

const TASK_A_ID = "11111111-1111-4111-8111-111111111111";
const TASK_B_ID = "22222222-2222-4222-8222-222222222222";
const PROJ_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJ_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EXEC_BASE_ID = "33333333-3333-4333-8333-333333333333";
const EXEC_TARGET_ID = "44444444-4444-4444-8444-444444444444";
const EXEC_OTHER_ID = "55555555-5555-4555-8555-555555555555";
const EXECUTOR_1_ID = "66666666-6666-4666-8666-666666666666";
const EXECUTOR_2_ID = "77777777-7777-4777-8777-777777777777";

function makeExec(overrides: Partial<TaskExecution> = {}): TaskExecution {
  const createdAt = overrides.createdAt ?? new Date("2026-12-26T08:00:00.000Z");
  return {
    id: EXEC_BASE_ID,
    taskId: TASK_A_ID,
    taskName: "nightly-etl-sync",
    status: ExecutionStatus.SUCCESS,
    synthetic: false,
    task: null,
    executorAddress: "http://exec-1:8001",
    executorId: EXECUTOR_1_ID,
    logs: "",
    logStorage: "db",
    logObjectKey: null,
    result: {},
    params: {},
    startTime: new Date(createdAt.getTime() + 100),
    endTime: new Date(createdAt.getTime() + 1100),
    duration: 1000,
    retryCount: 0,
    attemptSeq: 1,
    executeMode: null,
    isBroadcast: false,
    broadcastTargetIds: null,
    retryKind: null,
    retryUserCount: null,
    errorMessage: "",
    failureReason: null,
    exitCode: 0,
    aiAnalysis: "",
    artifacts: null,
    triggerType: "cron",
    triggerSource: null,
    triggerContext: null,
    correlationId: null,
    parentExecutionId: null,
    taskVersion: "v1.0.0",
    traceId: null,
    agentSessionId: null,
    resolvedPackageUrl: null,
    resolvedPackageVersion: null,
    createdAt,
    depsFiredAt: null,
    mutexGroupId: null,
    version: 1,
    ...overrides,
  } as TaskExecution;
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: TASK_A_ID,
    name: "nightly-etl-sync",
    ownerUserId: 10,
    projectId: PROJ_A_ID,
    ...overrides,
  } as Task;
}

const ADMIN_USER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const OWNER_USER: AuthUser = {
  id: 10,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const OTHER_USER: AuthUser = {
  id: 20,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

describe("execution-diff.util", () => {
  describe("normalizeLogLine", () => {
    it("normalizes ISO timestamps, time-only stamps, UUIDs, and hex pointers while preserving status/exit codes", () => {
      const line1 =
        "2026-12-25T10:11:12.345Z [10:11:12.345] INFO req=550e8400-e29b-41d4-a716-446655440000 obj=<Task at 0x7f8b2c01a240> ref=java.lang.Object@3a4b5c6d HTTP 500 port=8080\r";
      const line2 =
        "2026-12-26T19:09:40.987+08:00 [19:09:40.987] INFO req=123e4567-e89b-12d3-a456-426614174000 obj=<Task at 0x7fff5fbff8a0> ref=java.lang.Object@deadbeef HTTP 500 port=8080";

      expect(normalizeLogLine(line1)).toBe(
        "<TS> [<TIME>] INFO req=<UUID> obj=<Task at <ADDR>> ref=java.lang.Object@<ADDR> HTTP 500 port=8080",
      );
      expect(normalizeLogLine(line1)).toBe(normalizeLogLine(line2));
    });
  });

  describe("diffParams & secret redaction", () => {
    it("recursively diffs nested objects and arrays and strictly redacts sensitive keys without leaking plaintext", () => {
      const diffs = diffParams(
        {
          batchSize: 100,
          author: "alice",
          env: {
            REGION: "cn-shanghai",
            API_TOKEN: "tok_old_plaintext_1234567890",
            DB_PASSWORD: "same_password_unchanged",
            EXTRA_REMOVED_SECRET: "removed_secret_xyz",
          },
          dbUrl: "postgres://svc:oldpass123@db.internal:5432/app",
          tags: ["v1", "prod"],
        },
        {
          batchSize: 500,
          author: "alice",
          env: {
            REGION: "cn-beijing",
            API_TOKEN: "tok_new_plaintext_9876543210",
            DB_PASSWORD: "same_password_unchanged",
            OPENAI_API_KEY: "sk-proj-added-secret-value-0000",
          },
          dbUrl: "postgres://svc:newpass999@db.internal:5432/app",
          tags: ["v2", "prod", "canary"],
        },
      );

      const serialized = JSON.stringify(diffs);
      // 严禁泄露任何敏感明文
      expect(serialized).not.toContain("tok_old_plaintext_1234567890");
      expect(serialized).not.toContain("tok_new_plaintext_9876543210");
      expect(serialized).not.toContain("removed_secret_xyz");
      expect(serialized).not.toContain("sk-proj-added-secret-value-0000");
      expect(serialized).not.toContain("oldpass123");
      expect(serialized).not.toContain("newpass999");

      const byPath = new Map(diffs.map((d) => [d.path, d]));
      // 未变化的敏感键不产生误报 diff
      expect(byPath.has("env.DB_PASSWORD")).toBe(false);
      // 发生变化的敏感键能检测到变更但值全脱敏
      expect(byPath.get("env.API_TOKEN")).toEqual({
        path: "env.API_TOKEN",
        kind: "changed",
        baseValue: "[REDACTED]",
        targetValue: "[REDACTED]",
        redacted: true,
      });
      expect(byPath.get("env.OPENAI_API_KEY")).toEqual({
        path: "env.OPENAI_API_KEY",
        kind: "added",
        baseValue: null,
        targetValue: "[REDACTED]",
        redacted: true,
      });
      expect(byPath.get("env.EXTRA_REMOVED_SECRET")).toEqual({
        path: "env.EXTRA_REMOVED_SECRET",
        kind: "removed",
        baseValue: "[REDACTED]",
        targetValue: null,
        redacted: true,
      });
      // 普通键原值保留
      expect(byPath.get("batchSize")).toEqual({
        path: "batchSize",
        kind: "changed",
        baseValue: 100,
        targetValue: 500,
        redacted: false,
      });
      expect(byPath.get("tags[0]")).toEqual({
        path: "tags[0]",
        kind: "changed",
        baseValue: "v1",
        targetValue: "v2",
        redacted: false,
      });
      expect(byPath.get("tags[2]")).toEqual({
        path: "tags[2]",
        kind: "added",
        baseValue: null,
        targetValue: "canary",
        redacted: false,
      });
      // 通用键中的连接串口令也会被脱敏
      expect(byPath.get("dbUrl")?.redacted).toBe(true);
    });

    it("does not falsely flag non-sensitive words containing auth/key substrings", () => {
      expect(isSensitiveParamKey("author")).toBe(false);
      expect(isSensitiveParamKey("keyboard")).toBe(false);
      expect(isSensitiveParamKey("monkey")).toBe(false);
      expect(isSensitiveParamKey("apiKey")).toBe(true);
      expect(isSensitiveParamKey("DB_PASSWD")).toBe(true);
      expect(isSensitiveParamKey("x-auth-token")).toBe(true);
    });
  });

  describe("computeLogDiff", () => {
    it("treats logs differing only in timestamps/UUIDs/addresses as unchanged when normalize=true", () => {
      const baseLines = [
        "2026-12-25T08:00:01.001Z INFO Booting job 11111111-1111-4111-8111-111111111111",
        "08:00:02.100 INFO Connected pool <Pool at 0x7f1234567890>",
        "08:00:03.200 INFO Completed 42 records",
      ];
      const targetLines = [
        "2026-12-26T08:00:01.999Z INFO Booting job 99999999-9999-4999-8999-999999999999",
        "08:00:02.888 INFO Connected pool <Pool at 0x7fdeadbeef00>",
        "08:00:03.777 INFO Completed 42 records",
      ];

      const normalizedRes = computeLogDiff({
        baseLines,
        targetLines,
        normalize: true,
      });
      expect(normalizedRes.logDiff.addedLines).toBe(0);
      expect(normalizedRes.logDiff.removedLines).toBe(0);
      expect(normalizedRes.logDiff.unchangedCount).toBe(3);
      expect(normalizedRes.logDiff.firstDivergence).toBeNull();
      expect(normalizedRes.logDiff.hunks).toEqual([]);

      const rawRes = computeLogDiff({
        baseLines,
        targetLines,
        normalize: false,
      });
      expect(rawRes.logDiff.addedLines).toBe(3);
      expect(rawRes.logDiff.removedLines).toBe(3);
      expect(rawRes.logDiff.firstDivergence?.baseLineNumber).toBe(1);
    });

    it("locates firstDivergence with context and emits merged unified hunks", () => {
      const baseLines = [
        "2026-12-25T08:00:01Z step 1 init",
        "2026-12-25T08:00:02Z step 2 load config",
        "2026-12-25T08:00:03Z step 3 fetch rows",
        "2026-12-25T08:00:04Z step 4 rows=100 ok",
        "2026-12-25T08:00:05Z step 5 transform",
        "2026-12-25T08:00:06Z step 6 validate",
        "2026-12-25T08:00:07Z step 7 write db",
        "2026-12-25T08:00:08Z step 8 flush",
        "2026-12-25T08:00:09Z step 9 metrics",
        "2026-12-25T08:00:10Z step 10 cleanup",
        "2026-12-25T08:00:11Z step 11 done",
      ];
      const targetLines = [
        "2026-12-26T08:00:01Z step 1 init",
        "2026-12-26T08:00:02Z step 2 load config",
        "2026-12-26T08:00:03Z step 3 fetch rows",
        "2026-12-26T08:00:04Z ERROR Connection refused to upstream:5432",
        "2026-12-26T08:00:05Z step 5 transform",
        "2026-12-26T08:00:06Z step 6 validate",
        "2026-12-26T08:00:07Z step 7 write db",
        "2026-12-26T08:00:08Z step 8 flush",
        "2026-12-26T08:00:09Z step 9 metrics",
        "2026-12-26T08:00:10Z step 10 cleanup",
        "2026-12-26T08:00:11Z FATAL Out of memory (OOM killed)",
      ];

      const { logDiff } = computeLogDiff({
        baseLines,
        targetLines,
        contextLines: 2,
      });

      expect(logDiff.addedLines).toBe(2);
      expect(logDiff.removedLines).toBe(2);
      expect(logDiff.unchangedCount).toBe(9);
      expect(logDiff.firstDivergence).not.toBeNull();
      expect(logDiff.firstDivergence?.baseLineNumber).toBe(4);
      expect(logDiff.firstDivergence?.targetLineNumber).toBe(4);
      expect(logDiff.firstDivergence?.baseLine).toContain("rows=100 ok");
      expect(logDiff.firstDivergence?.targetLine).toContain(
        "Connection refused",
      );
      expect(logDiff.firstDivergence?.contextBefore).toHaveLength(2);
      expect(logDiff.firstDivergence?.contextAfter).toHaveLength(2);
      // 两个改动相距 6 行（> 2*contextLines=4），应拆分为 2 个独立 hunk
      expect(logDiff.hunks).toHaveLength(2);
      expect(logDiff.hunks[0].header).toBe("@@ -2,5 +2,5 @@");
      expect(logDiff.hunks[1].header).toBe("@@ -9,3 +9,3 @@");
    });

    it("caps log lines at maxLines (1500) and handles large disjoint diffs via linear fallback safely", () => {
      const baseLines = Array.from(
        { length: 1800 },
        (_, i) => `base-only-${i}`,
      );
      const targetLines = Array.from(
        { length: 1700 },
        (_, i) => `target-only-${i}`,
      );

      const startedAt = Date.now();
      const { logDiff } = computeLogDiff({
        baseLines,
        targetLines,
        maxLines: 1500,
      });
      const elapsedMs = Date.now() - startedAt;

      expect(logDiff.maxLinesApplied).toBe(1500);
      expect(logDiff.baseTruncated).toBe(true);
      expect(logDiff.targetTruncated).toBe(true);
      expect(logDiff.baseTotalLines).toBe(1800);
      expect(logDiff.targetTotalLines).toBe(1700);
      expect(logDiff.addedLines).toBe(1500);
      expect(logDiff.removedLines).toBe(1500);
      expect(elapsedMs).toBeLessThan(2000);
    });
  });

  describe("buildSummaryBullets", () => {
    it("generates bilingual root-cause bullets for regression, exit code, executor switch, params, >2x spike, and new error keywords", () => {
      const baseExec = makeExec({
        id: EXEC_BASE_ID,
        status: ExecutionStatus.SUCCESS,
        exitCode: 0,
        duration: 1000,
        executorId: EXECUTOR_1_ID,
        executorAddress: "http://exec-1:8001",
        taskVersion: "v1.0.0",
        params: { env: { API_TOKEN: "old-secret-111" }, mode: "fast" },
      });
      const targetExec = makeExec({
        id: EXEC_TARGET_ID,
        status: ExecutionStatus.FAILED,
        exitCode: 137,
        duration: 3500,
        executorId: EXECUTOR_2_ID,
        executorAddress: "http://exec-2:8002",
        taskVersion: "v1.1.0",
        params: { env: { API_TOKEN: "new-secret-222" }, mode: "full" },
        errorMessage: "Worker killed: Out of memory; Connection refused",
      });

      const base = buildExecutionSummary(baseExec);
      const target = buildExecutionSummary(targetExec);
      const deltas = buildExecutionDeltas(base, target);
      const paramDiffs = diffParams(baseExec.params, targetExec.params);
      const computed = computeLogDiff({
        baseLines: [
          "INFO startup ok",
          "WARN previous timeout warning ignored",
          "INFO done",
        ],
        targetLines: [
          "INFO startup ok",
          "WARN previous timeout warning ignored",
          "ERROR Permission denied reading /etc/secret.conf",
          "FATAL JavaScript heap out of memory",
        ],
      });

      const bullets = buildSummaryBullets({
        base,
        target,
        deltas,
        paramDiffs,
        logDiff: computed.logDiff,
        addedEntries: computed.addedEntries,
        comparedBaseLines: computed.comparedBaseLines,
      });

      const codes = bullets.map((b) => b.code);
      expect(codes).toContain("STATUS_REGRESSION");
      expect(codes).toContain("EXIT_CODE_CHANGED");
      expect(codes).toContain("EXECUTOR_CHANGED");
      expect(codes).toContain("TASK_VERSION_CHANGED");
      expect(codes).toContain("PARAMS_CHANGED");
      expect(codes).toContain("DURATION_SPIKE");
      expect(codes).toContain("NEW_ERROR_KEYWORD_OOM");
      expect(codes).toContain("NEW_ERROR_KEYWORD_PERMISSION_DENIED");
      expect(codes).toContain("NEW_ERROR_KEYWORD_CONNECTION_REFUSED");
      // timeout 已存在于基线日志中，不应误报为新增错误关键字
      expect(codes).not.toContain("NEW_ERROR_KEYWORD_TIMEOUT");

      for (const b of bullets) {
        expect(b.zh.length).toBeGreaterThan(0);
        expect(b.en.length).toBeGreaterThan(0);
      }
      expect(JSON.stringify(bullets)).not.toContain("old-secret-111");
      expect(JSON.stringify(bullets)).not.toContain("new-secret-222");
    });
  });
});

describe("ExecutionDiffService", () => {
  function createHarness(opts?: {
    executions?: TaskExecution[];
    tasks?: Task[];
    logPages?: Record<
      string,
      {
        lines: string[];
        totalLines: number;
        hasMore: boolean;
        logsPurged?: boolean | null;
      }
    >;
    roleResolver?: (
      userId: number | null | undefined,
      projectId?: string | null,
    ) => Promise<ProjectRoleResolution>;
    readScope?: "compat" | "owner";
    lastSuccessBaseline?: TaskExecution | null;
  }) {
    const executions = opts?.executions ?? [];
    const tasks = opts?.tasks ?? [];
    const logPages = opts?.logPages ?? {};

    const qb = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getOne: jest.fn().mockResolvedValue(opts?.lastSuccessBaseline ?? null),
    };

    const execRepo = {
      findOne: jest.fn(
        async ({ where }: { where: Record<string, unknown> }) => {
          return (
            executions.find((e) => {
              if (where.id && e.id !== where.id) return false;
              if (where.taskId && e.taskId !== where.taskId) return false;
              return true;
            }) ?? null
          );
        },
      ),
      createQueryBuilder: jest.fn(() => qb),
    } as unknown as Repository<TaskExecution>;

    const taskRepo = {
      findOne: jest.fn(
        async ({ where }: { where: Record<string, unknown> }) => {
          return tasks.find((t) => t.id === where.id) ?? null;
        },
      ),
    } as unknown as Repository<Task>;

    const taskService = {
      getExecutionLogs: jest.fn(async (execId: string) => {
        const page = logPages[execId];
        return (
          page ?? {
            lines: [],
            lineNumbers: [],
            totalLines: 0,
            hasMore: false,
            nextCursor: 0,
            logsPurged: false,
            logsPurgedAt: null,
          }
        );
      }),
    } as unknown as TaskService;

    const projectAccess = {
      resolveRoleState: jest.fn(
        opts?.roleResolver ??
          (async () => ({ status: "none" }) as ProjectRoleResolution),
      ),
    } as unknown as ProjectAccessService;

    const configService = {
      get: jest.fn((key: string) =>
        key === "taskScope.read" ? (opts?.readScope ?? "compat") : undefined,
      ),
    } as unknown as ConfigService;

    const service = new ExecutionDiffService(
      execRepo,
      taskRepo,
      taskService,
      projectAccess,
      configService,
    );

    return { service, execRepo, taskRepo, taskService, projectAccess, qb };
  }

  it("compares two executions for task owner and merges DB/S3 logs from TaskService", async () => {
    const base = makeExec({
      id: EXEC_BASE_ID,
      taskId: TASK_A_ID,
      status: ExecutionStatus.SUCCESS,
      duration: 1200,
      exitCode: 0,
      params: { env: { SECRET_KEY: "v1" }, batch: 10 },
    });
    const target = makeExec({
      id: EXEC_TARGET_ID,
      taskId: TASK_A_ID,
      status: ExecutionStatus.FAILED,
      duration: 3600,
      exitCode: 1,
      executorId: EXECUTOR_2_ID,
      params: { env: { SECRET_KEY: "v2" }, batch: 20 },
      errorMessage: "Connection refused",
    });

    const { service } = createHarness({
      executions: [base, target],
      tasks: [makeTask({ id: TASK_A_ID, ownerUserId: OWNER_USER.id })],
      logPages: {
        [EXEC_BASE_ID]: {
          lines: ["2026-12-25T08:00:01Z start", "2026-12-25T08:00:02Z ok"],
          totalLines: 2,
          hasMore: false,
          logsPurged: false,
        },
        [EXEC_TARGET_ID]: {
          lines: [
            "2026-12-26T08:00:01Z start",
            "2026-12-26T08:00:02Z ERROR Connection refused",
          ],
          totalLines: 2,
          hasMore: false,
          logsPurged: false,
        },
      },
    });

    const res = await service.compareExecutions(
      { baseId: EXEC_BASE_ID, targetId: EXEC_TARGET_ID },
      OWNER_USER,
    );

    expect(res.base.id).toBe(EXEC_BASE_ID);
    expect(res.target.id).toBe(EXEC_TARGET_ID);
    expect(res.deltas.sameTask).toBe(true);
    expect(res.deltas.statusChanged).toBe(true);
    expect(res.deltas.exitCodeChanged).toBe(true);
    expect(res.deltas.executorChanged).toBe(true);
    expect(res.deltas.durationDeltaMs).toBe(2400);
    expect(res.deltas.durationDeltaPct).toBe(200);
    expect(res.deltas.durationRatio).toBe(3);
    expect(res.logDiff.unchangedCount).toBe(1);
    expect(res.logDiff.addedLines).toBe(1);
    expect(res.logDiff.removedLines).toBe(1);
    expect(res.logDiff.firstDivergence?.targetLineNumber).toBe(2);
    expect(
      res.paramDiffs.find((p) => p.path === "env.SECRET_KEY")?.targetValue,
    ).toBe("[REDACTED]");
    expect(res.summaryBullets.some((b) => b.code === "DURATION_SPIKE")).toBe(
      true,
    );
  });

  it("blocks cross-project comparison with 403 when user lacks read permission on target execution task", async () => {
    const execA = makeExec({ id: EXEC_BASE_ID, taskId: TASK_A_ID });
    const execB = makeExec({ id: EXEC_OTHER_ID, taskId: TASK_B_ID });

    const { service, taskService } = createHarness({
      executions: [execA, execB],
      tasks: [
        makeTask({ id: TASK_A_ID, ownerUserId: 99, projectId: PROJ_A_ID }),
        makeTask({ id: TASK_B_ID, ownerUserId: 99, projectId: PROJ_B_ID }),
      ],
      roleResolver: async (_uid, pid) =>
        pid === PROJ_A_ID
          ? { status: "role", role: "viewer" }
          : { status: "none" },
    });

    await expect(
      service.compareExecutions(
        { baseId: EXEC_BASE_ID, targetId: EXEC_OTHER_ID },
        OTHER_USER,
      ),
    ).rejects.toMatchObject({
      errorCode: "TASK_LOG_READ_FORBIDDEN",
    });

    // 鉴权拒绝后绝不触发日志读取
    expect(taskService.getExecutionLogs).not.toHaveBeenCalled();
  });

  it("enforces strict owner log scope (viewer blocked, editor allowed) and fails closed 503 when projectAccess is unavailable", async () => {
    const execA = makeExec({ id: EXEC_BASE_ID, taskId: TASK_A_ID });
    const execB = makeExec({ id: EXEC_TARGET_ID, taskId: TASK_A_ID });
    const taskA = makeTask({
      id: TASK_A_ID,
      ownerUserId: 99,
      projectId: PROJ_A_ID,
    });

    // 1. owner 档下 viewer 拒绝 403
    const viewerHarness = createHarness({
      executions: [execA, execB],
      tasks: [taskA],
      readScope: "owner",
      roleResolver: async () => ({ status: "role", role: "viewer" }),
    });
    await expect(
      viewerHarness.service.compareExecutions(
        { baseId: EXEC_BASE_ID, targetId: EXEC_TARGET_ID },
        OTHER_USER,
      ),
    ).rejects.toMatchObject({ errorCode: "TASK_LOG_READ_FORBIDDEN" });

    // 2. owner 档下 editor 放行
    const editorHarness = createHarness({
      executions: [execA, execB],
      tasks: [taskA],
      readScope: "owner",
      roleResolver: async () => ({ status: "role", role: "editor" }),
    });
    const ok = await editorHarness.service.compareExecutions(
      { baseId: EXEC_BASE_ID, targetId: EXEC_TARGET_ID },
      OTHER_USER,
    );
    expect(ok.deltas.sameTask).toBe(true);

    // 3. 项目权限服务故障 -> fail-closed 503
    const unavailableHarness = createHarness({
      executions: [execA, execB],
      tasks: [taskA],
      roleResolver: async () => ({ status: "unavailable" }),
    });
    await expect(
      unavailableHarness.service.compareExecutions(
        { baseId: EXEC_BASE_ID, targetId: EXEC_TARGET_ID },
        OTHER_USER,
      ),
    ).rejects.toMatchObject({ errorCode: "PROJECT_ROLE_UNAVAILABLE" });
  });

  it("allows global ADMIN across projects and evaluates ApiKeyUser without ADMIN shortcut", async () => {
    const execA = makeExec({ id: EXEC_BASE_ID, taskId: TASK_A_ID });
    const execB = makeExec({ id: EXEC_OTHER_ID, taskId: TASK_B_ID });
    const tasks = [
      makeTask({ id: TASK_A_ID, ownerUserId: 99, projectId: PROJ_A_ID }),
      makeTask({ id: TASK_B_ID, ownerUserId: 99, projectId: PROJ_B_ID }),
    ];

    const { service } = createHarness({
      executions: [execA, execB],
      tasks,
      roleResolver: async () => ({ status: "none" }),
    });

    const adminReport = await service.compareExecutions(
      { baseId: EXEC_BASE_ID, targetId: EXEC_OTHER_ID },
      ADMIN_USER,
    );
    expect(adminReport.deltas.sameTask).toBe(false);
    expect(
      adminReport.summaryBullets.some((b) => b.code === "DIFFERENT_TASKS"),
    ).toBe(true);

    const apiKeyUser: ApiKeyUser = {
      type: "apiKey",
      userId: 1,
      keyPrefix: "acf_test",
      apiKeyId: 1,
      scope: "readonly",
    };
    await expect(
      service.compareExecutions(
        { baseId: EXEC_BASE_ID, targetId: EXEC_OTHER_ID },
        apiKeyUser,
      ),
    ).rejects.toMatchObject({ errorCode: "TASK_LOG_READ_FORBIDDEN" });
  });

  it("returns 404 when execution does not exist or mismatches taskId, and supports self-compare", async () => {
    const exec = makeExec({
      id: EXEC_BASE_ID,
      taskId: TASK_A_ID,
      logs: "INFO line 1\nINFO line 2\n",
    });
    const { service } = createHarness({
      executions: [exec],
      tasks: [makeTask({ id: TASK_A_ID, ownerUserId: OWNER_USER.id })],
    });

    await expect(
      service.compareExecutions(
        { baseId: EXEC_BASE_ID, targetId: EXEC_TARGET_ID },
        ADMIN_USER,
      ),
    ).rejects.toThrow(NotFoundException);

    await expect(
      service.compareWithLastSuccess(TASK_B_ID, EXEC_BASE_ID, {}, ADMIN_USER),
    ).rejects.toMatchObject({ errorCode: "TASK_EXECUTION_NOT_FOUND" });

    const selfDiff = await service.compareExecutions(
      { baseId: EXEC_BASE_ID, targetId: EXEC_BASE_ID },
      OWNER_USER,
    );
    expect(selfDiff.logDiff.addedLines).toBe(0);
    expect(selfDiff.logDiff.removedLines).toBe(0);
    expect(selfDiff.logDiff.unchangedCount).toBe(2);
    expect(selfDiff.summaryBullets.map((b) => b.code)).toContain(
      "NO_SIGNIFICANT_DIFF",
    );
  });

  it("compareWithLastSuccess returns { hasBaseline: false, target, message } cleanly when no prior success exists", async () => {
    const target = makeExec({
      id: EXEC_TARGET_ID,
      taskId: TASK_A_ID,
      status: ExecutionStatus.FAILED,
      exitCode: 2,
      errorMessage: "First run failed",
    });

    const { service } = createHarness({
      executions: [target],
      tasks: [makeTask({ id: TASK_A_ID, ownerUserId: OWNER_USER.id })],
      lastSuccessBaseline: null,
    });

    const res = await service.compareWithLastSuccess(
      TASK_A_ID,
      EXEC_TARGET_ID,
      {},
      OWNER_USER,
    );

    expect(res.hasBaseline).toBe(false);
    expect(res.target.id).toBe(EXEC_TARGET_ID);
    expect(res.message).toContain("尚无成功执行记录");
    expect(res.base).toBeUndefined();
  });

  it("compareWithLastSuccess returns full diff report when a prior success baseline exists", async () => {
    const baseline = makeExec({
      id: EXEC_BASE_ID,
      taskId: TASK_A_ID,
      status: ExecutionStatus.SUCCESS,
      exitCode: 0,
      duration: 500,
      logs: "INFO step 1\nINFO ok\n",
      createdAt: new Date("2026-12-25T08:00:00.000Z"),
    });
    const target = makeExec({
      id: EXEC_TARGET_ID,
      taskId: TASK_A_ID,
      status: ExecutionStatus.FAILED,
      exitCode: 1,
      duration: 2000,
      logs: "INFO step 1\nERROR Timed out waiting for db\n",
      createdAt: new Date("2026-12-26T08:00:00.000Z"),
    });

    const { service, qb } = createHarness({
      executions: [baseline, target],
      tasks: [makeTask({ id: TASK_A_ID, ownerUserId: OWNER_USER.id })],
      lastSuccessBaseline: baseline,
    });

    const res = await service.compareWithLastSuccess(
      TASK_A_ID,
      EXEC_TARGET_ID,
      {},
      OWNER_USER,
    );

    expect(qb.andWhere).toHaveBeenCalledWith("e.status = :status", {
      status: ExecutionStatus.SUCCESS,
    });
    expect(qb.andWhere).toHaveBeenCalledWith("e.synthetic = :synthetic", {
      synthetic: false,
    });
    expect(res.hasBaseline).toBe(true);
    expect(res.base?.id).toBe(EXEC_BASE_ID);
    expect(res.target.id).toBe(EXEC_TARGET_ID);
    expect(res.deltas?.durationRatio).toBe(4);
    expect(res.logDiff?.firstDivergence?.targetLine).toContain("Timed out");
    expect(
      res.summaryBullets?.some((b) => b.code === "NEW_ERROR_KEYWORD_TIMEOUT"),
    ).toBe(true);
  });

  it("compareWithLastSuccess denies unauthorized user BEFORE querying baseline", async () => {
    const target = makeExec({ id: EXEC_TARGET_ID, taskId: TASK_A_ID });
    const { service, qb } = createHarness({
      executions: [target],
      tasks: [
        makeTask({ id: TASK_A_ID, ownerUserId: 99, projectId: PROJ_A_ID }),
      ],
      roleResolver: async () => ({ status: "none" }),
    });

    await expect(
      service.compareWithLastSuccess(TASK_A_ID, EXEC_TARGET_ID, {}, OTHER_USER),
    ).rejects.toMatchObject({ errorCode: "TASK_LOG_READ_FORBIDDEN" });
    expect(qb.getOne).not.toHaveBeenCalled();
  });
});

describe("CompareExecutionsQueryDto & HTTP Route Precedence", () => {
  it("validates UUID query params and coerces optional tuning flags", async () => {
    const valid = plainToInstance(CompareExecutionsQueryDto, {
      baseId: EXEC_BASE_ID,
      targetId: EXEC_TARGET_ID,
      maxLogLines: "500",
      contextLines: "5",
      normalizeLogs: "false",
    });
    const validErrors = await validate(valid);
    expect(validErrors).toHaveLength(0);
    expect(valid.maxLogLines).toBe(500);
    expect(valid.contextLines).toBe(5);
    expect(valid.normalizeLogs).toBe(false);

    const invalid = plainToInstance(CompareExecutionsQueryDto, {
      baseId: "not-a-uuid",
      targetId: EXEC_TARGET_ID,
      maxLogLines: "5000",
    });
    const invalidErrors = await validate(invalid);
    expect(invalidErrors.length).toBeGreaterThanOrEqual(2);
  });

  it("matches GET /api/tasks/executions/compare ahead of parameterized GET /api/tasks/executions/:execId when wired before TaskModule", async () => {
    @Controller("tasks")
    class LegacyTaskExecIdController {
      @Get("executions/:execId")
      byId(@Param("execId", ParseUuidShapePipe) execId: string) {
        return { fromLegacyParamRoute: execId };
      }
    }

    const diffServiceStub = {
      compareExecutions: jest.fn(async (q: CompareExecutionsQueryDto) => ({
        base: buildExecutionSummary(makeExec({ id: q.baseId })),
        target: buildExecutionSummary(makeExec({ id: q.targetId })),
        deltas: {
          durationDeltaMs: 0,
          durationDeltaPct: 0,
          durationRatio: 1,
          statusChanged: false,
          exitCodeChanged: false,
          executorChanged: false,
          taskVersionChanged: false,
          sameTask: true,
        },
        paramDiffs: [],
        logDiff: {
          normalized: true,
          maxLinesApplied: 1500,
          baseTotalLines: 0,
          targetTotalLines: 0,
          baseTruncated: false,
          targetTruncated: false,
          baseLogsPurged: false,
          targetLogsPurged: false,
          addedLines: 0,
          removedLines: 0,
          unchangedCount: 0,
          firstDivergence: null,
          hunks: [],
        },
        summaryBullets: [],
      })),
      compareWithLastSuccess: jest.fn(async () => ({
        hasBaseline: false,
        target: buildExecutionSummary(makeExec({ id: EXEC_TARGET_ID })),
        message: "尚无历史成功基线",
      })),
    };

    @Module({
      controllers: [ExecutionDiffController],
      providers: [{ provide: ExecutionDiffService, useValue: diffServiceStub }],
    })
    class TestDiffModule {}

    @Module({
      controllers: [LegacyTaskExecIdController],
    })
    class TestLegacyTaskModule {}

    const moduleRef = await Test.createTestingModule({
      // 关键顺序：ExecutionDiffModule 在 TaskModule 之前注册
      imports: [TestDiffModule, TestLegacyTaskModule],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    const app = moduleRef.createNestApplication();
    app.setGlobalPrefix("api");
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    await app.init();

    try {
      const compareRes = await request(app.getHttpServer())
        .get(
          `/api/tasks/executions/compare?baseId=${EXEC_BASE_ID}&targetId=${EXEC_TARGET_ID}`,
        )
        .expect(200);
      expect(compareRes.body.base.id).toBe(EXEC_BASE_ID);
      expect(compareRes.body.target.id).toBe(EXEC_TARGET_ID);
      expect(diffServiceStub.compareExecutions).toHaveBeenCalledTimes(1);

      const legacyRes = await request(app.getHttpServer())
        .get(`/api/tasks/executions/${EXEC_BASE_ID}`)
        .expect(200);
      expect(legacyRes.body).toEqual({ fromLegacyParamRoute: EXEC_BASE_ID });

      const lastSuccessRes = await request(app.getHttpServer())
        .get(
          `/api/tasks/${TASK_A_ID}/executions/${EXEC_TARGET_ID}/compare-last-success`,
        )
        .expect(200);
      expect(lastSuccessRes.body.hasBaseline).toBe(false);
    } finally {
      await app.close();
    }
  });
});
