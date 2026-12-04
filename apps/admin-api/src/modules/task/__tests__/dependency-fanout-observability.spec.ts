import { TaskService } from "../task.service";
import { Task } from "../entities/task.entity";
import { ExecutionStatus } from "../entities/task-execution.entity";
import {
  ClaimExecutionWatch,
  CLAIM_WITHOUT_EXECUTION_PREFIX,
  CROSS_INSTANCE_CLAIM_PREFIX,
  MAX_LISTED_FINDINGS,
  collectClaimWithoutExecution,
  collectCrossInstanceClaims,
  collectFanoutWatchIds,
  formatClaimWithoutExecutionWarning,
  formatCrossInstanceClaimWarning,
} from "../dependency-fanout-observability.util";

/**
 * R14 · task-54（P2）—— 批次号缓解 ①：**「本拍刚 claim 了某个兄弟、但该兄弟的执行行
 * 还没落」的显式 warn**。
 *
 * ## 本文件钉住的三件事
 *
 * ① **有牙**：造「兄弟刚 claim、执行行未落」的夹具 ⇒ 恰好**一条** warn，且文案含
 *    downstream task id / 被 claim 的兄弟 id / claim 时间 / 状态。
 * ② **不误报**：控制组（兄弟正常触发、执行行已落）⇒ **零** warn。
 * ③ **不刷屏**：一次扇出里 W 个下游都命中 ⇒ 仍然只有**一条** warn（汇总条数），
 *    不是 W 条。
 *
 * ## 反证（删掉 warn ⇒ 红）
 *
 * 见最后一个 describe：把 `ClaimExecutionWatch.warn()` 换成空实现（等价于「删掉
 * warn 调用」），① 的断言必须失败。这条反证**不需要改生产代码**——`warn()` 是
 * 观测的唯一出口，把它变成 no-op 就是「日志被删掉」的最小形态。
 *
 * ## 为什么这里能跑真 `triggerDependentTasks`
 *
 * 与 `dependency-fanout-batch.spec.ts` 同款：内存仓储替身 + 真 `TaskService`，
 * 语句计数也由那份 spec 钉住（本文件只判日志面，不重复数语句）。
 */

type Repo = Record<string, jest.Mock>;

interface Counters {
  statements: number;
}

function makeTaskRepo(
  counters: Counters,
  candidates: Task[],
  taskState: Map<string, Date | null>,
) {
  const repo: Repo = {
    find: jest.fn(async (opts?: any) => {
      counters.statements += 1;
      const ids: string[] = (opts?.where?.id?._value as string[]) ?? [];
      return ids.map((id) => ({
        id,
        lastTriggerTime: taskState.get(id) ?? null,
      }));
    }),
    createQueryBuilder: jest.fn((alias?: string) => {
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

function makeExecRepo(
  counters: Counters,
  latestRows: Array<Record<string, unknown>>,
) {
  const repo: Repo = {
    find: jest.fn(async () => {
      counters.statements += 1;
      return latestRows;
    }),
    findOne: jest.fn(async () => {
      counters.statements += 1;
      return null;
    }),
    createQueryBuilder: jest.fn(() => {
      const qb: Record<string, jest.Mock> = {
        select: jest.fn().mockReturnThis(),
        distinctOn: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn(async () => {
          counters.statements += 1;
          return latestRows;
        }),
      };
      return qb;
    }),
  };
  return repo;
}

interface LoggerSpy {
  log: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
  debug: jest.Mock;
  verbose: jest.Mock;
}

function makeService(opts: {
  candidates: Task[];
  latestRows: Array<Record<string, unknown>>;
  counters: Counters;
  taskState?: Map<string, Date | null>;
  failTriggerFor?: Set<string>;
}): { service: TaskService; logger: LoggerSpy } {
  const taskState = opts.taskState ?? new Map<string, Date | null>();
  const counters = opts.counters;
  const taskRepo = makeTaskRepo(counters, opts.candidates, taskState);
  const execRepo = makeExecRepo(counters, opts.latestRows);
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
  const logger: LoggerSpy = {
    log: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    verbose: jest.fn(),
  };
  (service as unknown as { logger: LoggerSpy }).logger = logger;
  service.trigger = jest.fn(async (id: string) => {
    if (opts.failTriggerFor?.has(id)) throw new Error("boom: dispatch failed");
    return undefined;
  }) as never;
  return { service, logger };
}

const runFanout = async (service: TaskService, upstream = "up-1") =>
  (
    service as unknown as {
      triggerDependentTasks: (
        a: string,
        b?: string,
        c?: ExecutionStatus,
      ) => Promise<void>;
    }
  ).triggerDependentTasks(upstream, undefined, ExecutionStatus.SUCCESS);

const claimWarns = (logger: LoggerSpy): string[] =>
  logger.warn.mock.calls
    .map((c) => String(c[0]))
    .filter((m) => m.startsWith(CLAIM_WITHOUT_EXECUTION_PREFIX));

/** A → (B, C)，且 C 也依赖 B（C 是批内兄弟下游）。 */
function siblingFixture(): Task[] {
  return [
    {
      id: "b",
      name: "b",
      dependencies: { U: "up-1" },
      params: {},
      runOnUpstreamFailure: false,
    },
    {
      id: "c",
      name: "c",
      dependencies: { U: "up-1", B: "b" },
      params: {},
      runOnUpstreamFailure: false,
    },
  ] as unknown as Task[];
}

describe("R14 · task-54 缓解①：兄弟刚 claim、执行行未落 ⇒ 恰好一条 warn", () => {
  it("B 的 trigger 失败（claim 已回滚、执行行未落）⇒ C 被派发时打**一条** warn，含 downstream/兄弟/claim 时间", async () => {
    const counters: Counters = { statements: 0 };
    const { service, logger } = makeService({
      candidates: siblingFixture(),
      // 关键夹具：B 有**上一轮**的 SUCCESS（C 的二次判定因此通过），而本拍 B 的
      // 执行行没落（trigger 失败）——这正是「本拍刚 claim 但执行行未落」的形态。
      latestRows: [
        { taskId: "up-1", status: ExecutionStatus.SUCCESS },
        { taskId: "b", status: ExecutionStatus.SUCCESS },
      ],
      counters,
      failTriggerFor: new Set(["b"]),
    });

    await runFanout(service);

    const warns = claimWarns(logger);
    // 恰好一条（C 这一拍只被派发一次）。
    expect(warns).toHaveLength(1);
    const message = warns[0];
    // 排障必需的三个字段。
    expect(message).toContain("c"); // downstream task id
    expect(message).toContain("b"); // 刚被 claim 的兄弟
    expect(message).toContain("trigger-failed"); // 为什么没有执行行
    // claim 时间（ISO 8601）必须出现在文案里。
    expect(message).toMatch(/@\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
    // 汇总口径：1 个 downstream / 1 个 sibling。
    expect(message).toMatch(/dispatched 1 downstream\(s\)/);
    expect(message).toMatch(
      /while 1 sibling\(s\) claimed by this fan-out had no execution row yet/,
    );
  });

  it("零新增语句：加了观测器后，扇出仍只用 4 条语句（W=1）", async () => {
    const counters: Counters = { statements: 0 };
    const { service } = makeService({
      candidates: [
        {
          id: "only",
          name: "only",
          dependencies: { U: "up-1" },
          params: {},
          runOnUpstreamFailure: false,
        },
      ] as unknown as Task[],
      latestRows: [{ taskId: "up-1", status: ExecutionStatus.SUCCESS }],
      counters,
    });
    await runFanout(service);
    // 2 条固定（候选扫描 + prev 批读）+ 1 条批闸 + 1 条批 claim = 4。
    // 观测器的三次调用（claim / inspect / settle / warn）**一条语句都不发**。
    expect(counters).toEqual({ statements: 4 });
  });

  it("控制组：兄弟正常触发（执行行已落）⇒ **零** warn", async () => {
    const counters: Counters = { statements: 0 };
    const { service, logger } = makeService({
      candidates: siblingFixture(),
      latestRows: [
        { taskId: "up-1", status: ExecutionStatus.SUCCESS },
        { taskId: "b", status: ExecutionStatus.SUCCESS },
      ],
      counters,
    });

    await runFanout(service);

    expect(claimWarns(logger)).toEqual([]);
  });

  it("不刷屏：W 个下游都命中同一批兄弟 ⇒ 仍然只有**一条** warn（汇总条数）", async () => {
    const counters: Counters = { statements: 0 };
    // A → (B, C1..C6)；每个 Ci 都依赖 B。B 的 trigger 失败 ⇒ 6 个下游都命中。
    const candidates: Task[] = [
      {
        id: "b",
        name: "b",
        dependencies: { U: "up-1" },
        params: {},
        runOnUpstreamFailure: false,
      },
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `c${i}`,
        name: `c${i}`,
        dependencies: { U: "up-1", B: "b" },
        params: {},
        runOnUpstreamFailure: false,
      })),
    ] as unknown as Task[];
    const { service, logger } = makeService({
      candidates,
      latestRows: [
        { taskId: "up-1", status: ExecutionStatus.SUCCESS },
        { taskId: "b", status: ExecutionStatus.SUCCESS },
      ],
      counters,
      failTriggerFor: new Set(["b"]),
    });

    await runFanout(service);

    const warns = claimWarns(logger);
    expect(warns).toHaveLength(1);
    // 6 个下游都命中，但只列前 MAX_LISTED_FINDINGS 条 + 余量。
    expect(warns[0]).toMatch(/dispatched 6 downstream\(s\)/);
    expect(warns[0]).toContain(`+${6 - MAX_LISTED_FINDINGS} more`);
  });

  it("反证：把 warn 出口换成 no-op（等价于删掉 warn）⇒ 第一条用例的断言必须失败", async () => {
    const counters: Counters = { statements: 0 };
    const { service, logger } = makeService({
      candidates: siblingFixture(),
      latestRows: [
        { taskId: "up-1", status: ExecutionStatus.SUCCESS },
        { taskId: "b", status: ExecutionStatus.SUCCESS },
      ],
      counters,
      failTriggerFor: new Set(["b"]),
    });
    const spy = jest
      .spyOn(ClaimExecutionWatch.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      await runFanout(service);
      // 生产路径没变、事实也没变，但 warn 被删掉了 ⇒ 观测面**空**。
      expect(claimWarns(logger)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
    // 还原后同一份夹具立刻有 warn ⇒ 上一条的空不是「夹具本来就没事实」。
    const again = makeService({
      candidates: siblingFixture(),
      latestRows: [
        { taskId: "up-1", status: ExecutionStatus.SUCCESS },
        { taskId: "b", status: ExecutionStatus.SUCCESS },
      ],
      counters: { statements: 0 },
      failTriggerFor: new Set(["b"]),
    });
    await runFanout(again.service);
    expect(claimWarns(again.logger)).toHaveLength(1);
  });
});

describe("R14 · task-54 缓解①：纯判定（collectClaimWithoutExecution / format）", () => {
  const at = new Date("2026-12-03T10:00:00.000Z");

  it("兄弟 not-dispatched-yet（本拍还没轮到它）也算「执行行未落」", () => {
    const findings = collectClaimWithoutExecution({
      downstreamTaskId: "d",
      dependencies: { B: "b" },
      watch: new Map([
        ["b", { claimedAt: at, state: "not-dispatched-yet" as const }],
      ]),
    });
    expect(findings).toEqual([
      {
        downstreamTaskId: "d",
        claimedSiblingId: "b",
        claimedAt: at,
        siblingState: "not-dispatched-yet",
      },
    ]);
  });

  it("兄弟已 triggered ⇒ 不是「未落」，零 finding", () => {
    const findings = collectClaimWithoutExecution({
      downstreamTaskId: "d",
      dependencies: { B: "b" },
      watch: new Map([["b", { claimedAt: at, state: "triggered" as const }]]),
    });
    expect(findings).toEqual([]);
  });

  it("兄弟本拍没被 claim（闸未通过）⇒ 零 finding（报它就是刷屏）", () => {
    const findings = collectClaimWithoutExecution({
      downstreamTaskId: "d",
      dependencies: { B: "b" },
      watch: new Map(),
    });
    expect(findings).toEqual([]);
  });

  it("自己依赖自己（历史脏数据）不算兄弟，不产生 finding", () => {
    const findings = collectClaimWithoutExecution({
      downstreamTaskId: "d",
      dependencies: { SELF: "d" },
      watch: new Map([
        ["d", { claimedAt: at, state: "not-dispatched-yet" as const }],
      ]),
    });
    expect(findings).toEqual([]);
  });

  it("无事实 ⇒ format 返回 null（绝不空打日志）", () => {
    expect(
      formatClaimWithoutExecutionWarning({ upstreamTaskId: "u", findings: [] }),
    ).toBeNull();
  });
});

/**
 * R15 · task-58（P2）—— **跨实例** claim 缺口的观测（R14 登记为「需一次额外查询，
 * 与 R7 硬冲突，故不做」；R15 核实后推翻的是**代价前提**，不是判据本身）。
 *
 * ## 核实结论（写成用例，防止后来者重新踩）
 *
 * `resolveDependencyFanoutBatch` 的 `DISTINCT ON` 查的是 **`task_executions`**，
 * 确实不带 `tasks.lastTriggerTime` —— 那一半 R14 说得对。但 `triggerDependentTasks`
 * **本来每拍就发**一条 `prevLastTriggerTimeById`（`SELECT id,lastTriggerTime FROM
 * tasks WHERE id IN (...)`，R7 的 4 条语句预算里已包含它）。把它的 id 集从
 * 「下游自己」扩成「下游 ∪ 依赖」（`collectFanoutWatchIds`）仍是**同一条**语句
 * ⇒ **零新增语句**，只多回 D 行。所以「补它必须新增一条 SELECT」是错的。
 *
 * ## 本文件钉住
 *
 * ① 判据本源：依赖的 `lastTriggerTime` 落在窗口内且不是本拍 claim 的 ⇒ finding；
 * ② 四个控制组：窗口外、上游自己（刚完成）、本拍 claim 的兄弟、自依赖 ⇒ 零 finding；
 * ③ 汇总文案：W 个下游命中仍只有一条 warn，含 downstream/dependency/claim 时间；
 * ④ **空上下文（R14 既有用法）⇒ 零 cross-instance finding**（不回归）。
 */
describe("R15 · task-58 跨实例 claim 缺口：纯判定 collectCrossInstanceClaims", () => {
  const now = new Date("2026-12-03T10:00:00.000Z");
  const windowStart = new Date(now.getTime() - 10_000);
  const recent = new Date(now.getTime() - 2_000);
  const stale = new Date(now.getTime() - 60_000);

  const base = {
    downstreamTaskId: "d",
    dependencies: { U: "u", B: "b" },
    completedTaskId: "u",
    windowStart,
  };

  it("依赖 B 在窗口内被别人 claim（不是本拍 claim、也不是刚完成的上游）⇒ 一条 finding", () => {
    const findings = collectCrossInstanceClaims({
      ...base,
      lastTriggerTimeByTaskId: new Map([
        ["u", { lastTriggerTime: recent }], // 上游自己：窗口内是正常的，必须排除
        ["b", { lastTriggerTime: recent }], // 另一实例刚 claim 的依赖
      ]),
      claimedByThisFanout: new Set(["d"]),
    });
    expect(findings).toEqual([
      { downstreamTaskId: "d", dependencyTaskId: "b", claimedAt: recent },
    ]);
  });

  it("R16 · task-62：最新执行 SUCCESS 且 endTime 在 claim 之后 ⇒ 零 finding（极快依赖已跑完）", () => {
    expect(
      collectCrossInstanceClaims({
        ...base,
        lastTriggerTimeByTaskId: new Map([["b", { lastTriggerTime: recent }]]),
        latestExecutionByTaskId: new Map([
          [
            "b",
            {
              status: ExecutionStatus.SUCCESS,
              endTime: new Date(recent.getTime() + 300),
            },
          ],
        ]),
        claimedByThisFanout: new Set(),
      }),
    ).toEqual([]);
  });

  it("R16 · task-62 控制组：终态但 endTime 早于 claim ⇒ 仍 finding（不能证明本次 claim 后跑完）", () => {
    const findings = collectCrossInstanceClaims({
      ...base,
      lastTriggerTimeByTaskId: new Map([["b", { lastTriggerTime: recent }]]),
      latestExecutionByTaskId: new Map([
        [
          "b",
          {
            status: ExecutionStatus.SUCCESS,
            endTime: new Date(recent.getTime() - 300),
          },
        ],
      ]),
      claimedByThisFanout: new Set(),
    });
    expect(findings).toEqual([
      { downstreamTaskId: "d", dependencyTaskId: "b", claimedAt: recent },
    ]);
  });

  it("R16 · task-62 控制组：最新执行在途（PENDING / RUNNING）或 endTime 缺失 ⇒ 仍 finding", () => {
    for (const [status, endTime] of [
      [ExecutionStatus.PENDING, null],
      [ExecutionStatus.RUNNING, null],
      [ExecutionStatus.SUCCESS, null],
    ] as const) {
      expect(
        collectCrossInstanceClaims({
          ...base,
          lastTriggerTimeByTaskId: new Map([
            ["b", { lastTriggerTime: recent }],
          ]),
          latestExecutionByTaskId: new Map([["b", { status, endTime }]]),
          claimedByThisFanout: new Set(),
        }),
      ).toHaveLength(1);
    }
  });

  it("控制组：依赖的 lastTriggerTime 在窗口外 ⇒ 零 finding（那是一次早已结束的触发）", () => {
    expect(
      collectCrossInstanceClaims({
        ...base,
        lastTriggerTimeByTaskId: new Map([["b", { lastTriggerTime: stale }]]),
        claimedByThisFanout: new Set(),
      }),
    ).toEqual([]);
  });

  it("控制组：依赖的 lastTriggerTime 为 NULL ⇒ 零 finding（从未触发过）", () => {
    expect(
      collectCrossInstanceClaims({
        ...base,
        lastTriggerTimeByTaskId: new Map([["b", { lastTriggerTime: null }]]),
        claimedByThisFanout: new Set(),
      }),
    ).toEqual([]);
  });

  it("控制组：依赖是本拍自己 claim 的兄弟 ⇒ 零 finding（R14 缓解①已覆盖，不重复报）", () => {
    expect(
      collectCrossInstanceClaims({
        ...base,
        lastTriggerTimeByTaskId: new Map([["b", { lastTriggerTime: recent }]]),
        claimedByThisFanout: new Set(["b"]),
      }),
    ).toEqual([]);
  });

  it("控制组：刚完成的上游 U 自己在窗口内 ⇒ 零 finding（它刚被触发过是正常的）", () => {
    expect(
      collectCrossInstanceClaims({
        ...base,
        dependencies: { U: "u" },
        lastTriggerTimeByTaskId: new Map([["u", { lastTriggerTime: recent }]]),
        claimedByThisFanout: new Set(),
      }),
    ).toEqual([]);
  });

  it("历史脏数据：自依赖 + 非字符串 value ⇒ 跳过，不崩", () => {
    expect(
      collectCrossInstanceClaims({
        ...base,
        dependencies: { SELF: "d", JUNK: 42 as never },
        lastTriggerTimeByTaskId: new Map([["d", { lastTriggerTime: recent }]]),
        claimedByThisFanout: new Set(),
      }),
    ).toEqual([]);
  });

  it("汇总文案：多条 finding ⇒ 一条 warn，含 downstream / dependency / ISO claim 时间", () => {
    const msg = formatCrossInstanceClaimWarning({
      upstreamTaskId: "u",
      findings: [
        { downstreamTaskId: "d1", dependencyTaskId: "b", claimedAt: recent },
        { downstreamTaskId: "d1", dependencyTaskId: "c", claimedAt: recent },
        { downstreamTaskId: "d2", dependencyTaskId: "b", claimedAt: recent },
      ],
    });
    expect(msg).not.toBeNull();
    expect(msg!.startsWith(CROSS_INSTANCE_CLAIM_PREFIX)).toBe(true);
    expect(msg!).toContain("2 downstream(s)");
    expect(msg!).toContain("2 dependency(ies)");
    expect(msg!).toMatch(/@\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
  });

  it("无事实 ⇒ format 返回 null（绝不空打）", () => {
    expect(
      formatCrossInstanceClaimWarning({ upstreamTaskId: "u", findings: [] }),
    ).toBeNull();
  });
});

describe("R15 · task-58 跨实例：collectFanoutWatchIds（扩宽 prev 批读的 id 集）", () => {
  it("下游 ∪ 依赖，去重；非字符串 value 跳过；空输入 ⇒ 空数组", () => {
    expect(
      collectFanoutWatchIds([
        { id: "d1", dependencies: { U: "u", B: "b" } },
        { id: "d2", dependencies: { B: "b", X: 1 as never } },
        { id: "d3", dependencies: null },
      ]),
    ).toEqual(["d1", "u", "b", "d2", "d3"]);
    expect(collectFanoutWatchIds([])).toEqual([]);
  });
});

describe("R15 · task-58 跨实例：ClaimExecutionWatch 集成（零新增语句）", () => {
  const now = new Date("2026-12-03T10:00:00.000Z");

  it("注入 context ⇒ 派发时产出 cross-instance finding；**不传 context（R14 用法）⇒ 零**", () => {
    const ctx = {
      lastTriggerTimeByTaskId: new Map([
        ["b", { lastTriggerTime: new Date(now.getTime() - 2_000) }],
      ]),
      completedTaskId: "u",
      windowMs: 10_000,
      now: () => now,
    };
    const withCtx = new ClaimExecutionWatch(ctx);
    withCtx.claim("d", now);
    withCtx.inspect({ id: "d", dependencies: { U: "u", B: "b" } });
    expect(withCtx.snapshot().crossInstanceFindings).toHaveLength(1);
    expect(withCtx.snapshot().crossInstanceFindings[0].dependencyTaskId).toBe(
      "b",
    );

    // 不传 context：R14 的既有调用形态必须**完全不变**（不产生新事实）。
    const legacy = new ClaimExecutionWatch();
    legacy.claim("d", now);
    legacy.inspect({ id: "d", dependencies: { U: "u", B: "b" } });
    expect(legacy.snapshot().crossInstanceFindings).toEqual([]);
  });

  it("R16 · task-62：context 带 latestExecutionByTaskId ⇒ 极快依赖已跑完不产出 finding", () => {
    const ctx = {
      lastTriggerTimeByTaskId: new Map([
        ["b", { lastTriggerTime: new Date(now.getTime() - 2_000) }],
      ]),
      latestExecutionByTaskId: new Map([
        [
          "b",
          {
            status: ExecutionStatus.SUCCESS,
            endTime: new Date(now.getTime() - 1_000),
          },
        ],
      ]),
      completedTaskId: "u",
      windowMs: 10_000,
      now: () => now,
    };
    const watch = new ClaimExecutionWatch(ctx);
    watch.claim("d", now);
    watch.inspect({ id: "d", dependencies: { U: "u", B: "b" } });
    expect(watch.snapshot().crossInstanceFindings).toEqual([]);
  });
});
