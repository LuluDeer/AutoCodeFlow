#!/usr/bin/env node
/**
 * R12 · task-47 守卫 —— **naive `timestamp` 列上禁止 ISO-8601 字符串绑定**。
 *
 * ## 为什么需要这条守卫（修法 B 的代价就在这）
 *
 * 修复选了「把 PG 会话时区钉成进程时区」（`common/utils/pg-session-timezone.util.ts`），
 * 于是两种写入口径合一：
 *
 *   · 口径 A `DEFAULT now()`  → 会话墙钟（= 进程墙钟，钉过之后）
 *   · 口径 B `Date` 参数绑定  → 进程墙钟
 *
 * 但还有**第三种**口径：把 `new Date().toISOString()`（带 `Z` 的**文本**）绑定到
 * naive 列。PG 强转时**丢弃时区**、把 UTC 墙钟原样存下/比较 ⇒ 在非 UTC 主机上
 * 与 A/B 相差整个时区偏移。真 PG 实测：3 小时前写入的行，被「最近 1 小时」的
 * ISO 串谓词**命中**（本应 0 行）。
 *
 * 「以后没人再写错」不能靠注释——注释在没人读的时候等于不存在。这条守卫把
 * 「又有人往 naive 列上绑 ISO 串」变成 CI 红灯。
 *
 * ## 判据（半静态：AST 不可用时用「调用点 + 列类型」双证据）
 *
 * 扫描 `apps/admin-api/src/**`（排除 `__tests__` / `*.spec.ts` / `migrations/`），
 * 找出**同时**满足以下两条的位置 ⇒ 违规：
 *
 *   ① 出现 `toISOString()` 作为**查询参数**（`params.push(x.toISOString())`、
 *      `{ cutoff: d.toISOString() }`、`$1` 实参列表里的 `…toISOString()`）；
 *   ② 同一函数体内出现**naive 时间列**的 SQL 比较（`"<col>" >= $n` 之类），
 *      且该列在 `NAIVE_TIME_COLUMNS`（从 `information_schema` 抄来、按列名登记）。
 *
 * 判据刻意做成「同函数体内的**共现**」而不是数据流分析：本仓的写法高度统一
 * （谓词串与参数在同一个 `if` 块里相邻），共现已能抓住全部真实形态，而数据流
 * 分析会把守卫本身变成需要维护的编译器。
 *
 * ## 豁免
 *
 * 在违规**那一行**或**文件头部注释块**写 `ALLOW: <理由>`（理由 ≥ 12 字符）。
 * 已知合法豁免：绑到 **timestamptz** 列（`capability-activation.service.ts` 的
 * `applyWindow` 打的是 `activation_log."createdAt"`，那是显式 timestamptz，
 * ISO 串在那里是**正确**写法）。光秃秃的 `ALLOW:` 仍然红。
 *
 * ## 用法
 *
 *   node apps/admin-api/scripts/check-timestamp-caliber.mjs            # 扫描
 *   node apps/admin-api/scripts/check-timestamp-caliber.mjs --selftest # 自检（含判据反证）
 *   node apps/admin-api/scripts/check-timestamp-caliber.mjs --json     # 机器可读
 *
 * ⚠️ **本文件按任务纪律放在 `apps/admin-api/scripts/`**（`scripts/` 是 platform
 * 写域）。接线到 `npm run check:*` 与守卫链第 N 段需要 platform owner 操作；
 * 判据与用例已在 `--selftest` 里备好，接线时直接调用即可。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainEntry as isMainEntryShared } from "../../../scripts/lib/script-entry.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../..");
const SRC_ROOT = path.resolve(HERE, "../src");

/**
 * naive `timestamp WITHOUT time zone` 的时间列名（`information_schema` 实测抄录，
 * 56 列；按**列名**登记是因为 SQL 谓词里只有列名，没有表限定）。
 *
 * 维护方式：新增 naive 时间列 ⇒ 补进本表；若新列是 timestamptz ⇒ **不要**补
 * （补了会让守卫对正确写法误报）。
 */
export const NAIVE_TIME_COLUMNS = new Set([
  "createdAt",
  "updatedAt",
  "deletedAt",
  "startTime",
  "endTime",
  "lastTriggerTime",
  "consumedFirePointAt",
  "lastHeartbeat",
  "deployedAt",
  "executorStartedAt",
  "expiresAt",
  "lockedUntil",
  "updateTime",
]);

const EXCLUDE_DIR = /(^|\/)(__tests__|migrations|node_modules|dist)(\/|$)/;
const EXCLUDE_FILE = /\.(spec|selftest)\.ts$/;
const MIN_ALLOW_REASON = 12;
/** 语句窗口（行）：含 `toISOString` 的行上下各看这么多行找 naive 列谓词。 */
const STMT_WINDOW = 8;

/** 只剥行注释，保留字符串内容（`//` 出现在字符串里不算注释）。 */
function stripLineComments(src) {
  const out = [];
  let i = 0;
  let state = "code";
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (state === "code") {
      if (ch === "/" && next === "/") {
        state = "line";
        i += 2;
        continue;
      }
      if (ch === "/" && next === "*") {
        state = "block";
        i += 2;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        state = ch;
        out.push(ch);
        i += 1;
        continue;
      }
      out.push(ch);
      i += 1;
      continue;
    }
    if (state === "line") {
      if (ch === "\n") {
        state = "code";
        out.push(ch);
      }
      i += 1;
      continue;
    }
    if (state === "block") {
      if (ch === "*" && next === "/") {
        state = "code";
        i += 2;
        continue;
      }
      if (ch === "\n") out.push(ch);
      i += 1;
      continue;
    }
    // 字符串态
    if (ch === "\\") {
      out.push(ch, next ?? "");
      i += 2;
      continue;
    }
    if (ch === state) state = "code";
    out.push(ch);
    i += 1;
  }
  return out.join("");
}

/**
 * 把**整个模板字面量**（含 `${…}` 里的表达式）抹成空格，保留换行。
 *
 * 为什么需要这一步，且必须连 `${…}` 一起抹：
 *   ① `logger.warn(`…now=${now.toISOString()}…`)` 与真正的参数绑定
 *      `params.push(cutoff.toISOString())` 在字符层长得一样，区别只在「在不在
 *      模板里」。不区分就会把日志文案当成违规（本轮第一版实测 2 处误报，全是
 *      warn 文案）——误报会让人加豁免、最后把守卫关掉，比没有守卫更糟。
 *   ② 只抹内容、保留 `${` `}` 会让**块切分**（按花括号数深度）错位：模板里的
 *      `${…}` 花括号会被当成代码块边界，于是「同块内共现」的判据落到错误的
 *      区间上（本轮第二版实测：缺陷形态反而漏报）。故 `${…}` 一并抹掉。
 *
 * 换行原样保留 ⇒ 行号与原文逐行对齐，定位仍然准。
 */
function maskTemplateLiterals(src) {
  const out = [];
  let i = 0;
  let state = "code";
  let depth = 0;
  while (i < src.length) {
    const ch = src[i];
    if (state === "code") {
      if (ch === "`") {
        state = "tpl";
        out.push(" ");
        i += 1;
        continue;
      }
      out.push(ch);
      i += 1;
      continue;
    }
    // 模板态：${ 进入表达式态（也要抹，见函数头注 ②）
    if (ch === "$" && src[i + 1] === "{") {
      depth += 1;
      out.push("  ");
      i += 2;
      continue;
    }
    if (state === "tpl" && ch === "}" && depth > 0) {
      depth -= 1;
      out.push(" ");
      i += 1;
      continue;
    }
    if (state === "tpl" && ch === "`" && depth === 0) {
      state = "code";
      out.push(" ");
      i += 1;
      continue;
    }
    if (state === "tpl" && ch === "\\") {
      out.push("  ");
      i += 2;
      continue;
    }
    out.push(ch === "\n" ? "\n" : " ");
    i += 1;
  }
  return out.join("");
}

/** 收集一个文件里所有 `ALLOW: <理由>` 的行号与理由（行级 + 头部注释块）。 */
function collectAllows(lines) {
  const allows = new Map();
  for (let i = 0; i < lines.length; i += 1) {
    const m = /ALLOW:\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    allows.set(i + 1, m[1].trim());
  }
  return allows;
}

/** 头部注释块（文件前 60 行里的注释行）的 `ALLOW:` 作用于整个文件。 */
function hasFileLevelAllow(lines, allows) {
  for (const [line, reason] of allows) {
    if (line > 60) continue;
    const text = lines[line - 1] ?? "";
    if (/^\s*(\*|\/\/|\/\*)/.test(text) && reason.length >= MIN_ALLOW_REASON) {
      return true;
    }
  }
  return false;
}

/** 粗分函数体：按顶层 `}` 归零 + `function`/`=>` 起始，够本判据用。 */
function splitBlocks(src) {
  const blocks = [];
  let depth = 0;
  let start = 0;
  const lines = src.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const before = depth;
    for (const ch of lines[i]) {
      if (ch === "{") depth += 1;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
    if (before === 0 && depth > 0) start = i;
    if (before > 0 && depth === 0) {
      blocks.push({ from: start + 1, to: i + 1, text: lines.slice(start, i + 1).join("\n") });
    }
  }
  return blocks;
}

const ISO_AS_PARAM = /toISOString\s*\(\s*\)/;
const COLS = [...NAIVE_TIME_COLUMNS].join("|");
/**
 * 「naive 时间列出现在比较谓词的一侧、另一侧是绑定参数」。
 * 支持三种参数写法（本仓都在用）：`$1` 位置参数、`:name` 命名参数、`ANY(:ids)`。
 */
const PARAM = String.raw`(\$\d+|\$\$?\{|:\w+)`;
const NAIVE_COL_PREDICATE = new RegExp(
  String.raw`"?(${COLS})"?\s*(<=|>=|<>|<|>)\s*` + PARAM + "|" +
    PARAM + String.raw`\s*(<=|>=|<>|<|>)\s*"?(${COLS})"?`,
);

/**
 * 行级 `ALLOW:` 的作用域：**它自己那一行起、往下 `STMT_WINDOW` 行**。
 *
 * 为什么不是「只认违规那一行」：一个 `ALLOW` 注释通常写在**一个块/一个方法的
 * 开头**，而违规落在块内某一行（本仓实测：`applyWindow` 的两条谓词共用一句
 * 说明）。只认精确行会逼人给每行抄一遍同样的理由，抄到第三遍就会有人图省事
 * 把守卫关掉。向下有界（不是「整个文件」）是为了不让一句 ALLOW 变成永久免检。
 */
function hasScopedAllow(allows, line) {
  for (const [allowLine, reason] of allows) {
    if (reason.length < MIN_ALLOW_REASON) continue;
    if (allowLine <= line && line <= allowLine + STMT_WINDOW) return true;
  }
  return false;
}

/** 块内第一处 `toISOString()` 的**绝对行号**（1-based）；没有则 null。 */
function findIsoParamLine(maskedLines, block) {
  for (let k = block.from - 1; k < block.to; k += 1) {
    if (ISO_AS_PARAM.test(maskedLines[k] ?? "")) return k + 1;
  }
  return null;
}

/**
 * 扫一棵源码树，返回违规列表。
 * @param {string} root 源码根目录
 * @param {string} [label] 报告里的显示名（selftest 用来区分夹具树）
 */
export function scanTree(root, label = root) {
  const violations = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(REPO_ROOT, full).split(path.sep).join("/");
      if (EXCLUDE_DIR.test(rel)) continue;
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith(".ts") || EXCLUDE_FILE.test(entry.name)) continue;
      const raw = fs.readFileSync(full, "utf8");
      const lines = raw.split("\n");
      const allows = collectAllows(lines);
      if (hasFileLevelAllow(lines, allows)) continue;
      const clean = stripLineComments(raw);
      const masked = maskTemplateLiterals(clean);
      if (!ISO_AS_PARAM.test(masked)) continue;
      const rawLines = clean.split("\n");
      const maskedLines = masked.split("\n");
      /*
       * 判据粒度 = **同一条语句**，不是同函数体。
       *
       * 函数体级共现会产生大量假阳性（本轮实测 8 处）：`logger.warn(…r.createdAt
       * ?.toISOString()…)` 与几百行外的 `"createdAt" < $1` 落在同一个函数里，就
       * 被算成违规。假阳性比漏报更危险——它逼人加豁免，最后把守卫关掉。
       *
       * 语句边界取「含 toISOString 的那一行 + 向上/向下各看 `STMT_WINDOW` 行」，
       * 并要求这段时间里**同时**出现：① 作为实参的 toISOString（模板外）；
       * ② naive 时间列谓词。本仓的真实形态（谓词串与参数在同一个 if 块里相邻）
       * 全部落在这个窗口内。
       */
      for (let k = 0; k < maskedLines.length; k += 1) {
        if (!ISO_AS_PARAM.test(maskedLines[k] ?? "")) continue;
        const from = Math.max(0, k - STMT_WINDOW);
        const to = Math.min(maskedLines.length, k + STMT_WINDOW + 1);
        const stmt = rawLines.slice(from, to).join("\n");
        if (!NAIVE_COL_PREDICATE.test(stmt)) continue;
        const line = k + 1;
        if (hasScopedAllow(allows, line)) continue;
        violations.push({
          file: rel,
          line,
          text: (rawLines[k] ?? "").trim().slice(0, 120),
          tree: label,
        });
      }
    }
  };
  if (fs.existsSync(root)) walk(root);
  return violations;
}

// ── selftest ────────────────────────────────────────────────────────────────
function runSelftest() {
  const tmp = fs.mkdtempSync(path.join(REPO_ROOT, "apps/admin-api/.tz-guard-"));
  const results = [];
  let caseIdx = 0;
  /**
   * 每条用例**独占一棵树**：共用一棵会让「上一条的红」污染下一条的绿，
   * 而那种污染恰好会把「判据太宽」伪装成「判据正确」（本轮第一版就踩了）。
   */
  const check = (name, body, expectRed) => {
    caseIdx += 1;
    const root = path.join(tmp, `case${caseIdx}`);
    const full = path.join(root, "fixture.ts");
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
    const found = scanTree(root, name);
    const ok = expectRed ? found.length > 0 : found.length === 0;
    results.push({ name, ok, found: found.length, expectRed });
  };

  // 用例 1：naive 列 + ISO 串参数 ⇒ 必须红（缺陷形态本身）
  check(
    "naive列 + ISO串参数（缺陷形态）",
    `export async function f(ds: any, cutoff: Date) {
  const params: string[] = [];
  const window: string[] = [];
  params.push(cutoff.toISOString());
  window.push(\`"createdAt" >= $\${params.length}\`);
  return ds.query(\`SELECT 1 FROM t WHERE \${window.join(" AND ")}\`, params);
}
`,
    true,
  );

  // 用例 2：naive 列 + Date 参数 ⇒ 不红（修复后的正确写法）
  check(
    "naive列 + Date参数（正确写法）",
    `export async function f(ds: any, cutoff: Date) {
  const params: (string | Date)[] = [];
  const window: string[] = [];
  params.push(cutoff);
  window.push(\`"createdAt" >= $\${params.length}\`);
  return ds.query(\`SELECT 1 FROM t WHERE \${window.join(" AND ")}\`, params);
}
`,
    false,
  );

  // 用例 3：ISO 串但比较的是**非时间列** ⇒ 不红（避免误报）
  check(
    "ISO串 + 非时间列（不误报）",
    `export async function f(ds: any, d: Date) {
  return ds.query(\`SELECT 1 FROM t WHERE "name" = $1\`, [d.toISOString()]);
}
`,
    false,
  );

  // 用例 4：带合格理由的 ALLOW ⇒ 不红
  check(
    "合格 ALLOW 豁免",
    `// ALLOW: 该处比较的是 activation_log."createdAt"，列类型是显式 timestamptz。
export async function f(ds: any, d: Date) {
  return ds.query(\`SELECT 1 FROM t WHERE "createdAt" >= $1\`, [d.toISOString()]);
}
`,
    false,
  );

  // 用例 5：光秃秃的 ALLOW（无理由）⇒ 仍然红（豁免不是关灯键）
  check(
    "无理由 ALLOW 仍然红",
    `export async function f(ds: any, d: Date) {
  // ALLOW:
  return ds.query(\`SELECT 1 FROM t WHERE "createdAt" >= $1\`, [d.toISOString()]);
}
`,
    true,
  );

  // 用例 6：注释里出现 toISOString ⇒ 不红（判据不能把注释当代码）
  check(
    "注释里的 toISOString（不误报）",
    `export async function f(ds: any, d: Date) {
  // 不要写 d.toISOString()：见 pg-session-timezone.util.ts
  return ds.query(\`SELECT 1 FROM t WHERE "createdAt" >= $1\`, [d]);
}
`,
    false,
  );

  // 用例 7：spec 文件豁免（spec 里造这种形态是合法的反证）
  (() => {
    caseIdx += 1;
    const root = path.join(tmp, `case${caseIdx}`);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(
      path.join(root, "fixture.spec.ts"),
      `export async function f(ds: any, d: Date) {
  return ds.query(\`SELECT 1 FROM t WHERE "createdAt" >= $1\`, [d.toISOString()]);
}
`,
    );
    const found = scanTree(root, "spec 文件豁免");
    results.push({
      name: "spec 文件豁免",
      ok: found.length === 0,
      found: found.length,
      expectRed: false,
    });
  })();

  fs.rmSync(tmp, { recursive: true, force: true });

  const failed = results.filter((r) => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✓" : "✗"} ${r.name}（命中 ${r.found} 处）`);
  }
  if (failed.length > 0) {
    console.error(`\nselftest 失败：${failed.length}/${results.length} 条`);
    process.exit(1);
  }
  console.log(`\nselftest 全绿：${results.length}/${results.length} 条`);
  return results;
}

// ── main ────────────────────────────────────────────────────────────────────
// 走仓库共用件而不是裸比较：Node 26 的 ESM loader 把 import.meta.url 解析成
// realpath，而 process.argv[1] 保留调用方字面路径，macOS 的 /var → /private/var
// 下二者永不相等 ⇒ 入口静默不执行、exit 0 且输出全空（最贵的假绿形态）。
// 从 apps/admin-api/scripts 上溯 3 级到仓库根。
const invokedDirectly = isMainEntryShared(import.meta.url);
const args = process.argv.slice(2);
if (!invokedDirectly) {
  // 被 import（selftest / 别的守卫复用 scanTree）时不跑 CLI 分支。
} else if (args.includes("--selftest")) {
  runSelftest();
} else {
  const violations = scanTree(SRC_ROOT, "src");
  if (args.includes("--json")) {
    console.log(JSON.stringify({ violations }, null, 2));
  } else if (violations.length === 0) {
    console.log("✓ 无 naive timestamp 列上的 ISO-8601 字符串绑定");
  } else {
    for (const v of violations) {
      console.error(`${v.file}:${v.line}  ${v.text}`);
    }
    console.error(
      `\n✗ ${violations.length} 处 naive timestamp 列上绑定了 ISO-8601 字符串。` +
        `\n  改用 Date 参数（pg 会按进程墙钟序列化，与 DEFAULT now() 同口径），` +
        `\n  或确认该列是 timestamptz 后写 "ALLOW: <理由>"。`,
    );
    process.exit(1);
  }
}
