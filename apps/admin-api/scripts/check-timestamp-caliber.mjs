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
 * ## 豁免（**必须命名空间化 + 行级**）
 *
 * 在违规**那一行**上下各 `STMT_WINDOW`（8）行内写 `ALLOW(timestamp-caliber): <理由>`
 * （理由 ≥ 12 字符），且该标记**必须位于注释里**。已知合法豁免：绑到
 * **timestamptz** 列（`capability-activation.service.ts` 的 `applyWindow` 打的是
 * `activation_log."createdAt"`，那是显式 timestamptz，ISO 串在那里是**正确**写法）。
 * 光秃秃的 `ALLOW(...)` 仍然红。
 *
 * ⚠️ **R21 复核实测的两个整文件关灯键已删除**：
 *   ① 前 60 行任意 `ALLOW(timestamp-caliber):` 曾整文件豁免——文件头一句无意义理由
 *      就能跳过所有违规；现在只作用于它附近的违规行（±8）。
 *   ② 字符串字面量里的标记也算——`const NOTE = "ALLOW(timestamp-caliber): …"` 曾
 *      让附近的违规变绿；现在用 `stringLiteralRanges`/`stripStringsKeepComments`
 *      判定，只有**注释**里的标记才算。
 *
 * ## 结构红（扫描面塌方 ≠ 没有违规）
 *
 * 源码根缺失、或扫到的**非空** `.ts` 文件数低于 `MIN_SCANNED_TS` ⇒ **exit 1 并打印
 * 实际查找路径**（照 STC-034 的形态）。空文件（典型：540 个空 `.d.ts` 桩）不计入
 * 扫描面：删掉 `apps/admin-api/src`、改目录名、把后缀改掉，都会让判据从「扫了 608
 * 个文件」变成「扫了 0 个文件」——那不是干净，是瞎了。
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
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainEntry as isMainEntryShared } from "../../../scripts/lib/script-entry.mjs";
import {
  isInsideString,
  stringLiteralRanges,
  stripComments,
  stripStringsKeepComments,
} from "../../../scripts/lib/strip-comments.mjs";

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
/**
 * 豁免标记：**必须**写守卫名。只认 `ALLOW(timestamp-caliber): <理由>`。
 *
 * 不认裸 `ALLOW:` 是 R20 复核 P1 的修法：本仓文件头常见的 size-caps / self-call
 * `ALLOW:` 曾能整文件豁免本守卫（实测：同一违规夹具加一句 size-ALLOW，命中 1 → 0）。
 */
const ALLOW_MARKER = /ALLOW\(\s*timestamp-caliber\s*\)\s*[:：]\s*(.*)$/;
/**
 * 扫描面下界（**冻结棘轮**，不是「扫到的数量 × 比例」）。
 *
 * 当前实测：**608** 个**非空** `.ts`（2026-12-04，`apps/admin-api/src` 递归、按下面
 * 两条 EXCLUDE 剪枝后）。下界直接取实测值——R21 复核实测旧的 540 允许静默删/桩掉
 * 68 个文件（11%）仍绿；冻结在 608 后，删 1 个都会红。比例式下界是**自毁**的：删
 * 文件会让分子分母一起降，删到 0 个也满足「100% 通过」。确属有意搬迁/裁剪时，
 * 同步下调本常量并在此写明理由。
 */
export const MIN_SCANNED_TS = 608;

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

/**
 * 收集一个文件里所有**注释中的** `ALLOW(timestamp-caliber): <理由>` 行号与理由。
 *
 * R21 复核修正：
 *   · **不是**文件头整文件豁免——调用方只按行级 ±STMT_WINDOW 使用；
 *   · 标记必须在注释里：先 `stripStringsKeepComments` 抹掉字符串/模板（保留注释），
 *     再用 `stringLiteralRanges` 交叉确认匹配起点不在字符串字面量内；代码里的
 *     同形文本（语法上不可能，但正则扫描可能误认）同样被 `stripComments` 挡掉。
 *   · 别的守卫的 `ALLOW:`（size-caps / self-call / …）不进来。
 */
function collectAllows(source) {
  const text = String(source);
  const noStrings = stripStringsKeepComments(text);
  const codeOnly = stripComments(noStrings);
  const ranges = stringLiteralRanges(text);
  const allows = new Map();
  const lines = noStrings.split("\n");
  let offset = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const m = ALLOW_MARKER.exec(line);
    if (m) {
      const abs = offset + m.index;
      const inString = isInsideString(ranges, abs);
      // `codeOnly` 里同一位置被抹成空格 ⇒ 标记确实来自注释，不是代码。
      const inComment = codeOnly.slice(abs, abs + m[0].length).trim() === "";
      if (!inString && inComment) allows.set(i + 1, m[1].trim());
    }
    offset += line.length + 1;
  }
  return allows;
}

/** 文件里是否存在**未命名空间化**的 `ALLOW:`（只用于报错时给迁移提示，不构成豁免）。 */
function hasLegacyAllow(source) {
  const noStrings = stripStringsKeepComments(source);
  return noStrings.split("\n").some((line) => {
    if (!/\bALLOW\s*:/.test(line)) return false;
    return !ALLOW_MARKER.test(line);
  });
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
 * 行级 `ALLOW:` 的作用域：**违规行 ±`STMT_WINDOW`（8）行内**。
 *
 * R21 复核把旧行为「ALLOW 自己那一行起、往下 8 行」改成对称窗口：注释写在违规
 * 上方或下方都算，但只要离得远（文件头那种）就完全无效。仍然有界，不是整文件。
 */
function hasScopedAllow(allows, line) {
  for (const [allowLine, reason] of allows) {
    if (reason.length < MIN_ALLOW_REASON) continue;
    if (Math.abs(allowLine - line) <= STMT_WINDOW) return true;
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
 * 扫一棵源码树，返回违规列表 + 扫描面统计。
 *
 * `scanned` 只计**非空** `.ts` 文件：空文件（典型是成批的空 `.d.ts` 桩）不构成
 * 判据对象，不能拿来把扫描面「撑」到 608。R21 复核实测旧实现 540 个空 `.d.ts`
 * 即 `structureErrors=[]` 全绿。
 *
 * @param {string} root 源码根目录
 * @param {string} [label] 报告里的显示名（selftest 用来区分夹具树）
 * @returns {{violations: Array<{file: string, line: number, text: string, tree: string}>, scanned: number, emptyFiles: number, legacyAllowFiles: string[]}}
 */
export function scanTreeDetailed(root, label = root) {
  const violations = [];
  const legacyAllowFiles = [];
  let scanned = 0;
  let emptyFiles = 0;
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
      if (!raw.trim()) {
        emptyFiles += 1;
        continue;
      }
      scanned += 1;
      const allows = collectAllows(raw);
      if (hasLegacyAllow(raw)) legacyAllowFiles.push(rel);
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
  return { violations, scanned, emptyFiles, legacyAllowFiles };
}

/** 只要违规列表的薄封装（既有调用方/夹具用）。 */
export function scanTree(root, label = root) {
  return scanTreeDetailed(root, label).violations;
}

/**
 * 结构红：判据**不可信**的两种形态（根目录缺失 / 扫描面塌方）。
 *
 * 「读不到」与「没有问题」必须能分开（R9 STC-034 的形态）：根目录缺失、扫描面
 * 塌方都**显式失败并打印实际查找路径**，绝不 exit 0。
 *
 * @param {string} root 源码根目录
 * @param {number} scanned 实际扫到的 `.ts` 文件数
 * @returns {string[]}
 */
export function structureErrors(root, scanned) {
  if (!fs.existsSync(root)) {
    return [
      `结构红：源码根目录不存在 —— 扫描面为 0，这不是「没有违规」`,
      `  查找路径：${root}`,
      `  来源：SRC_ROOT = <本脚本目录>/../src（本脚本 ${HERE}）`,
      `  处置：确认 apps/admin-api/src 仍在；若目录改名/搬迁，同步改 SRC_ROOT，不要删掉这次扫描。`,
    ];
  }
  if (scanned < MIN_SCANNED_TS) {
    return [
      `结构红：只扫到 ${scanned} 个**非空** .ts 文件（下界 ${MIN_SCANNED_TS}）—— 扫描面塌方，判据不可信`,
      `  查找路径：${root}`,
      `  处置：确认目录/后缀没变；空文件不计扫描面。确属有意裁剪时同步下调 MIN_SCANNED_TS 并写明理由。`,
    ];
  }
  return [];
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

  // 用例 4：带合格理由的**命名空间** ALLOW ⇒ 不红
  check(
    "ALLOW(timestamp-caliber) 合格豁免",
    `// ALLOW(timestamp-caliber): 该处比较的是 activation_log."createdAt"，列类型是显式 timestamptz。
export async function f(ds: any, d: Date) {
  return ds.query(\`SELECT 1 FROM t WHERE "createdAt" >= $1\`, [d.toISOString()]);
}
`,
    false,
  );

  // 用例 5：命名空间对了但理由太短 ⇒ 仍然红（豁免不是关灯键）
  check(
    "ALLOW(timestamp-caliber) 理由过短仍然红",
    `export async function f(ds: any, d: Date) {
  // ALLOW(timestamp-caliber): 合规
  return ds.query(\`SELECT 1 FROM t WHERE "createdAt" >= $1\`, [d.toISOString()]);
}
`,
    true,
  );

  /*
   * 用例 6（R20 复核 P1 的**主回归用例**）：文件头写**别的守卫**的 `ALLOW:`。
   *
   * 修前：`collectAllows` 只认 `ALLOW:`，size-caps 的理由 ≥12 字 ⇒ 整文件豁免 ⇒ 0 命中。
   * 修后：只认 `ALLOW(timestamp-caliber):` ⇒ 该行不构成豁免 ⇒ 1 命中。
   */
  check(
    "别的守卫的 ALLOW: 头注不再整文件豁免（P1 回归）",
    `/**
 * ALLOW: Agent 控制器聚合会话/审批/触发器/配置全部 HTTP 面，新增端点后拆分属独立重构任务。
 */
export async function f(ds: any, d: Date) {
  return ds.query(\`SELECT 1 FROM t WHERE "createdAt" >= $1\`, [d.toISOString()]);
}
`,
    true,
  );

  // 用例 7：命名空间写了**别的**守卫名 ⇒ 同样不豁免（防「随便套个括号就过」）
  check(
    "ALLOW(size-caps) 不豁免本守卫",
    `// ALLOW(size-caps): 该文件是聚合面，拆分属独立重构任务，暂不处理。
export async function f(ds: any, d: Date) {
  return ds.query(\`SELECT 1 FROM t WHERE "createdAt" >= $1\`, [d.toISOString()]);
}
`,
    true,
  );

  // 用例 8：注释里出现 toISOString ⇒ 不红（判据不能把注释当代码）
  check(
    "注释里的 toISOString（不误报）",
    `export async function f(ds: any, d: Date) {
  // 不要写 d.toISOString()：见 pg-session-timezone.util.ts
  return ds.query(\`SELECT 1 FROM t WHERE "createdAt" >= $1\`, [d]);
}
`,
    false,
  );

  /*
   * 用例 8-b（R21 复核主回归）：文件头 `ALLOW(timestamp-caliber)` 曾整文件豁免。
   * 现在只按违规行 ±8 行生效；这里理由写在 L1、违规在 L30 ⇒ 必须红。
   */
  check(
    "文件头 ALLOW(timestamp-caliber) 不再整文件豁免（仅行级 ±8）",
    `// ALLOW(timestamp-caliber): 这段理由虽然够长，但离违规行超过八行，不能构成整文件豁免。
${"\n".repeat(25)}export async function f(ds: any, d: Date) {
  return ds.query(\`SELECT 1 FROM t WHERE "createdAt" >= $1\`, [d.toISOString()]);
}
`,
    true,
  );

  /*
   * 用例 8-c（R21 复核主回归）：字符串字面量里的标记曾算作 ALLOW。
   * 现在 `stringLiteralRanges` / `stripStringsKeepComments` 只认注释 ⇒ 必须红。
   */
  check(
    "字符串字面量里的 ALLOW 不算注释豁免",
    `const NOTE = "ALLOW(timestamp-caliber): 这是字符串字面量里的理由，不是注释，不能豁免";
export async function f(ds: any, d: Date) {
  return ds.query(\`SELECT 1 FROM t WHERE "createdAt" >= $1\`, [d.toISOString()]);
}
`,
    true,
  );

  // 用例 8-d：行级窗口是**对称** ±8（ALLOW 写在违规行下方也有效）的控制组
  check(
    "ALLOW 写在违规行下方 ±8 行内仍然豁免（控制组）",
    `export async function f(ds: any, d: Date) {
  return ds.query(\`SELECT 1 FROM t WHERE "createdAt" >= $1\`, [d.toISOString()]);
  // ALLOW(timestamp-caliber): 该列在 migration 里是显式 timestamptz，ISO 串写法正确。
}
`,
    false,
  );

  // 用例 9：spec 文件豁免（spec 里造这种形态是合法的反证）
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

  /*
   * 用例 10/11：**结构红**（真子进程，exit code 才算数）。
   *
   * 把本脚本原样复制到临时树的 `apps/admin-api/scripts/` 下（连同共用件），
   * 于是 SRC_ROOT 指向临时树——src 缺失/空目录时，修前是「✓ + exit 0」，
   * 修后必须「✗ 结构红 + 打印实际查找路径 + exit 1」。
   */
  const SELF = fileURLToPath(import.meta.url);
  const LIB_DIR = path.resolve(HERE, "../../../scripts/lib");
  const LIB_FILES = ["script-entry.mjs", "strip-comments.mjs", "regex-literal.mjs"];
  const runCopied = (buildTree) => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "tz-guard-struct-"));
    fs.mkdirSync(path.join(repo, "apps/admin-api/scripts"), { recursive: true });
    fs.mkdirSync(path.join(repo, "scripts/lib"), { recursive: true });
    fs.copyFileSync(SELF, path.join(repo, "apps/admin-api/scripts/check-timestamp-caliber.mjs"));
    for (const name of LIB_FILES) {
      const src = path.join(LIB_DIR, name);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(repo, "scripts/lib", name));
    }
    buildTree(repo);
    const r = spawnSync(
      process.execPath,
      [path.join(repo, "apps/admin-api/scripts/check-timestamp-caliber.mjs")],
      { encoding: "utf8" },
    );
    fs.rmSync(repo, { recursive: true, force: true });
    return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  };
  const structureCase = (name, buildTree, needles) => {
    const { code, out } = runCopied(buildTree);
    const ok = code === 1 && needles.every((n) => out.includes(n));
    results.push({ name, ok, found: 0, expectRed: true, detail: `exit ${code}` });
    if (!ok) console.error(`  ↳ ${name} 实际输出：\n${out.trim()}`);
  };

  structureCase("结构红：src 目录缺失 ⇒ exit 1 并打印查找路径", () => {}, [
    "结构红",
    "源码根目录不存在",
    path.join("apps/admin-api", "src"),
    "查找路径",
  ]);
  structureCase(
    "结构红：src 存在但扫不到 .ts ⇒ 扫描面塌方",
    (repo) => fs.mkdirSync(path.join(repo, "apps/admin-api/src"), { recursive: true }),
    ["结构红", `下界 ${MIN_SCANNED_TS}`, "扫描面塌方"],
  );
  /*
   * R21 复核主回归：540 个空 `.d.ts` 曾把旧 `scanned` 撑到 540 并让 structureErrors=[]。
   * 下界抬到 608 后，桩必须正好 608 个才能证明「空文件不计」而不是被下界顺手挡住：
   * 608 个空文件若被计数会 `scanned=608` 全绿；只计非空则 `scanned=0` 结构红。
   */
  structureCase(
    "结构红：608 个空 .d.ts 不计扫描面（R21 前为绿）",
    (repo) => {
      const dir = path.join(repo, "apps/admin-api/src");
      fs.mkdirSync(dir, { recursive: true });
      for (let i = 0; i < 608; i += 1) fs.writeFileSync(path.join(dir, `stub-${i}.d.ts`), "");
    },
    ["结构红", `下界 ${MIN_SCANNED_TS}`, "扫描面塌方"],
  );

  fs.rmSync(tmp, { recursive: true, force: true });

  const failed = results.filter((r) => !r.ok);
  for (const r of results) {
    console.log(`${r.ok ? "✓" : "✗"} ${r.name}${r.detail ? `（${r.detail}）` : `（命中 ${r.found} 处）`}`);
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
  const { violations, scanned, legacyAllowFiles } = scanTreeDetailed(SRC_ROOT, "src");
  const structure = structureErrors(SRC_ROOT, scanned);
  if (args.includes("--json")) {
    console.log(JSON.stringify({ structure, scanned, violations }, null, 2));
    process.exit(structure.length > 0 ? 1 : 0);
  }
  if (structure.length > 0) {
    console.error(`✗ ${structure[0]}`);
    for (const row of structure.slice(1)) console.error(row);
    process.exit(1);
  }
  if (violations.length === 0) {
    console.log(`✓ 无 naive timestamp 列上的 ISO-8601 字符串绑定（扫描 ${scanned} 个 .ts）`);
  } else {
    for (const v of violations) {
      console.error(`${v.file}:${v.line}  ${v.text}`);
    }
    console.error(
      `\n✗ ${violations.length} 处 naive timestamp 列上绑定了 ISO-8601 字符串。` +
        `\n  改用 Date 参数（pg 会按进程墙钟序列化，与 DEFAULT now() 同口径），` +
        `\n  或确认该列是 timestamptz 后写 "ALLOW(timestamp-caliber): <理由≥${MIN_ALLOW_REASON}字>"。`,
    );
    // 只对「违规文件里还留着裸 ALLOW:」的情况提示：那多半是以为它豁免了本守卫。
    const violatingFiles = new Set(violations.map((v) => v.file));
    const stale = legacyAllowFiles.filter((f) => violatingFiles.has(f));
    if (stale.length > 0) {
      console.error(
        `\n  ⚠ 下列文件里的裸 "ALLOW:" **不**豁免本守卫（那是别的守卫的标记）：` +
          `\n    ${stale.join("\n    ")}` +
          `\n    若确属 timestamptz 合法用法，改写成 ALLOW(timestamp-caliber): <理由>。`,
      );
    }
    process.exit(1);
  }
}
