#!/usr/bin/env node
/**
 * `scripts/lib/strip-comments.mjs` 的自检 —— 重点是**正则字面量**（R15 · task-57）。
 *
 * ## 为什么必须单独一个自检脚本
 *
 * 这个 helper 是**全仓唯一的注释剥离实现**，被 4 个守卫/测试共用（`check-index-drift`
 * 的实体与迁移扫描、`check-mutation-residue` 的豁免判定、`apps/admin-web` 的 i18n
 * 源码守卫）。它错了不会有人喊：守卫只是「看到的东西不一样」——可能是把注释当代码
 * （假红），也可能是把代码当字符串（假绿）。
 *
 * 同一族缺陷已经出现**三次**：
 *   · R11 `check-size-caps.mjs` 的 `scrubForDensity` 不认正则 ⇒ 密度静默低估；
 *   · R14 时区接线守卫发现本文件不认正则 ⇒ 接线被误抹成假红（只好自写 `maskSource`）；
 *   · R14 i18n 源码守卫直接用它 ⇒ 同样带着这个风险。
 *
 * 所以这里不只测「函数返回什么」，还测**旧实现会红**（反证）：判据必须能失败，
 * 否则下一次重构把修复撤掉，自检照样全绿。
 *
 * ## 判据面
 *
 *   ① 正则里的 `/` 不被当注释起始；
 *   ② 正则字符类 `[/"']` 里的 `/` 不结束正则；
 *   ③ 转义 `\/` 不打断扫描；
 *   ④ 除号 `a / b` 不被当正则起始，其后的 `//` 才是注释；
 *   ⑤ **反证**：把 `stripComments` 退回旧实现（正则前的版本）⇒ ① 必须红；
 *   ⑥ `stringLiteralRanges` / `isInsideString`：正则里的引号不开字符串区间；
 *   ⑦ `stripStringsKeepComments`：抹字符串、保留注释与正则；
 *   ⑧ `stripSqlLineComments`：`count--` 不被当 SQL 注释；模板串里的 `--` 被剥；
 *   ⑨ 等长性质：输出长度与换行位置与输入一致（调用方按行号断言的前提）。
 *
 * 用法：`node scripts/lib/strip-comments.selftest.mjs`（无参数，exit 0 = 全绿）
 */
import assert from "node:assert/strict";

import {
  isInsideString,
  isRegexStart,
  regexEnd,
  stringLiteralRanges,
  stripComments,
  stripSqlLineComments,
  stripStringsKeepComments,
} from "./strip-comments.mjs";

let passed = 0;
const failures = [];
const t = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ✔ ${name}`);
  } catch (err) {
    failures.push([name, err]);
    console.error(`  ✘ ${name}: ${err?.message ?? err}`);
  }
};

/**
 * **旧实现**（R15 之前）的逐字副本 —— 只用于反证，生产代码绝不调用它。
 *
 * 为什么抄一份而不是 `git show HEAD~:`：自检要能在**任意 checkout**（含已提交修复的
 * 分支、CI 的浅克隆）里跑，`git show` 依赖仓库历史；抄一份是**确定性**的，
 * 而且它一旦被"顺手修好"，反证会立刻红 —— 那正是我们想要的信号。
 */
function stripCommentsLegacy(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "/" && next === "/") {
      while (i < n && src[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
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
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** 行注释标记是否已被抹掉（抹掉 ⇒ 该行只剩空白）。 */
const commentGone = (out, marker) => !out.includes(marker);

// ── ① 正则里的 `/` 不被当注释起始 ────────────────────────────────────────────
// ⚠️ 夹具必须同时含**引号**与**斜杠**：只含斜杠（`/https?:\/\/x/`）时旧实现也能过
// —— 它不认识正则，但恰好也没有引号让它误入字符串态，于是「输出一样」。
// 这就是 R14 两处规避能长期存活的原因：缺陷只在「正则里有引号」时才显形。
const CASE1 = [
  "const re = /[\"'`]|https?:\\/\\/x/; // 注释A",
  "const after = 1; // 注释B",
  "",
].join("\n");

t("① 正则里的 `/` 不被当注释起始（正则原文保留、其后的注释仍被剥）", () => {
  const out = stripComments(CASE1);
  assert.ok(
    out.includes("/[\"'`]|https?:\\/\\/x/"),
    `正则原文被剥掉了：\n${out}`,
  );
  assert.ok(commentGone(out, "注释A"), `正则后的行尾注释没被剥（说明正则被当成了注释起点）：\n${out}`);
  assert.ok(commentGone(out, "注释B"), `下一行的注释没被剥：\n${out}`);
});

// ── ② 字符类里的 `/` 不结束正则 ──────────────────────────────────────────────
const CASE2 = 'const re = /[/"\'`]/g; // 注释C\nconst after = 2;\n';

t("② 字符类 `[/\"'`]` 里的 `/` 不结束正则（其后代码与注释都不被吞）", () => {
  const out = stripComments(CASE2);
  assert.ok(out.includes('const re = /[/"\'`]/g;'), `正则被截断：\n${out}`);
  assert.ok(commentGone(out, "注释C"), `行尾注释没被剥：\n${out}`);
  assert.ok(out.includes("const after = 2;"), `正则后的代码被吞进字符串/注释：\n${out}`);
});

// ── ③ 转义 `\/` ─────────────────────────────────────────────────────────────
t("③ 转义 `\\/`：`/a\\/b/` 整体保留，且不被误判成正则结束", () => {
  const src = "const re = /a\\/b/; // 注释D\nconst after = 3;\n";
  const out = stripComments(src);
  assert.ok(out.includes("/a\\/b/"), `转义斜杠后的正则被截断：\n${out}`);
  assert.ok(commentGone(out, "注释D"), `行尾注释没被剥：\n${out}`);
  assert.ok(out.includes("const after = 3;"), `后续代码被吞：\n${out}`);
});

// ── ④ 除号不被当正则起始 ────────────────────────────────────────────────────
t("④ 除号 `a / b` 不被当正则起始（其后的 `//` 才是注释）", () => {
  const src = "const c = a / b; // 注释E\nconst d = 4;\n";
  const out = stripComments(src);
  assert.ok(out.includes("const c = a / b;"), `除号表达式被改动：\n${out}`);
  assert.ok(commentGone(out, "注释E"), `除号后的行尾注释没被剥（被误当正则吞了）：\n${out}`);
  assert.ok(out.includes("const d = 4;"), `下一行被吞：\n${out}`);
  // 直接对判定函数断言，避免「输出碰巧一样」掩盖判定错误
  const probe = "const c = a / b; // 注释E";
  const divSlash = probe.indexOf(" / ");
  assert.equal(isRegexStart(probe, divSlash + 1), false, "除号被误判成正则起点");
  const commentSlash = probe.indexOf("//");
  assert.equal(isRegexStart(probe, commentSlash), false, "行注释的 `//` 被误判成正则起点");
  assert.equal(isRegexStart("return /re/;", 7), true, "`return` 之后必须是表达式位置 ⇒ 正则");
  assert.equal(isRegexStart("x = /re/;", 4), true, "`=` 之后必须是表达式位置 ⇒ 正则");
});

// ── ⑤ 反证：旧实现必须红 ────────────────────────────────────────────────────
t("⑤ 【反证】把 `stripComments` 退回旧实现 ⇒ ① 必须红（判据能失败）", () => {
  const legacy = stripCommentsLegacy(CASE1);
  const out = stripComments(CASE1);
  // 先证明夹具**确实**能触发缺陷（否则这条反证是假绿）
  assert.notEqual(
    legacy,
    out,
    "旧实现与新实现输出相同 ⇒ 夹具没有触发「不认正则字面量」这个缺陷，⑤ 是假绿",
  );
  /**
   * 旧实现的失效形态：正则里的裸引号让它误入**字符串态**，而它的字符串分支是
   * 「原文照抄」⇒ 正则原文**看着还在**，但从此往后的 `//` 注释**再也不被剥**
   * （注释被当成了字符串内容）。所以判据要盯的是**注释是否消失**，不是正则是否还在。
   * 这正是 R14 时区接线守卫踩到的形态：注释没被剥 ⇒ 注释里的示例被当成接线 ⇒ 假红。
   */
  assert.ok(
    !commentGone(legacy, "注释A"),
    `旧实现竟然剥掉了正则后的注释（夹具失效）：\n${legacy}`,
  );
  assert.ok(
    !commentGone(legacy, "注释B"),
    `旧实现竟然剥掉了下一行的注释（夹具失效）：\n${legacy}`,
  );
  assert.ok(commentGone(out, "注释A") && commentGone(out, "注释B"), "新实现必须把两处注释都剥掉");
});

// ── ⑥ stringLiteralRanges / isInsideString ──────────────────────────────────
t("⑥ 正则里的引号不开字符串区间 ⇒ 代码里的 @Index 不被误判成「数据冒充代码」", () => {
  const src = [
    'const re = /["\']/g;',
    'const s = "real";',
    '// @Index("ghost", ["a"])',
    "",
  ].join("\n");
  const ranges = stringLiteralRanges(src);
  // 只有 `"real"` 一段是字符串；正则与注释都不进区间
  assert.equal(ranges.length, 1, `区间数应为 1（只有 "real"），实得 ${JSON.stringify(ranges)}`);
  const realStart = src.indexOf('"real"');
  assert.deepEqual(ranges[0], [realStart, realStart + 6]);
  const ghost = src.indexOf('@Index("ghost"');
  assert.equal(
    isInsideString(ranges, ghost),
    false,
    "注释里的 @Index 被判成「在字符串里」⇒ 真实声明会被连带丢弃（假绿）",
  );
  const inReal = src.indexOf("real");
  assert.equal(isInsideString(ranges, inReal), true, `"real" 里的位置必须判为在字符串内`);
});

// ── ⑦ stripStringsKeepComments ──────────────────────────────────────────────
t("⑦ `stripStringsKeepComments`：抹字符串与正则、保留注释（正则里的记号不算豁免）", () => {
  const src = 'const re = /["\'`]|mutation-residue-ok:/; // 注释F\nconst s = "mutation-residue-ok: 文案";\n';
  const out = stripStringsKeepComments(src);
  assert.ok(
    !out.includes('const re = /["\'`]'),
    `正则没被抹掉（它不是注释，正则里的记号不能算豁免）：\n${out}`,
  );
  assert.ok(out.includes("// 注释F"), `注释必须保留（本函数的语义）：\n${out}`);
  assert.ok(!out.includes("mutation-residue-ok:"), `字符串/正则里的记号没被抹掉（假绿）：\n${out}`);
  assert.equal(out.length, src.length, "必须等长");
});

// ── ⑧ stripSqlLineComments ──────────────────────────────────────────────────
t("⑧ `stripSqlLineComments`：模板串里的 `--` 被剥、代码里的 `count--` 不被剥", () => {
  const sql = ["await q.query(`", "  -- 历史 DDL: CREATE INDEX idx_ghost", "  SELECT 1;", "`);", ""].join("\n");
  const sqlOut = stripSqlLineComments(sql);
  assert.ok(!sqlOut.includes("idx_ghost"), `模板串里的 SQL 注释没被剥（假绿：历史说明被当成真 DDL）：\n${sqlOut}`);
  assert.ok(sqlOut.includes("SELECT 1;"), `SQL 正文被误删：\n${sqlOut}`);

  const code = "let count = 3;\ncount--;\n";
  const codeOut = stripSqlLineComments(code);
  assert.ok(codeOut.includes("count--;"), `代码里的自减被当成 SQL 注释剥掉了（假红）：\n${codeOut}`);
});

// ── ⑨ 等长性质 ──────────────────────────────────────────────────────────────
t("⑨ 等长：输出与输入长度相同、换行位置相同（调用方按行号断言的前提）", () => {
  const src = [CASE1, CASE2, "/* 块注释", "跨行 */", "const x = 1;", ""].join("\n");
  const out = stripComments(src);
  assert.equal(out.length, src.length, `长度变了：${out.length} ≠ ${src.length}`);
  for (let i = 0; i < src.length; i += 1) {
    if (src[i] === "\n") assert.equal(out[i], "\n", `第 ${i} 字节的换行被移动了`);
  }
});

// ── ⑩ isRegexStart / regexEnd 的边界（防判定被改宽）────────────────────────
t("⑩ `regexEnd`：`//` 与 `/*` 永不作为正则闭合（防把注释吞成正则）", () => {
  const src = "const c = a / b; // 注释G\n";
  const firstSlash = src.indexOf("/");
  assert.equal(regexEnd(src, firstSlash), -1, "除号被当成了正则起点");
  const commentSlash = src.indexOf("//");
  assert.equal(isRegexStart(src, commentSlash), false, "`//` 被当成了正则起点");
  assert.equal(regexEnd(src, commentSlash), -1);
  // 跨行不可能是正则
  assert.equal(regexEnd("/abc\ndef/", 0), -1, "跨行的「正则」必须返回 -1");
});

// ── 汇总 ────────────────────────────────────────────────────────────────────
if (failures.length > 0) {
  console.error(`\n✘ strip-comments 自检失败：${failures.length} 条用例未通过`);
  for (const [name, err] of failures) console.error(`  ✘ ${name}: ${err?.message ?? err}`);
  process.exit(1);
}
console.log(`\n✔ strip-comments 自检通过：${passed} 条用例`);
