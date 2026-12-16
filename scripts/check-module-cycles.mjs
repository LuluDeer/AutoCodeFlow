#!/usr/bin/env node
/**
 * ARCH-01/02/03 配套：admin-api 模块依赖环守卫。
 *
 * ## 为什么需要它
 *
 * 台账 ARCH-01/02/03：编排↔employee、task↔executor、agent↔sop 三条边界靠
 * forwardRef 与跨模块直注 service 解耦成环。模块图上的有向环意味着装配期
 * 循环依赖、单测/启动顺序敏感、边界随时可能重新缠上。本守卫把模块 import 边
 * 还原成有向图并统计环，作为后续重构的棘轮：环数不得超过基线。
 *
 * ## 边口径（如实定义）
 *
 * 显式边：解析 `apps/admin-api/src/modules` 目录下各 `*.module.ts` 的
 * `@Module({ imports: [...] })` 数组，数组里出现的模块类（含
 * `forwardRef(() => XModule)` 包裹）即产生一条「当前模块 → 被 import 模块」
 * 的有向边。模块类由文件顶部 `import { X } from "…"` 语句解析到具体模块文件。
 *
 * 隐含边（@Global）：被 `@Global()` 标注的模块，其 provider 对全进程可见；
 * 本守卫把「某 module.ts 文件顶部 import 了属于某 @Global 模块目录下的
 * service/controller」也记一条显式边，避免 @Global 注入把边藏起来。
 *
 * 不计入：跨模块直接 import 实体 / 常量 / 工具函数（无 DI 装配耦合）；
 * 测试文件（`__tests__/`、`*.spec.ts`、`test/`）。
 *
 * ## 判据
 *
 * 有向环（Tarjan SCC 产出的 size≥2 强连通分量，或自环）条数 ≤ `--max-rings`
 * （默认 1，即解耦后预期仅剩 scheduler↔task 一条）。超出 ⇒ exit 1 并逐条列出
 * 环链路。
 *
 * 用法：
 *   node scripts/check-module-cycles.mjs [--root <dir>] [--max-rings <n>]
 *   node scripts/check-module-cycles.mjs --selftest
 */
import {
  readFileSync,
  readdirSync,
  statSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainEntry } from "./lib/script-entry.mjs";
import { printCoverageBanner } from "./lib/agent-coverage.mjs";

// 覆盖计数：自检用例注册助手 `check` 的调用点数。
printCoverageBanner(import.meta.url, "check");

const SELF = fileURLToPath(import.meta.url);
const HERE = dirname(SELF);
export const DEFAULT_ROOT = resolve(HERE, "..");

const MODULES_REL = ["apps", "admin-api", "src", "modules"];

/** 递归收集目录下匹配 `*.module.ts` 的文件。 */
export function discoverModuleFiles(root) {
  const base = resolve(root, ...MODULES_REL);
  const out = [];
  if (!statSafe(base)) return out;
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (entry.endsWith(".module.ts")) out.push(full);
    }
  };
  walk(base);
  return out;
}

function statSafe(p) {
  try {
    statSync(p);
    return true;
  } catch {
    return false;
  }
}

/** 解析一条 `import { A, B } from "./x"`（或默认导入）为标识符→源码路径。 */
function parseTopImports(text, file) {
  const map = new Map();
  const re = /import\s+(?:type\s+)?(?:\{([^}]*)\}|(\w+))\s+from\s+"([^"]+)"/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const [, named, defaultName, spec] = m;
    const source = resolve(dirname(file), spec);
    const add = (id) => {
      const clean = id.trim().replace(/^type\s+/, "").trim();
      if (!clean) return;
      const as = clean.split(/\s+as\s+/);
      map.set(as[as.length - 1].trim(), source);
    };
    if (named) named.split(",").forEach(add);
    if (defaultName) add(defaultName);
  }
  return map;
}

/** 从模块文件文本里取 @Module 装饰的类名。 */
function parseModuleClassName(text) {
  const classRe = /export\s+class\s+(\w+)/;
  const m = text.match(classRe);
  return m ? m[1] : null;
}

/** 按括号深度提取 `imports: [ … ]` 数组内容（嵌套 forFeature/registerQueue 不截断）。 */
function extractArrayBlock(text, key) {
  const keyIdx = text.indexOf(`${key}:`);
  if (keyIdx < 0) return null;
  const start = text.indexOf("[", keyIdx);
  if (start < 0) return null;
  let depth = 0;
  let inStr = null;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inStr) {
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return text.slice(start + 1, i);
    }
  }
  return null;
}

/** 去掉行注释与块注释（注释里提到的模块名不得计为依赖边）。 */
function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
}

/** 解析 `@Module({ imports: [ … ] })` 数组里出现的模块标识符。 */
function parseImportIdentifiers(text) {
  const block = stripComments(extractArrayBlock(text, "imports") ?? "");
  const ids = new Set();
  const refRe = /forwardRef\(\s*\(\s*\)\s*=>\s*(\w+)\s*\)|(\b\w+\b)/g;
  let m;
  while ((m = refRe.exec(block)) !== null) {
    const id = m[1] ?? m[2];
    if (!id) continue;
    if (["Module", "registerQueue", "forFeature", "forRoot"].includes(id)) continue;
    ids.add(id);
  }
  return [...ids];
}

/** 去掉路径后缀 / 索引，便于把 import 源码路径匹配到模块文件。 */
function normalizeSourcePath(p) {
  return p.replace(/\.ts$/, "").replace(/\/index$/, "");
}

/**
 * 解析模块图。
 * @returns {{ nodes: string[], edges: Array<[string,string]>, rings: string[][] }}
 */
export function buildGraph(root) {
  const files = discoverModuleFiles(root);
  const byFile = new Map(); // file -> record
  const fileByIdent = new Map(); // 标识符 -> module file

  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const className = parseModuleClassName(text);
    const sourceImports = parseTopImports(text, file);
    const isGlobal = /@Global\(\s*\)/.test(text);
    const rec = { file, className, sourceImports, isGlobal, edges: [] };
    byFile.set(file, rec);
    if (className) fileByIdent.set(className, file);
  }

  // 标识符 → 模块文件：先按类名，再按源码路径归一匹配。
  const resolveIdent = (ident, sourceImports) => {
    if (fileByIdent.has(ident)) return fileByIdent.get(ident);
    const source = sourceImports.get(ident);
    if (!source) return null;
    const norm = normalizeSourcePath(source);
    for (const f of files) {
      if (normalizeSourcePath(f) === norm) return f;
    }
    return null;
  };

  const globalDirs = [...byFile.values()]
    .filter((r) => r.isGlobal)
    .map((r) => dirname(r.file));

  const edges = [];
  for (const rec of byFile.values()) {
    const text = readFileSync(rec.file, "utf8");
    const idents = parseImportIdentifiers(text);
    for (const ident of idents) {
      const target = resolveIdent(ident, rec.sourceImports);
      if (target && target !== rec.file) {
        rec.edges.push(target);
        edges.push([rec.file, target]);
      }
    }
    // 隐含边：module.ts 顶部 import 了落在 @Global 模块目录下的文件。
    for (const [ident, source] of rec.sourceImports) {
      const inGlobal = globalDirs.some((dir) => source.startsWith(dir + "/"));
      if (inGlobal) {
        const target = resolveIdent(ident, rec.sourceImports);
        if (target && target !== rec.file && !rec.edges.includes(target)) {
          rec.edges.push(target);
          edges.push([rec.file, target]);
        }
      }
    }
  }

  const nodes = files;
  const rings = findRings(nodes, edges);
  return { nodes, edges, rings, byFile };
}

/** Tarjan SCC：返回 size≥2 的强连通分量 + 自环，每条环给一条可读链路。 */
export function findRings(nodes, edges) {
  const adj = new Map(nodes.map((n) => [n, []]));
  const selfLoops = new Set();
  for (const [a, b] of edges) {
    if (a === b) selfLoops.add(a);
    adj.get(a).push(b);
  }

  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  let idx = 0;
  const sccs = [];

  const strongconnect = (v) => {
    index.set(v, idx);
    low.set(v, idx);
    idx += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!index.has(w)) {
        strongconnect(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), index.get(w)));
      }
    }
    if (low.get(v) === index.get(v)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      sccs.push(scc);
    }
  };

  for (const n of nodes) {
    if (!index.has(n)) strongconnect(n);
  }

  const rings = [];
  for (const scc of sccs) {
    if (scc.length >= 2) {
      rings.push(describeRing(scc, adj));
    }
  }
  for (const self of selfLoops) {
    rings.push([relative(DEFAULT_ROOT, self)]);
  }
  return rings;
}

/** 给一个强连通分量挑一条代表性环链路（DFS 回到起点）。 */
function describeRing(scc, adj) {
  const start = scc[0];
  const path = [start];
  const visited = new Set([start]);
  const dfs = (cur) => {
    for (const next of adj.get(cur) ?? []) {
      if (!scc.includes(next)) continue;
      if (next === start && path.length >= 2) {
        path.push(next);
        return true;
      }
      if (!visited.has(next)) {
        visited.add(next);
        path.push(next);
        if (dfs(next)) return true;
        path.pop();
      }
    }
    return false;
  };
  dfs(start);
  return path.map((p) => relative(DEFAULT_ROOT, p));
}

/** 守卫主流程：返回退出码与报告文本。 */
export function check({ root = DEFAULT_ROOT, maxRings = 1 } = {}) {
  const { rings } = buildGraph(root);
  const lines = [];
  lines.push(`模块依赖环检查：环数 ${rings.length}（基线 ≤ ${maxRings}）`);
  rings.forEach((ring, i) => {
    lines.push(`  环 ${i + 1}: ${ring.join(" → ")}`);
  });
  const ok = rings.length <= maxRings;
  return { code: ok ? 0 : 1, report: lines.join("\n"), rings };
}

function parseArgv(argv) {
  const opts = { root: DEFAULT_ROOT, maxRings: 1, selftest: false };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--selftest") opts.selftest = true;
    else if (a === "--root") opts.root = argv[(i += 1)];
    else if (a === "--max-rings") opts.maxRings = Number(argv[(i += 1)]);
  }
  return opts;
}

// ── selftest（黑盒子进程）─────────────────────────────────────────────

function makeFixture(files) {
  const dir = mkdtempSync("module-cycles-");
  const base = join(dir, ...MODULES_REL);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(base, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const mod = (name, imports = [], extra = "") => `
import { Module } from "@nestjs/common";
${imports.map((imp, i) => `import { ${imp} } from "../${imp.toLowerCase()}/${imp}.module";`).join("\n")}
@Module({ imports: [${imports.join(", ")}] })
export class ${name} ${extra}
`;

function selftest() {
  const cases = [];
  const check = (label, ok, detail) => cases.push({ label, ok, detail });

  // ① 干净基线：A → B 单向，无环 ⇒ exit 0。
  {
    const fixture = makeFixture({
      "b/B.module.ts": mod("BModule"),
      "a/A.module.ts": mod("AModule", ["BModule"]),
    });
    const r = spawnSync(process.execPath, [SELF, "--root", fixture.dir, "--max-rings", "0"], {
      encoding: "utf8",
    });
    check("clean baseline exits 0", r.status === 0, r.stdout + r.stderr);
    fixture.cleanup();
  }

  // ② 含环：A → B → A ⇒ exit 1。
  {
    const fixture = makeFixture({
      "a/A.module.ts": mod("AModule", ["BModule"]),
      "b/B.module.ts": mod("BModule", ["AModule"]),
    });
    const r = spawnSync(process.execPath, [SELF, "--root", fixture.dir, "--max-rings", "0"], {
      encoding: "utf8",
    });
    check("cycle exits 1", r.status === 1 && /环 1/.test(r.stdout + r.stderr), r.stdout + r.stderr);
    fixture.cleanup();
  }

  // ③ 注入一条反边：X → Y 单向，额外 Y → X 反边闭合 ⇒ exit 1。
  {
    const fixture = makeFixture({
      "y/Y.module.ts": mod("YModule", ["XModule"]),
      "x/X.module.ts": mod("XModule", ["YModule"]),
    });
    const r = spawnSync(process.execPath, [SELF, "--root", fixture.dir, "--max-rings", "0"], {
      encoding: "utf8",
    });
    check("injected reverse edge exits 1", r.status === 1, r.stdout + r.stderr);
    fixture.cleanup();
  }

  let failed = 0;
  for (const c of cases) {
    console.log(`${c.ok ? "✔" : "✘"} ${c.label}`);
    if (!c.ok) {
      failed += 1;
      console.log(c.detail);
    }
  }
  if (failed) {
    console.error(`selftest 失败 ${failed} 条`);
    process.exit(1);
  }
  console.log("selftest 全部通过");
  process.exit(0);
}

function main() {
  const opts = parseArgv(process.argv);
  if (opts.selftest) {
    selftest();
    return;
  }
  const { code, report } = check(opts);
  console.log(report);
  process.exit(code);
}

if (isMainEntry(import.meta.url)) main();
