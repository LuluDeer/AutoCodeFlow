import { Logger } from "@nestjs/common";

import { AppError } from "../../../../common/errors/app-error";
import { OrchestrationService } from "../../orchestration.service";
import {
  RUN_BUDGET_GATE_SNAPSHOT_KEY,
  RUN_BUDGET_REASONS,
  RUN_BUDGET_SETTLED_DEGRADE_PERCENT,
  SELECT_ACTIVE_RUN_BUDGET_SQL,
} from "../run-budget-gate.util";
import {
  RUN_BUDGET_RUN_LIMIT_CONFIG_KEY,
  RUN_LIMIT_SOURCE_LABELS,
} from "../run-budget-limit.util";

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

function makeHarness(
  budgetQuery: BudgetQueryResult,
  systemConfig: { findOne: (key: string) => Promise<unknown> } | null = null,
) {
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
  const service = new OrchestrationService(
    dataSource as never,
    systemConfig as never,
  );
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
      layer: "employee_budget",
      scope: "run",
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

describe("startRun · run 级上限的可选配置键（仍不阻断建 run）", () => {
  const configOf = (value: unknown) => ({
    findOne: jest.fn(async (key: string) => ({ key, value })),
  });

  it("键存在 ⇒ 快照记 limitSource=config_key（来源②生效，照常建 run）", async () => {
    const h = makeHarness([], configOf("40"));
    const result = await h.service.startRun(G, { ...START_RUN });
    const inserted = h.repos.OrchestrationRun.rows[0];

    expect(result.id).toBe(inserted.id);
    expect(h.repos.OrchestrationRun.rows).toHaveLength(1);
    expect(inserted.contextSnapshot).toMatchObject({
      [RUN_BUDGET_GATE_SNAPSHOT_KEY]: {
        verdict: "allow",
        reason: RUN_BUDGET_REASONS.withinLimit,
        limitSource: "config_key",
        limitRu: "40.0000",
        limitMissing: false,
        checkedSources: [
          RUN_LIMIT_SOURCE_LABELS.allocation,
          RUN_LIMIT_SOURCE_LABELS.configKey,
        ],
      },
    });
  });

  it("键值非法 ⇒ 仍 allow（不把配置写错判成拒绝），快照记 limit_invalid + 日志点名", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      const h = makeHarness([], configOf("abc"));
      const result = await h.service.startRun(G, { ...START_RUN });
      const inserted = h.repos.OrchestrationRun.rows[0];

      expect(result.id).toBe(inserted.id);
      expect(inserted.contextSnapshot).toMatchObject({
        [RUN_BUDGET_GATE_SNAPSHOT_KEY]: {
          verdict: "allow",
          reason: RUN_BUDGET_REASONS.limitInvalid,
          limitSource: "none",
          limitRu: null,
          limitMissing: true,
        },
      });
      const logged = String(warn.mock.calls[0]?.[0] ?? "");
      expect(logged).toContain(RUN_BUDGET_RUN_LIMIT_CONFIG_KEY);
      expect(logged).toContain("abc");
    } finally {
      warn.mockRestore();
    }
  });

  it("缺 key（findOne 抛 CONFIG_ITEM_NOT_FOUND）⇒ 视同没配，照常建 run", async () => {
    const h = makeHarness([], {
      findOne: jest.fn(async () => {
        throw new Error("CONFIG_ITEM_NOT_FOUND");
      }),
    });
    const result = await h.service.startRun(G, { ...START_RUN });
    const inserted = h.repos.OrchestrationRun.rows[0];

    expect(result.id).toBe(inserted.id);
    expect(inserted.contextSnapshot).toMatchObject({
      [RUN_BUDGET_GATE_SNAPSHOT_KEY]: {
        verdict: "allow",
        reason: RUN_BUDGET_REASONS.limitMissing,
        limitSource: "none",
        limitMissing: true,
      },
    });
  });
});
