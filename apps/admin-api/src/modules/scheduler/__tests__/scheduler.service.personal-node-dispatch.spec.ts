import { randomUUID } from "node:crypto";

import {
  Task,
  TaskStatus,
  TaskTriggerType,
  BlockStrategy,
} from "../../task/entities/task.entity";
import { ExecutionStatus } from "../../task/entities/task-execution.entity";
import { SchedulerService } from "../scheduler.service";
import { SchedulerMetricsService } from "../scheduler-metrics.service";

const OWNER_A = 101;
const OWNER_B = 102;

interface Harness {
  service: SchedulerService;
  task: Task;
  taskRepo: {
    findOne: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  execRepo: {
    create: jest.Mock;
    save: jest.Mock;
    find: jest.Mock;
    count: jest.Mock;
    update: jest.Mock;
  };
  queue: { add: jest.Mock };
  dataSource: { query: jest.Mock };
  audit: { log: jest.Mock };
}

function makeHarness(overrides: Partial<Task> = {}): Harness {
  const task = {
    id: "task-1",
    name: "C4-c task",
    status: TaskStatus.ACTIVE,
    triggerType: TaskTriggerType.CRON,
    cronExpression: "* * * * *",
    maintenanceWindows: null,
    timezone: null,
    blockStrategy: BlockStrategy.SERIAL,
    params: {},
    maxRetry: 3,
    retryDelay: 0,
    priority: 2,
    currentVersion: 1,
    applicationId: null,
    executorId: randomUUID(),
    ownerUserId: OWNER_B,
    ...overrides,
  } as unknown as Task;
  const taskRepo = {
    findOne: jest.fn().mockResolvedValue(task),
    createQueryBuilder: jest.fn(() => ({
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    })),
  };
  const execRepo = {
    create: jest.fn((input: unknown) => input),
    save: jest.fn(async (input: unknown) => ({
      ...(input as object),
      id: "exec-1",
      status: ExecutionStatus.PENDING,
    })),
    find: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  const queue = { add: jest.fn().mockResolvedValue({ id: "job-1" }) };
  const dataSource = {
    query: jest.fn().mockResolvedValue([]),
    createQueryBuilder: jest.fn(),
    transaction: jest.fn(),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const service = new SchedulerService(
    taskRepo as never,
    execRepo as never,
    queue as never,
    {
      acquireLock: jest.fn().mockResolvedValue({
        key: "task:trigger:task-1",
        lockId: "lock-1",
        ttlMs: 60_000,
        released: false,
        release: jest.fn(),
      }),
    } as never,
    dataSource as never,
    new SchedulerMetricsService(),
    { notifyExecutorKill: jest.fn() } as never,
    { get: jest.fn() } as never,
    null,
    audit as never,
  );
  return { service, task, taskRepo, execRepo, queue, dataSource, audit };
}

describe("SchedulerService · C4-c personal node dispatch gate", () => {
  it("B 的 pinned 任务命中 A 的 personal 节点 → enqueue 返回 null，零执行行/入队，审计一次", async () => {
    const h = makeHarness();
    h.dataSource.query.mockResolvedValue([
      { id: "node-1", ownerUserId: OWNER_A },
    ]);

    const result = await h.service.enqueue(h.task, "cron");

    expect(result).toBeNull();
    expect(h.execRepo.save).not.toHaveBeenCalled();
    expect(h.queue.add).not.toHaveBeenCalled();
    expect(h.audit.log).toHaveBeenCalledTimes(1);
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "node.dispatch.denied",
        resource: "node",
        resourceId: "node-1",
        detail: expect.objectContaining({
          taskId: h.task.id,
          taskOwnerUserId: OWNER_B,
          nodeOwnerUserId: OWNER_A,
        }),
      }),
    );
  });

  it("A 自己的 pinned 任务 → 正常入队", async () => {
    const h = makeHarness({ ownerUserId: OWNER_A });
    h.dataSource.query.mockResolvedValue([
      { id: "node-1", ownerUserId: OWNER_A },
    ]);

    const result = await h.service.enqueue(h.task, "cron");

    expect(result).toMatchObject({
      id: "exec-1",
      status: ExecutionStatus.PENDING,
    });
    expect(h.execRepo.save).toHaveBeenCalledTimes(1);
    expect(h.queue.add).toHaveBeenCalledTimes(1);
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it("未绑定节点 / shared 节点（helper 查询返回空）→ 正常入队", async () => {
    for (let i = 0; i < 2; i += 1) {
      const h = makeHarness();
      h.dataSource.query.mockResolvedValue([]);

      const result = await h.service.enqueue(h.task, "cron");

      expect(result).toMatchObject({ id: "exec-1" });
      expect(h.queue.add).toHaveBeenCalledTimes(1);
      expect(h.audit.log).not.toHaveBeenCalled();
    }
  });

  it("非 PERSONAL_NODE_TASK_FORBIDDEN 的错误照旧抛出", async () => {
    const h = makeHarness();
    h.dataSource.query.mockRejectedValue(new Error("db down"));

    await expect(h.service.enqueue(h.task, "cron")).rejects.toThrow("db down");
    expect(h.queue.add).not.toHaveBeenCalled();
  });
});
