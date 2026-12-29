import { jest } from "@jest/globals";
import type { Repository } from "typeorm";
import {
  canonicalizeParams,
  applyBlockStrategyGate,
  releaseExecutorSlotByAddress,
  releaseBroadcastSlotByAddress,
  releaseExecutorSlotById,
} from "../block-strategy-gate";
import {
  ExecutionStatus,
  TaskExecution,
} from "../entities/task-execution.entity";
import { BlockStrategy } from "../entities/task.entity";
import { transitionToTerminal } from "../execution-terminal";

// N-14：闸门对 transitionToTerminal 的调用通过 mock 观察（取消补丁/快照/
// kill 顺序断言打在 mock 上）；行仓储用手工 stub（只用到 find）。
jest.mock("../execution-terminal", () => ({
  ...(jest.requireActual("../execution-terminal") as Record<string, unknown>),
  transitionToTerminal: jest.fn(),
}));

const mockedTransition = transitionToTerminal as unknown as jest.Mock<
  (...args: any[]) => Promise<any>
>;

const baseTask = (blockStrategy: BlockStrategy) => ({
  id: "task-1",
  name: "gate-task",
  blockStrategy,
});

const activeRow = (overrides: Partial<Record<string, unknown>> = {}) =>
  ({
    id: "exec-1",
    status: ExecutionStatus.RUNNING,
    executorAddress: "http://executor:3001",
    params: { orderId: "A" },
    ...overrides,
  }) as unknown as any;

const makeRepo = (rows: unknown[]) =>
  ({
    find: jest.fn<() => Promise<unknown[]>>().mockResolvedValue(rows),
  }) as unknown as Repository<TaskExecution>;

const makeHooks = () => ({
  warn: jest.fn() as jest.Mock,
  releaseSlot: jest.fn<() => Promise<any>>().mockResolvedValue(undefined),
  notifyKill: jest.fn<() => Promise<any>>().mockResolvedValue(undefined),
  onDiscardSkip: jest.fn<any>(),
});

describe("canonicalizeParams", () => {
  it("对象键序不敏感", () => {
    expect(canonicalizeParams({ a: 1, b: 2 })).toBe(
      canonicalizeParams({ b: 2, a: 1 }),
    );
  });

  it("嵌套对象同样键序归一", () => {
    expect(canonicalizeParams({ o: { x: 1, y: { p: 2, q: 3 } } })).toBe(
      canonicalizeParams({ o: { y: { q: 3, p: 2 }, x: 1 } }),
    );
  });

  it("数组保序（有序列表是语义的一部分）", () => {
    expect(canonicalizeParams({ ids: [1, 2] })).not.toBe(
      canonicalizeParams({ ids: [2, 1] }),
    );
  });

  it("undefined 值键等价于不存在；null 与 undefined 顶层等价", () => {
    expect(canonicalizeParams({ a: 1, z: undefined })).toBe(
      canonicalizeParams({ a: 1 }),
    );
    expect(canonicalizeParams(null)).toBe(canonicalizeParams(undefined));
  });

  it("不同值不等价", () => {
    expect(canonicalizeParams({ a: 1 })).not.toBe(canonicalizeParams({ a: 2 }));
  });
});

describe("applyBlockStrategyGate", () => {
  beforeEach(() => {
    mockedTransition.mockReset();
    mockedTransition.mockResolvedValue({
      rows: [] as unknown[],
      affected: 0,
      transitioned: false,
    });
  });

  it("serial：触发层不拦（互斥组执行层承担串行），不读执行行", async () => {
    const repo = makeRepo([activeRow()]);
    const hooks = makeHooks();
    await expect(
      applyBlockStrategyGate(
        baseTask(BlockStrategy.SERIAL),
        { orderId: "A" },
        repo,
        hooks,
      ),
    ).resolves.toBe("proceed");
    expect(repo.find).not.toHaveBeenCalled();
  });

  it("无在跑/排队执行 → 放行", async () => {
    const repo = makeRepo([]);
    const hooks = makeHooks();
    await expect(
      applyBlockStrategyGate(
        baseTask(BlockStrategy.DISCARD),
        { orderId: "A" },
        repo,
        hooks,
      ),
    ).resolves.toBe("proceed");
    expect(hooks.onDiscardSkip).not.toHaveBeenCalled();
  });

  it("discard：同参在跑 → skip 并打 metrics 出口", async () => {
    const repo = makeRepo([activeRow()]);
    const hooks = makeHooks();
    await expect(
      applyBlockStrategyGate(
        baseTask(BlockStrategy.DISCARD),
        { orderId: "A" },
        repo,
        hooks,
      ),
    ).resolves.toBe("skip");
    expect(hooks.onDiscardSkip).toHaveBeenCalledTimes(1);
    expect(hooks.warn).toHaveBeenCalledWith(expect.stringContaining("DISCARD"));
  });

  it("discard：异参在跑 → 放行（参数化任务合法并发）", async () => {
    const repo = makeRepo([activeRow({ params: { orderId: "B" } })]);
    const hooks = makeHooks();
    await expect(
      applyBlockStrategyGate(
        baseTask(BlockStrategy.DISCARD),
        { orderId: "A" },
        repo,
        hooks,
      ),
    ).resolves.toBe("proceed");
    expect(hooks.onDiscardSkip).not.toHaveBeenCalled();
  });

  it("discard：同参但仅键序不同 → 视为同参，skip", async () => {
    const repo = makeRepo([activeRow({ params: { b: 2, a: 1 } })]);
    const hooks = makeHooks();
    await expect(
      applyBlockStrategyGate(
        baseTask(BlockStrategy.DISCARD),
        { a: 1, b: 2 },
        repo,
        hooks,
      ),
    ).resolves.toBe("skip");
  });

  it("cover_early：同参 RUNNING → 取消 + 槽位冲销 + kill 下发，放行", async () => {
    const row = activeRow({ executorId: null });
    const repo = makeRepo([row]);
    const hooks = makeHooks();
    mockedTransition.mockResolvedValue({
      rows: [
        { id: row.id, executorAddress: row.executorAddress, executorId: null },
      ],
      affected: 1,
      transitioned: true,
    });
    await expect(
      applyBlockStrategyGate(
        baseTask(BlockStrategy.COVER_EARLY),
        { orderId: "A" },
        repo,
        hooks,
      ),
    ).resolves.toBe("proceed");
    expect(mockedTransition).toHaveBeenCalledWith(
      repo,
      expect.objectContaining({
        ids: [row.id],
        patch: expect.objectContaining({
          status: ExecutionStatus.CANCELLED,
          errorMessage: "Task was covered by new trigger",
        }),
        addressSnapshot: { [row.id]: row.executorAddress },
      }),
    );
    expect(hooks.releaseSlot).toHaveBeenCalledWith(row.executorAddress);
    // 存量 RUNNING 行没有 executorId，仍由上层按地址寻路。
    expect(hooks.notifyKill).toHaveBeenCalledWith(
      row.id,
      row.executorAddress,
      null,
    );
  });

  it("cover_early：同参 WAITING（无 executorAddress）→ 只取消不 kill", async () => {
    const row = activeRow({
      status: ExecutionStatus.WAITING,
      executorAddress: null,
      executorId: null,
    });
    const repo = makeRepo([row]);
    const hooks = makeHooks();
    mockedTransition.mockResolvedValue({
      rows: [{ id: row.id, executorAddress: null, executorId: null }],
      affected: 1,
      transitioned: true,
    });
    await expect(
      applyBlockStrategyGate(
        baseTask(BlockStrategy.COVER_EARLY),
        { orderId: "A" },
        repo,
        hooks,
      ),
    ).resolves.toBe("proceed");
    expect(mockedTransition).toHaveBeenCalled();
    expect(hooks.releaseSlot).not.toHaveBeenCalled();
    expect(hooks.notifyKill).not.toHaveBeenCalled();
  });

  it("cover_early：初读 WAITING，取消前已派发 → 只通知 winner 的执行器", async () => {
    const row = activeRow({
      status: ExecutionStatus.WAITING,
      executorAddress: null,
      executorId: null,
    });
    const repo = makeRepo([row]);
    const hooks = makeHooks();
    const winner = {
      id: row.id,
      executorAddress: "http://executor:3001",
      executorId: "row-b",
    };
    // 初读之后 scheduler 唤醒，processor 推进 PENDING → RUNNING 并完成归属写入。
    mockedTransition.mockResolvedValue({
      rows: [winner],
      affected: 1,
      transitioned: true,
    });
    await expect(
      applyBlockStrategyGate(
        baseTask(BlockStrategy.COVER_EARLY),
        { orderId: "A" },
        repo,
        hooks,
      ),
    ).resolves.toBe("proceed");
    expect(hooks.releaseSlot).toHaveBeenCalledWith(winner.executorAddress);
    expect(hooks.notifyKill).toHaveBeenCalledTimes(1);
    expect(hooks.notifyKill).toHaveBeenCalledWith(
      row.id,
      winner.executorAddress,
      winner.executorId,
    );
  });

  it.each([
    { scenario: "仅有新占坑地址", previousAddress: null, executorId: null },
    {
      scenario: "完整归属与排队快照相同",
      previousAddress: "http://executor:3001",
      executorId: "row-old",
    },
    {
      scenario: "新占坑地址仍带排队快照中的旧 ID",
      previousAddress: "http://old-executor:3001",
      executorId: "row-old",
    },
  ])(
    "cover_early：初读 WAITING，$scenario → 保留槽位释放，不 kill",
    async ({ previousAddress, executorId }) => {
      const row = activeRow({
        status: ExecutionStatus.WAITING,
        executorAddress: previousAddress,
        executorId,
      });
      const repo = makeRepo([row]);
      const hooks = makeHooks();
      const address = "http://executor:3001";
      mockedTransition.mockResolvedValue({
        rows: [{ id: row.id, executorAddress: address, executorId }],
        affected: 1,
        transitioned: true,
      });
      await expect(
        applyBlockStrategyGate(
          baseTask(BlockStrategy.COVER_EARLY),
          { orderId: "A" },
          repo,
          hooks,
        ),
      ).resolves.toBe("proceed");
      expect(hooks.releaseSlot).toHaveBeenCalledWith(address);
      expect(hooks.notifyKill).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      scenario: "同址新 ID 优先于初读 ID",
      address: "http://executor:3001",
      winnerId: "row-current",
      expectedId: "row-current",
    },
    {
      scenario: "raw 明确无 ID 时不回退初读 ID",
      address: "http://executor:3001",
      winnerId: null,
      expectedId: null,
    },
    {
      scenario: "新地址缺 ID 时不得配对旧 ID",
      address: "http://new-executor:3001",
      winnerId: undefined,
      expectedId: null,
    },
    {
      scenario: "驱动无 raw 的同地址快照保留初读 ID",
      address: "http://executor:3001",
      winnerId: undefined,
      expectedId: "row-old",
    },
  ])(
    "cover_early：初读 RUNNING，$scenario",
    async ({ address, winnerId, expectedId }) => {
      const row = activeRow({ executorId: "row-old" });
      const repo = makeRepo([row]);
      const hooks = makeHooks();
      const winner = {
        id: row.id,
        executorAddress: address,
        ...(winnerId === undefined ? {} : { executorId: winnerId }),
      };
      mockedTransition.mockResolvedValue({
        rows: [winner],
        affected: 1,
        transitioned: true,
      });
      await expect(
        applyBlockStrategyGate(
          baseTask(BlockStrategy.COVER_EARLY),
          { orderId: "A" },
          repo,
          hooks,
        ),
      ).resolves.toBe("proceed");
      expect(hooks.releaseSlot).toHaveBeenCalledWith(address);
      expect(hooks.notifyKill).toHaveBeenCalledTimes(1);
      expect(hooks.notifyKill).toHaveBeenCalledWith(
        row.id,
        address,
        expectedId,
      );
    },
  );

  it("cover_early：初读 RUNNING，新地址仍带旧 ID → warn，不按旧 ID 或新地址 kill", async () => {
    const row = activeRow({ executorId: "row-old" });
    const repo = makeRepo([row]);
    const hooks = makeHooks();
    const address = "http://new-executor:3001";
    mockedTransition.mockResolvedValue({
      rows: [
        { id: row.id, executorAddress: address, executorId: row.executorId },
      ],
      affected: 1,
      transitioned: true,
    });
    await expect(
      applyBlockStrategyGate(
        baseTask(BlockStrategy.COVER_EARLY),
        { orderId: "A" },
        repo,
        hooks,
      ),
    ).resolves.toBe("proceed");
    expect(hooks.releaseSlot).toHaveBeenCalledWith(address);
    expect(hooks.notifyKill).not.toHaveBeenCalled();
    expect(hooks.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "executor address changed but executor ID did not",
      ),
    );
  });

  it("cover_early：winner 明确无地址时不回退到 RUNNING 旧归属", async () => {
    const row = activeRow({ executorId: "row-b" });
    const repo = makeRepo([row]);
    const hooks = makeHooks();
    mockedTransition.mockResolvedValue({
      rows: [{ id: row.id, executorAddress: null, executorId: null }],
      affected: 1,
      transitioned: true,
    });
    await expect(
      applyBlockStrategyGate(
        baseTask(BlockStrategy.COVER_EARLY),
        { orderId: "A" },
        repo,
        hooks,
      ),
    ).resolves.toBe("proceed");
    expect(hooks.releaseSlot).not.toHaveBeenCalled();
    expect(hooks.notifyKill).not.toHaveBeenCalled();
  });

  it("cover_early：竞态下终态门命中 0 行 → warn 不 kill，仍放行", async () => {
    const repo = makeRepo([activeRow({ executorId: "row-b" })]);
    const hooks = makeHooks();
    mockedTransition.mockResolvedValue({
      rows: [] as unknown[],
      affected: 0,
      transitioned: false,
    });
    await expect(
      applyBlockStrategyGate(
        baseTask(BlockStrategy.COVER_EARLY),
        { orderId: "A" },
        repo,
        hooks,
      ),
    ).resolves.toBe("proceed");
    expect(hooks.releaseSlot).not.toHaveBeenCalled();
    expect(hooks.notifyKill).not.toHaveBeenCalled();
    expect(hooks.warn).toHaveBeenCalledWith(
      expect.stringContaining("not covered"),
    );
  });

  it("cover_early：kill 下发抛错 → 仅 warn，取消与放行不受阻", async () => {
    const row = activeRow();
    const repo = makeRepo([row]);
    const hooks = makeHooks();
    hooks.notifyKill.mockRejectedValue(new Error("executor unreachable"));
    mockedTransition.mockResolvedValue({
      rows: [{ id: row.id, executorAddress: row.executorAddress }],
      affected: 1,
      transitioned: true,
    });
    await expect(
      applyBlockStrategyGate(
        baseTask(BlockStrategy.COVER_EARLY),
        { orderId: "A" },
        repo,
        hooks,
      ),
    ).resolves.toBe("proceed");
    expect(hooks.warn).toHaveBeenCalledWith(
      expect.stringContaining("kill notification failed"),
    );
  });

  it("cover_early：多条同参在跑 → 全部取消（异参的不动）", async () => {
    const a1 = activeRow({ id: "exec-1", params: { orderId: "A" } });
    const a2 = activeRow({
      id: "exec-2",
      status: ExecutionStatus.WAITING,
      executorAddress: null,
      params: { orderId: "A" },
    });
    const other = activeRow({ id: "exec-3", params: { orderId: "B" } });
    const repo = makeRepo([a1, a2, other]);
    const hooks = makeHooks();
    mockedTransition.mockResolvedValue({
      rows: [{ id: "x", executorAddress: null }],
      affected: 1,
      transitioned: true,
    });
    await expect(
      applyBlockStrategyGate(
        baseTask(BlockStrategy.COVER_EARLY),
        { orderId: "A" },
        repo,
        hooks,
      ),
    ).resolves.toBe("proceed");
    const coveredIds = (mockedTransition.mock.calls as unknown as any[][]).map(
      (c) => c[1].ids[0],
    );
    expect(coveredIds).toEqual(["exec-1", "exec-2"]);
  });

  it("异参执行存在且无同参 → cover 放行（不取消任何执行）", async () => {
    const repo = makeRepo([activeRow({ params: { orderId: "B" } })]);
    const hooks = makeHooks();
    await expect(
      applyBlockStrategyGate(
        baseTask(BlockStrategy.COVER_EARLY),
        { orderId: "A" },
        repo,
        hooks,
      ),
    ).resolves.toBe("proceed");
    expect(mockedTransition).not.toHaveBeenCalled();
  });
});

/**
 * R124（ADR-038 步骤 3）：**广播占坑的释放**与**对账**。
 *
 * 广播占坑记在 `executors.broadcastReservedCount`（与单播的 `runningTaskCount` 分开），
 * 因为它对「非终态行数」不可见（广播只有一行执行记录）。释放由回调按 `cb.executorAddress`
 * 逐台做（N 次回调 ⇒ −N），这里钉住三件事：
 *   ① 释放减的是**新列**（不是 runningTaskCount）；
 *   ② 用的是 `GREATEST(COALESCE(...,0) - 1, 0)`（与占坑的 +1 成对、不会为负）；
 *   ③ 与 `dispatchBroadcast` 的 `+1` **口径互逆** ⇒ N=1 时「+1 一次、−1 一次」平衡，
 *      这就是 ADR-038 §5 步骤 4 要求的对账断言（N=1 场景断言相等）。
 */
describe("releaseBroadcastSlotByAddress（ADR-038：广播占坑释放，独立列）", () => {
  const makeDataSource = () => {
    const execute = jest.fn<() => Promise<unknown>>(async () => ({
      affected: 1,
    }));
    const where = jest.fn<(...args: any[]) => any>(() => ({ execute }));
    const set = jest.fn<(...args: any[]) => any>(() => ({ where }));
    const update = jest.fn<(...args: any[]) => any>(() => ({ set }));
    const createQueryBuilder = jest.fn<(...args: any[]) => any>(() => ({
      update,
    }));
    return {
      dataSource: { createQueryBuilder } as any,
      createQueryBuilder,
      update,
      set,
      where,
    };
  };

  it("空地址直接返回，不产生任何查询", async () => {
    const dataSource = { createQueryBuilder: jest.fn() } as any;
    await releaseBroadcastSlotByAddress(dataSource, null);
    await releaseBroadcastSlotByAddress(dataSource, undefined);
    expect(dataSource.createQueryBuilder).not.toHaveBeenCalled();
  });

  it("① 减的是 broadcastReservedCount（不是 runningTaskCount）", async () => {
    const h = makeDataSource();
    await releaseBroadcastSlotByAddress(h.dataSource, "host1:3002");
    const setArg = (h.set.mock.calls[0] as any[])[0] as Record<string, unknown>;
    expect(Object.keys(setArg)).toEqual(["broadcastReservedCount"]);
    expect(setArg).not.toHaveProperty("runningTaskCount");
  });

  it("② SQL 形态：GREATEST(COALESCE(...,0) - 1, 0) —— 与占坑的 +1 成对且不下溢", async () => {
    const h = makeDataSource();
    await releaseBroadcastSlotByAddress(h.dataSource, "host1:3002");
    const expr = String(
      (
        (h.set.mock.calls[0] as any[])[0] as {
          broadcastReservedCount: () => string;
        }
      ).broadcastReservedCount(),
    );
    expect(expr).toMatch(
      /^GREATEST\(COALESCE\("broadcastReservedCount", 0\) - 1, 0\)$/,
    );
    // ③ 与 dispatchBroadcast 的 +1 **口径互逆**（N=1 对账）：字符串层面同列、同 COALESCE 基
    expect(expr).toContain('COALESCE("broadcastReservedCount", 0)');
  });

  it("按地址过滤（逐台释放，不是全表冲销）", async () => {
    const h = makeDataSource();
    await releaseBroadcastSlotByAddress(h.dataSource, "host1:3002");
    expect(h.where).toHaveBeenCalledWith("address = :address", {
      address: "host1:3002",
    });
  });
});

describe("releaseExecutorSlotByAddress（ADR-017 阶段 3：地址多行并存时不冲销）", () => {
  /**
   * ADR-017 阶段 3 的实现是**一条原子语句**：
   *   UPDATE executors SET runningTaskCount = GREATEST(...-1,0)
   *    WHERE id = (SELECT id FROM executors WHERE address = :addr)
   *
   * 地址唯一性判定（子查询多行 → PG 报错）与冲销在同一语句内求值：既无
   * TOCTOU 窗口，也不给回调主链新增一次可抛错的往返。故 mock 只需
   * `.update().set().where().execute()` 一形态。
   */
  const makeDataSource = (executeImpl?: () => Promise<unknown>) => {
    const execute = jest
      .fn<() => Promise<unknown>>()
      .mockImplementation(executeImpl ?? (async () => ({ affected: 1 })));
    const where = jest.fn<() => any>(() => ({ execute }));
    const set = jest.fn<() => any>(() => ({ where }));
    const update = jest.fn<() => any>(() => ({ set }));
    const createQueryBuilder = jest.fn<() => any>(() => ({ update }));
    return {
      dataSource: { createQueryBuilder } as unknown as any,
      createQueryBuilder,
      update,
      set,
      where,
      execute,
    };
  };

  it("空地址直接返回，不产生任何查询", async () => {
    const dataSource = {
      createQueryBuilder: jest.fn(),
    } as unknown as any;
    await expect(
      releaseExecutorSlotByAddress(dataSource, null),
    ).resolves.toBeUndefined();
    expect(dataSource.createQueryBuilder).not.toHaveBeenCalled();
  });

  it("有地址 → 单条原子 UPDATE：按地址子查询定位行 + GREATEST 下限保护", async () => {
    const m = makeDataSource();
    await releaseExecutorSlotByAddress(m.dataSource, "http://executor:3001");

    expect(m.update).toHaveBeenCalledWith("executors");
    expect(m.set).toHaveBeenCalledWith({
      runningTaskCount: expect.any(Function),
    });
    // 关键：定位走**子查询**（地址在 UPDATE 内解析），冲销落在 id 上。
    // 子查询多行时 PG 直接报错 —— 这正是「多行并存绝不盲减」的执行机制。
    expect(m.where).toHaveBeenCalledWith(
      expect.stringContaining(
        `"id" = (SELECT "id" FROM "executors" WHERE "address" = :addr)`,
      ),
      { addr: "http://executor:3001" },
    );
    expect(m.execute).toHaveBeenCalledTimes(1);
  });

  it("★ ADR-017：同地址多行并存（pull）→ 子查询报错，绝不盲减别人的计数", async () => {
    // PG 语义：子查询返回多行 → `more than one row returned by a subquery`。
    const m = makeDataSource(async () => {
      throw new Error(
        "more than one row returned by a subquery used as an expression",
      );
    });
    // 单条语句的任务是「要么精确减一行，要么整条失败」——失败向上抛给调用方
    // （其 try/catch 吞掉 + warn），绝不静默减错行。
    await expect(
      releaseExecutorSlotByAddress(m.dataSource, "192.168.1.100:8002"),
    ).rejects.toThrow(/more than one row/);
    expect(m.execute).toHaveBeenCalledTimes(1);
  });

  it("地址查无行（执行器已被删除）→ 子查询 NULL，命中 0 行（affected=0，静默 no-op）", async () => {
    const m = makeDataSource(async () => ({ affected: 0 }));
    await expect(
      releaseExecutorSlotByAddress(m.dataSource, "ghost:1"),
    ).resolves.toBeUndefined();
    expect(m.execute).toHaveBeenCalledTimes(1);
  });
});

describe("releaseExecutorSlotById（ADR-017 阶段 3 无歧义路径）", () => {
  it("空 id 直接返回；有 id → 按 id 冲销", async () => {
    const execute = jest
      .fn<() => Promise<{ affected: number }>>()
      .mockResolvedValue({ affected: 1 });
    const where = jest.fn<() => any>(() => ({ execute }));
    const set = jest.fn<() => any>(() => ({ where }));
    const update = jest.fn<() => any>(() => ({ set }));
    const dataSource = {
      createQueryBuilder: jest.fn<() => any>(() => ({ update })),
    } as unknown as any;

    await releaseExecutorSlotById(dataSource, null);
    expect(dataSource.createQueryBuilder).not.toHaveBeenCalled();

    await releaseExecutorSlotById(dataSource, "exec-9");
    expect(update).toHaveBeenCalledWith("executors");
    expect(where).toHaveBeenCalledWith("id = :id", { id: "exec-9" });
    expect(execute).toHaveBeenCalled();
  });
});
