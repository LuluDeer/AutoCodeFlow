import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { getQueueToken } from "@nestjs/bullmq";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";

import { TaskService } from "../task.service";
import { BlockStrategy, Task } from "../entities/task.entity";
import {
  ExecutionStatus,
  TaskExecution,
} from "../entities/task-execution.entity";
import { ExecutionLogLine } from "../entities/execution-log-line.entity";
import { TaskVersion } from "../entities/task-version.entity";
import { ExecutionReport } from "../../metrics/entities/execution-report.entity";
import { SchedulerService } from "../../scheduler/scheduler.service";
import { AiService } from "../../ai/ai.service";
import { AiAnalysisService } from "../../ai/ai-analysis.service";
import { ExecutorService } from "../../executor/executor.service";
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import { AuditService } from "../../audit/audit.service";
import { SecretsCryptoService } from "../../../common/utils/secret-crypto.util.service";

/**
 * A8（R37）：`TaskService.trigger` 的 COVER_EARLY 复用 best-effort
 * `releaseExecutorSlot()`，不再直调裸 `releaseExecutorSlotByAddress`。
 *
 * 同址多 pull 行下按地址冲销的标量子查询抛 PG 21000（cardinality_violation）；
 * 旧实现在已提交 CANCELLED 后抛 500，kill 未下发、新执行未创建。本 spec 用
 * 真实 `applyBlockStrategyGate` + 真实 `releaseExecutorSlot` 复现该 SQL 错误，
 * 断言 CANCELLED / kill / 新执行 / 入队全部照常发生且无 500。
 */
describe("TaskService.trigger COVER_EARLY 槽位冲销 best-effort（A8）", () => {
  const COVERED_ID = "exec-covered-1";
  const NEW_ID = "exec-new-1";
  const DUP_ADDRESS = "http://pull-dup:3001";
  const EXECUTOR_ID = "executor-1";

  let service: TaskService;
  let execRepo: {
    find: jest.Mock;
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let dataSource: {
    transaction: jest.Mock;
    createQueryBuilder: jest.Mock;
    query: jest.Mock;
  };
  let executorService: { notifyExecutorKill: jest.Mock };
  let taskQueue: { add: jest.Mock };
  const cancelledSets: unknown[] = [];
  let slotReleaseAttempts = 0;

  const pg21000 = () =>
    Object.assign(
      new Error(
        "more than one row returned by a subquery used as an expression",
      ),
      { code: "21000" },
    );

  beforeEach(async () => {
    cancelledSets.length = 0;
    slotReleaseAttempts = 0;

    const makeQb = (onExecute: (qb: any) => Promise<any>) => {
      const qb: any = {
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockReturnThis(),
        execute: jest.fn(() => onExecute(qb)),
      };
      return qb;
    };

    execRepo = {
      find: jest.fn().mockResolvedValue([
        {
          id: COVERED_ID,
          status: ExecutionStatus.RUNNING,
          params: { orderId: "A" },
          executorAddress: DUP_ADDRESS,
          executorId: EXECUTOR_ID,
        },
      ]),
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((d) => d),
      save: jest.fn(),
      // transitionToTerminal：CANCELLED 条件写提交成功（RETURNING winner）
      createQueryBuilder: jest.fn(() =>
        makeQb(async (qb: any) => {
          cancelledSets.push(qb.set.mock.calls[0][0]);
          return {
            affected: 1,
            raw: [
              {
                id: COVERED_ID,
                executorAddress: DUP_ADDRESS,
                executorId: EXECUTOR_ID,
              },
            ],
          };
        }),
      ),
    };

    dataSource = {
      transaction: jest.fn(async (fn: any) =>
        fn({
          create: jest.fn().mockReturnValue({ id: NEW_ID }),
          save: jest.fn().mockResolvedValue({ id: NEW_ID }),
        }),
      ),
      // releaseExecutorSlotByAddress：同址两行 ⇒ PG 21000
      createQueryBuilder: jest.fn(() =>
        makeQb(async () => {
          slotReleaseAttempts += 1;
          throw pg21000();
        }),
      ),
      query: jest.fn().mockResolvedValue([]),
    };
    taskQueue = { add: jest.fn().mockResolvedValue({}) };
    executorService = {
      notifyExecutorKill: jest.fn().mockResolvedValue(undefined),
    };

    const module = await Test.createTestingModule({
      providers: [
        TaskService,
        {
          provide: getRepositoryToken(Task),
          useValue: {
            findOne: jest.fn().mockResolvedValue({
              id: "t-1",
              name: "cover-early-task",
              params: { orderId: "A" },
              blockStrategy: BlockStrategy.COVER_EARLY,
              maxRetry: 1,
              retryDelay: 0,
              currentVersion: "v1",
              status: "active",
            }),
          },
        },
        { provide: getRepositoryToken(TaskExecution), useValue: execRepo },
        { provide: getRepositoryToken(ExecutionLogLine), useValue: {} },
        { provide: getRepositoryToken(TaskVersion), useValue: {} },
        { provide: getRepositoryToken(ExecutionReport), useValue: {} },
        { provide: getQueueToken("task-queue"), useValue: taskQueue },
        { provide: DataSource, useValue: dataSource },
        {
          provide: SchedulerService,
          useValue: { stop: jest.fn(), scheduleOne: jest.fn() },
        },
        { provide: AiService, useValue: { chat: jest.fn() } },
        { provide: AiAnalysisService, useValue: { analyzeFailure: jest.fn() } },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("") },
        },
        { provide: ExecutorService, useValue: executorService },
        { provide: DomainEventBus, useValue: { emit: jest.fn() } },
        { provide: AuditService, useValue: { log: jest.fn() } },
        {
          provide: SecretsCryptoService,
          useValue: new SecretsCryptoService({ get: () => "" } as any),
        },
      ],
    }).compile();

    service = module.get(TaskService);
    jest
      .spyOn((service as any).logger, "warn")
      .mockImplementation(() => undefined);
  });

  it("槽位冲销抛 PG 21000：不 500，CANCELLED 已提交、kill 下发、新执行照常入队", async () => {
    await expect(service.trigger("t-1", {} as never)).resolves.toMatchObject({
      id: NEW_ID,
    });

    // 1) CANCELLED 终态已提交（先于槽位冲销）
    expect(cancelledSets).toHaveLength(1);
    expect(cancelledSets[0]).toMatchObject({
      status: ExecutionStatus.CANCELLED,
      errorMessage: "Task was covered by new trigger",
    });
    // 2) 确实触发了按地址冲销并命中 PG 21000
    expect(slotReleaseAttempts).toBe(1);
    expect((service as any).logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("best-effort slot release"),
    );
    // 3) kill 照常下发（透传被覆盖行的 executorId）
    expect(executorService.notifyExecutorKill).toHaveBeenCalledWith(
      COVERED_ID,
      DUP_ADDRESS,
      EXECUTOR_ID,
    );
    // 4) 新执行落库并入队（无 500）
    expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    expect(taskQueue.add).toHaveBeenCalledWith(
      "execute",
      { executionId: NEW_ID },
      expect.anything(),
    );
  });
});
