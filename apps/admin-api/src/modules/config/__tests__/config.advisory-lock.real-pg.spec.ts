/**
 * 真 PG 进程内集成（验收级别：真实 PG + 真 TypeORM + 真 SystemConfigService，
 * 不是 mock repo）：钉住 `withAdvisoryLock` 的连接占用模型与 DB_POOL_SIZE ≥ 2
 * 这条 fail-fast 的事实依据。
 *
 * 背景（DB_POOL_SIZE=1 的真实缺陷）：
 *   withAdvisoryLock 先 `createQueryRunner()` 从池中**独占 1 条连接**执行
 *   `pg_advisory_lock`；回调里的写（AI provider 注册表 `upsert`）走服务自己的
 *   仓储 ⇒ 需要**再借 1 条池连接**。pool=1 时 runner 占满唯一连接，锁内写等
 *   第二条连接 ⇒ 客户端连接池自锁：无 acquire timeout 时永久挂起；本仓库默认
 *   `connectionTimeoutMillis=5000` 时约 5s 后报
 *   `timeout exceeded when trying to connect`（错误完全指不到根因）。
 *
 * 因此修复采用**方案 A（fail-fast 配置校验）**：`configuration.resolveDbPoolSize`
 * 与 app.module 的 Joi schema 都拒绝 DB_POOL_SIZE<2，启动即失败而不是运行期挂起。
 * 本 spec 用真实 PG 证明「pool=1 无法完成、pool=2 正常」——这就是最小值的依据；
 * 同时断言 pool=1 会在 app 启动前被配置校验拒绝。
 *
 * 为什么无 `DB_HOST` 时自动 skip：普通本地 `npm test` / 无 PG 环境不执行。
 * 有 `DB_HOST` 的环境（CI admin-api-test 的 postgres service、本地真 PG）则
 * 执行。因此本 spec **自建独立 schema + 同构表**（不依赖迁移是否已跑过），
 * 结束时 DROP SCHEMA CASCADE——不碰 public，也不污染共用 `autoflow_test`。
 * 运行方式：`DB_HOST=127.0.0.1 npm test -- --runTestsByPath <本文件>`。
 * `DB_PASSWORD` 优先取进程环境；单测 setupFiles 注入的 "test-db-password" 是
 * 夹具值，遇到它时回落到仓库根 `.env`（本地真 PG 场景）。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import * as dotenv from "dotenv";
import { Client } from "pg";
import { DataSource } from "typeorm";
import { SystemConfig } from "../entities/system-config.entity";
import { ConfigHistory } from "../entities/config-history.entity";
import { SystemConfigService } from "../config.service";
import { resolveDbPoolSize } from "../../../config/configuration";

function readRootEnv(): Record<string, string> {
  const file = path.resolve(__dirname, "../../../../../../.env");
  try {
    return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file)) : {};
  } catch {
    return {};
  }
}

const FILE_ENV = readRootEnv();

/** DB_PASSWORD：单测 setupFiles 会注入夹具 "test-db-password"，真 PG 必须用 .env。 */
function dbPassword(): string {
  const fromProcess = process.env.DB_PASSWORD;
  if (fromProcess && fromProcess !== "test-db-password") return fromProcess;
  return FILE_ENV.DB_PASSWORD ?? fromProcess ?? "";
}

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
  password: dbPassword(),
  // 门控变量必须与 CI 可达的既有 env 对齐（`check:live-specs-wired` 会判
  // 「条件 skip 门控在 CI/npm script 里永远不赋值 ⇒ 永远 skipped 却报绿」）。
  // DB_DATABASE 由 admin-api 的 e2e/测试 job 统一提供（ci.yml 多处），
  // 用 E2E_DB_DATABASE 会变成孤儿门控。
  database: process.env.DB_DATABASE ?? "autoflow_test",
};

const HAS_DB = Boolean(process.env.DB_HOST);
const SCHEMA = `alock_${randomUUID().replace(/-/g, "").slice(0, 10)}`;
const KEY_PREFIX = `it:advisory-lock:${randomUUID().slice(0, 8)}`;
const describeWithPg = HAS_DB ? describe : describe.skip;

jest.setTimeout(30_000);

function pgClient(): Client {
  return new Client({
    host: DB.host,
    port: DB.port,
    user: DB.username,
    password: DB.password,
    database: DB.database,
    connectionTimeoutMillis: 3000,
  });
}

/**
 * 自建独立 schema + 与实体同构的两张表（不依赖迁移）。
 * DDL 与 `system-config.entity.ts` / `config-history.entity.ts` 的列逐一对齐；
 * 只建本 spec 用到的列，避免把整库 schema 复制进来的维护负担。
 */
async function setupSchema(): Promise<void> {
  const admin = pgClient();
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA "${SCHEMA}"`);
    await admin.query(`
      CREATE TABLE "${SCHEMA}"."system_configs" (
        "id" SERIAL PRIMARY KEY,
        "key" varchar NOT NULL UNIQUE,
        "value" text,
        "description" varchar,
        "valueType" varchar NOT NULL DEFAULT 'string',
        "isSecret" boolean NOT NULL DEFAULT false,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `);
    await admin.query(`
      CREATE TABLE "${SCHEMA}"."config_history" (
        "id" SERIAL PRIMARY KEY,
        "configKey" varchar NOT NULL,
        "oldValue" text,
        "newValue" text,
        "description" varchar,
        "valueType" varchar,
        "isSecret" boolean,
        "action" varchar NOT NULL,
        "userId" integer,
        "username" varchar,
        "ipAddress" varchar,
        "createdAt" timestamp NOT NULL DEFAULT now()
      )
    `);
  } finally {
    await admin.end().catch(() => undefined);
  }
}

async function teardownSchema(): Promise<void> {
  const admin = pgClient();
  await admin.connect();
  try {
    await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  } finally {
    await admin.end().catch(() => undefined);
  }
}

function makeDataSource(extra: Record<string, unknown>): DataSource {
  return new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    entities: [SystemConfig, ConfigHistory],
    synchronize: false,
    extra: {
      ...extra,
      options: `-c search_path=${SCHEMA},public`,
    },
  });
}

function makeService(ds: DataSource): SystemConfigService {
  return new SystemConfigService(
    ds.getRepository(SystemConfig),
    ds.getRepository(ConfigHistory),
  );
}

describeWithPg("真实 PG：withAdvisoryLock 的连接占用模型", () => {
  beforeAll(async () => {
    await setupSchema();
  });

  afterAll(async () => {
    await teardownSchema();
  });

  it("pool=1：advisory lock 占满唯一连接，锁内 upsert 无法完成（池自锁）", async () => {
    const ds = makeDataSource({ max: 1, connectionTimeoutMillis: 1000 });
    await ds.initialize();
    try {
      const service = makeService(ds);
      const key = `${KEY_PREFIX}:pool1`;
      const started = Date.now();

      await expect(
        service.withAdvisoryLock("ai.providers", async () => {
          // 复刻真实调用：锁内写走 SystemConfigService 的池仓储，不是持锁 runner。
          await service.upsert({ key, value: "pool1" });
        }),
      ).rejects.toThrow(/timeout exceeded when trying to connect/);

      const elapsed = Date.now() - started;
      // 连接池 acquire 超时（1s），而不是业务错误/立即失败。
      expect(elapsed).toBeGreaterThanOrEqual(800);
      expect(elapsed).toBeLessThan(5000);

      const rows = await ds.query(
        `SELECT 1 FROM system_configs WHERE "key" = $1`,
        [key],
      );
      expect(rows).toHaveLength(0);

      // 修复面：该配置值在启动期就会被拒绝，pool=1 永远进不了运行时。
      expect(() => resolveDbPoolSize("1")).toThrow(/DB_POOL_SIZE 必须 ≥ 2/);
    } finally {
      await ds.destroy();
    }
  });

  it("pool=2：锁内读写正常完成，配置行与历史行都落库", async () => {
    const ds = makeDataSource({ max: 2 });
    await ds.initialize();
    try {
      const service = makeService(ds);
      const key = `${KEY_PREFIX}:pool2`;
      const started = Date.now();

      const readBack = await service.withAdvisoryLock(
        "ai.providers",
        async (read) => {
          await service.upsert({ key, value: "pool2" });
          const row = await read(key);
          return row?.value;
        },
      );
      const elapsed = Date.now() - started;

      expect(readBack).toBe("pool2");
      expect(elapsed).toBeLessThan(3000);

      const rows = await ds.query(
        `SELECT "value" FROM system_configs WHERE "key" = $1`,
        [key],
      );
      expect(rows[0]?.value).toBe("pool2");

      const history = await ds.query(
        `SELECT action, "newValue" FROM config_history WHERE "configKey" = $1`,
        [key],
      );
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({ action: "create", newValue: "pool2" });

      // 锁必须已释放（同一连接 unlock + release；不残留会话级 advisory lock）。
      const lockKey = SystemConfigService.advisoryLockKey("ai.providers");
      const locks = await ds.query(
        `SELECT count(*)::int AS n FROM pg_locks
          WHERE locktype = 'advisory' AND objid = $1`,
        [lockKey],
      );
      expect(locks[0].n).toBe(0);
    } finally {
      await ds.destroy();
    }
  });
});
