#!/usr/bin/env node
/**
 * R16 · task-61：**跨 root 引用 `scripts/lib/*.mjs` 必须有类型声明**的守卫。
 *
 * ## 为什么需要（R15 遗留的同类形态）
 *
 * R15 修过一个真实红灯：`apps/admin-web/src/__tests__/i18n-source-guard.test.ts`
 * 跨 root import `scripts/lib/strip-comments.mjs`，`tsc -b` 报 TS7016（隐式 any），
 * 修法是补 `scripts/lib/strip-comments.d.mts`。但当时只修了**这一处**，没有守卫：
 * 以后任何人从 `apps/**` / `packages/**` / `examples/**` 的 TS 引 `scripts/lib/*.mjs`
 * 而忘记补声明，只有**跑到那个 app 的 build** 时才会红，很容易被漏掉。
 *
 * ## 判据
 *
 * 扫 `apps/**`、`packages/**`、`examples/**` 下所有 `.ts/.tsx/.mts/.cts`，按
 * `import` / `import type` / `export … from` / `import(…)` / `require(…)` 提取
 * 模块说明符；对每个解析后落在 `<root>/scripts/lib/*.mjs` 的引用，断言同目录存在
 * `同名 .d.mts`（或 `同名 .d.ts`）**且声明真的导出了 import 子句要求的名字**。
 *
 * 关键判据细节：
 *   · **`import type` 也算**：TS 仍要走模块解析，仍会 TS7016；
 *   · **动态 `import()` / `require()` 也算**；
 *   · 相对路径按**引用文件所在目录**解析（`../` 层级不同不影响），也接受绝对路径；
 *   · 注释里的“import”不算（先剥注释）；字符串/模板里的示例不算（用
 *     `stringLiteralRanges` 判定匹配起点不在字符串内）；
 *   · **声明内容**（R21 复核）：`export {};` 空壳、导出名全错不再算「有声明」。
 *     至少识别 `export function X` / `export const X` / `export class X`，并覆盖
 *     `interface/type/let/var/enum`、`export { X as Y }`、`export default`；
 *   · **结构红**：`scripts/lib` 不存在、解析不出任何 `.mjs`、扫描不到任何 TS 文件
 *     ⇒ 直接红（防扫描面塌方，绝不把“扫不到”当“没问题”）；
 *   · **引用文件数下界**：解析出的**不同 TS 引用文件数**少于 `MIN_TS_CONSUMERS`
 *     ⇒ 结构红。注意是「文件数」不是「引用次数」：同一个文件 import 两次只算 1，
 *     不能靠重复 import 重装下界。R20 复核实测：全仓只有 **2 个文件**引用且都在
 *     测试里，把这两个测试引用删掉后守卫仍 exit 0——「0 处引用」被当成了「0 处
 *     缺声明」。引用面塌方与扫描面塌方是同一类失明，必须红；
 *   · 没有豁免机制：只被 `.mjs` 脚本引用、不被 TS 引用的 `.mjs` 本来就不进判据，
 *     不需要白名单。
 *
 * ## 入口
 *
 * 入口判定用 `scripts/lib/script-entry.mjs` 的 `isMainEntry`（不要写裸
 * `resolve(argv[1]) === SELF`：Node 在 macOS tmpdir / 软链下会因 realpath 差异
 * 恒假 ⇒ 子进程 exit 0 且输出全空）。
 *
 * 用法：
 *   node scripts/check-shared-lib-declarations.mjs [--root <dir>]
 *   node scripts/check-shared-lib-declarations.mjs --selftest
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { expectExit, makeFixtureRepo, reportCases, runGuard } from "./lib/guard-selftest.mjs";
import { isMainEntry } from "./lib/script-entry.mjs";
import { isInsideString, stringLiteralRanges, stripComments } from "./lib/strip-comments.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
/** 默认仓库根：脚本位于 `<repo>/scripts/`，上一级即仓库根。 */
export const DEFAULT_ROOT = resolve(HERE, "..");
const SELF = fileURLToPath(import.meta.url);

/** 跨 root 扫描的目录。 */
export const SCAN_ROOTS = ["apps", "packages", "examples"];
/** TS 源文件扩展名。 */
const TS_EXT = new Set([".ts", ".tsx", ".mts", ".cts"]);
/**
 * TS→`scripts/lib/*.mjs` 的**不同引用文件数**下界（**冻结棘轮**）。
 *
 * 2026-12-04 实测：2 个文件（`apps/admin-web/src/__tests__/i18n-source-guard.test.ts`、
 * `packages/mcp-server/src/__tests__/admin-hints.test.ts`）。下界就取实测值——
 * 这不是「宽松阈值」，而是**引用面**本身：低于它就说明消费端被删/搬家了，
 * 此时「全部有声明」是空话（0 个引用文件当然 0 处缺声明）。
 *
 * R21 复核修正：口径必须是**不同文件数**，不是引用次数。旧实现数 `references`，
 * 同一个 TS 文件 import 同一 `.mjs` 两次就能把 1 个消费端装成 2、重装下界。
 *
 * 为什么不能写成「扫到的引用数 × 比例」：删掉引用会让分子分母一起降，
 * 删到 0 也满足「100% 有声明」——下界必须与本次扫描结果无关。
 */
export const MIN_TS_CONSUMERS = 2;
/** 目录剪枝（生成物/依赖不是源码）。 */
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "generated",
  ".git",
  ".next",
  ".turbo",
  ".svelte-kit",
  "out",
]);

/**
 * 模块说明符的匹配面。统一要求说明符以 `.mjs` 结尾（本守卫只管 `.mjs` 共用件）。
 *
 * 静态 import/export 捕获 `clause`（`{ x }` / `default, { y as z }` / `* as ns`），
 * 后面用于和声明文件的 `export` 名单逐一比对。动态与 require 没有静态名字面，
 * 只能要求声明文件至少有一个导出。
 */
const IMPORT_PATTERNS = [
  {
    kind: "static",
    re: /^[ \t]*(?:import|export)\b(?<clause>[^;]{0,500}?)\bfrom\s*(?<quote>["'])(?<path>[^"'\n]+\.mjs)\k<quote>/gm,
  },
  {
    kind: "side-effect",
    re: /^[ \t]*import\s*(?<quote>["'])(?<path>[^"'\n]+\.mjs)\k<quote>/gm,
  },
  { kind: "dynamic", re: /\bimport\s*\(\s*(?<quote>["'])(?<path>[^"'\n]+\.mjs)\k<quote>\s*\)/g },
  { kind: "require", re: /\brequire\s*\(\s*(?<quote>["'])(?<path>[^"'\n]+\.mjs)\k<quote>\s*\)/g },
];

/** 递归收集 TS 文件（跳过 SKIP_DIRS）。 */
function collectTsFiles(root, relDir = "") {
  const out = [];
  let entries;
  try {
    entries = readdirSync(join(root, relDir), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const rel = relDir ? join(relDir, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      out.push(...collectTsFiles(root, rel));
    } else if (entry.isFile() && TS_EXT.has(extname(entry.name))) {
      out.push(join(root, rel));
    }
  }
  return out;
}

/** `scripts/lib` 下的 `.mjs` 清单；目录不存在/不是目录 ⇒ null（调用方判结构红）。 */
function listLibMjs(root) {
  const libDir = join(root, "scripts", "lib");
  let st;
  try {
    st = statSync(libDir);
  } catch {
    return null;
  }
  if (!st.isDirectory()) return null;
  return readdirSync(libDir)
    .filter((name) => name.endsWith(".mjs"))
    .map((name) => join(libDir, name))
    .sort();
}

/**
 * 解析 import/export 子句里的**必填导出名**。
 *
 * · `import { a, type B as C }` ⇒ 目标模块必须导出 `a` 与 `B`（`C` 是本地别名）；
 * · `import D from` / `import type D from` ⇒ 必须 `export default`；
 * · `import * as ns from` / `export * from` ⇒ 声明至少有一个导出（无法静态列名）；
 * · 副作用 import / `import()` / `require()` ⇒ 至少有一个导出（空壳 `export {}` 不算）。
 */
function parseImportClause(kind, clause) {
  if (kind !== "static" || typeof clause !== "string") {
    return { names: [], default: false, namespace: false, any: true };
  }
  let text = clause.trim();
  text = text.replace(/^type\s+/, "").trim();
  if (!text) return { names: [], default: false, namespace: false, any: true };
  if (/^\*/.test(text)) return { names: [], default: false, namespace: true, any: false };
  let defaultImport = false;
  let rest = text;
  if (/^[A-Za-z_$][\w$]*\s*(?:,|$)/.test(rest)) {
    defaultImport = true;
    rest = rest.replace(/^[A-Za-z_$][\w$]*\s*,?/, "").trim();
  }
  const brace = /\{([\s\S]*)\}/.exec(rest);
  const names = [];
  if (brace) {
    for (const part of brace[1].split(",")) {
      let item = part.trim().replace(/^type\s+/, "").trim();
      if (!item) continue;
      item = item.replace(/\s+as\s+[\s\S]+$/, "").trim();
      if (/^[A-Za-z_$][\w$]*$/.test(item)) names.push(item);
    }
  }
  const namespace = /\*\s+as\s+[A-Za-z_$][\w$]*/.test(text);
  return {
    names,
    default: defaultImport,
    namespace,
    any: !defaultImport && names.length === 0 && !namespace,
  };
}

/** 从一段 TS 源码提取疑似跨 root 的 `.mjs` 说明符（尚未按路径过滤）。 */
function extractMjsSpecifiers(source) {
  const code = stripComments(source);
  const ranges = stringLiteralRanges(source);
  const found = [];
  for (const { kind, re } of IMPORT_PATTERNS) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(code)) !== null) {
      // `import` 关键字若落在字符串/模板区间内（例如夹具里的示例文本）⇒ 不算引用。
      if (isInsideString(ranges, match.index)) continue;
      found.push({
        kind,
        specifier: match.groups.path,
        required: parseImportClause(kind, match.groups.clause),
        index: match.index,
        line: code.slice(0, match.index).split("\n").length,
      });
    }
  }
  return found;
}

/** 解析说明符；只有落在 `<root>/scripts/lib/` 下的 `.mjs` 才返回绝对路径。 */
function resolveLibMjs(root, importerAbs, specifier) {
  if (typeof specifier !== "string" || !specifier.endsWith(".mjs")) return null;
  if (!specifier.startsWith(".") && !isAbsolute(specifier)) return null;
  const target = resolve(dirname(importerAbs), specifier);
  const libDir = resolve(root, "scripts", "lib");
  if (target !== libDir && !target.startsWith(libDir + sep)) return null;
  return extname(target) === ".mjs" ? target : null;
}

/** 对应的声明文件候选：`foo.d.mts` 或 `foo.d.ts`。 */
function declarationCandidates(mjsAbs) {
  const stem = mjsAbs.slice(0, -".mjs".length);
  return [`${stem}.d.mts`, `${stem}.d.ts`];
}

/**
 * 解析 `.d.mts` / `.d.ts` 实际导出的名字。
 *
 * R21 复核：旧判据只看 `existsSync`，`export {};` 空壳或导出名全错都算「有声明」。
 * 这里至少识别 `export function X` / `export const X` / `export class X`，以及
 * `export interface/type/let/var/enum/namespace`、`export { X as Y }`、
 * `export default`。由于 `stringLiteralRanges` 不适用（声明文件不是调用点），
 * 这里用共用 `stripComments` 先剥注释，避免注释里的示例被当成真实导出。
 *
 * @returns {{names: Set<string>, hasDefault: boolean, hasAny: boolean}}
 */
export function parseDeclarationExports(source) {
  const code = stripComments(String(source));
  const names = new Set();
  let hasDefault = false;
  let hasAny = false;
  const declRe =
    /\bexport\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|enum|interface|type|namespace|module)\s+([A-Za-z_$][\w$]*)/g;
  for (const m of code.matchAll(declRe)) {
    names.add(m[1]);
    hasAny = true;
  }
  if (/\bexport\s+default\b/.test(code)) {
    hasDefault = true;
    hasAny = true;
  }
  const braceRe = /\bexport\s*\{([^}]*)\}/g;
  for (const m of code.matchAll(braceRe)) {
    for (const part of m[1].split(",")) {
      let item = part.trim().replace(/^type\s+/, "").trim();
      if (!item) continue;
      const asMatch = /\bas\s+([A-Za-z_$][\w$]*)/.exec(item);
      const exported = asMatch ? asMatch[1] : item;
      if (/^[A-Za-z_$][\w$]*$/.test(exported)) {
        names.add(exported);
        hasAny = true;
      }
    }
  }
  if (/\bexport\s*=/.test(code)) hasAny = true;
  return { names, hasDefault, hasAny };
}

/** 声明缺了哪些要求（空数组 = 满足）。 */
function missingRequirements(exports, required) {
  const missing = [];
  if (required.default && !exports.hasDefault) missing.push("default");
  if ((required.namespace || required.any) && !exports.hasAny) missing.push("至少一个导出");
  for (const name of required.names) {
    if (!exports.names.has(name)) missing.push(name);
  }
  return missing;
}

/** 声明是否满足一个 import/export 子句的导出要求。 */
function declarationSatisfies(exports, required) {
  return missingRequirements(exports, required).length === 0;
}

/**
 * 判据本体。
 *
 * @param {string} root 仓库根
 * @returns {{errors: string[], violations: Array<{file: string, line: number, specifier: string, expected: string}>, stats: {tsFiles: number, libMjs: number, references: number}}}
 */
export function checkSharedLibDeclarations(root = DEFAULT_ROOT) {
  const errors = [];
  const violations = [];
  const stats = { tsFiles: 0, libMjs: 0, references: 0, referenceFiles: 0 };
  const referenceFiles = new Set();

  const libMjs = listLibMjs(root);
  if (libMjs === null) {
    return {
      errors: [`结构错误：scripts/lib 不存在或不是目录（${join(root, "scripts", "lib")}）—— 扫描面塌方`],
      violations,
      stats,
    };
  }
  stats.libMjs = libMjs.length;
  if (libMjs.length === 0) {
    return {
      errors: [`结构错误：scripts/lib 下解析不出任何 .mjs —— 扫描面塌方，不允许当作「没有引用」`],
      violations,
      stats,
    };
  }

  const tsFiles = [];
  for (const group of SCAN_ROOTS) {
    if (!existsSync(join(root, group))) continue;
    tsFiles.push(...collectTsFiles(root, group));
  }
  stats.tsFiles = tsFiles.length;
  if (tsFiles.length === 0) {
    return {
      errors: [`结构错误：${SCAN_ROOTS.join(" / ")} 下扫描不到任何 TS 文件 —— 判据没有对象`],
      violations,
      stats,
    };
  }

  for (const absFile of tsFiles.sort()) {
    let source;
    try {
      source = readFileSync(absFile, "utf8");
    } catch (err) {
      errors.push(`读不到 ${relative(root, absFile)}（${err?.message ?? err}）—— 读不到 ≠ 没问题`);
      continue;
    }
    const relFile = relative(root, absFile).split(sep).join("/");
    for (const ref of extractMjsSpecifiers(source)) {
      const target = resolveLibMjs(root, absFile, ref.specifier);
      if (!target) continue;
      stats.references += 1;
      referenceFiles.add(relFile);
      /*
       * R21 复核：不能只判 `existsSync`。声明文件必须真的导出 import 子句要求的
       * 名字（`export function X` / `export const X` / `export class X` …）。
       * 覆盖 `export {}` 空壳与「导出名全错」两种假声明。
       */
      const declarations = declarationCandidates(target);
      let firstExisting = null;
      let matched = false;
      let missing = [];
      for (const p of declarations) {
        if (!existsSync(p)) continue;
        const relDeclaration = relative(root, p).split(sep).join("/");
        if (firstExisting === null) firstExisting = relDeclaration;
        let parsed;
        try {
          parsed = parseDeclarationExports(readFileSync(p, "utf8"));
        } catch {
          continue;
        }
        if (declarationSatisfies(parsed, ref.required)) {
          matched = true;
          break;
        }
        missing = missingRequirements(parsed, ref.required);
      }
      if (matched) continue;
      if (firstExisting !== null) {
        violations.push({
          kind: "weak",
          file: relFile,
          line: ref.line,
          specifier: ref.specifier,
          declaration: firstExisting,
          missingNames: missing.length > 0 ? missing : ["至少一个导出"],
        });
      } else {
        violations.push({
          kind: "missing",
          file: relFile,
          line: ref.line,
          specifier: ref.specifier,
          expected: relative(root, declarations[0]).split(sep).join("/"),
        });
      }
    }
  }
  stats.referenceFiles = referenceFiles.size;

  /*
   * 引用面塌方（R20/R21 复核）：下界用**不同引用文件数**，不是引用次数——
   * 同一个 TS 文件 import 两次同一 `.mjs` 只算 1 个消费端，不能重装下界。
   * `references` 仍保留用于输出，让人看见「2 处引用来自 1 个文件」这类形态。
   */
  if (stats.referenceFiles < MIN_TS_CONSUMERS) {
    errors.push(
      `结构错误：只解析出 ${stats.referenceFiles} 个 TS 引用文件（下界 ${MIN_TS_CONSUMERS}；总引用 ${stats.references} 处）` +
        ` —— 引用面塌方，判据没有对象（「没有引用」≠「没有缺声明」）。` +
        ` 若确属有意下线消费端，同步下调 MIN_TS_CONSUMERS 并写明理由。`,
    );
  }

  return { errors, violations, stats };
}

/** 解析 `--root <dir>` / `--root=<dir>`。 */
function argValue(argv, flag) {
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : null;
}

function printFailure(result) {
  if (result.errors.length > 0) {
    console.error("✖ 跨 root 共用件类型声明守卫：结构错误");
    for (const e of result.errors) console.error(`  · ${e}`);
  }
  if (result.violations.length > 0) {
    console.error(`✖ 跨 root 共用件类型声明守卫：${result.violations.length} 处 TS 引用缺声明`);
    for (const v of result.violations) {
      if (v.kind === "weak") {
        console.error(
          `  · ${v.file}:${v.line} → ${v.specifier}：声明 ${v.declaration} 未导出 ${v.missingNames.join(", ")}`,
        );
      } else {
        console.error(
          `  · ${v.file}:${v.line} → ${v.specifier}：缺类型声明（期望 ${v.expected} 或同名 .d.ts）`,
        );
      }
    }
  }
}

/** 主跑：退出 0 = 全部有声明；1 = 结构红或存在缺声明。 */
export function main(root = DEFAULT_ROOT) {
  const result = checkSharedLibDeclarations(root);
  if (result.errors.length > 0 || result.violations.length > 0) {
    printFailure(result);
    return 1;
  }
  console.log(
    `✔ 跨 root 共用件类型声明守卫通过：扫描 ${result.stats.tsFiles} 个 TS 文件、` +
      `${result.stats.libMjs} 个 scripts/lib/*.mjs，${result.stats.referenceFiles} 个引用文件（${result.stats.references} 处引用，下界 ${MIN_TS_CONSUMERS}）全部有匹配的 .d.mts/.d.ts 导出`,
  );
  return 0;
}

/**
 * `--selftest`：真子进程跑 CLI，覆盖「有声明绿 / 缺声明红 / import type 也算 /
 * 只被 .mjs 引用不误报 / 动态 import / .d.ts 备选 / 多级相对路径 / 结构红」。
 */
export function runSelftest() {
  const cases = [];
  const fixture = (files) => makeFixtureRepo(files, { prefix: "shared-lib-decls-" });
  const run = (repo, extraArgs = []) =>
    runGuard(SELF, { args: ["--root", repo.dir, ...extraArgs], timeoutMs: 20_000 });

  /** 两处引用（apps + packages 各一）：`MIN_TS_CONSUMERS` 的下界就是 2。 */
  const twoRefs = (fileName, exportName = "shared") => ({
    "apps/demo/src/a.ts": `import { ${exportName} } from '../../../scripts/lib/${fileName}';\nvoid ${exportName};\n`,
    "packages/pkg/src/b.ts": `import { ${exportName} } from '../../../scripts/lib/${fileName}';\nvoid ${exportName};\n`,
  });

  const GREEN_TREE = {
    "scripts/lib/shared.mjs": "export const shared = 1;\n",
    "scripts/lib/shared.d.mts": "export const shared: number;\n",
    ...twoRefs("shared.mjs"),
  };

  cases.push({
    name: "① 有 .d.mts ⇒ 绿",
    fn: () => {
      const repo = fixture(GREEN_TREE);
      try {
        expectExit(run(repo), {
          code: 0,
          contains: ["跨 root 共用件类型声明守卫通过", "2 个引用文件（2 处引用，下界 2）"],
        });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "② 缺 .d.mts ⇒ 红（点名文件:行与期望声明）",
    fn: () => {
      const repo = fixture({
        "scripts/lib/shared.mjs": "export const shared = 1;\n",
        ...twoRefs("shared.mjs"),
      });
      try {
        expectExit(run(repo), {
          code: 1,
          contains: ["2 处 TS 引用缺声明", "apps/demo/src/a.ts:1", "scripts/lib/shared.d.mts"],
        });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "③ `import type` 也算引用 ⇒ 缺声明红",
    fn: () => {
      const repo = fixture({
        "scripts/lib/types-only.mjs": "export const x = 1;\n",
        "packages/pkg/src/type-use.ts": "import type { X } from '../../../scripts/lib/types-only.mjs';\n",
        "apps/demo/src/type-use2.ts": "import type { X } from '../../../scripts/lib/types-only.mjs';\n",
      });
      try {
        expectExit(run(repo), {
          code: 1,
          contains: ["缺类型声明", "packages/pkg/src/type-use.ts:1", "types-only.mjs"],
        });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "④ 只被 .mjs 脚本引用、不被 TS 引用 ⇒ 不误报（且不计入引用数）",
    fn: () => {
      const repo = fixture({
        "scripts/lib/helper.mjs": "export const helper = 1;\n",
        "scripts/lib/helper.d.mts": "export const helper: number;\n",
        "scripts/use-helper.mjs": "import { helper } from './lib/helper.mjs';\nvoid helper;\n",
        ...twoRefs("helper.mjs", "helper"),
      });
      try {
        expectExit(run(repo), { code: 0, contains: ["2 个引用文件（2 处引用，下界 2）"], absent: ["结构错误"] });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "⑤ 动态 `import()` 也算引用 ⇒ 缺声明红",
    fn: () => {
      const repo = fixture({
        "scripts/lib/lazy.mjs": "export default 1;\n",
        "apps/demo/src/lazy.ts": "export async function load() { return import('../../../scripts/lib/lazy.mjs'); }\n",
        "packages/pkg/src/lazy2.ts": "export async function load2() { return import('../../../scripts/lib/lazy.mjs'); }\n",
      });
      try {
        expectExit(run(repo), { code: 1, contains: ["缺类型声明", "apps/demo/src/lazy.ts:1", "lazy.mjs"] });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "⑥ `.d.ts` 备选声明也算 ⇒ 绿",
    fn: () => {
      const repo = fixture({
        "scripts/lib/legacy.mjs": "export const legacy = 1;\n",
        "scripts/lib/legacy.d.ts": "export const legacy: number;\n",
        ...twoRefs("legacy.mjs", "legacy"),
      });
      try {
        expectExit(run(repo), { code: 0, contains: ["2 个引用文件（2 处引用，下界 2）"] });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "⑦ 多级相对路径（`../` 层级不同）按引用文件解析 ⇒ 绿",
    fn: () => {
      const repo = fixture({
        "scripts/lib/deep.mjs": "export const deep = 1;\n",
        "scripts/lib/deep.d.mts": "export const deep: number;\n",
        "packages/pkg/src/deep/dir/use.ts": "import { deep } from '../../../../../scripts/lib/deep.mjs';\n",
        "apps/demo/src/use.ts": "import { deep } from '../../../scripts/lib/deep.mjs';\n",
      });
      try {
        expectExit(run(repo), { code: 0, contains: ["2 个引用文件（2 处引用，下界 2）"] });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "⑧ 结构红：scripts/lib 不存在",
    fn: () => {
      const repo = fixture({ "apps/demo/src/use.ts": "export const x = 1;\n" });
      try {
        expectExit(run(repo), { code: 1, contains: ["scripts/lib 不存在", "扫描面塌方"] });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "⑨ 结构红：scripts/lib 下没有任何 .mjs",
    fn: () => {
      const repo = fixture({
        "scripts/lib/README.md": "not a module\n",
        "apps/demo/src/use.ts": "export const x = 1;\n",
      });
      try {
        expectExit(run(repo), { code: 1, contains: ["解析不出任何 .mjs", "扫描面塌方"] });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "⑩ 字符串里的路径示例不是 import ⇒ 不误报（且不计入引用数）",
    fn: () => {
      const repo = fixture({
        "scripts/lib/shared.mjs": "export const shared = 1;\n",
        "scripts/lib/shared.d.mts": "export const shared: number;\n",
        "apps/demo/src/text.ts": "export const example = '../../../scripts/lib/shared.mjs';\n",
        ...twoRefs("shared.mjs"),
      });
      try {
        expectExit(run(repo), { code: 0, contains: ["2 个引用文件（2 处引用，下界 2）"] });
      } finally {
        repo.cleanup();
      }
    },
  });

  /*
   * ⑪ 是 **R20 复核 P1 的主回归用例**：把两个测试引用删掉（= 0 处引用）后，
   * 修前是 `✔ … 0 处引用全部有 .d.mts/.d.ts` + exit 0；修后必须结构红。
   */
  cases.push({
    name: "⑪ 结构红：0 处引用（引用面塌方，R20 前为绿）",
    fn: () => {
      const repo = fixture({
        "scripts/lib/shared.mjs": "export const shared = 1;\n",
        "scripts/lib/shared.d.mts": "export const shared: number;\n",
        "apps/demo/src/a.ts": "export const a = 1;\n",
      });
      try {
        expectExit(run(repo), {
          code: 1,
          contains: ["结构错误", "只解析出 0 个 TS 引用文件", "引用面塌方"],
          absent: ["守卫通过"],
        });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "⑫ 结构红：只剩 1 处引用（低于下界 2）",
    fn: () => {
      const repo = fixture({
        "scripts/lib/shared.mjs": "export const shared = 1;\n",
        "scripts/lib/shared.d.mts": "export const shared: number;\n",
        "apps/demo/src/a.ts": "import { shared } from '../../../scripts/lib/shared.mjs';\n",
      });
      try {
        expectExit(run(repo), {
          code: 1,
          contains: ["只解析出 1 个 TS 引用文件", "下界 2", "引用面塌方"],
        });
      } finally {
        repo.cleanup();
      }
    },
  });


  /*
   * ⑬~⑮ 是 R21 复核的第二轮绕过形态：声明只判存在、下界可被同文件重复 import 重装。
   */
  cases.push({
    name: "⑬ 空声明 `export {};` ⇒ 红（不再只看 existsSync）",
    fn: () => {
      const repo = fixture({
        "scripts/lib/shared.mjs": "export const shared = 1;\n",
        "scripts/lib/shared.d.mts": "export {};\n",
        ...twoRefs("shared.mjs"),
      });
      try {
        expectExit(run(repo), {
          code: 1,
          contains: ["未导出 shared", "shared.d.mts"],
          absent: ["守卫通过"],
        });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "⑭ 声明导出名全错（`other`）⇒ 红",
    fn: () => {
      const repo = fixture({
        "scripts/lib/shared.mjs": "export const shared = 1;\n",
        "scripts/lib/shared.d.mts": "export const other: number;\n",
        ...twoRefs("shared.mjs"),
      });
      try {
        expectExit(run(repo), {
          code: 1,
          contains: ["未导出 shared", "shared.d.mts"],
          absent: ["守卫通过"],
        });
      } finally {
        repo.cleanup();
      }
    },
  });

  cases.push({
    name: "⑮ 同一文件 import 两次只算 1 个引用文件 ⇒ 结构红",
    fn: () => {
      const repo = fixture({
        "scripts/lib/shared.mjs": "export const shared = 1;\n",
        "scripts/lib/shared.d.mts": "export const shared: number;\n",
        "apps/demo/src/twice.ts":
          "import { shared } from '../../../scripts/lib/shared.mjs';\n" +
          "import { shared as s2 } from '../../../scripts/lib/shared.mjs';\n" +
          "void shared; void s2;\n",
      });
      try {
        expectExit(run(repo), {
          code: 1,
          contains: ["只解析出 1 个 TS 引用文件", "总引用 2 处", "引用面塌方"],
        });
      } finally {
        repo.cleanup();
      }
    },
  });


  return reportCases(cases, { title: "check-shared-lib-declarations selftest" });
}

function mainEntry() {
  const argv = process.argv.slice(2);
  if (argv.includes("--selftest")) {
    const failed = runSelftest();
    if (failed > 0) process.exit(1);
    return;
  }
  process.exit(main(resolve(argValue(argv, "--root") ?? DEFAULT_ROOT)));
}

if (process.argv[1] && isMainEntry(import.meta.url)) mainEntry();
