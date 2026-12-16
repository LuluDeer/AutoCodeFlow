#!/usr/bin/env node
/**
 * check-overrides-single-source.mjs —— DEP-09 守卫：npm `overrides` 单一事实源一致性。
 *
 * ## 为什么需要这道守卫
 *
 * 2026-12-15 分片 12 审计（docs/audit-live/2026-12-15/12-dependencies-supply-chain.md，
 * 台账 DEP-09）实测：8 个独立 npm 安装单元（无 workspace 提升，ARCH-20）的 `overrides`
 * 靠 8 处手抄维护，已出现分歧——`fast-uri` ^3.1.9 / ^3.1.8、`minimatch`
 * 11.0.10 / 11.0.4 / 11.0.1、`test-exclude` 嵌套键缺漏。同一个漏洞修复在不同单元
 * 落到不同版本，而 overrides 是无提升架构下唯一的跨单元覆盖机制。
 *
 * 本守卫把不变量钉成可机检判据：
 *
 *   ① **单一事实源**：`scripts/overrides.json` 是 8 份清单 overrides 的唯一事实源；
 *      清单 overrides 必须与源逐字深相等（单元未出现的键 = 该单元不覆盖该包）。
 *   ② **无隐蔽键**：清单里不得出现单一源未登记的 overrides 键；任何成员差异都必须
 *      显式落在 `overrides.json` 的 `overrides[unit]`，不得在清单侧手抄增删。
 *   ③ **源结构合法**：`units` 与 `overrides` 键集合一致；override 值只能是字符串
 *      或「键→字符串」的嵌套对象；`review_by` 非空。
 *
 * 纯静态读取 JSON，零依赖、不联网、不写盘（`--write` 除外），秒级。
 *
 * ## 用法
 *
 *   node scripts/check-overrides-single-source.mjs              # 正式校验（不一致 exit 1）
 *   node scripts/check-overrides-single-source.mjs --write      # 由单一源回写各清单 overrides 字段
 *   node scripts/check-overrides-single-source.mjs --selftest   # 真子进程夹具反证
 *   node scripts/check-overrides-single-source.mjs --root <dir> # 只给 selftest：把夹具当仓库根
 *
 * 退出码：全通过 0；任一判据违反 / 结构错误 1。
 *
 * ## 接线状态（round4 S4-3 边界说明）
 *
 * 本切片只交付守卫本体 + 单一源；根 `package.json` 的 npm script、
 * `scripts/guards-chain-steps.json` 链段、`.github/workflows/ci.yml` 的 step 由主会话
 * 统一合并（见 docs/audit-live/2026-12-15/round4-S4-3.md 的「CI 接线步骤」）。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  expectExit,
  makeFixtureRepo,
  reportCases,
  runGuard,
  REPO_ROOT,
} from './lib/guard-selftest.mjs';
import { isMainEntry } from './lib/script-entry.mjs';
import { printCoverageBanner } from './lib/agent-coverage.mjs';

// 覆盖计数：自检夹具注册助手 `subprocess` 的调用点数（含其定义行，口径由哨兵交叉核对）。
printCoverageBanner(import.meta.url, 'subprocess');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE_REL = path.join('scripts', 'overrides.json');

/** 解析源文件路径；`--root` 下源在 `<root>/scripts/overrides.json`。 */
function sourcePath(root) {
  return path.join(root, SOURCE_REL);
}

/** 深拷贝（override 只含字符串/普通对象，无循环）。 */
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * 加载并结构校验单一源。
 * @returns {{units: string[], overrides: Record<string, unknown>, structure: string[]}}
 */
function loadSource(root) {
  const structure = [];
  const file = sourcePath(root);
  if (!fs.existsSync(file)) {
    return { units: [], overrides: {}, structure: [`缺单一事实源文件：${SOURCE_REL}`] };
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return { units: [], overrides: {}, structure: [`${SOURCE_REL} 不是合法 JSON：${err.message}`] };
  }

  const units = Array.isArray(raw.units) ? raw.units.filter((u) => typeof u === 'string') : [];
  const overrides = raw.overrides && typeof raw.overrides === 'object' ? raw.overrides : {};

  const sourceKeys = Object.keys(overrides);
  if (units.length === 0) structure.push(`${SOURCE_REL} 的 units 为空`);
  if (sourceKeys.length !== units.length) {
    structure.push(`${SOURCE_REL}：units（${units.length}）与 overrides 键集合（${sourceKeys.length}）数量不一致`);
  }
  for (const unit of units) {
    if (!(unit in overrides)) structure.push(`${SOURCE_REL}：overrides 缺单元 ${unit}`);
  }
  for (const [unit, value] of Object.entries(overrides)) {
    if (!units.includes(unit)) structure.push(`${SOURCE_REL}：overrides 多出未登记单元 ${unit}`);
    if (typeof value === 'string') continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      structure.push(`${SOURCE_REL}：${unit} 的 overrides 值必须是字符串或嵌套对象`);
      continue;
    }
    for (const [k, nested] of Object.entries(value)) {
      if (typeof nested === 'string') continue;
      if (!nested || typeof nested !== 'object' || Array.isArray(nested)) {
        structure.push(`${SOURCE_REL}：${unit} → ${k} 的嵌套值必须是字符串或对象`);
        continue;
      }
      for (const [nk, v] of Object.entries(nested)) {
        if (typeof v !== 'string') {
          structure.push(`${SOURCE_REL}：${unit} → ${k} → ${nk} 必须是字符串`);
        }
      }
    }
  }
  if (!raw.review_by || typeof raw.review_by !== 'string') {
    structure.push(`${SOURCE_REL}：review_by 为空或非字符串`);
  }
  return { units, overrides, structure };
}

/** 读单元清单；读失败进 structure，不抛。 */
function readManifest(root, unit, structure) {
  const file = path.join(root, unit, 'package.json');
  if (!fs.existsSync(file)) {
    structure.push(`读不到 ${unit}/package.json`);
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    structure.push(`${unit}/package.json 不是合法 JSON：${err.message}`);
    return null;
  }
}

/**
 * 深比较两份 overrides。
 * @returns {{missing: string[], extra: string[], mismatch: string[]}}
 *   missing：有源无清单；extra：有清单无源；mismatch：同名但值不同。
 */
function diffOverrides(expected, actual) {
  const missing = [];
  const extra = [];
  const mismatch = [];

  for (const key of Object.keys(expected)) {
    if (!(key in actual)) {
      missing.push(key);
      continue;
    }
    if (JSON.stringify(expected[key]) !== JSON.stringify(actual[key])) {
      mismatch.push(`${key}（源 ${JSON.stringify(expected[key])} / 清单 ${JSON.stringify(actual[key])}）`);
    }
  }
  for (const key of Object.keys(actual)) {
    if (!(key in expected)) extra.push(key);
  }
  return { missing, extra, mismatch };
}

/** 正式校验；返回 failures / checks / structure。 */
export function check(root) {
  const { units, overrides, structure } = loadSource(root);
  const failures = [];
  const checks = [];

  for (const unit of units) {
    const manifest = readManifest(root, unit, structure);
    if (!manifest) continue;
    const expected = overrides[unit] || {};
    const actual = manifest.overrides && typeof manifest.overrides === 'object' ? manifest.overrides : {};
    const { missing, extra, mismatch } = diffOverrides(expected, actual);

    const problems = [...missing.map((k) => `缺 override ${k}`), ...extra.map((k) => `隐蔽未登记 override ${k}`), ...mismatch];
    if (problems.length > 0) {
      failures.push(`${unit}：${problems.join('；')}`);
    } else {
      checks.push(`${unit}: overrides 与单一事实源逐字一致（${Object.keys(expected).length} 键）`);
    }
  }

  return { failures, checks, structure };
}

/** 由单一源回写各清单 overrides 字段；其余字段与键序原样保留。 */
export function write(root) {
  const { units, overrides, structure } = loadSource(root);
  if (structure.length > 0) {
    throw new Error(`单一源结构错误，拒绝回写：\n  · ${structure.join('\n  · ')}`);
  }
  for (const unit of units) {
    const file = path.join(root, unit, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    manifest.overrides = clone(overrides[unit] || {});
    fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return units.length;
}

// ── 自检 ────────────────────────────────────────────────────────────────────

function argValue(argv, flag) {
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const at = argv.indexOf(flag);
  if (at >= 0 && at + 1 < argv.length) return argv[at + 1];
  return null;
}

/**
 * 造夹具：从真实单一源派生 8 份最小 package.json；`mutate` 可改某单元的 overrides
 * 用于反证。夹具内同时写入 `scripts/overrides.json` 副本，保证源与夹具清单同源。
 */
function fixtureFiles(mutate) {
  const real = loadSource(REPO_ROOT);
  const rawSource = JSON.parse(fs.readFileSync(sourcePath(REPO_ROOT), 'utf8'));
  const files = { [SOURCE_REL]: clone(rawSource) };
  for (const unit of real.units) {
    const manifest = { name: unit, version: '0.0.1', private: true, overrides: clone(real.overrides[unit] || {}) };
    mutate?.(unit, manifest);
    files[`${unit}/package.json`] = manifest;
  }
  return files;
}

export function selftest() {
  const cases = [];
  const subprocess = (name, files, expect) => {
    cases.push({
      name,
      fn: () => {
        const repo = makeFixtureRepo(files, { prefix: 'overrides-selftest-' });
        try {
          expectExit(runGuard(SELF, { args: ['--root', repo.dir] }), {
            ...expect,
            withinMs: 3000,
            label: name,
          });
        } finally {
          repo.cleanup();
        }
      },
    });
  };

  // 正例：夹具清单与源逐字一致 → exit 0，8 条 ✔ 全报。
  subprocess('① 与单一源一致的夹具应通过', fixtureFiles(), {
    code: 0,
    contains: [`${REAL_UNITS.length} 个安装单元`],
    absent: ['✘', '隐蔽未登记', '缺 override'],
  });

  // 反证 1：把 admin-api 的 minimatch 改成 ^9.9.9 → exit 1，点名 minimatch。
  subprocess(
    '② 清单 override 被改坏必须判红',
    fixtureFiles((unit, manifest) => {
      if (unit === 'apps/admin-api') manifest.overrides['minimatch'] = '^9.9.9';
    }),
    { code: 1, contains: ['minimatch', 'apps/admin-api'] },
  );

  // 反证 2：清单手抄一个源里没有的键 → exit 1，点名该隐蔽键。
  subprocess(
    '③ 清单出现源未登记的隐蔽键必须判红',
    fixtureFiles((unit, manifest) => {
      if (unit === 'packages/acf-cli') manifest.overrides['lodash'] = '1.0.0';
    }),
    { code: 1, contains: ['lodash', '隐蔽未登记'] },
  );

  // 反证 3：单一源文件整体缺失（结构错误）→ exit 1，不得按「0 个问题」静默通过。
  {
    const files = fixtureFiles();
    delete files[SOURCE_REL];
    subprocess('④ 单一源文件缺失必须判红', files, { code: 1, contains: ['缺单一事实源文件'] });
  }

  const failed = reportCases(cases, { title: 'check-overrides-single-source selftest' });
  if (failed > 0) process.exit(1);
}

// ── CLI ─────────────────────────────────────────────────────────────────────

const SELF = path.join(HERE, 'check-overrides-single-source.mjs');
const REAL = loadSource(REPO_ROOT);
const REAL_UNITS = REAL.units;

if (isMainEntry(import.meta.url, process.argv)) {
  if (process.argv.includes('--selftest')) {
    selftest();
  } else {
    const root = path.resolve(argValue(process.argv, '--root') ?? REPO_ROOT);
    const doWrite = process.argv.includes('--write');

    if (doWrite) {
      try {
        const count = write(root);
        console.log(`✔ 已由单一事实源回写 ${count} 个单元的 overrides 字段（${SOURCE_REL}）。`);
      } catch (err) {
        console.error(`✖ 回写失败：${err.message}`);
        process.exit(1);
      }
    }

    const { failures, checks, structure } = check(root);

    if (structure.length > 0) {
      console.error('');
      console.error('✖ overrides 单一源守卫结构错误（判据本身不可信）：');
      for (const e of structure) console.error(`  · ${e}`);
      console.error('');
      process.exit(1);
    }
    for (const c of checks) console.log(`  ✔ ${c}`);
    if (failures.length > 0) {
      console.error('');
      for (const f of failures) console.error(`  ✘ ${f}`);
      console.error(`\noverrides 单一源一致性失败（${failures.length} 项）。事实源：${SOURCE_REL}；依据见 docs/audit-live/2026-12-15/12-dependencies-supply-chain.md（DEP-09）。`);
      process.exit(1);
    }
    console.log(`\n${checks.length} 个安装单元 overrides 均与单一事实源逐字一致（DEP-09）。`);
  }
}
