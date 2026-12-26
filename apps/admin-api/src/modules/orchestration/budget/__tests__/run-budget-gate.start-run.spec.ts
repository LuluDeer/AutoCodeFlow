import { AppError } from "../../../../common/errors/app-error";
import { OrchestrationService } from "../../orchestration.service";
import {
  RUN_BUDGET_GATE_SNAPSHOT_KEY,
  RUN_BUDGET_REASONS,
  RUN_BUDGET_SETTLED_DEGRADE_PERCENT,
  SELECT_ACTIVE_RUN_BUDGET_SQL,
} from "../run-budget-gate.util";

/**
 * P1-3 · startRun 落闸的接线验证（内存替身，第 2 级）。
 *
 * 假 DataSource 只做三件事：给 startRun 的仓储读提供最小种子；把
 * dataSource.query（run-scope 预算分配只读 SELECT）的结果喂成各场景；
 * 用 manager.insert 记录 OrchestrationRun 行以断言 contextSnapshot。
 */

interface FakeRow {
  id: string;
  [key: string]: unknown;
}

const G = "11111111-1111-1111-1111-111111111111";
const N = "22222222-2222-2222-2222-222222222222";
const WORK_ITEM = "33333333-3333-3333-3333-333333333333";
const CREATED_AT = new Date("2026-12-14T00:00:00.000Z");

const START_RUN = {
  graphVersion: 1,
  rootWorkItemId: WORK_ITEM,
  idempotencyKey: "run-budget-gate-idem-1",
};

function matches(row: FakeRow, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

function makeRepo(rows: FakeRow[]) {
  return {
    rows,
    async findOne({ where }: { where?: Record<string, unknown> }) {
      return rows.find((row) => matches(row, where)) ?? null;
    },
    async find(options?: { where?: Record<string, unknown> }) {
      return rows.filter((row) => matches(row, options?.where));
    },
    async insert(payload: Record<string, unknown>) {
      const row = {
        createdAt: CREATED_AT,
        ...payload,
      } as unknown as FakeRow;
      rows.push(row);
      return { identifiers: [{ id: row.id }], generatedMaps: [], raw: [] };
    },
  };
}

type BudgetQueryResult = unknown | (() => Promise<unknown> | unknown);

function makeHarness(budgetQuery: BudgetQueryResult) {
  const repos: Record<string, ReturnType<typeof makeRepo>> = {
    OrchestrationGraph: makeRepo([
      { id: G, version: 1, name: "g", ownerEmployeeId: WORK_ITEM },
    ]),
    OrchestrationNode: makeRepo([
      {
        id: N,
        graphId: G,
        nodeKey: "root",
        nodeType: "employee_node",
        joinPolicy: null,
        config: {},
        createdAt: CREATED_AT,
      },
    ]),
    OrchestrationEdge: makeRepo([]),
    OrchestrationRun: makeRepo([]),
    OrchestrationNodeRun: makeRepo([]),
    OrchestrationTraceSpan: makeRepo([]),
  };
  const manager = {
    query: jest.fn(async () => []),
    getRepository: (entity: { name: string }) => repos[entity.name],
    insert: jest.fn(
      async (entity: { name: string }, payload: Record<string, unknown>) =>
        repos[entity.name].insert(payload),
    ),
  };
  const transaction = jest.fn(
    async (fn: (m: typeof manager) => Promise<unknown>) => fn(manager),
  );
  const query = jest.fn(async (sql: string) => {
    if (sql === SELECT_ACTIVE_RUN_BUDGET_SQL) {
      return typeof budgetQuery === "function"
        ? await (budgetQuery as () => unknown)()
        : (budgetQuery ?? null);
    }
    return [];
  });
  const dataSource = {
    getRepository: (entity: { name: string }) => repos[entity.name],
    transaction,
    query,
  };
  const service = new OrchestrationService(dataSource as never);
  return { service, repos, manager, transaction, query };
}

async function captureAppError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err: unknown) {
    expect(err).toBeInstanceOf(Error);
    return err as AppError;
  }
  throw new Error("expected AppError, but call resolved");
}

describe("startRun · run 级预算闸接线（内存替身）", () => {
  it("degrade：正常建 run，并把 verdict 记进 run.contextSnapshot.runBudgetGate", async () => {
    const h = makeHarness([
      { amountRu: "10.0000", reserved: "0.5000", settled: "8.0000" },
    ]);
    const result = await h.service.startRun(G, { ...START_RUN });
    const inserted = h.repos.OrchestrationRun.rows[0];

    expect(h.transaction).toHaveBeenCalledTimes(1);
    expect(h.repos.OrchestrationRun.rows).toHaveLength(1);
    expect(inserted.contextSnapshot).toMatchObject({
      [RUN_BUDGET_GATE_SNAPSHOT_KEY]: {
        verdict: "degrade",
        reason: RUN_BUDGET_REASONS.settledNearLimit,
      },
    });
    expect(result.id).toBe(inserted.id);
    // 只读 SELECT 的参数是新 run 的 id；走 scope='run' + 覆盖当前 period。
    expect(h.query).toHaveBeenCalledWith(SELECT_ACTIVE_RUN_BUDGET_SQL, [
      inserted.id,
    ]);
    expect(SELECT_ACTIVE_RUN_BUDGET_SQL).toContain(`"scope" = 'run'`);
    expect(SELECT_ACTIVE_RUN_BUDGET_SQL).toContain(`"period" @> now()`);
    expect(RUN_BUDGET_SETTLED_DEGRADE_PERCENT).toBe(80);
  });

  it("deny：抛既有码 EMPLOYEE_BUDGET_EXHAUSTED(409)，不开始事务、不建 run", async () => {
    const h = makeHarness([
      { amountRu: "10.0000", reserved: "11.0000", settled: "0" },
    ]);
    const err = await captureAppError(() =>
      h.service.startRun(G, { ...START_RUN }),
    );

    expect(err.errorCode).toBe("EMPLOYEE_BUDGET_EXHAUSTED");
    expect(err.getStatus()).toBe(409);
    expect(err.params).toMatchObject({
      layer: "run",
      reason: RUN_BUDGET_REASONS.exceeded,
    });
    expect(h.transaction).not.toHaveBeenCalled();
    expect(h.repos.OrchestrationRun.rows).toHaveLength(0);
    expect(h.repos.OrchestrationNodeRun.rows).toHaveLength(0);
    expect(h.manager.insert).not.toHaveBeenCalled();
  });

  it("allow：limit 存在且未超限/未逼近 ⇒ verdict=allow 落快照", async () => {
    const h = makeHarness([
      { amountRu: "10.0000", reserved: "1.0000", settled: "1.0000" },
    ]);
    await h.service.startRun(G, { ...START_RUN });
    const inserted = h.repos.OrchestrationRun.rows[0];
    expect(inserted.contextSnapshot).toMatchObject({
      [RUN_BUDGET_GATE_SNAPSHOT_KEY]: {
        verdict: "allow",
        reason: RUN_BUDGET_REASONS.withinLimit,
      },
    });
  });

  it("limit 缺失（查无生效 run 分配）⇒ fail-open allow，照常建 run", async () => {
    const h = makeHarness([]);
    const result = await h.service.startRun(G, { ...START_RUN });
    const inserted = h.repos.OrchestrationRun.rows[0];

    expect(h.repos.OrchestrationRun.rows).toHaveLength(1);
    expect(result.id).toBe(inserted.id);
    expect(inserted.contextSnapshot).toMatchObject({
      [RUN_BUDGET_GATE_SNAPSHOT_KEY]: {
        verdict: "allow",
        reason: RUN_BUDGET_REASONS.limitMissing,
      },
    });
  });

  it("预算 SELECT 抛错（如旧 schema 无此表）⇒ 视同 limit 缺失 fail-open，不阻断建 run", async () => {
    const h = makeHarness(() => {
      throw new Error('relation "budget_allocation" does not exist');
    });
    const result = await h.service.startRun(G, { ...START_RUN });
    expect(result.id).toBe(h.repos.OrchestrationRun.rows[0].id);
    expect(
      (
        h.repos.OrchestrationRun.rows[0].contextSnapshot as Record<
          string,
          unknown
        >
      )[RUN_BUDGET_GATE_SNAPSHOT_KEY],
    ).toMatchObject({
      verdict: "allow",
      reason: RUN_BUDGET_REASONS.limitMissing,
    });
  });

  it("保留调用方 contextSnapshot 的键，只追加 runBudgetGate", async () => {
    const h = makeHarness([]);
    await h.service.startRun(G, {
      ...START_RUN,
      contextSnapshot: { tenant: "t1" },
    });
    expect(h.repos.OrchestrationRun.rows[0].contextSnapshot).toMatchObject({
      tenant: "t1",
      [RUN_BUDGET_GATE_SNAPSHOT_KEY]: {
        verdict: "allow",
        reason: RUN_BUDGET_REASONS.limitMissing,
      },
    });
  });
});
