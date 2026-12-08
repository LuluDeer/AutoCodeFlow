#!/usr/bin/env node
/**
 * 可选提交前聚合门（R267 / devx 审计）：一条本地命令覆盖最容易「本地全绿、CI 才红」的四类守卫。
 *
 * 背景：R266 提交后才发现 check-size-caps 红灯（基线未重签）。CI 有该守卫，
 * 但本地提交流程没有任何一条命令把它与 guards-wired / docs / typecheck 一起强制跑。
 * 本脚本刻意**不是** git hook、不进 CI、不进既有守卫登记表 —— 它是用户主动调用的可选入口。
 *
 * 判据：逐条真跑下面四个 npm script，逐条点名 PASS/FAIL；任一红 ⇒ 整体 exit 1 并列出失败项。
 * 四个入口自身的 --selftest / 主跑形态由各 script 的定义负责，本脚本不重复实现判据。
 *
 * 用法：npm run check:precommit [-- --only <script-name>]
 *   --only 只方便单独复现某一条（临时红夹具验证用），默认跑全部四条。
 */
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isMainEntry } from "./lib/script-entry.mjs";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 聚合面：与 R266 红灯组合对应的四个本地入口，顺序固定便于点名归因。 */
export const CHECKS = [
  "check:size-caps",
  "check:guards-wired",
  "check:docs",
  "typecheck:all",
];

const TAG = "[check:precommit]";

/**
 * 跑一个 npm script 并把结果原样透传 stdout/stderr。
 * @returns {{name: string, code: number|null, ok: boolean}}
 */
export function runCheck(name) {
  process.stdout.write(`${TAG} ▶ ${name}\n`);
  const r = spawnSync("npm", ["run", name], {
    cwd: REPO_ROOT,
    stdio: "inherit",
    env: process.env,
  });
  const code = r.status ?? 1;
  process.stdout.write(`${TAG} ${code === 0 ? "✔" : "✘"} ${name} ${code === 0 ? "PASS" : `FAIL (exit ${code})`}\n`);
  return { name, code, ok: code === 0 };
}

export function main(argv = process.argv.slice(2)) {
  let selected = CHECKS;
  const only = argv.indexOf("--only");
  if (only !== -1) {
    const name = argv[only + 1];
    if (!CHECKS.includes(name)) {
      process.stderr.write(`${TAG} --only 需要四选一：${CHECKS.join(", ")}\n`);
      return 2;
    }
    selected = [name];
  }

  const results = selected.map(runCheck);
  const failed = results.filter((r) => !r.ok).map((r) => r.name);
  if (failed.length > 0) {
    process.stderr.write(`${TAG} FAILED CHECKS: ${failed.join(", ")}\n`);
    return 1;
  }
  process.stdout.write(`${TAG} SUMMARY ${results.length}/${results.length} passed\n`);
  return 0;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  process.exit(main());
}
