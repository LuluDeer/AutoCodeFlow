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
 * 判定沿用 R11 已在 `check-size-caps.mjs` 验证过的口径（445 判定点对照）：
 * **表达式位置 ⇒ 正则；操作数位置 ⇒ 除号**（`a / b` 是除法，`= /re/` 是正则）。
 *
 * ### 为什么判定逻辑写在本文件里，而不是新建一个 `lib/regex-literal.mjs`
 *
 * ① `check-size-caps.mjs` **不能被 import**（顶层 `printCoverageBanner()` 有副作用，
 *    任务书也明确禁止）；
 * ② 若新建共享 lib 并让 `check-size-caps.mjs` 也改用，就要动一个 2600 行、有 40+ 条
 *    自检的守卫：它的夹具会按文件名镜像 `scripts/lib/*`（㊲ 只列了 4 份）、
 *    `guard-source-text-contracts.json` 的 GSTC-010 还登记了它的 `reads` 面 ——
 *    为一段 40 行的纯函数改这三处，风险与收益倒挂（它的那份已用 445 对照验证过，
 *    本轮保持原样）；
 * ③ 本文件已经是「注释剥离」这件事的**唯一共用件**，正则字面量是它语义的一部分
 *    （「哪些字节不是注释」），放在这里与各个扫描器**同生共死**：谁改判定，四个导出
 *    一起变，不会出现「stripComments 认正则、stringLiteralRanges 不认」的分裂。
 *
 * 于是这里导出 {@link isRegexStart} / {@link regexEnd}，供 `stripComments`、
 * `stringLiteralRanges`、`stripStringsKeepComments` 直接复用（`stripSqlLineComments`
 * 经 `stringLiteralRanges` 间接复用）。`check-size-caps.mjs` 保留它自己那份。
 * 两处口径一致但**没有**互相 import —— 这是本轮刻意留下的残余风险，已写进交接：
 * 两边若再次分裂，只能靠 `check-size-caps --selftest` 的 ㊳ 与本文件自检各自发现。
 *
 * ## 用法
 *
 * ```js
 * import { stripComments } from "./lib/strip-comments.mjs";
 * const code = stripComments(readFileSync(file, "utf8"));
 * ```
 */

/**
 * 正则字面量之前允许出现的**关键字**（它们之后是表达式位置，不是除号）。
 *
 * 与 `check-size-caps.mjs` 的 `KEYWORDS` 同集合：两边口径必须一致，否则
 * `return /re/` 在一边是正则、在另一边是除号。
 */
const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "typeof",
  "case",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "do",
  "else",
  "yield",
  "await",
  "throw",
]);

/**
 * 上一处**有意义的**字符（跳过空白与注释），用来判断「这个 `/` 是正则还是除号」。
 *
 * 返回 "" 表示前面什么都没有（文件开头）。
 *
 * ⚠️ 这是给**独立调用**（没有扫描上下文）用的兜底：它只向后看，无法区分
 * 「`//` 在注释里」与「`//` 在正则/字符串里」。真正的扫描器（本文件的三个逐字符扫描器）
 * 都自己维护 `prevChar`/`prevWord` 并作为 `context` 传入 {@link isRegexStart}，
 * 不走这条兜底——那条路是 O(1) 且状态准确的。
 */
function prevSignificantChar(text, index) {
  let i = index - 1;
  while (i >= 0) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i -= 1;
      continue;
    }
    // 块注释结尾 `*/` ⇒ 跳到 `/*` 之前
    if (ch === "/" && text[i - 1] === "*") {
      const start = text.lastIndexOf("/*", i - 2);
      if (start >= 0) {
        i = start - 1;
        continue;
      }
    }
    // 整行都是 `//` 注释 ⇒ 跳到上一行（只认「行首到 i 之间以 // 开头」，避免把
    // 正则里的 `//` 当注释 —— 那正是本文件要修的同族缺陷）
    const lineStart = text.lastIndexOf("\n", i - 1) + 1;
    if (/^\s*\/\//.test(text.slice(lineStart, i + 1))) {
      i = lineStart - 1;
      continue;
    }
    return ch;
  }
  return "";
}

/** 上一处有意义的**词**（标识符/关键字），用于 `return /re/` 这类形态。 */
function prevSignificantWord(text, index) {
  let i = index - 1;
  while (i >= 0) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i -= 1;
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let j = i;
      while (j >= 0 && /[A-Za-z0-9_$]/.test(text[j])) j -= 1;
      return text.slice(j + 1, i + 1);
    }
    return "";
  }
  return "";
}

/**
 * 「前一个有意义 token 是表达式位置还是操作数位置」的**唯一判定**。
 *
 * @param {string} prevChar 上一个有意义字符（`""` = 文件开头）
 * @param {string} prevWord 上一个有意义词（仅当 prevChar 是标识符字符时有用）
 * @returns {boolean} true = 表达式位置（`/` 是正则起点）
 */
function isExpressionPosition(prevChar, prevWord) {
  if (prevChar === "") return true; // 文件开头
  if ("(,=:[!&|?{};".includes(prevChar)) return true;
  if (/[A-Za-z0-9_$)\]]/.test(prevChar)) {
    return REGEX_PRECEDING_KEYWORDS.has(prevWord);
  }
  // 字符串/模板串之后是操作数 ⇒ 除号
  if (prevChar === '"' || prevChar === "'" || prevChar === "`") return false;
  // 正则字面量之后也是操作数 ⇒ 除号（`/a/ / 2`）
  if (prevChar === "/") return false;
  return true;
}

/**
 * 把 `ch` 记进「上一个有意义 token」状态（注释/空白不调用它 ⇒ 不改变状态）。
 *
 * 只给本文件四个扫描器用：它们逐字符前进，因此能**准确**维护 `prevChar`/`prevWord`，
 * 不需要 {@link isRegexStart} 的向后扫描兜底（那条路分不清正则里的 `//`）。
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
 * 判断 `text[index]` 处的 `/` 是**正则字面量的起点**还是**除号**。
 *
 * 口径（与 `check-size-caps.mjs` 的 R11 实现一致，那里用 445 判定点做过对照）：
 *   · 前一个有意义 token 在表达式位置 ⇒ 正则；在操作数位置 ⇒ **除号**。
 *   · 表达式位置：文件开头、`( , = : [ ! & | ? { } ;` 之后、运算符之后。
 *   · 操作数位置：标识符/数字/`)`/`]`/字符串/正则之后；除非那个词是
 *     {@link REGEX_PRECEDING_KEYWORDS} 之一（`return /re/`）。
 *
 * ## `context` 参数（本文件四个扫描器必须用）
 *
 * 扫描器本来就逐字符前进，因此可以**准确**维护「上一个有意义 token」：
 * 注释不改变它，字符串/正则结束后把它置成对应的定界符。传进来比从原文
 * 向后扫描可靠得多（向后扫描分不清 `//` 是注释还是正则内容 —— R15 实际踩到）。
 *
 * @param {string} text 源码全文
 * @param {number} index `/` 的下标
 * @param {{prevChar?: string, prevWord?: string}} [context] 扫描器维护的上一个有意义 token
 * @returns {boolean} true = 这是正则字面量的起点
 */
export function isRegexStart(text, index, context) {
  if (text[index] !== "/") return false;
  const next = text[index + 1];
  // `//` 是注释、`/*` 是块注释 —— 都不是正则
  if (next === "/" || next === "*") return false;
  if (context) {
    return isExpressionPosition(context.prevChar ?? "", context.prevWord ?? "");
  }
  return isExpressionPosition(prevSignificantChar(text, index), prevSignificantWord(text, index));
}

/**
 * 若 `text[index]` 处是正则字面量起点 ⇒ 返回它的**结束下标**（闭合 `/` 之后一位）；
 * 不是正则 ⇒ 返回 -1。
 *
 * 正则内部的处理：
 *   · `\` 转义下一个字符（含 `\/`）；
 *   · `[...]` 字符类内，`/` **不是**结束符（`/[/"']/` 合法），`\]` 是转义的 `]`；
 *   · 跨行 ⇒ -1（正则不能跨行）；
 *   · 闭合 `/` 之后**紧跟** `/` 或 `*` ⇒ -1：那只可能是把 `a++ / b; // 注释` 里的
 *     除号误判成了正则起点（否则正则会「以注释开头」结束），此时退回除号才安全。
 */
export function regexEnd(text, index, context) {
  if (!isRegexStart(text, index, context)) return -1;
  let i = index + 1;
  let inClass = false;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      i += 1;
      continue;
    }
    if (ch === "]") {
      inClass = false;
      i += 1;
      continue;
    }
    if (ch === "/" && !inClass) {
      const after = text[i + 1];
      if (after === "/" || after === "*") return -1;
      return i + 1;
    }
    if (ch === "\n" || ch === "\r") return -1; // 跨行 ⇒ 不是正则
    i += 1;
  }
  return -1;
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
