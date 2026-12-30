import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { getQueueToken } from "@nestjs/bullmq";
import { ConfigService } from "@nestjs/config";
import { TaskService } from "../task.service";
import { UserRole } from "../../users/entities/user.entity";
import { Task } from "../entities/task.entity";
import {
  TaskExecution,
  ExecutionStatus,
} from "../entities/task-execution.entity";
import { ExecutionLogLine } from "../entities/execution-log-line.entity";
import { TaskVersion } from "../entities/task-version.entity";
import { SchedulerService } from "../../scheduler/scheduler.service";
import { AiService } from "../../ai/ai.service";
import { AiAnalysisService } from "../../ai/ai-analysis.service";
import { ExecutorService } from "../../executor/executor.service";
import { SecretsCryptoService } from "../../../common/utils/secret-crypto.util.service";
import {
  CANCEL_REASONS,
  normalizeCancelReason,
} from "../../../common/utils/cancel-attribution";
import { cancelAttributionPatch } from "../../agent/runtime/cancel-attribution-patch";
import { AddStructuredCancellationFields1790000000465 } from "../../../migrations/1790000000465-AddStructuredCancellationFields";

describe("R115-C1 structured cancellation attribution", () => {
  it("normalizeCancelReason is fail-closed for unknown/invalid values", () => {
    for (const reason of CANCEL_REASONS)
      expect(normalizeCancelReason(reason)).toBe(reason);
    for (const bad of [
      "unknown",
      "",
      null,
      undefined,
      123,
      {},
      [],
      "__proto__",
    ]) {
      expect(normalizeCancelReason(bad)).toBeNull();
    }
  });

  it("cancelAttributionPatch only writes provided fields", () => {
    expect(cancelAttributionPatch({})).toEqual({});
    expect(
      cancelAttributionPatch({
        cancelReason: "user_cancel",
        cancelledBy: "alice",
      }),
    ).toEqual({
      cancelReason: "user_cancel",
      cancelledBy: "alice",
    });
    expect(
      cancelAttributionPatch({ cancelReason: null, cancelledBy: null }),
    ).toEqual({
      cancelReason: null,
      cancelledBy: null,
    });
  });

  it("migration 1790000000465 adds 3 nullable columns + CHECK on both tables, down reverses", async () => {
    const queries: string[] = [];
    const runner = {
      query: jest.fn(async (sql: string) => {
        queries.push(sql.replace(/\s+/g, " ").trim());
        return [];
      }),
    };
    const migration = new AddStructuredCancellationFields1790000000465();
    expect(migration.name).toBe("AddStructuredCancellationFields1790000000465");
    await migration.up(runner as never);
    for (const table of ["task_executions", "agent_sessions"]) {
      expect(
        queries.some((s) =>
          s.includes(
            `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "cancelled_by" varchar(128)`,
          ),
        ),
      ).toBe(true);
      expect(
        queries.some((s) =>
          s.includes(
            `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "cancel_reason" varchar(32)`,
          ),
        ),
      ).toBe(true);
      expect(
        queries.some((s) =>
          s.includes(
            `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "cancel_reason_detail" text`,
          ),
        ),
      ).toBe(true);
      const check = queries.find((s) =>
        s.includes(`chk_${table}_cancel_reason`),
      );
      expect(check).toBeDefined();
      for (const reason of CANCEL_REASONS)
        expect(check).toContain(`'${reason}'`);
    }
    // run twice to prove idempotency
    const count = queries.length;
    await migration.up(runner as never);
    expect(queries.length).toBe(count * 2);
    const downQueries: string[] = [];
    const downRunner = {
      query: jest.fn(async (sql: string) => {
        downQueries.push(sql.replace(/\s+/g, " ").trim());
        return [];
      }),
    };
    await migration.down(downRunner as never);
    expect(
      downQueries.some((s) => s.includes("DROP CONSTRAINT IF EXISTS")),
    ).toBe(true);
    expect(
      downQueries.some((s) =>
        s.includes('DROP COLUMN IF EXISTS "cancel_reason_detail"'),
      ),
    ).toBe(true);
  });

  it("killExecution persists real canceller + admin_kill and returns them", async () => {
    const makeRepo = () => {
      const qb = {
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue({ affected: 1, raw: [] }),
      };
      return {
        findOne: jest.fn().mockResolvedValue(null),
        find: jest.fn().mockResolvedValue([]),
        findAndCount: jest.fn().mockResolvedValue([[], 0]),
        save: jest.fn((e: unknown) => Promise.resolve(e)),
        update: jest.fn().mockResolvedValue({ affected: 1 }),
        create: jest.fn((d: unknown) => d),
        createQueryBuilder: jest.fn(() => qb),
        softDelete: jest.fn().mockResolvedValue({ affected: 1 }),
        delete: jest.fn().mockResolvedValue({ affected: 1 }),
        metadata: { columns: [], relations: [] },
      };
    };
    const taskRepo = makeRepo();
    const execRepo = makeRepo();
    const qb = execRepo.createQueryBuilder();
    execRepo.findOne.mockResolvedValue({
      id: "e-1",
      taskId: "t-1",
      status: ExecutionStatus.RUNNING,
      executorAddress: "10.0.0.1:8002",
      executorId: "ex-1",
    });
    taskRepo.findOne.mockResolvedValue({
      id: "t-1",
      ownerUserId: 1,
      projectId: null,
    });
    const module = await Test.createTestingModule({
      providers: [
        TaskService,
        { provide: getRepositoryToken(Task), useValue: taskRepo },
        { provide: getRepositoryToken(TaskExecution), useValue: execRepo },
        { provide: getRepositoryToken(ExecutionLogLine), useValue: makeRepo() },
        { provide: getRepositoryToken(TaskVersion), useValue: makeRepo() },
        {
          provide: getQueueToken("task-queue"),
          useValue: { add: jest.fn().mockResolvedValue({}) },
        },
        {
          provide: DataSource,
          useValue: { transaction: jest.fn(), createQueryBuilder: jest.fn() },
        },
        {
          provide: SchedulerService,
          useValue: {
            stop: jest.fn(),
            scheduleOne: jest.fn(),
            getStats: jest.fn(),
          },
        },
        {
          provide: AiService,
          useValue: { analyzeFailure: jest.fn(), chat: jest.fn() },
        },
        {
          provide: AiAnalysisService,
          useValue: { analyzeFailure: jest.fn(), chat: jest.fn() },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("any") },
        },
        {
          provide: ExecutorService,
          useValue: {
            notifyExecutorKill: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: SecretsCryptoService,
          useValue: new SecretsCryptoService({ get: () => "" } as never),
        },
      ],
    }).compile();
    const service = module.get(TaskService);
    const result = await service.killExecution("e-1", {
      id: 1,
      role: UserRole.ADMIN,
      username: "alice",
    });
    const patch = qb.set.mock.calls[0][0] as Record<string, unknown>;
    expect(patch.cancelledBy).toBe("alice");
    expect(patch.cancelReason).toBe("admin_kill");
    expect(patch.errorMessage).toBe("管理员手动终止");
    expect(result).toMatchObject({
      success: true,
      cancelledBy: "alice",
      cancelReason: "admin_kill",
    });
    // 无登录主体按 A2-B 属主守卫拒绝；有主体但无 username（内部调用）则不臆造取消人。
  });
});
