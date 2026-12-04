/**
 * R13 · task-51 —— `extract(epoch from <naive timestamp>)` 的**隐式契约**钉成事实
 * （验收级别：真实进程内集成，第 3 级：真 PG + 真 TypeORM + 真 service 语句，
 * 独立 schema）。
 *
 * ## 被钉的那条契约
 *
 * `executor.service.ts` 的 24h 趋势桶计算依赖：
 *
 *   `EXTRACT(EPOCH FROM <timestamp WITHOUT time zone>)` **恒按 UTC 解释**，
 *   与 PG 会话 `TimeZone` **无关**。
 *
 * R12 把会话时区钉成进程时区后这条契约**行为不变**（naive 的这一性质与会话
 * 时区无关），但此前**没有任何守卫**：将来有人把列改成 `timestamptz`、或把
 * 表达式换成 `to_timestamp(...)` 往返，桶边界会随部署机时区漂移而**静默错位**。
 *
 * ## 本文件证明的三件事（每条都配对照组，见各用例）
 *
 * ① **naive 列**：同一字面量在 UTC / Asia/Shanghai / America/New_York 三种会话下
 *    给出**同一个** epoch（契约成立）。
 * ② **对照组（timestamptz 列）**：同一瞬间在同样三种会话下给出**三个不同**的
 *    epoch ⇒ 证明 ① 不是「时区设置根本没生效」，而是 naive 特有的性质。
 * ③ **桶计算**：真 `ExecutorService.getExecutorMetrics` 在三种会话下对同一份数据
 *    产出**逐字节相同**的 15 分钟分桶。
 *
 * ## 反证（还原 ⇒ 红）
 *
 * `反证` describe 用**同一条桶表达式**但把列强转成 `timestamptz`
 * （`h.createdAt::timestamptz`）⇒ 三种会话给出三个不同桶，与 ③ 的「完全相同」
 * 相反。这证明 ③ 不是空断言（不是因为「三种会话根本没被设置」而恒绿）。
 *
 * ## 跑法
 *
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand -t "R13 桶计算时区契约" \
 *     metrics-bucket-timezone-contract
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource } from "typeorm";
import { ExecutorService } from "../src/modules/executor/executor.service";
import { Executor } from "../src/modules/executor/entities/executor.entity";
import { ExecutorMetricsHistory } from "../src/modules/executor/entities/executor-metrics-history.entity";
import { TaskExecution } from "../src/modules/task/entities/task-execution.entity";
import { Task } from "../src/modules/task/entities/task.entity";

jest.setTimeout(180_000);

// ── 连接参数（与 timestamp-caliber-real-pg 同口径：只取 4 个键，不把整份
//    `.env` 灌进 process.env——那是同一 jest worker 里所有 e2e 共享的进程环境）──
function pickDbEnv(key: string): string | undefined {
  const fromProcess = process.env[key];
  if (fromProcess) return fromProcess;
  if (process.env.DB_PASSWORD) return undefined;
  const file = path.resolve(__dirname, "../../../.env");
  if (!fs.existsSync(file)) return undefined;
  return dotenv.parse(fs.readFileSync(file))[key];
}

function pickHost(): string {
  const candidate =
    process.env.DB_HOST ??
    (() => {
      const file = path.resolve(__dirname, "../.env");
      if (!fs.existsSync(file)) return undefined;
      return dotenv.parse(fs.readFileSync(file)).DB_HOST;
    })();
  if (!candidate || candidate === "postgres" || candidate === "localhost") {
    return "127.0.0.1";
  }
  return candidate;
}

const DB = {
  host: pickHost(),
  port: Number(pickDbEnv("DB_PORT") ?? 5432),
  username: pickDbEnv("DB_USERNAME") ?? "autoflow",
  password: pickDbEnv("DB_PASSWORD") ?? "",
  database: process.env.E2E_DB_DATABASE ?? "autoflow_test",
};

const RUN = randomUUID().slice(0, 8);
const SCHEMA = `r13bkt_${RUN}`;
/** 三种会话时区：一个 UTC、一个正偏移、一个负偏移（覆盖两个方向）。 */
const SESSION_ZONES = ["UTC", "Asia/Shanghai", "America/New_York"] as const;
const TABLES = ["executors", "task_executions", "executor_metrics_history"];

let admin: DataSource;
const pools = new Map<string, DataSource>();

async function buildPool(tz: string): Promise<DataSource> {
  const ds = new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [path.join(__dirname, "../src/**/*.entity{.ts,.js}")],
    synchronize: false,
    installExtensions: false,
    extra: {
      max: 2,
      // 两个 -c：search_path 落夹具 schema，TimeZone 是本 spec 的自变量。
      options: `-c search_path=${SCHEMA},public -c TimeZone=${tz}`,
    },
  });
  await ds.initialize();
  return ds;
}

/**
 * 造一个**桶计算路径上完全真实**的 ExecutorService：三个仓库都是真 Repository，
 * 其余构造器参数按位置传窄替身（趋势图读面不触碰它们）。
 */
function buildService(ds: DataSource): ExecutorService {
  return new ExecutorService(
    ds.getRepository(Executor),
    ds.getRepository(TaskExecution),
    ds.getRepository(Task),
    ds.getRepository(ExecutorMetricsHistory),
    {} as never, // taskQueue
    // preferDeployedExecutor=false ⇒ 构造器不为「缺仓库」告警（本 spec 不关心）。
    { get: () => false } as never, // configService
    {} as never, // notificationService
    {} as never, // systemConfigService
    {} as never, // secretsCrypto
    null, // eventBus
    null, // tracing
    null, // audit
    null, // leaderGate
    null, // pullService
    null, // applicationRepo
    null, // appDeploymentRepo
    null, // tokenCacheSync
    null, // mutexGroupRepo
    null, // applicationVersionRepo
    null, // executorAppVersionRepo
    ds, // dataSource
    null, // redisLockService
  );
}

/**
 * 时间基准：**全部相对 `Date.now()` 生成**，杜绝硬编码墙钟的「时间炸弹」。
 *
 * `getExecutorMetricsHistory` 只查最近 `METRICS_HISTORY_WINDOW_MS = 24h`
 * （`h.createdAt > :since`，`since = new Date(Date.now() - 24h)`）。旧夹具写死
 * 2026-12-03 09:xx，CI 跑到 2026-12-04T09:24Z 时已经过去 24h23m → 滑出窗口 →
 * history 为空 → ③ 必然红。改成相对时间后，无论 CI 何时跑，快照恒在窗口内。
 *
 * 取「3 小时前并向下对齐到 15 分钟边界」：距 24h 边界有 21h 余量；三种会话下
 * 窗口谓词（naive 列隐式 cast 到 timestamptz，按会话时区解释）分别解读为
 * UTC=3h 前 / Asia/Shanghai(+8)=11h 前 / America/New_York(-5)=2h 后，
 * 三者都严格 `> since`。而分桶表达式 `EXTRACT(EPOCH FROM naive)` 恒按 UTC，
 * 与会话时区无关，所以三组桶逐字节相同。
 */
const BUCKET_MS = 15 * 60 * 1000;
const BASE_MS =
  Math.floor((Date.now() - 3 * 60 * 60 * 1000) / BUCKET_MS) * BUCKET_MS;

/** epoch 毫秒 → naive 墙钟字面量（UTC 口径、无时区后缀），喂给 `$n::timestamp`。 */
function naiveUtcWallClock(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

/** 与 getExecutorMetricsHistory 输出同口径的桶起始 ISO 串（`.000Z`）。 */
function bucketIso(ms: number): string {
  return new Date(Math.floor(ms / BUCKET_MS) * BUCKET_MS).toISOString();
}

/** 两条快照落在 BASE 桶（+1/+14 分钟），一条落在下一桶（+16 分钟）。 */
const EXPECTED_BUCKETS = [bucketIso(BASE_MS), bucketIso(BASE_MS + BUCKET_MS)];

/** 夹具：一台执行器 + 3 条历史快照（createdAt 用**显式 naive 字面量**，三会话同值）。 */
const FIXTURE = {
  address: `r13bkt-${RUN}:3002`,
  executorId: randomUUID(),
  /**
   * 三条快照的 naive 墙钟（相对 BASE_MS 生成）。刻意落在**同一个 15 分钟桶内**
   * 的两条 + 跨桶一条：分桶若按会话时区漂移，跨桶那条的归属会变，桶数也会变。
   */
  rows: [
    {
      naive: naiveUtcWallClock(BASE_MS + 1 * 60 * 1000),
      cpu: 10,
      mem: 20,
      running: 1,
    },
    {
      naive: naiveUtcWallClock(BASE_MS + 14 * 60 * 1000),
      cpu: 30,
      mem: 40,
      running: 2,
    },
    {
      naive: naiveUtcWallClock(BASE_MS + 16 * 60 * 1000),
      cpu: 50,
      mem: 60,
      running: 3,
    },
  ],
};

beforeAll(async () => {
  if (!/_test$/.test(DB.database)) {
    throw new Error(
      `本 spec 只允许连 *_test 库（实际 ${DB.database}）：它会建 schema 并造夹具。`,
    );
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
  await admin.query(`CREATE SCHEMA "${SCHEMA}"`);
  for (const table of TABLES) {
    // 与既有真 PG 夹具同款：LIKE 复制 DDL（不复制触发器/索引，清理就是一次 DROP）。
    await admin.query(
      `CREATE TABLE "${SCHEMA}"."${table}" (
         LIKE public."${table}" INCLUDING DEFAULTS INCLUDING CONSTRAINTS
           INCLUDING GENERATED INCLUDING IDENTITY INCLUDING STORAGE INCLUDING COMMENTS
       )`,
    );
  }
  // 对照组夹具：同一张表里并存 naive 与 timestamptz 两列。
  await admin.query(
    `CREATE TABLE "${SCHEMA}"."r13_probe" (
       id int PRIMARY KEY, naive timestamp NOT NULL, tstz timestamptz NOT NULL
     )`,
  );
  for (const tz of SESSION_ZONES) {
    pools.set(tz, await buildPool(tz));
  }
  // 夹具写入走 admin（不带 TimeZone 参数）且**全部用显式字面量**——
  // 若用 DEFAULT now()，三种会话写进去的字面量本身就不同，本 spec 就不再是
  // 「同一份数据换会话读」，而变成「三份不同数据」。
  await admin.query(
    `INSERT INTO "${SCHEMA}"."executors"
       (id, "appName", address, "deviceFingerprint")
     VALUES ($1, $2, $3, $4)`,
    [FIXTURE.executorId, `r13bkt-${RUN}`, FIXTURE.address, `fp-${RUN}`],
  );
  for (const row of FIXTURE.rows) {
    await admin.query(
      `INSERT INTO "${SCHEMA}"."executor_metrics_history"
         ("executorAddress", "executorId", "cpuUsage", "memUsage",
          "runningTaskCount", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6::timestamp)`,
      [
        FIXTURE.address,
        FIXTURE.executorId,
        row.cpu,
        row.mem,
        row.running,
        row.naive,
      ],
    );
  }
  // 对照组：同一个绝对瞬间（12:00:00+00）写进两种列。
  await admin.query(
    `INSERT INTO "${SCHEMA}"."r13_probe" (id, naive, tstz)
     VALUES (1, '2026-03-01 12:00:00'::timestamp,
                '2026-03-01 12:00:00+00'::timestamptz)`,
  );
});

afterAll(async () => {
  try {
    for (const ds of pools.values()) {
      if (ds?.isInitialized) await ds.destroy();
    }
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

/** 三种会话下各跑一次 `getExecutorMetrics`，返回 history 的 timestamp 数组。 */
async function historyTimestampsByZone(): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const tz of SESSION_ZONES) {
    const ds = pools.get(tz) as DataSource;
    const service = buildService(ds);
    const metrics = await service.getExecutorMetrics(FIXTURE.executorId);
    out.set(
      tz,
      metrics.history.map((p) => p.timestamp),
    );
  }
  return out;
}

describe("R13 桶计算时区契约：naive timestamp 的 extract(epoch) 与会话时区无关（真 PG）", () => {
  it("① 契约本体：同一 naive 字面量在三种会话下给出**同一个** epoch", async () => {
    const epochs = new Map<string, number>();
    for (const tz of SESSION_ZONES) {
      const ds = pools.get(tz) as DataSource;
      const rows = (await ds.query(
        `SELECT current_setting('TimeZone') AS tz,
                EXTRACT(EPOCH FROM $1::timestamp) AS naive_epoch`,
        ["2026-03-01 12:00:00"],
      )) as { tz: string; naive_epoch: string }[];
      // 先证明「会话时区真的被设上了」——否则本用例会退化成「三种 UTC」。
      expect(rows[0].tz).toBe(tz);
      epochs.set(tz, Math.trunc(Number(rows[0].naive_epoch)));
    }
    const values = [...epochs.values()];
    expect(values).toHaveLength(SESSION_ZONES.length);
    // 三者**完全相同**（不是「差值很小」——epoch 是整数秒）。
    for (const v of values) expect(v).toBe(values[0]);
    // 且等于「把该字面量当成 UTC」的那个瞬间。
    expect(values[0]).toBe(
      Math.trunc(Date.parse("2026-03-01T12:00:00.000Z") / 1000),
    );
  });

  it("② 对照组：**timestamptz** 在三种会话下给出三个不同 epoch（证明会话时区真的生效）", async () => {
    /**
     * 这一条要精确，别把结论说过头。真 PG 16.15 实测三种形态：
     *
     * | 形态 | 会话时区相关？ |
     * |---|---|
     * | `extract(epoch FROM <timestamp 字面量>)` | **否**（①，契约本体） |
     * | `extract(epoch FROM <timestamptz 字面量，无偏移>)` | **是**（本用例 a） |
     * | `extract(epoch FROM <naive 列>::timestamptz)` | **是**（本用例 b） |
     * | `extract(epoch FROM <已存 timestamptz 列>)` | **否**（本用例 c） |
     *
     * c 是关键的反向事实：**列真的变成 timestamptz 之后，读回来又是会话无关的**
     * ——因为存的是绝对瞬间。所以「改成 timestamptz 会破」破在**迁移/回填那一刻**
     * 的 `naive → timestamptz` 强转（b），而不是破在之后的读。本用例把四种形态
     * 一次测全，免得守卫本身对将来的人撒谎。
     */
    const a = new Map<string, number>();
    const b = new Map<string, number>();
    const c = new Map<string, number>();
    for (const tz of SESSION_ZONES) {
      const ds = pools.get(tz) as DataSource;
      const rows = (await ds.query(
        `SELECT current_setting('TimeZone') AS tz,
                EXTRACT(EPOCH FROM timestamptz '2026-03-01 12:00:00') AS tstz_literal,
                EXTRACT(EPOCH FROM "naive"::timestamptz) AS naive_cast,
                EXTRACT(EPOCH FROM "tstz") AS tstz_column
           FROM "r13_probe" WHERE id = 1`,
      )) as {
        tz: string;
        tstz_literal: string;
        naive_cast: string;
        tstz_column: string;
      }[];
      expect(rows[0].tz).toBe(tz);
      a.set(tz, Math.trunc(Number(rows[0].tstz_literal)));
      b.set(tz, Math.trunc(Number(rows[0].naive_cast)));
      c.set(tz, Math.trunc(Number(rows[0].tstz_column)));
    }
    const utc = a.get("UTC") as number;
    // a：无偏移的 timestamptz 字面量按会话时区解释 ⇒ 三者不同，差恰为时区偏移。
    expect((a.get("Asia/Shanghai") as number) - utc).toBe(-8 * 3600);
    expect((a.get("America/New_York") as number) - utc).toBe(5 * 3600);
    // b：naive → timestamptz 强转（= 「把列改成 timestamptz」对存量行的效果）。
    expect((b.get("Asia/Shanghai") as number) - (b.get("UTC") as number)).toBe(
      -8 * 3600,
    );
    expect(
      (b.get("America/New_York") as number) - (b.get("UTC") as number),
    ).toBe(5 * 3600);
    // c：已存的 timestamptz 列读回来又与会话无关（存的是绝对瞬间）。
    expect(c.get("Asia/Shanghai")).toBe(c.get("UTC"));
    expect(c.get("America/New_York")).toBe(c.get("UTC"));
    // ⇒ ① 的「三者相同」是 **naive 列特有**的性质，不是「时区设置没生效」。
    expect(a.get("Asia/Shanghai")).not.toBe(utc);
  });

  it("③ 桶计算：真 getExecutorMetrics 在三种会话下产出逐字节相同的 15 分钟分桶", async () => {
    const byZone = await historyTimestampsByZone();
    const utc = byZone.get("UTC") as string[];
    // 3 条快照落在 2 个桶（BASE 桶与下一桶，UTC 口径）；期望值随 seed 动态计算。
    expect(utc).toEqual(EXPECTED_BUCKETS);
    for (const tz of SESSION_ZONES) {
      const got = byZone.get(tz) as string[];
      expect(got).toEqual(utc);
    }
    // 顺带钉住 AVG 归桶：同桶两条 (10+30)/2=20、(20+40)/2=30、running (1+2)/2→2。
    const ds = pools.get("Asia/Shanghai") as DataSource;
    const metrics = await buildService(ds).getExecutorMetrics(
      FIXTURE.executorId,
    );
    expect(metrics.history[0]).toEqual({
      timestamp: EXPECTED_BUCKETS[0],
      cpuUsage: 20,
      memUsage: 30,
      runningTaskCount: 2,
    });
  });

  it("④ 列类型仍是 naive（契约的物理前提；改成 timestamptz 时这里先红）", async () => {
    const rows = (await admin.query(
      `SELECT data_type FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'executor_metrics_history'
          AND column_name = 'createdAt'`,
      [SCHEMA],
    )) as { data_type: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].data_type).toBe("timestamp without time zone");
  });

  describe("反证（还原 ⇒ 红）", () => {
    it("把桶表达式改成 `h.createdAt::timestamptz` ⇒ 三种会话给出三个不同桶", async () => {
      const buckets = new Map<string, number[]>();
      for (const tz of SESSION_ZONES) {
        const ds = pools.get(tz) as DataSource;
        const rows = (await ds.query(
          `SELECT DISTINCT FLOOR(EXTRACT(EPOCH FROM "createdAt"::timestamptz) / 900) * 900 AS bucket
             FROM "executor_metrics_history"
            WHERE "executorAddress" = $1
            ORDER BY bucket`,
          [FIXTURE.address],
        )) as { bucket: string }[];
        buckets.set(
          tz,
          rows.map((r) => Math.trunc(Number(r.bucket))),
        );
      }
      const utc = buckets.get("UTC") as number[];
      const shanghai = buckets.get("Asia/Shanghai") as number[];
      const newYork = buckets.get("America/New_York") as number[];
      // 与 ③ 的「三者逐字节相同」正好相反：偏移是整时区（8h / 5h）。
      expect(shanghai[0] - utc[0]).toBe(-8 * 3600);
      expect(newYork[0] - utc[0]).toBe(5 * 3600);
      expect(shanghai).not.toEqual(utc);
      // 而**当前生产写法**（naive 原样）在三种会话下仍是同一组桶 —— 同一份数据、
      // 同一条表达式，只差一个 `::timestamptz`，结论从「会话无关」翻成「会话相关」。
      const naive = new Map<string, number[]>();
      for (const tz of SESSION_ZONES) {
        const ds = pools.get(tz) as DataSource;
        const rows = (await ds.query(
          `SELECT DISTINCT FLOOR(EXTRACT(EPOCH FROM "createdAt") / 900) * 900 AS bucket
             FROM "executor_metrics_history"
            WHERE "executorAddress" = $1
            ORDER BY bucket`,
          [FIXTURE.address],
        )) as { bucket: string }[];
        naive.set(
          tz,
          rows.map((r) => Math.trunc(Number(r.bucket))),
        );
      }
      const naiveUtc = naive.get("UTC") as number[];
      expect(naive.get("Asia/Shanghai")).toEqual(naiveUtc);
      expect(naive.get("America/New_York")).toEqual(naiveUtc);
      // 生产写法在 UTC 会话下与强转版**恰好相同**（UTC 偏移为 0）——这正是
      // 「在 CI / 生产镜像（UTC）里这个缺陷完全隐形」的机制，如实钉住。
      expect(naiveUtc).toEqual(utc);
    });
  });
});
