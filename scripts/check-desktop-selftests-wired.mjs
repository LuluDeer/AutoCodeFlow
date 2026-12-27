#!/usr/bin/env node
/**
 * executor-desktop 的 **selftest 必须被 `test:main` 执行** 守卫。
 *
 * 由来：`src/main` 下有 48 个 `*.selftest.ts`，而 `test:main` 只列了 46 个 ——
 * 漏掉的 `agent/browser.selftest.ts`（P7b 浏览器工具的**动作枚举 + 域名白名单**闸）与
 * `agent/package-candidate.selftest.ts`（P7d 的 ZIP 写入器 + **穿越载荷在写入层被拒**）
 * 都是**安全相关**的闸，却从来没在 CI 里跑过。
 *
 * 更刺眼的是：这两个文件的头注里都写着 `Run via: npm run test:main` —— **文档说它跑，实际不跑**。
 * 这与 `R82` 修的「守卫没接 CI」是同一类失败：**你以为有防线，其实没有**。
 *
 * 判据（双向）：
 *   ① 每个 `src/main/**` 的 `*.selftest.ts` 都必须在 `test:main` 里出现；
 *   ② `test:main` 里列的每一项都必须有对应源文件（删了 selftest 却忘删清单 = 命令直接报 ENOENT）。
 *
 * 判据③（R102-A1 实证）：`build:main` 必须接 `scripts/bundle-preload.cjs`。
 *   沙箱（sandbox: true）里的 preload 只支持受限 require，**相对 require 直接
 *   加载失败**。tsc 是逐文件 emit，preload 一旦 import 同目录模块（bridge-args）
 *   就会编译出 `require("./bridge-args")` → preload 整体不执行 →
 *   window.electronAPI 为 undefined → 渲染层落进错误边界（CI desktop-e2e-smoke
 *   10 条全红）。这道闸盯的是构建接线本身，不依赖先跑一遍 e2e 才发现。
 *
 * 判据④（CIR-02 实证，2026-10-29）：`test:main` 必须至少有一个**随 push 跑**的
 *   CI job 在执行。原先只有 desktop-linux-bundle / desktop-macos-bundle 调它，
 *   而两者都是 `pull_request || workflow_dispatch` 门控——本仓常规路径是直接
 *   push develop，于是 48 个 selftest 在主干上零覆盖，本守卫却只检查「有没有
 *   出现在 test:main 清单里」而发绿。判据④补上「接线是否在主干生效」。
 *
 * ## T4（第 4 轮守卫自检审计）修掉的假绿
 *
 *   · **前缀误配**（判据④）：旧实现用 `/^\s*(?:-\s*)?run:\s*npm run test:main\b/`
 *     找 CI 里的执行点，`\b` 在 `main:` 之间成立——于是只跑 `npm run test:main:subset`
 *     （另一个更小的套件）的 job 也被判成「跑了 test:main」，主干照样假绿。
 *     现在要求 `main` 之后是非脚本名字符（空白 / 行尾 / `&&`）。
 *   · **只认 pull_request 的门控识别**：旧实现只把 `if:` 里出现 `pull_request` 的 job
 *     排除。于是 `if: github.event_name == 'schedule'`（或 `workflow_dispatch`）这种
 *     **只在侧路跑**的 job 被算成「随 push 运行」——判据④的整条结论就此失了依据。
 *     现在按「这个 job 会不会在 push 上跑」逐个判定。
 *   · **`continue` 跳块**：旧实现 `if (start < 0) continue` —— CI 结构一变（job 缩进
 *     改宽、`run:` 写在 `jobs:` 之外），那条执行点就**静默退出统计**，结果可能
 *     「没有任何 push job」或恰好还有别的 job 撑着 → 前者碰巧报红、后者碰巧报绿。
 *     现在无法归属到 job 的执行点一律**结构红**。
 *   · **扫描面下界只有「0 个文件」**：`src/main` 改名、`.selftest.ts` 后缀变化、`test:main`
 *     改成通配/换 runner（解析不到任何一项）时，「0 个 = 0 个未跑」是永真断言。
 *     现在两处（在盘 selftest 数 / 解析出的清单项数）各有下界，且都为**结构红**。
 *   · **崩溃 ≠ 红灯**：`src/main` 不存在时旧实现 `readdirSync` 抛 ENOENT 崩栈，
 *     与判据不一致混在同一个退出通道。现在结构错误单独成形、单独文案。
 *   · `--root` + 导出 `check()`：模块级 `process.cwd()` 收成参数，`import` 时不实扫、不 `process.exit`。
 *   · `--selftest`：跑真脚本的子进程，13 条用例逐条断言退出码 + 关键文本（含上述全部反证）。
 *
 * 用法：`node scripts/check-desktop-selftests-wired.mjs [--selftest] [--root <dir>]`
 *   --selftest：在临时 fixture 树里跑真脚本（需要仓库根布局：apps/executor-desktop + .github）。
 *   --root    ：只给 selftest 用：把 fixture 树当仓库根（默认 process.cwd()）。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expectExit, makeFixtureRepo, reportCases, runGuard } from "./lib/guard-selftest.mjs";
import { printCoverageBanner } from "./lib/agent-coverage.mjs";
// R163：覆盖计数出口。**必须在任何 require/依赖之前**打印 —— 本文件若因缺依赖崩掉，
// 「崩了」与「零用例」必须能被哨兵分开看（`scripts/lib/agent-coverage.mjs` 头注同款纪律）。
printCoverageBanner(import.meta.url, "subprocess");

export const SRC_REL = "apps/executor-desktop/src/main";
export const PKG_REL = "apps/executor-desktop/package.json";
export const BUNDLER_REL = "apps/executor-desktop/scripts/bundle-preload.cjs";
export const CI_REL = ".github/workflows/ci.yml";
export const RENDERER_SRC_REL = "apps/executor-desktop/src/renderer";
export const RENDERER_ENTRY_REL = `${RENDERER_SRC_REL}/renderer.selftest.mjs`;
/**
 * `test:renderer` 实际依次执行的三个入口（顺序同 package.json）。
 * 可达性按这三个根做传递闭包（静态/动态 import + for-of 数组），不再只盯单入口。
 */
export const RENDERER_ENTRY_RELS = [
  `${RENDERER_SRC_REL}/ui/ui.selftest.mjs`,
  `${RENDERER_SRC_REL}/renderer.selftest.mjs`,
  `${RENDERER_SRC_REL}/local-agent/local-agent.selftest.mjs`,
];

/** 扫描面下界（2026-10-29 实测：src/main 下 48 个 *.selftest.ts、test:main 列 48 项）。只增不减。 */
export const MIN_SELFTESTS = 20;
export const MIN_LISTED = 20;
/** renderer 侧扫描面下界（2026-11-23 实测：9 个 *.selftest.mjs，入口自身除外）。只增不减。 */
export const MIN_RENDERER_SELFTESTS = 5;

/** 剥掉 YAML 注释（整行 + 行内 ` #…`）：注释掉的 `if:` / `run:` 都不能算接线。 */
export function stripYamlComments(text) {
  return String(text)
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .map((line) => line.replace(/\s+#.*$/, ""))
    .join("\n");
}

/**
 * 这个 job 会不会在 push 上跑？
 *
 * `if:` 缺失 → 会（workflow 的 `on:` 决定触发面，job 不再额外门控）；
 * 提到 `push` → 会；写成「不含某事件」的否定式（`!= 'schedule'`）→ 会；
 * 只提到 pull_request / workflow_dispatch / schedule → **不会**（判据④的整条结论会因此失真）。
 * 其它无法静态判断的条件按「可能会」处理（方向是「不误判为没跑」，宁可少报）。
 */
export function gateAllowsPush(ifLine) {
  if (ifLine == null) return true;
  const t = String(ifLine);
  if (/\bpush\b/.test(t)) return true;
  if (/!=\s*['"]?(pull_request|schedule|workflow_dispatch)/.test(t)) return true;
  if (/pull_request|workflow_dispatch|schedule/.test(t)) return false;
  return true;
}

function walk(dir, out) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".selftest.ts")) out.push(p.replace(/\.ts$/, ""));
  }
  return out;
}

/** 递归收集 renderer 子树下的 `*.selftest.mjs`，返回相对 renderer 根目录的 posix 短名（含入口自身）。 */
function walkRenderer(rootDir, dir, out) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkRenderer(rootDir, p, out);
    else if (e.name.endsWith(".selftest.mjs")) {
      out.push(relative(rootDir, p).replace(/\\/g, "/"));
    }
  }
  return out;
}

/**
 * 从一份 selftest 源码里解析被接线的 selftest 说明符。
 * 三种形态都要认：① 直连 `await import('./x.selftest.mjs')` / `import('./x.selftest.mjs')`；
 * ② 静态 `import ... from './x.selftest.mjs'`；
 * ③ for 循环数组字面量 `for (const p of ['./a.mjs', './b.mjs']) await import(p)`。
 * 只收 `.selftest.mjs` 结尾的说明符 —— 入口里还 import 了大量 `.ts` 源文件与共享 helper，不算接线面。
 */
export function parseRendererWired(src) {
  const specs = new Set();
  const directRe = /(?:await\s+import|import)\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m;
  while ((m = directRe.exec(src))) specs.add(m[1]);
  const staticRe = /import\s+(?:[^'"]+?\s+from\s*)?['"]([^'"]+\.selftest\.mjs)['"]/g;
  while ((m = staticRe.exec(src))) specs.add(m[1]);
  const forRe = /for\s*\(\s*(?:const|let|var)\s+\w+\s+of\s*\[([^\]]*)\]/g;
  while ((m = forRe.exec(src))) {
    const strRe = /['"]([^'"]+)['"]/g;
    let s;
    while ((s = strRe.exec(m[1]))) specs.add(s[1]);
  }
  return [...specs].filter((s) => s.endsWith(".selftest.mjs"));
}

/** 说明符归一为相对 renderer 目录的 posix 短名（剥 `./`、反斜杠转正斜杠）。 */
export function normalizeRendererSpec(spec) {
  return String(spec).replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * 把说明符解析为相对 renderer 根的短名；裸说明符（npm 包 / 无扩展名 helper）返回 null。
 * @param {string} importerRel 引用方相对 renderer 根的 posix 短名
 * @param {string} spec import 说明符
 */
export function resolveRendererSpec(importerRel, spec) {
  if (!String(spec).startsWith(".")) return null;
  const s = normalizeRendererSpec(spec);
  const dir = importerRel.includes("/") ? importerRel.slice(0, importerRel.lastIndexOf("/")) : "";
  const parts = (dir ? `${dir}/${s}` : s).split("/");
  const stack = [];
  for (const seg of parts) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") { stack.pop(); continue; }
    stack.push(seg);
  }
  return stack.join("/");
}

/**
 * 从入口根集合出发做传递闭包：跟随静态/动态 import 与 for-of 数组，
 * 递归进入被接线的 selftest 文件。返回 `{ reachable, missing }`：
 *   · reachable：闭包内全部 selftest 短名（含入口根）；
 *   · missing：看似指向 `.selftest.mjs` 但目标文件不存在的边（接线漂移 → 红）。
 */
export function computeRendererReachable(rendererDir, entriesRel, allFiles) {
  const allSet = new Set(allFiles);
  const reachable = new Set();
  const missing = [];
  const queue = [];
  for (const rel of entriesRel) {
    const norm = normalizeRendererSpec(rel);
    if (allSet.has(norm)) {
      reachable.add(norm);
      queue.push(norm);
    }
  }
  while (queue.length > 0) {
    const rel = queue.shift();
    const fileAbs = join(rendererDir, rel);
    let src;
    try {
      src = readFileSync(fileAbs, "utf8");
    } catch {
      continue;
    }
    for (const spec of parseRendererWired(src)) {
      const target = resolveRendererSpec(rel, spec);
      if (target === null) continue;
      if (allSet.has(target)) {
        if (!reachable.has(target)) {
          reachable.add(target);
          queue.push(target);
        }
      } else if (target.endsWith(".selftest.mjs")) {
        missing.push(target);
      }
    }
  }
  return { reachable, missing };
}

/**
 * 判据本体。返回 `{ structure, problems, counts }`：
 *   · structure = 结构性（事实源读不到 / 清单解析不到 / 扫描面塌了）——「判据本身不可信」；
 *   · problems  = 接线漂移（未跑 / 无源文件 / build:main 未接打包 / 无 push job）。
 */
export function check({ root = process.cwd() } = {}) {
  const structure = [];
  const problems = [];
  const counts = { files: 0, listed: 0, pushJobs: [], rendererFiles: 0 };

  // ── 事实源：package.json ────────────────────────────────────────────────
  let pkg = null;
  try {
    pkg = JSON.parse(readFileSync(join(root, PKG_REL), "utf8"));
  } catch (error) {
    structure.push(
      `读不到/解析不了 ${PKG_REL}（${error.code ?? error.message}）—— test:main 与 build:main 都无从核对。`,
    );
    return { structure, problems, counts };
  }
  const testMain = pkg.scripts?.["test:main"];
  const buildMain = pkg.scripts?.["build:main"];
  if (typeof testMain !== "string") {
    structure.push(`${PKG_REL} 里没有 \`test:main\` 脚本 —— 判据①的清单来源消失了（不是「全都跑过了」）。`);
  }
  if (typeof buildMain !== "string") {
    structure.push(`${PKG_REL} 里没有 \`build:main\` 脚本 —— 判据③的接线来源消失了。`);
  }
  if (structure.length > 0) return { structure, problems, counts };

  // ── ① 在盘 selftest ────────────────────────────────────────────────────
  const srcDir = join(root, SRC_REL);
  const shortFiles = [];
  if (!existsSync(srcDir)) {
    structure.push(`读不到目录 ${SRC_REL} —— 路径变了，扫描面为 0（不是「selftest 都没了」）。`);
  } else {
    const abs = walk(srcDir, []);
    // 相对 SRC 的短名（去掉 .ts），用于与 dist-selftest/… 对齐
    for (const f of abs) shortFiles.push(relative(srcDir, f).replace(/\\/g, "/"));
    counts.files = shortFiles.length;
    if (shortFiles.length === 0) {
      structure.push(`一个 selftest 都没扫到：${SRC_REL} —— 路径或后缀变了。`);
    } else if (shortFiles.length < MIN_SELFTESTS) {
      structure.push(
        `只扫到 ${shortFiles.length} 个 *.selftest.ts（下界 ${MIN_SELFTESTS}）—— 子树改名或大面积排除，判据不可信。`,
      );
    }
  }
  if (structure.length > 0) return { structure, problems, counts };

  // ── ② test:main 清单 ───────────────────────────────────────────────────
  const listed = [...testMain.matchAll(/dist-selftest\/([^\s&]+)\.js/g)].map((m) => m[1]);
  counts.listed = listed.length;
  if (listed.length === 0) {
    structure.push(
      "`test:main` 里解析不到任何 `dist-selftest/*.js` 项 —— 清单格式变了（通配 / 换 runner），判据①②已经瞎了。",
    );
  } else if (listed.length < MIN_LISTED) {
    structure.push(
      `\`test:main\` 只解析到 ${listed.length} 项（下界 ${MIN_LISTED}）—— 清单结构变了，判据不可信。`,
    );
  }
  if (structure.length > 0) return { structure, problems, counts };

  const listedSet = new Set(listed);
  const shortSet = new Set(shortFiles);
  const notRun = shortFiles.filter((f) => !listedSet.has(f)).sort();
  const noSource = listed.filter((l) => !shortSet.has(l)).sort();
  if (notRun.length > 0) {
    problems.push({ kind: "not-run", items: notRun });
  }
  if (noSource.length > 0) {
    problems.push({ kind: "no-source", items: noSource });
  }

  // ── ③ build:main 必须接 preload 自包含打包 ─────────────────────────────
  if (!buildMain.includes("bundle-preload.cjs")) {
    problems.push({ kind: "build-main", items: [BUNDLER_REL] });
  } else if (!existsSync(join(root, BUNDLER_REL))) {
    problems.push({ kind: "bundler-missing", items: [BUNDLER_REL] });
  }

  // ── ④ 至少一个随 push 运行的 job 执行 npm run test:main ────────────────
  const ciAbs = join(root, CI_REL);
  if (!existsSync(ciAbs)) {
    structure.push(`找不到 ${CI_REL} —— 无法验证 selftest 是否随 push 运行。`);
    return { structure, problems, counts };
  }
  const ciLines = stripYamlComments(readFileSync(ciAbs, "utf8")).split("\n");
  const jobStarts = [];
  for (let i = 0; i < ciLines.length; i += 1) {
    if (/^ {2}[a-zA-Z0-9_-]+:\s*$/.test(ciLines[i])) jobStarts.push(i);
  }
  // 只认 YAML 的 run 指令；注释/步骤名里提到 test:main 不算接线（注释已剥）。
  // `main` 之后必须是非脚本名字符：`npm run test:main:subset` 不是 test:main（前缀误配）。
  const runRe = /^\s*(?:-\s*)?run:\s*npm run test:main(?![\w:-])/;
  const pushJobs = [];
  for (let i = 0; i < ciLines.length; i += 1) {
    if (!runRe.test(ciLines[i])) continue;
    const start = [...jobStarts].reverse().find((j) => j < i);
    if (start === undefined) {
      structure.push(
        `${CI_REL} 第 ${i + 1} 行的 \`npm run test:main\` 无法归属到任何 job（job 缩进/结构变了）—— 无法判断它是否随 push 运行（旧实现这里静默跳过）。`,
      );
      continue;
    }
    const end = jobStarts.find((j) => j > start) ?? ciLines.length;
    const block = ciLines.slice(start, end);
    const ifLine = block.map((l) => /^ {4}if:\s*(.+)$/.exec(l)).find(Boolean)?.[1] ?? null;
    if (!gateAllowsPush(ifLine)) continue;
    const jobName = ciLines[start].trim().replace(/:$/, "");
    if (!pushJobs.includes(jobName)) pushJobs.push(jobName);
  }
  counts.pushJobs = pushJobs;
  if (pushJobs.length === 0) {
    problems.push({ kind: "no-push-job", items: [] });
  }

  // ── 判据⑤（R7 第五轮）：renderer 类型检查**必须**是真门禁，不许退回 report 模式 ──
  //
  // 背景：`apps/executor-desktop/src/renderer/**`（28 文件 / 11,121 行）曾是**从未被
  // 类型检查、从未被执行**的区域（`tsconfig.selftest.json` 的 include 里 renderer 命中 0）。
  // 纳入后先以 `:report`（恒 exit 0）进门禁，清零后才翻成真门禁。
  // ⇒ 本判据守的是「**别在无声无息中把门禁退回观察模式**」—— 那会让 11k 行重新失明，
  // 而这**不会有任何测试变红**（report 模式永远绿）。同 `check-workflow-yaml` 的思路：
  // 判据要能发现"自己被关掉了"。
  const rendererRun = ciLines.filter((l) => /^\s*(?:-\s*)?run:\s*npm run typecheck:renderer\b/.test(l));
  counts.rendererGate = rendererRun.length;
  if (rendererRun.length === 0) {
    problems.push({ kind: "no-renderer-gate", items: [] });
  }
  for (const line of rendererRun) {
    if (/:report\b/.test(line)) {
      problems.push({ kind: "renderer-gate-downgraded", items: [line.trim()] });
    }
  }

  // ── ⑥ renderer 侧 selftest 接线（R-UX 实证，传递闭包）─────────────────────
  // 背景：`test:renderer` 依次跑 ui / renderer / local-agent 三个入口，入口之间与
  // 入口内部又互相 import（composer→slash-apply 等）。可达性按三个根做传递闭包，
  // 跟随静态/动态 import 与 for-of 数组；只盯单入口会把已被间接接线的 selftest 误判红。
  const testRenderer = pkg.scripts?.["test:renderer"];
  if (typeof testRenderer !== "string") {
    structure.push(`${PKG_REL} 里没有 \`test:renderer\` 脚本 —— renderer selftest 入口清单来源消失了（不是「都接好了」）。`);
  }
  const rendererDir = join(root, RENDERER_SRC_REL);
  let rendererFiles = [];
  if (!existsSync(rendererDir)) {
    structure.push(`读不到目录 ${RENDERER_SRC_REL} —— renderer 扫描面为 0（不是「renderer selftest 都没了」）。`);
  } else {
    rendererFiles = walkRenderer(rendererDir, rendererDir, []);
    counts.rendererFiles = rendererFiles.length;
    if (rendererFiles.length === 0) {
      structure.push(`一个 renderer selftest 都没扫到：${RENDERER_SRC_REL} —— 路径或后缀变了。`);
    } else if (rendererFiles.length < MIN_RENDERER_SELFTESTS) {
      structure.push(
        `只扫到 ${rendererFiles.length} 个 renderer *.selftest.mjs（下界 ${MIN_RENDERER_SELFTESTS}）—— 子树改名或大面积排除，判据不可信。`,
      );
    }
  }

  // 入口根：优先从 test:renderer 脚本里解析 `node <*.selftest.mjs>`；解析不到再退回显式清单。
  // 脚本里的入口路径有两种基线：
  //   · `src/renderer/...`（或全仓相对 apps/executor-desktop/src/renderer/…）→ 相对 renderer 根；
  //   · `tests/...`（app 根相对：desktop 集成级 selftest，如 local-workspace-tools）→ 相对 apps/executor-desktop。
  const DESKTOP_APP_REL = "apps/executor-desktop";
  const desktopAppDir = join(root, DESKTOP_APP_REL);
  const toDesktopAppRel = (rel) => {
    let n = normalizeRendererSpec(rel);
    const p = `${DESKTOP_APP_REL}/`;
    if (n.startsWith(p)) n = n.slice(p.length);
    return n;
  };
  const toRendererRel = (rel) => {
    let n = normalizeRendererSpec(rel);
    for (const p of [`${RENDERER_SRC_REL}/`, "src/renderer/"]) {
      if (n.startsWith(p)) { n = n.slice(p.length); break; }
    }
    return n;
  };
  // P-02：`node <path>` 只认「命令起点 / && || ; 之后」的真实 node 调用，
  // 不认 echo 等字符串里的路径子串（否则三个 `echo node …` 就能让判据假绿）。
  const NODE_SELFTEST_CMD_RE =
    /(?:^|&&|\|\||;)\s*node\s+([^\s&|;]*\.selftest\.mjs)(?![\w.-])/g;
  const rendererEntryRels = RENDERER_ENTRY_RELS.map((rel) => toRendererRel(rel));
  const rawScriptEntryRels = typeof testRenderer === "string"
    ? [...testRenderer.matchAll(NODE_SELFTEST_CMD_RE)].map((m) => m[1])
    : [];
  const scriptRendererEntryRels = rawScriptEntryRels
    .map((r) => toDesktopAppRel(r))
    .filter((r) => r.startsWith("src/renderer/"))
    .map((r) => r.slice("src/renderer/".length));
  const appEntryRels = rawScriptEntryRels
    .map((r) => toDesktopAppRel(r))
    .filter((r) => !r.startsWith("src/renderer/"));
  const entryRels = scriptRendererEntryRels.length > 0 ? scriptRendererEntryRels : rendererEntryRels;

  // 入口文件缺失 → 结构红（不是「都接好了」）。
  for (const rel of entryRels) {
    if (!existsSync(join(rendererDir, rel))) {
      structure.push(`读不到 renderer 入口 ${RENDERER_SRC_REL}/${rel} —— 无法核对 renderer selftest 接线（不是「都接好了」）。`);
    }
  }
  for (const rel of appEntryRels) {
    if (!existsSync(join(desktopAppDir, rel))) {
      structure.push(`读不到 desktop 入口 ${DESKTOP_APP_REL}/${rel} —— 无法核对 renderer selftest 接线（不是「都接好了」）。`);
    }
  }
  let rendererNotWired = [];
  let rendererNoSource = [];
  if (rendererFiles.length > 0 && structure.length === 0) {
    const { reachable, missing } = computeRendererReachable(rendererDir, entryRels, rendererFiles);
    rendererNotWired = rendererFiles.filter((f) => !reachable.has(f)).sort();
    rendererNoSource = [...new Set(missing)].sort();
  }
  if (rendererNotWired.length > 0) {
    problems.push({ kind: "renderer-not-wired", items: rendererNotWired });
  }
  if (rendererNoSource.length > 0) {
    problems.push({ kind: "renderer-no-source", items: rendererNoSource });
  }
  // test:renderer 必须真的用 `node` 执行每个显式入口根（echo 路径不算，缺一个就走不到对应闭包）。
  const escapeEntryRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const nodeEntryRe = (rel) =>
    new RegExp(
      `(?:^|&&|\\|\\||;)\\s*node\\s+(?:[^\\s&|;]*\\/)?${escapeEntryRe(rel)}(?![\\w.-])`,
    );
  const entryNotRun = rendererEntryRels.filter(
    (rel) => !(typeof testRenderer === "string" && nodeEntryRe(rel).test(testRenderer)),
  );
  if (entryNotRun.length > 0) {
    problems.push({ kind: "renderer-entry-not-run", items: entryNotRun });
  }

  return { structure, problems, counts };
}

// ── 自检（T4：全部跑真脚本子进程）─────────────────────────────────────────
const SELF = fileURLToPath(import.meta.url);

function argValue(argv, flag) {
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const at = argv.indexOf(flag);
  if (at >= 0 && at + 1 < argv.length) return argv[at + 1];
  return null;
}

// fixture 事实源：24 个 selftest（3 个在子目录里）+ 逐项列进 test:main。
const CASES = [
  ...["agent", "host", "ipc"].flatMap((dir) =>
    Array.from({ length: 3 }, (_, i) => `${dir}/case-${i}.selftest`),
  ),
  ...Array.from({ length: 15 }, (_, i) => `core/mod-${i}.selftest`),
];
const BUNDLER = "// fixture：preload 自包含打包器\n";

const desktopPkg = ({
  listed = CASES,
  buildMain = "tsc -p tsconfig.json && node scripts/bundle-preload.cjs",
  testRenderer = "node src/renderer/ui/ui.selftest.mjs && node src/renderer/renderer.selftest.mjs && node src/renderer/local-agent/local-agent.selftest.mjs",
} = {}) => ({
  name: "fixture-desktop",
  private: true,
  scripts: {
    "build:main": buildMain,
    "test:main":
      "npm run build:agent-worker && tsc -p tsconfig.selftest.json && " +
      listed.map((f) => `node dist-selftest/${f}.js`).join(" && "),
    "test:renderer": testRenderer,
  },
});

// fixture renderer 事实源：9 组纯逻辑 selftest（前 5 个走 for 循环数组，后 4 个直连 import），
// 与真实入口尾部的接线形态同构。
const RENDERER_ARRAY = [
  "pages/config/pure-logic.selftest.mjs",
  "pages/config/io-result.selftest.mjs",
  "pages/config/io-layer.selftest.mjs",
  "pages/config/config-source.selftest.mjs",
  "pages/config/writer-layer.selftest.mjs",
];
const RENDERER_DIRECT = [
  "pages/apps/apps-helpers.selftest.mjs",
  "pages/config/agent-matrix.selftest.mjs",
  "pages/history/history-nav.selftest.mjs",
  "pages/status/status-helpers.selftest.mjs",
];
const RENDERER_CASES = [...RENDERER_ARRAY, ...RENDERER_DIRECT];

/** 按「数组 + 直连」两种形态拼 fixture 三个入口源码（反证用例可分别裁掉一边）。 */
function rendererEntryFiles({ array = RENDERER_ARRAY, direct = RENDERER_DIRECT } = {}) {
  const arr = array.map((f) => `'./${f}'`).join(", ");
  const directLines = direct.map((f) => `await import('./${f}');`).join("\n");
  const mainSource = `for (const p of [${arr}]) await import(p);\n${directLines}\n`;
  return {
    [`${RENDERER_SRC_REL}/ui/ui.selftest.mjs`]: "",
    [`${RENDERER_SRC_REL}/renderer.selftest.mjs`]: mainSource,
    [`${RENDERER_SRC_REL}/local-agent/local-agent.selftest.mjs`]: "",
  };
}

/** 一段最小 ci.yml：push job（desktop-selftests）+ PR 门控 job（desktop-linux-bundle）。 */
const ciYaml = ({ pushStep = "npm run test:main", pushIf = null, dropPushJob = false, extra = [] } = {}) =>
  [
    "name: fixture",
    "on:",
    "  push:",
    "    branches: [develop]",
    "jobs:",
    ...(dropPushJob
      ? []
      : [
          "  desktop-selftests:",
          ...(pushIf ? [`    if: ${pushIf}`] : []),
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - uses: actions/checkout@v7",
          `      - run: ${pushStep}`,
          // 判据⑤ 的 fixture 基线：真门禁（**不是** :report）。反证用例会把它换成 :report。
          "      - run: npm run typecheck:renderer",
        ]),
    "  desktop-linux-bundle:",
    "    if: github.event_name == 'pull_request' || github.event_name == 'workflow_dispatch'",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: npm run test:main",
    ...extra,
    "",
  ].join("\n");

function desktopTree({
  selftests = CASES,
  rendererSelftests = RENDERER_CASES,
  rendererEntry,
  pkg,
  ci,
  drop = [],
} = {}) {
  const files = {
    [PKG_REL]: pkg ?? desktopPkg(),
    [CI_REL]: ci ?? ciYaml(),
    [BUNDLER_REL]: BUNDLER,
  };
  Object.assign(files, rendererEntry ?? rendererEntryFiles());
  for (const f of selftests) files[`${SRC_REL}/${f}.ts`] = "export const ok = true;\n";
  for (const f of rendererSelftests) files[`${RENDERER_SRC_REL}/${f}`] = "export const ok = true;\n";
  for (const d of drop) delete files[d];
  return files;
}

/**
 * 自检：13 条用例，全部 `spawn` 真脚本（`--root` 指向 fixture 树）。
 *
 * 旧版**没有 selftest**（模块级直接执行），所以「前缀误配」「只有 schedule 门控的
 * job 被当成随 push 运行」「run 行归属不到 job 时静默跳过」三处假绿都没被钉住。
 */
export function selftest() {
  const cases = [];
  const subprocess = (name, files, expect) => {
    cases.push({
      name,
      fn: () => {
        const repo = makeFixtureRepo(files, { prefix: "desktop-selftests-selftest-" });
        try {
          expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
            ...expect,
            withinMs: 1000,
            label: name,
          });
        } finally {
          repo.cleanup();
        }
      },
    });
  };

  subprocess("① 干净树：24 项全部在 test:main、build:main 已接打包、有 push job → 绿", desktopTree(), {
    code: 0,
    contains: [
      `desktop 脚本接线一致：${CASES.length} 个 main selftest 全部在 test:main 中且都有源文件`,
      "build:main 已接 preload 自包含打包",
      "push 触发 job：desktop-selftests",
    ],
    absent: ["结构错误", "没有被 test:main 执行", "没有源文件"],
  });

  subprocess(
    "② selftest 没被 test:main 执行（漏列 agent/case-0）→ 红并点名",
    desktopTree({ pkg: desktopPkg({ listed: CASES.filter((c) => c !== "agent/case-0.selftest") }) }),
    {
      code: 1,
      contains: ["1 个 selftest **没有被 test:main 执行**", "src/main/agent/case-0.selftest.ts"],
      absent: ["脚本接线一致"],
    },
  );

  subprocess(
    "③ test:main 列了没有源文件的项（删了 selftest 忘删清单）→ 红",
    desktopTree({ pkg: desktopPkg({ listed: [...CASES, "ghost/missing.selftest"] }) }),
    {
      code: 1,
      contains: ["1 个**没有源文件**的 selftest", "dist-selftest/ghost/missing.selftest.js"],
      absent: ["脚本接线一致"],
    },
  );

  subprocess(
    "④ build:main 没接 bundle-preload.cjs → 红",
    desktopTree({ pkg: desktopPkg({ buildMain: "tsc -p tsconfig.json" }) }),
    {
      code: 1,
      contains: ["build:main 没有接 preload 自包含打包", "scripts/bundle-preload.cjs"],
      absent: ["脚本接线一致"],
    },
  );

  subprocess(
    "⑤ build:main 写着打包器但文件不存在 → 红",
    desktopTree({ drop: [BUNDLER_REL] }),
    {
      code: 1,
      contains: ["bundle-preload.cjs", "不存在"],
      absent: ["脚本接线一致"],
    },
  );

  subprocess(
    "⑥ 只有 PR/手动门控的 job 跑 test:main → 红（判据④）",
    desktopTree({ ci: ciYaml({ dropPushJob: true }) }),
    {
      code: 1,
      contains: ["没有任何**随 push 运行**的 CI job 执行 `npm run test:main`", "desktop-selftests"],
      absent: ["脚本接线一致"],
    },
  );

  // ⑦ 修掉的假绿（前缀误配）：CI 只跑 `npm run test:main:subset`，旧实现的 `\b` 会命中
  subprocess(
    "⑦ 【反证·前缀误配】CI 只跑 `npm run test:main:subset` → 不算跑了 test:main，红",
    desktopTree({ ci: ciYaml({ pushStep: "npm run test:main:subset" }) }),
    { code: 1, contains: ["没有任何**随 push 运行**的 CI job 执行"], absent: ["脚本接线一致"] },
  );

  // ⑧ 修掉的假绿（门控识别）：只在 schedule 上跑的 job 不算「随 push 运行」
  subprocess(
    "⑧ 【反证·门控】push job 的 if 只在 schedule 上成立 → 不算随 push，红",
    desktopTree({ ci: ciYaml({ pushIf: "github.event_name == 'schedule'" }) }),
    { code: 1, contains: ["没有任何**随 push 运行**的 CI job 执行"], absent: ["脚本接线一致"] },
  );

  subprocess(
    "⑨ [反证·门控] if 是「不等于 schedule」的否定式 → 仍算随 push，绿",
    desktopTree({ ci: ciYaml({ pushIf: "github.event_name != 'schedule'" }) }),
    { code: 0, contains: ["push 触发 job：desktop-selftests"], absent: ["结构错误"] },
  );

  // ⑩ 修掉的假绿（continue 跳块）：run 行归属不到任何 job → 结构红，不再静默跳过
  subprocess(
    "⑩ 【反证·continue 跳块】run 行在 jobs 之外（归属不到 job）→ 结构红",
    desktopTree({
      ci: [
        "name: fixture",
        "on: push",
        "      - run: npm run test:main",
        "jobs:",
        "  desktop-selftests:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: npm run test:renderer",
        "",
      ].join("\n"),
    }),
    { code: 1, contains: ["结构错误", "无法归属到任何 job"], absent: ["脚本接线一致"] },
  );

  subprocess(
    "⑪ 【反证·扫描面】只剩 3 个 selftest → 结构红",
    desktopTree({ selftests: CASES.slice(0, 3), pkg: desktopPkg({ listed: CASES.slice(0, 3) }) }),
    { code: 1, contains: ["结构错误", `只扫到 3 个 *.selftest.ts（下界 ${MIN_SELFTESTS}）`], absent: ["脚本接线一致"] },
  );

  subprocess(
    "⑫ 【反证·解析失败】test:main 改成通配（解析不到任何项）→ 结构红",
    desktopTree({
      pkg: {
        name: "fixture-desktop",
        private: true,
        scripts: {
          "build:main": "tsc -p tsconfig.json && node scripts/bundle-preload.cjs",
          "test:main": "node scripts/run-selftests.mjs --all",
        },
      },
    }),
    { code: 1, contains: ["结构错误", "解析不到任何 `dist-selftest/*.js` 项"], absent: ["脚本接线一致"] },
  );

  subprocess("⑬ 事实源缺失（package.json 被删）→ 结构红且不崩栈", desktopTree({ drop: [PKG_REL] }), {
    code: 1,
    contains: ["结构错误", `读不到/解析不了 ${PKG_REL}`],
    absent: ["脚本接线一致", "Error:", "\n    at "],
  });

  subprocess(
    "⑭ 事实源缺失（src/main 目录整个不在）→ 结构红且点名路径",
    desktopTree({ selftests: [], pkg: desktopPkg({ listed: CASES }) }),
    { code: 1, contains: ["结构错误", `读不到目录 ${SRC_REL}`], absent: ["脚本接线一致", "Error:", "\n    at "] },
  );

  // ── 判据⑤ 的两条反证（R7 第五轮）────────────────────────────────────────
  subprocess(
    "⑮ [反证·判据⑤] renderer 门禁被退回 :report 模式 → 红（否则 11k 行静默失明）",
    desktopTree({ ci: ciYaml({ pushStep: "npm run test:main" }).replace(
      "      - run: npm run typecheck:renderer\n",
      "      - run: npm run typecheck:renderer:report\n",
    ) }),
    { code: 1, contains: ["report 模式", "typecheck:renderer:report"], absent: ["脚本接线一致"] },
  );

  subprocess(
    "⑯ [反证·判据⑤] ci.yml 里根本没有 renderer 类型检查 → 红",
    desktopTree({ ci: ciYaml().replace("      - run: npm run typecheck:renderer\n", "") }),
    { code: 1, contains: ["没有任何 `npm run typecheck:renderer`"], absent: ["脚本接线一致"] },
  );

  // ── 判据⑥ 的用例：renderer 侧 selftest 接线（传递闭包）────────────────────
  subprocess("⑰ 正例：renderer 9 组全部被入口闭包加载、test:renderer 执行入口 → 绿", desktopTree(), {
    code: 0,
    contains: [
      `${CASES.length} 个 main selftest 全部在 test:main 中且都有源文件`,
      `12 个 selftest 全部被入口加载`,
    ],
    absent: ["结构错误", "没有被任何入口闭包接线", "没有源文件"],
  });

  subprocess(
    "⑱ 【反证·直连 import】删掉 apps-helpers 那条直连 await import → 红并点名",
    desktopTree({
      rendererEntry: rendererEntryFiles({
        direct: RENDERER_DIRECT.filter((f) => f !== "pages/apps/apps-helpers.selftest.mjs"),
      }),
    }),
    {
      code: 1,
      contains: [
        "1 个 renderer selftest **没有被任何入口闭包接线**",
        "src/renderer/pages/apps/apps-helpers.selftest.mjs",
      ],
      absent: ["全部被入口加载"],
    },
  );

  subprocess(
    "⑲ 【反证·for 数组】for 循环数组删掉 writer-layer 一项 → 红并点名",
    desktopTree({
      rendererEntry: rendererEntryFiles({
        array: RENDERER_ARRAY.filter((f) => f !== "pages/config/writer-layer.selftest.mjs"),
      }),
    }),
    {
      code: 1,
      contains: ["writer-layer.selftest.mjs"],
      absent: ["全部被入口加载"],
    },
  );

  subprocess(
    "⑳ 【反证·孤儿】fixture 放一个未接线的 renderer selftest → 红",
    desktopTree({
      rendererSelftests: [...RENDERER_CASES, "pages/ghost/orphan.selftest.mjs"],
    }),
    {
      code: 1,
      contains: ["orphan.selftest.mjs"],
      absent: ["全部被入口加载"],
    },
  );

  subprocess(
    "㉑ 【反证·入口未执行】test:renderer 不跑任何入口 → 红",
    desktopTree({ pkg: desktopPkg({ testRenderer: "echo renderer-selftest" }) }),
    {
      code: 1,
      contains: ["test:renderer", "没有执行入口"],
      absent: ["全部被入口加载"],
    },
  );

  subprocess(
    "㉒ 【反证·接线无源】入口接线了一个不存在的 selftest → 红",
    desktopTree({
      rendererEntry: rendererEntryFiles({
        direct: [...RENDERER_DIRECT, "pages/ghost/missing.selftest.mjs"],
      }),
    }),
    {
      code: 1,
      contains: ["missing.selftest.mjs", "没有源文件"],
      absent: ["全部被入口加载"],
    },
  );

  subprocess(
    "㉓ 【结构红】renderer 入口文件整个缺失 → 结构红且不崩栈",
    desktopTree({ drop: [RENDERER_ENTRY_REL] }),
    {
      code: 1,
      contains: ["结构错误", `读不到 renderer 入口 ${RENDERER_ENTRY_REL}`],
      absent: ["脚本接线一致", "Error:", "\n    at "],
    },
  );

  // ㉔ 【正例·传递闭包】renderer 入口间接 import local-agent 入口，后者再 import
  // 深层 selftest —— 闭包必须沿两条边都跟到，不能只认单入口直连。
  subprocess(
    "㉔ 【正例·传递闭包】跨入口链式 import 仍算可达 → 绿",
    desktopTree({
      rendererSelftests: [...RENDERER_CASES, "pages/closure/deep.selftest.mjs"],
      rendererEntry: {
        [`${RENDERER_SRC_REL}/ui/ui.selftest.mjs`]: "",
        [`${RENDERER_SRC_REL}/renderer.selftest.mjs`]:
          rendererEntryFiles()[`${RENDERER_SRC_REL}/renderer.selftest.mjs`] +
          "await import('./local-agent/local-agent.selftest.mjs');\n",
        [`${RENDERER_SRC_REL}/local-agent/local-agent.selftest.mjs`]: "await import('../pages/closure/deep.selftest.mjs');\n",
      },
    }),
    {
      code: 0,
      contains: ["全部被入口加载"],
      absent: ["结构错误", "没有被任何入口闭包接线", "没有源文件"],
    },
  );

  // ㉕ P-02 反证：三个入口路径只出现在 echo 里（子串判断会全绿），逐入口 node 命令判据必须红。
  subprocess(
    "㉕ 【反证·echo 假绿】test:renderer 只 echo 三个入口路径（没真跑 node）→ 红并点名 renderer-entry-not-run",
    desktopTree({
      pkg: desktopPkg({
        testRenderer:
          "echo node src/renderer/ui/ui.selftest.mjs && " +
          "echo node src/renderer/renderer.selftest.mjs && " +
          "echo node src/renderer/local-agent/local-agent.selftest.mjs",
      }),
    }),
    {
      code: 1,
      contains: ["renderer-entry-not-run", "没有执行入口"],
      absent: ["全部被入口加载"],
    },
  );

  const failed = reportCases(cases, { title: "check-desktop-selftests-wired selftest" });
  if (failed > 0) process.exit(1);
}

// ── CLI ────────────────────────────────────────────────────────────────────
const isMain =
  process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop());
if (isMain) {
  if (process.argv.includes("--selftest")) {
    selftest();
  } else {
    const root = resolve(argValue(process.argv, "--root") ?? process.cwd());
    const { structure, problems, counts } = check({ root });

    if (structure.length > 0) {
      console.error("");
      console.error("✖ desktop 脚本接线守卫结构错误（判据本身不可信）：");
      for (const e of structure) console.error("  · " + e);
      console.error("");
      process.exit(1);
    }

    if (problems.length > 0) {
      console.error("");
      for (const p of problems) {
        if (p.kind === "not-run") {
          console.error("✖ " + p.items.length + " 个 selftest **没有被 test:main 执行**：");
          for (const f of p.items) console.error("  · src/main/" + f + ".ts");
        } else if (p.kind === "no-source") {
          console.error("✖ test:main 列了 " + p.items.length + " 个**没有源文件**的 selftest：");
          for (const f of p.items) console.error("  · dist-selftest/" + f + ".js");
        } else if (p.kind === "build-main") {
          console.error("✖ build:main 没有接 preload 自包含打包（scripts/bundle-preload.cjs）。");
          console.error("  沙箱 preload 只能 require('electron') 这类受限模块，相对 require 会导致");
          console.error("  整个 preload 加载失败（window.electronAPI 消失 → 界面落进错误边界）。");
          console.error("  修法：build:main = \"tsc -p tsconfig.json && node scripts/bundle-preload.cjs\"。");
        } else if (p.kind === "bundler-missing") {
          console.error("✖ build:main 引用的 " + p.items[0] + " 不存在 —— 打包步骤会直接失败（不是「已接线」）。");
        } else if (p.kind === "no-renderer-gate") {
          console.error("✖ ci.yml 里没有任何 `npm run typecheck:renderer` 步骤。");
          console.error("  renderer（28 文件 / 11,121 行）在纳入类型检查之前**从未被检查过**");
          console.error("  （tsconfig.selftest.json 的 include 里 renderer 命中 0、vite 只转译不检查）。");
          console.error("  修法：在 desktop-selftests job 加 `npm run typecheck:renderer`（真门禁）。");
        } else if (p.kind === "renderer-gate-downgraded") {
          console.error("✖ renderer 类型检查被退回 **report 模式**：" + p.items[0]);
          console.error("  `:report` 恒 exit 0 ⇒ 门禁永远绿 ⇒ 那 11k 行重新失明，");
          console.error("  而且**不会有任何测试变红**（report 模式永远绿）。");
          console.error("  修法：改回 `npm run typecheck:renderer`。");
        } else if (p.kind === "renderer-not-wired") {
          console.error("✖ " + p.items.length + " 个 renderer selftest **没有被任何入口闭包接线**：");
          for (const f of p.items) console.error("  · src/renderer/" + f);
          console.error("  修法：在 ui / renderer / local-agent 入口的 for 循环数组或直连 await import 里补上对应说明符。");
        } else if (p.kind === "renderer-no-source") {
          console.error("✖ 入口闭包接线了 " + p.items.length + " 个**没有源文件**的 renderer selftest：");
          for (const f of p.items) console.error("  · src/renderer/" + f);
          console.error("  修法：删掉入口里失效的 import，或补回源文件。");
        } else if (p.kind === "renderer-entry-not-run") {
          console.error("✖ `test:renderer` 没有执行入口（renderer-entry-not-run）：" + p.items.map((f) => "src/renderer/" + f).join(", "));
          console.error("  修法：test:renderer 必须依次 `node` 三个入口（ui / renderer / local-agent 的 .selftest.mjs）。");
        } else if (p.kind === "no-push-job") {
          console.error("✖ 没有任何**随 push 运行**的 CI job 执行 `npm run test:main`。");
          console.error("  现状：test:main 只挂在 pull_request / workflow_dispatch / schedule 门控的 job 上，");
          console.error("  而本仓常规路径是直接 push develop——" + counts.files + " 个 selftest 在主干上零覆盖。");
          console.error("  修法：保留一个不加 `if`（或 if 含 push 语义）的 job 跑 npm run test:main");
          console.error("  （见 ci.yml 的 desktop-selftests）。");
        }
      }
      console.error("");
      console.error("  修法：改 apps/executor-desktop/package.json 的 test:main 清单（补上/删掉对应项）。");
      console.error("  删 selftest 时记得同步删清单，否则命令会在 CI 里 ENOENT。");
      process.exit(1);
    }

    console.log(
      "✔ desktop 脚本接线一致：" +
        counts.files +
        " 个 main selftest 全部在 test:main 中且都有源文件；build:main 已接 preload 自包含打包；" +
        "renderer " +
        counts.rendererFiles +
        " 个 selftest 全部被入口加载；push 触发 job：" + counts.pushJobs.join(", ") + "。",
    );
  }
}
