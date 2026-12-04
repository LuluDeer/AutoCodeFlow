/**
 * R263（→ 478）：**注释剥离的唯一实现** —— 供守卫统一使用。
 *
 * ## 为什么要有共用件（三次同族事故的收口）
 *
 * 本仓守卫多次栽在「**注释被当成代码**」上：
 * - **R253**：`ciText` 把 YAML 注释里提到的路径判成「已接线」；
 * - **R255**：`package.json` 的 `//` 注释键被当成依赖引用；
 * - **R262**：`check-cli-doc` 数 `.command(` 时未剥注释（当前 0 处，风险已记录）。
 *
 * 而全仓当时有 **16 份各自实现的 `stripComments`**，其中 **4 份是正则版**：
 *
 * ```js
 * text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
 * ```
 *
 * ⚠️ **它只剥「行首」的行注释**（`^\s*\/\/`），**行尾注释(b)` 完全漏剥**：
 *
 * ```js
 * const a = 1;      // 这里提到 .command( 只是说明
 * ```
 * 上面这一行在正则版下 `.command(` 仍存在 ⇒ **计数多 1**。实测（R263）：
 * 同一段样本，正则版得 1、字符机版得 0 —— 前者会让「文档数字与代码不符」这类判据**误报**。
 *
 * ## 本实现的语义（与 `check-agent-event-causation` 的原版一致）
 *
 * - 逐字符扫描，**正确处理字符串字面量**（`'` / `"` / `` ` ``，含 `\` 转义）——
 *   字符串里的 `//` / `/*` **不是**注释；
 * - 剥掉的部分用**等长空格**填充（换行保留）⇒ **行号与列号不变**，
 *   调用方按行/按位置断言时不会错位；
 * - 行注释（`//` 到行尾）与块注释（`/* … *\/`，可跨行）都剥。
 *
 * ## R15 · task-57：**正则字面量**（同一族缺陷的第三次出现）
 *
 * 上面两节解决的是「注释 vs 代码」。第三次踩的是同一族里的**第三种载体**：
 * **正则字面量**。它既不是注释也不是字符串，但它**长得像**两者：
 *
 * ```ts
 * const re = /["'`]/g;              // 字符类里带裸引号
 * const url = /https?:\/\/x/;       // 转义斜杠
 * const re2 = /[/"']/;              // 字符类里的 `/` 不结束正则
 * ```
 *
 * 不认正则时，本文件的状态机在 `/["'`]/` 的第一个 `"` 处误入**字符串态** ⇒
 * 从那行起一路吞到下一个孤立引号（可能几百行之后）⇒ 其间的 `//` 注释**不再被剥**
 * （假红：守卫把注释当代码），其间的代码也被当成字符串（假绿：真代码看不见）。
 * R14 的两处规避正是被这个缺陷逼出来的：时区接线守卫自写了 `maskSource`，
 * i18n 源码守卫则在「注释里的示例」上赌了一把。
 *
 * ### 修法与判定口径
 *
 * `stripComments` 在 `normal` 态遇到 `/` 时，先判**注释**（`//`、`/*`），再判
 * **正则起点**（{@link isRegexStart}），是正则就整体跳过（原文照抄，长度不变）。
 * 判定沿用 R11 在 `check-size-caps.mjs` 验证过的口径（445 判定点对照）：
 * **表达式位置 ⇒ 正则；操作数位置 ⇒ 除号**（`a / b` 是除法，`= /re/` 是正则）。
 *
 * ### R16 · task-61：判定逻辑已抽到 `lib/regex-literal.mjs`（共用件）
 *
 * R11 在 `check-size-caps.mjs`、R15 在本文件各写了一份 `isRegexStart`/`regexEnd`。
 * R16 把两份合并成 `scripts/lib/regex-literal.mjs`（纯函数、零副作用），并让
 * `check-size-caps.mjs` 也 import 它——后者顶层有 `printCoverageBanner()` 副作用，
 * **不能**被 import，所以共享件必须是独立模块，不能从它导出。
 *
 * 本文件只保留 re-export（`isRegexStart` / `regexEnd`）以维持既有 import 面；
 * 实现与**两份旧实现的逐条差异/取舍**见 `regex-literal.mjs` 头注。这样
 * `stripComments`、`stringLiteralRanges`、`stripStringsKeepComments` 与
 * `check-size-caps` 的量法永远同源，不会再出现「一边认正则、一边不认」。
 *
 * ## 用法
 *
 * ```js
 * import { stripComments } from "./lib/strip-comments.mjs";
 * const code = stripComments(readFileSync(file, "utf8"));
 * ```
 */

import { isRegexStart, regexEnd } from "./regex-literal.mjs";

// R16 · task-61：判定实现已抽到 `regex-literal.mjs`；这里 re-export 保持既有 import 面。
export { isRegexStart, regexEnd };

/**
 * 把 `ch` 记进「上一个有意义 token」状态（注释/空白不调用它 ⇒ 不改变状态）。
 *
 * 只给本文件的逐字符扫描器用：它们前进时维护 `prevChar`/`prevWord`，作为
 * `isRegexStart` 的 `context` 传入（比向后扫描更准确，见 regex-literal.mjs 头注）。
 */
function noteCodeToken(state, ch) {
  if (/\s/.test(ch)) return;
  if (/[A-Za-z0-9_$]/.test(ch)) {
    state.prevWord = /[A-Za-z0-9_$]/.test(state.prevChar) ? state.prevWord + ch : ch;
  } else {
    state.prevWord = "";
  }
  state.prevChar = ch;
}

/**
 * 剥掉 JS/TS 源码里的注释，字符串字面量与**正则字面量**原样保留。
 *
 * @param {string} src 源码全文
 * @returns {string} 与输入**等长**（含换行位置）的文本，注释位置变成空格
 */
export function stripComments(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  /** 上一个有意义 token（注释不改变它；字符串/正则结束后是定界符） */
  const state = { prevChar: "", prevWord: "" };
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    // 行注释：`//` 到行尾（**不限行首** —— 这是正则版漏掉的那一半）
    if (ch === "/" && next === "/") {
      while (i < n && src[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
    // 块注释：`/* … */`，跨行时保留换行
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
        out += src[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      out += "  ";
      i += 2;
      continue;
    }
    /**
     * 正则字面量：**整段原样带出**，绝不进入字符串态。
     *
     * 这是 R15 · task-57 的修复点：`/["'`]/` 的字符类里带裸引号，不认正则就会
     * 误入字符串态 ⇒ 其后的注释不再被剥（假红）、其后的代码被当字符串（假绿）。
     * 判「是不是正则」由 {@link isRegexStart} 负责，**除号不进这个分支**。
     */
    if (ch === "/") {
      const end = regexEnd(src, i, state);
      if (end > i) {
        out += src.slice(i, end);
        i = end;
        state.prevChar = "/"; // 正则字面量之后是操作数 ⇒ 除号
        state.prevWord = "";
        continue;
      }
    }
    // 字符串字面量：整段原样带出（内部 `//` / `/*` 不算注释）
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < n) {
        const c = src[i];
        if (c === "\\") {
          out += c + (src[i + 1] ?? "");
          i += 2;
          continue;
        }
        out += c;
        i += 1;
        if (c === quote) break;
      }
      state.prevChar = quote; // 字符串之后是操作数 ⇒ 除号
      state.prevWord = "";
      continue;
    }
    out += ch;
    noteCodeToken(state, ch);
    i += 1;
  }
  return out;
}


/**
 * 扫出源码里**字符串/模板字面量**所占的区间（`[start, end)`，含两侧引号）。
 *
 * ## 为什么需要它（而不是再写一份 `stripStrings`）
 *
 * 有些判据的**目标就在字符串里**——例如 `@Index("name", ["col"])` 的索引名与列名
 * 必须逐字保留，把字符串整体抹空会让判据失明。真正要挡的是另一种形态：
 *
 * ```ts
 * const DOC = '@Index("idx_ghost", ["a"]) 是旧写法';   // 字符串里的「假声明」
 * ```
 *
 * 也就是说：判据的正则**起点**若落在某个字符串区间内，那次命中就是「数据冒充代码」，
 * 应当丢弃；而正则内部捕获的引号字符串照常读取。所以这里只给区间，不替调用方做决定。
 *
 * 边界：`\` 转义按两字符跳过（`"\""` 不会提前闭合）；模板串的 `${…}` 整段算在区间内
 * （模板里的表达式不属于「字符串数据」的语义，但对「起点是否在字符串里」这个判定而言，
 * 把插值算进去是**保守**的：插值里真写了 `@Index(` 也是运行期拼字符串，不是声明）。
 */
export function stringLiteralRanges(src) {
  const ranges = [];
  const n = src.length;
  let i = 0;
  const state = { prevChar: "", prevWord: "" };
  while (i < n) {
    const ch = src[i];
    if (ch === "/" && (src[i + 1] === "/" || src[i + 1] === "*")) {
      // 注释先跳过（注释里的引号不是字符串起点）——与 stripComments 同一套状态机。
      if (src[i + 1] === "/") {
        while (i < n && src[i] !== "\n") i += 1;
      } else {
        i += 2;
        while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
        i += 2;
      }
      continue;
    }
    /**
     * 正则字面量必须先整体跳过（R15 · task-57）。不跳的话 `/["'`]/` 的字符类里
     * 那个裸引号会被当成**字符串起点** ⇒ 区间从那里开始、一路到下一个孤立引号，
     * 中间的真实代码全被算进「字符串数据」⇒ `isInsideString()` 把这些代码里的
     * `@Index(...)` 判成「数据冒充代码」而丢弃（假绿：真声明被漏检）。
     * 正则**本身**不是字符串区间：它里面的引号是正则语法，不是字符串字面量。
     */
    if (ch === "/") {
      const end = regexEnd(src, i, state);
      if (end > i) {
        i = end;
        state.prevChar = "/";
        state.prevWord = "";
        continue;
      }
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      const start = i;
      i += 1;
      while (i < n) {
        const c = src[i];
        if (c === "\\") {
          i += 2;
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      ranges.push([start, i]);
      state.prevChar = quote;
      state.prevWord = "";
      continue;
    }
    noteCodeToken(state, src[i]);
    i += 1;
  }
  return ranges;
}

/** `idx` 是否落在某个字符串字面量区间内（区间由 {@link stringLiteralRanges} 给出）。 */
export function isInsideString(ranges, idx) {
  for (const [start, end] of ranges) {
    if (idx >= start && idx < end) return true;
  }
  return false;
}

/**
 * 抹掉**字符串/模板字面量内部**的 SQL 行注释（`-- …` 到行尾），其余字节原样保留（等长）。
 *
 * ## 为什么需要它（与 Round 2 的 `check-migration-symmetry` 同族）
 *
 * 迁移把 DDL 写在模板串里，而模板串里可以合法地出现 **SQL 注释**：
 *
 * ```ts
 * await q.query(`
 *   -- 历史上这里有过 CREATE INDEX "idx_ghost" ON "t" ("a")
 *   SELECT 1;
 * `);
 * ```
 *
 * 判据若直接对模板内容跑 `CREATE INDEX` 正则，就会把**注释里的历史说明**当成真实
 * DDL 登记进「索引已存在」的集合——一条真正缺失的索引因此**假绿**（死声明通过）。
 * 这正是「把数据/字符串当代码」的镜像形态：这里必须把字符串**当 SQL** 读，于是
 * SQL 自己的注释语法必须被识别。
 *
 * 只处理 `--`：`/* *\/` 在模板串里同样可能，但迁移里没有先例，且块注释跨行会与
 * 「等长替换」互相纠缠（跨行块注释里的换行必须保留）。判据只对 `--` 负责，写在这里
 * 是为了让下一位读者知道边界在哪儿，而不是以为「注释都洗过了」。
 */
export function stripSqlLineComments(src) {
  const ranges = stringLiteralRanges(src);
  let out = "";
  let i = 0;
  const n = src.length;
  let inString = -1; // 当前所在区间的下标（-1 = 不在字符串里）
  let rangeIdx = 0;
  while (i < n) {
    while (rangeIdx < ranges.length && i >= ranges[rangeIdx][1]) rangeIdx += 1;
    inString =
      rangeIdx < ranges.length && i >= ranges[rangeIdx][0] && i < ranges[rangeIdx][1]
        ? rangeIdx
        : -1;
    // 只在字符串内部认 `--`：代码里的 `a--b` 是自减，绝不能当注释。
    if (inString >= 0 && src[i] === "-" && src[i + 1] === "-") {
      while (i < n && src[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
    out += src[i];
    i += 1;
  }
  return out;
}

/**
 * 抹掉**字符串/模板字面量**、保留注释（等长替换，换行保留）。
 *
 * 与 {@link stripComments} 恰好互补：那个保留字符串、抹注释；这个保留注释、抹字符串。
 * 用途是「判定某个记号是不是**注释里**写的」——最典型的是 `mutation-residue-ok:`
 * 这类行内豁免：它必须写在注释里才算数。旧实现在**原始行**上匹配，于是
 *
 * ```ts
 * const note = "mutation-residue-ok: 这是一段普通错误文案";
 * const total = null as number | null;   // ← 真变异体，却被上面那行字符串「豁免」了
 * ```
 *
 * 会**假绿**（实测复现）。抹掉字符串后，字符串里的记号变成空格，豁免不再成立。
 */
export function stripStringsKeepComments(src) {
  const s = String(src ?? "");
  const n = s.length;
  let out = "";
  let i = 0;
  const blank = (ch) => (ch === "\n" ? "\n" : " ");
  const state = { prevChar: "", prevWord: "" };
  while (i < n) {
    const c = s[i];
    if (c === "/" && (s[i + 1] === "/" || s[i + 1] === "*")) {
      // 注释整段原样带出（注释里出现引号不是字符串起点）。
      if (s[i + 1] === "/") {
        while (i < n && s[i] !== "\n") {
          out += s[i];
          i += 1;
        }
      } else {
        out += "/*";
        i += 2;
        while (i < n && !(s[i] === "*" && s[i + 1] === "/")) {
          out += s[i];
          i += 1;
        }
        out += "*/";
        i += 2;
      }
      continue;
    }
    /**
     * 正则字面量：**整段抹空**（R15 · task-57）。
     *
     * 本函数的契约是「输出里**只剩注释**」——判定 `mutation-residue-ok:` 是否写在注释里。
     * 正则字面量是**代码/数据**，不是注释；不抹掉它，正则里恰好出现的同形文本就会被
     * 当成豁免（假绿）。但更重要的是**不能让它开启字符串态**：`/["'`]/` 的裸引号
     * 不认正则就会把其后的真实字符串与注释边界全搞错。所以先整体跳过、抹成空格。
     */
    if (c === "/") {
      const end = regexEnd(s, i, state);
      if (end > i) {
        out += s.slice(i, end).replace(/[^\n]/g, " ");
        i = end;
        state.prevChar = "/";
        state.prevWord = "";
        continue;
      }
    }
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      out += " ";
      i += 1;
      while (i < n) {
        if (s[i] === "\\") {
          out += blank(s[i]) + blank(s[i + 1] ?? "");
          i += 2;
          continue;
        }
        if (s[i] === quote) {
          out += " ";
          i += 1;
          break;
        }
        out += blank(s[i]);
        i += 1;
      }
      state.prevChar = quote;
      state.prevWord = "";
      continue;
    }
    out += c;
    noteCodeToken(state, c);
    i += 1;
  }
  return out;
}
