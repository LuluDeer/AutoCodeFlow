#!/usr/bin/env node
// R284-D：`audit_logs."createdAt"` 的时间口径**只读诊断**（运维工具，不进 CI）。
//
// ## 为什么需要它
//
// `audit_logs."createdAt"` 是 `timestamp WITHOUT time zone`（naive）。同一条列上
// 至少存在两种写入口径：
//
//   A. ORM 路径：`AuditLog.createdAt` 是 `@CreateDateColumn()`，TypeORM 在 INSERT
//      前用 `new Date()` 赋值（见 `apps/admin-api/node_modules/typeorm/persistence/
//      SubjectExecutor.js` 的 createDateColumn 分支）⇒ **进程墙钟**。
//   B. 裸 SQL 路径：`DEFAULT now()`（手工 psql / 运维脚本）⇒ **会话 TimeZone 墙钟**。
//
// R12 已把应用 DataSource 的 PG 会话时区钉成进程时区，所以 A 的两种子形态
// （JS Date / `now()`）在同一进程内一致；但跨进程仍然不一致：容器进程
// （`node:24-alpine` 无 TZ ⇒ UTC）与宿主 `npm run start:dev`（本机
// Asia/Shanghai）写同一个 dev 库时，同一瞬间的字面量差 **8 小时**。
// append-only 触发器又禁止回改历史行（唯一放行点是保留期清理的受控 DELETE），
// 所以本工具只**读**、只**报告**，不修数据。
//
// ## 判据
//
// 对每个 action 尽可能找到**同一事件的真 timestamptz**：
//   · `employee.version.publish` ↔ `employee_version.published_at`（resourceId=id）
//   · `employee.grant.create/revoke` ↔ `employee_grant.created_at/revoked_at`
//   · `employee.run` ↔ `agent_sessions.started_at`（detail.sessionId）
//   · `sop.publish` ↔ `sop_versions.published_at`（resourceId=sopId）
//   · `notification.channel.disable_offline_target` ↔ `notification_channel_configs.updatedAt`
//   · `employee.create` / `apikey.create`：名称里内嵌的 epoch 毫秒（E2E 命名习惯）
//
// 偏移 = `audit."createdAt"::timestamptz - true_timestamptz`（即「把 naive 当 UTC
// 读」与真实瞬间的差）。分桶：0（±1s）/ +8h（+28800s±60s）/ -8h / other。
// 对齐不到真值的 action 归入 unpaired，并单独列出「按 UTC 读会落在未来」的行数——
// 这些行**至少**是 UTC+8 墙钟（当前时刻不可能来自未来），是硬证据。
//
// ## 用法
//
//   node --env-file=apps/admin-api/.env scripts/audit-timestamp-caliber-report.mjs
//   DATABASE_URL=postgres://user:pass@127.0.0.1:5432/autoflow node scripts/audit-timestamp-caliber-report.mjs
//   PGHOST=127.0.0.1 PGPORT=5432 PGUSER=autoflow PGDATABASE=autoflow \
//     node scripts/audit-timestamp-caliber-report.mjs
//   node scripts/audit-timestamp-caliber-report.mjs --selftest   # 零 DB 自检
//
// env 兼容：`DATABASE_URL` 优先；否则 `PG*`（PGHOST/PGPORT/PGUSER/PGPASSWORD/
// PGDATABASE），再回落仓库既有 `DB_*`（DB_HOST/DB_PORT/DB_USERNAME/DB_PASSWORD/
// DB_DATABASE，与 `scripts/audit-verify.mjs` 同源约定）。没有连接配置时 **exit 2**。
//
// 退出码：0=报告完成（即使发现混合口径，工具只诊断）；1=查询失败；2=未配置连接。
import process from "node:process";
import { isMainEntry } from "./lib/script-entry.mjs";

const OFFSET_ZERO_TOLERANCE_SEC = 1;
const OFFSET_8H_SEC = 8 * 3600;
const OFFSET_8H_TOLERANCE_SEC = 60;

/** 把「naive 当 UTC」与真值的秒差归桶：0 / +8h / -8h / other。 */
export function classifyOffsetSeconds(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) {
    return "unpaired";
  }
  const s = Number(seconds);
  if (Math.abs(s) <= OFFSET_ZERO_TOLERANCE_SEC) return "0";
  if (Math.abs(s - OFFSET_8H_SEC) <= OFFSET_8H_TOLERANCE_SEC) return "+8h";
  if (Math.abs(s + OFFSET_8H_SEC) <= OFFSET_8H_TOLERANCE_SEC) return "-8h";
  return "other";
}

/** 是否落在合理 epoch 毫秒区间（2015-01-01 ~ 2035-01-01），防把随机数字当时间。 */
function plausibleEpochMs(ms) {
  return Number.isFinite(ms) && ms >= 1420070400000 && ms < 2051222400000;
}

/**
 * 从 `detail` 里提取「E2E 命名内嵌的 epoch 毫秒」。
 *
 * 已实测存在的两种命名：
 *   · `e2e-emp-run-1796737999386` → 尾部 13 位十进制毫秒；
 *   · `r282-owner-mxfmyak4-20063012` → 中间 token 是 base36 毫秒（mxfmyak4 → 1796790971380）。
 * 只认 13 位十进制或 6~10 位、含字母的 base36 token，且解释结果在 2015~2035 年，
 * 宁可漏判也不要把随机 id 当时间。
 */
export function extractEmbeddedEpochMs(detail) {
  if (!detail || typeof detail !== "object") return null;
  const name = typeof detail.name === "string" ? detail.name : "";
  if (!name) return null;
  const decimal = /(\d{13})$/.exec(name);
  if (decimal) {
    const ms = Number(decimal[1]);
    if (plausibleEpochMs(ms)) return ms;
  }
  for (const token of name.split(/[^0-9a-zA-Z]+/)) {
    if (!/^[0-9a-z]{6,10}$/i.test(token) || !/[a-z]/i.test(token)) continue;
    const ms = parseInt(token, 36);
    if (plausibleEpochMs(ms)) return ms;
  }
  return null;
}

/** 把「偏移秒」列表汇总成桶计数。 */
export function countBuckets(offsets) {
  const buckets = { "0": 0, "+8h": 0, "-8h": 0, other: 0, unpaired: 0 };
  for (const off of offsets ?? []) buckets[classifyOffsetSeconds(off)]++;
  return buckets;
}

/**
 * 汇总每个 action 的行数 / 证据桶。
 * @param {Array<{id:number,action:string}>} rows 审计行（按 id 升序）
 * @param {Map<number, number|null>} offsetById 每行的真值偏移（秒）
 */
export function summarizeActions(rows, offsetById) {
  const byAction = new Map();
  for (const row of rows) {
    let entry = byAction.get(row.action);
    if (!entry) {
      entry = { action: row.action, rows: 0, offsets: [] };
      byAction.set(row.action, entry);
    }
    entry.rows++;
    entry.offsets.push(offsetById?.get(row.id) ?? null);
  }
  return [...byAction.values()]
    .map((e) => ({ action: e.action, rows: e.rows, ...countBuckets(e.offsets) }))
    .sort((a, b) => a.action.localeCompare(b.action));
}

/** 等宽表格（纯 ASCII，便于贴进证据文件）。 */
export function formatTable(headers, rows) {
  const cols = headers.length;
  const widths = headers.map((h, i) =>
    Math.max(String(h).length, ...rows.map((r) => String(r[i] ?? "").length)),
  );
  const line = (cells) =>
    cells.map((c, i) => String(c ?? "").padEnd(widths[i])).join("  ");
  return [line(headers), line(widths.map((w) => "-".repeat(w))), ...rows.map(line)].join("\n");
}

function parseArgs(argv) {
  const opts = { selftest: false, json: false, limit: 20000, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--selftest") opts.selftest = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--limit") opts.limit = Math.max(1, parseInt(argv[++i] ?? "20000", 10) || 20000);
    else if (a.startsWith("--limit=")) opts.limit = Math.max(1, parseInt(a.slice(8), 10) || 20000);
    else throw new Error(`未知参数：${a}（--help 看用法）`);
  }
  return opts;
}

function resolveConnectionConfig(env) {
  if (env.DATABASE_URL) return { connectionString: env.DATABASE_URL };
  const host = env.PGHOST ?? env.DB_HOST;
  if (!host) return null;
  return {
    host,
    port: parseInt(env.PGPORT ?? env.DB_PORT ?? "5432", 10),
    user: env.PGUSER ?? env.DB_USERNAME ?? "postgres",
    password: env.PGPASSWORD ?? env.DB_PASSWORD ?? "",
    database: env.PGDATABASE ?? env.DB_DATABASE ?? "postgres",
    application_name: "audit-timestamp-caliber-report",
  };
}

async function loadPg() {
  const { createRequire } = await import("node:module");
  const { join } = await import("node:path");
  try {
    const requireFromRepo = createRequire(join(process.cwd(), "apps/admin-api/package.json"));
    const pgMod = await import("file://" + requireFromRepo.resolve("pg"));
    return pgMod.default ?? pgMod;
  } catch {
    const pgMod = await import("pg").catch(() => null);
    if (!pgMod) throw new Error("无法加载 pg 驱动——请在仓库根或 apps/admin-api 下运行");
    return pgMod.default ?? pgMod;
  }
}

const AUDIT_SUMMARY_SQL = `
  SELECT count(*)::bigint AS total,
         min("createdAt")::text AS min_created_at,
         max("createdAt")::text AS max_created_at,
         count(*) FILTER (WHERE "createdAt" > (now() AT TIME ZONE 'UTC') + interval '60 seconds')::bigint AS future_if_utc
    FROM audit_logs`;

const ACTION_SUMMARY_SQL = `
  SELECT action, count(*)::bigint AS rows,
         min("createdAt")::text AS min_created_at,
         max("createdAt")::text AS max_created_at,
         count(*) FILTER (WHERE "createdAt" > (now() AT TIME ZONE 'UTC') + interval '60 seconds')::bigint AS future_if_utc
    FROM audit_logs GROUP BY action ORDER BY action`;

const ROWS_SQL = (limit) => `
  SELECT id, action, "createdAt"::text AS created_at, detail
    FROM audit_logs ORDER BY id DESC LIMIT ${Number(limit)}`;

// 同事件对齐：只返回「有真值」的行；offset_seconds 已四舍五入到毫秒。
const ALIGNMENT_SQL = {
  "employee.version.publish": `
    SELECT a.id AS audit_id,
           round(extract(epoch FROM (a."createdAt"::timestamptz - v.published_at))::numeric, 3) AS offset_seconds
      FROM audit_logs a JOIN employee_version v ON v.id::text = a."resourceId"
     WHERE a.action = 'employee.version.publish'`,
  "employee.grant.create": `
    SELECT a.id AS audit_id,
           round(extract(epoch FROM (a."createdAt"::timestamptz - g.created_at))::numeric, 3) AS offset_seconds
      FROM audit_logs a JOIN employee_grant g ON g.id::text = a."resourceId"
     WHERE a.action = 'employee.grant.create'`,
  "employee.grant.revoke": `
    SELECT a.id AS audit_id,
           round(extract(epoch FROM (a."createdAt"::timestamptz - g.revoked_at))::numeric, 3) AS offset_seconds
      FROM audit_logs a JOIN employee_grant g ON g.id::text = a."resourceId"
     WHERE a.action = 'employee.grant.revoke' AND g.revoked_at IS NOT NULL`,
  "employee.run": `
    SELECT a.id AS audit_id,
           round(extract(epoch FROM (a."createdAt"::timestamptz - s."startedAt"))::numeric, 3) AS offset_seconds
      FROM audit_logs a JOIN agent_sessions s ON s.id = (a.detail->>'sessionId')::uuid
     WHERE a.action = 'employee.run'
       AND a.detail->>'sessionId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       AND s."startedAt" IS NOT NULL`,
  "sop.publish": `
    SELECT a.id AS audit_id,
           round(extract(epoch FROM (a."createdAt"::timestamptz - v."publishedAt"))::numeric, 3) AS offset_seconds
      FROM audit_logs a JOIN sop_versions v ON v."sopId"::text = a."resourceId"
     WHERE a.action = 'sop.publish'`,
  "notification.channel.disable_offline_target": `
    SELECT a.id AS audit_id,
           round(extract(epoch FROM (a."createdAt"::timestamptz - c."updatedAt"))::numeric, 3) AS offset_seconds
      FROM audit_logs a JOIN notification_channel_configs c ON c.key = a."resourceId"
     WHERE a.action = 'notification.channel.disable_offline_target'`,
};

async function queryOptional(client, sql, label) {
  // 单条对齐查询失败（表/列不存在、空库结构差异）不能污染外层只读事务：
  // 失败语句会把事务置为 aborted，后续查询会全部报 "current transaction is aborted"。
  // 因此每条可选查询都包一层 SAVEPOINT，失败回滚到保存点后继续。
  const sp = `sp_${label.replace(/[^a-z0-9]/gi, "_")}`;
  try {
    await client.query(`SAVEPOINT ${sp}`);
    const rows = (await client.query(sql)).rows;
    await client.query(`RELEASE SAVEPOINT ${sp}`);
    return { ok: true, rows };
  } catch (err) {
    await client.query(`ROLLBACK TO SAVEPOINT ${sp}`).catch(() => {});
    return { ok: false, rows: [], error: `${label}: ${err.message}` };
  }
}

async function runReport(opts) {
  const config = resolveConnectionConfig(process.env);
  if (!config) {
    console.error(
      [
        "✘ 未配置数据库连接（exit 2）。",
        "  用法：node --env-file=apps/admin-api/.env scripts/audit-timestamp-caliber-report.mjs",
        "      或设置 DATABASE_URL=postgres://user:pass@host:5432/db",
        "      或设置 PG*（PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE），",
        "      兼容仓库既有 DB_*（DB_HOST/DB_PORT/DB_USERNAME/DB_PASSWORD/DB_DATABASE）。",
        "  自检：node scripts/audit-timestamp-caliber-report.mjs --selftest（不连库）。",
      ].join("\n"),
    );
    process.exitCode = 2;
    return;
  }

  const { Client } = await loadPg();
  const client = new Client(config);
  await client.connect();
  const notes = [];
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    await client.query("SET LOCAL statement_timeout = '30s'");

    const meta = (
      await client.query(
        "SELECT current_database() AS db, current_user AS usr, now()::text AS pg_now, current_setting('TimeZone') AS session_tz",
      )
    ).rows[0];
    const summary = (await client.query(AUDIT_SUMMARY_SQL)).rows[0];
    const actionSummary = (await client.query(ACTION_SUMMARY_SQL)).rows;
    const rows = (await client.query(ROWS_SQL(opts.limit))).rows.reverse();

    const offsetById = new Map();
    const alignedByAction = new Map();
    for (const [action, sql] of Object.entries(ALIGNMENT_SQL)) {
      const res = await queryOptional(client, sql, action);
      if (!res.ok) {
        notes.push(`对齐查询跳过：${res.error}`);
        continue;
      }
      for (const r of res.rows) {
        offsetById.set(Number(r.audit_id), Number(r.offset_seconds));
        alignedByAction.set(action, (alignedByAction.get(action) ?? 0) + 1);
      }
    }
    // 名称内嵌 epoch（employee.create / apikey.create 等）——逐行独立真值。
    for (const row of rows) {
      if (offsetById.has(Number(row.id))) continue;
      const ms = extractEmbeddedEpochMs(row.detail);
      if (ms === null) continue;
      const naiveAsUtc = Date.parse(`${row.created_at.replace(" ", "T")}Z`);
      offsetById.set(Number(row.id), (naiveAsUtc - ms) / 1000);
      alignedByAction.set(row.action, (alignedByAction.get(row.action) ?? 0) + 1);
    }

    const actions = summarizeActions(rows, offsetById);
    const futureByAction = new Map(actionSummary.map((r) => [r.action, Number(r.future_if_utc)]));
    for (const action of Object.keys(ALIGNMENT_SQL)) {
      const actionRows = actions.find((a) => a.action === action)?.rows ?? 0;
      const aligned = alignedByAction.get(action) ?? 0;
      if (actionRows > 0 && aligned === 0) {
        notes.push(`${action}: ${actionRows} 行但 0 行可对齐（关联资源已清理或对齐表为空）`);
      }
    }
    const table = formatTable(
      ["action", "rows", "0", "+8h", "-8h", "other", "unpaired", "futureUTC"],
      actions.map((a) => [
        a.action,
        a.rows,
        a["0"],
        a["+8h"],
        a["-8h"],
        a.other,
        a.unpaired,
        futureByAction.get(a.action) ?? 0,
      ]),
    );

    // 辅助证据：独立于 audit_logs 的「naive ↔ timestamptz」配对，用来判断当前库
    // 由哪类 writer 在写。表缺失/结构不同则跳过，不影响主报告。
    const aux = {};
    const auxPairs = [
      [
        "agent_sessions",
        `SELECT count(*)::bigint AS matched,
                count(*) FILTER (WHERE round(extract(epoch FROM ("startedAt" - "createdAt"::timestamptz))/3600.0, 2) = 0)::bigint AS bucket_0h,
                count(*) FILTER (WHERE round(extract(epoch FROM ("startedAt" - "createdAt"::timestamptz))/3600.0, 2) = -8)::bigint AS bucket_minus8h,
                count(*) FILTER (WHERE round(extract(epoch FROM ("startedAt" - "createdAt"::timestamptz))/3600.0, 2) NOT IN (0, -8))::bigint AS bucket_other
           FROM agent_sessions WHERE "startedAt" IS NOT NULL`,
      ],
      [
        "task_executions↔event_outbox",
        `SELECT count(*)::bigint AS matched,
                count(*) FILTER (WHERE round(extract(epoch FROM (o."createdAt" - e."createdAt"::timestamptz))/3600.0, 2) = 0)::bigint AS bucket_0h,
                count(*) FILTER (WHERE round(extract(epoch FROM (o."createdAt" - e."createdAt"::timestamptz))/3600.0, 2) = -8)::bigint AS bucket_minus8h,
                count(*) FILTER (WHERE round(extract(epoch FROM (o."createdAt" - e."createdAt"::timestamptz))/3600.0, 2) NOT IN (0, -8))::bigint AS bucket_other
           FROM event_outbox o JOIN task_executions e ON e.id = (o.payload->'data'->>'executionId')::uuid`,
      ],
    ];
    for (const [label, sql] of auxPairs) {
      const res = await queryOptional(client, sql, label);
      if (res.ok && res.rows[0]) aux[label] = res.rows[0];
    }

    await client.query("ROLLBACK");

    const report = {
      generatedAt: new Date().toISOString(),
      connection: { db: meta.db, user: meta.usr, pgNow: meta.pg_now, sessionTimeZone: meta.session_tz },
      auditLogs: {
        total: Number(summary.total),
        minCreatedAt: summary.min_created_at,
        maxCreatedAt: summary.max_created_at,
        futureIfUtc: Number(summary.future_if_utc),
        analyzedRows: rows.length,
        truncated: Number(summary.total) > rows.length,
      },
      actions,
      alignedByAction: Object.fromEntries([...alignedByAction.entries()].sort(([a], [b]) => a.localeCompare(b))),
      actionSummary: actionSummary.map((r) => ({
        action: r.action,
        rows: Number(r.rows),
        minCreatedAt: r.min_created_at,
        maxCreatedAt: r.max_created_at,
        futureIfUtc: Number(r.future_if_utc),
      })),
      aux,
      notes,
    };

    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log("R284-D audit_logs 时间口径只读诊断");
      console.log(
        `连接：db=${report.connection.db} user=${report.connection.user} pg_now=${report.connection.pgNow} session_tz=${report.connection.sessionTimeZone}`,
      );
      console.log(
        `audit_logs：total=${report.auditLogs.total} min=${report.auditLogs.minCreatedAt} max=${report.auditLogs.maxCreatedAt} future_if_utc=${report.auditLogs.futureIfUtc}` +
          (report.auditLogs.truncated ? `（仅分析最近 ${rows.length} 行）` : ""),
      );
      console.log("");
      console.log("按 action 的偏移分桶（naive::timestamptz - true_timestamptz；仅 --limit 内的行）：");
      console.log(table);
      if (Object.keys(report.alignedByAction).length) {
        console.log("");
        console.log("全表可对齐行数（不受 --limit 限制）：" + JSON.stringify(report.alignedByAction));
      }
      if (Object.keys(aux).length) {
        console.log("");
        console.log("辅助证据（独立于 audit_logs 的 naive/timestamptz 配对）：");
        for (const [label, v] of Object.entries(aux)) {
          console.log(
            `  ${label}: matched=${v.matched} bucket_0h=${v.bucket_0h} bucket_-8h=${v.bucket_minus8h} bucket_other=${v.bucket_other}`,
          );
        }
      }
      if (notes.length) {
        console.log("");
        console.log("备注：" + notes.join("；"));
      }
      console.log("");
      console.log(
        "提示：unpaired 表示该 action 在库里找不到同事件 timestamptz（或关联行已被清理）；future_if_utc 是「按 UTC 读会落在未来」的硬证据行数。",
      );
      console.log("本工具只读：事务为 READ ONLY，不写任何 audit_logs 行。");
    }
  } finally {
    await client.end().catch(() => {});
  }
}

function selftest() {
  const cases = [];
  const eq = (label, actual, expected) => {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    cases.push({ label, ok: a === e, actual: a, expected: e });
  };
  eq("classify 0", classifyOffsetSeconds(0.002), "0");
  eq("classify 0 tolerance", classifyOffsetSeconds(-0.9), "0");
  eq("classify +8h", classifyOffsetSeconds(28800.003), "+8h");
  eq("classify -8h", classifyOffsetSeconds(-28800), "-8h");
  eq("classify other", classifyOffsetSeconds(3600), "other");
  eq("classify null", classifyOffsetSeconds(null), "unpaired");
  eq("epoch decimal", extractEmbeddedEpochMs({ name: "e2e-emp-run-1796737999386" }) === 1796737999386, true);
  eq("epoch base36", extractEmbeddedEpochMs({ name: "r282-owner-mxfmyak4-20063012" }) === 1796790971380, true);
  eq("epoch none", extractEmbeddedEpochMs({ name: "verify-slice-a-员工" }), null);
  eq("epoch random not time", extractEmbeddedEpochMs({ name: "abc-123456-xyz" }), null);
  eq("buckets", countBuckets([0, 28800, -28800, 1234, null]), { "0": 1, "+8h": 1, "-8h": 1, other: 1, unpaired: 1 });
  const rows = [
    { id: 1, action: "b" },
    { id: 2, action: "a" },
    { id: 3, action: "a" },
  ];
  const summary = summarizeActions(rows, new Map([[2, 28800]]));
  eq("summarize actions", summary, [
    { action: "a", rows: 2, "0": 0, "+8h": 1, "-8h": 0, other: 0, unpaired: 1 },
    { action: "b", rows: 1, "0": 0, "+8h": 0, "-8h": 0, other: 0, unpaired: 1 },
  ]);
  const failed = cases.filter((c) => !c.ok);
  for (const c of cases) console.log(`${c.ok ? "✔" : "✘"} ${c.label}${c.ok ? "" : ` 实际=${c.actual} 期望=${c.expected}`}`);
  console.log(`\nselftest: ${cases.length - failed.length}/${cases.length} passed`);
  process.exitCode = failed.length ? 1 : 0;
}

function printHelp() {
  console.log(`用法：node scripts/audit-timestamp-caliber-report.mjs [--json] [--limit N]
       node scripts/audit-timestamp-caliber-report.mjs --selftest

环境变量：DATABASE_URL 或 PG*（PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE），
兼容 DB_*（DB_HOST/DB_PORT/DB_USERNAME/DB_PASSWORD/DB_DATABASE）。
默认 --limit=20000（最近 N 行进入逐行证据分类）；统计数字始终基于整表。
退出码：0=报告完成；1=查询失败；2=未配置连接。`);
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`✘ ${err.message}`);
    printHelp();
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.selftest) {
    selftest();
    return;
  }
  try {
    await runReport(opts);
  } catch (err) {
    console.error(`✘ 查询失败：${err.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && isMainEntry(import.meta.url)) main();
