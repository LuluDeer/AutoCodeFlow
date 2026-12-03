import { TaskService } from "../task.service";
import { Task } from "../entities/task.entity";
import { ExecutionStatus } from "../entities/task-execution.entity";

/**
 * R10 · task-36①：**同拍兄弟依赖的派发序**（Round 9 P2「提前一拍」的守卫）。
 *
 * ## 它钉的是什么
 *
 * 形态：A → (B, C)，且 **C 也依赖 B**（C 是批内兄弟依赖的下游）。B 有一条上一轮的
 * SUCCESS 执行。A 完成这一拍，B、C 一起成为候选。
 *
 * 正确语义：本拍只派 B；C 必须等 B **本轮**完成（由 B 的回调再扇出）。
 *
 * 修复前的失败模式：C 走 sibling 分支的「单任务二次判定」，它读的是**当时的**库
 * 状态。若 C 排在 B 之前被判定，B 本轮的 PENDING 行还没落地 ⇒ C 读到 B 上一轮的
 * SUCCESS ⇒ **提前一拍**把 C 派出去。`candidateTasks` 没有 ORDER BY ⇒ 结果取决于
 * 行序（Round 9 首版 6 次重复测到 1/6 次提前触发）。
 *
 * 修复：`resolveDependencyFanoutBatch` 返回 `orderedIds`（批内拓扑序，依赖先于被
 * 依赖者），`triggerDependentTasks` 按它派发。本文件把候选行序**钉成最不利的一序**
 * （C 在前），因此用例是**确定性**的：修复在 ⇒ 绿；修复被还原 ⇒ 稳定红（不靠概率）。
 *
 * ## 为什么这条用例在单测层而不是真 PG 层
 *
 * 真 PG 里 `candidateTasks` 的行序由执行计划决定，无法稳定构造「C 先」；而本用例要
 * 断言的恰恰是「行序不影响结论」。用内存替身把行序钉死，才谈得上「稳定红」。
 * 真 PG 侧的两序对照见 `test/dependency-fanout-real-pg.e2e-spec.ts` 的
 * 「R10 两序一致」（那里用真实出口 `resolveDependencyClaimForTask` 跑两序）。
 *
 * ## 内存替身必须模拟的三件事（否则用例是空断言）
 *
 * ① `DISTINCT ON (taskId)` 批读：每个依赖取 createdAt 最新的**非 synthetic** 行；
 * ② 单任务闸 `find` + `findOne`：同一张内存表，同口径（synthetic=false，倒序）；
 * ③ `trigger` 会**落一条 PENDING 行**——这正是「兄弟这一拍已开跑」的唯一证据，
 *    也是修复前后结论分叉的根源。缺了它，两序都会判 C 可派，用例恒红而非恒绿。
 */

/** 一条内存执行行（只需闸读用到的列）。 */
interface ExecRow {
  id: string;
  taskId: string;
  status: string;
  synthetic: boolean;
  createdAt: number;
}

type AnyRepo = Record<string, jest.Mock>;

/**
 * 内存执行表 + 两种读形态（批读 QB / 单任务 find+findOne）。
 *
 * 与生产查询同口径：`synthetic = false`；按 `createdAt DESC, id DESC` 取最新。
 */
function makeExecRepo(rows: ExecRow[]) {
  const latestOf = (taskId: string): ExecRow | null => {
    const hit = rows
      .filter((r) => r.taskId === taskId && !r.synthetic)
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
    return hit[0] ?? null;
  };
  const repo: AnyRepo = {
    find: jest.fn(async (opts?: any) => {
      // 单任务闸的主扫描：where.taskId = In([...])，倒序，take。
      const ids: string[] = (opts?.where?.taskId?._value as string[]) ?? [];
      const out: ExecRow[] = [];
      for (const id of ids) {
        const row = latestOf(id);
        if (row) out.push(row);
      }
      return out.sort((a, b) => b.createdAt - a.createdAt);
    }),
    findOne: jest.fn(async (opts?: any) => {
      const id = opts?.where?.taskId as string;
      return latestOf(id);
    }),
    createQueryBuilder: jest.fn((alias?: string) => {
      if (alias !== "dep") throw new Error(`unexpected alias ${alias}`);
      let ids: string[] = [];
      const qb: AnyRepo = {
        select: jest.fn().mockReturnThis(),
        distinctOn: jest.fn().mockReturnThis(),
        where: jest.fn((_sql: string, params: Record<string, unknown>) => {
          ids = [...(params.ids as string[])];
          return qb;
        }),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        getMany: jest.fn(async () => {
          const out: ExecRow[] = [];
          for (const id of ids) {
            const row = latestOf(id);
            if (row) out.push(row);
          }
          return out;
        }),
      };
      return qb;
    }),
  };
  return repo;
}

/** 任务仓储替身：候选扫描（行序可控）+ prev 批读 + 批量 claim 条件 UPDATE。 */
function makeTaskRepo(candidates: Task[], taskState: Map<string, Date | null>) {
  const repo: AnyRepo = {
    find: jest.fn(async (opts?: any) => {
      const ids: string[] = (opts?.where?.id?._value as string[]) ?? [];
      return ids.map((id) => ({
        id,
        lastTriggerTime: taskState.get(id) ?? null,
      }));
    }),
    createQueryBuilder: jest.fn((alias?: string) => {
      if (alias === "t") {
        const qb: AnyRepo = {
          select: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          // ⚠️ 行序在这里钉死：生产查询**没有 ORDER BY**，这里取最不利的一序。
          getMany: jest.fn(async () => candidates),
        };
        return qb;
      }
      let ids: string[] = [];
      let claimedAt: Date | null = null;
      let windowStart: Date | null = null;
      const qb: AnyRepo = {
        update: jest.fn().mockReturnThis(),
        set: jest.fn((patch: Record<string, unknown>) => {
          claimedAt = patch.lastTriggerTime as Date;
          return qb;
        }),
        where: jest.fn((_sql: string, params: Record<string, unknown>) => {
          ids = [...((params.ids as string[]) ?? [])];
          windowStart = params.windowStart as Date;
          return qb;
        }),
        returning: jest.fn().mockReturnThis(),
        execute: jest.fn(async () => {
          const winners: string[] = [];
          for (const id of ids) {
            const prev = taskState.get(id) ?? null;
            if (
              prev === null ||
              prev.getTime() < (windowStart as Date).getTime()
            ) {
              taskState.set(id, claimedAt as Date);
              winners.push(id);
            }
          }
          return {
            affected: winners.length,
            raw: winners.map((id) => ({ id })),
          };
        }),
      };
      return qb;
    }),
  };
  return repo;
}

interface Harness {
  service: TaskService;
  /** 按**实际派发顺序**记录被触发的任务 id。 */
  triggered: string[];
  rows: ExecRow[];
}

/**
 * 造一个扇出路径上「真循环 + 真出口」的 TaskService，只有 I/O 是内存替身。
 *
 * `candidateOrder` 决定 `candidateTasks` 返回的行序（用例据此构造最不利一序）。
 */
function buildHarness(candidateOrder: "bFirst" | "cFirst"): Harness {
  const rows: ExecRow[] = [];
  const taskState = new Map<string, Date | null>();
  const ids = {
    a: "task-a",
    b: "task-b",
    c: "task-c",
  };
  // A 本轮完成（扇出的起因）：B、C 的共同依赖。
  rows.push({
    id: "exec-a",
    taskId: ids.a,
    status: ExecutionStatus.SUCCESS,
    synthetic: false,
    createdAt: Date.now() - 1_000,
  });
  // B 有一条**上一轮**的 SUCCESS（1 小时前）——这正是「C 读到旧成功」的来源。
  rows.push({
    id: "exec-b-old",
    taskId: ids.b,
    status: ExecutionStatus.SUCCESS,
    synthetic: false,
    createdAt: Date.now() - 3_600_000,
  });

  const bTask = {
    id: ids.b,
    name: "B",
    dependencies: { A: ids.a },
    params: {},
    runOnUpstreamFailure: false,
  } as unknown as Task;
  const cTask = {
    id: ids.c,
    name: "C",
    dependencies: { A: ids.a, B: ids.b },
    params: {},
    runOnUpstreamFailure: false,
  } as unknown as Task;
  const candidates =
    candidateOrder === "bFirst" ? [bTask, cTask] : [cTask, bTask];

  const execRepo = makeExecRepo(rows);
  const taskRepo = makeTaskRepo(candidates, taskState);
  const noop = {} as AnyRepo;
  const service = new TaskService(
    taskRepo as never,
    execRepo as never,
    noop as never,
    noop as never,
    { add: jest.fn() } as never,
    {} as never,
    { stop: jest.fn(), scheduleOne: jest.fn() } as never,
    {} as never,
    {} as never,
    { get: jest.fn() } as never,
    {} as never,
    { emit: jest.fn(), on: jest.fn(), off: jest.fn() } as never,
    {} as never,
    null as never,
    null as never,
    null as never,
    null as never,
    null as never,
  );

  const triggered: string[] = [];
  // 生产 trigger 的关键副作用在这里复现：**落一条 PENDING 行**。
  // 没有它，「兄弟这一拍已开跑」这件事在内存里不存在 ⇒ 两序都会判 C 可派。
  service.trigger = jest.fn(async (id: string) => {
    triggered.push(id);
    rows.push({
      id: `exec-${id}-${rows.length}`,
      taskId: id,
      status: ExecutionStatus.PENDING,
      synthetic: false,
      createdAt: Date.now(),
    });
    return undefined;
  }) as never;

  return { service, triggered, rows };
}

const runFanout = async (service: TaskService) =>
  (
    service as unknown as {
      triggerDependentTasks: (
        a: string,
        b?: string,
        c?: ExecutionStatus,
      ) => Promise<void>;
    }
  ).triggerDependentTasks("task-a", undefined, ExecutionStatus.SUCCESS);

describe("R10 · task-36① 同拍兄弟依赖：派发序与候选行序无关（两序都只派 B）", () => {
  it("行序 [B, C]：只派 B，C 等 B 本轮完成", async () => {
    const h = buildHarness("bFirst");
    await runFanout(h.service);
    expect(h.triggered).toEqual(["task-b"]);
  });

  it("行序 [C, B]（最不利一序）：**仍然**只派 B —— 修复前这里会派 C", async () => {
    const h = buildHarness("cFirst");
    await runFanout(h.service);
    // 修复前：C 的二次判定在 B 的 trigger 之前 ⇒ 读到 B 上一轮 SUCCESS ⇒ 派 C。
    // 修复后：orderedIds 把 B 排在 C 前 ⇒ C 的判定看到 B 本轮的 PENDING ⇒ 不派。
    expect(h.triggered).toEqual(["task-b"]);
  });

  it("两序结论**逐字相同**（这一条就是「提前一拍」不再复现的判据）", async () => {
    const bFirst = buildHarness("bFirst");
    await runFanout(bFirst.service);
    const cFirst = buildHarness("cFirst");
    await runFanout(cFirst.service);
    expect(cFirst.triggered).toEqual(bFirst.triggered);
    expect(bFirst.triggered).toEqual(["task-b"]);
  });

  it("反证（内存层）：跳过 orderedIds、按候选行序派发 ⇒ 「C 先」稳定把 C 提前一拍派出去", async () => {
    // 把生产循环换回修复前的形态（`for (const task of dependentTasks)`）——
    // 这里用同一份替身直接重放那一序，证明上一条不是空断言。
    const h = buildHarness("cFirst");
    const { resolveDependencyClaimForTask, resolveDependencyFanoutBatch } =
      await import("../dependency-claim.util");
    const execRepo = (h.service as unknown as { execRepo: unknown }).execRepo;
    const taskRepo = (h.service as unknown as { taskRepo: unknown }).taskRepo;
    const cTask = {
      id: "task-c",
      dependencies: { A: "task-a", B: "task-b" },
      acceptFailure: false,
    };
    const bTask = {
      id: "task-b",
      dependencies: { A: "task-a" },
      acceptFailure: false,
    };
    const batch = await resolveDependencyFanoutBatch({
      taskRepo: taskRepo as never,
      execRepo: execRepo as never,
      tasks: [cTask, bTask],
      windowMs: 10_000,
      logger: { warn: () => undefined },
    });
    const preFixOrder: string[] = [];
    // ⚠️ 修复前的循环体：按**候选行序**（[C, B]）而不是 `batch.orderedIds`。
    for (const task of [cTask, bTask]) {
      const claimedAt = await resolveDependencyClaimForTask({
        task,
        batch,
        taskRepo: taskRepo as never,
        execRepo: execRepo as never,
        windowMs: 10_000,
      });
      if (claimedAt) preFixOrder.push(task.id);
    }
    // 修复前：C 先被判、读到 B 上一轮 SUCCESS ⇒ C 被**提前一拍**派发（且排在 B 之前）。
    // 修复后 `orderedIds` = [B, C] ⇒ 上面两条用例的结论是 ["task-b"]，C 根本不出现。
    expect(preFixOrder).toEqual(["task-c", "task-b"]);
    expect(batch.orderedIds).toEqual(["task-b", "task-c"]);
  });
});
