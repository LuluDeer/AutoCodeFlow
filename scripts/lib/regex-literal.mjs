#!/usr/bin/env node
/**
 * 「`/` 是**正则字面量起点**还是**除号**」的**唯一实现**（R16 · task-61）。
 *
 * ## 为什么要有本文件
 *
 * R11 在 `scripts/check-size-caps.mjs` 里写了第一份 `isRegexStart` / `regexEnd`
 * （用 `git show 3085316d:apps/executor-node/src/routes/execute.ts` 的 **445 判定点**
 * 对照验收）；R15 在 `scripts/lib/strip-comments.mjs` 里为了注释剥离又写了第二份。
 * 两处口径一致、但**没有共享**：同一个「`/` 是正则还是除号」问题有两份独立实现，
 * 迟早漂移。本文件把它们收成一份，两边都 import 这里。
 *
 * 为什么必须是独立模块（不能从 `check-size-caps.mjs` 导出）：该守卫顶层会调用
 * `printCoverageBanner()`（有副作用），**不能被 import**。本模块只导出纯函数，
 * 零副作用、零依赖，任何脚本都可以安全 import。
 *
 * ## 两处旧实现的逐行比对（R16 结论）
 *
 * 语义等价的部分（新实现原样保留）：
 *   · 关键字集合 `REGEX_PRECEDING_KEYWORDS`（13 个：return/typeof/case/in/of/new/
 *     delete/void/do/else/yield/await/throw）；
 *   · 「表达式位置」字符集 `( , = : [ ! & | ? { } ;`；
 *   · `//` / `/*` 开头永远不是正则；`\` 转义、`[...]` 字符类里的 `/` 不结束、
 *     跨行（`\n` / `\r`）⇒ -1；
 *   · `prevSignificantWord` 的「向前取标识符」逻辑。
 *
 * 有差异的部分（**逐个判断**，新实现取更严/更正确的一侧）：
 *
 * ① `regexEnd` 返回值：check-size-caps 旧版返回**闭合 `/` 的下标**；strip-comments
 *    旧版返回**闭合 `/` 之后一位**。两者调用方各自补偿，语义等价。新实现统一为
 *    **end-exclusive**（`/re/` 返回 `r` 之后的下标）：调用方用 `slice(start, end)`
 *    更自然，也避免「end 到底是闭合符还是下一位」这种二次误读。
 *
 * ② 闭合 `/` 后紧跟 `/` 或 `*`：旧 check-size-caps **没有**这个检查；旧
 *    strip-comments 有（返回 -1）。取 strip-comments：`a++ / b; // 注释` 这类
 *    「除号被误判成正则起点」的形态，若按旧版会把 `//` 的第一个 `/` 当闭合符，
 *    从而吞掉 `b;`；新版退回除号才安全。这是**更严**（不轻易进入正则态）。
 *
 * ③ 字符串/模板/正则之后：旧 check-size-caps 的 `isRegexStart` 对
 *    `"` / `'` / `` ` `` / `/` 统一落到 `return true`（会把 `"a" / b` 当正则）；
 *    旧 strip-comments 明确判为**操作数 ⇒ 除号**。取 strip-comments：这是正确语义，
 *    且避免「正则在本该除号的地方开始」后吞掉大段代码。
 *
 * ④ 行注释：旧 check-size-caps 在 `isRegexStart` 里用「本行前面出现过 `//`」判注释，
 *    该判据会把**字符串里的 `//`**（`const u = "http://x"; ... /re/`）误伤成非正则；
 *    旧 strip-comments 在向后扫描时只跳过「整行以 `//` 开头」的注释。新实现保留
 *    后者的整行注释跳过，并额外在入口处拒绝「本行以 `//` 开头时的第二个 `/`」——
 *    旧 check-size-caps 对第二个 `/` 会返回 true（文件/行首注释时），新版返回 false。
 *
 * ⑤ `context` 参数：旧 check-size-caps **没有**；旧 strip-comments 有。新实现保留：
 *    逐字符扫描器自己维护 `prevChar` / `prevWord`（O(1)、不受字符串/正则里的 `//`
 *    干扰），比每次向后扫描可靠；无 context 时才走兜底扫描。
 *
 * 两边都**没有**的边界（不是差异，如实保留并记录）：
 *   · `if (cond) /re/.test(x)`：`)` 之后按操作数处理 ⇒ 判成除号（两版一致；
 *     这是启发式解析器的已知漏判方向）；
 *   · 模板串 `${...}`：两版都把整个模板当字符串，不解析插值里的表达式。
 *
 * ## API 契约
 *
 *   isRegexStart(text, index, context?) -> boolean
 *   regexEnd(text, index, context?) -> number
 *     是正则 ⇒ 返回**闭合 `/` 之后**的下标（end-exclusive）；
 *     不是正则 / 跨行 / 未闭合 ⇒ -1。
 */

/**
 * 正则字面量之前允许出现的**关键字**（它们之后是表达式位置，不是除号）。
 *
 * 与 R11 的 `check-size-caps` 旧实现同集合；两边口径必须一致，否则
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
 * 上一处**有意义的**字符（跳过空白与注释），用于无 context 时的兜底判定。
 *
 * 返回 "" 表示前面什么都没有（文件开头 / 当前行只有注释）。
 *
 * ⚠️ 这是给**独立调用**用的兜底：它只向后看，分不清「`//` 在注释里」与
 * 「`//` 在正则/字符串里」。真正的扫描器应自行维护 `prevChar`/`prevWord` 并作为
 * `context` 传入。兜底仍尽量跳过：块注释 `/* … *\/` 与**整行** `//` 注释。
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
    // 整行都是 `//` 注释（从行首到 i 以 // 开头）⇒ 跳到上一行。只认行首形态，
    // 避免把正则里的 `//` 当注释 —— 那正是 R15 要修的同族缺陷。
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
 * 「前一个有意义 token 是表达式位置还是操作数位置」的唯一判定。
 *
 * @param {string} prevChar 上一个有意义字符（`""` = 文件开头）
 * @param {string} prevWord 上一个有意义词（仅当 prevChar 是标识符字符时有意义）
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
 * 判断 `text[index]` 处的 `/` 是**正则字面量的起点**还是**除号**。
 *
 * 口径：前一个有意义 token 在表达式位置 ⇒ 正则；在操作数位置 ⇒ **除号**。
 * 表达式位置：文件开头、`( , = : [ ! & | ? { } ;` 之后、运算符之后；
 * 操作数位置：标识符/数字/`)`/`]`/字符串/正则之后，除非那个词是
 * {@link REGEX_PRECEDING_KEYWORDS} 之一（`return /re/`）。
 *
 * @param {string} text 源码全文
 * @param {number} index `/` 的下标
 * @param {{prevChar?: string, prevWord?: string}} [context] 扫描器维护的上一个有意义 token
 * @returns {boolean} true = 这是正则字面量的起点
 */
export function isRegexStart(text, index, context) {
  if (typeof text !== "string" || text[index] !== "/") return false;
  const next = text[index + 1];
  // `//` 是注释、`/*` 是块注释 —— 都不是正则
  if (next === "/" || next === "*") return false;
  /**
   * 行注释的**第二个**斜杠：本行从行首到当前 `/` 是 `//`（可含前导空白）⇒ 这是注释，
   * 不是正则。旧 check-size-caps 对文件首行的 `//` 第二个斜杠会判 true；新版拒绝。
   * 只在 lineStart..index 的**代码前缀**上判，避开 `x = /re/` 这类行中的正则。
   */
  const lineStart = text.lastIndexOf("\n", index - 1) + 1;
  const beforeOnLine = text.slice(lineStart, index);
  if (/^\s*\/\//.test(beforeOnLine + "/")) return false;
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
