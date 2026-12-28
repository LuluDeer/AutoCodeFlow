import { AppError } from "../../../../common/errors/app-error";
import {
  EmployeeBudgetService,
  type BudgetSettleAttribution,
} from "../employee-budget.service";

/**
 * W39-6：settle 的成本事件**归因**分支（验收第 2 级：内存替身）。
 *
 * 钉三件事：
 *   · 不传归因 ⇒ 与 W38 逐字一致（默认 SQL、三个参数、scope 取被结算的分配行）；
 *   · 传 `node_run` ⇒ 换成归因 SQL：`scope`/`scope_id` 来自 $4/$5（节点 id），
 *     `work_item_id` 仍按分配父链补齐，`dedupe_key` 与默认路径同源；
 *   · 归因**不参与**幂等：同一笔重放（换不换归因）都只有一行。
 *
 * 边界：本文件只证明**应用层发出的 SQL 与参数**；列宽、CHECK 值域、真 PG 上的
 * 行内容与 23514/22001 语义由迁移用例与真 PG 迁移全量跑覆盖（见同名迁移 spec）。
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

const WORK_ITEM_ALLOC_ID = "00000000-0000-4000-8000-000000000004";
const RUN_ALLOC_ID = "00000000-0000-4000-8000-000000000005";
const NODE_RUN_ID = "00000000-0000-4000-8000-0000000000d1";
const OTHER_NODE_RUN_ID = "00000000-0000-4000-8000-0000000000d2";
const EMPLOYEE_ID = "00000000-0000-4000-8000-0000000000e1";

/** 归因 SQL 的独有标记（`scope`/`scope_id` 取自参数而不是分配行）。 */
const ATTRIBUTED_MARK = "SELECT $4::varchar";
/** 默认 SQL 的独有谓词（只有分配层级可记时才写事件）。 */
const LEGACY_MARK = `AND a."scope" IN ('work_item', 'run')`;

function row(overrides: Partial<BudgetRow> = {}): BudgetRow {
  return {
    id: RUN_ALLOC_ID,
    scope: "run",
    scope_id: "00000000-0000-4000-8000-0000000000bb",
    parent_id: WORK_ITEM_ALLOC_ID,
    period_start: "2026-12-01T00:00:00.000Z",
    period_end: "2027-01-01T00:00:00.000Z",
    amount_ru: "10000.0000",
    reserved: "3.0000",
    settled: "1.0000",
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

interface EventWrite {
  sql: string;
  params: unknown[];
}

function makeHarness(steps: QueryStep[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  /** 以 dedupe_key（$3）为幂等身份的内存事件账（模拟唯一索引 + ON CONFLICT）。 */
  const costEvents = new Map<string, EventWrite>();
  let cursor = 0;
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    // 成本事件：模拟 `ON CONFLICT ("dedupe_key") DO NOTHING`，不消费步骤计划。
    if (sql.includes('INSERT INTO "employee_cost_event"')) {
      const dedupeKey = String(params[2] ?? "");
      const write: EventWrite = { sql, params };
      if (costEvents.has(dedupeKey)) return [];
      costEvents.set(dedupeKey, write);
      return [{ id: `event-${costEvents.size}` }];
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
  return { service, calls, query, costEvents };
}

/** 一次成功的 settle：FOR UPDATE 读到 `before`，SETTLE 返回 `after`。 */
function settleSteps(before: BudgetRow, after: BudgetRow): QueryStep[] {
  return [
    { match: /WHERE "id" = \$1::uuid\s+FOR UPDATE/, rows: [before] },
    { match: /"settled" = "settled" \+ \$2::numeric/, rows: [after] },
  ];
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

const NODE_RUN_ATTRIBUTION: BudgetSettleAttribution = {
  scope: "node_run",
  nodeRunId: NODE_RUN_ID,
};

describe("EmployeeBudgetService.settle 归因（W39-6）", () => {
  it("不传归因：仍走 W38 的默认 SQL，只有三个参数（行为完全不变）", async () => {
    const before = row({ settled: "1.0000", reserved: "3.0000" });
    const after = row({ ...before, settled: "2.0000", reserved: "2.0000" });
    const { service, costEvents } = makeHarness(settleSteps(before, after));

    await service.settle(RUN_ALLOC_ID, 1);

    expect(costEvents.size).toBe(1);
    const write = [...costEvents.values()][0];
    // 默认 SQL：scope/scope_id 取被结算行，且带「分配层级可记」的谓词。
    expect(write.sql).toContain(LEGACY_MARK);
    expect(write.sql).not.toContain(ATTRIBUTED_MARK);
    expect(write.params).toEqual([
      RUN_ALLOC_ID,
      "1.0000",
      `budget_settle:${RUN_ALLOC_ID}:1.0000:1.0000`,
    ]);
  });

  it("传 node_run：换成归因 SQL，scope/scope_id 来自参数，work_item_id 仍按父链", async () => {
    const before = row({ settled: "1.0000", reserved: "3.0000" });
    const after = row({ ...before, settled: "2.0000", reserved: "2.0000" });
    const { service, costEvents } = makeHarness(settleSteps(before, after));

    await service.settle(RUN_ALLOC_ID, 1, undefined, NODE_RUN_ATTRIBUTION);

    expect(costEvents.size).toBe(1);
    const write = [...costEvents.values()][0];
    expect(write.sql).toContain(ATTRIBUTED_MARK);
    // 归因与分配层级解耦 ⇒ 不再有分配层级的 scope 谓词。
    expect(write.sql).not.toContain(LEGACY_MARK);
    // 列位序：$4 → "scope"（varchar），$5 → "scope_id"（uuid）。
    expect(write.sql).toContain(
      `("scope", "scope_id", "work_item_id", "amount_ru", "dedupe_key")`,
    );
    // work_item_id 仍是分配父链推导（归集口径不变）。
    expect(write.sql).toContain(
      `WHEN a."scope" = 'work_item' THEN a."scope_id"`,
    );
    expect(write.sql).toContain(`WHEN a."scope" = 'run' THEN (`);
    // 参数：金额与 dedupe_key 与默认路径同源，归因追加在后两位。
    expect(write.params).toEqual([
      RUN_ALLOC_ID,
      "1.0000",
      `budget_settle:${RUN_ALLOC_ID}:1.0000:1.0000`,
      "node_run",
      NODE_RUN_ID,
    ]);
  });

  it("同一笔重放：同归因只有一行，换归因也只有一行（归因不进幂等键）", async () => {
    const before = row({ settled: "1.0000", reserved: "3.0000" });
    const after = row({ ...before, settled: "2.0000", reserved: "2.0000" });
    const { service, costEvents } = makeHarness([
      ...settleSteps(before, after),
      ...settleSteps(before, after),
      ...settleSteps(before, after),
    ]);

    await service.settle(RUN_ALLOC_ID, 1, undefined, NODE_RUN_ATTRIBUTION);
    await service.settle(RUN_ALLOC_ID, 1, undefined, NODE_RUN_ATTRIBUTION);
    // 同一笔钱被另一条路径重放（换了节点归因）：仍必须被吸收，不能记第二笔。
    await service.settle(RUN_ALLOC_ID, 1, undefined, {
      scope: "node_run",
      nodeRunId: OTHER_NODE_RUN_ID,
    });

    expect(costEvents.size).toBe(1);
    expect([...costEvents.values()][0].params[4]).toBe(NODE_RUN_ID);
  });

  it("两次真实不同的 settle：带 node_run 归因仍落两行", async () => {
    const firstBefore = row({ settled: "1.0000", reserved: "5.0000" });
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
      ...settleSteps(firstBefore, firstAfter),
      ...settleSteps(secondBefore, secondAfter),
    ]);

    await service.settle(RUN_ALLOC_ID, 1, undefined, NODE_RUN_ATTRIBUTION);
    await service.settle(RUN_ALLOC_ID, 2, undefined, NODE_RUN_ATTRIBUTION);

    expect(costEvents.size).toBe(2);
  });

  it("assigned_employee 归因：scope_id 取员工 id（CHECK 扩出的另一层）", async () => {
    const before = row({
      id: WORK_ITEM_ALLOC_ID,
      scope: "work_item",
      scope_id: "00000000-0000-4000-8000-0000000000cc",
      parent_id: null,
      settled: "0.0000",
      reserved: "2.0000",
    });
    const after = row({ ...before, settled: "1.0000", reserved: "1.0000" });
    const { service, costEvents } = makeHarness(settleSteps(before, after));

    await service.settle(WORK_ITEM_ALLOC_ID, 1, undefined, {
      scope: "assigned_employee",
      assignedEmployeeId: EMPLOYEE_ID,
    });

    const write = [...costEvents.values()][0];
    expect(write.params.slice(3)).toEqual(["assigned_employee", EMPLOYEE_ID]);
  });

  it("归因 + manager：口径矛盾 ⇒ 400，且一条查询都不发（不静默丢弃归因）", async () => {
    const { service, query, costEvents } = makeHarness([]);

    const err = await captureAppError(() =>
      service.settle(RUN_ALLOC_ID, 1, { query } as never, NODE_RUN_ATTRIBUTION),
    );

    expect(err.errorCode).toBe("EMPLOYEE_BUDGET_INVALID");
    expect(err.params).toMatchObject({
      detail: expect.stringContaining("attribution"),
    });
    expect(query).not.toHaveBeenCalled();
    expect(costEvents.size).toBe(0);
  });

  it("归因缺 id / 非 UUID：400，不写半分钱", async () => {
    const { service, query } = makeHarness([]);

    const missing = await captureAppError(() =>
      service.settle(RUN_ALLOC_ID, 1, undefined, { scope: "node_run" }),
    );
    expect(missing.errorCode).toBe("EMPLOYEE_BUDGET_INVALID");
    expect(missing.params).toMatchObject({
      detail: expect.stringContaining("attribution.nodeRunId"),
    });

    const malformed = await captureAppError(() =>
      service.settle(RUN_ALLOC_ID, 1, undefined, {
        scope: "assigned_employee",
        assignedEmployeeId: "not-a-uuid",
      }),
    );
    expect(malformed.params).toMatchObject({
      detail: expect.stringContaining("attribution.assignedEmployeeId"),
    });
    expect(query).not.toHaveBeenCalled();
  });
});
