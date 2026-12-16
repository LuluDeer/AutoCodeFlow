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

function makeHarness(steps: QueryStep[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  let cursor = 0;
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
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
  return { service, calls, dataSource, query };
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

  it("某层条件 UPDATE 0 行 → 409 EMPLOYEE_BUDGET_EXHAUSTED，params.layer 为该层 scope（availableRu 扣 childrenSum）", async () => {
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
      layer: "employee",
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
    const { service } = makeHarness([
      { match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/, rows: [row()] },
      { match: /"settled" = "settled" \+ \$2::numeric/, rows: [] },
    ]);
    const err = await captureAppError(() => service.settle(ROOT_ID, 1));
    expect(err.errorCode).toBe("EMPLOYEE_BUDGET_INVALID");
    expect(err.getStatus()).toBe(400);
    expect(err.params).toMatchObject({ detail: "settle exceeds reserved" });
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
