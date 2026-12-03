import { TaskService } from "../task.service";
import { Task } from "../entities/task.entity";
import { ExecutionStatus } from "../entities/task-execution.entity";

/**
 * Round 7 · task-31 ①：依赖扇出的**语句数**（N+1 / 扇出放大）。
 *
 * ## 量化口径（本文件唯一口径，前后对比都用它）
 *
 * 只数「扇出记账层」自己发起的语句：
 *   · 候选扫描：`taskRepo.createQueryBuilder("t")…getMany()`           1 条
 *   · prev lastTriggerTime 批读：`taskRepo.find(...)`                   1 条
 *   · 依赖闸：旧实现 `execRepo.find(...)` **每个下游 1 条**（+ 定向兜底
 *     `findOne` 每条）；新实现 `execRepo.createQueryBuilder("dep")…
 *     getMany()` **整批 1 条**
 *   · 依赖 claim：旧实现每个下游 1 条条件 UPDATE；新实现整批 1 条
 *   · 触发本身（`service.trigger`）在本文件被 stub 掉——它是每个下游**固有**
 *     的一次派发（不是 N+1 记账开销），不计入本节数字。
 *
 * 修复前（旧实现，逐任务；**实测**，不是推算）：
 *   W=0   → 1（仅扫描）
 *   W=1   → 2 + 1 + 1 = **4**
 *   W=2   → 2（固定）+ 2×1（闸 find）+ 2×1（claim）= **6**
 *   W=300 → 2（固定）+ 300 + 300 = **602**
 * 修复后（批读 + 单条批量 claim）：
 *   W=0 → 1（仅扫描；无下游即无闸、无 claim）           → 1
 *   W=1 → 2（固定）+ 1（批闸）+ 1（批 claim）           → **4**
 *   W=300 → 2 + 1 + 1 = **4**（与 W=1 相同，恒定）
 *
 * 反证：把 claim 改回逐任务循环 / 把闸改回逐任务 `find`，W=300 的用例
 * 立即被 4 顶红（602 vs 4）。
 */

type Repo = Record<string, jest.Mock>;

interface Counters {
  /** 到达数据库的语句数（find/findOne/getMany/execute/insert/save/update/query）。 */
  statements: number;
  /** 依赖闸的语句数（旧：find/findOne；新：dep QB getMany）。 */
  gate: number;
  /** claim 的 UPDATE 语句数。 */
  claim: number;
}

function makeCountingRepo(counters: Counters): Repo {
  return {
    find: jest.fn(async () => {
      counters.statements += 1;
      counters.gate += 1;
      return [];
    }),
    findOne: jest.fn(async () => {
      counters.statements += 1;
      counters.gate += 1;
      return null;
    }),
    update: jest.fn(async () => {
      counters.statements += 1;
      return { affected: 1 };
    }),
    save: jest.fn(async (x: unknown) => {
      counters.statements += 1;
      return x;
    }),
    insert: jest.fn(async () => {
      counters.statements += 1;
      return { identifiers: [] };
    }),
    create: jest.fn((x: unknown) => x),
  } as unknown as Repo;
}

/**
 * 依赖闸替身：
 *  · `find`（旧路径）返回「每个依赖一条最新执行」；
 *  · `createQueryBuilder("dep")`（新路径）返回 DISTINCT ON 链，结果相同。
 */
function makeExecRepo(
  counters: Counters,
  latestRows: Array<Record<string, unknown>>,
) {
  const repo = makeCountingRepo(counters);
  repo.find = jest.fn(async () => {
    counters.statements += 1;
    counters.gate += 1;
    return latestRows;
  });
  repo.findOne = jest.fn(async () => {
    counters.statements += 1;
    counters.gate += 1;
    return null;
  });
  repo.createQueryBuilder = jest.fn((alias?: string) => {
    const qb: Record<string, jest.Mock> = {
      select: jest.fn().mockReturnThis(),
      distinctOn: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      returning: jest.fn().mockReturnThis(),
      execute: jest.fn(async () => {
        counters.statements += 1;
        return { affected: 0, raw: [] };
      }),
      getMany: jest.fn(async () => {
        counters.statements += 1;
        if (alias === "dep") counters.gate += 1;
        return latestRows;
      }),
    };
    return qb;
  });
  return repo;
}

/** 任务仓储替身：候选扫描 + prev 批读 + claim 条件 UPDATE（内存模型）。 */
function makeTaskRepo(
  counters: Counters,
  candidates: Task[],
  taskState: Map<string, Date | null>,
) {
  const repo = makeCountingRepo(counters);
  repo.find = jest.fn(async (opts?: any) => {
    counters.statements += 1;
    const ids: string[] = (opts?.where?.id?._value as string[]) ?? [];
    return ids.map((id) => ({
      id,
      lastTriggerTime: taskState.get(id) ?? null,
    }));
  });
  repo.createQueryBuilder = jest.fn((alias?: string) => {
    if (alias === "t") {
      const qb: Record<string, jest.Mock> = {
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getMany: jest.fn(async () => {
          counters.statements += 1;
          return candidates;
        }),
      };
      return qb;
    }
    let ids: string[] = [];
    let claimedAt: Date | null = null;
    let windowStart: Date | null = null;
    const qb: Record<string, jest.Mock> = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn((patch: Record<string, unknown>) => {
        claimedAt = patch.lastTriggerTime as Date;
        return qb;
      }),
      where: jest.fn((_sql: string, params: Record<string, unknown>) => {
        // 兼容两种参数形态：旧实现逐任务 { id }；新实现批量 { ids }。
        ids = params.ids
          ? [...(params.ids as string[])]
          : params.id
            ? [params.id as string]
            : [];
        windowStart = params.windowStart as Date;
        return qb;
      }),
      andWhere: jest.fn().mockReturnThis(),
      returning: jest.fn().mockReturnThis(),
      execute: jest.fn(async () => {
        counters.statements += 1;
        counters.claim += 1;
        // 模拟 PG 单语句条件 UPDATE：逐行判定，行锁使并发批次串行化。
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
  });
  return repo;
}

const makeService = (opts: {
  candidates: Task[];
  latestRows: Array<Record<string, unknown>>;
  counters: Counters;
  taskState?: Map<string, Date | null>;
}) => {
  const taskState = opts.taskState ?? new Map<string, Date | null>();
  const taskRepo = makeTaskRepo(opts.counters, opts.candidates, taskState);
  const execRepo = makeExecRepo(opts.counters, opts.latestRows);
  const noop = {} as Repo;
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
  service.trigger = jest.fn(async () => undefined) as never;
  return { service, taskState };
};

/** W 个下游任务，各依赖上游 `up-1`。 */
const makeDownstreams = (w: number): Task[] =>
  Array.from({ length: w }, (_, i) => ({
    id: `t-down-${i}`,
    name: `down-${i}`,
    dependencies: { up: "up-1" },
    params: {},
    runOnUpstreamFailure: false,
  })) as unknown as Task[];

const run = async (service: TaskService) =>
  (
    service as unknown as {
      triggerDependentTasks: (
        completedTaskId: string,
        completedExecutionId?: string,
        completedStatus?: ExecutionStatus,
      ) => Promise<void>;
    }
  ).triggerDependentTasks("up-1", undefined, ExecutionStatus.SUCCESS);

describe("Round 7 · task-31 ① 依赖扇出：W 个下游的语句数（恒定 vs 2W）", () => {
  it("W=0：无下游 → 只有 1 条候选扫描，闸与 claim 都是 0 条", async () => {
    const counters: Counters = { statements: 0, gate: 0, claim: 0 };
    const { service } = makeService({
      candidates: [],
      latestRows: [],
      counters,
    });
    await run(service);
    expect(counters).toEqual({ statements: 1, gate: 0, claim: 0 });
  });

  it("W=1：固定 2 条 + 批闸 1 条 + 批 claim 1 条 = 4", async () => {
    const counters: Counters = { statements: 0, gate: 0, claim: 0 };
    const { service } = makeService({
      candidates: makeDownstreams(1),
      latestRows: [{ taskId: "up-1", status: ExecutionStatus.SUCCESS }],
      counters,
    });
    await run(service);
    expect(counters).toEqual({ statements: 4, gate: 1, claim: 1 });
  });

  it("W=2：仍然 4 条（旧实现是 6 条）——宽度 2 时批量就已不亏", async () => {
    const counters: Counters = { statements: 0, gate: 0, claim: 0 };
    const { service } = makeService({
      candidates: makeDownstreams(2),
      latestRows: [{ taskId: "up-1", status: ExecutionStatus.SUCCESS }],
      counters,
    });
    await run(service);
    // 旧实现：2 固定 + 2 闸 + 2 claim = 6；新实现：2 固定 + 1 + 1 = 4。
    expect(counters).toEqual({ statements: 4, gate: 1, claim: 1 });
    expect((service.trigger as jest.Mock).mock.calls).toHaveLength(2);
  });

  it("W=300：仍然 4 条（旧实现是 602 条）——语句数不随扇出宽度增长", async () => {
    const counters: Counters = { statements: 0, gate: 0, claim: 0 };
    const { service } = makeService({
      candidates: makeDownstreams(300),
      latestRows: [{ taskId: "up-1", status: ExecutionStatus.SUCCESS }],
      counters,
    });
    await run(service);
    // 反证：把 claim 改回逐任务 → claim=300；把闸改回逐任务 find → gate=300。
    expect(counters).toEqual({ statements: 4, gate: 1, claim: 1 });
    expect((service.trigger as jest.Mock).mock.calls).toHaveLength(300);
  });
});

describe("Round 7 · task-31 ① claim 竞争：两批并发，每行只允许一批命中", () => {
  it("两个并发 fan-out 抢同一批下游 → 每个下游恰好触发一次", async () => {
    const counters: Counters = { statements: 0, gate: 0, claim: 0 };
    const taskState = new Map<string, Date | null>();
    const { service } = makeService({
      candidates: makeDownstreams(3),
      latestRows: [{ taskId: "up-1", status: ExecutionStatus.SUCCESS }],
      counters,
      taskState,
    });
    // 用同一批仓储/同一 service 模拟两个并发回调：两次 triggerDependentTasks
    // 同时进入，claim 的原子条件 UPDATE 在 PG 里按行串行。
    await Promise.all([run(service), run(service)]);
    const triggers = (service.trigger as jest.Mock).mock.calls.map(
      (c) => c[0] as string,
    );
    expect(triggers.sort()).toEqual(["t-down-0", "t-down-1", "t-down-2"]);
    expect(triggers).toHaveLength(3);
  });
});
