#!/usr/bin/env node
// SEC-10: 审计防篡改验证工具——连 DB 校验 audit_logs 的 append-only 纵深。
//
// 三项检查（全部只读 + 受控写试，selftest 用临时矩阵不需要真 DB）：
//   1. guard-present：append-only 触发器（trg_audit_logs_append_only）与
//      守卫函数（audit_logs_append_only_guard）已安装；
//   2. mutation-denied：对最近一行 audit 执行受控 UPDATE/DELETE 试写
//      （包在 ROLLBACK 事务里，不产生持久改动），期望被触发器拒绝；
//   3. sequence-integrity：id 单调递增无空洞误报容忍（SERIAL 回滚会产生
//      合法空洞，不视为篡改）——核心断言是 createdAt 时间序与 id 序的一致率
//      与总行数 vs 时间窗估算（行数 ≥ 窗口内最小时间戳以来的天数下界不校验，
//      只输出报告数据）。
//
// 用法：
//   node scripts/audit-verify.mjs                 # 连 DB（env: DB_HOST/DB_PORT/
//                                                 # DB_USERNAME/DB_PASSWORD/DB_DATABASE）
//   node scripts/audit-verify.mjs --selftest      # 纯函数自检（零依赖、零 DB）
//   node scripts/audit-verify.mjs --report-only    # 只跑第 1/3 项（不写试）
//   node scripts/audit-verify.mjs --schema <name>  # 表解析切到指定 schema
//                                                 # （search_path=<name>, public）
//   node scripts/audit-verify.mjs --require-audit  # 干预/处置子集为空也判红
//
// 口径（S3-2）：干预 e2e 把审计行写进每用例独立 schema（iv_audit_<run>，afterAll
// drop），公共 `audit_logs` 子集为空 ⇒ 默认按 skip 处理，不红；行级干预断言由 e2e
// spec 自身覆盖。`--schema` 供事后核对仍存在的独立 schema；`--require-audit` 用于
// 「本库必须跑过干预链路」的核对场景。
//
// 退出码：0=全部通过；1=发现可篡改面/结构缺失/校验失败。
import process from "node:process";

import { isMainEntry } from "./lib/script-entry.mjs";

// ── 纯函数（selftest 覆盖面，不触 DB）────────────────────────────────────

/**
 * 判定触发器安装检查结果。
 * rows 形如 [{ tgname, tgenabled }]（来自 pg_trigger join）。
 * 通过条件：存在名为 trg_audit_logs_append_only 的触发器且已启用
 * （tgenabled = 'O'，即 origin/local 会话均触发）。
 */
export function checkGuardPresent(rows) {
  const trg = (rows ?? []).find((r) => r?.tgname === "trg_audit_logs_append_only");
  if (!trg) return { ok: false, reason: "触发器 trg_audit_logs_append_only 不存在" };
  if (trg.tgenabled !== "O") {
    return { ok: false, reason: `触发器未启用（tgenabled=${trg.tgenabled}，期望 O）` };
  }
  return { ok: true };
}

/**
 * 判定写试结果是否被 append-only 语义拒绝。
 * 通过条件：attempted=true 且 rejected=true 且 error 匹配
 * audit_logs append-only 触发器消息（或 PG P0001）。
 */
export function checkMutationDenied(attempt) {
  if (!attempt || attempt.attempted !== true) {
    return { ok: false, reason: "未执行写试（attempted=false）——结果不可信" };
  }
  if (attempt.rejected !== true) {
    return { ok: true === false, reason: "写试未被拒绝——append-only 纵深失效！" , fatal: true };
  }
  const msg = String(attempt.error ?? "");
  const match =
    msg.includes("audit_logs is append-only") ||
    msg.includes("P0001") ||
    msg.includes("append-only");
  if (!match) {
    return { ok: false, reason: `拒绝但错误指纹不符：${msg.slice(0, 200)}` };
  }
  return { ok: true };
}

/**
 * 行序一致性：按 id 升序排列后，createdAt（毫秒）应单调不减（允许相等——
 * 同毫秒批量写入）。返回 { ok, checked, violations }；rows 形如
 * [{ id, createdAt }]（createdAt 已是 Date/毫秒均可）。
 * 注：id 序的空洞（SERIAL 回滚）合法，不属于本检查。
 */
export function checkSequenceIntegrity(rows) {
  const sorted = [...(rows ?? [])].sort((a, b) => a.id - b.id);
  let violations = 0;
  for (let i = 1; i < sorted.length; i++) {
    const prev = new Date(sorted[i - 1].createdAt).getTime();
    const cur = new Date(sorted[i].createdAt).getTime();
    if (cur < prev) violations++;
  }
  return { ok: violations === 0, checked: sorted.length, violations };
}

/**
 * S3-2（OBS-03 / OBS-07）：干预动作与升级处置审计行判据。
 *
 * 两类审计 action：
 *   · `orchestration.intervention`            —— 六类干预动作；
 *   · `orchestration.escalation_disposition`  —— 升级处置（takeover/cancel/resume）。
 * 每行必须带 `detail.actor.userId`（与行 `userId` 一致）、`detail.before` /
 * `detail.after`；子集内复用 `checkSequenceIntegrity` 做顺序防篡改校验。
 */
export const INTERVENTION_AUDIT_ACTION = "orchestration.intervention";
export const ESCALATION_DISPOSITION_AUDIT_ACTION =
  "orchestration.escalation_disposition";

/** 六类干预动作（节点级 / run 级同一动作码）。 */
export const EXPECTED_INTERVENTION_ACTIONS = [
  "pause",
  "resume",
  "cancel",
  "retry",
  "reassign",
  "takeover",
];
/** 升级处置动作（escalated 节点的独立处置路径）。 */
export const EXPECTED_DISPOSITION_ACTIONS = ["takeover", "cancel", "resume"];

export function checkInterventionAudit(rows) {
  const list = rows ?? [];
  const issues = [];
  const interventionActions = new Set();
  const dispositionActions = new Set();

  for (const row of list) {
    const detail =
      row.detail && typeof row.detail === "object" ? row.detail : {};
    const action = typeof detail.action === "string" ? detail.action : null;
    if (row.action === ESCALATION_DISPOSITION_AUDIT_ACTION) {
      if (!action) issues.push(`id=${row.id} 处置审计行缺 detail.action`);
      else dispositionActions.add(action);
    } else if (row.action === INTERVENTION_AUDIT_ACTION) {
      if (!action) issues.push(`id=${row.id} 干预审计行缺 detail.action`);
      else interventionActions.add(action);
    } else {
      continue;
    }
    const actor =
      detail.actor && typeof detail.actor === "object" ? detail.actor : null;
    if (!actor || actor.userId == null) {
      issues.push(`id=${row.id} 缺 detail.actor.userId`);
    } else if (row.userId != null && Number(actor.userId) !== Number(row.userId)) {
      issues.push(`id=${row.id} actor.userId 与行 userId 不一致`);
    }
    if (detail.before == null || detail.before === "") {
      issues.push(`id=${row.id} 缺 detail.before`);
    }
    if (detail.after == null || detail.after === "") {
      issues.push(`id=${row.id} 缺 detail.after`);
    }
  }

  const missingIntervention = EXPECTED_INTERVENTION_ACTIONS.filter(
    (a) => !interventionActions.has(a),
  );
  const missingDisposition = EXPECTED_DISPOSITION_ACTIONS.filter(
    (a) => !dispositionActions.has(a),
  );
  const sequence = checkSequenceIntegrity(list);

  return {
    ok:
      issues.length === 0 &&
      missingIntervention.length === 0 &&
      missingDisposition.length === 0 &&
      sequence.ok,
    totalRows: list.length,
    interventionActions: [...interventionActions],
    dispositionActions: [...dispositionActions],
    missingIntervention,
    missingDisposition,
    issues,
    sequence,
  };
}

/** schema 名白名单标识符（防注入：`SET search_path` 不做参数绑定，只能白名单）。 */
const SCHEMA_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * 解析 `--schema=<name>` / `--schema <name>` 形态。返回裸字符串（未校验）；
 * 非法值由 `validateSchemaName` 拦。无该选项时返回 null（走公共 schema）。
 */
export function parseSchemaOption(argv) {
  for (let i = 0; i < (argv ?? []).length; i += 1) {
    const a = argv[i];
    if (a === "--schema") return argv[i + 1] ?? null;
    if (a.startsWith("--schema=")) return a.slice("--schema=".length);
  }
  return null;
}

/** 校验 schema 名：null/空 = 不切；其余必须是合法 SQL 标识符。 */
export function validateSchemaName(name) {
  if (name == null || name === "") return { ok: true, schema: null };
  if (!SCHEMA_IDENT_RE.test(String(name))) {
    return { ok: false, reason: `非法 schema 名（只允许字母/下划线/数字）：${String(name)}` };
  }
  return { ok: true, schema: String(name) };
}

/**
 * 干预/处置子集的判据收口（S3-2 口径）。
 *
 * 默认（`requireAudit=false`）：子集为空 = 公共表本就没有这两类行，按 skip 处理，
 * 不判红。`requireAudit=true`：子集为空也判红（用于「必须跑过干预链路」的库）。
 * 非空时沿用 `checkInterventionAudit` 的 ok 结论。
 */
export function interventionVerdict(report, { requireAudit = false } = {}) {
  if ((report?.totalRows ?? 0) === 0) {
    return requireAudit
      ? { fail: true, skip: false, reason: "干预/处置审计行为空，但 --require-audit 要求非空" }
      : { fail: false, skip: true };
  }
  return { fail: report.ok !== true, skip: false };
}

/**
 * 时间窗行数报告（SEC-10 第 3 项的报告半边——产出数据供人工比对，
 * 不做硬阈值断言）：给定窗口 [start, end] 与行数计数，输出密度估算。
 */
export function buildWindowReport(rows, windowMs) {
  const now = Date.now();
  const cutoff = now - windowMs;
  const inWindow = (rows ?? []).filter(
    (r) => new Date(r.createdAt).getTime() >= cutoff,
  ).length;
  return {
    totalRows: (rows ?? []).length,
    windowMs,
    rowsInWindow: inWindow,
    densityPerDay: Math.round((inWindow / windowMs) * 86_400_000),
    sampledAt: new Date(now).toISOString(),
  };
}

// ── DB 检查执行（直接执行时才连库）────────────────────────────────────

async function runDbChecks({ reportOnly, schema, requireAudit }) {
  // 延迟加载：selftest 路径不加载 pg。ESM 裸说明符按「脚本文件位置」而非
  // cwd 解析——scripts/ 下无 node_modules，须显式指向 admin-api 本地 pg。
  const { createRequire } = await import("node:module");
  const { join } = await import("node:path");
  let Client;
  try {
    const requireFromRepo = createRequire(
      join(process.cwd(), "apps/admin-api/package.json"),
    );
    const pgMod = await import("file://" + requireFromRepo.resolve("pg"));
    Client = pgMod.default?.Client ?? pgMod.Client;
  } catch {
    // 兜底：cwd 就在 apps/admin-api 内时，createRequire 指向的 package.json
    // 不存在 → 裸 import 按 cwd 也不一定能解析，直接失败并提示。
    const pgMod = await import("pg").catch(() => null);
    if (!pgMod) {
      console.error("✘ 无法加载 pg 驱动——请在仓库根或 apps/admin-api 下运行");
      process.exit(1);
    }
    Client = pgMod.default?.Client ?? pgMod.Client;
  }
  // env 缺省时回退读 apps/admin-api/.env（与 admin-api 运行时同源）
  const dotenv = {};
  try {
    const { readFileSync } = await import("node:fs");
    const envText = readFileSync(
      join(process.cwd(), "apps/admin-api/.env"),
      "utf8",
    );
    for (const line of envText.split("\n")) {
      const m = /^\s*([A-Z_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m && !(m[1] in process.env)) dotenv[m[1]] = m[2];
    }
  } catch {
    /* .env 不存在时忽略 */
  }
  const env = (k, d) => process.env[k] ?? dotenv[k] ?? d;
  const client = new Client({
    host: env("DB_HOST", "localhost"),
    port: parseInt(env("DB_PORT", "5432"), 10),
    user: env("DB_USERNAME", "postgres"),
    password: env("DB_PASSWORD", ""),
    database: env("DB_DATABASE", "autocodeflow"),
  });
  await client.connect();

  // `--schema`：把表解析切到指定 schema（search_path 优先该 schema、回退 public）。
  // 用于核对写在独立 schema 里的审计行；schema 名已由 validateSchemaName 白名单校验。
  if (schema) {
    await client.query(`SET search_path TO ${schema}, public`);
  }

  const report = { guardPresent: null, mutationDenied: null, sequence: null, window: null, intervention: null };

  // 1. guard-present
  const trigRes = await client.query(
    `SELECT t.tgname, t.tgenabled
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
      WHERE c.relname = 'audit_logs' AND NOT t.tgisinternal`,
  );
  report.guardPresent = checkGuardPresent(trigRes.rows);

  // 2. mutation-denied（ROLLBACK 事务内受控写试）
  if (!reportOnly) {
    const attempt = { attempted: false, rejected: false, error: null };
    try {
      await client.query("BEGIN");
      const one = await client.query(
        `SELECT id FROM "audit_logs" ORDER BY id DESC LIMIT 1`,
      );
      if (one.rows.length === 0) {
        // 表空：插入一行再试（同样回滚）
        await client.query(
          `INSERT INTO "audit_logs" ("action") VALUES ('sec-10 self-probe') RETURNING id`,
        );
      }
      attempt.attempted = true;
      try {
        await client.query(
          `UPDATE "audit_logs" SET "username" = 'sec-10-tamper-probe' WHERE id = (SELECT COALESCE(MAX(id), 0) FROM "audit_logs")`,
        );
        attempt.rejected = false;
      } catch (e) {
        attempt.rejected = true;
        attempt.error = e.message;
      }
    } catch (e) {
      attempt.error = e.message;
    } finally {
      await client.query("ROLLBACK").catch(() => {});
    }
    report.mutationDenied = checkMutationDenied(attempt);
  }

  // 3. sequence-integrity（最近 5000 行）
  const seqRes = await client.query(
    `SELECT id, "createdAt" FROM "audit_logs" ORDER BY id DESC LIMIT 5000`,
  );
  report.sequence = checkSequenceIntegrity(seqRes.rows);
  // 时间窗报告：7 天
  report.window = buildWindowReport(seqRes.rows, 7 * 86_400_000);

  // 4. intervention-audit（S3-2）：六类干预动作 + 升级处置审计行判据。
  const intervRes = await client.query(
    `SELECT id, "userId", username, action, resource, "resourceId", detail, result, "createdAt"
       FROM "audit_logs"
      WHERE action IN ($1, $2)
      ORDER BY id ASC`,
    [INTERVENTION_AUDIT_ACTION, ESCALATION_DISPOSITION_AUDIT_ACTION],
  );
  report.intervention = checkInterventionAudit(intervRes.rows);

  await client.end();

  // 输出报告
  console.log("SEC-10 审计防篡改验证报告");
  console.log(`  guard-present : ${report.guardPresent.ok ? "✔" : "✘"} ${report.guardPresent.reason ?? "trg_audit_logs_append_only 已安装且启用"}`);
  if (report.mutationDenied) {
    console.log(`  mutation-denied: ${report.mutationDenied.ok ? "✔" : "✘"} ${report.mutationDenied.reason ?? "UPDATE 试写被触发器拒绝（P0001）"}`);
  } else {
    console.log("  mutation-denied: -（--report-only 跳过）");
  }
  console.log(`  sequence      : ${report.sequence.ok ? "✔" : "✘"} 检查 ${report.sequence.checked} 行，id 序 vs createdAt 序违例 ${report.sequence.violations}`);
  console.log(`  window(7d)    : 总行 ${report.window.totalRows}，窗内 ${report.window.rowsInWindow}，密度约 ${report.window.densityPerDay}/天`);

  const verdict = interventionVerdict(report.intervention, { requireAudit });
  if (report.intervention.totalRows === 0) {
    console.log(
      verdict.fail
        ? "  intervention-audit: ✘ 本库尚无干预/处置审计行，但 --require-audit 要求非空"
        : "  intervention-audit: -（本库尚无干预/处置审计行；跑过干预 e2e 或真实操作后校验）",
    );
  } else {
    const iv = report.intervention;
    console.log(
      `  intervention-audit: ${iv.ok ? "✔" : "✘"} 干预 [${iv.interventionActions.join(", ")}] 处置 [${iv.dispositionActions.join(", ")}]`,
    );
    for (const miss of iv.missingIntervention) {
      console.error(`    ✘ 缺干预动作审计行：${miss}`);
    }
    for (const miss of iv.missingDisposition) {
      console.error(`    ✘ 缺处置动作审计行：${miss}`);
    }
    for (const issue of iv.issues) {
      console.error(`    ✘ ${issue}`);
    }
    if (!iv.sequence.ok) {
      console.error(`    ✘ 干预/处置审计行序列违例 ${iv.sequence.violations}`);
    }
  }

  const failed =
    report.guardPresent.ok === false ||
    report.mutationDenied?.ok === false ||
    report.sequence.ok === false ||
    verdict.fail;
  process.exitCode = failed ? 1 : 0;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--selftest")) {
    // selftest 由 scripts/audit-verify.selftest.mjs 承担（临时矩阵），此处提示
    console.log("selftest 请运行：node scripts/audit-verify.selftest.mjs");
    return;
  }
  const schemaParsed = validateSchemaName(parseSchemaOption(argv));
  if (!schemaParsed.ok) {
    console.error(`✘ ${schemaParsed.reason}`);
    process.exit(1);
  }
  runDbChecks({
    reportOnly: argv.includes("--report-only"),
    schema: schemaParsed.schema,
    requireAudit: argv.includes("--require-audit"),
  }).catch((e) => {
    console.error(`✘ 验证执行失败：${e.message}`);
    process.exit(1);
  });
}

// 入口判定走 isMainEntry（两侧 realpath 归一）：`import.meta.url === pathToFileURL(argv[1]).href`
// 在 Node 26 下会把 realpath 的 URL 与字面路径的 URL 直接比 ⇒ tmpdir/软链调用恒假 ⇒ 静默空转。
if (process.argv[1] && isMainEntry(import.meta.url)) main();
