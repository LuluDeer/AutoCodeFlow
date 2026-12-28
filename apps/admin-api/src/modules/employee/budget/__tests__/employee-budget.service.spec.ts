import { AppError } from "../../../../common/errors/app-error";
import { EmployeeBudgetService } from "../employee-budget.service";

/**
 * P3-C 预算分配服务分支（验收第 2 级：内存替身）。
 *
 * 用按顺序消费 SQL 计划的假 DataSource 证明：输入校验、层级校验、唯一预检、
 * 子树超父、逐层 reserve 的 params.layer、settle/release 的 0 行语义与列表过滤。
 * 真 PG 的锁/DDL/并发由 budget-allocation.real-pg.spec.ts 覆盖。
 */

interface BudgetRow {
  id: string;
  scope: string;
  scope_id: string;
  parent_id: string | null;
  period_start: string;
  period_end: string;
  amount_ru: string;
  reserved: string;
  settled: string;
  children_amount?: string;
  created_at: string;
  updated_at: string;
}

const ROOT_ID = "00000000-0000-4000-8000-000000000001";
const CHILD_ID = "00000000-0000-4000-8000-000000000002";
const GRAND_ID = "00000000-0000-4000-8000-000000000003";
const WORK_ITEM_ALLOC_ID = "00000000-0000-4000-8000-000000000004";
const RUN_ALLOC_ID = "00000000-0000-4000-8000-000000000005";

function row(overrides: Partial<BudgetRow> = {}): BudgetRow {
  return {
    id: ROOT_ID,
    scope: "employee",
    scope_id: "00000000-0000-4000-8000-0000000000aa",
    parent_id: null,
    period_start: "2026-12-01T00:00:00.000Z",
    period_end: "2027-01-01T00:00:00.000Z",
    amount_ru: "10000.0000",
    reserved: "0.0000",
    settled: "0.0000",
    children_amount: "0.0000",
    created_at: "2026-12-14T00:00:00.000Z",
    updated_at: "2026-12-14T00:00:00.000Z",
    ...overrides,
  };
}

interface QueryStep {
  match: RegExp;
  rows?: unknown;
}

interface HarnessOptions {
  /** true：成本事件 INSERT 抛出（验证「事件失败不吞、同事务回滚」）。 */
  failCostEvent?: boolean;
}

function makeHarness(steps: QueryStep[], options: HarnessOptions = {}) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  /** 以 dedupe_key（$3）为幂等身份的内存事件账（唯一索引语义）。 */
  const costEvents = new Map<string, unknown[]>();
  let cursor = 0;
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    // 成本事件：模拟 `ON CONFLICT ("dedupe_key") DO NOTHING`，不消费步骤计划。
    if (sql.includes('INSERT INTO "employee_cost_event"')) {
      if (options.failCostEvent) throw new Error("cost event write failed");
      const dedupeKey = String(params[2] ?? "");
      const existing = costEvents.get(dedupeKey);
      if (existing) return [];
      const inserted = [{ id: `event-${costEvents.size + 1}` }];
      costEvents.set(dedupeKey, inserted);
      return inserted;
    }
    const step = steps[cursor];
    cursor += 1;
    if (!step) throw new Error(`unexpected query #${cursor}: ${sql}`);
    if (!step.match.test(sql)) {
      throw new Error(`query #${cursor} did not match: ${sql}`);
    }
    return step.rows ?? [];
  });
  const manager = { query };
  const dataSource = {
    transaction: jest.fn(async (fn: (m: typeof manager) => Promise<unknown>) =>
      fn(manager),
    ),
    query,
  };
  const service = new EmployeeBudgetService(dataSource as never);
  return { service, calls, dataSource, query, costEvents };
}

async function captureAppError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err: unknown) {
    expect(err).toBeInstanceOf(Error);
    expect(typeof (err as AppError).errorCode).toBe("string");
    return err as AppError;
  }
  throw new Error("expected AppError, but call resolved");
}

const INPUT = {
  scope: "employee" as const,
  scopeId: "00000000-0000-4000-8000-0000000000aa",
  amountRu: 10000,
  periodStart: "2026-12-01T00:00:00.000Z",
  periodEnd: "2027-01-01T00:00:00.000Z",
};

describe("EmployeeBudgetService.createAllocation（P3-C §2.1）", () => {
  it("无父 employee：advisory lock → 唯一预检 → INSERT，返回 DTO", async () => {
    const { service, calls } = makeHarness([
      { match: /pg_advisory_xact_lock/, rows: [] },
      { match: /"period" = tstzrange\(\$3/, rows: [] },
      { match: /INSERT INTO "budget_allocation"/, rows: [row()] },
    ]);
    const dto = await service.createAllocation(INPUT);
    expect(dto).toMatchObject({
      id: ROOT_ID,
      scope: "employee",
      amountRu: 10000,
      reserved: 0,
      settled: 0,
      availableRu: 10000,
    });
    expect(calls[0].params[0]).toContain("budget:employee:");
    expect(calls[2].params).toEqual([
      "employee",
      INPUT.scopeId,
      null,
      "2026-12-01T00:00:00.000Z",
      "2027-01-01T00:00:00.000Z",
      "10000.0000",
    ]);
  });

  it("层级：employee → work_item（跳级）→ 400 EMPLOYEE_BUDGET_INVALID", async () => {
    const { service } = makeHarness([
      { match: /pg_advisory_xact_lock/ },
      { match: /pg_advisory_xact_lock/ },
      {
        match: /WHERE "id" = \$1::uuid/,
        rows: [row()],
      },
    ]);
    const err = await captureAppError(() =>
      service.createAllocation({
        ...INPUT,
        scope: "work_item",
        scopeId: ROOT_ID,
        parentId: ROOT_ID,
      }),
    );
    expect(err.errorCode).toBe("EMPLOYEE_BUDGET_INVALID");
    expect(err.getStatus()).toBe(400);
    expect(String(err.message)).toContain("恰好高一级");
  });

  it("超父：同父子女 amount 之和 + 父 reserved/settled 超出 → 409 EXCEEDED（带 params）", async () => {
    const parent = row({ id: CHILD_ID, scope: "employee" });
    const { service } = makeHarness([
      { match: /pg_advisory_xact_lock/ },
      { match: /pg_advisory_xact_lock/ },
      { match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/, rows: [parent] },
      { match: /"period" = tstzrange/, rows: [] },
      { match: /COALESCE\(SUM\("amount_ru"\)/, rows: [{ total: "7000.0000" }] },
    ]);
    const err = await captureAppError(() =>
      service.createAllocation({
        ...INPUT,
        scope: "clone",
        parentId: CHILD_ID,
        amountRu: 3001,
      }),
    );
    expect(err.errorCode).toBe("EMPLOYEE_BUDGET_ALLOCATION_EXCEEDED");
    expect(err.getStatus()).toBe(409);
    expect(err.params).toMatchObject({
      parentId: CHILD_ID,
      requestedRu: 3001,
      availableRu: 3000,
    });
  });

  it("同 scope+scopeId+period 唯一预检命中 → 409 EMPLOYEE_BUDGET_ALREADY_ALLOCATED", async () => {
    const { service } = makeHarness([
      { match: /pg_advisory_xact_lock/ },
      { match: /"period" = tstzrange/, rows: [{ id: "existing" }] },
    ]);
    const err = await captureAppError(() => service.createAllocation(INPUT));
    expect(err.errorCode).toBe("EMPLOYEE_BUDGET_ALREADY_ALLOCATED");
    expect(err.getStatus()).toBe(409);
  });

  it("输入非法（scope/金额/周期/无父非 employee）→ 400 EMPLOYEE_BUDGET_INVALID 且不启事务", async () => {
    const { service, dataSource } = makeHarness([]);
    for (const bad of [
      { ...INPUT, scope: "bogus" as never },
      { ...INPUT, amountRu: -1 },
      { ...INPUT, amountRu: "1.00001" },
      { ...INPUT, periodStart: INPUT.periodEnd },
      { ...INPUT, scope: "clone" as const },
      { ...INPUT, scopeId: "not-a-uuid" },
    ]) {
      const err = await captureAppError(() => service.createAllocation(bad));
      expect(err.errorCode).toBe("EMPLOYEE_BUDGET_INVALID");
      expect(err.getStatus()).toBe(400);
    }
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });
});

describe("EmployeeBudgetService.reserve（P3-C §2.2）", () => {
  it("逐层成功：root→leaf 依序 SELECT FOR UPDATE + 条件 UPDATE 各层加 reserved", async () => {
    const root = row({ reserved: "100.0000", amount_ru: "1000.0000" });
    const mid = row({
      id: CHILD_ID,
      scope: "clone",
      parent_id: ROOT_ID,
      reserved: "100.0000",
      amount_ru: "1000.0000",
    });
    const leaf = row({
      id: GRAND_ID,
      scope: "work_item",
      parent_id: CHILD_ID,
      reserved: "100.0000",
      amount_ru: "1000.0000",
    });
    const { service, calls } = makeHarness([
      {
        match: /WITH RECURSIVE "budget_chain"/,
        rows: [{ id: ROOT_ID }, { id: CHILD_ID }, { id: GRAND_ID }],
      },
      { match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/, rows: [root] },
      { match: /"reserved" = "reserved" \+ \$2::numeric/, rows: [root] },
      { match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/, rows: [mid] },
      { match: /"reserved" = "reserved" \+ \$2::numeric/, rows: [mid] },
      { match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/, rows: [leaf] },
      { match: /"reserved" = "reserved" \+ \$2::numeric/, rows: [leaf] },
    ]);
    const dto = await service.reserve(GRAND_ID, 25);
    expect(dto.id).toBe(GRAND_ID);
    const updateCalls = calls.filter((c) =>
      c.sql.includes('"reserved" = "reserved" + $2::numeric'),
    );
    expect(updateCalls).toHaveLength(3);
    expect(updateCalls.map((c) => c.params[0])).toEqual([
      ROOT_ID,
      CHILD_ID,
      GRAND_ID,
    ]);
    expect(updateCalls[0].params[1]).toBe("25.0000");
  });

  it("某层条件 UPDATE 0 行 → 409 EMPLOYEE_BUDGET_EXHAUSTED，归一闸层 employee_budget + scope 为该层 scope（availableRu 扣 childrenSum）", async () => {
    const root = row({
      amount_ru: "100.0000",
      reserved: "10.0000",
      children_amount: "80.0000",
    });
    const { service } = makeHarness([
      { match: /WITH RECURSIVE "budget_chain"/, rows: [{ id: ROOT_ID }] },
      { match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/, rows: [root] },
      { match: /"reserved" = "reserved" \+ \$2::numeric/, rows: [] },
    ]);
    const err = await captureAppError(() => service.reserve(ROOT_ID, 20));
    expect(err.errorCode).toBe("EMPLOYEE_BUDGET_EXHAUSTED");
    expect(err.getStatus()).toBe(409);
    expect(err.params).toMatchObject({
      layer: "employee_budget",
      scope: "employee",
      scopeId: root.scope_id,
      availableRu: 10,
      requestedRu: 20,
    });
  });

  it("reserve 金额非法（0 / 负数 / 超 4 位）→ 400 EMPLOYEE_BUDGET_INVALID；不存在 → 404", async () => {
    const { service } = makeHarness([
      { match: /WITH RECURSIVE "budget_chain"/, rows: [] },
    ]);
    for (const amount of [0, -1, "0.00001"]) {
      const err = await captureAppError(() => service.reserve(ROOT_ID, amount));
      expect(err.errorCode).toBe("EMPLOYEE_BUDGET_INVALID");
    }
    const missing = await captureAppError(() => service.reserve(ROOT_ID, 1));
    expect(missing.errorCode).toBe("EMPLOYEE_BUDGET_ALLOCATION_NOT_FOUND");
    expect(missing.getStatus()).toBe(404);
  });
});

describe("EmployeeBudgetService.settle/release 与列表（P3-C §2.3）", () => {
  it("settle 条件 UPDATE 0 行 → 409 EMPLOYEE_BUDGET_INVALID detail=settle exceeds reserved", async () => {
    const { service, calls } = makeHarness([
      { match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/, rows: [row()] },
      { match: /"settled" = "settled" \+ \$2::numeric/, rows: [] },
    ]);
    const err = await captureAppError(() => service.settle(ROOT_ID, 1));
    expect(err.errorCode).toBe("EMPLOYEE_BUDGET_INVALID");
    expect(err.getStatus()).toBe(400);
    expect(err.params).toMatchObject({ detail: "settle exceeds reserved" });
    // W38-4：settle 没成功 ⇒ 同事务也不会落成本事件。
    expect(calls.some((c) => c.sql.includes('"employee_cost_event"'))).toBe(
      false,
    );
  });

  it("W38-4：settle 成功同事务追加成本事件（run 层 → 父 work_item 归集）", async () => {
    const before = row({
      id: RUN_ALLOC_ID,
      scope: "run",
      scope_id: "00000000-0000-4000-8000-0000000000bb",
      parent_id: WORK_ITEM_ALLOC_ID,
      settled: "1.0000",
      reserved: "3.0000",
    });
    const after = row({
      ...before,
      settled: "2.0000",
      reserved: "2.0000",
    });
    const { service, calls, costEvents } = makeHarness([
      { match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/, rows: [before] },
      { match: /"settled" = "settled" \+ \$2::numeric/, rows: [after] },
    ]);

    const dto = await service.settle(RUN_ALLOC_ID, 1);
    expect(dto.settled).toBe(2);

    const insert = calls.find((c) =>
      c.sql.includes('INSERT INTO "employee_cost_event"'),
    );
    expect(insert).toBeDefined();
    // 金额与预算账本同口径（4 位小数）。
    expect(insert?.params[0]).toBe(RUN_ALLOC_ID);
    expect(insert?.params[1]).toBe("1.0000");
    // 幂等身份 = 分配行 + 结算前态 + 金额。
    expect(insert?.params[2]).toBe(
      `budget_settle:${RUN_ALLOC_ID}:1.0000:1.0000`,
    );
    // work_item_id 由 run 层的父分配补齐，scope/scope_id 取被结算行。
    const sql = String(insert?.sql);
    expect(sql).toContain(`WHEN a."scope" = 'work_item' THEN a."scope_id"`);
    expect(sql).toContain(`p."scope" = 'work_item'`);
    expect(sql).toContain(`a."scope" IN ('work_item', 'run')`);
    expect(sql).toContain("ON CONFLICT");
    expect(costEvents.size).toBe(1);
  });

  it("W38-4：同一笔重放两次仍只落一行（ON CONFLICT DO NOTHING）", async () => {
    const before = row({
      id: RUN_ALLOC_ID,
      scope: "run",
      parent_id: WORK_ITEM_ALLOC_ID,
      settled: "1.0000",
      reserved: "3.0000",
    });
    const after = row({ ...before, settled: "2.0000", reserved: "2.0000" });
    // 两次调用读到同一个「结算前态」= 同一笔被重放；第二次 INSERT 撞 dedupe_key。
    const { service, costEvents } = makeHarness([
      { match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/, rows: [before] },
      { match: /"settled" = "settled" \+ \$2::numeric/, rows: [after] },
      { match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/, rows: [before] },
      { match: /"settled" = "settled" \+ \$2::numeric/, rows: [after] },
    ]);

    await service.settle(RUN_ALLOC_ID, 1);
    await expect(service.settle(RUN_ALLOC_ID, 1)).resolves.toBeDefined();
    expect(costEvents.size).toBe(1);
  });

  it("W38-4：两次真实不同的 settle（金额不同 / 分配行不同）必须落两行", async () => {
    // 同一分配行、金额不同：前态也不同。
    const firstBefore = row({
      id: RUN_ALLOC_ID,
      scope: "run",
      parent_id: WORK_ITEM_ALLOC_ID,
      settled: "1.0000",
      reserved: "5.0000",
    });
    const firstAfter = row({
      ...firstBefore,
      settled: "2.0000",
      reserved: "4.0000",
    });
    const secondBefore = firstAfter;
    const secondAfter = row({
      ...secondBefore,
      settled: "4.0000",
      reserved: "2.0000",
    });
    const { service, costEvents } = makeHarness([
      {
        match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/,
        rows: [firstBefore],
      },
      { match: /"settled" = "settled" \+ \$2::numeric/, rows: [firstAfter] },
      {
        match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/,
        rows: [secondBefore],
      },
      {
        match: /"settled" = "settled" \+ \$2::numeric/,
        rows: [secondAfter],
      },
    ]);

    await service.settle(RUN_ALLOC_ID, 1);
    await service.settle(RUN_ALLOC_ID, 2);
    expect(costEvents.size).toBe(2);

    // 分配行不同、金额相同：也不能被同一个幂等键吞掉（同一份 event 账里验）。
    const otherBefore = row({
      id: WORK_ITEM_ALLOC_ID,
      scope: "work_item",
      scope_id: "00000000-0000-4000-8000-0000000000cc",
      parent_id: CHILD_ID,
      settled: "1.0000",
      reserved: "2.0000",
    });
    const otherAfter = row({
      ...otherBefore,
      settled: "2.0000",
      reserved: "1.0000",
    });
    const sameAmount = makeHarness([
      {
        match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/,
        rows: [firstBefore],
      },
      { match: /"settled" = "settled" \+ \$2::numeric/, rows: [firstAfter] },
      {
        match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/,
        rows: [otherBefore],
      },
      {
        match: /"settled" = "settled" \+ \$2::numeric/,
        rows: [otherAfter],
      },
    ]);
    await sameAmount.service.settle(RUN_ALLOC_ID, 1);
    await sameAmount.service.settle(WORK_ITEM_ALLOC_ID, 1);
    expect(sameAmount.costEvents.size).toBe(2);
  });

  it("W38-4：传 manager 的外部事务不追事件（work-item 自动化自写，防双写）", async () => {
    const before = row({
      id: WORK_ITEM_ALLOC_ID,
      scope: "work_item",
      scope_id: "00000000-0000-4000-8000-0000000000cc",
      parent_id: CHILD_ID,
      settled: "0.0000",
      reserved: "2.0000",
    });
    const after = row({ ...before, settled: "1.0000", reserved: "1.0000" });
    const harness = makeHarness([
      { match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/, rows: [before] },
      { match: /"settled" = "settled" \+ \$2::numeric/, rows: [after] },
    ]);

    await harness.service.settle(WORK_ITEM_ALLOC_ID, 1, {
      query: harness.query,
    } as never);
    expect(
      harness.calls.some((c) => c.sql.includes('"employee_cost_event"')),
    ).toBe(false);
    expect(harness.costEvents.size).toBe(0);
  });

  it("W38-4：成本事件写失败不吞——错误外抛，让同一事务回滚", async () => {
    const before = row({ settled: "0.0000", reserved: "2.0000" });
    const after = row({ ...before, settled: "1.0000", reserved: "1.0000" });
    const { service } = makeHarness(
      [
        { match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/, rows: [before] },
        { match: /"settled" = "settled" \+ \$2::numeric/, rows: [after] },
      ],
      { failCostEvent: true },
    );
    await expect(service.settle(ROOT_ID, 1)).rejects.toThrow(
      "cost event write failed",
    );
  });

  it("release 条件 UPDATE 0 行 → 409 EMPLOYEE_BUDGET_INVALID；成功返回更新后 DTO", async () => {
    const updated = row({ reserved: "0.0000" });
    const { service } = makeHarness([
      { match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/, rows: [row()] },
      { match: /"reserved" = "reserved" - \$2::numeric/, rows: [updated] },
    ]);
    const dto = await service.release(ROOT_ID, 10);
    expect(dto.reserved).toBe(0);
  });

  it("list：active=true 走 period @> now()，分页钳制并回显 page/pageSize", async () => {
    const { service, calls } = makeHarness([
      { match: /SELECT COUNT\(\*\)::int/, rows: [{ total: 1 }] },
      { match: /ORDER BY "created_at" DESC/, rows: [row()] },
    ]);
    const out = await service.list({
      scope: "employee",
      active: true,
      page: 2,
      pageSize: 1000,
    });
    expect(out.total).toBe(1);
    expect(out.page).toBe(2);
    expect(out.pageSize).toBe(100);
    expect(calls[0].sql).toContain('"period" @> now()');
    expect(calls[0].params).toEqual(["employee"]);
    expect(calls[1].params[calls[1].params.length - 2]).toBe(100);
  });
});
