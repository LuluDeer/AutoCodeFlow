#!/usr/bin/env node
/**
 * R46（2026-11-05）：**main-guard 守卫** —— 防「`import` 就触发副作用」。
 *
 * ## 为什么要它
 * R45 实测踩到两次：`import { readJunit } from "./health-snapshot.mjs"` **连带跑了一次全量体检**（12 分钟），
 * 因为脚本尾部是裸的 `process.exit(main())`。这类缺陷的共同特征是：
 * **既能被 import（有 `export`）又会在顶层就执行** —— import 的人根本不知道自己触发了什么。
 *
 * ## 判据（①~③ 只咬"可 import 且顶层有动作"这一类）
 * 对 `scripts/**\/*.mjs` 每个文件：
 * ① 有 `export`（⇒ 理论上可被 import 复用）**且** 顶层有动作（`process.exit(` / `main()` / 顶层 `await`）
 *    **且** 没有 main-guard ⇒ **红**（点名文件）；
 * ② 没有 `export` 的可执行脚本 ⇒ **豁免**（不可被 import 复用，引入即无意义）——但在输出里**逐类说明**，
 *    并在 `scripts/script-main-guard-exempt.json` 里登记（文件 + 原因），不许默认放过；
 * ③ 无顶层动作的纯库 ⇒ 天然通过。
 *
 * ## 判据 ④（R3/task-19 新增）：**入口判定必须走 `isMainEntry`**
 *
 * ①~③ 只保证「顶层动作被包住了」，**没管包住它的那个条件对不对**。而本仓实测有一种
 * 入口判定**恒为假**、且后果是最贵的假绿形态：
 *
 *   Node 26 的 ESM loader 把 `import.meta.url` 解析成 **realpath**（macOS 上
 *   `/var/...` → `/private/var/...`），而 `process.argv[1]` 保留**调用方字面路径**。
 *   于是把 `import.meta.url`（或其 `fileURLToPath`）与 `argv[1]` 做**严格相等比较**，
 *   在「脚本位于 tmpdir / 被软链调用」时**恒为假** ⇒ `main()` 静默不执行 ⇒
 *   子进程 **exit 0 且 stdout/stderr 全空**：闸没关，也没人喊。
 *
 * 所以 ④ 对**全部** `scripts/**` 与 `packages/<pkg>/scripts/**` 的 `.mjs/.js/.cjs`
 * （含本守卫自己、含无 export 的 CLI）判：**禁止**把「本文件身份」与 `argv[1]`
 * 用 `===` / `!==` 直接比较，必须走 `scripts/lib/script-entry.mjs` 的
 * `isMainEntry(import.meta.url)`。
 *
 * 「本文件身份」= `import.meta.url` / `import.meta.filename` /
 * `fileURLToPath(import.meta.url)`（可被 `resolve()` 包一层），**以及指向它们的
 * 文件内常量**（`const HERE = fileURLToPath(import.meta.url)` 之后再拿 `HERE` 比 ——
 * 同一个 bug，实测占 42 处未迁移站点里的 16 处）。
 *
 * **`require.main === module`（CJS）是合法形态，不判**：CJS 的 `require.main`
 * 与 `module` 是同一套解析（不经过 ESM loader 的 realpath 归一），没有这个差异。
 *
 * ### 判据 ④ 的两个豁免口
 *
 * · **行内 `ALLOW: <理由>`**（理由 ≥12 字符，照抄 `check-size-caps.mjs` /
 *   `check-collaborator-self-call.mjs` 的先例）：写在该行或该行上方 3 行内。
 *   光秃秃的 `ALLOW:` 或理由 <12 字 ⇒ **仍然红**（只是判据的关灯键不算豁免）。
 * · **known 基线** `scripts/script-main-guard-baseline.json`：本轮没迁移的站点
 *   逐文件登记 `max`（该文件允许的裸比较处数）+ `owner` + `review_by` + `why`。
 *   棘轮语义（`scripts/lib/ratchet-baseline.mjs`）：超出 `max` ⇒ 红；文件已经
 *   不违规却还赖在表里 ⇒ 红（该删条目了）；`review_by` 过期 ⇒ 红；缺字段 ⇒ 红。
 *   **基线缺失 = 结构红**（「0 处违规」与「一条判据都没有」必须能分开）。
 *
 * ### 为什么是「按文件计数」而不是「按行号登记」
 *
 * 行号会随任意一次上方插入而漂移，登记表会在没人改动判据的情况下自己腐烂 ——
 * 那是把「有主有期限」变成「有主有期限但永远对不上」。按文件记 `max` 只钉
 * 「这个文件还剩几处裸比较」，迁移一处就要同步下调 `max`（棘轮只会变瘦）。
 *
 * ### 判据 ④ 的已知盲区（如实写在这里，别当成全覆盖）
 *
 * · **只认单行（及 `===` 断行到下一行 / 以运算符起首的上文一行）**：把比较拆成
 *   `const a = …` / `const b = …` / `a === b` 三行的写法，本判据**看不见**
 *   （本仓实测 0 处，且这种写法在入口判定里极不自然）；
 * · **只认 `===` / `!==`**：`Object.is(a, b)` / `a.localeCompare(b) === 0`
 *   这类等价写法不在面内（实测 0 处）；
 * · **`pathToFileURL(process.argv[1]).href` 与 `import.meta.url` 的比较同样恒假**
 *   （URL 字面量 vs loader 的 realpath URL），本判据把它归入同一类（实测 14 处，
 *   全部登记在基线里）。
 *
 * ## 用法
 *   node scripts/check-script-main-guard.mjs [--selftest] [--root=<dir>]
 */
import { existsSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expectExit, makeFixtureRepo, reportCases, runGuard } from "./lib/guard-selftest.mjs";
import { isMainEntry, realpathOrSelf } from "./lib/script-entry.mjs";
import {
  compareEntry,
  readRatchetBaseline,
  renderExpired,
  renderOverLimit,
  renderRot,
  renderStale,
  utcDay,
} from "./lib/ratchet-baseline.mjs";
import { printCoverageBanner } from "./lib/agent-coverage.mjs";

printCoverageBanner(import.meta.url, "push");

const HERE = fileURLToPath(import.meta.url);
export const REPO_ROOT = resolve(HERE, "../..");
export const EXEMPT_FILE = "scripts/script-main-guard-exempt.json";
export const GUARD_SELF = "scripts/check-script-main-guard.mjs";

/** 判据 ④ 的 known 基线（本轮未迁移站点，带 owner + review_by，只减不增）。 */
export const BARE_BASELINE_FILE = "scripts/script-main-guard-baseline.json";

/** `ALLOW:` 理由的最小长度（照抄 check-size-caps.mjs）。 */
const MIN_ALLOW_REASON = 12;

/** main-guard 的两种等价写法（本仓既有两种都用过）。 */
const GUARD_PATTERNS = [
  /process\.argv\[1\][\s\S]{0,120}import\.meta\.url/,
  /import\.meta\.url[\s\S]{0,120}process\.argv\[1\]/,
];

/**
 * 「本文件身份」的字面形态（判据 ④ 的一侧）。
 *
 * `import.meta.filename` 也收：它同样由 ESM loader 解析成 realpath，与 `argv[1]`
 * 的字面路径有**完全相同**的差异（`agent-context-token-audit` 就是这么写的）。
 */
const SELF_LITERAL_RE =
  /import\.meta\.(?:url|filename)\b|fileURLToPath\(\s*import\.meta\.url\s*\)/;

/** 另一侧：`argv[1]`（含 `pathToFileURL(process.argv[1])` 形态）。 */
const ARGV_RE = /process\.argv\[1\]/;

const CMP_RE = /===|!==/g;

/** 扫描面：`scripts/` + `packages/<pkg>/scripts/`。 */
function scanRoots(root) {
  const dirs = [join(root, "scripts")];
  const packagesDir = join(root, "packages");
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const scripts = join(packagesDir, entry.name, "scripts");
      if (existsSync(scripts)) dirs.push(scripts);
    }
  }
  return dirs;
}

/**
 * 走目录。
 *
 * `extensions` 区分两个判据的扫描面：
 * · 判据 ①~③（main-guard 本体）**仍只扫 `.mjs`** —— 那是 R46 以来的口径，
 *   扩到 `.cjs/.js` 会平白多出「无 export 却未登记豁免」的红（如
 *   `scripts/verify-config.cjs`），那是**改判据造红**，不属于本轮的收口范围；
 * · 判据 ④（裸入口比较）扫 `.mjs/.js/.cjs` —— 同一个 bug 与扩展名无关，
 *   而且 CJS 里 `require.main === module` 是**合法**形态（判据不咬它）。
 */
function walk(dir, out = [], extensions = /\.mjs$/) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, name.name);
    if (name.isDirectory()) {
      if (name.name !== "node_modules") walk(abs, out, extensions);
    } else if (extensions.test(name.name)) {
      out.push(abs);
    }
  }
  return out;
}

/**
 * 把「不是代码」的部分抹成等长空格，**只留代码**。
 *
 * 判据 ④ 是在**源码文本**上找「两个操作数严格相等」，所以必须先分清
 * 哪些字符是代码、哪些只是文字。三种都抹掉：
 *   · 注释（`//` / `/* *​/`）；
 *   · 单/双引号字符串；
 *   · **正则字面量**（`/["']/` 这类含引号的正则若不识别，会把后面整段源码
 *     误吞进"字符串"—— 实测 `check-docs.mjs` 的入口判定就是这样被抹没的）；
 * **保留模板字面量的 `${…}` 表达式部分**（`` `file://${process.argv[1]}` `` 的
 * argv[1] 在模板里，整段抹掉会把 E 形态整族漏判 —— 实测 4 处）。
 *
 * 为什么不用现成的 `stripComments` / `stripCommentsAndStrings`：
 * 前者不认正则字面量（会被含引号的正则带偏），后者连模板一起抹（漏 E 形态），
 * 且两者都不区分「字符串里的坏例子」与「真的坏代码」。本函数是这两者的并集
 * 减去各自盲区，等长输出保证行号不漂。
 *
 * 正则字面量的起点用「前一个有效字符」启发式判断（与
 * `scripts/lib/agent-coverage.mjs` 的 `stripCommentsAndStrings` 同一判据）：
 * 标识符/数字/右括号之后的 `/` 是除号，其余是正则。
 *
 * @param {string} src 源码
 * @returns {string} 与输入等长、换行位置不变的「仅代码」文本
 */
export function codeOnly(src) {
  const s = String(src ?? "");
  const n = s.length;
  const out = [];
  const blank = (ch) => (ch === "\n" ? "\n" : " ");
  let i = 0;
  let prev = ""; // 上一个有效字符（用于区分除号与正则起点）
  const push = (ch) => {
    out.push(ch);
    if (!/\s/.test(ch)) prev = ch;
  };
  const pushBlank = (ch) => {
    out.push(blank(ch));
  };

  while (i < n) {
    const c = s[i];
    const c2 = s[i + 1];

    // 行注释
    if (c === "/" && c2 === "/") {
      while (i < n && s[i] !== "\n") {
        pushBlank(s[i]);
        i += 1;
      }
      continue;
    }
    // 块注释（换行保留）
    if (c === "/" && c2 === "*") {
      pushBlank("/");
      pushBlank("*");
      i += 2;
      while (i < n && !(s[i] === "*" && s[i + 1] === "/")) {
        pushBlank(s[i]);
        i += 1;
      }
      if (i < n) {
        pushBlank("*");
        pushBlank("/");
        i += 2;
      }
      continue;
    }
    // 单/双引号字符串：整段抹掉
    if (c === '"' || c === "'") {
      const quote = c;
      pushBlank(c);
      i += 1;
      while (i < n) {
        if (s[i] === "\\") {
          pushBlank(s[i]);
          if (i + 1 < n) pushBlank(s[i + 1]);
          i += 2;
          continue;
        }
        const done = s[i] === quote;
        pushBlank(s[i]);
        i += 1;
        if (done) break;
      }
      continue;
    }
    // 模板字面量：文本部分抹掉，`${…}` 里的表达式保留（可嵌套花括号）
    if (c === "`") {
      pushBlank(c);
      i += 1;
      while (i < n) {
        if (s[i] === "\\") {
          pushBlank(s[i]);
          if (i + 1 < n) pushBlank(s[i + 1]);
          i += 2;
          continue;
        }
        if (s[i] === "`") {
          pushBlank(s[i]);
          i += 1;
          break;
        }
        if (s[i] === "$" && s[i + 1] === "{") {
          push("$");
          push("{");
          i += 2;
          let depth = 1;
          while (i < n && depth > 0) {
            const d = s[i];
            if (d === "{") depth += 1;
            else if (d === "}") {
              depth -= 1;
              if (depth === 0) {
                pushBlank(d);
                i += 1;
                break;
              }
            }
            push(d);
            i += 1;
          }
          continue;
        }
        pushBlank(s[i]);
        i += 1;
      }
      continue;
    }
    // 正则字面量：`/` 前面是「值」⇒ 除号；否则按正则扫到收尾 `/` + flags
    if (c === "/" && !/[A-Za-z0-9_$)\]]/.test(prev)) {
      pushBlank(c);
      i += 1;
      let closed = false;
      while (i < n) {
        if (s[i] === "\\") {
          pushBlank(s[i]);
          if (i + 1 < n) pushBlank(s[i + 1]);
          i += 2;
          continue;
        }
        if (s[i] === "[") {
          // 字符类里的 `/` 不结束正则
          pushBlank(s[i]);
          i += 1;
          while (i < n && s[i] !== "]") {
            if (s[i] === "\\") {
              pushBlank(s[i]);
              if (i + 1 < n) pushBlank(s[i + 1]);
              i += 2;
              continue;
            }
            if (s[i] === "\n") break;
            pushBlank(s[i]);
            i += 1;
          }
          if (i < n && s[i] === "]") {
            pushBlank(s[i]);
            i += 1;
          }
          continue;
        }
        if (s[i] === "/") {
          pushBlank(s[i]);
          i += 1;
          closed = true;
          break;
        }
        if (s[i] === "\n") break;
        pushBlank(s[i]);
        i += 1;
      }
      if (closed) {
        while (i < n && /[a-z]/i.test(s[i])) {
          pushBlank(s[i]);
          i += 1;
        }
      }
      continue;
    }

    push(c);
    i += 1;
  }
  return out.join("");
}

/**
 * 文件内「指向本文件身份」的常量名（判据 ④ 的别名侧）。
 *
 * 收 `const X = fileURLToPath(import.meta.url)` 与它的 `resolve(...)` /
 * `dirname(...)` 包装 —— 三种都被本仓真实用来判入口（或误判入口）。
 */
export function selfAliases(code) {
  const names = new Set();
  const decl = /(?:^|\n)[ \t]*(?:const|let|var)[ \t]+([A-Za-z_$][\w$]*)[ \t]*=[ \t]*([^\n;]+)/g;
  for (const m of code.matchAll(decl)) {
    if (SELF_LITERAL_RE.test(m[2])) names.add(m[1]);
  }
  return names;
}

/**
 * 取 `===` / `!==` **左侧**的「一个操作数」。
 *
 * 不能简单取「前 160 字符」：那样 `a && b === c` 里的 `a` 也会被算进左操作数，
 * 于是 `process.argv[1] && isMainEntry(import.meta.url)` 这种**已经合规**的写法
 * 会被误判（`===` 属于 `typeof process.argv[1] === "string"` 那个子表达式）。
 * 正确的边界是：从 `===` 往左扫，遇到顶层 `&&` / `||` / `?` / `:` / `,` / `;` /
 * `(`（且括号深度为 0）就停 —— 那些是「相邻表达式」的分界，不是操作数的一部分。
 */
function leftOperand(line, eqIndex) {
  let depth = 0;
  for (let i = eqIndex - 1; i >= 0; i -= 1) {
    const ch = line[i];
    if (ch === ")" || ch === "]") depth += 1;
    else if (ch === "(" || ch === "[") {
      if (depth === 0) return line.slice(i + 1, eqIndex);
      depth -= 1;
    } else if (depth === 0 && (ch === ";" || ch === "," || ch === "?" || ch === ":")) {
      return line.slice(i + 1, eqIndex);
    } else if (depth === 0 && (ch === "&" || ch === "|")) {
      return line.slice(i + 1, eqIndex);
    } else if (depth === 0 && ch === "\n") {
      return line.slice(i + 1, eqIndex);
    }
  }
  return line.slice(0, eqIndex);
}

/** 取 `===` / `!==` **右侧**的一个操作数（同一套边界规则，向右扫）。 */
function rightOperand(line, start) {
  let depth = 0;
  for (let i = start; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") {
      // 深度归零的**这个**右括号属于操作数本身（`resolve(fileURLToPath(import.meta.url))`），
      // 必须包进来 —— 少一个 `)` 会让 SELF_LITERAL_RE 匹配不上，整族漏判。
      if (depth === 0) return line.slice(start, i + 1);
      depth -= 1;
    } else if (depth === 0 && (ch === ";" || ch === "," || ch === "?" || ch === ":")) {
      return line.slice(start, i);
    } else if (depth === 0 && (ch === "&" || ch === "|")) {
      return line.slice(start, i);
    } else if (depth === 0 && ch === "\n") {
      return line.slice(start, i);
    }
  }
  return line.slice(start);
}

/**
 * 找出一行里「本文件身份 × argv[1]」的裸严格比较。
 *
 * 判的是**两个操作数**，不是「附近出现过」：`process.argv[1] && isMainEntry(import.meta.url)`
 * 合规（`&&` 左操作数里没有 `===`），`typeof process.argv[1] === "string" && isMainEntry(...)`
 * 也合规（`===` 两侧是 `typeof process.argv[1]` 与字符串字面量，都不匹配）。
 *
 * @returns {{op: string, side: "left"|"right"}[]} 命中位置（用于报错文案）
 */
export function bareComparisonsInLine(line, aliases = new Set()) {
  const hits = [];
  const selfRe = aliases.size
    ? new RegExp(`(?:${SELF_LITERAL_RE.source})|(?:\\b(?:${[...aliases].join("|")})\\b)`)
    : SELF_LITERAL_RE;
  for (const m of line.matchAll(CMP_RE)) {
    const left = leftOperand(line, m.index);
    const right = rightOperand(line, m.index + m[0].length);
    const leftIsArgv = ARGV_RE.test(left);
    const leftIsSelf = selfRe.test(left);
    const rightIsArgv = ARGV_RE.test(right);
    const rightIsSelf = selfRe.test(right);
    if ((leftIsArgv && rightIsSelf) || (leftIsSelf && rightIsArgv)) {
      hits.push({ op: m[0], side: leftIsArgv ? "left" : "right" });
    }
  }
  return hits;
}

/**
 * 该行（或其上方 3 行的注释块）是否有带理由的 `ALLOW:`。
 *
 * ⚠️ 理由必须用 `[ \t]*` 取（不能用 `\s*`）：`\s` 含换行，会把**下一行代码**
 * 当成理由 —— 那样光秃秃的 `ALLOW:` 也能靠下一行代码"凑够" 12 字符。
 */
export function hasAllowWithReason(lines, lineNo) {
  const ctx = lines.slice(Math.max(0, lineNo - 4), lineNo).join("\n");
  const m = /ALLOW:[ \t]*(.*)$/m.exec(ctx);
  if (!m) return false;
  return m[1].trim().length >= MIN_ALLOW_REASON;
}

/**
 * 收集一棵树里的全部裸入口比较。
 *
 * @param {string} root 仓库根
 * @returns {{file: string, line: number, op: string, text: string}[]}
 */
export function collectBareEntryComparisons(root) {
  const found = [];
  const files = [];
  for (const dir of scanRoots(root)) walk(dir, files, /\.(?:mjs|js|cjs)$/);
  for (const abs of files) {
    const rel = relative(root, abs).split("\\").join("/");
    const source = readFileSync(abs, "utf8");
    // 先剥注释：注释里写的「A === B」是文档，不是判据对象。
    // **保留字符串**：`import.meta.url === \`file://${process.argv[1]}\`` 的
    // argv[1] 就在模板字面量里，剥掉字符串会把这一族整族漏掉（实测 6 处）。
    const code = codeOnly(source);
    const codeLines = code.split("\n");
    const rawLines = source.split("\n");
    const aliases = selfAliases(code);
    for (let i = 0; i < codeLines.length; i += 1) {
      // 窗口：本行；若 `===` 断行，则并上下一行；若本行以运算符起首，则并上一行。
      let window = codeLines[i];
      let lineNo = i + 1;
      const trimmed = codeLines[i].trim();
      if (/^(?:===|!==)$/.test(trimmed) && i > 0) {
        window = `${codeLines[i - 1]}\n${codeLines[i]}`;
        lineNo = i;
      } else if (/(?:===|!==)$/.test(trimmed) && i + 1 < codeLines.length) {
        window = `${codeLines[i]}\n${codeLines[i + 1]}`;
      }
      const hits = bareComparisonsInLine(window, aliases);
      if (hits.length === 0) continue;
      if (hasAllowWithReason(rawLines, lineNo)) continue;
      found.push({
        file: rel,
        line: lineNo,
        op: hits[0].op,
        text: rawLines[lineNo - 1]?.trim().slice(0, 160) ?? "",
      });
    }
  }
  return found;
}

/**
 * 判据 ④：裸比较必须走 `isMainEntry`。
 *
 * @returns {{errors: string[], stats: object}}
 */
function checkBareEntryComparisons(root, today = utcDay()) {
  const errors = [];
  const hits = collectBareEntryComparisons(root);
  const perFile = new Map();
  for (const hit of hits) perFile.set(hit.file, (perFile.get(hit.file) ?? 0) + 1);

  const baseline = readRatchetBaseline({
    root,
    rel: BARE_BASELINE_FILE,
    kind: "map",
    label: "裸入口比较基线",
    maxEntries: 400,
  });
  if (baseline.error) {
    errors.push(baseline.error);
    return { errors, stats: { hits: hits.length, files: perFile.size, registered: 0 } };
  }

  const entries = baseline.map ?? {};
  const live = new Set(perFile.keys());

  for (const [file, count] of perFile) {
    const entry = entries[file];
    const sample = hits.find((h) => h.file === file);
    const detail = `有 ${count} 处（首处 ${file}:${sample.line}：${sample.text}）`;
    if (!entry) {
      errors.push(
        renderOverLimit({
          key: file,
          detail,
          rel: BARE_BASELINE_FILE,
          fix:
            `改法：换成 \`if (process.argv[1] && isMainEntry(import.meta.url))\`（from "./lib/script-entry.mjs"）。` +
            `\n      确属必须保留（例如文档里的反例）就写行内 \`ALLOW: <≥${MIN_ALLOW_REASON} 字理由>\`。`,
        }),
      );
      continue;
    }
    const cmp = compareEntry({
      at: file,
      noun: "登记",
      entry,
      rel: BARE_BASELINE_FILE,
      label: "裸入口比较基线",
      requiredFields: ["owner", "review_by", "why"],
      minLength: { why: MIN_ALLOW_REASON },
      today,
      live: true,
      value: count,
      ceiling: Number(entry.max),
    });
    if (cmp.incomplete) errors.push(cmp.incomplete);
    if (cmp.badDate) errors.push(cmp.badDate);
    for (const f of cmp.findings) if (f !== cmp.incomplete && f !== cmp.badDate) errors.push(f);
    if (!Number.isInteger(entry.max) || entry.max < 1) {
      errors.push(`${file} 的 max 非法：${JSON.stringify(entry.max)}（必须是 ≥1 的整数）。`);
    } else if (count > entry.max) {
      errors.push(
        renderOverLimit({
          key: file,
          detail: `${detail}，超过登记上限 max=${entry.max}`,
          rel: BARE_BASELINE_FILE,
          fix: "修法：把多出来的裸比较换成 isMainEntry；确实要保留就同步上调 max 并在 why 里写清理由。",
        }),
      );
    } else if (count < entry.max) {
      errors.push(
        `${file} 的裸比较已降到 ${count} 处，但基线仍写 max=${entry.max} —— 棘轮只减不增：` +
          `请把 max 改成 ${count}（或删掉条目），否则基线会变成永久豁免。`,
      );
    }
    if (cmp.expired) errors.push(renderExpired({ at: file, entry, today }));
  }

  // 反向清扫：基线里登记了、但文件已经不违规（或文件没了）⇒ 该删条目 / 基线腐烂。
  for (const file of Object.keys(entries)) {
    if (live.has(file)) continue;
    if (!existsSync(join(root, file))) {
      errors.push(
        renderRot({ rel: BARE_BASELINE_FILE, key: file, detail: "但那个文件已经不存在了" }),
      );
    } else {
      errors.push(
        renderStale({
          rel: BARE_BASELINE_FILE,
          key: file,
          detail: "但该文件已经没有任何裸入口比较了",
          fix: "修法：删掉这一条（棘轮只减不增）。",
        }),
      );
    }
  }

  return {
    errors,
    stats: { hits: hits.length, files: perFile.size, registered: Object.keys(entries).length },
  };
}

export function check(root = REPO_ROOT, today = utcDay()) {
  const errors = [];
  const scriptDir = join(root, "scripts");
  if (!existsSync(scriptDir)) return ["读不到 scripts/ —— 扫描面缺失"];
  const files = walk(scriptDir);
  if (files.length < 50) {
    return [`扫描面塌方：只找到 ${files.length} 个 .mjs（下界 50）——判据不可信`];
  }

  let exempt = [];
  const exemptPath = join(root, EXEMPT_FILE);
  if (existsSync(exemptPath)) {
    try {
      exempt = JSON.parse(readFileSync(exemptPath, "utf8")).files ?? [];
    } catch {
      errors.push(`${EXEMPT_FILE} 不是合法 JSON —— 豁免清单不可读`);
    }
  }
  const exemptSet = new Set(exempt.map((e) => e.path));

  let needGuard = 0;
  let guarded = 0;
  for (const abs of files) {
    const rel = relative(root, abs).split("\\").join("/");
    if (rel === GUARD_SELF) continue;
    const text = readFileSync(abs, "utf8");
    const hasGuard = GUARD_PATTERNS.some((re) => re.test(text));
    const hasExport = /^export\s/m.test(text);
    const topAction =
      /^process\.exit\(/m.test(text) ||
      /^(?:main|run|selftest)\(\)/m.test(text) ||
      /^await\s/m.test(text);
    if (hasGuard) {
      guarded += 1;
      continue;
    }
    if (!hasExport && topAction) {
      // 可豁免类别：无 export ⇒ 不可被 import 复用；但必须登记
      if (!exemptSet.has(rel)) {
        errors.push(
          `${rel}：无 export 的可执行脚本，但**未登记豁免** —— 在 ${EXEMPT_FILE} 里写明原因（"不可被 import 复用"）`,
        );
      }
      continue;
    }
    if (hasExport && topAction) {
      needGuard += 1;
      errors.push(
        `${rel}：**有 export 且顶层有动作，却没有 main-guard** —— \`import\` 它会连带执行（R45 实测踩过）；` +
          ` 加 \`if (process.argv[1] && isMainEntry(import.meta.url))\` 包住顶层动作` +
          `（isMainEntry 来自 \`scripts/lib/script-entry.mjs\`；不要写裸的路径比较，判据 ④ 会打红）`,
      );
    }
  }

  const bare = checkBareEntryComparisons(root, today);
  errors.push(...bare.errors);
  errors.meta = {
    guarded,
    needGuard,
    total: files.length,
    bareHits: bare.stats.hits,
    bareFiles: bare.stats.files,
    bareRegistered: bare.stats.registered,
  };
  return errors;
}

// ── 自检：正例 + 反例 ────────────────────────────────────────────────────
const SELF = fileURLToPath(import.meta.url);

function runSelftest() {
  const cases = [];
  const push = (name, fn) => cases.push({ name, fn });
  const baseTree = () => {
    const t = {};
    // 60 个合规文件满足下界
    for (let i = 0; i < 60; i += 1) {
      t[`scripts/ok-${i}.mjs`] = 'export function f() { return 1; }\n';
    }
    t["scripts/script-main-guard-exempt.json"] = JSON.stringify({ files: [] });
    t["scripts/script-main-guard-baseline.json"] = JSON.stringify({ entries: {} });
    return t;
  };

  push("正例控制组：全部是纯库 ⇒ exit 0", () => {
    const repo = makeFixtureRepo(baseTree());
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), { code: 0, withinMs: 20000, label: "正例" });
    } finally {
      repo.cleanup();
    }
  });

  push("反例①：有 export + 顶层 process.exit 且无 guard ⇒ exit 1 点名", () => {
    const t = baseTree();
    t["scripts/bad-import-side-effect.mjs"] = "export function f() { return 1; }\nprocess.exit(0);\n";
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1, contains: ["bad-import-side-effect.mjs", "main-guard"], withinMs: 20000, label: "缺 guard",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("反例②：无 export 的可执行脚本未登记豁免 ⇒ exit 1 点名豁免清单", () => {
    const t = baseTree();
    t["scripts/cli-only.mjs"] = "function main() { return 0; }\nmain();\n";
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1, contains: ["cli-only.mjs", "未登记豁免"], withinMs: 20000, label: "未登记豁免",
      });
    } finally {
      repo.cleanup();
    }
  });

  // ── 判据 ④：裸入口比较 ──────────────────────────────────────────────────
  // 夹具里的「裸比较」用**单行**形态写，且刻意用与真仓库一致的别名
  // （`const HERE = fileURLToPath(import.meta.url)` 后再比），因为实测未迁移
  // 站点里 16/42 是这种别名形态 —— 只测字面量形态会漏掉一半的判据面。
  push("④-a 裸比较（别名 HERE 与 argv[1] 严格相等）⇒ exit 1 并点名文件:行", () => {
    const t = baseTree();
    t["scripts/bare-entry.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      'import { resolve } from "node:path";',
      "const HERE = fileURLToPath(import.meta.url);",
      "function main() { return 0; }",
      "if (process.argv[1] && resolve(process.argv[1]) === HERE) main();",
      "",
    ].join("\n");
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["bare-entry.mjs", "script-main-guard-baseline.json", "isMainEntry"],
        absent: ["main-guard 守卫通过"],
        withinMs: 20000,
        label: "裸比较",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("④-b 走 isMainEntry ⇒ 该文件不再被判据 ④ 点名（exit 0）", () => {
    const t = baseTree();
    t["scripts/lib/script-entry.mjs"] = readFileSync(join(dirname(HERE), "lib", "script-entry.mjs"), "utf8");
    t["scripts/good-entry.mjs"] = [
      'import { isMainEntry } from "./lib/script-entry.mjs";',
      "function main() { return 0; }",
      "if (process.argv[1] && isMainEntry(import.meta.url)) main();",
      "",
    ].join("\n");
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 0,
        absent: ["good-entry.mjs"],
        withinMs: 20000,
        label: "isMainEntry 绿",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("④-c 裸比较 + 行内 `ALLOW: <≥12 字理由>` ⇒ 豁免（exit 0）", () => {
    const t = baseTree();
    t["scripts/allowed-entry.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "// ALLOW: 文档里的反例，刻意展示裸比较为何在 tmpdir 下恒假",
      "if (process.argv[1] && HERE === process.argv[1]) main();",
      "function main() { return 0; }",
      "",
    ].join("\n");
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 0,
        absent: ["allowed-entry.mjs"],
        withinMs: 20000,
        label: "ALLOW 带理由",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("④-d `ALLOW:` 无理由 / 理由过短 ⇒ 仍然红（关灯键不算豁免）", () => {
    const t = baseTree();
    t["scripts/allowed-empty.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "// ALLOW:",
      "if (process.argv[1] && HERE === process.argv[1]) main();",
      "function main() { return 0; }",
      "",
    ].join("\n");
    t["scripts/allowed-short.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "// ALLOW: 短",
      "if (process.argv[1] && HERE === process.argv[1]) main();",
      "function main() { return 0; }",
      "",
    ].join("\n");
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["allowed-empty.mjs", "allowed-short.mjs"],
        withinMs: 20000,
        label: "ALLOW 无理由仍红",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("④-e 基线登记（max=1 + owner + review_by）⇒ 绿；max 写 0 ⇒ 红（棘轮收紧）", () => {
    const t = baseTree();
    const bareFile = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "if (process.argv[1] && HERE === process.argv[1]) main();",
      "function main() { return 0; }",
      "",
    ].join("\n");
    t["scripts/legacy-entry.mjs"] = bareFile;
    t["scripts/script-main-guard-baseline.json"] = JSON.stringify({
      entries: {
        "scripts/legacy-entry.mjs": {
          max: 1,
          owner: "platform",
          review_by: "2999-12-31",
          why: "本轮未迁移的运维脚本，登记后只减不增",
        },
      },
    });
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 0,
        absent: ["legacy-entry.mjs"],
        withinMs: 20000,
        label: "基线登记绿",
      });
    } finally {
      repo.cleanup();
    }
    // 反向：max 收紧到 0 ⇒ 必须红（证明 max 不是装饰）
    const t2 = baseTree();
    t2["scripts/legacy-entry.mjs"] = bareFile;
    t2["scripts/script-main-guard-baseline.json"] = JSON.stringify({
      entries: {
        "scripts/legacy-entry.mjs": {
          max: 0,
          owner: "platform",
          review_by: "2999-12-31",
          why: "本轮未迁移的运维脚本，登记后只减不增",
        },
      },
    });
    const repo2 = makeFixtureRepo(t2);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo2.dir] }), {
        code: 1,
        contains: ["legacy-entry.mjs", "max"],
        withinMs: 20000,
        label: "max 收紧即红",
      });
    } finally {
      repo2.cleanup();
    }
  });

  push("④-f 基线缺 owner/review_by、review_by 过期 ⇒ 红（有主有期限）", () => {
    const t = baseTree();
    t["scripts/legacy-entry.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "if (process.argv[1] && HERE === process.argv[1]) main();",
      "function main() { return 0; }",
      "",
    ].join("\n");
    t["scripts/script-main-guard-baseline.json"] = JSON.stringify({
      entries: {
        "scripts/legacy-entry.mjs": { max: 1, owner: "platform", review_by: "2020-01-01", why: "过期演示" },
      },
    });
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["复核期限已过", "legacy-entry.mjs"],
        withinMs: 20000,
        label: "review_by 过期",
      });
    } finally {
      repo.cleanup();
    }
    const t2 = baseTree();
    t2["scripts/legacy-entry.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "if (process.argv[1] && HERE === process.argv[1]) main();",
      "function main() { return 0; }",
      "",
    ].join("\n");
    t2["scripts/script-main-guard-baseline.json"] = JSON.stringify({
      entries: { "scripts/legacy-entry.mjs": { max: 1 } },
    });
    const repo2 = makeFixtureRepo(t2);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo2.dir] }), {
        code: 1,
        contains: ["legacy-entry.mjs", "不完整"],
        withinMs: 20000,
        label: "缺 owner/review_by",
      });
    } finally {
      repo2.cleanup();
    }
  });

  push("④-g 基线文件缺失 ⇒ 结构红（「0 处违规」与「没有判据」必须能分开）", () => {
    const t = baseTree();
    delete t["scripts/script-main-guard-baseline.json"];
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["script-main-guard-baseline.json"],
        withinMs: 20000,
        label: "基线缺失",
      });
    } finally {
      repo.cleanup();
    }
  });

  // ── 反证：把 `isMainEntry` 改回裸比较 ⇒ 本用例红 ─────────────────────────
  // 上面 ④-a~④-g 都是**文本级**判据（扫源码）。文本判据证明不了「跑起来的
  // 入口判定真的对」—— 把 isMainEntry 的实现改回裸 `===`，它们一条都不会红。
  // 所以这里做**行为级**反证：造一条真符号链接，让 argv[1]（经 link 的字面路径）
  // 与 import.meta.url（loader 已 realpath）**必然不同字面量**，断言 isMainEntry
  // 仍判为入口。改回裸比较 ⇒ 本条立刻红（这正是 task-19 的验收反证）。
  push("④-h 反证锚点：isMainEntry 对「符号链接字面路径」必须判真（改回裸比较即红）", () => {
    const repo = makeFixtureRepo({ "scripts/behave.mjs": "export const x = 1;\n" });
    try {
      const link = join(repo.dir, "linked-scripts");
      try {
        symlinkSync(join(repo.dir, "scripts"), link, "dir");
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
      const literal = join(link, "behave.mjs");
      const realUrl = pathToFileURL(realpathOrSelf(join(repo.dir, "scripts", "behave.mjs"))).href;
      if (literal === realpathOrSelf(literal)) {
        throw new Error("【夹具失效】符号链接没生效，这条断言测不出东西");
      }
      // 控制组：裸比较在这种输入下**必须**判假 —— 否则夹具本身是恒真的。
      const bareVerdict = realpathOrSelf(literal) === literal;
      if (bareVerdict) throw new Error("【夹具失效】裸比较竟然判真，断言不成立");
      if (!isMainEntry(realUrl, ["node", literal])) {
        throw new Error(
          `【入口判定失效】isMainEntry 认不出同一文件的两种写法：\n  字面=${literal}\n  URL =${realUrl}`,
        );
      }
      if (isMainEntry(realUrl, ["node", join(repo.dir, "scripts", "other.mjs")])) {
        throw new Error("【判据被改宽】isMainEntry 把不同文件判成了入口");
      }
    } finally {
      repo.cleanup();
    }
  });

  const failed = reportCases(cases, { title: "check-script-main-guard selftest" });
  process.exit(failed === 0 ? 0 : 1);
}

function main(argv) {
  const eq = argv.find((a) => a.startsWith("--root="));
  const at = argv.indexOf("--root");
  const rootArg = eq ? eq.slice("--root=".length) : at >= 0 && at + 1 < argv.length ? argv[at + 1] : null;
  const errors = check(resolve(rootArg ?? REPO_ROOT));
  const meta = errors.meta ?? {};
  if (errors.length === 0) {
    console.log(
      `✔ main-guard 守卫通过：扫描 ${meta.total} 个脚本，${meta.guarded} 个已有 guard；` +
        `「有 export 且顶层有动作」的脚本全部带 guard；无 export 的可执行脚本均已登记豁免；` +
        `裸入口比较 ${meta.bareHits} 处 / ${meta.bareFiles} 个文件，全部已迁移或在基线登记（${meta.bareRegistered} 条）。`,
    );
    return 0;
  }
  console.error(`✘ main-guard 守卫：${errors.length} 项`);
  for (const e of errors) console.error(`   · ${e}`);
  return 1;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  process.exit(process.argv.includes("--selftest") ? runSelftest() : main(process.argv.slice(2)));
}
