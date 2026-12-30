#!/usr/bin/env node
/**
 * CIR-AGG：静态守卫（`id: static-g-*`）的**分片收口**。
 *
 * ## 背景 1（2026-12-14）：收口一次列全失败项
 * 该 job 曾有 100+ 个互不依赖静态守卫，每个守卫都是独立 GitHub step。Actions 默认
 * 「第一步失败即停」，于是一次 push 只能暴露第一处违规；修完再推，下一处才出现——
 * 2026-12-13 的收口实测跑了 8 轮、每轮 30~40 分钟。
 *
 * 每个守卫 step 带 `continue-on-error: true`，本脚本读取 `toJSON(steps)`：
 * · 收集全部 `static-g-*` 的 outcome，一次列出所有失败项；
 * · 与 workflow 里登记的 `id: static-g-*` 名单交叉校验，防「环境传空 → 零失败 → 假绿」；
 * · 任一步 failure/cancelled/timeout ⇒ exit 1，job 仍会在本步变红。
 *
 * ## 背景 2（2026-12-31 CI 提速）：按 job 分片，期望值按 job 切片
 * 这些守卫原来全塞在一个 `check-migrations` job（134 步；CI 实测中位 10.9m / PR 13.5m /
 * schedule 16.6m，是整轮最长尾）。现在按耗时拆成 3 个并行 job（`static-guards-1/2/3`）
 * + 独立的 `guard-liveness` job。每个 job 仍带自己的 `toJSON(steps)` 汇总 step，但
 * **`toJSON(steps)` 只包含本 job 的 step** ⇒ 期望值不能再取「全文件登记数」（那会让每个
 * 分片都报「少跑 100 条」），必须按 job 切片：
 *
 * · `registeredGuardIds(root)` 按 job 块解析 ci.yml：每个 job 里 `id: static-g-*` 的名单
 *   （ci.yml 本身就是登记表，单一事实源，不另设清单）；
 * · 跑在哪个 job 由 env `STATIC_GUARD_JOB`（workflow 传 `${{ github.job }}`；本地/兜底读
 *   `GITHUB_JOB`）指定；
 * · 本 job 的 static-g 步必须**逐个**出现在 `toJSON(steps)` 里（少跑/漏传 ⇒ 结构红），
 *   且 `toJSON(steps)` 里不得出现不属于本 job 的 static-g id（多跑/串片 ⇒ 结构红）；
 * · 全文件交叉校验：static-g id 在**整个 workflow 内必须唯一**（跨 job 重号不报 YAML 错，
 *   但会重复跑同一条守卫、且两边期望值同时错位）；凡登记了 static-g-* 的 job 必须调用本
 *   聚合门（防「拆出去的分片忘了挂门」）。
 *
 * 这不是替代守卫，只改失败可见性与并行度：每个守卫的判据、自检与 CI 调用者都原样保留。
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isMainEntry } from "./lib/script-entry.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW = ".github/workflows/ci.yml";
const ID_RE = /^static-g-[0-9]+b?$/;
const JOB_HEADER_RE = /^  ([A-Za-z0-9_-]+):\s*$/;
const JOB_GATE_MARK = "node scripts/ci-static-gate.mjs";

/**
 * 按 job 解析 ci.yml 的 static-g 登记：`[{ job, ids, hasGate }]`（只返回有 static-g 或带聚合门的 job）。
 * ci.yml 顶层 jobs 的键是**2 空格缩进**的 `name:` 行；steP 的 id 是 8 空格缩进的 `id: static-g-*`。
 */
export function registeredGuardIds(root = ROOT) {
  const lines = readFileSync(join(root, WORKFLOW), "utf8").split(/\r?\n/);
  const jobs = [];
  let cur = null;
  for (const line of lines) {
    const m = JOB_HEADER_RE.exec(line);
    if (m) {
      cur = { job: m[1], ids: [], hasGate: false };
      jobs.push(cur);
      continue;
    }
    if (!cur) continue;
    const idm = /^        id: (static-g-[0-9]+b?)\s*$/.exec(line);
    if (idm) cur.ids.push(idm[1]);
    if (line.includes(JOB_GATE_MARK)) cur.hasGate = true;
  }
  return jobs.filter((j) => j.ids.length > 0 || j.hasGate);
}

/** 全文件结构判据：static-g id 全局唯一 + 每个挂 static-g 的 job 都挂了聚合门 + 登记表非空。 */
export function workflowProblems(jobs) {
  const problems = [];
  const seen = new Map();
  let total = 0;
  for (const { job, ids, hasGate } of jobs) {
    for (const id of ids) {
      total += 1;
      if (seen.has(id)) {
        problems.push(
          `static-g id 重复登记：${id} 同时在 job ${seen.get(id)} 与 ${job} —— 跨 job 重号不报 YAML 错，但会重复跑同一条守卫且两边期望值同时错位，结构红`,
        );
      } else {
        seen.set(id, job);
      }
    }
    if (ids.length > 0 && !hasGate) {
      problems.push(
        `job ${job} 登记了 ${ids.length} 条 static-g-* 却没有调用聚合门（${JOB_GATE_MARK}）—— 该分片的失败不会被收口，结构红`,
      );
    }
  }
  if (total === 0) problems.push(`全文件没有任何 id: static-g-* 登记 —— 登记表塌方，结构红`);
  return problems;
}

export function registeredGuardCount(root = ROOT) {
  return registeredGuardIds(root).reduce((n, j) => n + j.ids.length, 0);
}

/**
 * 校验一个 job 的 `toJSON(steps)`：static-g 条目集合必须**恰好等于**该 job 的登记名单。
 * @param {string} raw  env STATIC_GUARD_OUTCOMES
 * @param {string[]} expectedIds  本 job 在 ci.yml 里登记的 static-g 名单
 * @param {string} jobName  仅用于报错文案
 */
export function inspect(raw, expectedIds, jobName = "?") {
  if (!raw || !raw.trim()) {
    return { error: "缺少 STATIC_GUARD_OUTCOMES（toJSON(steps) 未传入）—— 聚合门无法判断，结构红" };
  }
  let steps;
  try {
    steps = JSON.parse(raw);
  } catch (err) {
    return { error: `STATIC_GUARD_OUTCOMES 不是合法 JSON：${err.message}` };
  }
  if (steps === null || typeof steps !== "object" || Array.isArray(steps)) {
    return { error: "STATIC_GUARD_OUTCOMES 不是对象 —— 结构红" };
  }
  const expected = Array.isArray(expectedIds) ? expectedIds : null;
  if (!expected || expected.length === 0 || !expected.every((id) => ID_RE.test(id))) {
    return {
      error: `job ${jobName} 的期望守卫名单非法（${JSON.stringify(expectedIds)}）—— 0 条登记会让聚合门空过，结构红`,
    };
  }
  const entries = Object.entries(steps).filter(([id]) => ID_RE.test(id));
  const seen = new Set(entries.map(([id]) => id));
  const expectedSet = new Set(expected);
  const missing = expected.filter((id) => !seen.has(id));
  const extra = entries.map(([id]) => id).filter((id) => !expectedSet.has(id));
  if (missing.length > 0 || extra.length > 0) {
    const parts = [];
    if (missing.length > 0) parts.push(`少跑 ${missing.length} 条（${missing.join(", ")}）`);
    if (extra.length > 0) parts.push(`多出 ${extra.length} 条不属于本 job 的（${extra.join(", ")}）`);
    return {
      error: `聚合结果与 ${WORKFLOW} 里 job ${jobName} 的登记不一致：${parts.join("；")} —— 少跑/漏传/串片一律结构红`,
    };
  }
  const failed = entries.filter(([, v]) => !["success", "skipped"].includes(v?.outcome));
  return { entries, failed };
}

export function main(env = process.env) {
  const job = String(env.STATIC_GUARD_JOB || env.GITHUB_JOB || "").trim();
  if (!job) {
    console.error("✘ static guard aggregate：缺 STATIC_GUARD_JOB / GITHUB_JOB —— 不知道本 job 的登记切片，结构红");
    return 1;
  }
  const jobs = registeredGuardIds();
  const problems = workflowProblems(jobs);
  if (problems.length > 0) {
    console.error(`✘ static guard aggregate：${WORKFLOW} 结构问题 ${problems.length} 项`);
    for (const p of problems) console.error(`   · ${p}`);
    return 1;
  }
  const slice = jobs.find((j) => j.job === job);
  if (!slice || slice.ids.length === 0) {
    console.error(`✘ static guard aggregate：job ${job} 在 ${WORKFLOW} 里没有任何 id: static-g-* 登记 —— 传错 job 名或登记丢失，结构红`);
    return 1;
  }
  const result = inspect(env.STATIC_GUARD_OUTCOMES, slice.ids, job);
  if (result.error) {
    console.error(`✘ static guard aggregate（${job}）：${result.error}`);
    return 1;
  }
  const { entries, failed } = result;
  const skipped = entries.filter(([, v]) => v?.outcome === "skipped").length;
  if (failed.length > 0) {
    console.error(`✘ static guard aggregate（${job}）：${failed.length}/${entries.length} 个守卫失败`);
    for (const [id, v] of failed) console.error(`  - ${id}: ${v?.outcome ?? "unknown"}`);
    console.error("  修复后重跑本 job 即可；后续守卫已全部执行，不会再被前一处失败遮住。");
    return 1;
  }
  console.log(
    `✔ static guard aggregate（${job}）：${entries.length}/${entries.length} 通过` +
      `${skipped > 0 ? `（${skipped} 个 skipped）` : ""}`,
  );
  return 0;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  process.exit(main());
}
