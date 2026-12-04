import { ExecutionStatus } from "../entities/task-execution.entity";
import type { Task } from "../entities/task.entity";
import {
  TaskService,
  buildUpstreamCancellationMessage,
  type UpstreamExecutionContext,
} from "../task.service";

/**
 * 审计 R4（`docs/archive/audits/2026-12-01-optimization/api-runtime-round2.md` §R4）：
 * `recordCancelledDependentExecutions` 的建行从「扇出宽度 W 次串行
 * `save(create(...))`」改为「先在内存里构造行数组，再按 chunk `insert()`」。
 *
 * 这里的断言口径刻意钉在**往返次数**而不是「结果看起来对不对」：
 *   · 往返 = `execRepo.insert()` 的调用次数（一次调用 = 一条
 *     `INSERT INTO task_executions ... VALUES (...),(...)`，PG 单语句多值）；
 *   · 反证面 = `execRepo.save()` 必须**一次都不被调用**——旧实现在 W=600 时是
 *     600 次；任何「回退成逐行 save」的改动会让 a) 的 `insert` 次数（2）与
 *     `save` 次数（0）同时变红。
 *
 * 另一半是**行内容逐字比对**：批量写最容易悄悄丢字段（少一列 ⇒ 该列落 DB
 * 默认；多一列 ⇒ 多写一列）。故每行都比对 (1) 键集合完全等于旧实现写的那 7 个
 * 键、(2) 每个键的值、(3) `errorMessage` 与 `buildUpstreamCancellationMessage`
 * 的产出逐字相等。`failureReason` / `startTime` / `params` / `result` /
 * `executorAddress` / `exitCode` 在旧实现里**根本没有写进 payload**（只进
 * errorMessage 文本），故也不许出现在批量行里。
 */

const UPSTREAM_TASK_ID = "t-upstream";
const UPSTREAM_EXEC_ID = "exec-upstream-1";
/** 与生产 / `execution-log.collaborator.ts` 同口径。 */
const CHUNK = 500;

/** 旧实现写进 `create()` 的键全集——批量路径必须**逐字**相同。 */
const ROW_KEYS = [
  "taskId",
  "taskName",
  "status",
  "triggerType",
  "synthetic",
  "endTime",
  "errorMessage",
] as const;

const CTX: UpstreamExecutionContext = {
  executionId: UPSTREAM_EXEC_ID,
  status: ExecutionStatus.FAILED,
  result: null,
  errorMessage: "step 3/5 failed: npm run build exited 2",
  failureReason: "script_error",
  startTime: new Date(1_700_000_000_000),
  endTime: new Date(1_700_000_030_000),
  duration: 30_000,
  executorAddress: "10.0.0.8:9000",
  exitCode: 2,
};

const ALIAS = (index: number) => `build-${index}`;

/** 建一个下游任务：多数只有一条指向上游的边，每 7 个掺一条无关边（验依赖键定位）。 */
function makeTask(index: number): Task {
  const dependencies: Record<string, string> =
    index % 7 === 3
      ? { "unrelated-alias": "t-other", [ALIAS(index)]: UPSTREAM_TASK_ID }
      : { [ALIAS(index)]: UPSTREAM_TASK_ID };
  return {
    id: `t-down-${index}`,
    name: `downstream-${index}`,
    dependencies,
    runOnUpstreamFailure: false,
  } as unknown as Task;
}

type Row = Record<string, unknown>;

/**
 * 仓储替身：只建模本方法消费的四个面（find / create / insert / save）。
 * `create` 返回浅拷贝——批量路径若忘记把某一行的字段带上，逐字比对会红。
 */
function makeExecRepo(openRows: Row[] = []) {
  const insertChunks: Row[][] = [];
  const savedRows: Row[] = [];
  const repo = {
    find: jest.fn(async (_opts?: Row): Promise<Row[]> => openRows),
    create: jest.fn((payload: Row): Row => ({ ...payload })),
    insert: jest.fn(async (chunk: Row[]): Promise<Row> => {
      insertChunks.push([...chunk]);
      return { identifiers: [], generatedMaps: [], raw: [] };
    }),
    save: jest.fn(async (row: Row): Promise<Row> => {
      savedRows.push(row);
      return row;
    }),
  };
  return { repo, insertChunks, savedRows };
}

/** 私有方法可被真实调用：只注入 `execRepo` 与 `logger`，不走 DI。 */
function buildService(execRepo: unknown) {
  return Object.assign(
    Object.create(TaskService.prototype) as Record<string, any>,
    {
      execRepo,
      logger: {
        log: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
        verbose: jest.fn(),
      },
    },
  );
}

async function record(
  service: Record<string, any>,
  tasks: Task[],
  upstreamContext: UpstreamExecutionContext | null = CTX,
) {
  await service["recordCancelledDependentExecutions"]({
    tasks,
    upstreamTaskId: UPSTREAM_TASK_ID,
    upstreamStatus: ExecutionStatus.FAILED,
    upstreamExecutionId: UPSTREAM_EXEC_ID,
    upstreamContext,
  });
}

/** 旧实现的逐行 payload（用于逐字比对；算法与旧循环内部完全一致）。 */
function expectedRow(task: Task) {
  const dependencyKeys = Object.entries(task.dependencies ?? {})
    .filter(([, depId]) => depId === UPSTREAM_TASK_ID)
    .map(([alias]) => alias);
  return {
    taskId: task.id,
    taskName: task.name,
    status: ExecutionStatus.CANCELLED,
    triggerType: "dependency",
    synthetic: true,
    errorMessage: buildUpstreamCancellationMessage({
      upstreamTaskId: UPSTREAM_TASK_ID,
      upstreamStatus: ExecutionStatus.FAILED,
      executionId: UPSTREAM_EXEC_ID,
      dependencyKeys,
      errorMessage: CTX.errorMessage,
      failureReason: CTX.failureReason,
      exitCode: CTX.exitCode,
    }),
  };
}

/** 断言单行与旧实现逐字一致（键集合 + 每个值 + endTime 形态）。 */
function expectRowMatchesLegacy(row: Row, task: Task) {
  expect(Object.keys(row).sort()).toEqual([...ROW_KEYS].sort());
  const expected = expectedRow(task);
  expect(row["taskId"]).toBe(expected.taskId);
  expect(row["taskName"]).toBe(expected.taskName);
  expect(row["status"]).toBe(expected.status);
  expect(row["triggerType"]).toBe(expected.triggerType);
  expect(row["synthetic"]).toBe(expected.synthetic);
  expect(row["endTime"]).toBeInstanceOf(Date);
  expect(row["errorMessage"]).toBe(expected.errorMessage);
  // 旧实现从未设置这些（在途执行才有的字段）：批量路径也不许凭空补。
  for (const absent of [
    "startTime",
    "params",
    "result",
    "executorAddress",
    "exitCode",
    "failureReason",
  ]) {
    expect(row).not.toHaveProperty(absent);
  }
}

describe("R4 · 取消下游批量 insert", () => {
  it("a) W=600 ⇒ INSERT 语句 2 次（500+100）、600 行逐字一致、save 0 次", async () => {
    const tasks = Array.from({ length: 600 }, (_, i) => makeTask(i));
    const { repo, insertChunks, savedRows } = makeExecRepo();
    const service = buildService(repo);

    await record(service, tasks);

    // 往返次数：旧实现 600 次 save ⇒ 现在 2 次 insert。
    expect(repo.insert).toHaveBeenCalledTimes(2);
    expect(repo.save).not.toHaveBeenCalled();
    expect(savedRows).toHaveLength(0);

    // chunk 切法：500 + 100（与 execution-log.collaborator.ts 的 CHUNK 同口径）。
    expect(insertChunks.map((chunk) => chunk.length)).toEqual([
      CHUNK,
      600 - CHUNK,
    ]);
    // 空 chunk 绝不许发（TypeORM 对空 values 直接抛，且白费一次往返）。
    for (const chunk of insertChunks) expect(chunk.length).toBeGreaterThan(0);

    const rows = insertChunks.flat();
    expect(rows).toHaveLength(600);
    // create() 仍逐行调用（id 由 TypeORM 客户端 uuid 生成，次数与旧实现相同）。
    expect(repo.create).toHaveBeenCalledTimes(600);

    rows.forEach((row, index) => {
      const task = tasks[index]!;
      expect(row["taskId"]).toBe(task.id); // 顺序保持输入顺序
      expectRowMatchesLegacy(row, task);
    });

    // 抽样钉死「依赖键定位」没被批量重构改坏（第 3 个是双上游任务）。
    expect(rows[3]!["errorMessage"]).toContain(`依赖键：${ALIAS(3)}`);
    expect(rows[3]!["errorMessage"]).not.toContain("unrelated-alias");
    expect(rows[4]!["errorMessage"]).toContain(`依赖键：${ALIAS(4)}`);
    // 上游原因三个要素仍写进 errorMessage（G2 的「不许丢这一维」）。
    expect(rows[0]!["errorMessage"]).toContain("failureReason=script_error");
    expect(rows[0]!["errorMessage"]).toContain("exitCode=2");
    expect(rows[0]!["errorMessage"]).toContain(CTX.errorMessage as string);
  });

  it("b) W=3 ⇒ INSERT 语句 1 次、save 0 次、3 行逐字一致", async () => {
    const tasks = Array.from({ length: 3 }, (_, i) => makeTask(i));
    const { repo, insertChunks, savedRows } = makeExecRepo();
    const service = buildService(repo);

    await record(service, tasks);

    expect(repo.insert).toHaveBeenCalledTimes(1);
    expect(repo.save).not.toHaveBeenCalled();
    expect(savedRows).toHaveLength(0);
    expect(insertChunks).toHaveLength(1);
    expect(insertChunks[0]).toHaveLength(3);
    insertChunks[0]!.forEach((row, index) =>
      expectRowMatchesLegacy(row, tasks[index]!),
    );
  });

  it("b2) 恰好 W=500 仍是一次往返（边界不多发一条空 chunk）", async () => {
    const tasks = Array.from({ length: CHUNK }, (_, i) => makeTask(i));
    const { repo, insertChunks } = makeExecRepo();
    const service = buildService(repo);

    await record(service, tasks);

    expect(repo.insert).toHaveBeenCalledTimes(1);
    expect(insertChunks.map((chunk) => chunk.length)).toEqual([CHUNK]);
  });

  it("b3) 在途判定保留：在途下游不建行，其余行数不变（W=600 仍 2 次）", async () => {
    const tasks = Array.from({ length: 600 }, (_, i) => makeTask(i));
    // 前 5 个下游有在途执行（pending/running/waiting 任一）⇒ 不建 cancelled 行。
    const openRows = tasks
      .slice(0, 5)
      .map((task) => ({ taskId: task.id, status: ExecutionStatus.RUNNING }));
    const { repo, insertChunks } = makeExecRepo(openRows);
    const service = buildService(repo);

    await record(service, tasks);

    const rows = insertChunks.flat();
    expect(rows).toHaveLength(595);
    expect(insertChunks.map((chunk) => chunk.length)).toEqual([CHUNK, 95]);
    for (const inFlight of tasks.slice(0, 5)) {
      expect(rows.some((row) => row["taskId"] === inFlight.id)).toBe(false);
    }
    expect(repo.insert).toHaveBeenCalledTimes(2);
    // 行序仍是输入顺序：第一条应是第 6 个任务。
    expect(rows[0]!["taskId"]).toBe(tasks[5]!.id);
  });

  it("b4) 全部在途 ⇒ 一次 insert 都不发（不许发空 batch）", async () => {
    const tasks = Array.from({ length: 4 }, (_, i) => makeTask(i));
    const openRows = tasks.map((task) => ({
      taskId: task.id,
      status: ExecutionStatus.PENDING,
    }));
    const { repo } = makeExecRepo(openRows);
    const service = buildService(repo);

    await record(service, tasks);

    expect(repo.insert).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("b5) 空下游列表：早退，不查库不发语句（旧行为不变）", async () => {
    const { repo } = makeExecRepo();
    const service = buildService(repo);

    await record(service, []);

    expect(repo.find).not.toHaveBeenCalled();
    expect(repo.insert).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("b6) 在途查询失败 ⇒ 按「无在途」放行（旁路损失不许拖垮整批），行数不变", async () => {
    const tasks = Array.from({ length: 3 }, (_, i) => makeTask(i));
    const { repo, insertChunks } = makeExecRepo();
    repo.find.mockImplementationOnce(async () => {
      throw new Error("pg down");
    });
    const service = buildService(repo);

    await record(service, tasks);

    expect(insertChunks.flat()).toHaveLength(3);
    expect(repo.insert).toHaveBeenCalledTimes(1);
  });

  it("b7) 上游上下文缺省时仍走 loadUpstreamContext（读取位置不变），且只读一次", async () => {
    const tasks = Array.from({ length: 2 }, (_, i) => makeTask(i));
    const { repo, insertChunks } = makeExecRepo();
    const service = buildService(repo);
    const load = jest.fn(async () => CTX);
    service["loadUpstreamContext"] = load;

    await record(service, tasks, null);

    expect(load).toHaveBeenCalledTimes(1);
    expect(insertChunks.flat()).toHaveLength(2);
  });

  it("c) 反证：断言口径能抓住「回退成逐行 save」（save=W 时本断言必红）", async () => {
    // 用一个显式的「旧实现替身」走同一套断言，证明计数器确实区分两条路径：
    // 旧路径 insert=0 / save=W。若生产代码回退，a) 的 insert===2 与 save===0
    // 必然同时失败（不是「恰好也能过」的弱断言）。
    const tasks = Array.from({ length: 600 }, (_, i) => makeTask(i));
    const { repo, insertChunks, savedRows } = makeExecRepo();
    for (const task of tasks) {
      await repo.save(
        repo.create({ ...expectedRow(task), endTime: new Date() }),
      );
    }

    expect(repo.save).toHaveBeenCalledTimes(600);
    expect(repo.insert).not.toHaveBeenCalled();
    expect(insertChunks).toHaveLength(0);
    expect(savedRows).toHaveLength(600);
    // 这正是 a) 里两条断言（insert===2 / save===0）在任何回退下都会变红的原因。
  });
});
