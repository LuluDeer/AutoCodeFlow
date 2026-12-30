#!/usr/bin/env node
/**
 * scripts/merge-admin-api-coverage.mjs
 *
 * admin-api 覆盖率**分片合并门**（2026-12-31 CI 提速）。
 *
 * ## 为什么需要它
 *
 * 改造前 `admin-api-coverage` 是一个 develop push / schedule 上跑全量套件的单 job：
 * `npx jest --coverage --maxWorkers=2`，CI 实测中位 12.8 分钟、最长 19.9 分钟，是整轮
 * 墙钟的最长尾（比 admin-api-test 的 4 个分片加起来还长）。覆盖率门不能直接按片判定：
 * `coverageThreshold.global` 是**全局百分比**，单片只跑 1/4 用例 ⇒ 其余按 0% 进分母 ⇒
 * 每片必然低于阈值（与 admin-web 分片改造同因，见 merge-admin-web-coverage.mjs）。
 *
 * 现改为：4 片各自 `jest --shard=N/4 --coverage --coverageReporters=json
 * --coverageThreshold='{}'`（分片只产出 coverage-final.json，阈值临时置空）→
 * 本脚本用 Istanbul `CoverageMap` 合并 4 份 `coverage-final.json` 后，按**与 jest
 * 完全相同的口径**判全局阈值（`summary[key].pct < threshold` 即
 * `ERROR: Coverage for <key> (x%) does not meet global threshold (y%)`）。
 * 合并口径与全量单跑等价：同一语句任一片覆盖即算覆盖（并集）。
 *
 * ## 单一事实源
 *
 * 阈值在 `apps/admin-api/package.json` 的 `jest.coverageThreshold.global`
 * （`{ statements, branches, functions, lines }`）—— jest 全量单跑读的就是它，
 * 本脚本读同一份，杜绝「分片门与全量门各说各话」。改阈值只改这个 JSON。
 *
 * ## 判据（fail-closed）
 *
 * · 分片文件数 ≠ `--expect`（默认 4）⇒ exit 1（少一片就是结构红，绝不「有几份算几份」）；
 * · 任一分片 JSON 不可解析 / 空覆盖率（`{}`）⇒ exit 1（分片没跑起来 ≠ 覆盖率 100%）；
 * · 合并后 `total === 0` ⇒ exit 1（0/0 的 `pct: "Unknown"` 不是绿）；
 * · 阈值源缺失 / 非 JSON / 缺某项数值阈值 ⇒ exit 1（阈值读不出来不是「没有阈值」）；
 * · `pct < threshold` ⇒ exit 1，逐项打印与 jest 同款的 ERROR 行。
 *
 * ## 用法
 *
 *   node scripts/merge-admin-api-coverage.mjs --dir apps/admin-api/coverage-shards --expect 4
 *   node scripts/merge-admin-api-coverage.mjs --selftest
 *
 * 依赖：`istanbul-lib-coverage`（`apps/admin-api/package.json` 依赖树里已有，不新增 npm 包）。
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expectExit, isMainEntry, reportCases, runGuard } from "./lib/guard-selftest.mjs";

const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), "..");
export const DEFAULT_DIR = "apps/admin-api/coverage-shards";
export const DEFAULT_PACKAGE = "apps/admin-api/package.json";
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

/** 从 admin-api 的依赖树里解析 istanbul 覆盖率库（不新增 npm 包）。 */
export function loadCoverageLib(root = ROOT) {
  const pkgPath = join(root, "apps/admin-api/package.json");
  const require = createRequire(pkgPath);
  let mod = null;
  try {
    mod = require("istanbul-lib-coverage");
  } catch {
    /* 顶层解析不到时走显式路径（npm 把它嵌在别人的 node_modules 下） */
  }
  if (!mod) {
    const nested = join(root, "apps/admin-api/node_modules/istanbul-lib-coverage/package.json");
    if (existsSync(nested)) mod = createRequire(nested)("istanbul-lib-coverage");
  }
  if (!mod) throw new Error("解析不到 istanbul-lib-coverage —— apps/admin-api 依赖未安装？");
  if (typeof mod.createCoverageMap !== "function") {
    throw new Error("istanbul-lib-coverage 没有导出 createCoverageMap");
  }
  return mod;
}

/** 读阈值单一事实源：`apps/admin-api/package.json` → `jest.coverageThreshold.global`。 */
export function readThresholds(packagePath) {
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(packagePath, "utf8"));
  } catch (err) {
    return { error: `阈值源不是合法 JSON：${packagePath}（${err.message}）` };
  }
  const global = pkg?.jest?.coverageThreshold?.global;
  if (!global || typeof global !== "object" || Array.isArray(global)) {
    return { error: `阈值源缺 jest.coverageThreshold.global：${packagePath}` };
  }
  return { thresholds: global };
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

/** 与 jest `coverageThreshold` 同口径：正阈值要求 pct ≥ threshold；无有效 pct 也判红。 */
export function thresholdViolations(summary, thresholds) {
  const errors = [];
  for (const key of THRESHOLD_KEYS) {
    const threshold = thresholds?.[key];
    if (!Number.isFinite(threshold)) {
      errors.push(`阈值源缺少数值项 ${key}（当前：${JSON.stringify(threshold)}）`);
      continue;
    }
    const pct = summary?.[key]?.pct;
    if (typeof pct !== "number") {
      errors.push(`ERROR: Coverage for ${key} 没有有效百分比（pct=${JSON.stringify(pct)}）—— 0/0 不是达标`);
      continue;
    }
    if (pct < threshold) {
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
  const packagePath = resolve(process.cwd(), argValue(argv, "--package", DEFAULT_PACKAGE));
  const expectRaw = argValue(argv, "--expect", "4");
  const expect = Number.parseInt(expectRaw, 10);
  if (!Number.isInteger(expect) || expect <= 0) {
    console.error(`✘ --expect 必须是正整数（收到 ${JSON.stringify(expectRaw)}）`);
    return 2;
  }
  if (!existsSync(packagePath)) {
    console.error(`✘ 阈值源不存在：${packagePath}`);
    return 1;
  }
  const { thresholds, error } = readThresholds(packagePath);
  if (error) {
    console.error(`✘ ${error}`);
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

  const lib = loadCoverageLib();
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
  console.log("✔ 分片合并覆盖率全部达到全局阈值（与 jest.coverageThreshold.global 同源阈值）");
  return 0;
}

// ── 自检：合成 coverage-final.json，反证「少片 / 空片 / 阈值不足 / 畸形 JSON / 阈值源坏」 ──
function fc(file, statements = [1]) {
  const statementMap = {};
  const s = {};
  statements.forEach((count, i) => {
    statementMap[i] = { start: { line: i + 1, column: 0 }, end: { line: i + 1, column: 1 } };
    s[i] = count;
  });
  return { path: file, statementMap, fnMap: {}, branchMap: {}, s, f: {}, b: {} };
}

function writeShard(dir, name, data) {
  const shard = join(dir, name);
  mkdirSync(shard, { recursive: true });
  writeFileSync(join(shard, "coverage-final.json"), typeof data === "string" ? data : JSON.stringify(data, null, 2));
}

const OK_THRESHOLDS = { statements: 50, branches: 50, functions: 50, lines: 50 };

function writePkg(dir, thresholds = OK_THRESHOLDS) {
  const pkg = thresholds === null ? { name: "fixture", jest: {} } : { name: "fixture", jest: { coverageThreshold: { global: thresholds } } };
  const p = join(dir, "package.json");
  writeFileSync(p, JSON.stringify(pkg, null, 2));
  return p;
}

export function selftest() {
  const cases = [];
  const run = (name, fixture, expect, extraArgs = []) => {
    cases.push({
      name,
      fn: () => {
        const dir = mkdtempSync(join(tmpdir(), "merge-api-coverage-selftest-"));
        try {
          const pkgPath = fixture(dir);
          const args = ["--dir", join(dir, "shards"), "--expect", "4", "--package", pkgPath, ...extraArgs];
          expectExit(runGuard(SELF, { args }), {
            ...expect,
            withinMs: 8000,
            label: name,
          });
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    });
  };
  const fourCleanShards = (dir) => {
    for (let i = 1; i <= 4; i += 1) {
      writeShard(join(dir, "shards"), `shard-${i}`, { [`/src/f${i}.ts`]: fc(`/src/f${i}.ts`, [1, 1]) });
    }
    return writePkg(dir);
  };

  // ① 4 片、互不重叠、全覆盖 → 绿
  run(
    "① 4 片互不重叠且全覆盖 → 绿",
    fourCleanShards,
    { code: 0, contains: ["覆盖率分片合并：4 份", "✔ 分片合并覆盖率全部达到全局阈值"] },
  );

  // ② 同一语句被 1 片覆盖、另 3 片未覆盖 → 并集口径应算「已覆盖」（与全量单跑等价）
  run(
    "② 跨片并集：任一片覆盖即算覆盖",
    (dir) => {
      writeShard(join(dir, "shards"), "shard-1", { "/src/a.ts": fc("/src/a.ts", [1, 1, 1, 0]) });
      for (let i = 2; i <= 4; i += 1) {
        writeShard(join(dir, "shards"), `shard-${i}`, { "/src/a.ts": fc("/src/a.ts", [0, 0, 0, i === 4 ? 1 : 0]) });
      }
      return writePkg(dir);
    },
    { code: 0, contains: ["100%  (4/4)", "✔ 分片合并覆盖率全部达到全局阈值"] },
  );

  // ③ 少一片 → 结构红（绝不按「有几份算几份」）
  run(
    "③ 只有 3 份分片 → 结构红",
    (dir) => {
      for (let i = 1; i <= 3; i += 1) {
        writeShard(join(dir, "shards"), `shard-${i}`, { [`/src/f${i}.ts`]: fc(`/src/f${i}.ts`, [1]) });
      }
      return writePkg(dir);
    },
    { code: 1, contains: ["找到 3 份", "期望 4 份", "结构红"] },
  );

  // ④ 覆盖率不足 → 逐项打印与 jest 同款的 ERROR
  run(
    "④ 0% 覆盖 → 阈值红并点名 statements",
    (dir) => {
      for (let i = 1; i <= 4; i += 1) {
        writeShard(join(dir, "shards"), `shard-${i}`, { [`/src/f${i}.ts`]: fc(`/src/f${i}.ts`, [0]) });
      }
      return writePkg(dir);
    },
    { code: 1, contains: ["does not meet global threshold", "Coverage for statements (0%)"] },
  );

  // ⑤ 畸形 JSON → 红
  run(
    "⑤ 分片 JSON 畸形 → 红",
    (dir) => {
      writeShard(join(dir, "shards"), "shard-1", "{not json");
      for (let i = 2; i <= 4; i += 1) {
        writeShard(join(dir, "shards"), `shard-${i}`, { [`/src/f${i}.ts`]: fc(`/src/f${i}.ts`, [1]) });
      }
      return writePkg(dir);
    },
    { code: 1, contains: ["不是合法 JSON"] },
  );

  // ⑥ 空分片（{}）→ 红（0/0 不等于 100%）
  run(
    "⑥ 某片产出空覆盖率 {} → 红",
    (dir) => {
      writeShard(join(dir, "shards"), "shard-1", {});
      for (let i = 2; i <= 4; i += 1) {
        writeShard(join(dir, "shards"), `shard-${i}`, { [`/src/f${i}.ts`]: fc(`/src/f${i}.ts`, [1]) });
      }
      return writePkg(dir);
    },
    { code: 1, contains: ["空覆盖率", "分片没跑起来"] },
  );

  // ⑦ 阈值源没有 jest.coverageThreshold.global → 结构红（读不出来不是「没有阈值」）
  run("⑦ package.json 缺 jest.coverageThreshold.global → 结构红", (dir) => {
    for (let i = 1; i <= 4; i += 1) {
      writeShard(join(dir, "shards"), `shard-${i}`, { [`/src/f${i}.ts`]: fc(`/src/f${i}.ts`, [1]) });
    }
    return writePkg(dir, null);
  }, { code: 1, contains: ["缺 jest.coverageThreshold.global"] });

  // ⑧ 阈值缺项 → 红（不是「缺的项就不判」）
  run(
    "⑧ 阈值缺 lines 项 → 红并点名 lines",
    (dir) => {
      for (let i = 1; i <= 4; i += 1) {
        writeShard(join(dir, "shards"), `shard-${i}`, { [`/src/f${i}.ts`]: fc(`/src/f${i}.ts`, [1]) });
      }
      return writePkg(dir, { statements: 50, branches: 50, functions: 50 });
    },
    { code: 1, contains: ["缺少数值项 lines", "未达阈值"] },
  );

  const failed = reportCases(cases, { title: "merge-admin-api-coverage selftest" });
  return failed === 0 ? 0 : 1;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv.includes("--selftest")) process.exit(selftest());
  process.exit(runMerge(argv));
}
