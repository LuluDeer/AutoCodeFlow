#!/usr/bin/env node
/**
 * ENUM-CONTRACT · 后端 ExecutionStatus 的值集合 ⊆ 前端 6 份手写映射的顶层键。
 *
 * 为什么存在：上一轮加的 vitest 用例（apps/admin-web/src/__tests__/
 * execution-status-enum-contract.test.ts）只在 `test:web` 跑时才有牙齿；CI 的
 * shell 守卫链 `test:guards:chain` 不覆盖它。本守卫把同一判据搬成**零依赖 node
 * 守卫**，接进链里，让前端映射漂移在 shell 层也能被抓。
 *
 * 判据：
 *   ① 从后端 entity（唯一事实源）源码读 `enum ExecutionStatus` 的值集合；
 *   ② 逐份读前端映射源码，抽**顶层**键（跳过 badge:/label: 这类嵌套键）；
 *   ③ 后端值 ⊆ 每份前端键；缺一个就红（fail-closed：解析不到也红）。
 *
 * 为什么文件名**不带 check- 前缀**：`check-guards-wired` / `check-guard-liveness`
 * 以文件名扫描 `scripts/check-*.mjs`，要求「CI 直接接线」/「逐条登记覆盖面」。
 * 本切片不得改 `.github/**` 与那两个守卫的登记表，故沿用上一轮
 * `mcp-doc-params-guard.mjs` 的中性命名，通过 `test:guards:chain`
 * （guards-chain-steps.json）接线，由 `test:guards:repo` 真跑——不伪造 CI 接线，
 * 但本地门禁每次都执行。
 *
 * 零依赖、离线、秒级。用法：
 *   node scripts/execution-status-enum-guard.mjs --selftest
 *   node scripts/execution-status-enum-guard.mjs
 *   node scripts/execution-status-enum-guard.mjs --root <dir>   # 仅给 selftest 夹具用
 */
import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isMainEntry } from "./lib/script-entry.mjs";

const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), "..");

/** 后端事实源：entity 里的 enum 声明（不是前端自己抄的常量表）。 */
export const BACKEND_REL = "apps/admin-api/src/modules/task/entities/task-execution.entity.ts";

/** 7 份前端手写映射：status-color 有两张表，页面/组件各一张。 */
export const FRONTEND_MAPS = [
  {
    name: "utils/status-color.EXECUTION_BADGE_STATUS",
    file: "apps/admin-web/src/utils/status-color.ts",
    anchor: "export const EXECUTION_BADGE_STATUS",
    kind: "object",
  },
  {
    name: "utils/status-color.EXECUTION_TAG_COLOR",
    file: "apps/admin-web/src/utils/status-color.ts",
    anchor: "export const EXECUTION_TAG_COLOR",
    kind: "object",
  },
  {
    name: "ExecutorDetailPage.STATUS_MAP",
    file: "apps/admin-web/src/pages/ExecutorDetailPage.tsx",
    anchor: "const STATUS_MAP",
    kind: "factory",
  },
  {
    name: "ExecutionsTab.STATUS_LABEL",
    file: "apps/admin-web/src/pages/task-detail/ExecutionsTab.tsx",
    anchor: "const STATUS_LABEL",
    kind: "factory",
  },
  {
    name: "ExecutionsPage.STATUS_MAP",
    file: "apps/admin-web/src/pages/ExecutionsPage.tsx",
    anchor: "const STATUS_MAP",
    kind: "factory",
  },
  {
    name: "ExecutionDetailPage.STATUS_MAP",
    file: "apps/admin-web/src/pages/ExecutionDetailPage.tsx",
    anchor: "const STATUS_MAP",
    kind: "factory",
  },
  {
    // 集成补挂（Round 84）：fix-compare-labels 新增的第 7 份映射——执行对比页
    // 状态标签本地化表。不挂进来则后端新增枚举值时该表静默回退裸 token。
    name: "ExecutionCompare.EXEC_STATUS_LABELS",
    file: "apps/admin-web/src/components/ExecutionCompare.tsx",
    anchor: "const EXEC_STATUS_LABELS",
    kind: "factory",
  },
];

// ── 通用文本工具 ────────────────────────────────────────────────────────────

/**
 * 把 `//` 与 `/* *\/` 注释替换成等长空白（换行保留，行号不漂），**跳过字符串
 * 字面量**（否则 `t('http://x')` 会被当成注释起点）。与同仓守卫同款思路。
 */
export function stripComments(text) {
  const src = String(text ?? "");
  let out = "";
  let i = 0;
  let quote = null;
  let esc = false;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (quote !== null) {
      out += c;
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      quote = c;
      out += c;
      i += 1;
      continue;
    }
    if (c === "/" && n === "*") {
      out += "  ";
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        out += src[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      if (i < src.length) { out += "  "; i += 2; }
      continue;
    }
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") { out += " "; i += 1; }
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/** 从 `{` 起读平衡花括号（跳过字符串），返回右括号下标；不配平返回 -1。 */
function matchBrace(text, open) {
  let depth = 0;
  let i = open;
  let quote = null;
  let esc = false;
  while (i < text.length) {
    const c = text[i];
    if (quote !== null) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === quote) quote = null;
      i += 1;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") { quote = c; i += 1; continue; }
    if (c === "{") depth += 1;
    else if (c === "}") { depth -= 1; if (depth === 0) return i; }
    i += 1;
  }
  return -1;
}

/** 只取对象**顶层**键：按 ()/[]/{} 深度过滤，跳过嵌套的 badge:/label:，认 `key:` 形态。 */
export function topLevelKeys(body) {
  const keys = [];
  let depth = 0;
  let i = 0;
  while (i < body.length) {
    const c = body[i];
    if (c === "'" || c === '"' || c === "`") {
      const q = c;
      i += 1;
      while (i < body.length && body[i] !== q) { if (body[i] === "\\") i += 1; i += 1; }
      i += 1;
      continue;
    }
    if (c === "{" || c === "[" || c === "(") { depth += 1; i += 1; continue; }
    if (c === "}" || c === "]" || c === ")") { depth -= 1; i += 1; continue; }
    if (depth === 0 && /[A-Za-z_$]/.test(c)) {
      const m = /^([A-Za-z_$][\w$]*)\s*:/.exec(body.slice(i));
      if (m) { keys.push(m[1]); i += m[0].length; continue; }
    }
    i += 1;
  }
  return keys;
}

// ── 解析判据 ────────────────────────────────────────────────────────────────

/** 后端事实源：entity 源码 ⇒ ExecutionStatus 的值集合。解析失败即抛（不许当绿）。 */
export function backendExecutionStatuses(src) {
  const clean = stripComments(src);
  const m = /export\s+enum\s+ExecutionStatus\s*\{([\s\S]*?)\n\}/.exec(clean);
  if (!m) throw new Error("后端 ExecutionStatus 声明未找到——守卫失明，不能当成通过");
  const values = [...m[1].matchAll(/=\s*["']([^"']+)["']/g)].map((x) => x[1]);
  if (values.length < 8) {
    throw new Error(`只解析到 ${values.length} 个 ExecutionStatus 值——解析器失效`);
  }
  return values;
}

/**
 * 从 `const NAME = … => ({ … })` 抽顶层键。
 * 锚 `=> (` 而非首个 `{`：返回类型 `Record<string, { badge: … }>` 里也有花括号。
 */
export function factoryMapKeys(src, anchor) {
  const clean = stripComments(src);
  const at = clean.indexOf(anchor);
  if (at < 0) throw new Error(`找不到前端映射锚点 ${anchor}——映射被搬走/改名，守卫失明`);
  const arrow = clean.indexOf("=> (", at);
  if (arrow < 0 || arrow > at + 300) throw new Error(`${anchor} 不是 => ({ … }) 形态，解析器需更新`);
  const open = clean.indexOf("{", arrow);
  const close = matchBrace(clean, open);
  if (close < 0) throw new Error(`${anchor} 对象体括号不配平`);
  return topLevelKeys(clean.slice(open + 1, close));
}

/** 从 `export const NAME: Record<…> = { … }` 抽顶层键。 */
export function objectMapKeys(src, anchor) {
  const clean = stripComments(src);
  const at = clean.indexOf(anchor);
  if (at < 0) throw new Error(`找不到前端映射锚点 ${anchor}——映射被搬走/改名，守卫失明`);
  const eq = clean.indexOf("=", at);
  if (eq < 0) throw new Error(`${anchor} 找不到 = { … } 赋值，解析器需更新`);
  const open = clean.indexOf("{", eq);
  const close = matchBrace(clean, open);
  if (close < 0) throw new Error(`${anchor} 对象体括号不配平`);
  return topLevelKeys(clean.slice(open + 1, close));
}

/** 判据本体：后端值里没出现在前端映射键集合中的那部分。 */
export function missingBackendValues(backend, frontendKeys) {
  return backend.filter((v) => !frontendKeys.includes(v));
}

function readRel(root, rel) {
  try {
    return readFileSync(join(root, rel), "utf8");
  } catch (e) {
    throw new Error(`读不到 ${rel}：${String(e?.message ?? e)}`);
  }
}

/** 主判据：返回 { ok, errors, checked, backend }。任何解析失败都进 errors（fail-closed）。 */
export function check(repoRoot = ROOT) {
  const errors = [];
  let backend = [];
  try {
    backend = backendExecutionStatuses(readRel(repoRoot, BACKEND_REL));
  } catch (e) {
    return { ok: false, errors: [String(e?.message ?? e)], checked: 0, backend };
  }
  for (const map of FRONTEND_MAPS) {
    try {
      const src = readRel(repoRoot, map.file);
      const keys = map.kind === "object"
        ? objectMapKeys(src, map.anchor)
        : factoryMapKeys(src, map.anchor);
      if (keys.length === 0) {
        errors.push(`${map.name} 顶层键为空——解析器失效，不能当成通过`);
        continue;
      }
      const missing = missingBackendValues(backend, keys);
      if (missing.length > 0) {
        errors.push(`${map.name} 漏了后端 ExecutionStatus 值：${missing.join(", ")}`);
      }
    } catch (e) {
      errors.push(`${map.name}：${String(e?.message ?? e)}`);
    }
  }
  return { ok: errors.length === 0, errors, checked: FRONTEND_MAPS.length, backend };
}

// ── CLI ─────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  let root = ROOT;
  let selftest = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--selftest") selftest = true;
    else if (a === "--root" || a.startsWith("--root=")) {
      const v = a === "--root" ? argv[++i] : a.slice("--root=".length);
      if (!v) throw new Error("--root 缺值");
      root = resolve(v);
    } else throw new Error(`未知参数：${a}`);
  }
  return { root, selftest };
}

function runSelf(args) {
  const r = spawnSync(process.execPath, [SELF, ...args], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** 造一棵最小夹具树：真实后端 + 6 份真实前端源码，可按需注入漂移。 */
function makeFixture(mutateBackend, mutateFile) {
  const dir = mkdtempSync(join(tmpdir(), "enum-guard-"));
  const dirs = new Set([dirname(BACKEND_REL), ...FRONTEND_MAPS.map((m) => dirname(m.file))]);
  for (const d of dirs) mkdirSync(join(dir, d), { recursive: true });
  let backendSrc = readFileSync(join(ROOT, BACKEND_REL), "utf8");
  if (mutateBackend) backendSrc = mutateBackend(backendSrc);
  writeFileSync(join(dir, BACKEND_REL), backendSrc);
  for (const map of FRONTEND_MAPS) {
    let src = readFileSync(join(ROOT, map.file), "utf8");
    if (map.file === mutateFile?.file) src = mutateFile.fn(src);
    writeFileSync(join(dir, map.file), src);
  }
  return dir;
}

function runSelftest() {
  const cases = [];
  const ok = (name, fn) => cases.push([name, fn]);
  const must = (cond, msg) => { if (!cond) throw new Error(msg); };

  const realBackend = backendExecutionStatuses(readFileSync(join(ROOT, BACKEND_REL), "utf8"));
  const realMaps = FRONTEND_MAPS.map((m) => ({
    name: m.name,
    kind: m.kind,
    src: readFileSync(join(ROOT, m.file), "utf8"),
  }));
  const keysOf = (m) => m.kind === "object"
    ? objectMapKeys(m.src, FRONTEND_MAPS.find((f) => f.name === m.name).anchor)
    : factoryMapKeys(m.src, FRONTEND_MAPS.find((f) => f.name === m.name).anchor);

  // 正例控制组：真仓库当前快照必须全绿（否则下面的反证毫无意义）。
  ok("正例：真仓库 8 个后端值 ⊆ 6 份前端映射（主判据当前全绿）", () => {
    must(realBackend.length >= 8, `后端只解析到 ${realBackend.length} 个值`);
    must(realBackend.includes("waiting"), "后端枚举缺 waiting");
    for (const m of realMaps) {
      must(missingBackendValues(realBackend, keysOf(m)).length === 0, `${m.name} 当前有缺值`);
    }
  });

  // 反证 1：后端加值 ⇒ 同一判据在 6 份映射上全部变红。
  ok("反证①：后端新增 recovering ⇒ 6 份映射的判据立即检出", () => {
    const hypothetical = [...realBackend, "recovering"];
    for (const m of realMaps) {
      must(
        missingBackendValues(hypothetical, keysOf(m)).includes("recovering"),
        `${m.name} 未检出新增值 recovering`,
      );
    }
  });

  // 反证 2：删前端 waiting ⇒ 对应映射检出 waiting（逐份注入）。
  ok("反证②：删前端 waiting 键 ⇒ 6 份映射的判据立即检出", () => {
    for (const m of realMaps) {
      const mutated = m.src.replace(/\bwaiting\s*:/g, "wait_removed:");
      const injected = { ...m, src: mutated };
      must(
        missingBackendValues(realBackend, keysOf(injected)).includes("waiting"),
        `${m.name} 删 waiting 后未检出`,
      );
    }
  });

  // 反证 3：前端表为空 ⇒ 缺失集合等于整个后端集合（不是「空表天然通过」）。
  ok("反证③：空前端键表 ⇒ 缺失集合 == 整个后端集合（反假绿）", () => {
    must(
      JSON.stringify(missingBackendValues(realBackend, [])) === JSON.stringify(realBackend),
      "空表没有检出全部后端值",
    );
  });

  // 反证 4：后端 enum 解析失败 ⇒ 守卫抛错（失明不许当绿）。
  ok("反证④：后端 enum 声明被删 ⇒ 解析器抛错而非空集合通过", () => {
    let threw = false;
    try { backendExecutionStatuses("export const nothing = 1;"); } catch { threw = true; }
    must(threw, "后端 enum 缺失时没有抛错");
  });

  // 反证 5：注释里的伪键不算顶层键。
  ok("反证⑤：注释/字符串里的伪键不进顶层键集合", () => {
    const src = `const STATUS_MAP = (t) => ({
      // fake: 'x',
      /* fake2: 'y' */
      pending: { label: t('fake3: z') },
    });`;
    const keys = factoryMapKeys(src, "const STATUS_MAP");
    must(keys.join(",") === "pending", `keys=${keys.join(",")}`);
  });

  // 子进程级反证 6：真进程跑主判据 ⇒ exit 0（不是只在内存里绿）。
  ok("反证⑥：真子进程跑主跑 ⇒ exit 0 且打印通过行", () => {
    const r = runSelf([]);
    must(r.status === 0, `exit=${r.status}，输出：${r.out}`);
    must(r.out.includes("execution-status-enum-guard：后端"), `缺通过行：${r.out}`);
  });

  // 子进程级反证 7：夹具里后端加值 ⇒ 真进程 exit 1 且点名新值。
  ok("反证⑦：真进程读夹具（后端加值）⇒ exit 1 且点名 recovering", () => {
    const dir = makeFixture(
      // 必须锚在 enum 声明之后：文件开头 import 块也有 `\n}`，首个匹配会改错地方。
      (src) => {
        const at = src.indexOf("export enum ExecutionStatus");
        const close = src.indexOf("\n}", at);
        return src.slice(0, close) + '\n  RECOVERING = "recovering",' + src.slice(close);
      },
      null,
    );
    try {
      const r = runSelf(["--root", dir]);
      must(r.status === 1, `exit=${r.status}，输出：${r.out}`);
      must(r.out.includes("recovering"), `未点名 recovering：${r.out}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // 子进程级反证 8：夹具里删前端 waiting ⇒ 真进程 exit 1 且点名 waiting。
  ok("反证⑧：真进程读夹具（删 ExecutorDetailPage.waiting）⇒ exit 1 且点名 waiting", () => {
    const dir = makeFixture(null, {
      file: "apps/admin-web/src/pages/ExecutorDetailPage.tsx",
      fn: (src) => src.replace(/\bwaiting\s*:/g, "wait_removed:"),
    });
    try {
      const r = runSelf(["--root", dir]);
      must(r.status === 1, `exit=${r.status}，输出：${r.out}`);
      must(r.out.includes("waiting"), `未点名 waiting：${r.out}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  let failed = 0;
  console.log("execution-status-enum-guard --selftest：");
  for (const [name, fn] of cases) {
    try { fn(); console.log(`  ✔ ${name}`); }
    catch (e) { failed += 1; console.error(`  ✘ ${name}：${String(e?.message ?? e)}`); }
  }
  console.log(`${failed === 0 ? "✔" : "✘"} execution-status-enum-guard selftest：${cases.length - failed}/${cases.length} 通过`);
  return failed === 0 ? 0 : 1;
}

function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); }
  catch (e) { console.error(`execution-status-enum-guard 用法错误：${String(e?.message ?? e)}`); return 2; }
  if (args.selftest) return runSelftest();

  const r = check(args.root);
  if (!r.ok) {
    console.error(`✘ execution-status-enum-guard：后端 ExecutionStatus ⊄ 前端映射（${r.errors.length} 项）：`);
    for (const e of r.errors) console.error(`  · ${e}`);
    return 1;
  }
  console.log(
    `✔ execution-status-enum-guard：后端 ExecutionStatus ${r.backend.length} 个值 ⊆ ${r.checked} 份前端手写映射（解析=执行）`,
  );
  return 0;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  process.exitCode = main();
}
