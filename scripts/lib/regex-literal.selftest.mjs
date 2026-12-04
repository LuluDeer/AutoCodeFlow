#!/usr/bin/env node
/**
 * `scripts/lib/regex-literal.mjs` 的自检 —— **R16 · task-61 的差异用例**。
 *
 * 背景：R11 的 `check-size-caps.mjs` 与 R15 的 `strip-comments.mjs` 曾各有一份
 * `isRegexStart` / `regexEnd`。R16 合并到本模块后，这里把**两份旧实现所有可观察的
 * 差异**都钉成用例，防止合并时悄悄退回其中一侧：
 *
 *   · `regexEnd` 的 end-exclusive 契约（旧 check-size-caps 返回闭合 `/` 下标）；
 *   · 闭合 `/` 后紧跟 `//` / `/*` 必须返回 -1（旧 check-size-caps 没有这个检查）；
 *   · 字符串/模板/正则之后是除号（旧 check-size-caps 会误判成正则）；
 *   · 行注释的第二个 `/` 不是正则（旧 check-size-caps 部分形态返回 true）；
 *   · 整行 `//` 注释之后的正则必须被认出（旧 check-size-caps 向后扫描不跳注释）；
 *   · 字符串里的 `//` 不得误伤同一行后面的正则（旧 check-size-caps 的
 *     `beforeOnLine.indexOf("//")` 会误判）；
 *   · `context` 参数优先于向后扫描（旧 check-size-caps 没有 context）。
 *
 * 用法：`node scripts/lib/regex-literal.selftest.mjs`（exit 0 = 全绿）
 */
import assert from "node:assert/strict";

import { isRegexStart, regexEnd } from "./regex-literal.mjs";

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

/** 找 `needle` 后第一处 `/` 的下标（needle 必须包含该斜杠）。 */
const slashIndex = (src, needle, offset = 0) => src.indexOf(needle, offset) + needle.indexOf("/");

// ── ① 基础口径（两版一致，合并后不许退化）──────────────────────────────────
t("① 基础口径：表达式位置是正则、操作数位置是除号", () => {
  assert.equal(isRegexStart("/re/.test(x);", 0), true, "文件开头必须是表达式位置");
  assert.equal(isRegexStart("x = /re/;", 4), true, "`=` 之后必须是表达式位置");
  assert.equal(isRegexStart("return /re/;", 7), true, "`return` 之后必须是表达式位置");
  assert.equal(isRegexStart("const d = a / b;", 12), false, "标识符之后是除号");
  assert.equal(isRegexStart("const d = arr[0] / 2;", 19), false, "`]` 之后是除号");
  assert.equal(isRegexStart("const d = (a + b) / 2;", 20), false, "`)` 之后是除号");
});

// ── ② 差异：字符串 / 模板 / 正则之后 ─────────────────────────────────────────
t("② [差异] 字符串/模板/正则之后是操作数 ⇒ 除号（旧 check-size-caps 判成正则）", () => {
  for (const src of ['const x = "a" / b;', "const x = 'a' / b;", "const x = `a` / b;", "const x = /a/ / b;"]) {
    const idx = slashIndex(src, " / ", 0);
    assert.equal(isRegexStart(src, idx), false, `误判成正则：${src}`);
    assert.equal(regexEnd(src, idx), -1, `regexEnd 不应吞掉：${src}`);
  }
});

// ── ③ 差异：regexEnd 的 end-exclusive 契约 ──────────────────────────────────
t("③ [差异] regexEnd 返回闭合 `/` **之后**的下标（旧 check-size-caps 返回闭合符本身）", () => {
  const src = "x = /re/;";
  const start = src.indexOf("/re/");
  assert.equal(regexEnd(src, start), start + 4, "`/re/` 必须返回 r 之后的下标（end-exclusive）");
  assert.equal(src.slice(start, regexEnd(src, start)), "/re/", "slice 必须恰好取出完整正则");
});

// ── ④ 差异：闭合 `/` 后紧跟注释起始 ⇒ -1 ────────────────────────────────────
t("④ [差异] 闭合 `/` 后紧跟 `//` / `/*` ⇒ -1（旧 check-size-caps 会把除号吞成正则）", () => {
  const line = "a++ / b; // 注释";
  const lineSlash = slashIndex(line, " / ");
  assert.equal(isRegexStart(line, lineSlash), true, "前置 ++ 的启发式会先判成正则起点（两版同）");
  assert.equal(regexEnd(line, lineSlash), -1, "闭合候选紧跟 // ⇒ 必须退回除号");

  const block = "a++ / b; /* 注释 */";
  assert.equal(regexEnd(block, slashIndex(block, " / ")), -1, "闭合候选紧跟 /* ⇒ 必须退回除号");
});

// ── ⑤ 差异：整行 // 注释之后的正则 ─────────────────────────────────────────
t("⑤ [差异] 上一行是整行 `//` 注释时仍能识别下一行的正则（旧 check-size-caps 看不到 return）", () => {
  const src = "// note\nreturn /re/;";
  const start = src.indexOf("/re/");
  assert.equal(isRegexStart(src, start), true, "向后扫描必须跳过整行注释，看到 return");
  assert.ok(regexEnd(src, start) > start, "regexEnd 必须识别完整正则");
});

// ── ⑥ 差异：字符串里的 // 不误伤同一行后面的正则 ───────────────────────────
t("⑥ [差异] 字符串里的 `//` 不把同一行后面的正则误判成注释（旧 check-size-caps 的 indexOf 会）", () => {
  const src = 'const u = "http://x"; const r = /re/;';
  const start = src.indexOf("/re/");
  assert.equal(isRegexStart(src, start), true, "字符串里的 // 不是注释，后面的 /re/ 仍是正则");
  assert.ok(regexEnd(src, start) > start);
});

// ── ⑦ 差异：行注释的第二个斜杠 ─────────────────────────────────────────────
t("⑦ [差异] 行注释的第二个 `/` 不是正则起点（旧 check-size-caps 在部分形态返回 true）", () => {
  const fileStart = "// foo\nx = 1;";
  assert.equal(isRegexStart(fileStart, 1), false, "文件首行 // 的第二个斜杠");
  const inline = "x = 1; // foo";
  const second = inline.indexOf("//") + 1;
  assert.equal(isRegexStart(inline, second), false, "行尾 // 的第二个斜杠");
  assert.equal(regexEnd(inline, second), -1);
});

// ── ⑧ 差异：context 参数优先于向后扫描 ─────────────────────────────────────
t("⑧ [差异] context 由扫描器维护、优先于向后扫描（旧 check-size-caps 没有 context）", () => {
  // 向后扫描会看到 `x` ⇒ 除号；context 说前一个是 `=` ⇒ 表达式位置。
  assert.equal(isRegexStart("x = /re/;", 4), true);
  assert.equal(isRegexStart("x /re/;", 2, { prevChar: "=", prevWord: "" }), true, "context 应覆盖兜底扫描");
  assert.equal(isRegexStart("return /re/;", 7, { prevChar: ")", prevWord: "" }), false, "context 优先于关键字兜底");
});

// ── ⑨ 正则内部边界（两版一致）──────────────────────────────────────────────
t("⑨ 字符类 `[/\"']` 里的 `/` 不结束正则、`\\/` 转义不结束、跨行返回 -1", () => {
  const classSrc = 'const r = /[/"\']/g;';
  const classStart = classSrc.indexOf("/[/");
  assert.ok(regexEnd(classSrc, classStart) > classStart, "字符类里的 / 不得当闭合符");

  const escaped = "const r = /a\\/b/;";
  const escapedStart = escaped.indexOf("/a\\/");
  assert.equal(regexEnd(escaped, escapedStart), escaped.indexOf("/;") + 1, "转义 \\/ 之后才是闭合符");

  assert.equal(regexEnd("/abc\ndef/", 0), -1, "跨行的「正则」必须返回 -1");
  assert.equal(regexEnd("/unterminated", 0), -1, "未闭合必须返回 -1");
});

// ── ⑩ 与 stripComments 的联动：差异对真实剥离结果的影响 ───────────────────
t("⑩ 除号边界在共享判定下保持（a++ / b 不被吞）", () => {
  const src = "a++ / b; // 注释";
  assert.equal(regexEnd(src, slashIndex(src, " / ")), -1);
});

// ── 汇总 ────────────────────────────────────────────────────────────────────
if (failures.length > 0) {
  console.error(`\n✘ regex-literal 自检失败：${failures.length} 条用例未通过`);
  for (const [name, err] of failures) console.error(`  ✘ ${name}: ${err?.message ?? err}`);
  process.exit(1);
}
console.log(`\n✔ regex-literal 自检通过：${passed} 条用例`);
