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
 * `同名 .d.mts`（或 `同名 .d.ts`）。缺一个 ⇒ 红，点名 `文件:行` 与期望声明路径。
 *
 * 关键判据细节：
 *   · **`import type` 也算**：TS 仍要走模块解析，仍会 TS7016；
 *   · **动态 `import()` / `require()` 也算**；
 *   · 相对路径按**引用文件所在目录**解析（`../` 层级不同不影响），也接受绝对路径；
 *   · 注释里的“import”不算（先剥注释）；字符串/模板里的示例不算（用
 *     `stringLiteralRanges` 判定匹配起点不在字符串内）；
 *   · **结构红**：`scripts/lib` 不存在、解析不出任何 `.mjs`、扫描不到任何 TS 文件
 *     ⇒ 直接红（防扫描面塌方，绝不把“扫不到”当“没问题”）；
 *   · **引用数下界**：解析出的 TS→`scripts/lib/*.mjs` 引用少于 `MIN_TS_CONSUMERS`
 *     ⇒ 结构红。R20 复核实测：全仓只有 **2 处**引用且都在测试里，把这两个测试
 *     引用删掉后守卫仍 exit 0——「0 处引用」被当成了「0 处缺声明」。引用面塌方
 *     与扫描面塌方是同一类失明，必须红；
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
 * TS→`scripts/lib/*.mjs` 引用数下界（**冻结棘轮**）。
 *
 * 2026-12-04 实测：2 处（`apps/admin-web/src/__tests__/i18n-source-guard.test.ts`、
 * `packages/mcp-server/src/__tests__/admin-hints.test.ts`）。下界就取实测值——
 * 这不是「宽松阈值」，而是**引用面**本身：低于它就说明消费端被删/搬家了，
 * 此时「全部有声明」是空话（0 处引用当然 0 处缺声明）。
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
 * 静态 import 用 `^` + `[\s\S]{0,500}?` 支持多行/`import type`/`export … from`；
 * 捕获组 2 是路径。动态与 require 单独匹配。
 */
const IMPORT_PATTERNS = [
  { kind: "static", re: /^[ \t]*(?:import|export)\b[^;]{0,500}?\bfrom\s*(["'])([^"'\n]+\.mjs)\1/gm },
  { kind: "side-effect", re: /^[ \t]*import\s*(["'])([^"'\n]+\.mjs)\1/gm },
  { kind: "dynamic", re: /\bimport\s*\(\s*(["'])([^"'\n]+\.mjs)\1\s*\)/g },
  { kind: "require", re: /\brequire\s*\(\s*(["'])([^"'\n]+\.mjs)\1\s*\)/g },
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
        specifier: match[2],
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
 * 判据本体。
 *
 * @param {string} root 仓库根
 * @returns {{errors: string[], violations: Array<{file: string, line: number, specifier: string, expected: string}>, stats: {tsFiles: number, libMjs: number, references: number}}}
 */
export function checkSharedLibDeclarations(root = DEFAULT_ROOT) {
  const errors = [];
  const violations = [];
  const stats = { tsFiles: 0, libMjs: 0, references: 0 };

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
      const declarations = declarationCandidates(target);
      if (declarations.some((p) => existsSync(p))) continue;
      violations.push({
        file: relFile,
        line: ref.line,
        specifier: ref.specifier,
        expected: relative(root, declarations[0]).split(sep).join("/"),
      });
    }
  }

  /*
   * 引用面塌方（R20 复核 P1）：`references < 下界` 时，「N 处引用全部有声明」是
   * 空话——0 处引用当然 0 处缺声明。这里必须红，且要说清「塌了」而不是「干净」。
   */
  if (stats.references < MIN_TS_CONSUMERS) {
    errors.push(
      `结构错误：只解析出 ${stats.references} 处 TS→scripts/lib/*.mjs 引用（下界 ${MIN_TS_CONSUMERS}）` +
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
      console.error(
        `  · ${v.file}:${v.line} → ${v.specifier}：缺类型声明（期望 ${v.expected} 或同名 .d.ts）`,
      );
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
      `${result.stats.libMjs} 个 scripts/lib/*.mjs，${result.stats.references} 处引用（下界 ${MIN_TS_CONSUMERS}）全部有 .d.mts/.d.ts`,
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
  const twoRefs = (fileName) => ({
    "apps/demo/src/a.ts": `import { x } from '../../../scripts/lib/${fileName}';\nvoid x;\n`,
    "packages/pkg/src/b.ts": `import { x } from '../../../scripts/lib/${fileName}';\nvoid x;\n`,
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
          contains: ["跨 root 共用件类型声明守卫通过", "2 处引用（下界 2）"],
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
        ...twoRefs("helper.mjs"),
      });
      try {
        expectExit(run(repo), { code: 0, contains: ["2 处引用（下界 2）"], absent: ["结构错误"] });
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
        ...twoRefs("legacy.mjs"),
      });
      try {
        expectExit(run(repo), { code: 0, contains: ["2 处引用（下界 2）"] });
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
        expectExit(run(repo), { code: 0, contains: ["2 处引用（下界 2）"] });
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
        expectExit(run(repo), { code: 0, contains: ["2 处引用（下界 2）"] });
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
          contains: ["结构错误", "只解析出 0 处", "引用面塌方"],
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
          contains: ["只解析出 1 处", "下界 2", "引用面塌方"],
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
