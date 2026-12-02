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
 * 所以 ④ 对 **`scripts/**` + `packages/<pkg>/scripts/**` + `apps/<app>/scripts/**` +
 * `examples/**`** 的 `.mjs/.js/.cjs`（含本守卫自己、含无 export 的 CLI）判：
 * **禁止**把「本文件身份」与 `argv[1]` 用 `===` / `!==` 直接比较，必须走
 * `scripts/lib/script-entry.mjs` 的 `isMainEntry(import.meta.url)`。
 *
 * **扫描面为什么扩到 apps/examples（R4/task-20）**：这两处是其它 owner 的目录树，
 * 但「裸入口比较」这个 bug 与目录归属无关。扩面**只做只读扫描**：apps/examples 的
 * 命中项一律登记进基线（owner=owner-platform + 近期 review_by），本守卫**不**
 * 改别人的文件。`$comment` 里有一行「扫描面自证」逐根给出「文件数 / 命中数」——
 * 它让「已扫、零命中」与「根本没扫」在文件里**长得不一样**（两者后果完全相反：
 * 前者是清白，后者是盲区）。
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
 * ### `--update`（R4/task-20）：基线的机械重算，**棘轮不被绕过**
 *
 * 棘轮要求「迁移一处 ⇒ 同步下调/删掉该条 max」。手工维护 20+ 条登记是纯机械劳动，
 * 而机械劳动的错误方向是固定的：漏改一条 ⇒ 守卫红，于是下一个人为了让绿，
 * **顺手把 max 调大**。那一步是整条棘轮唯一真正的破口 —— 它不是 bug，是
 * 「为了绿而放宽判据」。
 *
 * `--update` 把这件事变成「下调/删除一键、上调必须签字」：
 *
 *   ① **下调 / 删除自动**：实测 count < 旧 max ⇒ 写新 max；文件已无命中 ⇒ 删条目。
 *   ② **上调默认拒绝**（exit 非 0、**一个字节都不写**）：必须
 *      `--allow-raise=<≥12 字理由>`，理由原样追加进该条 `why`（下次复核的人看得到
 *      「当初是谁、为什么把它调大的」）。
 *   ③ **新增条目必须带三件套**：`--update-owner` / `--update-review-by` /
 *      `--update-why`（≥12 字）。缺一个就拒绝写 —— 否则 `--update` 会变成
 *      「一键把所有红登记成绿」的关灯键。
 *   ④ **保留条目的字段先过一遍**（owner / review_by / why / 期限）：`--update`
 *      只该改 max，**不该**把一条缺字段的条目原样续命。不合规 ⇒ 拒绝写。
 *   ⑤ **结构红 ⇒ 拒绝写**：`scripts/` 下 .mjs < 50（扫描面塌方）/ 基线不可解析 ⇒
 *      exit 非 0 且不落盘。理由照抄 `check-atlas-counts.mjs`：`--update` 的价值是
 *      **机械同步**，不是**判断**；解析瞎了还照写 = 用错的数字覆盖对的数字。
 *   ⑥ 落盘后**自洽**：用同一批判据函数复读刚写出的文件，断言「写出去的表 = 实测」；
 *      不一致就 exit 非 0（防序列化/偏移算错写出半张烂表）。
 *
 * 注意 ①②③ 合起来的性质：**`--update` 不可能让「实测命中总数」变大而不留痕**。
 * 它要么删/降（自动），要么新增/上调（显式签字 + 理由进文件）。
 *
 * ## 用法
 *   node scripts/check-script-main-guard.mjs [--selftest] [--root=<dir>]
 *   node scripts/check-script-main-guard.mjs --update [--allow-raise=<理由>]
 *        [--update-owner=<owner>] [--update-review-by=<YYYY-MM-DD>] [--update-why=<理由>]
 */
import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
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

/** `--update` 生成器的落盘哨兵：它必须**跨 update 存活**（写明这份文件是谁写的）。 */
export const BASELINE_GENERATED_MARK = "由 `--update` 重算";

/** 扫描面自证行的标记（`--update` 用它定位并整行替换，见 `renderScanSurface`）。 */
export const SCAN_SURFACE_TAG = "扫描面自证（判据 ④";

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

/** 扫描面：`scripts/` + `packages/<pkg>/scripts/` + `apps/<app>/scripts/` + `examples/**`。 */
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
  // R4/task-20：扫描面扩到 `apps/*/scripts/**` 与 `examples/**`。
  // 这两处是**其它 owner 的目录树**：判据只读扫描，命中项一律登记进基线（不在
  // 本守卫里改别人的文件）。扩面不这么做的话，「apps 下的裸入口」是一块
  // 从来没被任何人量过的盲区 —— 而 apps/admin-web 的截图/走查脚本正是
  // 「cron/CI 里跑、没人看输出」的那一类。
  const appsDir = join(root, "apps");
  if (existsSync(appsDir)) {
    for (const entry of readdirSync(appsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const scripts = join(appsDir, entry.name, "scripts");
      if (existsSync(scripts)) dirs.push(scripts);
    }
  }
  // `examples/**` 整棵递归（含 `examples/scripts/` 与 `examples/<示例>/scripts/`）。
  // 只推 `examples` 一个根就够 —— 子目录会被 `walk` 递归覆盖，再推子目录会让
  // 同一文件被数两遍（`max` 会凭空翻倍）。重复文件由 `collectBareEntryComparisons`
  // 的绝对路径去重兜底。
  const examplesDir = join(root, "examples");
  if (existsSync(examplesDir)) dirs.push(examplesDir);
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
 * 扫描面清单（**去重** + 按根分组）。
 *
 * 去重的理由不是洁癖：`examples` 是整棵推入的根，若将来有人再单独推
 * `examples/scripts`，同一文件会进两次 ⇒ 该文件的裸比较被数两遍 ⇒ 基线 `max`
 * 凭空翻倍。那是一个「扫描面」bug 变成一条「棘轮悄悄放宽」的假绿。
 *
 * 按根分组是给 `--update` 写 `$comment` 用的：**必须能证明 apps/examples 真的被扫过**
 * （逐根给出「几个文件 / 几处命中」），否则「零命中」与「没扫」在文件里长得一样。
 *
 * @param {string} root 仓库根
 * @returns {{all: string[], perRoot: {label: string, files: number}[]}}
 */
export function scanFileList(root) {
  const seen = new Set();
  const all = [];
  const perRoot = [];
  for (const dir of scanRoots(root)) {
    const fresh = walk(dir, [], /\.(?:mjs|js|cjs)$/).filter((abs) => !seen.has(abs));
    for (const abs of fresh) seen.add(abs);
    all.push(...fresh);
    perRoot.push({ label: relative(root, dir).split("\\").join("/") || ".", files: fresh.length });
  }
  return { all, perRoot };
}

/**
 * 收集一棵树里的全部裸入口比较。
 *
 * @param {string} root 仓库根
 * @returns {{file: string, line: number, op: string, text: string}[]}
 */
export function collectBareEntryComparisons(root) {
  const found = [];
  const { all: files } = scanFileList(root);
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

/**
 * `--update` 的**唯一**改写计划：按当前实测重算基线。
 *
 * ## 为什么需要它
 *
 * 判据 ④ 的棘轮要求「迁移一处 ⇒ 同步下调/删掉该条 max」。手工改 42 条登记 +
 * `$comment` 里的数字是**纯粹的机械劳动**，而机械劳动的错误方向是固定的：
 * 漏改一条 ⇒ 守卫红，于是下一个人为了让它绿，**顺手把 max 调大**。那一步是
 * 整条棘轮唯一真正的破口 —— 它不是 bug，是「为了绿而放宽判据」。
 *
 * 所以 `--update` 的目标不是「让人少改几个字」，而是**把下调/删除变成一键、
 * 把上调变成必须显式签字**：
 *
 *   ① **只降不升（默认）**：某文件实测 count < 旧 max ⇒ 写新 max（下调）；
 *      实测 count == 旧 max ⇒ 原样保留；文件已无命中 ⇒ **删条目**。
 *   ② **新增条目**（新出现的裸比较）⇒ 必须带 `--update-owner=<owner>`
 *      `--update-review-by=<YYYY-MM-DD>` `--update-why=<≥12 字理由>`，否则**拒绝写**。
 *      理由：新条目是「又欠了一笔债」，它必须从落盘那一刻起就有主有期限 ——
 *      否则 `--update` 会变成「一键把所有红都登记成绿」的关灯键。
 *   ③ **上调 max**（实测 count > 旧 max）⇒ **默认拒绝**，exit 非 0、一个字节都不写；
 *      必须 `--allow-raise=<理由>`（理由 ≥12 字）才写，且**理由原样进文件的 `why`**
 *      （`why` 里会追加 `[R4/task-20 --allow-raise] <理由>`），下次复核的人能看到
 *      「当初是谁、为什么把它调大的」。
 *   ④ **review_by / owner / why 跨 update 存活**：生成器只改 `max`，不洗字段。
 *      条目被删只因为「实测 0 处」。
 *   ⑤ **结构红 ⇒ 拒绝写**：扫描面塌方（`scripts/` 下 .mjs < 50）、基线文件不可解析、
 *      实测命中里出现**未登记文件且没给新增三件套** —— 任一命中 ⇒ exit 非 0 且
 *      **不落盘**。理由照抄 `check-atlas-counts.mjs` 的先例：`--update` 的价值是
 *      **机械同步**，不是**判断**；解析瞎了还照写 = 用错的数字覆盖对的数字，
 *      守卫从此永远绿，无论事实如何。
 *
 * 注意 ①③ 合起来的性质：**`--update` 不可能让「实测命中总数」变大而不留痕**。
 * 它要么删/降（自动），要么新增/上调（显式签字 + 理由进文件）。
 *
 * @param {object} options
 * @param {string} options.root 仓库根
 * @param {boolean} [options.allowRaise] 是否允许上调（缺省 false）
 * @param {string} [options.raiseReason] `--allow-raise` 的理由（allowRaise 时必填）
 * @param {object} [options.newEntry] 新增条目要用的字段（owner/review_by/why）
 * @param {number} [options.today] 今天的 UTC 日序号（新增条目期限校验用）
 * @returns {{ok: true, text: string, changes: string[], removed: string[],
 *            lowered: string[], raised: string[], added: string[]}
 *          | {ok: false, out: string[]}}
 */
export function planBaselineUpdate({
  root,
  allowRaise = false,
  raiseReason = "",
  newEntry = {},
  today = utcDay(),
} = {}) {
  const { all: files, perRoot } = scanFileList(root);
  // ⑤-a 扫描面塌方：只判 `scripts/` 那一根（apps/examples 在不同仓里可以合法为空，
  // 而 `scripts/` 空掉一定意味着「在错的目录里跑」）。
  const scriptRoot = perRoot.find((r) => r.label === "scripts");
  if (!scriptRoot || scriptRoot.files < 50) {
    return {
      ok: false,
      out: [
        `✖ 扫描面塌方：scripts/ 下只找到 ${scriptRoot?.files ?? 0} 个 .mjs（下界 50）` +
          " —— 拒绝写基线（把塌方的扫描结果写成「0 处违规」= 判据永久关灯）。",
        "  处置：确认在仓库根执行（--root 指向的是 AutoCodeFlow 根，不是子目录）。",
      ],
    };
  }
  const abs = join(root, BARE_BASELINE_FILE);
  let prev;
  try {
    prev = JSON.parse(readFileSync(abs, "utf8"));
  } catch (error) {
    return {
      ok: false,
      out: [
        `✖ 读不到/解析不了 ${BARE_BASELINE_FILE}（${String(error.message).split("\n")[0]}）—— 拒绝写。`,
        "  理由：生成器只能「在现有登记上做减法」。从零重建一张表 = 把 owner/review_by/why 洗掉。",
      ],
    };
  }
  const prevEntries = prev && typeof prev.entries === "object" && prev.entries !== null ? prev.entries : {};

  const hits = collectBareEntryComparisons(root);
  const perFile = new Map();
  for (const hit of hits) perFile.set(hit.file, (perFile.get(hit.file) ?? 0) + 1);

  const problems = [];
  const nextEntries = {};
  const added = [];
  const lowered = [];
  const raised = [];
  const removed = [];

  for (const [file, count] of perFile) {
    const old = prevEntries[file];
    if (!old) {
      // ② 新增条目：必须显式给三件套（否则 --update 变成关灯键）。
      const owner = typeof newEntry.owner === "string" ? newEntry.owner.trim() : "";
      const reviewBy = typeof newEntry.review_by === "string" ? newEntry.review_by.trim() : "";
      const why = typeof newEntry.why === "string" ? newEntry.why.trim() : "";
      const missing = [];
      if (owner === "") missing.push("--update-owner");
      if (reviewBy === "") missing.push("--update-review-by");
      if (why.length < MIN_ALLOW_REASON) missing.push(`--update-why（≥${MIN_ALLOW_REASON} 字）`);
      if (missing.length > 0) {
        problems.push(
          `${file} 有 ${count} 处裸入口比较，但基线里**没有这条登记**，且本次没有给出新增条目所需字段` +
            `（缺 ${missing.join("、")}）—— 拒绝写。`,
        );
        continue;
      }
      if (parseDayLoose(reviewBy) === null) {
        problems.push(`${file} 的新增条目 review_by 不是合法 YYYY-MM-DD：${JSON.stringify(reviewBy)}`);
        continue;
      }
      nextEntries[file] = { max: count, owner, review_by: reviewBy, why };
      added.push(`${file}（新增 max=${count}）`);
      continue;
    }

    const oldMax = Number(old.max);
    if (count < oldMax) {
      nextEntries[file] = { ...old, max: count };
      lowered.push(`${file}（max ${oldMax} → ${count}）`);
    } else if (count > oldMax) {
      // ③ 上调：默认拒绝；显式签字才写，且理由进文件。
      if (!allowRaise) {
        problems.push(
          `${file} 的裸比较从 max=${oldMax} 涨到 ${count} 处 —— **拒绝上调**` +
            `（${BARE_BASELINE_FILE} 只减不增：为了让守卫变绿而调大 max，正是这条棘轮唯一真正的破口）。`,
        );
        continue;
      }
      if (String(raiseReason).trim().length < MIN_ALLOW_REASON) {
        problems.push(
          `${file} 需要上调到 ${count} 处，但 --allow-raise 的理由太短（<${MIN_ALLOW_REASON} 字）` +
            " —— 短理由等于没有理由，拒绝写。",
        );
        continue;
      }
      const stamp = `[R4/task-20 --allow-raise] ${String(raiseReason).trim()}`;
      const why = typeof old.why === "string" && old.why.includes(stamp) ? old.why : `${old.why} ${stamp}`;
      nextEntries[file] = { ...old, max: count, why };
      raised.push(`${file}（max ${oldMax} → ${count}，已签字）`);
    } else {
      nextEntries[file] = { ...old };
    }
  }

  // ① 反向清扫：实测 0 处 ⇒ 删条目（棘轮只减不增）。
  for (const file of Object.keys(prevEntries)) {
    if (perFile.has(file)) continue;
    removed.push(file);
  }

  // ④ 保留条目的字段也要先过一遍：`--update` 只该改 max，但**不该**把一条
  // 缺 owner / why 太短 / review_by 非法 的条目原样"续命"。这类条目本身就是
  // 棘轮红，生成器要么修好它、要么拒绝写 —— 不能写完再靠落盘后自检发现，
  // 那已经是「先污染再报警」。
  for (const [file, entry] of Object.entries(nextEntries)) {
    const cmp = compareEntry({
      at: file,
      noun: "登记",
      entry,
      rel: BARE_BASELINE_FILE,
      label: "裸入口比较基线",
      requiredFields: ["owner", "review_by", "why"],
      minLength: { why: MIN_ALLOW_REASON },
      today,
    });
    if (cmp.incomplete) problems.push(`${cmp.incomplete}（--update 拒绝保留这样的条目）`);
    if (cmp.badDate) problems.push(cmp.badDate);
    for (const f of cmp.findings) {
      if (f !== cmp.incomplete && f !== cmp.badDate) problems.push(f);
    }
    if (cmp.expired) problems.push(renderExpired({ at: file, entry, today }));
  }

  if (problems.length > 0) {
    return {
      ok: false,
      out: [
        `✖ ${BARE_BASELINE_FILE} 有 ${problems.length} 项不能自动写回（**一个字节都没写**）：`,
        ...problems.map((p) => "  · " + p),
        "",
        "  新增条目：node scripts/check-script-main-guard.mjs --update \\",
        "    --update-owner=<owner> --update-review-by=<YYYY-MM-DD> --update-why=<≥12 字理由>",
        `  确实要上调 max：加 --allow-raise=<≥${MIN_ALLOW_REASON} 字理由>（理由会写进该条 why）。`,
      ],
    };
  }

  // `$comment` 的数字同步：**只改这一句里的计数**，其余文字一个字节都不动。
  // 否则「表已经瘦了，注释还写着 42」—— 下一个人读文件时信的是注释。
  const prevComment = Array.isArray(prev.$comment) ? prev.$comment : [];
  let nextComment = prevComment.map((line) =>
    typeof line === "string" ? syncCommentCounts(line, { nextEntries, perRoot, files: files.length }) : line,
  );
  // 扫描面自证行：**每次 `--update` 都重算并替换**（而不是手写一次就腐烂）。
  // 它存在的唯一目的，是让「apps/examples 零命中」与「apps/examples 根本没扫」
  // 在文件里长得不一样 —— 逐根给文件数与命中数，两者不可互相冒充。
  const surfaceLine = renderScanSurface(perRoot, perFile);
  const surfaceIdx = nextComment.findIndex(
    (line) => typeof line === "string" && line.includes(SCAN_SURFACE_TAG),
  );
  if (surfaceIdx >= 0) nextComment[surfaceIdx] = surfaceLine;
  else nextComment.push(surfaceLine);
  if (nextComment.length === 1) {
    nextComment.unshift(
      `R4/task-20：判据 ④ 的 known 基线。${BASELINE_GENERATED_MARK}，棘轮只减不增。`,
    );
  }

  const payload = { $comment: nextComment, entries: sortKeys(nextEntries) };
  return {
    ok: true,
    text: `${JSON.stringify(payload, null, 2)}\n`,
    changes: [...added, ...lowered, ...raised, ...removed.map((f) => `${f}（已无命中，删条目）`)],
    added,
    lowered,
    raised,
    removed,
  };
}

/** 宽松的 `YYYY-MM-DD` 判定（生成器用；严格日历校验仍在 ratchet-baseline 的 parseDay）。 */
function parseDayLoose(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return null;
  const ms = Date.parse(`${value.trim()}T00:00:00Z`);
  return Number.isNaN(ms) ? null : ms;
}

/** 键排序：让 `--update` 的产物与手写顺序无关（diff 只反映真实变化）。 */
function sortKeys(map) {
  return Object.fromEntries(Object.keys(map).sort().map((k) => [k, map[k]]));
}

/**
 * 扫描面自证行：逐根给出「几个文件 / 几处命中」。
 *
 * 为什么必须**逐根**列：只写总数时，「apps/examples 扫了但零命中」与「根本没扫」
 * 在文件里是同一句话 —— 而这两件事的后果完全相反（前者是清白，后者是盲区）。
 * 所以每根都写出文件数：文件数 > 0 而命中 0 ⇒ 已扫、零命中；某根整个缺席 ⇒
 * 那一行不会出现，读者立刻能看出扫描面少了谁。
 */
function renderScanSurface(perRoot, perFile) {
  const hitByRoot = new Map(perRoot.map((r) => [r.label, 0]));
  for (const [file, count] of perFile) {
    const owner = perRoot.find((r) => file === r.label || file.startsWith(`${r.label}/`));
    if (owner) hitByRoot.set(owner.label, (hitByRoot.get(owner.label) ?? 0) + count);
  }
  const parts = perRoot.map(
    (r) => `${r.label}（${r.files} 个文件 / ${hitByRoot.get(r.label) ?? 0} 处命中）`,
  );
  return (
    `${SCAN_SURFACE_TAG}）：` +
    `${parts.join("、")}。` +
    `apps/*/scripts 与 examples/** 已扫：文件数 > 0 且命中 0 即「已扫、零命中」；命中项一律登记在下方 entries（不改别人的文件）。`
  );
}

/**
 * `$comment` 里的**数字**同步（只动数字，不动文字）。
 *
 * 注释里有两类数字会随基线变瘦而失真：
 *   · 「剩下 N 个登记在此」—— 换成当前条目数；
 *   · 「apps/examples 已扫、零命中 / N 处」—— 换成该根的实测命中数。
 * 用**定点替换**（匹配整句再换数字）而不是重写整段：重写会让「人写的解释」被
 * 生成器洗掉，而解释才是下一个人判断该不该删条目的依据。
 */
function syncCommentCounts(line, { nextEntries, perRoot, files }) {
  let out = line;
  const count = Object.keys(nextEntries).length;
  out = out.replace(/剩下\s*\d+\s*个/g, `剩下 ${count} 个`);
  out = out.replace(/登记在此的\s*\d+\s*条/g, `登记在此的 ${count} 条`);
  out = out.replace(/扫描面\s*\d+\s*个文件/g, `扫描面 ${files} 个文件`);
  for (const root of perRoot) {
    const re = new RegExp(`(${root.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[：:]\\s*)\\d+(\\s*个文件)`);
    out = out.replace(re, `$1${root.files}$2`);
  }
  return out;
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

  // ── `--update` 生成器（R4/task-20）───────────────────────────────────────
  // 生成器是判据 ④ **唯一会写文件**的路径，所以它必须自带安全阀。这里的用例
  // 逐条钉住「棘轮不被绕过」：下调可以、上调必须签字、新增必须带三件套、
  // 扫描面塌方时一个字节都不写。
  const bareFileSrc = (alias = "HERE") =>
    [
      'import { fileURLToPath } from "node:url";',
      `const ${alias} = fileURLToPath(import.meta.url);`,
      `if (process.argv[1] && ${alias} === process.argv[1]) main();`,
      "function main() { return 0; }",
      "",
    ].join("\n");
  const readBaseline = (repo) =>
    JSON.parse(readFileSync(join(repo.dir, "scripts", "script-main-guard-baseline.json"), "utf8"));

  push("④-i 【--update】已迁移的文件 ⇒ 条目被删、max 被下调，再跑主守卫绿（棘轮只减）", () => {
    const t = baseTree();
    // 两个文件都登记了 max=1，但只有 legacy-keep 真的还有裸比较。
    t["scripts/legacy-keep.mjs"] = bareFileSrc();
    t["scripts/legacy-gone.mjs"] = "export function f() { return 1; }\n";
    t["scripts/script-main-guard-baseline.json"] = JSON.stringify({
      $comment: ["剩下 2 个登记在此。"],
      entries: {
        "scripts/legacy-keep.mjs": { max: 1, owner: "platform", review_by: "2999-12-31", why: "未迁移的运维脚本，登记后只减不增" },
        "scripts/legacy-gone.mjs": { max: 1, owner: "platform", review_by: "2999-12-31", why: "该文件已经迁移完毕但基线条目没有删掉" },
      },
    });
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir, "--update"] }), {
        code: 0,
        contains: ["legacy-gone.mjs（已无命中，删条目）"],
        withinMs: 20000,
        label: "--update 下调",
      });
      const after = readBaseline(repo);
      if (after.entries["scripts/legacy-gone.mjs"]) {
        throw new Error("【棘轮失效】已无命中的条目没有被删掉 —— 基线会变成永久豁免");
      }
      if (after.entries["scripts/legacy-keep.mjs"]?.max !== 1) {
        throw new Error(`【--update 写错】legacy-keep 的 max 应为 1，实际 ${JSON.stringify(after.entries["scripts/legacy-keep.mjs"]?.max)}`);
      }
      if (after.entries["scripts/legacy-keep.mjs"]?.owner !== "platform") {
        throw new Error("【字段被洗掉】--update 动了 owner（生成器只该改 max）");
      }
      // 自洽：写完立刻再跑主守卫必须绿（否则 --update 会把人带进「越更新越红」的循环）。
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 0,
        absent: ["legacy-keep.mjs"],
        withinMs: 20000,
        label: "--update 后自洽",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("④-j 【--update·反证】裸比较变多 ⇒ 默认拒绝上调：exit 1 且基线字节不变", () => {
    const t = baseTree();
    // 旧基线只认 1 处，文件里实际有 2 处 ⇒ 上调被拒。
    t["scripts/legacy-grew.mjs"] = [
      'import { fileURLToPath } from "node:url";',
      "const HERE = fileURLToPath(import.meta.url);",
      "if (process.argv[1] && HERE === process.argv[1]) main();",
      "if (process.argv[1] && HERE !== process.argv[1]) process.exitCode = 3;",
      "function main() { return 0; }",
      "",
    ].join("\n");
    const before = JSON.stringify({
      entries: {
        "scripts/legacy-grew.mjs": { max: 1, owner: "platform", review_by: "2999-12-31", why: "登记时只有一处裸比较" },
      },
    });
    t["scripts/script-main-guard-baseline.json"] = before;
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir, "--update"] }), {
        code: 1,
        contains: ["拒绝上调", "legacy-grew.mjs"],
        withinMs: 20000,
        label: "--update 拒绝上调",
      });
      const after = readFileSync(join(repo.dir, "scripts", "script-main-guard-baseline.json"), "utf8");
      if (after !== before) {
        throw new Error("【安全阀失效】拒绝上调时基线文件被改写了 —— 必须一个字节都不写");
      }
      // 反证的另一半：显式签字 + 理由 ⇒ 允许上调，且理由进文件。
      expectExit(
        runGuard(SELF, {
          args: ["--root", repo.dir, "--update", "--allow-raise=新增的一处是反例夹具，本轮确认保留"],
        }),
        { code: 0, contains: ["上调"], withinMs: 20000, label: "--update 签字上调" },
      );
      const raised = readBaseline(repo);
      const entry = raised.entries["scripts/legacy-grew.mjs"];
      if (entry?.max !== 2) throw new Error(`【签字上调失败】max 应为 2，实际 ${JSON.stringify(entry?.max)}`);
      if (!String(entry?.why ?? "").includes("新增的一处是反例夹具")) {
        throw new Error("【理由没进文件】--allow-raise 的理由必须写进该条 why（下次复核的人要能看到）");
      }
    } finally {
      repo.cleanup();
    }
  });

  push("④-k 【--update·反证】新增裸比较但没给 owner/review_by/why ⇒ 拒绝写（不许一键登记成绿）", () => {
    const t = baseTree();
    t["scripts/new-bare.mjs"] = bareFileSrc();
    const before = JSON.stringify({ entries: {} });
    t["scripts/script-main-guard-baseline.json"] = before;
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir, "--update"] }), {
        code: 1,
        contains: ["new-bare.mjs", "拒绝写", "--update-review-by"],
        withinMs: 20000,
        label: "--update 拒绝无主新增",
      });
      const after = readFileSync(join(repo.dir, "scripts", "script-main-guard-baseline.json"), "utf8");
      if (after !== before) throw new Error("【安全阀失效】拒绝写时基线被改写了");
      // 给了三件套 ⇒ 允许新增，且字段原样落盘。
      expectExit(
        runGuard(SELF, {
          args: [
            "--root", repo.dir, "--update",
            "--update-owner=owner-platform",
            "--update-review-by=2999-12-31",
            "--update-why=新脚本属于运维族，本轮先登记后迁移",
          ],
        }),
        { code: 0, contains: ["新增 max=1"], withinMs: 20000, label: "--update 带主新增" },
      );
      const added = readBaseline(repo);
      const entry = added.entries["scripts/new-bare.mjs"];
      if (entry?.owner !== "owner-platform" || entry?.review_by !== "2999-12-31" || entry?.max !== 1) {
        throw new Error(`【新增条目写错】${JSON.stringify(entry)}`);
      }
    } finally {
      repo.cleanup();
    }
  });

  push("④-l 【--update·反证】扫描面塌方（scripts/ 下 .mjs < 50）⇒ 拒绝写，字节不变", () => {
    const t = {};
    t["scripts/only-one.mjs"] = bareFileSrc();
    const before = JSON.stringify({ entries: {} });
    t["scripts/script-main-guard-baseline.json"] = before;
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir, "--update"] }), {
        code: 1,
        contains: ["扫描面塌方", "拒绝写"],
        withinMs: 20000,
        label: "--update 拒绝塌方",
      });
      const after = readFileSync(join(repo.dir, "scripts", "script-main-guard-baseline.json"), "utf8");
      if (after !== before) throw new Error("【安全阀失效】扫描面塌方时基线被改写了");
    } finally {
      repo.cleanup();
    }
  });

  // ── 扫描面扩展（R4/task-20）：apps/*/scripts 与 examples/** ─────────────
  // 扩面最容易变成「改了正则但没真的扫到」。两条用例：①命中必须被点名并可按
  // 基线登记；②**零命中也要留下扫描证据**（否则「已扫、零命中」与「没扫」
  // 在文件里长得一样 —— 那正是这次扩面要消灭的盲区）。
  push("④-m 扫描面覆盖 apps/*/scripts 与 examples/**：命中被点名，登记后绿", () => {
    const t = baseTree();
    t["apps/admin-web/scripts/shot.mjs"] = bareFileSrc();
    t["examples/scripts/check-example.mjs"] = bareFileSrc();
    t["apps/admin-api/scripts/clean.mjs"] = "export function f() { return 1; }\n";
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 1,
        contains: ["apps/admin-web/scripts/shot.mjs", "examples/scripts/check-example.mjs"],
        absent: ["apps/admin-api/scripts/clean.mjs"],
        withinMs: 20000,
        label: "apps/examples 命中",
      });
      // 按基线登记后必须绿（证明这两处走的是同一套棘轮，不是「扫到就必红」）。
      const baseline = JSON.parse(
        readFileSync(join(repo.dir, "scripts", "script-main-guard-baseline.json"), "utf8"),
      );
      baseline.entries["apps/admin-web/scripts/shot.mjs"] = {
        max: 1, owner: "owner-platform", review_by: "2999-12-31", why: "apps 属其它 owner 的树，只读扫描后登记",
      };
      baseline.entries["examples/scripts/check-example.mjs"] = {
        max: 1, owner: "owner-platform", review_by: "2999-12-31", why: "examples 属其它 owner 的树，只读扫描后登记",
      };
      writeFileSync(
        join(repo.dir, "scripts", "script-main-guard-baseline.json"),
        JSON.stringify(baseline),
        "utf8",
      );
      expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
        code: 0,
        absent: ["shot.mjs", "check-example.mjs"],
        withinMs: 20000,
        label: "apps/examples 登记后绿",
      });
    } finally {
      repo.cleanup();
    }
  });

  push("④-n 扫描面自证：apps/examples 零命中时 `--update` 仍要留下「已扫 N 文件 / 0 处」的证据", () => {
    const t = baseTree();
    t["apps/admin-web/scripts/clean.mjs"] = "export function f() { return 1; }\n";
    t["examples/scripts/clean.mjs"] = "export function f() { return 1; }\n";
    t["scripts/script-main-guard-baseline.json"] = JSON.stringify({
      $comment: ["旧注释：剩下 7 个登记在此。"],
      entries: {},
    });
    const repo = makeFixtureRepo(t);
    try {
      expectExit(runGuard(SELF, { args: ["--root", repo.dir, "--update"] }), {
        code: 0,
        withinMs: 20000,
        label: "扫描面自证",
      });
      const doc = readBaseline(repo);
      const surface = (doc.$comment ?? []).find((l) => String(l).includes(SCAN_SURFACE_TAG));
      if (!surface) {
        throw new Error("【扫描面不可证】$comment 里没有扫描面自证行 —— 「零命中」与「没扫」无法区分");
      }
      if (!surface.includes("apps/admin-web/scripts（1 个文件 / 0 处命中）")) {
        throw new Error(`【扫描面没覆盖 apps】自证行里看不到 apps/admin-web/scripts 的文件数：\n${surface}`);
      }
      if (!surface.includes("examples（1 个文件 / 0 处命中）")) {
        throw new Error(`【扫描面没覆盖 examples】自证行里看不到 examples 的文件数：\n${surface}`);
      }
      // 旧注释里的过期计数也要被同步（否则读文件的人信的是注释）。
      const stale = (doc.$comment ?? []).find((l) => String(l).includes("剩下 7 个"));
      if (stale && stale.includes("7")) {
        throw new Error("【$comment 没同步】--update 应把「剩下 7 个」改成实测条目数");
      }
    } finally {
      repo.cleanup();
    }
  });

  const failed = reportCases(cases, { title: "check-script-main-guard selftest" });
  process.exit(failed === 0 ? 0 : 1);
}

function argValue(argv, flag) {
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const at = argv.indexOf(flag);
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : null;
}

/**
 * `--update` 的 CLI：跑规划 → 拒绝就原样退出 → 同意就落盘并**自证**。
 *
 * 落盘前那道「自洽检查」照抄 `check-atlas-counts.mjs` 的做法：用**同一批解析器**
 * 复读刚写出的文本，确认每一条的 max 都等于实测值、且没有留下「实测 0 处」的条目。
 * 它不替代判据，只防「偏移量/序列化算错 ⇒ 写出一份谁也看不懂的基线」。
 */
function runUpdate(argv) {
  const root = resolve(argValue(argv, "--root") ?? REPO_ROOT);
  const raiseReason = argValue(argv, "--allow-raise") ?? "";
  const plan = planBaselineUpdate({
    root,
    allowRaise: argv.some((a) => a === "--allow-raise" || a.startsWith("--allow-raise=")),
    raiseReason,
    newEntry: {
      owner: argValue(argv, "--update-owner") ?? "",
      review_by: argValue(argv, "--update-review-by") ?? "",
      why: argValue(argv, "--update-why") ?? "",
    },
  });
  if (!plan.ok) {
    for (const line of plan.out) console.error(line);
    return 1;
  }
  // 「条目没变」不等于「文件没变」：`$comment` 的计数与扫描面自证行也要同步。
  // 所以判据是**字节**，不是 `changes.length` —— 否则注释会永远停在旧数字上。
  const abs = join(root, BARE_BASELINE_FILE);
  const prevText = existsSync(abs) ? readFileSync(abs, "utf8") : "";
  if (plan.text === prevText) {
    console.log(`✔ ${BARE_BASELINE_FILE} 已与实测一致，无需写回（棘轮状态：只减不增，未动）。`);
    return 0;
  }
  writeFileSync(abs, plan.text, "utf8");
  // 落盘后自洽：用同一批函数复读，断言「写出去的表 = 实测」。
  const verifyErrors = checkBareEntryComparisons(root, utcDay());
  if (verifyErrors.errors.length > 0) {
    console.error("✘ 写回后自检不通过（写出去的表与实测不一致）—— 请人工复核本次改动：");
    for (const e of verifyErrors.errors) console.error(`   · ${e}`);
    return 1;
  }
  console.log(
    `✔ ${BARE_BASELINE_FILE} 已按实测重算（条目变更 ${plan.changes.length} 项；` +
      `$comment 计数与扫描面自证行已同步）：`,
  );
  for (const c of plan.changes) console.log(`   · ${c}`);
  if (plan.raised.length > 0) {
    console.log("");
    console.log(`⚠️ 其中 ${plan.raised.length} 项是**上调**（--allow-raise 签字）：理由已写进对应条目的 why。`);
    console.log("   复核时请优先看这些条目 —— 上调是这条棘轮唯一需要人负责的方向。");
  }
  return 0;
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
  const argv = process.argv.slice(2);
  if (argv.includes("--selftest")) process.exit(runSelftest());
  else if (argv.includes("--update")) process.exit(runUpdate(argv));
  else process.exit(main(argv));
}
