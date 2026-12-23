/**
 * fork 预算认领竞争 —— AGENTS §4.4 第 3 级（真 PG + 真 Nest + 真 DataSource）。
 *
 * 跑法（throwaway 一次性库；库名必须匹配 /_test|_e2e$/）：
 *   cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=acf_budget_claim_e2e \
 *     DB_USERNAME=<user> DB_PASSWORD=<pass> \
 *     npx jest --config ./test/jest-e2e.json fork-budget-claim-race --runInBand
 *
 * 隔离纪律：DB_DATABASE 必须显式给出且只指向 throwaway 库；不建库、不跑迁移、
 * 不 DROP DATABASE，直接使用已迁移好的 public 表。所有 id / dedupe_key 用
 * randomUUID，afterEach/finally 只按 UUID 删自己 seed 的行，绝不 truncate。
 *
 * 唯一替身：包在真 ORCH_BUDGET_PORT 外的 observer wrapper —— reserve/settle/release
 * 全部委托给真 EmployeeBudgetService；测试只在 release 上计数 / 装 gate / 按需抛错。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { Injectable } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { TypeOrmModule } from "@nestjs/typeorm";
import * as dotenv from "dotenv";
import { DataSource, type EntityManager } from "typeorm";

import { EmployeeBudgetService } from "../src/modules/employee/budget/employee-budget.service";
import {
  ORCH_BUDGET_PORT,
  type OrchBudgetPort,
} from "../src/modules/orchestration/dispatch/employee-lease-budget.port";
import { ORCH_EMPLOYEE_PROVIDERS } from "../src/modules/orchestration/__tests__/employee-port.providers";
import { OrchestrationBudgetReclaimSweepService } from "../src/modules/orchestration/sweep/orchestration-budget-reclaim-sweep.service";
import { claimForkBudgetRelease } from "../src/modules/orchestration/sweep/fork-budget-release-claim.util";
import type { BudgetReclaimSweepResult } from "../src/modules/orchestration/sweep/orchestration-budget-reclaim.util";

jest.setTimeout(180_000);

/** 凭据从 apps/admin-api/.env 读；DB_DATABASE 只认调用方显式给的 throwaway 库。 */
const ENV_FILE = path.resolve(__dirname, "..", ".env");
const FILE_ENV: Record<string, string> = fs.existsSync(ENV_FILE)
  ? dotenv.parse(fs.readFileSync(ENV_FILE))
  : {};

function normalizeHost(raw: unknown): string {
  const host = String(raw ?? "").trim();
  return !host || host === "postgres" || host === "localhost"
    ? "127.0.0.1"
    : host;
}

const DB_NAME = process.env.DB_DATABASE ?? "";

/** 只允许一次性 *_test / *_e2e 库；fail-closed，先校验再连库。 */
function assertThrowawayDatabase(): void {
  if (!/_test$|_e2e$/.test(DB_NAME)) {
    throw new Error(
      `FORK-CLAIM-RACE 只允许 *_test / *_e2e throwaway 库（实际 ${DB_NAME || "<unset>"}）`,
    );
  }
}

const scoped = {
  type: "postgres" as const,
  host: normalizeHost(process.env.DB_HOST ?? FILE_ENV.DB_HOST),
  port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
  password: process.env.DB_PASSWORD ?? FILE_ENV.DB_PASSWORD ?? "",
  database: DB_NAME,
  entities: [],
  synchronize: false,
  migrationsRun: false,
};

/**
 * 唯一替身：真预算端口外的 observer/spy。三个方法都逐字委托真服务，
 * 测试面只在 release 入口计数、await gate、按注入抛错。
 */
@Injectable()
class ObservedBudgetPort implements OrchBudgetPort {
  readonly releaseCalls: Array<{
    allocationId: string;
    amountRu: unknown;
    withManager: boolean;
  }> = [];

  /** 一次性 gate：第一次 release 进入后先 await 它，再委托真服务。 */
  releaseGate: Promise<void> | null = null;

  /** 一次性注入：第一次 release 在委托真服务之前抛出。 */
  failNextReleaseWith: Error | null = null;

  constructor(private readonly real: EmployeeBudgetService) {}

  reset(): void {
    this.releaseCalls.length = 0;
    this.releaseGate = null;
    this.failNextReleaseWith = null;
  }

  reserve(
    allocationId: string,
    amountRu: unknown,
    manager?: EntityManager,
  ): Promise<unknown> {
    return this.real.reserve(allocationId, amountRu, manager);
  }

  settle(
    allocationId: string,
    amountRu: unknown,
    manager?: EntityManager,
  ): Promise<unknown> {
    return this.real.settle(allocationId, amountRu, manager);
  }

  async release(
    allocationId: string,
    amountRu: unknown,
    manager?: EntityManager,
  ): Promise<unknown> {
    this.releaseCalls.push({
      allocationId,
      amountRu,
      withManager: Boolean(manager),
    });
    const gate = this.releaseGate;
    this.releaseGate = null;
    if (gate) await gate;

    const injected = this.failNextReleaseWith;
    this.failNextReleaseWith = null;
    if (injected) throw injected;

    return this.real.release(allocationId, amountRu, manager);
  }
}

interface Fixture {
  runId: string;
  graphId: string;
  nodeId: string;
  allocationId: string;
  orphanId: string;
  keeperId: string;
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

describe("fork 预算认领竞争（真 PG + 真 Nest + 真 DataSource）", () => {
  let moduleRef: TestingModule;
  let db: DataSource;
  let sweepService: OrchestrationBudgetReclaimSweepService;
  let observed: ObservedBudgetPort;

  const tracked: Fixture[] = [];

  async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await db.query(sql, params)) as T[];
  }

  /** 直接用迁移后的 public 表 seed 最小行；两个 node_run 共用同一 allocation。 */
  async function seedFixture(): Promise<Fixture> {
    const fx: Fixture = {
      runId: randomUUID(),
      graphId: randomUUID(),
      nodeId: randomUUID(),
      allocationId: randomUUID(),
      orphanId: randomUUID(),
      keeperId: randomUUID(),
    };
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60_000);
    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60_000);

    await query(
      `INSERT INTO "budget_allocation"
         ("id", "scope", "scope_id", "parent_id", "period", "amount_ru", "reserved", "settled")
       VALUES ($1::uuid, 'run', $2::uuid, NULL,
               tstzrange($3::timestamptz, $4::timestamptz, '[)'),
               '100.0000'::numeric, '5.0000'::numeric, '0.0000'::numeric)`,
      [
        fx.allocationId,
        fx.runId,
        "2026-01-01T00:00:00.000Z",
        "2027-01-01T00:00:00.000Z",
      ],
    );
    await query(
      `INSERT INTO "orchestration_graph"
         ("id", "name", "version", "owner_employee_id", "spec", "status", "dedupe_key")
       VALUES ($1::uuid, $2::varchar, 1, $3::uuid, '{}'::jsonb, 'active', $4::varchar)`,
      [fx.graphId, `claim-race-${fx.runId}`, randomUUID(), randomUUID()],
    );
    await query(
      `INSERT INTO "orchestration_run"
         ("id", "graph_id", "graph_version", "root_work_item_id", "trace_id", "state", "idempotency_key")
       VALUES ($1::uuid, $2::uuid, 1, $3::uuid, $4::varchar, 'running', $5::varchar)`,
      [
        fx.runId,
        fx.graphId,
        randomUUID(),
        `claim-race-${fx.runId}`,
        randomUUID(),
      ],
    );
    await query(
      `INSERT INTO "orchestration_node"
         ("id", "graph_id", "node_key", "node_type", "config", "max_attempts")
       VALUES ($1::uuid, $2::uuid, $3::varchar, 'agent_run', '{}'::jsonb, 2)`,
      [fx.nodeId, fx.graphId, `fork-${fx.nodeId}`],
    );
    // ① 孤儿行：终态 + 过 grace + forkBudgetRu，是 sweep 的切片候选。
    await query(
      `INSERT INTO "orchestration_node_run"
         ("id", "run_id", "node_id", "state", "attempt", "input_snapshot",
          "budget_allocation_id", "dedupe_key", "started_at", "finished_at")
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'cancelled', 1,
               $4::jsonb, $5::uuid, $6::varchar, $7::timestamptz, $8::timestamptz)`,
      [
        fx.orphanId,
        fx.runId,
        fx.nodeId,
        JSON.stringify({ forkBudgetRu: "1.0000" }),
        fx.allocationId,
        randomUUID(),
        threeHoursAgo,
        twoHoursAgo,
      ],
    );
    // ② keeper 行：仍 running 且无 forkBudgetRu —— SELECT_ORPHAN_NODE_ALLOCATIONS_SQL
    // 的 NOT EXISTS 判据不成立，避免 sweep 把整笔 5.0000 reserved 一次回收。
    await query(
      `INSERT INTO "orchestration_node_run"
         ("id", "run_id", "node_id", "state", "attempt", "input_snapshot",
          "budget_allocation_id", "dedupe_key")
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'running', 2,
               '{}'::jsonb, $4::uuid, $5::varchar)`,
      [fx.keeperId, fx.runId, fx.nodeId, fx.allocationId, randomUUID()],
    );

    tracked.push(fx);
    return fx;
  }

  async function cleanupFixture(fx: Fixture): Promise<void> {
    await query(
      `DELETE FROM "orchestration_node_run" WHERE "id" = ANY($1::uuid[])`,
      [[fx.orphanId, fx.keeperId]],
    );
    await query(`DELETE FROM "orchestration_run" WHERE "id" = $1::uuid`, [
      fx.runId,
    ]);
    await query(`DELETE FROM "orchestration_node" WHERE "id" = $1::uuid`, [
      fx.nodeId,
    ]);
    await query(`DELETE FROM "orchestration_graph" WHERE "id" = $1::uuid`, [
      fx.graphId,
    ]);
    await query(`DELETE FROM "budget_allocation" WHERE "id" = $1::uuid`, [
      fx.allocationId,
    ]);
    const at = tracked.indexOf(fx);
    if (at >= 0) tracked.splice(at, 1);
  }

  async function readState(
    fx: Fixture,
  ): Promise<{ marker: string | null; reserved: string }> {
    const markers = await query<{ marker: string | null }>(
      `SELECT "input_snapshot"->>'forkBudgetReleased' AS marker
         FROM "orchestration_node_run" WHERE "id" = $1::uuid`,
      [fx.orphanId],
    );
    const allocations = await query<{ reserved: string }>(
      `SELECT "reserved"::text AS reserved FROM "budget_allocation" WHERE "id" = $1::uuid`,
      [fx.allocationId],
    );
    return {
      marker: markers[0]?.marker ?? null,
      reserved: allocations[0]?.reserved ?? "",
    };
  }

  beforeAll(async () => {
    assertThrowawayDatabase();
    moduleRef = await Test.createTestingModule({
      imports: [TypeOrmModule.forRoot(scoped)],
      providers: [
        ...ORCH_EMPLOYEE_PROVIDERS,
        ObservedBudgetPort,
        // 后写的绑定覆盖 ORCH_EMPLOYEE_PROVIDERS 里的 useExisting，
        // 让 helper 与真 sweep 都走同一个 observer（底层仍是真服务）。
        { provide: ORCH_BUDGET_PORT, useExisting: ObservedBudgetPort },
        OrchestrationBudgetReclaimSweepService,
      ],
    }).compile();

    db = moduleRef.get(DataSource);
    sweepService = moduleRef.get(OrchestrationBudgetReclaimSweepService);
    observed = moduleRef.get(ORCH_BUDGET_PORT) as ObservedBudgetPort;
    expect(db.isInitialized).toBe(true);
    expect(observed).toBeInstanceOf(ObservedBudgetPort);
  });

  afterEach(async () => {
    observed?.reset();
    for (const fx of [...tracked]) {
      try {
        await cleanupFixture(fx);
      } catch {
        // throwaway 库随后整体销毁；清理由 finally 主路径负责，这里只兜底。
      }
    }
  });

  afterAll(async () => {
    if (moduleRef) await moduleRef.close();
  });

  it("并发认领 12 轮：helper 与真 sweep 只有一路 release，marker 与账本一致", async () => {
    const winners: Array<"helper" | "sweep"> = [];

    for (let round = 1; round <= 12; round += 1) {
      const fx = await seedFixture();
      try {
        observed.reset();
        // 该轮第一次 release 先等 gate（start 后约 50ms 放行），把两路
        // 真数据库操作窗口拉开；之后 gate 自动失效。
        observed.releaseGate = delay(50);

        const args = {
          nodeRunId: fx.orphanId,
          allocationId: fx.allocationId,
          forkBudgetRu: "1.0000",
        };
        const [helper, sweep] = await Promise.allSettled([
          claimForkBudgetRelease({ dataSource: db, budget: observed }, args),
          sweepService.sweepOrphanedBudgetReservations(new Date(), {
            graceMs: 0,
            limit: 200,
          }),
        ]);
        if (helper.status !== "fulfilled") throw helper.reason;
        if (sweep.status !== "fulfilled") throw sweep.reason;

        const helperReleased = helper.value.released ? 1 : 0;
        const sweepReleased = (sweep.value as BudgetReclaimSweepResult)
          .releasedRu.length;
        expect(helperReleased + sweepReleased).toBe(1);
        expect(observed.releaseCalls).toHaveLength(1);

        const afterFirst = await readState(fx);
        expect(afterFirst.marker).toBe("true");
        expect(afterFirst.reserved).toBe("4.0000");
        console.log(
          `[fork-claim-race] round=${round} winner=${
            helperReleased === 1 ? "helper" : "sweep"
          } marker=${afterFirst.marker} reserved=${afterFirst.reserved}`,
        );

        const second = await sweepService.sweepOrphanedBudgetReservations(
          new Date(),
          {
            graceMs: 0,
            limit: 200,
          },
        );
        expect(second.releasedRu).toHaveLength(0);
        expect((await readState(fx)).reserved).toBe("4.0000");

        winners.push(helperReleased === 1 ? "helper" : "sweep");
      } finally {
        observed.releaseGate = null;
        await cleanupFixture(fx);
      }
    }

    const helperWins = winners.filter((w) => w === "helper").length;
    console.log(
      `[fork-claim-race] winner distribution over 12 rounds: helper=${helperWins}, sweep=${winners.length - helperWins}`,
    );
  });

  it("release 失败整事务回滚、marker 不落；取消注入后重试成功且 sweep 不再释放", async () => {
    const fx = await seedFixture();
    try {
      const args = {
        nodeRunId: fx.orphanId,
        allocationId: fx.allocationId,
        forkBudgetRu: "1.0000",
      };

      observed.reset();
      observed.failNextReleaseWith = new Error("injected release failure");
      await expect(
        claimForkBudgetRelease({ dataSource: db, budget: observed }, args),
      ).rejects.toThrow("injected release failure");

      const afterFailure = await readState(fx);
      expect(afterFailure.marker === "true").toBe(false);
      expect(afterFailure.reserved).toBe("5.0000");

      const outcome = await claimForkBudgetRelease(
        { dataSource: db, budget: observed },
        args,
      );
      expect(outcome).toEqual({ claimed: true, released: true });

      const afterRetry = await readState(fx);
      expect(afterRetry.marker).toBe("true");
      expect(afterRetry.reserved).toBe("4.0000");

      const sweep = await sweepService.sweepOrphanedBudgetReservations(
        new Date(),
        {
          graceMs: 0,
          limit: 200,
        },
      );
      expect(sweep.releasedRu).toHaveLength(0);
      expect((await readState(fx)).reserved).toBe("4.0000");
    } finally {
      observed.reset();
      await cleanupFixture(fx);
    }
  });
});
