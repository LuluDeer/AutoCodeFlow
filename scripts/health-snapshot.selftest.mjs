#!/usr/bin/env node
/**
 * R91：`health-snapshot.mjs` 的**测量正确性**自检（测量工具本身会撒谎的那一类缺陷）。
 *
 * 覆盖三件事：
 * ① `vitestSummary()` 必须能解析**带失败**的摘要行（旧正则只认 `passed` ⇒ 一有失败就 null）；
 * ② `classifyStep()` 必须把 `signal` 非空判成 `killed`，与 `failed` 区分开；
 * ③ 真实被信号杀的进程样本（`node -e process.kill(...)`）确实上报 `signal === "SIGTERM"`。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { classifyStep, localDateString, parseChainSegments, vitestSummary } from "./health-snapshot.mjs";

let passed = 0;
const failures = [];
const t = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ✔ ${name}`);
  } catch (err) {
    failures.push([name, err]);
    console.error(`  ✘ ${name}\n     ${err.message}`);
  }
};

// ① 表驱动：真实样本（取自本仓实测输出）
const SUMMARIES = [
  { name: "失败行（R91 缺陷样本）", out: " Tests  2 failed | 5 passed (7)\n", want: { passed: 5, failed: 2, skipped: 0, total: 7 } },
  { name: "全绿 + skipped（R53 实测样本）", out: " Tests  2390 passed | 1 skipped (2391)\n", want: { passed: 2390, failed: 0, skipped: 1, total: 2391 } },
  { name: "只有 passed", out: " Tests  285 passed (285)\n", want: { passed: 285, failed: 0, skipped: 0, total: 285 } },
  { name: "带 Test Files 行 + 结果行", out: " Test Files  285 passed (285)\n      Tests  2357 passed | 1 skipped (2358)\n", want: { passed: 2357, failed: 0, skipped: 1, total: 2358 } },
  { name: "无 Tests 行 ⇒ null 面（不伪造 0）", out: "no summary here\n", want: { passed: null, failed: null, skipped: null, total: null } },
];
for (const c of SUMMARIES) {
  t(`vitestSummary：${c.name}`, () => {
    assert.deepEqual(vitestSummary(c.out), c.want);
  });
}

// ② 终态分类
t("classifyStep：exit 0 ⇒ ok", () => assert.equal(classifyStep({ code: 0, signal: null }), "ok"));
t("classifyStep：exit 1 且无 signal ⇒ failed", () => assert.equal(classifyStep({ code: 1, signal: null }), "failed"));
t("classifyStep：signal=SIGTERM ⇒ killed（与 failed 不同形）", () =>
  assert.equal(classifyStep({ code: 1, signal: "SIGTERM" }), "killed"));

// ③ 真实被信号杀的进程
t("真实 SIGTERM 子进程 ⇒ signal === 'SIGTERM'（不是 exit 1）", () => {
  const r = spawnSync(process.execPath, ["-e", "process.kill(process.pid, 'SIGTERM')"], { encoding: "utf8" });
  assert.equal(r.signal, "SIGTERM");
  assert.equal(classifyStep({ code: r.status ?? 1, signal: r.signal }), "killed");
});

// R130：**日期必须按本地时区**（不是 UTC）——注入"本地 00:30 / UTC 仍是前一天"的时刻
t("localDateString：本地 00:30（UTC 前一天）⇒ 取本地日期", () => {
  const d = new Date("2026-11-06T16:30:00Z"); // Asia/Shanghai = 2026-11-07 00:30
  assert.equal(localDateString(d, "Asia/Shanghai"), "2026-11-07");
  assert.equal(d.toISOString().slice(0, 10), "2026-11-06"); // 证明"旧实现会差一天"
});
t("localDateString：跨夏令时时区也按本地（America/New_York 冬/夏各取一次）", () => {
  const winter = new Date("2026-01-15T05:30:00Z"); // NY = 00:30 EST（UTC-5）
  const summer = new Date("2026-07-15T04:30:00Z"); // NY = 00:30 EDT（UTC-4）
  assert.equal(localDateString(winter, "America/New_York"), "2026-01-15");
  assert.equal(localDateString(summer, "America/New_York"), "2026-07-15");
});

// R130：**接线判据** —— 基线头部必须真的走 localDateString（不是旧 UTC 写法）。
// 这是源码文本断言（诚实的弱点：它断的是"接线形状"，不是运行结果），但与上一条"函数行为"互补：
// 只改函数不改接线、或只改接线不改函数，都会有一条红。
t("接线：health-snapshot.mjs 的 TODAY 必须来自 localDateString（不是 toISOString）", () => {
  const src = readFileSync(new URL("./health-snapshot.mjs", import.meta.url), "utf8");
  assert.match(src, /const TODAY = localDateString\(\);/, "TODAY 未走 localDateString");
  assert.doesNotMatch(src, /const TODAY = new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/, "TODAY 仍是 UTC 取法");
});

// R317：**python 步的解释器接线** —— 必须走 detectPython（项目 venv 优先），不能退回硬编码 python3。
// 源码文本断言的弱点与 R130 相同（断接线形状，不断运行结果）；运行结果由 --only=executor-python 真跑覆盖。
t("接线：runPython 必须用 detectPython 探测解释器（venv 优先，不硬编码 python3）", () => {
  const src = readFileSync(new URL("./health-snapshot.mjs", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("function runPython()"), src.indexOf("function runChain()"));
  assert.match(body, /const py = detectPython\("apps\/executor-python"\)/, "python 步未接入统一探测");
  assert.doesNotMatch(body, /run\("executor-python 全量", "python3"/, "解释器仍硬编码 python3");
  assert.match(body, /run\("executor-python 全量", py\.python/, "探测结果未传给 run()");
});

// ── R4/task-23：守卫链段数的**度量正确性**（这条度量从 W2 重构起一直在说谎）──────────
// 缺陷现场：`test:guards:chain` 变成指针（`node scripts/run-guards-chain.mjs`）后，
// 旧的 `chain.split("&&")` 恒得 1 ⇒ `docs/health-baseline.json` 的 metrics.segments
// 从 123 掉到 1，md 写成 −122，而链一段都没少。以下四条把「两种形态都对」和
// 「解析不出来必须结构红」钉住 —— 特别是最后一条：**不许静默回退成 1**。
const STEPS_136 = { $comment: ["x"], steps: Array.from({ length: 136 }, (_, i) => `npm run step-${i}`) };

t("parseChainSegments：指针形态 ⇒ 读 guards-chain-steps.json 的 steps.length（136，不是 1）", () => {
  const r = parseChainSegments("node scripts/run-guards-chain.mjs", () => JSON.stringify(STEPS_136));
  assert.equal(r.segments, 136, `指针形态被算成了 ${r.segments}（旧实现恒为 1）`);
  assert.equal(r.form, "pointer");
  assert.equal(r.source, "scripts/guards-chain-steps.json");
  assert.equal(r.error, null);
});

t("parseChainSegments：指针带参数（--from/--only）仍按指针解析", () => {
  const r = parseChainSegments("node scripts/run-guards-chain.mjs --from 3", () => JSON.stringify(STEPS_136));
  assert.equal(r.segments, 136);
  assert.equal(r.form, "pointer");
});

t("parseChainSegments：内联 `&&` 形态 ⇒ 按 && 计数（保留对旧形态/自定义链的兼容）", () => {
  const chain = "node a.mjs && node b.mjs && node c.mjs";
  const r = parseChainSegments(chain, () => {
    throw new Error("内联形态不该去读 steps.json");
  });
  assert.equal(r.segments, 3);
  assert.equal(r.form, "inline");
  assert.equal(r.error, null);
});

t("parseChainSegments：内联形态容忍多余空白/空段", () => {
  const r = parseChainSegments("  node a.mjs  &&  && node b.mjs  ", () => "");
  assert.equal(r.segments, 2);
});

t("parseChainSegments【反证】steps.json 缺失 ⇒ 结构红（error 非空），**不回退成 1**", () => {
  const r = parseChainSegments("node scripts/run-guards-chain.mjs", () => {
    throw new Error("ENOENT: no such file or directory");
  });
  assert.equal(r.segments, null, "解析失败时绝不能给出一个数字 —— 那正是「静默回退成 1」的失败模式");
  assert.ok(r.error, "缺失必须结构红");
  assert.match(r.error, /guards-chain-steps\.json/);
  assert.match(r.error, /不回退/);
});

t("parseChainSegments【反证】steps.json 不可解析 ⇒ 结构红（不是 1）", () => {
  const r = parseChainSegments("node scripts/run-guards-chain.mjs", () => "{ not json");
  assert.equal(r.segments, null);
  assert.match(r.error, /不可解析/);
});

t("parseChainSegments【反证】steps 为空数组/非数组 ⇒ 结构红（链不可能 0 段）", () => {
  for (const bad of [{ steps: [] }, { steps: "nope" }, {}]) {
    const r = parseChainSegments("node scripts/run-guards-chain.mjs", () => JSON.stringify(bad));
    assert.equal(r.segments, null, `steps=${JSON.stringify(bad)} 时不该给出数字`);
    assert.ok(r.error, `steps=${JSON.stringify(bad)} 时必须是结构红`);
  }
});

t("parseChainSegments【反证】链为空/缺失 ⇒ 结构红（「判据没了」不能伪装成「链很短」）", () => {
  for (const bad of ["", "   ", null, undefined]) {
    const r = parseChainSegments(bad, () => "");
    assert.equal(r.segments, null);
    assert.ok(r.error);
  }
});

t("接线：真实 package.json 的 test:guards:chain 与真实 steps.json 必须解析出真实段数（不是 1）", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const r = parseChainSegments(pkg.scripts["test:guards:chain"], (rel) =>
    readFileSync(new URL(`../${rel}`, import.meta.url), "utf8"),
  );
  assert.equal(r.error, null, `真实仓库的链解析失败：${r.error}`);
  const realSteps = JSON.parse(
    readFileSync(new URL("../scripts/guards-chain-steps.json", import.meta.url), "utf8"),
  ).steps.length;
  assert.equal(r.segments, realSteps, "解析结果必须等于 steps.json 的真实段数");
  assert.ok(r.segments > 50, `真实段数 ${r.segments} 明显偏小 —— 度量又退化了`);
});

console.log(`\n自检结果：${passed} 通过，${failures.length} 失败`);
if (failures.length) process.exit(1);
