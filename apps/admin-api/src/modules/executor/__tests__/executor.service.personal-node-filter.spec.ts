import { randomUUID } from "node:crypto";

import { Task, TaskStatus } from "../../task/entities/task.entity";
import { TaskExecution } from "../../task/entities/task-execution.entity";
import { ExecutorService } from "../executor.service";

const OWNER_A = 101;
const OWNER_B = 102;

function makeService(
  repo: Record<string, jest.Mock>,
  execRepo: Record<string, jest.Mock>,
  queue: { add: jest.Mock },
  dataSource: { query: jest.Mock },
  audit: { log: jest.Mock },
): ExecutorService {
  return new ExecutorService(
    repo as never,
    execRepo as never,
    {} as never,
    {} as never,
    queue as never,
    {
      get: jest.fn((key: string) =>
        key === "executor.candidatePoolSize" ? 10 : undefined,
      ),
    } as never,
    {} as never,
    {} as never,
    {} as never,
    null,
    null,
    audit as never,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    dataSource as never,
  );
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-1",
    name: "C4-d retry",
    status: TaskStatus.ACTIVE,
    maxRetry: 3,
    retryDelay: 0,
    priority: 2,
    currentVersion: 1,
    params: {},
    executorId: randomUUID(),
    ownerUserId: OWNER_B,
    ...overrides,
  } as unknown as Task;
}

function makeExecution(): TaskExecution {
  return {
    id: "exec-1",
    retryCount: 0,
    params: {},
    triggerType: "stale_recovery",
  } as unknown as TaskExecution;
}

describe("ExecutorService · C4-d personal node filters", () => {
  it("scheduleRetryAfterRecovery：他人 personal 节点 → 不建行/不入队，审计并 warn", async () => {
    const execRepo = {
      create: jest.fn((input: unknown) => input),
      save: jest.fn(),
      delete: jest.fn(),
      update: jest.fn(),
    };
    const queue = { add: jest.fn() };
    const dataSource = {
      query: jest
        .fn()
        .mockResolvedValue([
          { id: "node-1", ownerUserId: OWNER_A, status: "online" },
        ]),
    };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const service = makeService(
      { find: jest.fn(), findOne: jest.fn() },
      execRepo,
      queue,
      dataSource,
      audit,
    );

    await service.scheduleRetryAfterRecovery(makeTask(), makeExecution());

    expect(execRepo.save).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "node.dispatch.denied",
        resource: "node",
        resourceId: "node-1",
      }),
    );
  });

  it("scheduleRetryAfterRecovery：owner 匹配 → 按原语义建行并入队", async () => {
    const execRepo = {
      create: jest.fn((input: unknown) => input),
      save: jest.fn(async (input: unknown) => ({
        ...(input as object),
        id: "exec-retry-1",
      })),
      delete: jest.fn(),
      update: jest.fn(),
    };
    const queue = { add: jest.fn().mockResolvedValue({ id: "job-1" }) };
    const dataSource = {
      query: jest
        .fn()
        .mockResolvedValue([
          { id: "node-1", ownerUserId: OWNER_A, status: "online" },
        ]),
    };
    const audit = { log: jest.fn() };
    const service = makeService(
      { find: jest.fn(), findOne: jest.fn() },
      execRepo,
      queue,
      dataSource,
      audit,
    );

    await service.scheduleRetryAfterRecovery(
      makeTask({ ownerUserId: OWNER_A }),
      makeExecution(),
    );

    expect(execRepo.save).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(audit.log).not.toHaveBeenCalled();
  });

  it("findFleetCandidates：fleet SQL 排除 personal 节点绑定的 executor", async () => {
    const repoFind = jest.fn().mockResolvedValue([]);
    const service = makeService(
      { find: repoFind, findOne: jest.fn() },
      {},
      { add: jest.fn() },
      { query: jest.fn() },
      { log: jest.fn() },
    );
    const task = {
      executorTags: null,
      executorAffinityTags: null,
      executorAntiAffinityTags: null,
      runtime: null,
      executorAppName: null,
      executorGroup: null,
    } as unknown as Task;

    await (
      service as unknown as {
        findFleetCandidates: (t: Task) => Promise<unknown>;
      }
    ).findFleetCandidates(task);

    const where = repoFind.mock.calls[0][0].where as {
      id: { type: string; getSql: (alias: string) => string };
    };
    expect(where.id.type).toBe("raw");
    const predicate = where.id.getSql("Executor.id");
    expect(predicate).toContain("node_personal");
    expect(predicate).toContain('"capability_profile"');
  });

  it("dispatch：pinned personal 节点 owner 不符 → 403，不进入候选评分", async () => {
    const repo = {
      find: jest.fn(),
      findOne: jest.fn().mockResolvedValue({
        id: "exec-personal",
        appName: "desk-A",
        status: "online",
        runningTaskCount: 0,
        maxConcurrentTasks: 10,
      }),
    };
    const dataSource = {
      query: jest.fn().mockResolvedValue([
        {
          executorId: "exec-personal",
          ownerUserId: OWNER_A,
          status: "online",
        },
      ]),
    };
    const service = makeService(repo, {}, { add: jest.fn() }, dataSource, {
      log: jest.fn(),
    });
    const task = makeTask({ ownerUserId: OWNER_B });
    const execution = { id: "exec-1", attemptSeq: 0 } as TaskExecution;

    await expect(service.dispatch(task, execution)).rejects.toMatchObject({
      errorCode: "PERSONAL_NODE_TASK_FORBIDDEN",
    });
  });

  it("dispatchBroadcast：personal 候选被剔除，空集 → NO_BROADCAST_EXECUTOR", async () => {
    const repo = {
      find: jest.fn().mockResolvedValue([
        {
          id: "exec-personal",
          appName: "desk-A",
          status: "online",
          runningTaskCount: 0,
        },
      ]),
      findOne: jest.fn(),
    };
    const dataSource = {
      query: jest.fn().mockResolvedValue([
        {
          executorId: "exec-personal",
          ownerUserId: OWNER_A,
          status: "online",
        },
      ]),
    };
    const service = makeService(repo, {}, { add: jest.fn() }, dataSource, {
      log: jest.fn(),
    });
    const task = {
      id: "task-broadcast",
      name: "C4-d broadcast",
      executeMode: "broadcast",
      executorAppName: null,
      executorGroup: null,
      executorTags: null,
      executorAffinityTags: null,
      executorAntiAffinityTags: null,
      runtime: null,
      runtimeVersion: null,
      ownerUserId: OWNER_B,
    } as unknown as Task;
    const execution = { id: "exec-1", mutexGroupId: null } as TaskExecution;

    await expect(
      service.dispatchBroadcast(task, execution),
    ).rejects.toMatchObject({ errorCode: "NO_BROADCAST_EXECUTOR" });
  });
});
