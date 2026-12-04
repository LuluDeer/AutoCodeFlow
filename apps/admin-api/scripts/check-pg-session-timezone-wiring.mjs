#!/usr/bin/env node
/**
 * R14 · task-54（P2）—— **「钉会话时区」这条连接参数本身的接线守卫**。
 *
 * ## 为什么需要它（R12 的 P2 修复只有一条命脉，而这条命脉无人守）
 *
 * R12 · task-47 修的是「naive `timestamp` 列上两种写入口径（`DEFAULT now()` 的
 * 会话墙钟 vs pg 驱动 `Date` 参数的进程墙钟）相差整个时区偏移」。修法**不是**
 * 逐点改 30+ 处写入，而是**一个连接参数**：把 PG 会话时区钉成进程时区
 * （`common/utils/pg-session-timezone.util.ts` 的 `buildPgSessionTimezoneOption()`）。
 *
 * 于是整条修复的存活条件只有一个：**每一个生产路径的 DataSource 都把这条参数接上**。
 * 而这是**完全静默**的失败面——
 *   · 有人删掉 `extra: { options: buildPgSessionTimezoneOption() }` ⇒ 所有单测/类型/
 *     既有 e2e 都不红（UTC 的 CI 机器上缺陷**恒不显形**，见 util 头注）；
 *   · 新加一个 DataSource（新脚本 / 新模块）忘了接 ⇒ 同上，没有任何判据看得见。
 *
 * R13 给「桶计算」加了守卫（`metrics-bucket-timezone-contract.e2e-spec.ts` 一类），
 * 但那只守**读**侧的口径；**写**侧的口径（这条连接参数）仍然裸奔。本守卫补这一格。
 *
 * ## 判据（全仓测绘 + 生产路径强约束 + 显式豁免）
 *
 * ① **创建点全仓测绘**：扫描 `apps/ packages/ scripts/ examples/` 下所有
 *    `.ts/.js/.mjs/.cjs/.mts/.cts`，找 `new DataSource(` 与
 *    `TypeOrmModule.forRoot(` / `forRootAsync(`（**先剥注释、再排除字符串字面量里的
 *    命中**——注释/夹具源码里提到不算）。每个创建点按路径分类：
 *      · **生产路径** = `apps/<app>/src/**` 且不在 `__tests__/`、不是 `*.spec.ts` /
 *        `*.e2e-spec.ts`（即会真正建立连接、写生产表的池）；
 *      · 其余（test/ 夹具、脚本、其它）必须**显式豁免**并写理由（见 ③）。
 * ② **生产创建点必须接线**：创建调用的实参文本里必须出现
 *      · util 的导出函数之一（`buildPgSessionTimezoneOption(` /
 *        `composePgSessionTimezoneOption(` / `pgSessionTimezoneOptions(`），或
 *      · **委托给唯一 builder** `buildTypeOrmDataSourceOptions(`——而该 builder 的
 *        定义体必须自己调用 `buildPgSessionTimezoneOption()`（见 ④ 的 builder 锚点）。
 *    这一条同时抓住两种事故：**接线被删**（同一文件里 util 调用消失 ⇒ 红）与
 *    **新加 DataSource 忘了接**（未登记 ⇒ 红）。
 * ③ **豁免必须可证**：`pg-session-timezone-wiring-exemptions.json` 里每条
 *    `{ file, kind, reason }`，`reason` ≥ 12 字符；豁免文件必须**真实存在且仍有
 *    创建点**（否则是腐烂豁免，红）；**生产路径不允许豁免**（红）。
 * ④ **锚点与结构红线**（判据瞎了 = 红，绝不静默绿）：
 *    · util 文件必须存在且导出 `buildPgSessionTimezoneOption`；
 *    · `configuration.ts` 的 `buildTypeOrmDataSourceOptions` 必须仍被定义，且
 *      `extra` 里仍有 `options: buildPgSessionTimezoneOption(`；
 *    · 全仓创建点总数 < 10 或生产创建点 < 2 ⇒ 结构红（扫描面塌了）。
 *
 * ## 用法
 *
 *   node apps/admin-api/scripts/check-pg-session-timezone-wiring.mjs
 *   node apps/admin-api/scripts/check-pg-session-timezone-wiring.mjs --selftest
 *   node apps/admin-api/scripts/check-pg-session-timezone-wiring.mjs --root <dir>  # 夹具树
 *   node apps/admin-api/scripts/check-pg-session-timezone-wiring.mjs --json
 *
 * ## 已知边界（如实登记）
 *
 * · 判据是**文本级**（创建调用实参里出现 util 函数名），不是数据流分析：把接线
 *   挪到运行时拼接的中间变量、或把 util 调用包进一个恒不执行的 `if (false)`，
 *   本守卫看不见。后者在本仓没有先例，且 util 调用本身无副作用。
 * · 只认 `new DataSource(` / `TypeOrmModule.forRoot(Async)?(` 两种形态；`typeorm`
 *   的 `createConnection`（0.2 API）与第三方 `pg.Pool` 直连不在扫描面（本仓实测 0 处）。
 * · 委托判据认「实参里出现 `buildTypeOrmDataSourceOptions(`」；builder 自身被掏空
 *   由判据 ④ 的 builder 锚点守。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainEntry } from "../../../scripts/lib/script-entry.mjs";
import {
  stripComments,
  stripStringsKeepComments,
} from "../../../scripts/lib/strip-comments.mjs";
import { makeFixtureRepo, runGuard } from "../../../scripts/lib/guard-selftest.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const SELF = fileURLToPath(import.meta.url);
/** 本守卫自身（相对仓库根）。它把 selftest 夹具写成字符串字面量，不是创建点。 */
const SELF_REL = path.relative(REPO_ROOT, SELF).split(path.sep).join("/");

/** util 的**生产入口**（唯一事实源；删掉/改名 ⇒ 判据瞎了 ⇒ 红）。 */
export const UTIL_REL = "apps/admin-api/src/common/utils/pg-session-timezone.util.ts";
export const UTIL_EXPORT_REQUIRED = "export function buildPgSessionTimezoneOption";

/** 唯一 builder：Nest 池与 bootstrap 迁移池都经它拿 options。 */
export const BUILDER_REL = "apps/admin-api/src/config/configuration.ts";
export const BUILDER_DEF_REQUIRED = "export const buildTypeOrmDataSourceOptions";
/** builder 里必须仍在的那一行（删接线 = 这条消失）。 */
export const BUILDER_WIRING_RE = /options\s*:\s*buildPgSessionTimezoneOption\s*\(/;

/** 接线函数族（任一出现在创建调用的实参文本里即算「直接接线」）。 */
export const WIRING_EXPORTS = [
  "buildPgSessionTimezoneOption",
  "composePgSessionTimezoneOption",
  "pgSessionTimezoneOptions",
];

/** 委托锚点：出现即视为「经唯一 builder 接线」，builder 自身由 ④ 判。 */
export const DELEGATE_RE = /\bbuildTypeOrmDataSourceOptions\s*\(/;

/** 创建点形态（先剥注释/字符串，再匹配）。 */
export const CREATION_PATTERNS = [
  /\bnew\s+DataSource\s*\(/g,
  /\bTypeOrmModule\s*\.\s*forRoot(?:Async)?\s*\(/g,
];

/** 豁免文件（相对仓库根）。 */
export const EXEMPTIONS_REL =
  "apps/admin-api/scripts/pg-session-timezone-wiring-exemptions.json";

/** 豁免理由下限（与全仓 `ALLOW:` 口径一致：光秃秃的豁免不算）。 */
export const MIN_REASON_LENGTH = 12;

/** 扫描面下界（防「目录改名 ⇒ 零命中 ⇒ 全绿」）。 */
export const MIN_CREATION_POINTS = 10;
export const MIN_PRODUCTION_POINTS = 2;

const SCAN_DIRS = ["apps", "packages", "scripts", "examples"];
const CODE_EXT = /\.(?:ts|mts|cts|js|mjs|cjs)$/;
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".codegraph",
  "dist",
  "build",
  "coverage",
  ".next",
  "out",
  "__pycache__",
  ".venv",
]);
const TEST_PATH_RE = /(?:^|\/)(?:__tests__|test)\/|\.(?:spec|e2e-spec|test)\./;

/**
 * 把**注释 / 字符串 / 模板串 / 正则字面量**的内容抹成空格（等长，换行保留）。
 *
 * ## R16 · task-62：撤掉私有扫描器，改用共用件组合
 *
 * R14 这里曾有一份 70 行的私有 `maskSource`：当时 `scripts/lib/strip-comments.mjs`
 * 不识别正则字面量，`data-source.ts` 的 `matchAll(/"([^"]+)"/g)` 会把字符串状态
 * 带错位，**把真实的接线一并抹掉**（假红）。R15 · task-57 已修好共用件；本守卫
 * 不再保留第二份「口径可能漂移」的拷贝。
 *
 * 组合语义：`stripComments` 先剥注释（保留字符串/正则原样），
 * `stripStringsKeepComments` 再抹字符串/正则（注释已变成空格）——两者都是等长
 * 替换、换行保留。与旧私有实现相比的字节差异有且只有两类：① 字符串两侧的引号
 * 也抹成空格（旧实现保留引号）；② 正则字面量整体抹空（旧实现只抹内部、保留 `/`
 * 定界符，且 `return`/`case` 后的正则起点判定更弱）。判据只找 `fn(` 记号，
 * 两类差异都不影响：字符串内部两种实现都抹空，`"buildPgSessionTimezoneOption("`
 * 都不可能成为接线；正则定界符不是标识符。全仓实测 24/24 创建点的接线结论与
 * 旧实现一致。
 */
export function maskSource(src) {
  return stripStringsKeepComments(stripComments(src));
}

/** 递归列代码文件（相对 root 的 posix 风格路径）。 */
export function listCodeFiles(root) {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(path.join(dir, entry.name));
      } else if (CODE_EXT.test(entry.name)) {
        out.push(path.relative(root, path.join(dir, entry.name)).split(path.sep).join("/"));
      }
    }
  };
  for (const dir of SCAN_DIRS) walk(path.join(root, dir));
  return out;
}

/** 生产路径 = apps/<app>/src/** 且不是测试夹具。 */
export function isProductionPath(rel) {
  if (!/^apps\/[^/]+\/src\//.test(rel)) return false;
  return !TEST_PATH_RE.test(rel);
}

/**
 * 从 `openIdx`（指向 `(`）起做**平衡括号**提取，返回实参文本。
 * 跳过字符串/模板字符串字面量（SQL 里的括号不会打断深度计数）。
 */
export function extractCallArgs(code, openIdx) {
  let depth = 0;
  let i = openIdx;
  const n = code.length;
  while (i < n) {
    const ch = code[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i += 1;
      while (i < n) {
        if (code[i] === "\\") {
          i += 2;
          continue;
        }
        if (code[i] === quote) break;
        i += 1;
      }
      i += 1;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return code.slice(openIdx + 1, i);
    }
    i += 1;
  }
  return code.slice(openIdx + 1);
}

/**
 * 定位创建点：返回 `{ rel, line, kind, args }`。
 * **先剥注释**（`// ... new DataSource(` 这类说明不算）；**排除本守卫自身**
 * （它把 selftest 夹具写成字符串字面量，`new DataSource(` 是夹具数据不是创建点）。
 */
export function collectCreationPoints(root) {
  const points = [];
  for (const rel of listCodeFiles(root)) {
    if (rel === SELF_REL) continue;
    let raw;
    try {
      raw = fs.readFileSync(path.join(root, rel), "utf8");
    } catch {
      continue;
    }
    const code = maskSource(raw);
    for (const pattern of CREATION_PATTERNS) {
      const re = new RegExp(pattern.source, pattern.flags);
      let m;
      while ((m = re.exec(code)) !== null) {
        const openIdx = code.indexOf("(", m.index);
        if (openIdx < 0) continue;
        points.push({
          rel,
          line: code.slice(0, m.index).split("\n").length,
          kind: /TypeOrmModule/.test(m[0]) ? "TypeOrmModule.forRoot" : "new DataSource",
          args: extractCallArgs(code, openIdx),
        });
      }
    }
  }
  return points;
}

/** 单点是否接线（直接 util 调用，或委托给唯一 builder）。 */
export function isWired(point, builderWired) {
  const direct = WIRING_EXPORTS.some((name) =>
    new RegExp(`\\b${name}\\s*\\(`).test(point.args),
  );
  if (direct) return { wired: true, via: "direct" };
  if (DELEGATE_RE.test(point.args) && builderWired) return { wired: true, via: "builder" };
  return { wired: false, via: null };
}

/** 读豁免表；结构坏了返回 `{ error }`。 */
export function loadExemptions(root) {
  const abs = path.join(root, EXEMPTIONS_REL);
  if (!fs.existsSync(abs)) {
    return { error: `豁免表缺失：${EXEMPTIONS_REL}（不许「零豁免」静默全绿，空表也要存在）` };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(abs, "utf8"));
  } catch (err) {
    return { error: `豁免表不是合法 JSON：${EXEMPTIONS_REL}（${err.message}）` };
  }
  const entries = Array.isArray(parsed) ? parsed : parsed?.exemptions;
  if (!Array.isArray(entries)) {
    return { error: `豁免表缺 exemptions 数组：${EXEMPTIONS_REL}` };
  }
  const errors = [];
  const byFile = new Map();
  for (const [index, entry] of entries.entries()) {
    if (!entry || typeof entry.file !== "string" || entry.file.trim() === "") {
      errors.push(`豁免表第 ${index + 1} 条缺 file`);
      continue;
    }
    const reason = typeof entry.reason === "string" ? entry.reason.trim() : "";
    if (reason.length < MIN_REASON_LENGTH) {
      errors.push(
        `豁免项 ${entry.file} 的理由过短（${reason.length} < ${MIN_REASON_LENGTH}）——` +
          `光秃秃的豁免不是豁免，写清「为什么这条创建点不需要钉会话时区」`,
      );
      continue;
    }
    if (byFile.has(entry.file)) {
      errors.push(`豁免项 ${entry.file} 重复登记`);
      continue;
    }
    byFile.set(entry.file, { ...entry, reason });
  }
  return { byFile, errors };
}

/**
 * 核心判据：返回 `{ errors, stats, points }`。纯读文件，无副作用。
 *
 * `options.requireProductionWiring` 仅供 `--selftest` 的**判据自身反证**使用：
 * selftest 把本文件复制成 mutant、把模块级常量改成 false，验证「漏接用例」确实
 * 是被这条判据判红的（而不是夹具别的地方碰巧红）。正常入口没有旗标能关它。
 */
export function check(root, options = {}) {
  const requireProductionWiring =
    options.requireProductionWiring ?? REQUIRE_PRODUCTION_WIRING;
  const errors = [];
  const points = collectCreationPoints(root);

  // ④-1 util 锚点
  const utilAbs = path.join(root, UTIL_REL);
  if (!fs.existsSync(utilAbs)) {
    errors.push(`[结构红] 会话时区 util 缺失：${UTIL_REL}——判据的唯一事实源没了`);
  } else if (!fs.readFileSync(utilAbs, "utf8").includes(UTIL_EXPORT_REQUIRED)) {
    errors.push(
      `[结构红] ${UTIL_REL} 不再导出 buildPgSessionTimezoneOption（生产入口被改名/删除）`,
    );
  }

  // ④-2 builder 锚点（删接线 → 这里红；app.module / main.ts 的委托因此失效）
  const builderAbs = path.join(root, BUILDER_REL);
  let builderWired = false;
  if (!fs.existsSync(builderAbs)) {
    errors.push(`[结构红] 唯一 builder 缺失：${BUILDER_REL}`);
  } else {
    const builderCode = maskSource(fs.readFileSync(builderAbs, "utf8"));
    if (!builderCode.includes(BUILDER_DEF_REQUIRED)) {
      errors.push(`[结构红] ${BUILDER_REL} 不再定义 buildTypeOrmDataSourceOptions`);
    }
    builderWired = BUILDER_WIRING_RE.test(builderCode);
    if (!builderWired) {
      errors.push(
        `${BUILDER_REL}: 唯一 builder 里没有 \`options: buildPgSessionTimezoneOption()\` ——` +
          `**钉会话时区的接线被删掉了**（所有经该 builder 的池都会退回未钉状态）`,
      );
    }
  }

  // ③ 豁免表
  const exemptions = loadExemptions(root);
  if (exemptions.error) {
    errors.push(`[结构红] ${exemptions.error}`);
  } else {
    errors.push(...exemptions.errors.map((e) => `[结构红] ${e}`));
  }
  const exemptByFile = exemptions.byFile ?? new Map();

  // ①② 逐点分类
  const pointsByFile = new Map();
  let productionCount = 0;
  let exemptCount = 0;
  for (const point of points) {
    if (!pointsByFile.has(point.rel)) pointsByFile.set(point.rel, []);
    pointsByFile.get(point.rel).push(point);
    if (!isProductionPath(point.rel)) continue;
    productionCount += 1;
    const verdict = isWired(point, builderWired);
    if (!verdict.wired && requireProductionWiring) {
      errors.push(
        `${point.rel}:${point.line}: **生产路径的 DataSource 未钉会话时区**（${point.kind}）——` +
          `实参里既没有 ${WIRING_EXPORTS.join(" / ")}(，也没有委托 buildTypeOrmDataSourceOptions(。` +
          `新加 DataSource 必须接线；若确属测试/脚本夹具，请改路径或登记豁免并写理由`,
      );
    }
  }

  for (const point of points) {
    if (isProductionPath(point.rel)) continue;
    if (exemptByFile.has(point.rel)) {
      exemptCount += 1;
      continue;
    }
    errors.push(
      `${point.rel}:${point.line}: 非生产路径的 DataSource 创建点**未登记豁免**（${point.kind}）——` +
        `在 ${EXEMPTIONS_REL} 里加一条 { file, kind, reason }，理由 ≥ ${MIN_REASON_LENGTH} 字符`,
    );
  }

  // ③-b 腐烂豁免：文件不存在，或不再有创建点 ⇒ 收回
  for (const [file, entry] of exemptByFile) {
    if (isProductionPath(file)) {
      errors.push(`[结构红] 生产路径不允许豁免：${file}（${entry.reason}）`);
      continue;
    }
    if (!fs.existsSync(path.join(root, file))) {
      errors.push(`[结构红] 豁免项指向不存在的文件（腐烂豁免，请删除）：${file}`);
      continue;
    }
    if (!pointsByFile.has(file)) {
      errors.push(`[结构红] 豁免项 ${file} 已没有 DataSource 创建点（腐烂豁免，请删除）`);
    }
  }

  // ④-3 扫描面下界
  if (points.length < MIN_CREATION_POINTS) {
    errors.push(
      `[结构红] 全仓只找到 ${points.length} 个 DataSource 创建点（下界 ${MIN_CREATION_POINTS}）——` +
        `扫描面塌了，判据瞎了`,
    );
  }
  if (productionCount < MIN_PRODUCTION_POINTS) {
    errors.push(
      `[结构红] 生产路径只找到 ${productionCount} 个创建点（下界 ${MIN_PRODUCTION_POINTS}）——生产扫描面塌了`,
    );
  }

  return {
    errors,
    stats: {
      creationPoints: points.length,
      productionPoints: productionCount,
      exemptPoints: exemptCount,
      exemptFiles: exemptByFile.size,
    },
    points,
  };
}

function printReport(result, { json } = {}) {
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.errors.length === 0) {
    console.log(
      `✓ 会话时区接线完整：${result.stats.creationPoints} 个 DataSource 创建点` +
        // 口径分开写：创建点是**点**数，豁免既有**点**数也有**文件**数（一个文件可能多个创建点）。
        // R20 复核 P2：早先只印「豁免 16 个文件」，与 24 个创建点混排，读起来像 3+16≠24。
        `（生产 ${result.stats.productionPoints} 点 / 豁免 ${result.stats.exemptPoints} 点，分布在 ${result.stats.exemptFiles} 个文件）`,
    );
    for (const point of result.points.filter((p) => isProductionPath(p.rel))) {
      console.log(`  · ${point.rel}:${point.line}  ${point.kind}`);
    }
  } else {
    for (const error of result.errors) console.error(`✗ ${error}`);
    console.error(`\n✗ 会话时区接线守卫失败：${result.errors.length} 处`);
  }
  return result.errors.length === 0 ? 0 : 1;
}

// ── selftest ────────────────────────────────────────────────────────────────

const UTIL_FIXTURE = [
  'export function composePgSessionTimezoneOption(existing?: string, tz?: string): string | undefined {',
  '  return existing ?? (tz ? "-c TimeZone=" + tz : undefined);',
  "}",
  "export function buildPgSessionTimezoneOption(existingOptions?: string): string | undefined {",
  '  return composePgSessionTimezoneOption(existingOptions, "UTC");',
  "}",
  "",
].join("\n");

const BUILDER_FIXTURE = [
  "export const buildTypeOrmDataSourceOptions = (config: { app: { nodeEnv: string } }): Record<string, unknown> => {",
  "  const common = {",
  '    type: "postgres",',
  "    extra: {",
  "      options: buildPgSessionTimezoneOption(),",
  "    },",
  "  };",
  "  return common;",
  "};",
  "",
].join("\n");

function baseFiles() {
  return {
    [UTIL_REL]: UTIL_FIXTURE,
    [BUILDER_REL]: BUILDER_FIXTURE,
    "apps/admin-api/src/data-source.ts": [
      'import { DataSource } from "typeorm";',
      'import { buildPgSessionTimezoneOption } from "./common/utils/pg-session-timezone.util";',
      "export const AppDataSource = new DataSource({",
      '  type: "postgres",',
      "  extra: { options: buildPgSessionTimezoneOption() },",
      "});",
      "",
    ].join("\n"),
    "apps/admin-api/src/app.module.ts": [
      "export const module = {",
      "  imports: [",
      '    TypeOrmModule.forRootAsync({ useFactory: () => buildTypeOrmDataSourceOptions({ app: { nodeEnv: "test" } }) }),',
      "  ],",
      "};",
      "",
    ].join("\n"),
    "apps/admin-api/src/main.ts": [
      "const bootstrapDs = new DataSource(",
      '  buildTypeOrmDataSourceOptions({ app: { nodeEnv: "test" } }),',
      ");",
      "",
    ].join("\n"),
    "apps/admin-api/test/fixture.e2e-spec.ts": [
      'const db = new DataSource({ type: "postgres" });',
      'const admin = new DataSource({ type: "postgres" });',
      "",
    ].join("\n"),
    "apps/admin-api/test/other.e2e-spec.ts": [
      'const db = new DataSource({ type: "postgres" });',
      "",
    ].join("\n"),
    "apps/admin-api/src/modules/demo/__tests__/demo.spec.ts": [
      'const ds = new DataSource({ type: "postgres" });',
      "",
    ].join("\n"),
    "apps/admin-api/src/modules/demo/__tests__/demo2.spec.ts": [
      'const ds = new DataSource({ type: "postgres" });',
      "",
    ].join("\n"),
    "scripts/other-ops.mjs": ['const ds = new DataSource({ type: "postgres" });', ""].join("\n"),
    "apps/admin-api/scripts/export-openapi.ts": [
      'const app = TypeOrmModule.forRoot({ type: "postgres", manualInitialization: true });',
      "",
    ].join("\n"),
    "scripts/ops.mjs": ['const ds = new DataSource({ type: "postgres" });', ""].join("\n"),
  };
}

function exemptionsFixture(extra = []) {
  return JSON.stringify(
    {
      exemptions: [
        {
          file: "apps/admin-api/test/fixture.e2e-spec.ts",
          kind: "test-fixture",
          reason: "真 PG e2e 夹具：独立 schema、自建池，不写生产表",
        },
        {
          file: "apps/admin-api/test/other.e2e-spec.ts",
          kind: "test-fixture",
          reason: "另一份真 PG e2e 夹具：独立 schema、不写生产表",
        },
        {
          file: "apps/admin-api/src/modules/demo/__tests__/demo.spec.ts",
          kind: "unit-fixture",
          reason: "离线单测夹具：只构建元数据，从不建立连接",
        },
        {
          file: "apps/admin-api/src/modules/demo/__tests__/demo2.spec.ts",
          kind: "unit-fixture",
          reason: "离线单测夹具：只构建元数据，从不建立连接",
        },
        {
          file: "apps/admin-api/scripts/export-openapi.ts",
          kind: "script-no-connect",
          reason: "OpenAPI 导出脚本：manualInitialization=true，从不建立真实连接",
        },
        {
          file: "scripts/ops.mjs",
          kind: "ops-script",
          reason: "运维对账脚本：只读 report，不写 naive timestamp 列",
        },
        {
          file: "scripts/other-ops.mjs",
          kind: "ops-script",
          reason: "另一份运维脚本：只读巡检，不写任何数据",
        },
        ...extra,
      ],
    },
    null,
    2,
  );
}

function runSelftest() {
  const failures = [];
  const caseRun = (name, fn) => {
    try {
      fn();
      console.log(`  ✔ ${name}`);
    } catch (error) {
      failures.push({ name, error });
      console.error(
        `  ✘ ${name}\n      ${String(error?.message ?? error).replace(/\n/g, "\n      ")}`,
      );
    }
  };
  const expect = (cond, message) => {
    if (!cond) throw new Error(message);
  };

  // 用例 1：合规夹具（生产直连 / 委托 builder / 豁免齐备）⇒ 0
  caseRun("基线夹具：生产直连 + 委托 builder + 夹具豁免 ⇒ 绿", () => {
    const repo = makeFixtureRepo({ ...baseFiles(), [EXEMPTIONS_REL]: exemptionsFixture() });
    try {
      const r = runGuard(SELF, { args: [`--root=${repo.dir}`] });
      expect(r.code === 0, `期望 exit 0，实际 ${r.code}\n${r.stderr}`);
      expect(/会话时区接线完整/.test(r.stdout), `输出缺少成功文案：${r.stdout}`);
      // 生产创建点 = data-source / app.module / main.ts 三处（都出现在报告里）
      expect(/data-source\.ts:\d+/.test(r.stdout), "报告缺 data-source.ts");
      expect(/app\.module\.ts:\d+/.test(r.stdout), "报告缺 app.module.ts");
      expect(/main\.ts:\d+/.test(r.stdout), "报告缺 main.ts");
    } finally {
      repo.cleanup();
    }
  });

  // 用例 2：漏接（新加一个生产 DataSource 没接线）⇒ 1，点名文件
  caseRun("漏接红：新加生产 DataSource 未接线 ⇒ exit 1 且点名", () => {
    const files = baseFiles();
    files["apps/admin-api/src/modules/new/new.repo.ts"] =
      'export const ds = new DataSource({ type: "postgres" });\n';
    const repo = makeFixtureRepo({ ...files, [EXEMPTIONS_REL]: exemptionsFixture() });
    try {
      const r = runGuard(SELF, { args: [`--root=${repo.dir}`] });
      expect(r.code === 1, `期望 exit 1，实际 ${r.code}\n${r.stdout}`);
      expect(
        /apps\/admin-api\/src\/modules\/new\/new\.repo\.ts:\d+.*未钉会话时区/.test(r.stderr),
        `未点名漏接文件：${r.stderr}`,
      );
    } finally {
      repo.cleanup();
    }
  });

  // 用例 3：删接线（builder 里那行消失）⇒ 1，点名 builder
  caseRun("删接线红：builder 的 options 接线被删 ⇒ exit 1 且点名 builder", () => {
    const files = baseFiles();
    files[BUILDER_REL] = BUILDER_FIXTURE.replace(
      "options: buildPgSessionTimezoneOption(),",
      "",
    );
    const repo = makeFixtureRepo({ ...files, [EXEMPTIONS_REL]: exemptionsFixture() });
    try {
      const r = runGuard(SELF, { args: [`--root=${repo.dir}`] });
      expect(r.code === 1, `期望 exit 1，实际 ${r.code}\n${r.stdout}`);
      expect(/configuration\.ts.*接线被删掉/.test(r.stderr), `未点名 builder：${r.stderr}`);
    } finally {
      repo.cleanup();
    }
  });

  // 用例 4：豁免项必须有理由（无理由 ⇒ 红）
  caseRun("豁免项无理由 ⇒ 红", () => {
    const repo = makeFixtureRepo({
      ...baseFiles(),
      [EXEMPTIONS_REL]: exemptionsFixture().replace(
        "真 PG e2e 夹具：独立 schema、自建池，不写生产表",
        "",
      ),
    });
    try {
      const r = runGuard(SELF, { args: [`--root=${repo.dir}`] });
      expect(r.code === 1, `期望 exit 1，实际 ${r.code}\n${r.stdout}`);
      expect(/理由过短/.test(r.stderr), `未点名理由过短：${r.stderr}`);
    } finally {
      repo.cleanup();
    }
  });

  // 用例 5：夹具豁免不误报（合法理由 ⇒ 绿）
  caseRun("夹具豁免不误报：合法 test/ 夹具 ⇒ 绿", () => {
    const repo = makeFixtureRepo({ ...baseFiles(), [EXEMPTIONS_REL]: exemptionsFixture() });
    try {
      const r = runGuard(SELF, { args: [`--root=${repo.dir}`] });
      expect(r.code === 0, `夹具被误报：${r.stderr}`);
      expect(!/fixture\.e2e-spec\.ts.*未登记/.test(r.stderr), "夹具被要求登记");
    } finally {
      repo.cleanup();
    }
  });

  // 用例 6：生产路径不允许豁免 ⇒ 红
  caseRun("生产路径不允许豁免 ⇒ 红", () => {
    const files = baseFiles();
    files["apps/admin-api/src/modules/other/repo.service.ts"] =
      'export const ds = new DataSource({ type: "postgres" });\n';
    const repo = makeFixtureRepo({
      ...files,
      [EXEMPTIONS_REL]: exemptionsFixture([
        {
          file: "apps/admin-api/src/modules/other/repo.service.ts",
          kind: "production",
          reason: "试图给生产路径开免检，必须被拒",
        },
      ]),
    });
    try {
      const r = runGuard(SELF, { args: [`--root=${repo.dir}`] });
      expect(r.code === 1, `期望 exit 1，实际 ${r.code}\n${r.stdout}`);
      expect(/生产路径不允许豁免/.test(r.stderr), `未拒生产豁免：${r.stderr}`);
    } finally {
      repo.cleanup();
    }
  });

  // 用例 7：反证——把判据②（生产必须接线）关掉，同一棵漏接树必须转绿
  caseRun("判据自身反证：关掉「生产必须接线」⇒ 漏接夹具转绿", () => {
    const files = baseFiles();
    files["apps/admin-api/src/modules/new/new.repo.ts"] =
      'export const ds = new DataSource({ type: "postgres" });\n';
    const repo = makeFixtureRepo({ ...files, [EXEMPTIONS_REL]: exemptionsFixture() });
    const mutant = path.join(HERE, `.mutant-timezone-${process.pid}-${Date.now()}.mjs`);
    try {
      const source = fs.readFileSync(SELF, "utf8");
      const marker = [
        "const REQUIRE_PRODUCTION_WIRING = true;",
        " // SELFTEST-MUTATION-ANCHOR",
      ].join("");
      expect(source.includes(marker), "反证锚点缺失：REQUIRE_PRODUCTION_WIRING 标记行不存在");
      fs.writeFileSync(
        mutant,
        source.replace(marker, "const REQUIRE_PRODUCTION_WIRING = false;"),
      );
      const r = runGuard(mutant, { args: [`--root=${repo.dir}`] });
      expect(
        r.code === 0,
        `关掉判据后仍红（说明用例 2 不是判据在起作用）：${r.stderr}`,
      );
    } finally {
      try {
        fs.rmSync(mutant, { force: true });
      } catch {
        /* ignore */
      }
      repo.cleanup();
    }
  });

  // 用例 8（R16 · task-62）：字符串里的假匹配不算接线。
  // 判据是「生产 DataSource 实参里出现 util 函数调用」；字符串内容必须整体抹空，
  // 否则 `note: "buildPgSessionTimezoneOption()"` 这种数据会被误当成真接线（假绿）。
  caseRun("字符串里的假匹配不算接线 ⇒ 红", () => {
    const files = baseFiles();
    files["apps/admin-api/src/modules/new/string-only.repo.ts"] =
      'export const ds = new DataSource({ type: "postgres", note: "buildPgSessionTimezoneOption()" });\n';
    const repo = makeFixtureRepo({ ...files, [EXEMPTIONS_REL]: exemptionsFixture() });
    try {
      const r = runGuard(SELF, { args: [`--root=${repo.dir}`] });
      expect(r.code === 1, `期望 exit 1，实际 ${r.code}\n${r.stdout}`);
      expect(
        /string-only\.repo\.ts:\d+.*未钉会话时区/.test(r.stderr),
        `字符串假匹配被当成接线：${r.stderr}`,
      );
    } finally {
      repo.cleanup();
    }
  });

  // 用例 9（R16 · task-62）：共享件必须识别正则字面量。
  // 这是 R14 私有 maskSource 存在的唯一原因：创建调用实参里的 `/"([^"]+)"/g`
  // 若被当成字符串起点，会把同一实参里后面的真实接线一起抹掉（假红）。
  // 创建关键字放在正则之前，确保对照改写后仍能定位到这个创建点（否则是「扫描面
  // 少一个点」而不是「未接线」，两种失败方向都必须被这条用例抓住）。
  caseRun("正则字面量在接线之前 ⇒ 接线仍可见（共享件不识别正则即红）", () => {
    const files = baseFiles();
    files["apps/admin-api/src/modules/new/regex-before-wiring.repo.ts"] = [
      "export const ds = new DataSource({",
      '  type: "postgres",',
      '  names: ["a"].map((x) => x.matchAll(/"([^"]+)"/g)),',
      "  extra: { options: buildPgSessionTimezoneOption() },",
      "});",
      "",
    ].join("\n");
    const repo = makeFixtureRepo({ ...files, [EXEMPTIONS_REL]: exemptionsFixture() });
    try {
      const r = runGuard(SELF, { args: [`--root=${repo.dir}`] });
      expect(r.code === 0, `正则字面量后的接线被误抹（共享件回归）：${r.stderr}`);
    } finally {
      repo.cleanup();
    }
  });

  if (failures.length > 0) {
    console.error(`\n✖ selftest 失败：${failures.length} 条用例未按预期`);
    process.exit(1);
  }
  console.log("\n✔ selftest 通过：9/9 条用例");
}

// 反证锚点：selftest 把本文件复制成 mutant 并把它改成 false，验证「漏接用例」
// 确实是判据在起作用。正常运行时恒为 true —— 没有任何 CLI 旗标能改它。
const REQUIRE_PRODUCTION_WIRING = true; // SELFTEST-MUTATION-ANCHOR

// ── main ────────────────────────────────────────────────────────────────────
function main() {
  const args = process.argv.slice(2);
  const rootArg = args.find((a) => a.startsWith("--root="));
  const root = rootArg ? path.resolve(rootArg.slice("--root=".length)) : REPO_ROOT;

  if (args.includes("--selftest")) {
    runSelftest();
    return;
  }
  if (!fs.existsSync(root)) {
    console.error(`✗ --root 指向不存在的目录：${root}`);
    process.exit(2);
  }
  const result = check(root);
  const code = printReport(result, { json: args.includes("--json") });
  if (code !== 0) process.exit(code);
}

// 入口判定走共用件：Node 26 的 ESM loader 把 import.meta.url 解析成 realpath，
// 而 process.argv[1] 保留调用方字面路径；macOS 的 /var → /private/var 下二者
// 永不相等 ⇒ 裸比较会让入口静默不执行（exit 0 且输出全空）。
if (process.argv[1] && isMainEntry(import.meta.url)) main();
