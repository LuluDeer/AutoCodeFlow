/**
 * R12 · task-47 —— **naive `timestamp` 的写入口径**（验收级别：真实进程内集成，
 * 第 3 级：真 PG + 真 TypeORM + 真 service 语句，独立 schema）。
 *
 * ## 这条 spec 钉的是什么
 *
 * 本仓 56 个 `timestamp WITHOUT time zone` 列上并存两种写入口径：
 *
 *   · **口径 A（会话墙钟）**：`DEFAULT now()` / `CURRENT_TIMESTAMP`。
 *   · **口径 B（进程墙钟）**：pg 驱动的 `Date` 参数绑定（`new Date()`）。
 *
 * 同一瞬间写进两列，读回相差**整个时区偏移**。这条 spec 不用「推演」证明它，
 * 而是**造行 → 读回 → 与本机 `Date.now()` 比**，把偏移量算出来。
 *
 * ## 为什么必须真 PG
 *
 * 单测/内存替身看不到这件事：偏移量由 **PG 会话时区** 与 **Node 进程时区** 的
 * 关系决定，两者都是运行环境事实。`TZ=UTC` 的 CI 上偏移恒为 0（缺陷隐形），
 * 所以本 spec 的断言写成「**偏移 == 进程时区偏移**」这种**与时区无关**的形态，
 * 而不是硬编码 28800000——硬编码会让 CI（UTC）永远红、或者在 UTC 上永远绿。
 *
 * ## 反证（还原 ⇒ 红）
 *
 * `反证` describe 里用**未修**的连接（不注入 `-c TimeZone`）跑同一批断言，
 * 证明「修复前这套判据确实会红」，而不是断言恒真。
 *
 * 跑法：
 *   cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
 *     jest --config ./test/jest-e2e.json --runInBand -t "R12 时钟口径" timestamp-caliber-real-pg
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as dotenv from "dotenv";
import { DataSource } from "typeorm";
import { buildPgSessionTimezoneOption } from "../src/common/utils/pg-session-timezone.util";

jest.setTimeout(180_000);

// ── 连接参数（与既有真 PG 夹具同口径：只取 4 个键，不把整份 `.env` 灌进
//    process.env——那是同一 jest worker 里所有 e2e 共享的进程环境）──────────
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
const SCHEMA = `r12tz_${RUN}`;
/** 进程时区偏移（ms）。Asia/Shanghai ⇒ -(-480)*60000 = 28,800,000。 */
const PROCESS_OFFSET_MS = -new Date().getTimezoneOffset() * 60_000;
const PROCESS_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

const TABLES = [
  "tasks",
  "task_executions",
  "agent_sessions",
  "agent_steps",
  "executors",
] as const;

let admin: DataSource;
let fixed: DataSource;
let unfixed: DataSource;

async function buildPool(extraOptions?: string): Promise<DataSource> {
  const ds = new DataSource({
    type: "postgres",
    host: DB.host,
    port: DB.port,
    username: DB.username,
    password: DB.password,
    database: DB.database,
    schema: SCHEMA,
    entities: [path.join(__dirname, "../src/**/*.entity{.ts,.js}")],
    synchronize: false,
    installExtensions: false,
    extra: {
      max: 4,
      ...(extraOptions ? { options: extraOptions } : {}),
    },
  });
  await ds.initialize();
  return ds;
}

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
  // 修复后的连接：与生产同一条 util 产出的 options（**不是**手写常量，
  // 否则本 spec 证明的是「我手写的这个串能用」，不是「生产接线能用」）。
  fixed = await buildPool(
    buildPgSessionTimezoneOption(`-c search_path=${SCHEMA},public`),
  );
  // 反证用的「修复前」连接：只有 search_path，没有 TimeZone 注入。
  unfixed = await buildPool(`-c search_path=${SCHEMA},public`);
});

afterAll(async () => {
  try {
    if (fixed?.isInitialized) await fixed.destroy();
    if (unfixed?.isInitialized) await unfixed.destroy();
    if (admin?.isInitialized) {
      await admin.query(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  } finally {
    if (admin?.isInitialized) await admin.destroy();
  }
});

/** 造一个任务 + 一条执行行，返回两行的 id 与写入口径实测值。 */
async function seedCaliberPair(ds: DataSource): Promise<{
  taskId: string;
  execId: string;
  /** 写入口径 A 的列（`DEFAULT now()`）落库瞬间的 epoch ms。 */
  familyAEpochMs: number;
  /** 写入口径 B 的列（`Date` 参数绑定）落库瞬间的 epoch ms。 */
  familyBEpochMs: number;
  /** 写这两列时，本机 `Date.now()` 的两次采样。 */
  sampledAt: { a: number; b: number };
}> {
  const tag = randomUUID().slice(0, 8);
  const task = (await ds.query(
    `INSERT INTO tasks (name, status, "triggerType", runtime)
     VALUES ($1, 'active', 'api', 'python') RETURNING id`,
    [`r12tz-${tag}`],
  )) as { id: string }[];
  const taskId = task[0].id;
  const exec = (await ds.query(
    `INSERT INTO task_executions ("taskId", "taskName", status)
     VALUES ($1, $2, 'pending') RETURNING id`,
    [taskId, `r12tz-${tag}`],
  )) as { id: string }[];
  const execId = exec[0].id;
  // ⚠️ 测量**必须**走驱动读回（`pg` 把 naive 列按**会话时区**解释成 JS Date），
  // 不能用 `extract(epoch FROM <naive>)`：PG 对 naive 列做 epoch 转换时**恒按 UTC
  // 解释**、与会话时区无关（本机实测：三种会话下同一字面量给出同一个 epoch）⇒
  // 用它测量会把两种口径的差异**抹平成 0**，得到一条永远绿的假证据。
  const sampledA = Date.now();
  const rowA = (await ds.query(
    `SELECT "createdAt" FROM task_executions WHERE id = $1`,
    [execId],
  )) as { createdAt: Date }[];
  const sampledB = Date.now();
  await ds.query(`UPDATE tasks SET "lastTriggerTime" = $1 WHERE id = $2`, [
    new Date(sampledB),
    taskId,
  ]);
  const rowB = (await ds.query(
    `SELECT "lastTriggerTime" FROM tasks WHERE id = $1`,
    [taskId],
  )) as { lastTriggerTime: Date }[];
  return {
    taskId,
    execId,
    familyAEpochMs: rowA[0].createdAt.getTime(),
    familyBEpochMs: rowB[0].lastTriggerTime.getTime(),
    sampledAt: { a: sampledA, b: sampledB },
  };
}

describe("R12 时钟口径：naive timestamp 的两种写入口径（真 PG）", () => {
  it("① 测绘：DEFAULT now() 写会话墙钟、Date 绑定写进程墙钟，两者相差整时区偏移", async () => {
    const pair = await seedCaliberPair(unfixed);
    const skew = pair.familyBEpochMs - pair.familyAEpochMs;
    // 与时区无关的断言：偏差必须**恰好等于进程时区偏移**（UTC 主机上为 0）。
    expect(Math.abs(skew - PROCESS_OFFSET_MS)).toBeLessThan(2_000);
    // 钉住「偏移来自 A 侧」：`pg` 把 naive 字面量按**进程本地时区**解析成 JS Date，
    // 而 A 列里存的是**会话（UTC）墙钟** ⇒ A 读回偏早整整一个时区偏移；
    // B 列存的就是进程墙钟 ⇒ 读回落在真实瞬间上。
    expect(
      Math.abs(pair.familyAEpochMs - pair.sampledAt.a + PROCESS_OFFSET_MS),
    ).toBeLessThan(2_000);
    expect(Math.abs(pair.familyBEpochMs - pair.sampledAt.b)).toBeLessThan(
      2_000,
    );
    // 记录本次实测值（排障用；不是断言）。

    console.log(
      `[R12 测绘] processTZ=${PROCESS_TZ} offset=${PROCESS_OFFSET_MS}ms ` +
        `A(createdAt, DEFAULT now())=${pair.familyAEpochMs} ` +
        `B(lastTriggerTime, Date param)=${pair.familyBEpochMs} ` +
        `skew=${skew}ms`,
    );
  });

  it("② 修复后：同一条连接上 A 与 B 同口径（skew ≈ 0）", async () => {
    const pair = await seedCaliberPair(fixed);
    const skew = pair.familyBEpochMs - pair.familyAEpochMs;
    expect(Math.abs(skew)).toBeLessThan(2_000);
    expect(Math.abs(pair.familyAEpochMs - pair.sampledAt.a)).toBeLessThan(
      2_000,
    );
    expect(Math.abs(pair.familyBEpochMs - pair.sampledAt.b)).toBeLessThan(
      2_000,
    );
  });

  it("③ 修复后：TypeORM 读回的 JS Date 与真实瞬间一致（不是墙上文字对、对象错）", async () => {
    const before = Date.now();
    const repo = fixed.getRepository("TaskExecution");
    const exec = repo.create({
      taskId: randomUUID(),
      taskName: `r12tz-read-${RUN}`,
      status: "pending",
    } as never);
    await repo.save(exec);
    const after = Date.now();
    const read = await repo.findOneBy({
      id: (exec as never as { id: string }).id,
    });
    const createdAt = (read as never as { createdAt: Date }).createdAt;
    expect(createdAt).toBeInstanceOf(Date);
    // 读回的 JS Date 必须落在写入窗口内——这是「口径统一」对调用方唯一可见的后果。
    expect(createdAt.getTime()).toBeGreaterThanOrEqual(before - 2_000);
    expect(createdAt.getTime()).toBeLessThanOrEqual(after + 2_000);
  });

  it("④ 危害面：修复后「最近 N 分钟」的 SQL 谓词对两种口径都给出正确答案", async () => {
    const pair = await seedCaliberPair(fixed);
    const cutoff = new Date(Date.now() - 60_000); // 1 分钟前；两行都是刚写的
    const countA = (await fixed.query(
      `SELECT count(*)::int AS n FROM task_executions WHERE id = $1 AND "createdAt" >= $2`,
      [pair.execId, cutoff],
    )) as { n: number }[];
    const countB = (await fixed.query(
      `SELECT count(*)::int AS n FROM tasks WHERE id = $1 AND "lastTriggerTime" >= $2`,
      [pair.taskId, cutoff],
    )) as { n: number }[];
    expect(countA[0].n).toBe(1);
    expect(countB[0].n).toBe(1);
  });

  it("⑤ 危害面（修复前必红）：同一谓词在未修的连接上会把刚写的行判成「一小时前」", async () => {
    const pair = await seedCaliberPair(unfixed);
    const cutoff = new Date(Date.now() - 3_600_000); // 1 小时前；两行都是刚写的
    const countA = (await unfixed.query(
      `SELECT count(*)::int AS n FROM task_executions WHERE id = $1 AND "createdAt" >= $2`,
      [pair.execId, cutoff],
    )) as { n: number }[];
    // 在 UTC 主机上 PROCESS_OFFSET_MS === 0 ⇒ 这里同样是 1（缺陷隐形）。
    // 在正偏移主机上 A 侧被读成「8 小时前」⇒ 0 行 ⇒ 依赖闸/在途判定会永久压住。
    const expected = PROCESS_OFFSET_MS > 0 ? 0 : 1;
    expect(countA[0].n).toBe(expected);
  });

  it("⑥ 会话时区 == 进程时区（修复后连接的直接可观测事实）", async () => {
    const rows = (await fixed.query(`SHOW TimeZone`)) as { TimeZone: string }[];
    expect(rows[0].TimeZone).toBe(PROCESS_TZ);
  });

  /**
   * ⑦ 第三口径：**ISO-8601 带 `Z` 的字符串**参数。
   *
   * PG 把带 `Z` 的**文本**强转成 naive `timestamp` 时**丢弃时区**、把 UTC 墙钟
   * 原样存下/比较 ⇒ 与「会话墙钟」（口径 A）在非 UTC 会话下**不是同一个数**。
   * 这正是 `capability-activation.module.ts` 的 `selectTokenByProviderModel`
   * 原先的写法（`from.toISOString()`）：本用例用**未修**连接造出这个偏移，
   * 再用**修复后**的绑定（`Date`）证明同一条谓词给出正确答案。
   */
  it("⑦ 第三口径：ISO-Z 字符串绑定与 Date 绑定在非 UTC 主机上结论相反", async () => {
    // 用修复后的连接写入一行「3 小时前」的 agent_steps（口径 A：DEFAULT now()）。
    await fixed.query(
      `INSERT INTO agent_steps ("sessionId", seq, role, provider, model,
                                "tokensIn", "tokensOut", "createdAt")
       VALUES ($1, 1, 'assistant', 'openai', 'gpt-x', 10, 5, now() - interval '3 hours')`,
      [randomUUID()],
    );
    const cutoff = new Date(Date.now() - 3_600_000); // 「最近 1 小时」⇒ 该行必须不命中
    const sql = `SELECT count(*)::int AS n FROM agent_steps
                  WHERE "createdAt" >= $1 AND provider = 'openai' AND model = 'gpt-x'`;
    // 修复后的绑定：Date（pg 按进程墙钟序列化 ⇒ 与列同口径）
    const withDate = (await fixed.query(sql, [cutoff])) as { n: number }[];
    expect(withDate[0].n).toBe(0);
    // 旧的绑定：ISO 字符串 ⇒ 在非 UTC 主机上整体偏移一个时区（把 3 小时前判成命中）
    const withIso = (await unfixed.query(sql, [cutoff.toISOString()])) as {
      n: number;
    }[];
    const isoExpected = PROCESS_OFFSET_MS > 0 ? 1 : 0;
    expect(withIso[0].n).toBe(isoExpected);
  });
});
