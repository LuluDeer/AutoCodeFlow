#!/usr/bin/env node
/**
 * C0 控制字符「日志净化面」守卫（审计切片 owner-log-c0）。
 *
 * ## 为什么需要它
 *
 * `firstLineOf` 只把 `\n`(10)/`\r`(13) 当行终止符，`\x1b`(ESC 伪造终端颜色/清屏)、
 * `\x00`(NUL 截断日志管道)、`\x0b`/`\x0c`(垂直制表/换页破坏 ELK 分行) 等 C0
 * 控制字符会原样透传到终态事件 `logHead` 与告警摘要。审计同时发现：只有
 * `Task.name` 有写面 C0/Cf 校验（`task-name.constraint.ts`），`Application.name` /
 * `ExecutorPackage.name` 只有 `@MaxLength`，曾直接从 `application.service.ts:879`
 * 的 `Application created: ${saved.name}` 落日志。
 *
 * 收敛方（`fix-log-injection-rest`）已落地唯一净化入口
 * `sanitizeLogText(text)`，判据 `LOG_CONTROL_CHAR_RE = /[\p{Cc}\p{Cf}]/gu`
 * （C0/DEL/C1 + 双向格式符），语义是**转成可见转义**而非删除。
 *
 * ## 判据（只读；不改生产实现）
 *
 *   ① **唯一净化入口存在且仍覆盖 C0/Cf**：`execution-summary.util.ts` 必须导出
 *      `sanitizeLogText`，且函数体（含其正则常量）必须同时出现 `\p{Cc}` 与
 *      `\p{Cf}` 证据；缺任一条 ⇒ 红（点名文件）。
 *   ② **函数体不得是「删掉控制字符」**：必须存在 escape 分支（`\\n`/`\\r`/
 *      `\\t`/`\\xHH`），只做 `replace(RE, "")` 会丢排障信息 ⇒ 红。
 *   ③ **无未登记的日志净化 util**：扫描 `apps/admin-api/src` 下所有导出函数中
 *      名字匹配 `sanitizeLog*|firstLineOf|logHeadOf|cleanLog*|stripLog*` 的，
 *      除 `sanitizeLogText`（①）与 KNOWN_GAPS（④）外，必须自带 C0 证据
 *      （`\p{Cc}` / `\x00` / `charCodeAt < 32`）或委托给 `sanitizeLogText`。
 *      新加一个不净化 C0 的日志 util ⇒ 红，点名文件:行。
 *   ④ **观察点的覆盖判定看「return 是否经过净化」而不是函数名**：`firstLineOf` /
 *      `logHeadOf` 曾被登记为缺口；收敛方现已让 `firstLineOf` 的两个 return 都过
 *      `sanitizeLogText`，`logHeadOf` 又委托 `firstLineOf`。因此这里做**传递闭包**：
 *      自带 C0 证据，或调用了已覆盖的 util（经不动点迭代），即视为 COVERED；
 *      否则打印 `[RESIDUAL GAP]`，`--strict` 下升级为红。
 *      这样「修好了还误报」和「没修却假绿」都不会发生。
 *
 * **结构性红**：目标文件读不到 / 扫描目录不存在 / 导出函数解析不到 ⇒ 红，
 * 而不是静默当「0 处问题 = OK」。
 *
 * 用法：
 *   node scripts/check-log-sanitization.mjs                 # 真仓库检查
 *   node scripts/check-log-sanitization.mjs --strict        # 已登记缺口也算红
 *   node scripts/check-log-sanitization.mjs --root=<dir>    # 夹具根（selftest 用）
 *   node scripts/check-log-sanitization.mjs --selftest      # 守卫自检（含反证）
 *
 * 接线提示（本切片不拥有 package.json / CI）：新增 `scripts/check-*.mjs` 后
 * `check-guards-wired` 会要求把它接进 `test:guards` 与 ci.yml；由集成方处理。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  expectExit,
  makeFixtureRepo,
  reportCases,
  runGuard,
} from "./lib/guard-selftest.mjs";
import { printCoverageBanner } from "./lib/agent-coverage.mjs";
import { isMainEntry } from "./lib/script-entry.mjs";

printCoverageBanner(import.meta.url, "check");

const HERE = fileURLToPath(import.meta.url);
export const REPO_ROOT = resolve(dirname(HERE), "..");
export const UTIL_REL =
  "apps/admin-api/src/common/utils/execution-summary.util.ts";
export const SCAN_DIR = "apps/admin-api/src";
export const CANONICAL = "sanitizeLogText";
export const KNOWN_GAPS = ["firstLineOf", "logHeadOf"];

/** 名字命中即视为「日志净化 util」（刻意收窄，避免把 sanitizeSecrets/sanitizeString 拉进来）。 */
export const LOG_UTIL_NAME_RE =
  /^(?:sanitizeLog\w*|firstLineOf|logHeadOf|cleanLog\w*|stripLog\w*)$/;

// 下面三条匹配的是**源码文本**里的转义写法（如 `\p{Cc}`），不是运行期正则。
const CC_EVIDENCE_RE = /\\p\{Cc\}/;
const CF_EVIDENCE_RE = /\\p\{Cf\}/;
const C0_EVIDENCE_RE =
  /\\p\{Cc\}|\\x00|\\x1[fF]|0x00\s*[-–]\s*0x1[fF]|charCodeAt\([^)]*\)\s*<\s*(?:32|0x20)/;
const ESCAPE_EVIDENCE_RE = /\\\\n|\\\\r|\\\\t|\\\\x|\\\\u|toString\(16\)|padStart\(/;
const DELEGATE_RE = new RegExp(`\\b${CANONICAL}\\s*\\(`);
const ESCAPE_HELPER_CALL_RE = /replace\s*\([^,]+,\s*\w*[Ee]scape\w*\s*\)/;

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, e.name);
    if (e.isDirectory()) {
      if (["node_modules", "__tests__", "dist"].includes(e.name)) continue;
      walk(abs, out);
    } else if (/\.ts$/.test(e.name) && !/\.spec\.ts$/.test(e.name)) {
      out.push(abs);
    }
  }
  return out;
}

/** 粗粒度函数体切分：从 `export function NAME(` 到下一个顶层声明。 */
export function exportedFunctions(src) {
  const out = [];
  const re = /export\s+function\s+([A-Za-z_$][\w$]*)\s*\(/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const start = m.index;
    const tail = src.slice(start + m[0].length);
    const next = tail.search(/\nexport\s+function\s|\nfunction\s|\nexport\s+const\s|\nconst\s/);
    const end = next === -1 ? src.length : start + m[0].length + next;
    out.push({ name: m[1], line: src.slice(0, start).split("\n").length, body: src.slice(start, end) });
  }
  return out;
}

function evidenceFor(body) {
  return {
    cc: CC_EVIDENCE_RE.test(body),
    cf: CF_EVIDENCE_RE.test(body),
    c0: C0_EVIDENCE_RE.test(body),
    escape: ESCAPE_EVIDENCE_RE.test(body),
    delegate: DELEGATE_RE.test(body),
  };
}

/**
 * 判据声明面：canonical 文件自身 + 它 `import ... from "./relative"` 的本地源文件。
 * 正则判据可被收敛到同目录 util（如 control-chars.ts），证据面必须跟随事实源，
 * 否则「判据迁走后 util 注释里留字面量假绿」与「判据迁走后误红」并存。
 * selftest 夹具是没有 import 的纯文本 ⇒ 退化为自身，行为不变。
 */
function declarationSurface(root, src, absPath) {
  let surface = src;
  const re = /(?:import|export)[^;]*?from\s*["'](\.[^"']+)["']/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const spec = m[1];
    let target = resolve(dirname(absPath), spec);
    if (!existsSync(target)) {
      // 允许省略扩展名（TS 常见写法）。
      for (const ext of [".ts", ".js", ".mjs", "/index.ts"]) {
        if (existsSync(target + ext)) { target = target + ext; break; }
      }
    }
    if (existsSync(target) && target !== absPath) surface += "\n" + readFileSync(target, "utf8");
  }
  return surface;
}

/**
 * 只读检查。
 * @returns {{ errors: string[], residual: string[], meta: object }}
 */
export function check(root = REPO_ROOT, { strict = false } = {}) {
  const errors = [];
  const residual = [];
  const utilPath = join(root, UTIL_REL);
  const scanPath = join(root, SCAN_DIR);

  if (!existsSync(utilPath)) {
    errors.push(`结构红：净化入口文件不存在 → ${UTIL_REL}`);
    return { errors, residual: [], covered: [], meta: { scanned: 0, scannedFns: 0 } };
  }
  if (!existsSync(scanPath)) {
    errors.push(`结构红：扫描目录不存在 → ${SCAN_DIR}`);
    return { errors, residual: [], covered: [], meta: { scanned: 0, scannedFns: 0 } };
  }

  const utilSrc = readFileSync(utilPath, "utf8");
  const utilFns = exportedFunctions(utilSrc);
  const canonical = utilFns.find((f) => f.name === CANONICAL);
  if (!canonical) {
    errors.push(
      `${UTIL_REL}: 缺少唯一日志净化入口 \`export function ${CANONICAL}(text: string): string\``,
    );
  } else {
    // 正则常量可能声明在函数体之前；把整文件作为「声明面」做 CC/Cf 证据判定，
    // 但函数体单独验 escape 语义，避免「文件里有正则但函数没用它」的假绿。
    const fileEv = evidenceFor(declarationSurface(root, utilSrc, utilPath));
    const bodyEv = evidenceFor(canonical.body);
    if (!fileEv.cc || !fileEv.cf) {
      errors.push(
        `${UTIL_REL}:${canonical.line} ${CANONICAL} 的判据未同时覆盖 C0(\\p{Cc}) 与 Cf(\\p{Cf})；` +
          `当前 cc=${fileEv.cc} cf=${fileEv.cf}`,
      );
    }
    // 正则常量 / escape helper 都声明在函数之外；函数体只要把 replace 委托给
    // escape helper 即可，不要求把 escape 分支内联在 canonical 体内。
    if (!fileEv.escape || (!bodyEv.escape && !ESCAPE_HELPER_CALL_RE.test(canonical.body))) {
      errors.push(
        `${UTIL_REL}:${canonical.line} ${CANONICAL} 没有可见转义分支（` +
          `\\n/\\r/\\t/\\xHH）；只删除控制字符会丢排障信息`,
      );
    }
  }

  // ③ 全仓扫「日志净化 util」，再做覆盖的传递闭包（见头注④）。
  const files = walk(scanPath);
  const extra = [];
  const fns = [];
  let scannedFns = 0;
  for (const abs of files) {
    const rel = relative(root, abs).split("\\").join("/");
    const src = readFileSync(abs, "utf8");
    for (const fn of exportedFunctions(src)) {
      if (!LOG_UTIL_NAME_RE.test(fn.name)) continue;
      scannedFns += 1;
      const ev = evidenceFor(fn.body);
      // 整文件的正则常量只给 canonical 自己作证据；其它 util 必须靠自身 body
      // 或委托链证明覆盖，否则同文件里任何函数都会被「同文件里有正则」误判为绿。
      const evFile =
        rel === UTIL_REL && fn.name === CANONICAL ? evidenceFor(src) : ev;
      fns.push({
        ...fn,
        rel,
        covered: ev.c0 || evFile.cc || ev.delegate,
      });
    }
  }

  // 不动点：调用任一「已覆盖」util 即视为覆盖（如 firstLineOf → sanitizeLogText，
  // logHeadOf → firstLineOf）。这判的是 return 路径，不是函数名。
  let changed = true;
  while (changed) {
    changed = false;
    for (const fn of fns) {
      if (fn.covered) continue;
      for (const other of fns) {
        if (!other.covered || other.name === fn.name) continue;
        const callRe = new RegExp(`\\b${other.name.replace(/[$]/g, "\\$")}\\s*\\(`);
        if (callRe.test(fn.body)) {
          fn.covered = true;
          changed = true;
          break;
        }
      }
    }
  }

  const covered = [];
  for (const fn of fns) {
    if (!KNOWN_GAPS.includes(fn.name)) {
      if (!fn.covered && fn.name !== CANONICAL) {
        extra.push(
          `${fn.rel}:${fn.line} 未登记的日志净化 util \`${fn.name}\` 无 C0/Cf 证据，也未委托 ` +
            `\`${CANONICAL}\` ⇒ 控制字符可透传`,
        );
      }
      continue;
    }
    const line = `${fn.rel}:${fn.line} ${fn.name}：return 路径经 \`${CANONICAL}\` ⇒ C0 已覆盖`;
    if (fn.covered) covered.push(line);
    else {
      const gap = `${fn.rel}:${fn.line} [RESIDUAL GAP] ${fn.name} 的 return 未经 \`${CANONICAL}\` ⇒ C0 可透传`;
      if (strict) errors.push(gap);
      else residual.push(gap);
    }
  }
  errors.push(...extra);
  return { errors, residual, covered, meta: { scanned: files.length, scannedFns } };
}

function runSelftest() {
  const cases = [];
  const push = (name, fn) => cases.push({ name, fn });
  const util = (regex, bodyExtra = "") =>
    `export const LOG_CONTROL_CHAR_RE = ${regex};\n` +
    `function escapeLogControlChar(ch) { switch (ch) { case "\\n": return "\\\\n"; default: return "\\\\x00"; } }\n` +
    `export function sanitizeLogText(text) { return text.replace(LOG_CONTROL_CHAR_RE, escapeLogControlChar); }\n` +
    bodyExtra;
  const base = (extra) => ({
    [UTIL_REL]: util("/[\\p{Cc}\\p{Cf}]/gu"),
    "apps/admin-api/src/stub.ts": "export const x = 1;\n",
    ...extra,
  });

  push("正例控制组：合规实现 ⇒ exit 0 且报告覆盖 C0/Cf", () => {
    const repo = makeFixtureRepo(base({}));
    try {
      expectExit(runGuard(HERE, { args: [`--root=${repo.dir}`] }), {
        code: 0,
        contains: ["C0/Cf"],
        absent: ["[RESIDUAL GAP]"],
        withinMs: 20000,
        label: "正例控制组",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("反证①（核心）：判据降级成只拦 \\r/\\n ⇒ exit 1，点名 C0/Cf", () => {
    const repo = makeFixtureRepo(
      base({ [UTIL_REL]: util("/[\\r\\n]/g") }),
    );
    try {
      expectExit(runGuard(HERE, { args: [`--root=${repo.dir}`] }), {
        code: 1,
        contains: [CANONICAL, "C0(\\p{Cc})", "Cf(\\p{Cf})"],
        withinMs: 20000,
        label: "反证①",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("反证②：只覆盖 Cc 漏掉 Cf ⇒ exit 1（双向格式符也必须拦）", () => {
    const repo = makeFixtureRepo(
      base({ [UTIL_REL]: util("/[\\p{Cc}]/gu") }),
    );
    try {
      expectExit(runGuard(HERE, { args: [`--root=${repo.dir}`] }), {
        code: 1,
        contains: ["cf=false"],
        withinMs: 20000,
        label: "反证②",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("反证③：净化入口被删 ⇒ exit 1，点名缺少", () => {
    const repo = makeFixtureRepo(
      base({ [UTIL_REL]: "export function firstLineOf(text) { return text; }\n" }),
    );
    try {
      expectExit(runGuard(HERE, { args: [`--root=${repo.dir}`] }), {
        code: 1,
        contains: ["缺少唯一日志净化入口", CANONICAL],
        withinMs: 20000,
        label: "反证③",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("反证④：函数体只 replace 成空串（丢信息）⇒ exit 1", () => {
    const repo = makeFixtureRepo(
      base({
        [UTIL_REL]:
          "export const LOG_CONTROL_CHAR_RE = /[\\p{Cc}\\p{Cf}]/gu;\n" +
          "export function sanitizeLogText(text) { return text.replace(LOG_CONTROL_CHAR_RE, \"\"); }\n",
      }),
    );
    try {
      expectExit(runGuard(HERE, { args: [`--root=${repo.dir}`] }), {
        code: 1,
        contains: ["没有可见转义分支"],
        withinMs: 20000,
        label: "反证④",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("反证⑤：新增未登记的 sanitizeLogLine 无 C0 ⇒ exit 1，点名 util", () => {
    const repo = makeFixtureRepo(
      base({
        "apps/admin-api/src/modules/x/extra.util.ts":
          "export function sanitizeLogLine(s) { return s.trim(); }\n",
      }),
    );
    try {
      expectExit(runGuard(HERE, { args: [`--root=${repo.dir}`] }), {
        code: 1,
        contains: ["未登记的日志净化 util", "sanitizeLogLine"],
        withinMs: 20000,
        label: "反证⑤",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("正例②：新增 sanitize 但委托 sanitizeLogText ⇒ exit 0", () => {
    const repo = makeFixtureRepo(
      base({
        "apps/admin-api/src/modules/x/extra.util.ts":
          `import { ${CANONICAL} } from "../../common/utils/execution-summary.util";\n` +
          `export function sanitizeLogLine(s) { return ${CANONICAL}(s).trim(); }\n`,
      }),
    );
    try {
      expectExit(runGuard(HERE, { args: [`--root=${repo.dir}`] }), {
        code: 0,
        withinMs: 20000,
        label: "正例②",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("正例③：firstLineOf 的 return 经 sanitizeLogText、logHeadOf 委托它 ⇒ 默认与 --strict 均绿", () => {
    const repo = makeFixtureRepo(
      base({
        [UTIL_REL]:
          util("/[\\p{Cc}\\p{Cf}]/gu") +
          "export function firstLineOf(text) { return sanitizeLogText(text); }\n" +
          "export function logHeadOf(logs) { return firstLineOf(logs || \"\").slice(0, 500); }\n",
      }),
    );
    try {
      for (const args of [[`--root=${repo.dir}`], [`--root=${repo.dir}`, "--strict"]]) {
        expectExit(runGuard(HERE, { args }), {
          code: 0,
          contains: ["firstLineOf", "logHeadOf", "C0 已覆盖"],
          absent: ["[RESIDUAL GAP]"],
          withinMs: 20000,
          label: "正例③",
        });
      }
    } finally {
      repo.cleanup();
    }
  });

  push("反证⑥：firstLineOf 的 return 未过 sanitizeLogText ⇒ 默认报告、--strict 红", () => {
    const repo = makeFixtureRepo(
      base({
        [UTIL_REL]:
          util("/[\\p{Cc}\\p{Cf}]/gu") +
          "export function firstLineOf(text) { return text; }\n" +
          "export function logHeadOf(logs) { return firstLineOf(logs || \"\"); }\n",
      }),
    );
    try {
      expectExit(runGuard(HERE, { args: [`--root=${repo.dir}`] }), {
        code: 0,
        contains: ["[RESIDUAL GAP]", "firstLineOf", "logHeadOf"],
        withinMs: 20000,
        label: "反证⑥-默认",
      });
      expectExit(runGuard(HERE, { args: [`--root=${repo.dir}`, "--strict"] }), {
        code: 1,
        contains: ["[RESIDUAL GAP]"],
        withinMs: 20000,
        label: "反证⑥-strict",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("反证⑦（结构红）：--root 指向空树 ⇒ exit 1 且不静默当绿", () => {
    const repo = makeFixtureRepo({ "README.md": "not a repo\n" });
    try {
      expectExit(runGuard(HERE, { args: [`--root=${repo.dir}`] }), {
        code: 1,
        contains: ["结构红"],
        withinMs: 20000,
        label: "反证⑦",
      });
    } finally {
      repo.cleanup();
    }
  });

  const failed = reportCases(cases, { title: "check-log-sanitization selftest" });
  process.exit(failed === 0 ? 0 : 1);
}

function main(argv) {
  const eq = argv.find((a) => a.startsWith("--root="));
  const root = eq ? resolve(eq.slice("--root=".length)) : REPO_ROOT;
  const strict = argv.includes("--strict");
  const { errors, residual, covered, meta } = check(root, { strict });

  console.log(
    `[check-log-sanitization] 扫描 ${meta.scanned} 个源文件 / ${meta.scannedFns} 个日志净化 util；` +
      `唯一入口 ${CANONICAL}（C0/Cf）。`,
  );
  for (const c of covered) console.log(`   · ${c}`);
  for (const r of residual) console.log(`   · ${r}`);
  if (errors.length === 0) {
    console.log(
      `✔ 日志净化 C0 覆盖 OK（观察点已覆盖 ${covered.length} 处，残留缺口 ${residual.length} 处` +
        `${strict ? "，--strict 下残留按红处理" : "，默认仅报告"}）。`,
    );
    return 0;
  }
  console.error(`✘ 日志净化 C0 缺口 ${errors.length} 项：`);
  for (const e of errors) console.error(`   · ${e}`);
  return 1;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  process.exit(
    process.argv.includes("--selftest") ? runSelftest() : main(process.argv.slice(2)),
  );
}
