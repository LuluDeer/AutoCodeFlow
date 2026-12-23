#!/usr/bin/env node
/**
 * scripts/merge-admin-web-coverage.mjs
 *
 * admin-web 覆盖率**分片合并门**（2026-12-23 CI 提速）。
 *
 * ## 为什么需要它
 *
 * 改造前 `admin-web-coverage` 是一个 develop push 上跑全量的 16 分钟单 job，是整轮
 * CI 墙钟的最长单项（实测 run 51229782669：981s）。分片本身在 PR 侧已用
 * `vitest --shard=N/4` 验证过（936-949 行注释：4×109 文件、3522 例零重复），
 * 但覆盖率不能直接按片判定：`coverage.thresholds` 是**全局百分比**，单片只 import
 * 1/4 文件、其余按 0% 进分母 ⇒ 每片必然低于阈值（ci.yml 旧注释实测 50.16% vs 72%）。
 *
 * 本脚本把 4 片各自产出的 `coverage-final.json` 用 Istanbul `CoverageMap` 合并，
 * 再按**与 vitest 完全相同的口径**判全局阈值（`summary.data[key].pct < threshold`，
 * 见 vitest `checkThresholds` 实现）。合并后的计数与全量单跑等价（同一文件被多片
 * 覆盖时取并集：任一片覆盖即算覆盖）。
 *
 * ## 单一事实源
 *
 * 阈值在 `apps/admin-web/coverage-thresholds.json`：`vite.config.ts` 与
 * 本脚本读同一份，杜绝「分片门与全量门各说各话」。改阈值只改这一个 JSON。
 *
 * ## 判据（fail-closed）
 *
 * · 分片文件数 ≠ `--expect`（默认 4）⇒ exit 1（少一片就是结构红，绝不「有几份算几份」）；
 * · 任一分片 JSON 不可解析 / 空覆盖率（`{}`）⇒ exit 1（分片没跑起来 ≠ 覆盖率 100%）；
 * · 合并后 `total === 0` ⇒ exit 1（0/0 的 `pct: "Unknown"` 不是绿）；
 * · `pct < threshold` ⇒ exit 1，逐项打印与 vitest 同款的
 *   `ERROR: Coverage for <key> (x%) does not meet global threshold (y%)`。
 *
 * ## 用法
 *
 *   node scripts/merge-admin-web-coverage.mjs --dir apps/admin-web/coverage-shards --expect 4
 *   node scripts/merge-admin-web-coverage.mjs --selftest
 *
 * 依赖：`@vitest/istanbul-lib-coverage`（`@vitest/coverage-v8` 的传递依赖，
 * 由 `apps/admin-web/package.json` 锁定，不新增 npm 包）。
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fileURLToPath } from "node:url";

import { expectExit, isMainEntry, reportCases, runGuard } from "./lib/guard-selftest.mjs";

const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), "..");
export const DEFAULT_DIR = "apps/admin-web/coverage-shards";
export const DEFAULT_THRESHOLDS = "apps/admin-web/coverage-thresholds.json";
export const THRESHOLD_KEYS = ["statements", "branches", "functions", "lines"];

/** 递归收集 `coverage-final.json`（按路径排序，保证结果确定性）。 */
export function findCoverageFiles(dir) {
  const out = [];
  const walk = (abs) => {
    for (const name of readdirSync(abs).sort()) {
      const p = join(abs, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name === "coverage-final.json") out.push(p);
    }
  };
  if (existsSync(dir)) walk(dir);
  return out.sort();
}

/** 从 admin-web 的依赖树里解析 istanbul 覆盖率库（不新增 npm 包）。 */
export async function loadCoverageLib(root = ROOT) {
  const pkgPath = join(root, "apps/admin-web/package.json");
  const require = createRequire(pkgPath);
  // 先按 admin-web 的顶层解析；npm 若因版本冲突把它嵌到 @vitest/coverage-v8
  // 的 node_modules 下，再从该包位置解析一次（两种布局都要能跑）。
  const candidates = ["@vitest/istanbul-lib-coverage"];
  try {
    const covPkg = require.resolve("@vitest/coverage-v8/package.json");
    candidates.push(covPkg);
  } catch {
    /* coverage-v8 未导出 package.json 时走下面的 dist 入口 */
  }
  let resolved = null;
  try {
    resolved = require.resolve(candidates[0]);
  } catch {
    /* fall through */
  }
  if (!resolved) {
    const covDir = join(root, "apps/admin-web/node_modules/@vitest/coverage-v8/package.json");
    if (existsSync(covDir)) {
      resolved = createRequire(covDir).resolve("@vitest/istanbul-lib-coverage");
    }
  }
  if (!resolved) {
    throw new Error("解析不到 @vitest/istanbul-lib-coverage —— apps/admin-web 依赖未安装？");
  }
  const mod = await import(pathToFileURL(resolved).href);
  if (typeof mod.createCoverageMap !== "function") {
    throw new Error("@vitest/istanbul-lib-coverage 没有导出 createCoverageMap");
  }
  return mod;
}

/**
 * 合并多份 coverage-final.json。
 * @returns {{fileCount:number, files:string[], summary:Record<string,{total:number,covered:number,pct:number|string}>}}
 */
export function mergeFiles(files, createCoverageMap) {
  const map = createCoverageMap();
  for (const file of files) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (err) {
      throw new Error(`${file} 不是合法 JSON：${err.message}`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
      throw new Error(`${file} 是空覆盖率（{}）—— 分片没跑起来不等于覆盖率 100%`);
    }
    map.merge(parsed);
  }
  const summary = map.getCoverageSummary().data;
  return { fileCount: map.files().length, files: map.files(), summary };
}

/** 与 vitest `checkThresholds` 同口径：正阈值要求 pct ≥ threshold。 */
export function thresholdViolations(summary, thresholds) {
  const errors = [];
  for (const key of THRESHOLD_KEYS) {
    const threshold = thresholds?.[key];
    if (!Number.isFinite(threshold)) {
      errors.push(`阈值文件缺少数值项 ${key}（当前：${JSON.stringify(threshold)}）`);
      continue;
    }
    const pct = summary?.[key]?.pct;
    if (typeof pct === "number" && pct < threshold) {
      errors.push(`ERROR: Coverage for ${key} (${pct}%) does not meet global threshold (${threshold}%)`);
    }
  }
  return errors;
}

function argValue(argv, name, fallback) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}

function runMerge(argv) {
  const dir = resolve(process.cwd(), argValue(argv, "--dir", DEFAULT_DIR));
  const thresholdsPath = resolve(process.cwd(), argValue(argv, "--thresholds", DEFAULT_THRESHOLDS));
  const expectRaw = argValue(argv, "--expect", "4");
  const expect = Number.parseInt(expectRaw, 10);
  if (!Number.isInteger(expect) || expect <= 0) {
    console.error(`✘ --expect 必须是正整数（收到 ${JSON.stringify(expectRaw)}）`);
    return 2;
  }
  if (!existsSync(thresholdsPath)) {
    console.error(`✘ 阈值文件不存在：${thresholdsPath}`);
    return 1;
  }
  let thresholds;
  try {
    thresholds = JSON.parse(readFileSync(thresholdsPath, "utf8"));
  } catch (err) {
    console.error(`✘ 阈值文件不是合法 JSON：${thresholdsPath}（${err.message}）`);
    return 1;
  }

  const files = findCoverageFiles(dir);
  if (files.length !== expect) {
    console.error(
      `✘ 覆盖率分片数不符：找到 ${files.length} 份 coverage-final.json，期望 ${expect} 份` +
        `（目录 ${dir}）—— 少片/漏传一律结构红，不按「有几份算几份」放行`,
    );
    return 1;
  }

  return (async () => {
    const lib = await loadCoverageLib();
    let merged;
    try {
      merged = mergeFiles(files, lib.createCoverageMap);
    } catch (err) {
      console.error(`✘ ${err.message}`);
      return 1;
    }
    if (merged.fileCount === 0 || merged.summary.statements.total === 0) {
      console.error("✘ 合并后没有任何覆盖率数据（total=0）—— 0/0 不是绿");
      return 1;
    }
    console.log(`覆盖率分片合并：${files.length} 份 → ${merged.fileCount} 个文件`);
    for (const key of THRESHOLD_KEYS) {
      const s = merged.summary[key];
      console.log(`  ${key.padEnd(10)} ${String(s.pct).padStart(6)}%  (${s.covered}/${s.total})`);
    }
    const errors = thresholdViolations(merged.summary, thresholds);
    if (errors.length > 0) {
      for (const e of errors) console.error(e);
      console.error(`✘ 分片合并覆盖率未达阈值（阈值：${JSON.stringify(thresholds)}）`);
      return 1;
    }
    console.log("✔ 分片合并覆盖率全部达到全局阈值（与 vite.config.ts 同源阈值）");
    return 0;
  })();
}

// ── 自检：合成 coverage-final.json，反证「少片 / 空片 / 阈值不足 / 畸形 JSON」 ──
function fc(file, statements = [1]) {
  const statementMap = {};
  const s = {};
  statements.forEach((count, i) => {
    statementMap[i] = { start: { line: i + 1, column: 0 }, end: { line: i + 1, column: 1 } };
    s[i] = count;
  });
  return {
    path: file,
    statementMap,
    fnMap: {},
    branchMap: {},
    s,
    f: {},
    b: {},
  };
}

function writeShard(dir, name, data) {
  const shard = join(dir, name);
  mkdirSync(shard, { recursive: true });
  writeFileSync(join(shard, "coverage-final.json"), typeof data === "string" ? data : JSON.stringify(data, null, 2));
}

export function selftest() {
  const cases = [];
  const run = (name, fixture, expect) => {
    cases.push({
      name,
      fn: () => {
        const dir = mkdtempSync(join(tmpdir(), "merge-coverage-selftest-"));
        try {
          fixture(dir);
          expectExit(runGuard(SELF, { args: ["--dir", dir, "--expect", "4"] }), {
            ...expect,
            withinMs: 5000,
            label: name,
          });
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    });
  };

  // ① 4 片、互不重叠、全覆盖 → 绿
  run(
    "① 4 片互不重叠且全覆盖 → 绿",
    (dir) => {
      for (let i = 1; i <= 4; i += 1) writeShard(dir, `shard-${i}`, { [`/src/f${i}.ts`]: fc(`/src/f${i}.ts`, [1, 1]) });
    },
    { code: 0, contains: ["覆盖率分片合并：4 份", "✔ 分片合并覆盖率全部达到全局阈值"] },
  );

  // ② 同一语句被 1 片覆盖、另 3 片未覆盖 → 并集口径应算「已覆盖」（与全量单跑等价）
  run(
    "② 跨片并集：任一片覆盖即算覆盖",
    (dir) => {
      writeShard(dir, "shard-1", { "/src/a.ts": fc("/src/a.ts", [1, 1, 1, 0]) });
      writeShard(dir, "shard-2", { "/src/a.ts": fc("/src/a.ts", [0, 0, 0, 1]) });
      writeShard(dir, "shard-3", { "/src/a.ts": fc("/src/a.ts", [0, 0, 0, 0]) });
      writeShard(dir, "shard-4", { "/src/a.ts": fc("/src/a.ts", [0, 0, 0, 0]) });
    },
    { code: 0, contains: ["100%  (4/4)", "✔ 分片合并覆盖率全部达到全局阈值"] },
  );

  // ③ 少一片 → 结构红（绝不按「有几份算几份」）
  run(
    "③ 只有 3 份分片 → 结构红",
    (dir) => {
      for (let i = 1; i <= 3; i += 1) writeShard(dir, `shard-${i}`, { [`/src/f${i}.ts`]: fc(`/src/f${i}.ts`, [1]) });
    },
    { code: 1, contains: ["找到 3 份", "期望 4 份", "结构红"] },
  );

  // ④ 覆盖率不足 → 逐项打印与 vitest 同款的 ERROR
  run(
    "④ 0% 覆盖 → 阈值红并点名 statements/lines",
    (dir) => {
      for (let i = 1; i <= 4; i += 1) writeShard(dir, `shard-${i}`, { [`/src/f${i}.ts`]: fc(`/src/f${i}.ts`, [0]) });
    },
    { code: 1, contains: ["does not meet global threshold", "Coverage for statements (0%)"] },
  );

  // ⑤ 畸形 JSON → 红
  run(
    "⑤ 分片 JSON 畸形 → 红",
    (dir) => {
      writeShard(dir, "shard-1", "{not json");
      for (let i = 2; i <= 4; i += 1) writeShard(dir, `shard-${i}`, { [`/src/f${i}.ts`]: fc(`/src/f${i}.ts`, [1]) });
    },
    { code: 1, contains: ["不是合法 JSON"] },
  );

  // ⑥ 空分片（{}）→ 红（0/0 不等于 100%）
  run(
    "⑥ 某片产出空覆盖率 {} → 红",
    (dir) => {
      writeShard(dir, "shard-1", {});
      for (let i = 2; i <= 4; i += 1) writeShard(dir, `shard-${i}`, { [`/src/f${i}.ts`]: fc(`/src/f${i}.ts`, [1]) });
    },
    { code: 1, contains: ["空覆盖率", "分片没跑起来"] },
  );

  const failed = reportCases(cases, { title: "merge-admin-web-coverage selftest" });
  return failed === 0 ? 0 : 1;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv.includes("--selftest")) process.exit(selftest());
  runMerge(argv).then((code) => process.exit(code), (err) => {
    console.error(`✘ 合并覆盖率失败：${err?.stack ?? err}`);
    process.exit(1);
  });
}
