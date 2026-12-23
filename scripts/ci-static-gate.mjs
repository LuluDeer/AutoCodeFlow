#!/usr/bin/env node
/**
 * CIR-AGG：`check-migrations` 静态守卫的**一次收口**。
 *
 * 背景：该 job 有 100+ 个互不依赖静态守卫，此前每个守卫都是独立 GitHub step。
 * Actions 默认「第一步失败即停」，于是一次 push 只能暴露第一处违规；修完再推，
 * 下一处才出现——2026-12-13 的收口实测跑了 8 轮、每轮 30~40 分钟。
 *
 * 现在每个守卫 step 带 `continue-on-error: true`，本脚本读取 `toJSON(steps)`：
 * · 收集全部 `static-g-*` 的 outcome，一次列出所有失败项；
 * · 与 workflow 里登记的 `id: static-g-*` 数量交叉校验，防「环境传空 → 零失败 → 假绿」；
 * · 任一步 failure/cancelled/timeout ⇒ exit 1，job 仍会在本步变红。
 *
 * 这不是替代守卫，只改失败可见性：每个守卫的判据、自检与 CI 调用者都原样保留。
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isMainEntry } from "./lib/script-entry.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW = ".github/workflows/ci.yml";
const ID_RE = /^static-g-[0-9]+b?$/;

export function registeredGuardCount(root = ROOT) {
  const yml = readFileSync(join(root, WORKFLOW), "utf8");
  return (yml.match(/^        id: (static-g-[0-9]+b?)$/gm) ?? []).length;
}

export function inspect(raw, expected) {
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
  if (!Number.isInteger(expected) || expected <= 0) {
    return { error: `期望守卫数非法（${expected}）—— 0 条登记会让聚合门空过，结构红` };
  }
  const entries = Object.entries(steps).filter(([id]) => ID_RE.test(id));
  if (entries.length !== expected) {
    return {
      error: `聚合结果 ${entries.length} 条，但 ${WORKFLOW} 登记 ${expected} 条 —— 少跑/漏传，结构红`,
    };
  }
  const failed = entries.filter(([, v]) => !["success", "skipped"].includes(v?.outcome));
  return { entries, failed };
}

export function main() {
  const expected = registeredGuardCount();
  const result = inspect(process.env.STATIC_GUARD_OUTCOMES, expected);
  if (result.error) {
    console.error(`✘ static guard aggregate：${result.error}`);
    return 1;
  }
  const { entries, failed } = result;
  const skipped = entries.filter(([, v]) => v?.outcome === "skipped").length;
  if (failed.length > 0) {
    console.error(`✘ static guard aggregate：${failed.length}/${entries.length} 个守卫失败`);
    for (const [id, v] of failed) console.error(`  - ${id}: ${v?.outcome ?? "unknown"}`);
    console.error("  修复后重跑本 job 即可；后续守卫已全部执行，不会再被前一处失败遮住。");
    return 1;
  }
  console.log(
    `✔ static guard aggregate：${entries.length}/${entries.length} 通过` +
      `${skipped > 0 ? `（${skipped} 个 skipped）` : ""}`,
  );
  return 0;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  process.exit(main());
}
