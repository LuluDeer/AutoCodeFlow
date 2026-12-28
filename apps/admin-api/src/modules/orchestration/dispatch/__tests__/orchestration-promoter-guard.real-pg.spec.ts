/**
 * P0 · 推进器两条新 SQL 的**真实 PG** 验证（最高一级=真实进程内集成，无 HTTP 层）。
 *
 * 为什么另起一个 spec：Wave 36 的两条语句承担关键行为（候选判据 + 半状态收敛的
 * result.promoter 与 sla_at），而 chk_orch_node_run_sla / jsonb 合并 / 区间算术这些
 * 只有真 PG 能证明。内存替身证明不了「blocked 必带 sla_at」（23514 是 DDL 拒绝），
 * 也证明不了 jsonb_build_object(... NULL ...) 落成 JSON null 而不是缺键。
 *
 * 独立 schema promoter_<random8>，只允许 *_test 库；无 DB_HOST 时整组 skip
 * （与 dispatch.real-pg.spec.ts 同一套护栏）。
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource, QueryRunner } from "typeorm";

import { CreateOrchestrationGraph1790000000243 } from "../../../../migrations/1790000000243-CreateOrchestrationGraph";
import { CreateOrchestrationRun1790000000244 } from "../../../../migrations/1790000000244-CreateOrchestrationRun";
import {
  CONVERGE_STALLED_PROMOTION_SQL,
  ORCH_PROMOTER_BLOCK_DEFAULT_SLA_MS,
  PROMOTER_CONVERGED_REASON,
  PROMOTER_RESULT_KEY,
  SELECT_PROMOTION_CANDIDATES_SQL,
  affectedRowsOf,
  derivePromotionVerdict,
} from "../orchestration-promoter-guard.util";

jest.setTimeout(120_000);

function readRootEnv(): Record<string, string> {
  const file = path.resolve(__dirname, "../../../../../../../.env");
  try {
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}
const FILE_ENV = readRootEnv();

function dbHost(): string {
  const candidate = process.env.DB_HOST ?? FILE_ENV.DB_HOST;
  if (!candidate || candidate === "postgres" || candidate === "localhost") {
    return "127.0.0.1";
  }
  return candidate;
}

const DB = {
  host: dbHost(),
  port: Number(process.env.DB_PORT ?? FILE_ENV.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? FILE_ENV.DB_USERNAME ?? "autoflow",
  password: process.env.DB_PASSWORD ?? FILE_ENV.DB_PASSWORD ?? "",
  database: process.env.DB_DATABASE ?? FILE_ENV.DB_DATABASE ?? "autoflow",
};

const HAS_DB = Boolean(process.env.DB_HOST);
const describeWithPg = HAS_DB ? describe : describe.skip;

const RUN_TAG = randomUUID().slice(0, 8);
const SCHEMA = "promoter_" + RUN_TAG;

let admin: DataSource;
let ds: DataSource;
let qr: QueryRunner;

async function exec(sql: string, params?: unknown[]): Promise<unknown[]> {
  return ds.query(sql, params);
}

async function rows<T>(sql: string, params?: unknown[]): Promise<T[]> {
  return ds.query(sql, params) as Promise<T[]>;
}

interface Seeded {
  graphId: string;
  nodeId: string;
  runId: string;
  nodeRunId: string;
}

interface SeedOptions {
  graphStatus?: string;
  runState?: string;
  nodeRunState?: string;
  nodeSlaMs?: number | null;
  assignedEmployeeId?: string | null;
  config?: Record<string, unknown>;
  inputSnapshot?: Record<string, unknown>;
  rootWorkItemId?: string | null;
  withIncomingEdge?: boolean;
  /** 过期租约 / 活租约 / 没有租约。 */
  lease?: "expired" | "live" | null;
  /** 同一批次里的排序锚点（run.created_at）。 */
  createdAt?: string;
}

async function seed(over: SeedOptions = {}): Promise<Seeded> {
  const graphId = randomUUID();
  const nodeId = randomUUID();
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  const workItemId = randomUUID();

  await exec(
    'INSERT INTO "orchestration_graph" ' +
      '("id","name","version","owner_employee_id","spec","status","dedupe_key","created_at","updated_at") ' +
      "VALUES ($1::uuid,$2,$3,$4::uuid,'{}'::jsonb,$5,$6,now(),now())",
    [
      graphId,
      "promoter-" + RUN_TAG,
      1,
      randomUUID(),
      over.graphStatus ?? "active",
      "graph:" + graphId,
    ],
  );
  await exec(
    'INSERT INTO "orchestration_node" ' +
      '("id","graph_id","node_key","node_type","config","max_attempts","sla_ms","created_at") ' +
      "VALUES ($1::uuid,$2::uuid,$3,'employee_node',$4::jsonb,1,$5,now())",
    [
      nodeId,
      graphId,
      "root-" + nodeId.slice(0, 8),
      JSON.stringify(over.config ?? { employeeId: randomUUID() }),
      over.nodeSlaMs === undefined ? null : over.nodeSlaMs,
    ],
  );
  if (over.withIncomingEdge) {
    const parentId = randomUUID();
    await exec(
      'INSERT INTO "orchestration_node" ' +
        '("id","graph_id","node_key","node_type","config","max_attempts","created_at") ' +
        "VALUES ($1::uuid,$2::uuid,$3,'employee_node','{}'::jsonb,1,now())",
      [parentId, graphId, "parent-" + parentId.slice(0, 8)],
    );
    await exec(
      'INSERT INTO "orchestration_edge" ' +
        '("id","graph_id","from_node_id","to_node_id","created_at") ' +
        "VALUES ($1::uuid,$2::uuid,$3::uuid,$4::uuid,now())",
      [randomUUID(), graphId, parentId, nodeId],
    );
  }
  await exec(
    'INSERT INTO "orchestration_run" ' +
      '("id","graph_id","graph_version","root_work_item_id","trace_id","state",' +
      '"idempotency_key","context_snapshot","created_at") ' +
      "VALUES ($1::uuid,$2::uuid,1,$3::uuid,$4,$5,$6,'{}'::jsonb,$7::timestamptz)",
    [
      runId,
      graphId,
      over.rootWorkItemId === null ? null : (over.rootWorkItemId ?? workItemId),
      "trace-" + runId.slice(0, 8),
      over.runState ?? "created",
      "run:" + runId,
      over.createdAt ?? "2026-01-01T00:00:00Z",
    ],
  );
  await exec(
    'INSERT INTO "orchestration_node_run" ' +
      '("id","run_id","node_id","state","attempt","assigned_employee_id",' +
      '"input_snapshot","result","checkpoint_seq","dedupe_key") ' +
      "VALUES ($1::uuid,$2::uuid,$3::uuid,$4,1,$5::uuid,$6::jsonb,NULL,0,$7)",
    [
      nodeRunId,
      runId,
      nodeId,
      over.nodeRunState ?? "created",
      over.assignedEmployeeId === undefined
        ? randomUUID()
        : over.assignedEmployeeId,
      JSON.stringify(
        over.inputSnapshot === undefined
          ? { workItemId: workItemId }
          : over.inputSnapshot,
      ),
      runId + ":" + nodeId,
    ],
  );

  const lease = over.lease ?? null;
  if (lease !== null) {
    const expiresAt =
      lease === "live"
        ? "now() + interval '300 seconds'"
        : "now() - interval '1 second'";
    await exec(
      'INSERT INTO "resource_lease" ' +
        '("resource_key","holder_run_id","mode","fencing_token","expires_at") ' +
        "VALUES ($1,$2,'exclusive',1," +
        expiresAt +
        ")",
      ["node:" + nodeRunId, nodeRunId],
    );
  }

  return { graphId, nodeId, runId, nodeRunId };
}

interface NodeRunRow {
  state: string;
  slaAt: string | null;
  result: Record<string, unknown> | null;
  slaAtEpoch: string | null;
  nowEpoch: string;
}

async function readNodeRun(nodeRunId: string): Promise<NodeRunRow> {
  const out = await rows<NodeRunRow>(
    'SELECT "state" AS "state",\n' +
      '       "sla_at" AS "slaAt",\n' +
      '       "result" AS "result",\n' +
      '       extract(epoch FROM "sla_at")::text AS "slaAtEpoch",\n' +
      '       extract(epoch FROM now())::text AS "nowEpoch"\n' +
      '  FROM "orchestration_node_run" WHERE "id" = $1::uuid',
    [nodeRunId],
  );
  return out[0];
}

async function converge(
  limit = 50,
  defaultSlaMs = ORCH_PROMOTER_BLOCK_DEFAULT_SLA_MS,
): Promise<string[]> {
  // UPDATE ... RETURNING 经 query() 回来的是 [rows, affected]，与服务走同一条归一。
  const written = affectedRowsOf<{ nodeRunId: string }>(
    await ds.query(CONVERGE_STALLED_PROMOTION_SQL, [limit, defaultSlaMs]),
  );
  return written.map((row) => String(row.nodeRunId));
}

beforeAll(async () => {
  if (!HAS_DB) return;
  if (!/_test$/.test(DB.database)) {
    throw new Error("本 spec 只允许连 *_test 库（实际 " + DB.database + "）");
  }
  admin = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [],
    synchronize: false,
    installExtensions: false,
  }).initialize();
  await admin.query('CREATE SCHEMA "' + SCHEMA + '"');

  ds = await new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [],
    synchronize: false,
    installExtensions: false,
    extra: { max: 4, options: "-c search_path=" + SCHEMA + ",public" },
  }).initialize();
  qr = ds.createQueryRunner();
  await qr.connect();
  await qr.query('SET search_path TO "' + SCHEMA + '", public');

  // 迁移 244 引用 budget_allocation；租约表由 employee 域迁移创建（此处最小替身）。
  await qr.query(
    'CREATE TABLE "budget_allocation" (' +
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),' +
      '"scope" varchar(16) NOT NULL,' +
      '"scope_id" uuid NOT NULL,' +
      '"parent_id" uuid NULL,' +
      '"period" tstzrange NOT NULL,' +
      '"amount_ru" numeric(18,4) NOT NULL,' +
      '"reserved" numeric(18,4) NOT NULL DEFAULT 0,' +
      '"settled" numeric(18,4) NOT NULL DEFAULT 0,' +
      '"created_at" timestamptz NOT NULL DEFAULT now(),' +
      '"updated_at" timestamptz NOT NULL DEFAULT now())',
  );
  await qr.query(
    'CREATE TABLE "resource_lease" (' +
      '"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),' +
      '"resource_key" varchar(255) NOT NULL UNIQUE,' +
      '"holder_run_id" varchar(128) NOT NULL,' +
      '"mode" varchar(16) NOT NULL DEFAULT ' +
      "'exclusive'" +
      "," +
      '"fencing_token" bigint NOT NULL,' +
      '"expires_at" timestamptz NOT NULL,' +
      '"created_at" timestamptz NOT NULL DEFAULT now(),' +
      '"updated_at" timestamptz NOT NULL DEFAULT now())',
  );
  for (const migration of [
    new CreateOrchestrationGraph1790000000243(),
    new CreateOrchestrationRun1790000000244(),
  ]) {
    await migration.up(qr);
  }
});

afterAll(async () => {
  if (!HAS_DB) return;
  try {
    if (qr) {
      await qr.query("SET search_path TO public");
      await qr.release();
    }
    if (ds?.isInitialized) await ds.destroy();
    if (admin?.isInitialized) {
      await admin.query('DROP SCHEMA IF EXISTS "' + SCHEMA + '" CASCADE');
      await admin.destroy();
    }
  } catch {
    // teardown 失败不掩盖断言结果
  }
});

describeWithPg("推进器 guard · 真实 PG（独立 schema）", () => {
  describe("SELECT_PROMOTION_CANDIDATES_SQL", () => {
    it("只捞 created 根，并带出 node.config / root_work_item_id / input_snapshot 供判据用", async () => {
      const employeeId = randomUUID();
      // assigned_employee_id 留空 ⇒ 判据必须回退到 node.config.employeeId，
      // 顺带证明候选行确实把 node.config 带出来了。
      const seeded = await seed({
        assignedEmployeeId: null,
        config: { employeeId },
      });
      const candidates = await rows<Record<string, unknown>>(
        SELECT_PROMOTION_CANDIDATES_SQL,
        [200],
      );
      const mine = candidates.find((row) => row.nodeRunId === seeded.nodeRunId);
      expect(mine).toBeDefined();
      expect(String(mine?.runId)).toBe(seeded.runId);
      expect(mine?.hasIncomingEdge).toBe(false);
      expect((mine?.nodeConfig as Record<string, unknown>).employeeId).toBe(
        employeeId,
      );
      expect(String(mine?.rootWorkItemId ?? "")).not.toBe("");
      // 判据能在这条真实候选行上直接下结论（SQL 与 TS 两半对得上）。
      const verdict = derivePromotionVerdict(
        mine as unknown as Parameters<typeof derivePromotionVerdict>[0],
      );
      expect(verdict.reason).toBeNull();
      expect(verdict.ticket?.employeeId).toBe(employeeId);
    });

    it("四个排除面各一行：run 非 created / 图非 active / 有入边 / 节点已 queued", async () => {
      const notCreated = await seed({ runState: "running" });
      const archived = await seed({ graphStatus: "archived" });
      const child = await seed({ withIncomingEdge: true });
      const alreadyQueued = await seed({ nodeRunState: "queued" });

      const candidates = await rows<{ nodeRunId: string }>(
        SELECT_PROMOTION_CANDIDATES_SQL,
        [200],
      );
      const ids = new Set(candidates.map((row) => String(row.nodeRunId)));
      expect(ids.has(notCreated.nodeRunId)).toBe(false);
      expect(ids.has(archived.nodeRunId)).toBe(false);
      expect(ids.has(child.nodeRunId)).toBe(false);
      expect(ids.has(alreadyQueued.nodeRunId)).toBe(false);
    });

    it("有界：3 个候选 + LIMIT 2 ⇒ 2 行，且饿死面朝最老的 run", async () => {
      const oldest = await seed({ createdAt: "2025-12-01T00:00:00Z" });
      const middle = await seed({ createdAt: "2025-12-02T00:00:00Z" });
      const newest = await seed({ createdAt: "2025-12-03T00:00:00Z" });

      const candidates = await rows<{ nodeRunId: string }>(
        SELECT_PROMOTION_CANDIDATES_SQL,
        [2],
      );
      expect(candidates).toHaveLength(2);
      const ids = candidates.map((row) => String(row.nodeRunId));
      expect(ids).toContain(oldest.nodeRunId);
      expect(ids).toContain(middle.nodeRunId);
      expect(ids).not.toContain(newest.nodeRunId);
    });
  });

  describe("CONVERGE_STALLED_PROMOTION_SQL", () => {
    it("租约已过期 ⇒ blocked + sla_at（DDL 约束满足）+ result.promoter", async () => {
      const seeded = await seed({ nodeRunState: "queued", lease: "expired" });
      const written = await converge();
      expect(written).toContain(seeded.nodeRunId);

      const row = await readNodeRun(seeded.nodeRunId);
      expect(row.state).toBe("blocked");
      expect(row.slaAt).not.toBeNull();
      // 期限 = now + 兜底 30 分钟（节点没配 sla_ms）。
      const deltaMs = (Number(row.slaAtEpoch) - Number(row.nowEpoch)) * 1000;
      expect(deltaMs).toBeGreaterThan(
        ORCH_PROMOTER_BLOCK_DEFAULT_SLA_MS - 10_000,
      );
      expect(deltaMs).toBeLessThan(ORCH_PROMOTER_BLOCK_DEFAULT_SLA_MS + 10_000);

      const patch = (row.result ?? {})[PROMOTER_RESULT_KEY] as Record<
        string,
        unknown
      >;
      expect(patch.reason).toBe(PROMOTER_CONVERGED_REASON);
      expect(typeof patch.convergedAtMs).toBe("number");
      expect(typeof patch.leaseExpiresAtMs).toBe("number");
    });

    it("租约从不存在 ⇒ 同样收敛，leaseExpiresAtMs 落成 JSON null", async () => {
      const seeded = await seed({ nodeRunState: "queued", lease: null });
      expect(await converge()).toContain(seeded.nodeRunId);
      const row = await readNodeRun(seeded.nodeRunId);
      expect(row.state).toBe("blocked");
      const patch = (row.result ?? {})[PROMOTER_RESULT_KEY] as Record<
        string,
        unknown
      >;
      // jsonb_build_object 的 NULL 分支：键存在、值是 JSON null（不是缺键）。
      expect(
        Object.prototype.hasOwnProperty.call(patch, "leaseExpiresAtMs"),
      ).toBe(true);
      expect(patch.leaseExpiresAtMs).toBeNull();
    });

    it("活租约仍在 ⇒ 一行不动", async () => {
      const seeded = await seed({ nodeRunState: "queued", lease: "live" });
      expect(await converge()).not.toContain(seeded.nodeRunId);
      const row = await readNodeRun(seeded.nodeRunId);
      expect(row.state).toBe("queued");
      expect(row.slaAt).toBeNull();
    });

    it("run 已 paused ⇒ 一行不动（干预面的世界）", async () => {
      const seeded = await seed({
        nodeRunState: "queued",
        runState: "paused",
        lease: null,
      });
      expect(await converge()).not.toContain(seeded.nodeRunId);
      expect((await readNodeRun(seeded.nodeRunId)).state).toBe("queued");
    });

    /**
     * 上一轮缺口：只收敛「本 run 的根」⇒ 非根半状态永久停在 queued。
     *
     * 非根恰恰是 `work_item_missing` **结构性**成立的一类（有入边就不回退
     * `root_work_item_id`），而 `POST /orchestration-node-runs/:id/claim` 与 run 级 resume
     * 都不判根 ⇒ 这些行只有本 pass 能收。
     */
    it("非根节点（有入边）+ 租约已过期 ⇒ 同样收敛成 blocked + sla_at", async () => {
      const seeded = await seed({
        nodeRunState: "queued",
        withIncomingEdge: true,
        // 缺 workItemId 且无员工：这正是 dispatch 每拍零写入 skip 的那一类。
        inputSnapshot: {},
        assignedEmployeeId: null,
        config: {},
        lease: "expired",
      });
      expect(await converge()).toContain(seeded.nodeRunId);
      const row = await readNodeRun(seeded.nodeRunId);
      expect(row.state).toBe("blocked");
      expect(row.slaAt).not.toBeNull();
      const patch = (row.result ?? {})[PROMOTER_RESULT_KEY] as Record<
        string,
        unknown
      >;
      expect(patch.reason).toBe(PROMOTER_CONVERGED_REASON);
    });

    it("非根节点 + 活租约仍在 ⇒ 一行不动（合法等待 dispatch 的时间窗）", async () => {
      const seeded = await seed({
        nodeRunState: "queued",
        withIncomingEdge: true,
        lease: "live",
      });
      expect(await converge()).not.toContain(seeded.nodeRunId);
      const row = await readNodeRun(seeded.nodeRunId);
      expect(row.state).toBe("queued");
      expect(row.slaAt).toBeNull();
    });

    it("节点声明 sla_ms ⇒ 期限按它算，不用兜底值", async () => {
      const seeded = await seed({
        nodeRunState: "queued",
        lease: null,
        nodeSlaMs: 5000,
      });
      expect(await converge()).toContain(seeded.nodeRunId);
      const row = await readNodeRun(seeded.nodeRunId);
      const deltaMs = (Number(row.slaAtEpoch) - Number(row.nowEpoch)) * 1000;
      expect(deltaMs).toBeGreaterThan(0);
      expect(deltaMs).toBeLessThan(15_000);
    });

    it("幂等：第二次扫零改动（sla_at 与 result 都不变）", async () => {
      const seeded = await seed({ nodeRunState: "queued", lease: null });
      expect(await converge()).toContain(seeded.nodeRunId);
      const first = await readNodeRun(seeded.nodeRunId);

      expect(await converge()).not.toContain(seeded.nodeRunId);
      const second = await readNodeRun(seeded.nodeRunId);
      expect(second.state).toBe("blocked");
      expect(second.slaAtEpoch).toBe(first.slaAtEpoch);
      expect(second.result).toEqual(first.result);
    });

    /**
     * 与 resume 并发：resume 的次序是「先换发租约，再写回 queued」（rotateLease →
     * RESUME_NODE_SQL）⇒ 它赢下来的行必然带活租约，本语句不得再抢；反过来若本语句
     * 先收成 blocked，resume 的 `WHERE state='blocked'` 才会命中。两侧都不重叠写同一格。
     */
    it("与 resume 并发：resume 写回 queued + 新租约 ⇒ 本拍 0 行、状态一字不动", async () => {
      const seeded = await seed({ nodeRunState: "queued", lease: "expired" });
      expect(await converge()).toContain(seeded.nodeRunId);

      // 人点 resume：换发租约（fencing 2）+ 写回 queued。
      await exec(
        'INSERT INTO "resource_lease" ' +
          '("resource_key","holder_run_id","mode","fencing_token","expires_at") ' +
          "VALUES ($1,$2,'exclusive',2, now() + interval '300 seconds') " +
          'ON CONFLICT ("resource_key") DO UPDATE ' +
          'SET "fencing_token" = 2, "expires_at" = now() + interval \'300 seconds\'',
        ["node:" + seeded.nodeRunId, seeded.nodeRunId],
      );
      await exec(
        'UPDATE "orchestration_node_run" ' +
          'SET "state" = \'queued\', "sla_at" = NULL WHERE "id" = $1::uuid',
        [seeded.nodeRunId],
      );

      expect(await converge()).not.toContain(seeded.nodeRunId);
      const row = await readNodeRun(seeded.nodeRunId);
      expect(row.state).toBe("queued");
      expect(row.slaAt).toBeNull();
    });

    it("批上限：4 条半状态 + LIMIT 2 ⇒ 2 行，最老 run 优先", async () => {
      const a = await seed({
        nodeRunState: "queued",
        lease: null,
        createdAt: "2025-11-01T00:00:00Z",
      });
      const b = await seed({
        nodeRunState: "queued",
        lease: null,
        createdAt: "2025-11-02T00:00:00Z",
      });
      const c = await seed({
        nodeRunState: "queued",
        lease: null,
        createdAt: "2025-11-03T00:00:00Z",
      });
      const d = await seed({
        nodeRunState: "queued",
        lease: null,
        createdAt: "2025-11-04T00:00:00Z",
      });

      const written = await converge(2);
      expect(written).toHaveLength(2);
      expect(written).toContain(a.nodeRunId);
      expect(written).toContain(b.nodeRunId);
      expect(written).not.toContain(c.nodeRunId);
      expect(written).not.toContain(d.nodeRunId);
      expect((await readNodeRun(c.nodeRunId)).state).toBe("queued");
    });

    it("既有 result 的其他键不被覆盖（共享 jsonb 只并 promoter 一支）", async () => {
      const seeded = await seed({ nodeRunState: "queued", lease: null });
      await exec(
        'UPDATE "orchestration_node_run" SET "result" = $1::jsonb WHERE "id" = $2::uuid',
        [
          JSON.stringify({ dispatch: { budget: { deferCount: 3 } } }),
          seeded.nodeRunId,
        ],
      );
      expect(await converge()).toContain(seeded.nodeRunId);
      const row = await readNodeRun(seeded.nodeRunId);
      const result = row.result as Record<string, Record<string, unknown>>;
      expect(result.dispatch).toEqual({ budget: { deferCount: 3 } });
      expect(
        (result[PROMOTER_RESULT_KEY] as Record<string, unknown>).reason,
      ).toBe(PROMOTER_CONVERGED_REASON);
    });
  });
});
