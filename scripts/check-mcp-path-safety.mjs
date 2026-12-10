#!/usr/bin/env node
/**
 * R250：**MCP `call(<method>, <path>)` 的 path 模板插值守卫**。
 *
 * ## 治的是什么
 *
 * R249 在 `deploy_app`（`app.id`）与 `create_task_from_template`（`tpl.id`）两处，
 * 把「API 响应里的 id 直接拼进下一次请求的 path」改成先按 UUID 形状校验再拼。
 * 但那只是**逐调用点约定**：下一处再写 `` `/x/${rows.find(...).id}` `` 不会有任何信号，
 * 而这类插值一旦带上换行/控制字符/斜杠/路径穿越，就会经 sink 落进模型可读文案
 * （见 `api.ts` 的 URL 拼装与错误文案）。本守卫把「约定」变成机械判据：
 *
 *   扫 tools/ 递归下所有 .ts 与 packages/mcp-server/src/tools.ts，
 *   定位每一个 `call(<method>, <path>)`，只对 **path 参数里的 `${…}` 插值**分类：
 *   允许白名单形态，拒绝未校验的 API 响应值直接进入 path。
 *
 * ## 判据（每个 path 插值必须落到某一允许类）
 *
 *  ① **字面量**：path 是 `"…"` / `'…'` / 无插值的模板 —— 放行；
 *  ② **校验过的 SDK 入参**：裸标识符，且**同一 `server.tool(...)` 块内**的 schema 把它
 *     绑定在 `UUID_PATH_ID` / `RFC_UUID_ID` / `UUID_SHAPE` / `SAFE_APPROVAL_KEY` 上
 *     （如 `applicationId: UUID_PATH_ID.describe(...)`）—— 放行；
 *  ③ **URLSearchParams 编码 query**：块内 `const p = new URLSearchParams(...)` 的 `p`，
 *     或 `const qs = p.toString()` 的 `qs` —— 放行（query 串已被百分号编码）；
 *  ④ **`encodeURIComponent(slug)`** —— 放行（slug 是显式编码过的）；
 *  ⑤ **校验过的 API 响应值**：形如 `app.id` / `tpl.id` 的成员表达式，必须能在**同一块**
 *     里找到**支配该调用点**的 if/return guard：`if (!UUID_PATH_ID.safeParse(app.id).success)`
 *     / `if (!UUID_SHAPE.test(app.id))` 后紧跟 return/throw/continue/break（覆盖同作用域
 *     后续调用），或 `if (UUID_SHAPE.test(app.id)) { call(...) }`（只覆盖 then 分支）。
 *     间接布尔量 `const ok = UUID_SHAPE.test(x.id); if (ok) …` 按别名等价还原成直形；
 *     R252 起顶层 `&&` 合取里的**非取反**校验项也按 then 分支守卫放行（中性项不背书）；
 *     R251 前是「块内任何位置出现同形校验即放行」（会借用到另一分支），已收紧；
 *  ⑥ **其余一律红**：`rows.find(...).id`、`res.id` 这类未校验响应值、改成 `z.string()`
 *     的入参、凭空出现的标识符、以及 path 存进变量再传（`call(method, path)`，静态看不到）。
 *
 * 允许类②刻意要求「绑定在同一个 `server.tool` 块里」：跨块借用别的工具的校验等于没校验。
 * 允许类⑤刻意要求「表达式逐字同形 + 同一控制路径」：`UUID_SHAPE.test(a.id)` 既不能替
 * `b.id` 背书，也不能替另一条分支上的 `a.id` 背书。模块级 `*_SCHEMA` 常量名和 schema
 * 绑定只在**剥掉注释后**的代码里认（R251），注释里写一遍不算引用。
 *
 * ## 结构红（判据面塌了 ⇒ exit 1，绝不退化成「0 处违规」）
 *
 *  · `tools.ts` 不存在 / `tools/` 目录不存在 / 扫到的 `.ts` < `MIN_TOOL_FILES`；
 *  · `call()` 调用点 < `MIN_CALL_SITES` / path 插值 < `MIN_INTERPOLATIONS`（扫描面塌方）；
 *  · 某个 `call()` 不足两个参数、path 参数不是字符串/模板字面量、源码里注释/字符串/模板
 *    未闭合 ⇒ 结构红（点名 file:line），不是「跳过这一处」。
 *
 * ## 与 check-mcp-error-hints 的一致性
 *
 * 零依赖、离线、秒级；同一套 `guard-selftest` 黑盒夹具（`makeFixtureRepo` / `runGuard` /
 * `expectExit` / `reportCases`）；`--selftest` 只跑自检、`--root` 只给夹具用；
 * 退出码 **0 = 干净 / 1 = 违规或结构红 / 2 = 用法错误**；首行同步打 `COVERAGE_CASES`。
 *
 * ## 复核命令
 *
 * ```bash
 * node scripts/check-mcp-path-safety.mjs                 # 主判据（真仓库）
 * node scripts/check-mcp-path-safety.mjs --selftest      # 判据本身能不能红
 * ```
 *
 * ## 盲区（写清是为了能被反证，不是为了免责）
 *
 * **R251 已反证并收口的三处**（selftest 正例 + 反证⑥⑦⑧ 钉住）：
 *  · ~~同块内的跨调用借用~~：R251 起校验必须**支配**该调用点（分支 guard 只盖 then 体；
 *    return guard 只盖同/子作用域里其后的调用），兄弟分支复用同一表达式不再放行；
 *  · ~~间接校验误报~~：`const ok = validator(expr); if (ok) …` / `if (!ok) return; …`
 *    作为布尔别名安全支持（selftest 正例），不再要求改写直形；
 *  · ~~注释里的 `*_SCHEMA` 误绿~~：模块级 schema 声明与块内引用都先 `stripComments` 再判定。
 *
 * **R252 已反证并收口**（selftest 正例 + 反证⑨–⑭ 钉住）：顶层 `&&` 合取里的非取反校验项
 * （如 `if (okA && UUID_SHAPE.test(x.id))`）与 `continue`/`break` 提前退出（如
 * `if (!UUID_SHAPE.test(x.id)) continue;` 覆盖后续调用）是真安全组合，不再误报。
 *
 * 仍在的边界（如实）：
 *  · **泛型/箭头里的 `>`**：`call<Awaited<B>>(...)` 的类型参数配对是手写的浅解析，
 *    当前仓库的 `call<…>` 都是对象字面量类型，不在边界上；
 *  · **非 `call()` 的 URL 拼装**：`fetch`/`api.get` 等其它 sink 不在判据面；
 *  · **query 内容**：类③只证明「走了 URLSearchParams/encodeURIComponent」，不判 query
 *    键是否合法（那是 check-consumer-routes / check-query-param-required 的面）；
 *  · **守卫形态（R252 收口）**：直形 `if (validator(expr))` /
 *    `if (!validator(expr)) return|throw|continue|break`（含布尔别名与冗余外层括号），以及
 *    **顶层 `&&` 合取中的非取反校验项**（如 `okA && UUID_SHAPE.test(x.id)`）放行；
 *    `||` 组合、整组取反 `!(A && validator(e))`、取反合取项、三元短路仍保守红（selftest 钉住）；
 *  · **嵌套实参里的校验器**：`validator(rows.find(...).id)` 这类带嵌套括号的实参，轻量
 *    切参只取到第一层，仍按未校验响应值报红（保守）。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expectExit, makeFixtureRepo, reportCases, runGuard } from "./lib/guard-selftest.mjs";
import { printCoverageBanner } from "./lib/agent-coverage.mjs";
import { stripComments } from "./lib/strip-comments.mjs";
import { isMainEntry } from "./lib/script-entry.mjs";
// 必须在任何可能抛错的 import 之前打印：崩了 vs 零用例要能被哨兵分开看。
printCoverageBanner(import.meta.url, "expectExit");

const HERE = dirname(fileURLToPath(import.meta.url));

/** 默认仓库根：脚本位于 `<repo>/scripts/`，不依赖调用方 cwd。 */
export const REPO_ROOT = resolve(HERE, "..");

/** 判据面：聚合器 + 工具目录（含其下 `__tests__`，但只认真正的 `call()` 调用）。 */
export const MCP_TOOLS_REL = "packages/mcp-server/src/tools";
export const MCP_TOOLS_ENTRY = "packages/mcp-server/src/tools.ts";

/** 结构红下界（防「扫到 0 个 ⇒ 全绿」的静默失效）。 */
export const MIN_TOOL_FILES = 2;
export const MIN_CALL_SITES = 8;
export const MIN_INTERPOLATIONS = 3;

/** 允许拼进 path 的 SDK 入参校验器名（schema 绑定侧）。 */
export const ALLOWED_PATH_VALIDATORS = [
  "UUID_PATH_ID",
  "RFC_UUID_ID",
  "UUID_SHAPE",
  "SAFE_APPROVAL_KEY",
];

/** 允许为 API 响应值做 path 背书的校验器（同表达式校验侧）。 */
export const ALLOWED_RESPONSE_VALIDATORS = [
  "UUID_PATH_ID",
  "RFC_UUID_ID",
  "UUID_SHAPE",
];

export const EXIT_VIOLATION = 1;
export const EXIT_USAGE = 2;

/** 结构红：本守卫读不到事实 / 判据面塌了。与「业务违规」分开报。 */
export class StructureError extends Error {
  constructor(message) {
    super(message);
    this.name = "StructureError";
  }
}

function lineAt(text, offset) {
  return text.slice(0, offset).split("\n").length;
}

const isIdentStart = (ch) => typeof ch === "string" && /[A-Za-z_$]/.test(ch);
const isIdentPart = (ch) => typeof ch === "string" && /[\w$]/.test(ch);
const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

/* ──────────────────────────── 轻量源码扫描器 ──────────────────────────── */

/**
 * 找 `${ … }` 的配对 `}`（从 `{` 之后开始）。跳过注释/字符串/嵌套模板/正则。
 * 只数花括号：表达式里的 `(a, b) => …` 与数组下标不影响配对。
 */
function findBraceClose(src, from, file) {
  let depth = 0;
  let i = from;
  while (i < src.length) {
    const j = skipTrivia(src, i, file);
    if (j !== i) { i = j; continue; }
    const ch = src[i];
    if (ch === "{") { depth += 1; i += 1; continue; }
    if (ch === "}") {
      if (depth === 0) return i;
      depth -= 1; i += 1; continue;
    }
    i += 1;
  }
  throw new StructureError(`${file}:${lineAt(src, from)} 模板插值没有闭合的 \`}\``);
}

/**
 * 解析反引号模板：返回结束下标与每个 `${expr}` 的原文。
 */
function parseTemplate(src, start, file) {
  const expressions = [];
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") { i += 2; continue; }
    if (ch === "`") return { end: i + 1, expressions };
    if (ch === "$" && src[i + 1] === "{") {
      const exprStart = i + 2;
      const close = findBraceClose(src, exprStart, file);
      expressions.push({
        expr: src.slice(exprStart, close).trim(),
        line: lineAt(src, exprStart),
      });
      i = close + 1;
      continue;
    }
    i += 1;
  }
  throw new StructureError(`${file}:${lineAt(src, start)} 模板字面量没有闭合的反引号`);
}

function skipQuoted(src, start, quote, file) {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") { i += 2; continue; }
    if (ch === quote) return i + 1;
    if (ch === "\n") throw new StructureError(`${file}:${lineAt(src, start)} 字符串字面量跨行未闭合`);
    i += 1;
  }
  throw new StructureError(`${file}:${lineAt(src, start)} 字符串字面量未闭合`);
}

/**
 * `/` 是否像正则字面量起始：前一个有效字符是 `(,=:[!&|?{};` 或行首。
 * 仅用于跳过 `SAFE_APPROVAL_KEY` 一类的 `.regex(/…/)`，避免把 `/` 误当除号。
 */
function regexAllowedBefore(src, i) {
  let k = i - 1;
  while (k >= 0 && /\s/.test(src[k])) k -= 1;
  if (k < 0) return true;
  return "(,=:[!&|?{};".includes(src[k]);
}

function skipRegex(src, start, file) {
  let i = start + 1;
  let inClass = false;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") { i += 2; continue; }
    if (ch === "\n") throw new StructureError(`${file}:${lineAt(src, start)} 正则字面量跨行未闭合`);
    if (ch === "[") { inClass = true; i += 1; continue; }
    if (ch === "]") { inClass = false; i += 1; continue; }
    if (ch === "/" && !inClass) return i + 1;
    i += 1;
  }
  throw new StructureError(`${file}:${lineAt(src, start)} 正则字面量未闭合`);
}

/** 从 `i` 起跳过一段 trivia（空白/注释/字符串/模板/正则），返回新的下标。 */
function skipTrivia(src, i, file) {
  const n = src.length;
  for (;;) {
    const ch = src[i];
    if (ch === undefined) return i;
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === "/" && src[i + 1] === "/") {
      const e = src.indexOf("\n", i + 2);
      i = e === -1 ? n : e + 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const e = src.indexOf("*/", i + 2);
      if (e === -1) throw new StructureError(`${file}:${lineAt(src, i)} 块注释未闭合`);
      i = e + 2;
      continue;
    }
    if (ch === "'" || ch === '"') { i = skipQuoted(src, i, ch, file); continue; }
    if (ch === "`") { i = parseTemplate(src, i, file).end; continue; }
    if (ch === "/" && regexAllowedBefore(src, i)) { i = skipRegex(src, i, file); continue; }
    return i;
  }
}

/** 只跳过实参前的空白/注释——不能调用 skipTrivia（那会把实参本身当 trivia 吃掉）。 */
function skipArgLeading(src, i, file) {
  const n = src.length;
  for (;;) {
    const ch = src[i];
    if (ch === undefined) return i;
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === "/" && src[i + 1] === "/") {
      const e = src.indexOf("\n", i + 2);
      i = e === -1 ? n : e + 1;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const e = src.indexOf("*/", i + 2);
      if (e === -1) throw new StructureError(`${file}:${lineAt(src, i)} 块注释未闭合`);
      i = e + 2;
      continue;
    }
    return i;
  }
}

/** 跳过 `call<…>` 的类型参数（含嵌套 `<>` 与 `=>`），返回 `>` 之后的下标。 */
function skipTypeArgs(src, start, file) {
  let depth = 0;
  let i = start;
  while (i < src.length) {
    const j = skipTrivia(src, i, file);
    if (j !== i) { i = j; continue; }
    if (src[i] === "=" && src[i + 1] === ">") { i += 2; continue; }
    if (src[i] === "<") { depth += 1; i += 1; continue; }
    if (src[i] === ">") {
      depth -= 1; i += 1;
      if (depth === 0) return i;
      continue;
    }
    i += 1;
  }
  throw new StructureError(`${file}:${lineAt(src, start)} call<…> 的类型参数没有闭合的 \`>\``);
}

/** 从 `(` 起解析实参列表，按顶层逗号切分，返回各参数 span 与右括号之后的下标。 */
function parseCallArgs(src, open, file) {
  const args = [];
  let i = open + 1;
  let argStart = skipArgLeading(src, i, file);
  let depth = 0;
  while (i < src.length) {
    const j = skipTrivia(src, i, file);
    if (j !== i) { i = j; continue; }
    const ch = src[i];
    if (ch === "(" || ch === "[" || ch === "{") { depth += 1; i += 1; continue; }
    if (ch === ")" || ch === "]" || ch === "}") {
      if (ch === ")" && depth === 0) {
        args.push({ start: argStart, end: i, text: src.slice(argStart, i).trim() });
        return { args, end: i + 1 };
      }
      depth -= 1; i += 1; continue;
    }
    if (ch === "," && depth === 0) {
      args.push({ start: argStart, end: i, text: src.slice(argStart, i).trim() });
      argStart = skipArgLeading(src, i + 1, file);
    }
    i += 1;
  }
  throw new StructureError(`${file}:${lineAt(src, open)} call(...) 没有闭合的 \`)\``);
}

/**
 * 全文件扫描：拿到所有 `call(...)` 的调用点及其 path 实参原文。
 * 注释里的 `call(method, path)` 示例（tools.ts:558）会被 skipTrivia 抹掉，不产生假阳性。
 */
export function scanSource(src, file) {
  const calls = [];
  let i = 0;
  while (i < src.length) {
    const j = skipTrivia(src, i, file);
    if (j !== i) { i = j; continue; }
    const ch = src[i];
    if (!isIdentStart(ch)) { i += 1; continue; }
    const word = /^[A-Za-z_$][\w$]*/.exec(src.slice(i, i + 200))[0];
    if (word === "call") {
      let k0 = i - 1;
      while (k0 >= 0 && /\s/.test(src[k0])) k0 -= 1;
      if (src[k0] !== ".") { // 排除 `obj.call(...)`（Function.prototype.call）
        let k = skipTrivia(src, i + word.length, file);
        if (src[k] === "<") k = skipTrivia(src, skipTypeArgs(src, k, file), file);
        if (src[k] === "(") {
          const parsed = parseCallArgs(src, k, file);
          calls.push({ offset: i, line: lineAt(src, i), args: parsed.args });
          i = parsed.end;
          continue;
        }
      }
    }
    i += word.length;
  }
  return calls;
}

/* ──────────────────────────── 控制路径守卫（R251） ──────────────────────────── */

/** 找 `(` 的配对 `)`（跳过 trivia 与嵌套括号）。 */
function findParenClose(src, open, file) {
  let depth = 0;
  let i = open;
  while (i < src.length) {
    const j = skipTrivia(src, i, file);
    if (j !== i) { i = j; continue; }
    const ch = src[i];
    if (ch === "(") { depth += 1; i += 1; continue; }
    if (ch === ")") {
      depth -= 1; i += 1;
      if (depth === 0) return i - 1;
      continue;
    }
    i += 1;
  }
  throw new StructureError(`${file}:${lineAt(src, open)} if 条件没有闭合的 \`)\``);
}

/**
 * 每个偏移处的花括号作用域路径（从外到内的开括号下标）。
 * 只看代码里的括号：注释/字符串/模板/正则由 skipTrivia 整段跳过。
 */
function scopePaths(src, file) {
  const paths = new Array(src.length + 1);
  const stack = [];
  let i = 0;
  while (i < src.length) {
    const j = skipTrivia(src, i, file);
    if (j !== i) {
      for (let k = i; k < j; k += 1) paths[k] = stack.slice();
      i = j;
      continue;
    }
    const ch = src[i];
    if (ch === "{") { stack.push(i); i += 1; paths[i] = stack.slice(); continue; }
    if (ch === "}") { stack.pop(); i += 1; paths[i] = stack.slice(); continue; }
    paths[i] = stack.slice();
    i += 1;
  }
  paths[src.length] = stack.slice();
  return paths;
}

/** `const ok = VALIDATOR(expr)`（或 `.success`）的布尔别名：ok → expr。 */
function validatorAliases(code) {
  const map = new Map();
  const re = new RegExp(
    `\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*` +
      `(${ALLOWED_RESPONSE_VALIDATORS.join("|")})\\s*\\.\\s*(?:safeParse|test)\\s*\\(([^)]*?)\\)`,
    "g",
  );
  for (const m of code.matchAll(re)) map.set(m[1], norm(m[3]));
  return map;
}

/** 提前退出语句（R252）：continue/break 在循环/switch 体内同样支配其后的调用。 */
const EARLY_EXIT_WORDS = ["return", "throw", "continue", "break"];

/**
 * if 体里是否真有提前退出语句。用 skipTrivia 跳过字符串/模板/正则后再认关键字，
 * 避免 `log("return")` 这类文案被当成 guard（那会给后续调用假背书）。
 */
function containsEarlyExit(text, file) {
  let i = 0;
  while (i < text.length) {
    const j = skipTrivia(text, i, file);
    if (j !== i) { i = j; continue; }
    const ch = text[i];
    if (isIdentStart(ch)) {
      const word = /^[A-Za-z_$][\w$]*/.exec(text.slice(i))[0];
      if (EARLY_EXIT_WORDS.includes(word)) return true;
      i += word.length;
      continue;
    }
    i += 1;
  }
  return false;
}

/** 剥掉冗余的外层括号（只剥「整段被一对括号包住」的情形），返回剥净后的文本。 */
function stripOuterParens(text, file) {
  let s = norm(text);
  for (;;) {
    if (!s.startsWith("(")) return s;
    let close;
    try { close = findParenClose(s, 0, file); }
    catch { return s; } // 括号没闭合 ⇒ 结构红由扫描器负责，这里不重复报
    if (close !== s.length - 1) return s;
    s = norm(s.slice(1, close));
  }
}

/**
 * 把条件在顶层按 `&&` 切成合取项（跳过括号/字符串/模板/正则里的 `&&`）。
 * `||` 不切——含 `||` 的条件整体不可判定，parseGuardCondition 会拒收 ⇒ 保守红。
 */
function splitConjunctions(cond, file) {
  const text = norm(cond);
  const parts = [];
  let start = 0;
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const j = skipTrivia(text, i, file);
    if (j !== i) { i = j; continue; }
    const ch = text[i];
    if ("([{".includes(ch)) { depth += 1; i += 1; continue; }
    if (")]}".includes(ch)) { depth = Math.max(0, depth - 1); i += 1; continue; }
    if (ch === "&" && text[i + 1] === "&" && depth === 0) {
      parts.push(norm(text.slice(start, i)));
      i += 2;
      start = i;
      continue;
    }
    i += 1;
  }
  parts.push(norm(text.slice(start)));
  return parts;
}

/** if 条件 → `{ expr, negated }`；只认校验器直形或已登记的布尔别名。 */
function parseGuardCondition(cond, aliases, file = "condition") {
  let text = stripOuterParens(cond, file);
  let negated = false;
  for (;;) {
    const m = /^!\s*([\s\S]+)$/.exec(text);
    if (!m) break;
    negated = !negated;
    text = stripOuterParens(m[1], file);
  }
  const direct = new RegExp(
    `^(${ALLOWED_RESPONSE_VALIDATORS.join("|")})\\s*\\.\\s*(?:safeParse|test)\\s*\\(([^)]*?)\\)` +
      `(?:\\s*\\.\\s*success)?$`,
  ).exec(text);
  if (direct) return { expr: norm(direct[2]), negated };
  if (/^[A-Za-z_$][\w$]*$/.test(text) && aliases.has(text)) {
    return { expr: aliases.get(text), negated };
  }
  return null;
}

/** if 体：有花括号取花括号区间，否则取到下一条语句结束（含单句 guard）。 */
function ifBodySpan(code, from, file) {
  let k = skipTrivia(code, from, file);
  if (code[k] === "{") {
    const close = findBraceClose(code, k + 1, file);
    return { start: k, end: close + 1, text: code.slice(k + 1, close) };
  }
  const start = k;
  let depth = 0;
  while (k < code.length) {
    const j = skipTrivia(code, k, file);
    if (j !== k) { k = j; continue; }
    const ch = code[k];
    if ("([{".includes(ch)) { depth += 1; k += 1; continue; }
    if (")]}".includes(ch)) {
      if (depth === 0) return { start, end: k, text: code.slice(start, k) };
      depth -= 1; k += 1; continue;
    }
    if (ch === ";" && depth === 0) return { start, end: k + 1, text: code.slice(start, k + 1) };
    if (ch === "\n" && depth === 0 && k > start) return { start, end: k, text: code.slice(start, k) };
    k += 1;
  }
  return { start, end: k, text: code.slice(start, k) };
}

/**
 * 同一控制路径上的校验守卫：
 *  · `if (validator(expr)) { … }` / `if (validator(expr)) stmt` —— 只覆盖 then 体；
 *  · `if (!validator(expr)) return|throw|continue|break;` —— 覆盖**同作用域及其子作用域**里该语句之后的调用；
 *  · `if (A && validator(expr) && B) { … }`（R252）—— 顶层合取里的**每个非取反**校验项
 *    各出一条 then 分支守卫；A/B 是中性项，不替任何表达式背书；
 *    取反合取项、`||`、整组取反 `!(A && validator(e))`、三元短路都不放行（保守红）。
 * `const ok = validator(expr); if (ok) …` 由 validatorAliases 等价还原成直形。
 */
function collectGuards(code, file, paths) {
  const guards = [];
  const aliases = validatorAliases(code);
  for (const m of code.matchAll(/\bif\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    let close;
    try { close = findParenClose(code, open, file); }
    catch { continue; } // 括号未闭合已由 scanSource/parseTemplate 判结构红，这里不重复报
    let body;
    try { body = ifBodySpan(code, close + 1, file); }
    catch { continue; } // 花括号未闭合 ⇒ 结构红由扫描器报，这里不再重复
    const scopePath = paths[m.index] ?? [];
    const earlyExit = containsEarlyExit(body.text, file);
    const push = (expr, mode) => guards.push({
      expr,
      mode,
      start: m.index,
      end: body.end,
      bodyStart: body.start,
      bodyEnd: body.end,
      scopePath,
    });

    let parts;
    try { parts = splitConjunctions(code.slice(open + 1, close), file); }
    catch { continue; }
    if (parts.length === 1) {
      const parsed = parseGuardCondition(parts[0], aliases, file);
      if (!parsed) continue;
      if (parsed.negated) {
        if (earlyExit) push(parsed.expr, "return");
      } else {
        push(parsed.expr, "branch");
      }
      continue;
    }
    // 顶层 `&&` 合取：只认非取反的校验项，且只作 then 分支守卫。
    // 提前退出 + 合取的语义是德摩根反转，不能逐项背书 ⇒ 这里不产 "return" 守卫。
    for (const part of parts) {
      let parsed;
      try { parsed = parseGuardCondition(part, aliases, file); }
      catch { parsed = null; }
      if (!parsed || parsed.negated) continue;
      push(parsed.expr, "branch");
    }
  }
  return guards;
}

/** guard 是否支配这个调用点：作用域是同一条（或祖先），且位置落在 guard 覆盖的区间内。 */
function coversCall(guard, callOffset, paths) {
  const cp = paths[callOffset] ?? [];
  if (!guard.scopePath.every((v, i) => cp[i] === v)) return false;
  if (guard.mode === "return") return callOffset > guard.end;
  return callOffset >= guard.bodyStart && callOffset <= guard.bodyEnd;
}

/* ──────────────────────────── 逐块证据抽取 ──────────────────────────── */

/** `server.tool(` 的块边界：每个块的证据只在本块内生效（防跨工具借用校验）。 */
function toolBlocks(src) {
  const starts = [];
  let i = 0;
  while (i < src.length) {
    const j = skipTrivia(src, i, "blocks");
    if (j !== i) { i = j; continue; }
    if (isIdentStart(src[i])) {
      const word = /^[A-Za-z_$][\w$]*/.exec(src.slice(i, i + 200))[0];
      if (word === "tool" && src[i - 1] === ".") starts.push(i - 1);
      i += word.length;
      continue;
    }
    i += 1;
  }
  return starts.map((start, idx) => ({
    start,
    end: idx + 1 < starts.length ? starts[idx + 1] : src.length,
  }));
}

/** 块内证据：schema 绑定 / query 变量 / 已被校验的响应表达式。 */
function extractBindings(text) {
  const out = new Set();
  const re = new RegExp(`\\b([A-Za-z_$][\\w$]*)\\s*:\\s*(${ALLOWED_PATH_VALIDATORS.join("|")})\\b`, "g");
  for (const m of text.matchAll(re)) out.add(m[1]);
  return out;
}

/**
 * 模块级 schema 常量（`const UPDATE_TASK_SCHEMA = { taskId: UUID_PATH_ID, … }`）。
 * `server.tool(..., UPDATE_TASK_SCHEMA, …)` 的绑定不在块内，必须按**被引用的常量名**补进来。
 */
export function moduleSchemas(src, file = "module") {
  const map = new Map();
  const code = stripComments(src); // 注释里的假声明/假常量名不给背书（R251）
  const decl = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\{/g;
  for (const m of code.matchAll(decl)) {
    const open = code.indexOf("{", m.index + m[0].length - 1);
    let close;
    try { close = findBraceClose(code, open + 1, file); }
    catch { continue; } // 非对象字面量的声明（如 `const x = {…}` 被截断）不是本守卫的取数面
    const bindings = extractBindings(code.slice(open + 1, close));
    if (bindings.size > 0) map.set(m[1], bindings);
  }
  return map;
}

export function blockEvidence(blockSrc, schemas = new Map(), file = "block") {
  const code = stripComments(blockSrc); // R251：注释里的 *_SCHEMA 名字不给出任何背书
  const validatedInputs = extractBindings(code);
  for (const [name, bindings] of schemas) {
    if (!new RegExp(`\\b${name}\\b`).test(code)) continue;
    for (const v of bindings) validatedInputs.add(v);
  }

  const queryVars = new Set();
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+URLSearchParams\s*\(/g)) {
    queryVars.add(m[1]);
  }
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*\.\s*toString\s*\(\s*\)/g)) {
    if (queryVars.has(m[2])) queryVars.add(m[1]);
  }

  const paths = scopePaths(code, file);
  const guards = collectGuards(code, file, paths);
  return { validatedInputs, queryVars, guards, paths };
}

/**
 * 单一 path 插值的分类。返回 `{ ok, kind }`；`kind` 用于报告与 selftest 断言。
 */
export function classify(expr, evidence, callOffset = 0) {
  const e = norm(expr);
  if (/^encodeURIComponent\s*\(/.test(e)) return { ok: true, kind: "encodeURIComponent slug" };
  if (/^[A-Za-z_$][\w$]*$/.test(e)) {
    if (evidence.validatedInputs.has(e)) return { ok: true, kind: "校验过的 SDK 入参" };
    if (evidence.queryVars.has(e)) return { ok: true, kind: "URLSearchParams query" };
    return { ok: false, kind: "未校验的入参插值", expr: e };
  }
  if (evidence.paths && (evidence.guards ?? []).some(
    (g) => g.expr === e && coversCall(g, callOffset, evidence.paths),
  )) {
    return { ok: true, kind: "校验过的 API 响应值（同一控制路径）" };
  }
  return { ok: false, kind: "未校验的 API 响应值", expr: e };
}

/* ──────────────────────────── 主判据 ──────────────────────────── */

function listToolFiles(root) {
  const base = join(root, MCP_TOOLS_REL);
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile() && e.name.endsWith(".ts")) out.push(abs);
    }
  };
  walk(base);
  return out.sort();
}

/**
 * @returns {{violations: string[], structural: string[], stats: null|object}}
 */
export function check(root = REPO_ROOT) {
  const violations = [];
  const structural = [];
  const entry = join(root, MCP_TOOLS_ENTRY);
  const dir = join(root, MCP_TOOLS_REL);

  if (!existsSync(entry)) {
    structural.push(`判据面事实源不存在：\`${MCP_TOOLS_ENTRY}\`（聚合器被搬走/改名？）`);
  }
  if (!existsSync(dir)) {
    structural.push(`判据面事实源不存在：\`${MCP_TOOLS_REL}/\`（工具目录被搬走/改名？）`);
  }
  if (structural.length > 0) return { violations, structural, stats: null };

  let files;
  try { files = listToolFiles(root); }
  catch (err) {
    structural.push(`工具目录读不出来（\`${MCP_TOOLS_REL}/\`）：${err.message}`);
    return { violations, structural, stats: null };
  }
  if (files.length < MIN_TOOL_FILES) {
    structural.push(`工具目录只扫到 ${files.length} 个 .ts（下界 ${MIN_TOOL_FILES}）—— 扫描面塌方，不许判绿`);
    return { violations, structural, stats: null };
  }
  files.unshift(entry);

  let callSites = 0;
  let interpolations = 0;
  let allowed = 0;
  const perFile = [];

  for (const abs of files) {
    const rel = abs.slice(root.length + 1);
    let src;
    try { src = readFileSync(abs, "utf8"); }
    catch (err) {
      structural.push(`${rel} 读不出来：${err.message}`);
      continue;
    }
    let calls;
    try { calls = scanSource(src, rel); }
    catch (err) {
      if (err instanceof StructureError) structural.push(`${rel}: ${err.message}`);
      else structural.push(`${rel}: 扫描器崩了：${err.message}`);
      continue;
    }
    const blocks = toolBlocks(src);
    const schemas = moduleSchemas(src, rel);
    let fileCalls = 0;
    let fileInterps = 0;
    for (const callSite of calls) {
      callSites += 1;
      fileCalls += 1;
      if (callSite.args.length < 2) {
        structural.push(
          `${rel}:${callSite.line} \`call(...)\` 只有 ${callSite.args.length} 个参数 —— 读不到 path，判据面不完整`,
        );
        continue;
      }
      const pathArg = callSite.args[1];
      const text = pathArg.text;
      let exprs = [];
      if (/^(['"])/.test(text)) {
        // 字符串字面量：无插值，安全。
      } else if (text.startsWith("`")) {
        try { exprs = parseTemplate(src, pathArg.start, rel).expressions; }
        catch (err) {
          structural.push(`${rel}:${callSite.line} path 模板解析失败：${err.message}`);
          continue;
        }
      } else {
        structural.push(
          `${rel}:${callSite.line} path 参数不是字符串/模板字面量（\`${norm(text).slice(0, 60)}\`）—— ` +
            `把路径存进变量再传会让本守卫完全看不到它，属于判据面塌陷，必须点名`,
        );
        continue;
      }
      const block = blocks.filter((b) => b.start <= callSite.offset).pop();
      const blockSrc = block ? src.slice(block.start, block.end) : src;
      const callOffset = block ? callSite.offset - block.start : callSite.offset;
      let evidence;
      try { evidence = blockEvidence(blockSrc, schemas, rel); }
      catch (err) {
        structural.push(`${rel}:${callSite.line} 控制路径证据抽取失败：${err.message}`);
        continue;
      }
      for (const { expr, line } of exprs) {
        interpolations += 1;
        fileInterps += 1;
        const verdict = classify(expr, evidence, callOffset);
        if (verdict.ok) {
          allowed += 1;
          continue;
        }
        violations.push(
          `${rel}:${line} path 插值 \`${verdict.expr}\` = **${verdict.kind}** —— ` +
            `只允许字面量 / UUID_PATH_ID|RFC_UUID_ID|UUID_SHAPE|SAFE_APPROVAL_KEY 校验过的入参 / ` +
            `URLSearchParams query / encodeURIComponent slug / 同表达式校验过的响应值。\n` +
            `    修法：**改调用点** —— 入参在 schema 上收紧为对应校验器；响应值拼进 path 前先 ` +
            `if (!UUID_PATH_ID.safeParse(x.id).success) return JSON_ERROR(...)` +
            `（或 \`UUID_SHAPE.test(x.id)\`），校验不过不发第二次请求、不回显原始 id。`,
        );
      }
    }
    perFile.push({ file: rel, calls: fileCalls, interpolations: fileInterps });
  }

  if (callSites < MIN_CALL_SITES) {
    structural.push(`只找到 ${callSites} 个 \`call()\` 调用点（下界 ${MIN_CALL_SITES}）—— 扫描面塌方`);
  }
  if (interpolations < MIN_INTERPOLATIONS) {
    structural.push(`只找到 ${interpolations} 处 path 插值（下界 ${MIN_INTERPOLATIONS}）—— 扫描面塌方`);
  }
  if (structural.length > 0) return { violations, structural, stats: null };
  return {
    violations,
    structural,
    stats: { files: files.length, callSites, interpolations, allowed, perFile },
  };
}

export function report(result) {
  const { violations, structural, stats } = result;
  if (structural.length > 0) {
    process.stdout.write(`\n✘ MCP path 插值守卫：判据面不可信（结构红）\n\n`);
    for (const s of structural) process.stdout.write(`  · ${s}\n`);
    process.stdout.write(
      `\n  这不是「path 都安全」，是**本守卫读不到/读不全事实** ⇒ 修扫描面或修解析口径（别把判据改成跳过）。\n`,
    );
    return EXIT_VIOLATION;
  }
  if (stats) {
    process.stdout.write(
      `\nMCP path 插值守卫（\`${MCP_TOOLS_ENTRY}\` + \`${MCP_TOOLS_REL}/**/*.ts\`）\n` +
        `  扫描 ${stats.files} 个文件 · \`call()\` ${stats.callSites} 处 · path 插值 ${stats.interpolations} 处` +
        `（允许 ${stats.allowed} / 拒绝 ${violations.length}）\n`,
    );
  }
  if (violations.length > 0) {
    process.stdout.write(`\n✘ 未校验 path 插值 ${violations.length} 处：\n\n`);
    for (const v of violations) process.stdout.write(`  · ${v}\n\n`);
    return EXIT_VIOLATION;
  }
  process.stdout.write(
    `\n✔ 0 处未校验 path 插值：所有 \`call(method, path)\` 的 \`\${…}\` 都落在允许类内\n`,
  );
  return 0;
}

/** 解析 argv；未知参数 ⇒ 抛（由 main 转成 exit 2），不静默忽略。 */
export function parseCliArgs(argv) {
  const opts = { selftest: false, root: REPO_ROOT };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--selftest") opts.selftest = true;
    else if (a === "--root") {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("-")) throw new Error("`--root` 后面缺目录参数");
      opts.root = resolve(v);
      i += 1;
    } else if (a.startsWith("--root=")) opts.root = resolve(a.slice("--root=".length));
    else throw new Error(`未知参数 \`${a}\`（只认 --selftest / --root <dir>）`);
  }
  return opts;
}

/* ──────────────────────────── selftest ──────────────────────────── */

/** 控制组：9 个安全调用点（含 6 处插值），满足扫描面下界。 */
const SAFE_CALLS = [
  '"/applications"',
  "`/applications/${applicationId}`",
  "`/tasks/${taskId}`",
  "`/sop?${params}`",
  "`/sop/by-slug/${encodeURIComponent(slug)}`",
  "`/agent/sessions/${sessionId}/approvals/${approvalKey}/grant`",
  '"/executors"',
  "`/executors/${executorId}`",
  "`/mutex-groups/${groupId}?force=true`",
];
const SAFE_BINDINGS = {
  applicationId: "UUID_PATH_ID",
  taskId: "UUID_PATH_ID",
  sessionId: "UUID_PATH_ID",
  approvalKey: "SAFE_APPROVAL_KEY",
  executorId: "RFC_UUID_ID",
  groupId: "UUID_PATH_ID",
};
const SAFE_PRELUDE = '      const params = new URLSearchParams({ page: "1" });';

function toolSource({ bindings = {}, prelude = "", calls = [] } = {}) {
  const schema = Object.entries(bindings).map(([k, v]) => `      ${k}: ${v},`).join("\n");
  const callLines = calls.map((c, i) => `      const r${i} = await call<unknown>("GET", ${c});`).join("\n");
  return [
    'import { UUID_PATH_ID, RFC_UUID_ID, UUID_SHAPE, SAFE_APPROVAL_KEY } from "./shared";',
    'import type { ApiCall } from "./shared";',
    "export function registerFixtureTools(server: McpServer, call: ApiCall): void {",
    "  server.tool(",
    '    "fixture_tool",',
    '    "fixture tool",',
    "    {",
    schema,
    "    },",
    "    async (args) => {",
    prelude,
    callLines,
    "      return JSON_CONTENT(null);",
    "    },",
    "  );",
    "}",
    "",
  ].join("\n");
}

/**
 * 造一棵夹具仓库。`extra` 是追加到控制组上的语句/调用；`dropEntry` 模拟扫描面塌方。
 */
function makeRepo({ bindings = {}, prelude = "", calls = [], dropEntry = false } = {}) {
  const src = toolSource({
    bindings: { ...SAFE_BINDINGS, ...bindings },
    prelude: [SAFE_PRELUDE, prelude].filter(Boolean).join("\n"),
    calls: [...SAFE_CALLS, ...calls],
  });
  const files = {
      "packages/mcp-server/src/tools/fixture.ts":
      'import type { ApiCall } from "./shared";\nexport function registerFixture(call: ApiCall): void {\n  call("GET", "/ping");\n}\n',
    "packages/mcp-server/src/tools/shared.ts":
      'export const UUID_SHAPE = /^[0-9a-f-]{36}$/;\nexport const UUID_PATH_ID = UUID_SHAPE;\nexport const RFC_UUID_ID = UUID_SHAPE;\nexport const SAFE_APPROVAL_KEY = UUID_SHAPE;\n',
  };
  if (!dropEntry) files["packages/mcp-server/src/tools.ts"] = src;
  return makeFixtureRepo(files, { prefix: "mcp-path-safety-" });
}

/** 两处 R249 修复的同形夹具：响应值先做 UUID 形状校验再拼 path。 */
const FIXED_PRELUDE = [
  "      const app = { id: '' };",
  "      const tpl = { id: '' };",
  "      if (!UUID_PATH_ID.safeParse(app.id).success) return;",
  "      if (!UUID_SHAPE.test(tpl.id)) return;",
].join("\n");
const FIXED_CALLS = [
  "`/app-deployments/applications/${app.id}/deploy`",
  "`/task-templates/${tpl.id}/instantiate`",
];

export function selftest() {
  const guard = join(REPO_ROOT, "scripts/check-mcp-path-safety.mjs");
  const run = (repo, extra = []) =>
    runGuard(guard, { args: ["--root", repo.dir, ...extra], cwd: REPO_ROOT });
  const withRepo = (name, spec, fn) => {
    cases.push({
      name,
      fn: () => {
        const repo = makeRepo(spec);
        try { fn(repo); } finally { repo.cleanup(); }
      },
    });
  };
  const cases = [];

  // ① 正例控制组：字面量 + 四类允许插值 ⇒ exit 0。
  withRepo("正例控制组：字面量 / 校验入参 / URLSearchParams / encodeURIComponent / SAFE_APPROVAL_KEY ⇒ exit 0",
    {}, (repo) => {
      expectExit(run(repo), {
        code: 0,
        contains: ["0 处未校验 path 插值", "path 插值"],
        absent: ["结构红", "未校验 path 插值 "],
        label: "正例控制组",
      });
    });

  // ② 两处 R249 修复后的正例（同形）：必须绿，否则守卫把修复本身误报。
  withRepo("正例：两处 R249 修复形状（UUID_PATH_ID.safeParse(app.id) / UUID_SHAPE.test(tpl.id)）⇒ exit 0",
    { prelude: FIXED_PRELUDE, calls: FIXED_CALLS }, (repo) => {
      expectExit(run(repo), {
        code: 0,
        contains: ["0 处未校验 path 插值"],
        absent: ["未校验的 API 响应值", "app.id` ="],
        label: "两处修复正例",
      });
    });

  // ③ 旧缺陷反例：同一对调用点去掉校验语句 ⇒ 必须红并逐条点名。
  withRepo("反证①：旧缺陷——app.id / tpl.id 未校验直接进 path ⇒ exit 1 且点名两处",
    {
      prelude: "      const app = { id: '' };\n      const tpl = { id: '' };",
      calls: FIXED_CALLS,
    }, (repo) => {
      expectExit(run(repo), {
        code: 1,
        contains: ["未校验 path 插值 2 处", "app.id", "tpl.id", "未校验的 API 响应值"],
        absent: ["0 处未校验 path 插值"],
        label: "旧缺陷反例",
      });
    });

  // ④ 典型 `rows.find(...).id` 形态 ⇒ 红。
  withRepo("反证②：rows.find(...).id 直接进 path（典型未校验响应值）⇒ exit 1",
    {
      bindings: { appName: "z.string()" },
      calls: ["`/tasks/${rows.find((r) => r.name === appName).id}`"],
    }, (repo) => {
      expectExit(run(repo), {
        code: 1,
        contains: ["未校验的 API 响应值", "rows.find"],
        absent: ["0 处未校验 path 插值"],
        label: "rows.find 反例",
      });
    });

  // ⑤ 入参从校验器降级成 z.string() ⇒ 红（判据盯的是 schema 绑定，不是名字）。
  withRepo("反证③：SDK 入参 schema 从 UUID_PATH_ID 改成 z.string() ⇒ exit 1",
    { bindings: { taskId: "z.string()" } }, (repo) => {
      expectExit(run(repo), {
        code: 1,
        contains: ["未校验的入参插值", "taskId"],
        absent: ["0 处未校验 path 插值"],
        label: "入参降级反例",
      });
    });

  // ⑥ R251 正例：间接布尔校验（const ok = validator(expr) + if(ok)/if(!ok)）安全支持，不误报。
  withRepo("正例 R251：间接布尔校验 const ok = validator(expr) + if(ok)/if(!ok) ⇒ exit 0",
    {
      prelude: [
        "      const x = { id: '' };",
        "      const y = { id: '' };",
        "      const ok = UUID_SHAPE.test(x.id);",
        "      const ok2 = UUID_PATH_ID.safeParse(y.id).success;",
        "      if (ok) {",
        '        const rx = await call<unknown>("GET", `/indirect/x/${x.id}`);',
        "      }",
        "      if (!ok2) return;",
        '      const ry = await call<unknown>("GET", `/indirect/y/${y.id}`);',
      ].join("\n"),
    }, (repo) => {
      expectExit(run(repo), {
        code: 0,
        contains: ["0 处未校验 path 插值"],
        absent: ["未校验的 API 响应值"],
        label: "间接布尔校验正例",
      });
    });

  // ⑦ R251 反证：if 守卫只覆盖 then 分支；else 分支复用同一表达式必须红。
  withRepo("反证⑥ R251：if 守卫只覆盖 then 分支，else 分支复用同一表达式未校验 ⇒ exit 1",
    {
      prelude: [
        "      const a = { id: '' };",
        "      if (UUID_SHAPE.test(a.id)) {",
        '        const r1 = await call<unknown>("GET", `/guarded/${a.id}`);',
        "      } else {",
        '        const r2 = await call<unknown>("GET", `/unguarded/${a.id}`);',
        "      }",
      ].join("\n"),
    }, (repo) => {
      expectExit(run(repo), {
        code: 1,
        contains: ["未校验 path 插值 1 处", "a.id", "未校验的 API 响应值"],
        absent: ["0 处未校验 path 插值"],
        label: "跨分支借用反例",
      });
    });

  // ⑧ R251 反证：分支内的 return guard 不支配兄弟分支的同一表达式。
  withRepo("反证⑦ R251：分支内的 return guard 不支配兄弟分支的同一表达式 ⇒ exit 1",
    {
      prelude: [
        "      const b = { id: '' };",
        "      if (flag) {",
        "        if (!UUID_SHAPE.test(b.id)) return;",
        '        const r1 = await call<unknown>("GET", `/inner/${b.id}`);',
        "      } else {",
        '        const r2 = await call<unknown>("GET", `/outer/${b.id}`);',
        "      }",
      ].join("\n"),
    }, (repo) => {
      expectExit(run(repo), {
        code: 1,
        contains: ["未校验 path 插值 1 处", "b.id"],
        absent: ["0 处未校验 path 插值"],
        label: "跨作用域 return guard 反例",
      });
    });

  // ⑨ R251 反证：模块级 *_SCHEMA 只出现在注释里 ⇒ 不给出任何背书。
  withRepo("反证⑧ R251：模块级 *_SCHEMA 只出现在注释里不给出背书 ⇒ exit 1",
    { bindings: { taskId: "z.string()" } }, (repo) => {
      const rel = MCP_TOOLS_ENTRY;
      let src = readFileSync(join(repo.dir, rel), "utf8");
      src = src.replace(
        'import type { ApiCall } from "./shared";',
        'import type { ApiCall } from "./shared";\n' +
          "const UPDATE_TASK_SCHEMA = { taskId: UUID_PATH_ID };",
      );
      src = src.replace(
        '      const params = new URLSearchParams({ page: "1" });',
        "      // 按 UPDATE_TASK_SCHEMA 的口径校验 taskId\n" +
          '      const params = new URLSearchParams({ page: "1" });',
      );
      writeFileSync(join(repo.dir, rel), src, "utf8");
      expectExit(run(repo), {
        code: 1,
        contains: ["未校验的入参插值", "taskId"],
        absent: ["0 处未校验 path 插值"],
        label: "注释里的 SCHEMA 反例",
      });
    });

  // R252 正例 A：顶层 && 合取里的非取反校验项支配 then 分支（含反向顺序）⇒ 不误报。
  withRepo("正例 R252-A：if (okA && UUID_SHAPE.test(x.id)) / 反向顺序 ⇒ exit 0",
    {
      prelude: [
        "      const x = { id: '' };",
        "      const y = { id: '' };",
        "      const okA = someFlag;",
        "      if (okA && UUID_SHAPE.test(x.id)) {",
        '        const rx = await call<unknown>("GET", `/combo/x/${x.id}`);',
        "      }",
        "      if (UUID_SHAPE.test(y.id) && okA) {",
        '        const ry = await call<unknown>("GET", `/combo/y/${y.id}`);',
        "      }",
      ].join("\n"),
    }, (repo) => {
      expectExit(run(repo), {
        code: 0,
        contains: ["0 处未校验 path 插值"],
        absent: ["未校验的 API 响应值", "combo/x", "combo/y"],
        label: "&& 合取正例",
      });
    });

  // R252 正例 B：continue / break 负数形态覆盖同作用域后续调用 ⇒ 不误报。
  withRepo("正例 R252-B：if (!UUID_SHAPE.test(x.id)) continue|break 覆盖循环体后续调用 ⇒ exit 0",
    {
      prelude: [
        "      const items = [{ id: '' }];",
        "      for (const x of items) {",
        "        if (!UUID_SHAPE.test(x.id)) continue;",
        '        const rx = await call<unknown>("GET", `/loop/${x.id}`);',
        "      }",
        "      for (const y of items) {",
        "        if (!UUID_SHAPE.test(y.id)) break;",
        '        const ry = await call<unknown>("GET", `/loop-break/${y.id}`);',
        "      }",
      ].join("\n"),
    }, (repo) => {
      expectExit(run(repo), {
        code: 0,
        contains: ["0 处未校验 path 插值"],
        absent: ["未校验的 API 响应值", "loop/", "loop-break/"],
        label: "continue/break 正例",
      });
    });

  // R252 反证⑨：|| 组合里的校验项不背书 then 分支（中性项为真时校验根本没跑）。
  withRepo("反证⑨ R252：if (UUID_SHAPE.test(x.id) || okA) { call(x.id) } ⇒ exit 1",
    {
      prelude: [
        "      const x = { id: '' };",
        "      const okA = someFlag;",
        "      if (UUID_SHAPE.test(x.id) || okA) {",
        '        const rx = await call<unknown>("GET", `/or/${x.id}`);',
        "      }",
      ].join("\n"),
    }, (repo) => {
      expectExit(run(repo), {
        code: 1,
        contains: ["未校验 path 插值 1 处", "x.id", "未校验的 API 响应值"],
        absent: ["0 处未校验 path 插值"],
        label: "|| 反例",
      });
    });

  // R252 反证⑩：|| 组合 + continue 的提前退出是德摩根反转，不能逐项背书。
  withRepo("反证⑩ R252：if (!UUID_SHAPE.test(x.id) || !okA) continue; 后续调用 ⇒ exit 1",
    {
      prelude: [
        "      const x = { id: '' };",
        "      const okA = someFlag;",
        "      for (const item of [x]) {",
        "        if (!UUID_SHAPE.test(x.id) || !okA) continue;",
        '        const rx = await call<unknown>("GET", `/or-continue/${x.id}`);',
        "      }",
      ].join("\n"),
    }, (repo) => {
      expectExit(run(repo), {
        code: 1,
        contains: ["未校验 path 插值 1 处", "x.id", "未校验的 API 响应值"],
        absent: ["0 处未校验 path 插值"],
        label: "||+continue 反例",
      });
    });

  // R252 反证⑪：三元短路里的校验不支配调用点。
  withRepo("反证⑪ R252：if (UUID_SHAPE.test(x.id) ? true : false) { call(x.id) } ⇒ exit 1",
    {
      prelude: [
        "      const x = { id: '' };",
        "      if (UUID_SHAPE.test(x.id) ? true : false) {",
        '        const rx = await call<unknown>("GET", `/ternary/${x.id}`);',
        "      }",
      ].join("\n"),
    }, (repo) => {
      expectExit(run(repo), {
        code: 1,
        contains: ["未校验 path 插值 1 处", "x.id", "未校验的 API 响应值"],
        absent: ["0 处未校验 path 插值"],
        label: "三元反例",
      });
    });

  // R252 反证⑫：整组取反 !(A && validator(e)) 不是校验守卫。
  withRepo("反证⑫ R252：if (!(okA && UUID_SHAPE.test(x.id))) return; 后续调用 ⇒ exit 1",
    {
      prelude: [
        "      const x = { id: '' };",
        "      const okA = someFlag;",
        "      if (!(okA && UUID_SHAPE.test(x.id))) return;",
        '      const rx = await call<unknown>("GET", `/negated-group/${x.id}`);',
      ].join("\n"),
    }, (repo) => {
      expectExit(run(repo), {
        code: 1,
        contains: ["未校验 path 插值 1 处", "x.id", "未校验的 API 响应值"],
        absent: ["0 处未校验 path 插值"],
        label: "整组取反反例",
      });
    });

  // R252 反证⑬：合取里的取反校验项是「校验失败」的意思，不构成背书。
  withRepo("反证⑬ R252：if (okA && !UUID_SHAPE.test(x.id)) { call(x.id) } ⇒ exit 1",
    {
      prelude: [
        "      const x = { id: '' };",
        "      const okA = someFlag;",
        "      if (okA && !UUID_SHAPE.test(x.id)) {",
        '        const rx = await call<unknown>("GET", `/negated-conjunct/${x.id}`);',
        "      }",
      ].join("\n"),
    }, (repo) => {
      expectExit(run(repo), {
        code: 1,
        contains: ["未校验 path 插值 1 处", "x.id", "未校验的 API 响应值"],
        absent: ["0 处未校验 path 插值"],
        label: "取反合取项反例",
      });
    });

  // R252 反证⑭：字符串里的 "return" 不是提前退出语句，不能给后续调用假背书。
  withRepo("反证⑭ R252：if (!UUID_SHAPE.test(x.id)) log(\"return\"); 后续调用 ⇒ exit 1",
    {
      prelude: [
        "      const x = { id: '' };",
        '      if (!UUID_SHAPE.test(x.id)) log("return");',
        '      const rx = await call<unknown>("GET", `/fake-exit/${x.id}`);',
      ].join("\n"),
    }, (repo) => {
      expectExit(run(repo), {
        code: 1,
        contains: ["未校验 path 插值 1 处", "x.id", "未校验的 API 响应值"],
        absent: ["0 处未校验 path 插值"],
        label: "字符串假退出反例",
      });
    });

  // ⑩ path 存进变量再传 ⇒ 结构红（不许静默跳过）。
  withRepo("反证④：path 存进变量再 call(method, path) ⇒ exit 1 结构红「不是字面量」",
    { calls: [] }, (repo) => {
      const rel = MCP_TOOLS_ENTRY;
      const src = readFileSync(join(repo.dir, rel), "utf8").replace(
        'const r0 = await call<unknown>("GET", "/applications");',
        'const path = "/applications";\n      const r0 = await call<unknown>("GET", path);',
      );
      writeFileSync(join(repo.dir, rel), src, "utf8");
      expectExit(run(repo), {
        code: 1,
        contains: ["结构红", "不是字符串/模板字面量"],
        absent: ["0 处未校验 path 插值"],
        label: "间接 path 反例",
      });
    });

  // ⑦ 扫描面塌方（聚合器缺失）⇒ 结构红。
  withRepo("反证⑤：tools.ts 缺失（扫描面塌方）⇒ exit 1 结构红",
    { dropEntry: true }, (repo) => {
      expectExit(run(repo), {
        code: 1,
        contains: ["结构红", MCP_TOOLS_ENTRY],
        absent: ["0 处未校验 path 插值"],
        label: "扫描面塌方",
      });
    });

  cases.push({
    name: "用法：未知参数 ⇒ exit 2（不许静默忽略后报绿）",
    fn: () => {
      const repo = makeRepo();
      try {
        expectExit(run(repo, ["--bogus"]), {
          code: 2,
          contains: ["用法错误", "--bogus"],
          absent: ["0 处未校验 path 插值"],
          label: "未知参数",
        });
      } finally { repo.cleanup(); }
    },
  });
  cases.push({
    name: "用法：`--root` 指向不存在的目录 ⇒ exit 2",
    fn: () => {
      expectExit(runGuard(guard, { args: ["--root", join(REPO_ROOT, ".no-such-dir-r250")] }), {
        code: 2,
        contains: ["--root"],
        label: "root 不存在",
      });
    },
  });

  const failed = reportCases(cases, { title: "check-mcp-path-safety selftest" });
  process.exit(failed === 0 ? 0 : EXIT_VIOLATION);
}

export function main(argv = process.argv.slice(2)) {
  let opts;
  try { opts = parseCliArgs(argv); }
  catch (err) {
    process.stderr.write(`✘ 用法错误：${err.message}\n`);
    return EXIT_USAGE;
  }
  if (opts.selftest) { selftest(); return 0; }
  if (!existsSync(opts.root)) {
    process.stderr.write(`✘ 用法错误：\`--root\` 指向的目录不存在：${opts.root}\n`);
    return EXIT_USAGE;
  }
  return report(check(opts.root));
}

const invokedDirectly = process.argv[1] !== undefined && isMainEntry(import.meta.url);
if (invokedDirectly) process.exit(main());
