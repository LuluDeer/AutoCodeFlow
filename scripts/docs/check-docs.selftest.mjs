#!/usr/bin/env node
// check-docs.mjs 的有齿自检。
//
// 目的：守卫本身不能腐烂。每个用例在临时目录里搭一个**最小仓库**，
// 断言判据在「该红」时真的红、在「该绿」时真的绿。全部用例必须通过，
// 否则 `npm run test:docs` 失败。
//
// 运行：node scripts/docs/check-docs.selftest.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkLinks,
  checkOrphans,
  checkRootHygiene,
  checkBarePaths,
  checkAnchors,
  checkReadmeSync,
  README_SYNC,
  checkAdrStructure,
  checkReleaseNotesSections,
  RELEASE_NOTES_SECTIONS,
  checkDeployOrderDocs,
  checkDocBudget,
  HANDOFF_BUDGET,
  PLAN_CLAIMS_BUDGET,
} from "./check-docs.mjs";
import { expectRequiredFixtures } from "../lib/guard-selftest.mjs";

let passed = 0;
const failures = [];
// 临时目录登记：test() 包装器在用例结束后统一清理（fixture() 只管创建）。
// 此前 36 个用例每个建一个 acf-docs-* 目录且从不删除 —— 多次自检累积后
// /tmp 残留数百目录（2026-11-28 实测 308 个，与本仓 /tmp usrquota 打满
// 事故同型）。登记-清理与 guard-liveness 的 finally 模式同源，只是把
// 「每用例自清」换成「包装器收口」，用例内部断言不用关心目录生命周期。
const tmpDirs = [];

/** 在临时目录搭一个仓库：files = { 相对路径: 内容 } */
function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acf-docs-"));
  tmpDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

function test(name, fn) {
  const before = tmpDirs.length;
  try {
    fn();
    passed++;
    console.log(`  ✔ ${name}`);
  } catch (err) {
    failures.push([name, err]);
    console.log(`  ✘ ${name}\n      ${err.message.split("\n")[0]}`);
  } finally {
    // 本用例创建的临时目录统一回收（失败路径也要清，否则残留随自检次数累积）
    for (const dir of tmpDirs.slice(before)) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    tmpDirs.length = before;
  }
}

/** 裸块用例（R61/R77 系列，非 test() 包装）共用同一份 tmpDirs 登记；
 *  它们的夹具目录在文件末尾「汇总」处统一兜底回收（selftest 退出即清）。 */

console.log("check-docs 自检：");

// ── 判据 ①：死链 ─────────────────────────────────────────────────────────
test("死链：指向不存在的文件 → 报错", () => {
  const dir = fixture({
    "docs/README.md": "# x\n\n[a](missing.md)\n",
  });
  const errors = checkLinks(dir);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /missing\.md/);
});

test("死链：相对路径存在 → 通过", () => {
  const dir = fixture({
    "docs/README.md": "# x\n\n[a](guide.md)\n",
    "docs/guide.md": "# g\n",
  });
  assert.deepEqual(checkLinks(dir), []);
});

test("死链：无扩展名约定补 .md → 通过", () => {
  const dir = fixture({
    "docs/README.md": "# x\n\n[a](guide)\n",
    "docs/guide.md": "# g\n",
  });
  assert.deepEqual(checkLinks(dir), []);
});

test("死链：目录下有 README.md → 通过", () => {
  const dir = fixture({
    "docs/README.md": "# x\n\n[a](atlas/)\n",
    "docs/atlas/README.md": "# a\n",
  });
  assert.deepEqual(checkLinks(dir), []);
});

test("死链：目录下既无 README 也无 index → 报错", () => {
  const dir = fixture({
    "docs/README.md": "# x\n\n[a](atlas/)\n",
    "docs/atlas/page.md": "# p\n",
  });
  assert.equal(checkLinks(dir).length, 1);
});

test("死链：外链与纯锚点不参与检查", () => {
  const dir = fixture({
    "docs/README.md": "# x\n\n[a](https://example.com/x.md) [b](#section)\n",
  });
  assert.deepEqual(checkLinks(dir), []);
});

test("死链：锚点后缀不影响解析", () => {
  const dir = fixture({
    "docs/README.md": "# x\n\n[a](guide.md#part)\n",
    "docs/guide.md": "# g\n",
  });
  assert.deepEqual(checkLinks(dir), []);
});

test("死链：围栏代码块里的链接不检查（代码块不渲染 Markdown）", () => {
  const BACKTICK3 = String.fromCharCode(96).repeat(3);
  const dir = fixture({
    "docs/README.md":
      "# x\n\n" +
      BACKTICK3 +
      "\n$ grep CHANGELOG\npkg/CHANGELOG.md:3:## [1.9.0](…compare/v1.8.0...v1.9.0) (2026-10-07)\n" +
      BACKTICK3 +
      "\n",
  });
  // 假红会让守卫逼作者篡改审计证据原文——这是本轮实测踩到的形态（sdk-dx.md）。
  assert.deepEqual(checkLinks(dir), []);
});

test("死链：代码块结束后的正文链接仍然检查（不能整篇跳过）", () => {
  const BACKTICK3 = String.fromCharCode(96).repeat(3);
  const dir = fixture({
    "docs/README.md":
      "# x\n\n" +
      BACKTICK3 +
      "\n[ok](…compare/v1.9.0...v1.10.0)\n" +
      BACKTICK3 +
      "\n\n[bad](missing.md)\n",
  });
  const errors = checkLinks(dir);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /missing\.md/);
});

// ── 判据 ②：孤儿 ─────────────────────────────────────────────────────────
test("孤儿：从入口走不到的 docs 文档 → 报错", () => {
  const dir = fixture({
    "docs/README.md": "# x\n",
    "README.md": "# root\n",
    "docs/orphan.md": "# o\n",
  });
  const orphans = checkOrphans(dir);
  assert.deepEqual(orphans, ["docs/orphan.md"]);
});

test("孤儿：入口链到的文档不算孤儿（含多跳）", () => {
  const dir = fixture({
    "docs/README.md": "# x\n\n[a](a.md)\n",
    "README.md": "# root\n",
    "docs/a.md": "# a\n\n[b](b.md)\n",
    "docs/b.md": "# b\n",
  });
  assert.deepEqual(checkOrphans(dir), []);
});

test("孤儿：docs/archive/ 豁免", () => {
  const dir = fixture({
    "docs/README.md": "# x\n",
    "README.md": "# root\n",
    "docs/archive/old.md": "# old\n",
  });
  assert.deepEqual(checkOrphans(dir), []);
});

// ── 判据 ③：根目录洁癖 ───────────────────────────────────────────────────
test("根目录：白名单外的 md → 报错", () => {
  const dir = fixture({
    "README.md": "# x\n",
    "FINAL-SUMMARY.md": "# y\n",
  });
  const errors = checkRootHygiene(dir);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /FINAL-SUMMARY\.md/);
});

test("根目录：白名单内的 md → 通过", () => {
  const dir = fixture({
    "README.md": "# x\n",
    "CHANGELOG.md": "# c\n",
    "CONTRIBUTING.md": "# c\n",
    "SECURITY.md": "# s\n",
  });
  assert.deepEqual(checkRootHygiene(dir), []);
});

test("根目录：README.en.md / README.zh.md 是构建产物，放行", () => {
  const dir = fixture({
    "README.md": "# x\n",
    "README.en.md": "# en\n",
    "README.zh.md": "# zh\n",
  });
  assert.deepEqual(checkRootHygiene(dir), []);
});

test("根目录：子目录里的 md 不受洁癖检查影响", () => {
  const dir = fixture({
    "README.md": "# x\n",
    "docs/FINAL-SUMMARY.md": "# y\n",
  });
  assert.deepEqual(checkRootHygiene(dir), []);
});

// ── 判据 ④：正文裸路径指针 ───────────────────────────────────────────────
// 这一组的每条反例都对应一次真实误报/漏报：省略号与花括号简写是作者主动的
// 写法约定（强行展开只会让作者放弃写指针），文档内相对路径若按仓库根解析会
// 把 apps/admin-web 的 scripts/lhci-serve.cjs 判成死指针。
const BACKTICK = String.fromCharCode(96);
const code = (s) => BACKTICK + s + BACKTICK;
const fence = (s) => BACKTICK + BACKTICK + BACKTICK + "\n" + s + "\n" + BACKTICK + BACKTICK + BACKTICK;

test("裸路径：行内路径指向不存在的文件 → 报错", () => {
  const dir = fixture({
    "docs/README.md": "# x\n\n见 " + code("scripts/gone.mjs") + "\n",
  });
  const errors = checkBarePaths(dir);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /scripts\/gone\.mjs/);
});

test("裸路径：行内路径存在 → 通过", () => {
  const dir = fixture({
    "docs/README.md": "# x\n\n见 " + code("scripts/here.mjs") + "\n",
    "scripts/here.mjs": "// x\n",
  });
  assert.deepEqual(checkBarePaths(dir), []);
});

test("裸路径：文档内相对路径（按文档目录解析）→ 通过", () => {
  const dir = fixture({
    "apps/web/notes.md": "见 " + code("scripts/serve.cjs") + "\n",
    "apps/web/scripts/serve.cjs": "// x\n",
  });
  assert.deepEqual(checkBarePaths(dir), []);
});

test("裸路径：围栏代码块里的路径不检查", () => {
  const dir = fixture({
    "docs/README.md": "# x\n\n" + fence("node " + code("scripts/not-real.mjs")) + "\n",
  });
  assert.deepEqual(checkBarePaths(dir), []);
});

test("裸路径：花括号简写与省略号豁免", () => {
  const dir = fixture({
    "docs/README.md":
      "# x\n\n" +
      code("apps/executor-node/src/{callback,config}.ts") +
      " 与 " +
      code("docs/atlas/…/audit.md") +
      " 与 " +
      code("apps/admin-api/.../x.spec.ts") +
      "\n",
  });
  assert.deepEqual(checkBarePaths(dir), []);
});

test("裸路径：docs/archive/ 源文件整体豁免（历史快照不改写）", () => {
  const dir = fixture({
    "docs/archive/old.md": "见 " + code("scripts/deleted-long-ago.mjs") + "\n",
  });
  assert.deepEqual(checkBarePaths(dir), []);
});

test("裸路径：普通行内代码（非仓库路径）不误报", () => {
  const dir = fixture({
    "docs/README.md": "# x\n\n" + code("npm run test:api") + " " + code("ConfigService") + "\n",
  });
  assert.deepEqual(checkBarePaths(dir), []);
});

// ── 扫描面：artifacts/ 是 .gitignore 里的本地草稿，不参与判据（R2-3a-2）──────
//
// 这两条是**一组**，缺一条都不算有牙：
//   · 正例（豁免真的生效）：同样的坏指针放在 artifacts/ 下 ⇒ 不红；
//   · 反例（豁免没把判据整体弄哑）：一模一样的坏指针放在 docs/ 下 ⇒ 必须红。
// 只写正例会得到一个「把扫描面砍光也能过」的假绿守卫——那正是本次要修的问题的镜像。
test("裸路径：artifacts/ 下的坏指针不报（gitignored 草稿不在仓库里）", () => {
  const dir = fixture({
    "artifacts/rounds/report.md":
      "# 轮次报告\n\n见 " + code("packages/modules/order/src/services/order-service.ts") + "\n",
  });
  assert.deepEqual(checkBarePaths(dir), []);
});

test("裸路径：同一坏指针放在 docs/ 下仍必须报（证明豁免没弄哑判据）", () => {
  const bad = code("packages/modules/order/src/services/order-service.ts");
  const skipped = fixture({ "artifacts/rounds/report.md": "# r\n\n见 " + bad + "\n" });
  const scanned = fixture({ "docs/guide.md": "# g\n\n见 " + bad + "\n" });
  assert.deepEqual(checkBarePaths(skipped), []);
  const errors = checkBarePaths(scanned);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /docs\/guide\.md/);
  assert.match(errors[0], /order-service\.ts/);
});

// ── 判据 ⑥：文件:行号 锚点（DOCS-02 / DOCS-07）─────────────────────────────
// 正例控制组 + 两类反例（文件不存在 / 行号超界）+ 歧义 basename 不猜。
test("锚点：全路径 + 行号在文件范围内 → 通过", () => {
  const dir = fixture({
    "docs/guide.md": "# g\n\n见 " + code("apps/admin-api/src/x.ts:2") + "\n",
    "apps/admin-api/src/x.ts": "// 1\n// 2\n// 3\n",
  });
  assert.deepEqual(checkAnchors(dir), []);
});

test("锚点：裸文件名 basename 唯一命中 → 通过", () => {
  const dir = fixture({
    "docs/guide.md": "# g\n\n见 " + code("y.service.ts:2") + "\n",
    "apps/admin-api/src/modules/task/y.service.ts": "// 1\n// 2\n",
  });
  assert.deepEqual(checkAnchors(dir), []);
});

test("锚点：剥掉行号后缀后文件不存在 → 报错", () => {
  const dir = fixture({
    "docs/guide.md": "# g\n\n见 " + code("apps/admin-api/src/gone.ts:123") + "\n",
  });
  const errors = checkAnchors(dir);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /gone\.ts:123/);
  assert.match(errors[0], /不存在/);
});

test("锚点：行号超出文件总行数 → 报错", () => {
  const dir = fixture({
    "docs/guide.md": "# g\n\n见 " + code("apps/admin-api/src/x.ts:999") + "\n",
    "apps/admin-api/src/x.ts": "// 1\n// 2\n",
  });
  const errors = checkAnchors(dir);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /999 超出文件 2 行/);
});

test("锚点：区间右端点超出行数 → 报错（en-dash / 半角连字符都认）", () => {
  const dir = fixture({
    "docs/guide.md":
      "# g\n\n" + code("apps/admin-api/src/x.ts:1-50") + " 与 " + code("apps/admin-api/src/y.ts:1–9") + "\n",
    "apps/admin-api/src/x.ts": "// 1\n// 2\n",
    "apps/admin-api/src/y.ts": "// 1\n// 2\n",
  });
  const errors = checkAnchors(dir);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /1-50/);
  assert.match(errors[1], /1–9/);
});

test("锚点：basename 歧义 → 不猜、不红", () => {
  const dir = fixture({
    "docs/guide.md": "# g\n\n见 " + code("shared.ts:1") + "\n",
    "apps/a/shared.ts": "// 1\n",
    "apps/b/shared.ts": "// 1\n",
  });
  assert.deepEqual(checkAnchors(dir), []);
});

test("锚点：围栏代码块里的锚点不检查；archive 整篇豁免", () => {
  const dir = fixture({
    "docs/guide.md": "# g\n\n" + fence("see " + code("apps/x/gone.ts:1")) + "\n",
    "docs/archive/old.md": "见 " + code("apps/x/gone.ts:1") + "\n",
  });
  assert.deepEqual(checkAnchors(dir), []);
});

// 死链判据共用同一份 listMarkdown（同一张 SKIP_DIR），故一并钉住：
// artifacts/ 里的 Markdown 链接同样不该产生死链红。
test("死链：artifacts/ 下的坏 Markdown 链接不报（与裸路径同源豁免）", () => {
  const dir = fixture({
    "artifacts/rounds/report.md": "# r\n\n[证据](other-repo/path.ts)\n",
  });
  assert.deepEqual(checkLinks(dir), []);
});

// ── 判据 ⑤：README 三语切片一致性 ─────────────────────────────────────────
// fixture 的「期望产物」**手写**（不复用实现里的 `expectedReadmeProduct`）：
// 用被测代码造期望值，等于让实现自己给自己出题——切片边界错了也照样绿。
const README_MD =
  [
    "# T",
    "",
    '<a name="english"></a>',
    "",
    "# T (EN)",
    "",
    '<a name="chinese"></a>',
    "",
    "# T（中文）",
  ].join("\n") + "\n";
const FOOTER_EN = "📖 **[查看中文版](README.md#chinese) | View Chinese Version**";
const FOOTER_ZH = "📖 **[View English Version](README.md#english) | 查看英文版**";
// en 切片含 chinese 锚点**之前**那个空行（awk 会 print 它），所以 `---` 前是两个空行。
const README_EN_OK =
  ['<a name="english"></a>', "", "# T (EN)", "", "", "---", "", FOOTER_EN].join("\n") + "\n";
const README_ZH_OK =
  ['<a name="chinese"></a>', "", "# T（中文）", "", "---", "", FOOTER_ZH].join("\n") + "\n";

const readmeFixture = (overrides = {}) =>
  fixture({
    "README.md": README_MD,
    "README.en.md": README_EN_OK,
    "README.zh.md": README_ZH_OK,
    ...overrides,
  });

test("三语切片：产物与 README.md 切片 + 尾注一致 → 通过（正例控制组）", () => {
  assert.deepEqual(checkReadmeSync(readmeFixture()), []);
});

test("三语切片：产物多一行（手改/上一次生成的残留）→ 报错", () => {
  const dir = readmeFixture({ "README.en.md": README_EN_OK + "手改的一行\n" });
  const errors = checkReadmeSync(dir);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /README\.en\.md/);
  assert.match(errors[0], /第 \d+ 行起不同/);
});

test("三语切片：产物少一行 → 报错", () => {
  const dir = readmeFixture({ "README.en.md": README_EN_OK.replace("# T (EN)\n", "") });
  const errors = checkReadmeSync(dir);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /README\.en\.md/);
});

test("三语切片：改了 README.md 忘了重跑生成（产物停在旧内容）→ 报错", () => {
  const dir = readmeFixture({
    "README.md": README_MD.replace("# T (EN)", "# T (EN)\n\n新增的一段英文说明"),
  });
  const errors = checkReadmeSync(dir);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /README\.en\.md/);
  assert.match(errors[0], /重跑 readme-sync/);
});

test("三语切片：产物缺失 → 报错（不是「没有文件要检查」）", () => {
  const dir = readmeFixture();
  fs.rmSync(path.join(dir, "README.zh.md"));
  const errors = checkReadmeSync(dir);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /README\.zh\.md 缺失/);
});

test("三语切片：手改产物尾注（链接被改）→ 报错", () => {
  const dir = readmeFixture({
    "README.zh.md": README_ZH_OK.replace("README.md#english", "README.en.md"),
  });
  const errors = checkReadmeSync(dir);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /README\.zh\.md/);
});

test("三语切片：README.md 里缺切片起点 → 报错（awk 会产出空文件）", () => {
  const dir = readmeFixture({
    "README.md": "# T\n\n没有英文/中文锚点的 README\n",
  });
  const errors = checkReadmeSync(dir);
  assert.equal(errors.length, README_SYNC.targets.length);
  assert.match(errors[0], /找不到切片起点/);
});

// ── CLI 黑盒：失败必须**以失败收尾** ─────────────────────────────────────
//
// 为什么这三条放在函数级用例之后：前面 33 条都只断言「errors 数组对不对」，
// 而真正害人的失效模式在**报告面**，不在判据面。
//
// 2026-11-05（R02）实测：`npm run test:guards:repo` 是 85 段 `&&` 链，第一段
// `test:docs` 因孤儿文档失败时整链正确中断（exit=1），但**可见的最后 4 行是 ✔**
// ——旧 main() 按 CHECKS 声明顺序逐条打印，失败的「孤儿文档」排第 2，后面 3 条
// 通过的判据继续打 ✔，且没有终态摘要行。人/agent 读尾部 → 判绿。
// 判据：① 失败时最后一行必须是 ✘ 终态摘要；② ✘ 之后不许再出现 ✔；
// ③ 全绿时最后一行必须是 ✔ 终态摘要（正例控制组，防止「永远打 ✘」也能骗过 ①②）。

const CLI = fileURLToPath(new URL("./check-docs.mjs", import.meta.url));

function runCli(argv) {
  const r = spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf8" });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

test("CLI：有孤儿文档 → exit 1，且**最后一行是 ✘ 终态**（链断不许以 ✔ 收尾）", () => {
  const dir = fixture({
    "docs/README.md": "# 入口\n\n没有任何链接\n",
    "docs/orphan.md": "# 走不到\n",
  });
  const { code, out } = runCli([`--root=${dir}`, "--only=links,orphans,root-hygiene"]);
  const lines = out.trimEnd().split("\n").filter((l) => l.trim());
  assert.equal(code, 1, "失败必须 exit 1（真实退出码，不看输出措辞）");
  assert.match(
    lines.at(-1),
    /^✘ 判据失败：1\/3 项/,
    `最后一行必须是失败终态摘要，实际是：${JSON.stringify(lines.at(-1))}`,
  );
});

test("CLI：✘ 之后不再出现 ✔（旧实现正是这样把失败埋掉）", () => {
  const dir = fixture({
    "docs/README.md": "# 入口\n\n没有任何链接\n",
    "docs/orphan.md": "# 走不到\n",
  });
  const { out } = runCli([`--root=${dir}`, "--only=links,orphans,root-hygiene"]);
  const lines = out.trimEnd().split("\n").filter((l) => l.trim());
  const firstFail = lines.findIndex((l) => l.startsWith("✘"));
  assert.ok(firstFail >= 0, "该红的树必须出现 ✘");
  const greenAfterRed = lines.slice(firstFail).filter((l) => l.startsWith("✔"));
  assert.deepEqual(greenAfterRed, [], `✘ 之后仍然打 ✔：${JSON.stringify(greenAfterRed)}`);
});

test("CLI：全绿 → exit 0，且最后一行是 ✔ 终态（正例控制组）", () => {
  const dir = fixture({
    "docs/README.md": "# 入口\n\n[a](a.md)\n",
    "docs/a.md": "# a\n\n[回来](README.md)\n",
  });
  const { code, out } = runCli([`--root=${dir}`, "--only=links,orphans,root-hygiene"]);
  const lines = out.trimEnd().split("\n").filter((l) => l.trim());
  assert.equal(code, 0);
  assert.match(lines.at(-1), /^✔ 判据全过：3\/3 项/);
});

test("CLI：坏锚点 → exit 1 且点名 文件:行（DOCS-02 反证）", () => {
  const dir = fixture({
    "docs/README.md": "# 入口\n\n见 " + code("apps/admin-api/src/gone.ts:123") + "\n",
  });
  const { code: exitCode, out } = runCli([`--root=${dir}`, "--only=anchors"]);
  assert.equal(exitCode, 1, "坏锚点却 exit 0 —— 假绿没关掉");
  assert.match(out, /gone\.ts:123/);
  assert.match(out, /^✘ 判据失败：1\/1 项/m);
});

// ── R61：ADR 结构判据（R60/A 新加）的两条反例 + 必需项绑定 ────────────────
//
// 为什么必须有反例：R49/R58 两次事故都是"守卫有正例没反例/夹具没同步" ⇒ 链内红而单独绿。
// 这里用 `expectRequiredFixtures()` 把「夹具必须覆盖每条必需项」也变成断言（R59 的助手首次用于 check-docs）。
const ADR_OK = `# ADR-099 · 示例

状态：Proposed

## 1. 动机
见 \`apps/admin-api/src/x.ts:10\` 与 \`apps/admin-api/src/y.ts:20\` 与 \`apps/admin-api/src/z.ts:30\`。

## 2. 方案
方案正文。

## 3. 影响面
影响面正文。

## 4. 回滚
回滚正文。

## 5. 分步计划
分步正文。

## 6. 明确不做
明确不做正文。
`;
// 索引带第三列「状态」，与 ADR_OK 的 `状态：Proposed` 同口径（正例控制组）。
const ADR_README_OK =
  "| ADR | 标题 | 状态 |\n|---|---|---|\n| [ADR-099](adr-099-demo.md) | 示例 | Proposed |\n";

/** 必需项（与 check-docs 的 REQUIRED_SECTIONS 同源）—— 夹具必须逐条覆盖。 */
const ADR_REQUIRED_SECTIONS = ["动机", "方案", "影响面", "回滚", "分步计划", "明确不做"];

{
  const name = "R61·ADR 结构判据：夹具覆盖全部六个必需小节（expectRequiredFixtures 绑定）";
  try {
    const miss = expectRequiredFixtures(
      ADR_REQUIRED_SECTIONS.map((k) => ({ id: k, re: new RegExp(`##[^\\n]*${k}`) })),
      ADR_OK,
    );
    assert.deepEqual(miss, [], `夹具未覆盖：${miss.join("；")}`);
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

{
  const name = "R61·ADR 结构判据反例①：删「回滚」小节 ⇒ 必须红且点名";
  try {
    const dir = fixture({
      "docs/adr/README.md": ADR_README_OK,
      "docs/adr/adr-099-demo.md": ADR_OK.replace("## 4. 回滚\n回滚正文。\n", ""),
    });
    const errors = checkAdrStructure(dir);
    assert.equal(errors.length > 0, true, "删小节后仍然绿 ⇒ 判据没牙");
    assert.match(errors.join("\n"), /回滚/, "报错没有点名缺失小节");
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

{
  const name = "R61·ADR 结构判据反例②：删 README 索引行 ⇒ 必须红且点名";
  try {
    const dir = fixture({
      "docs/adr/README.md": "| [ADR-098](adr-098-other.md) | 别的 |\n",
      "docs/adr/adr-099-demo.md": ADR_OK,
    });
    const errors = checkAdrStructure(dir);
    assert.equal(errors.length > 0, true, "删索引行后仍然绿 ⇒ 判据没牙");
    assert.match(errors.join("\n"), /索引行出现 0 次|README/, "报错没有点名索引");
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

// 值一致性：走**真子进程 + --root 夹具**，不止测 errors 数组（报告面/退出码也得对）。
// 正文 Accepted + 索引 Proposed 曾实测假绿（只查状态行存在、只数索引行次数），这里钉死。
{
  const name = "ADR 状态值一致性反例：正文 Accepted + 索引 Proposed ⇒ exit 1 且点名两值";
  try {
    const dir = fixture({
      "docs/adr/README.md": ADR_README_OK,
      "docs/adr/adr-099-demo.md": ADR_OK.replace("状态：Proposed", "状态：Accepted（夹具）"),
    });
    const { code, out } = runCli([`--root=${dir}`, "--only=adr-structure"]);
    assert.equal(code, 1, "值不一致却 exit 0 —— 假绿没关掉");
    assert.match(out, /Accepted/, "报错没有点名正文值 Accepted");
    assert.match(out, /Proposed/, "报错没有点名索引值 Proposed");
    assert.match(out, /adr-099-demo\.md:\d+/, "报错没有给出正文 文件:行");
    assert.match(out, /docs\/adr\/README\.md:\d+/, "报错没有给出索引 文件:行");
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

{
  const name = "ADR 状态值一致性正例控制组：正文/索引都 Proposed ⇒ exit 0";
  try {
    const dir = fixture({
      "docs/adr/README.md": ADR_README_OK,
      "docs/adr/adr-099-demo.md": ADR_OK,
    });
    const { code, out } = runCli([`--root=${dir}`, "--only=adr-structure"]);
    const lines = out.trimEnd().split("\n").filter((l) => l.trim());
    assert.equal(code, 0, `一致夹具不该红：${out}`);
    assert.match(lines.at(-1), /^✔ 判据全过：1\/1 项/);
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

// ── R77-B：发版公告五节判据（三条反例 + 夹具绑定）────────────────────────
{
  const name = "R77-B：发版公告夹具覆盖五节关键词（expectRequiredFixtures 绑定）";
  try {
    const doc = RELEASE_NOTES_SECTIONS.map((k) => `## ${k}\n内容\n`).join("\n");
    const miss = expectRequiredFixtures(
      RELEASE_NOTES_SECTIONS.map((k) => ({ id: k, re: new RegExp(`^##\\s.*${k}`, "m") })),
      doc,
    );
    assert.deepEqual(miss, [], `夹具未覆盖：${miss.join("；")}`);
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

{
  const name = "R77-B 反例①：白名单文档删一节 ⇒ 红且点名缺哪节";
  try {
    const dir = fixture({
      "docs/RELEASE-NOTES-demo.md": "## 一句话影响面\n## 谁会被打断\n## 升级步骤\n## 自检清单\n",
    });
    const errors = checkReleaseNotesSections(dir);
    assert.equal(errors.length > 0, true, "删「回滚」后仍然绿 ⇒ 判据没牙");
    assert.match(errors.join("\n"), /回滚/, "报错没有点名缺失小节");
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

{
  const name = "R77-B 反例②：**非白名单**文档缺同样小节 ⇒ 不红（防误伤）";
  try {
    const dir = fixture({ "docs/SOME-OTHER-DOC.md": "## 随便写\n正文\n" });
    const errors = checkReleaseNotesSections(dir);
    assert.deepEqual(errors.filter((e) => e.includes("SOME-OTHER-DOC")), []);
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

{
  const name = "R77-B 反例③：围栏代码块里的假标题不算数 ⇒ 仍红";
  try {
    const dir = fixture({
      "docs/RELEASE-NOTES-demo.md":
        "## 一句话影响面\n## 谁会被打断\n## 升级步骤\n## 回滚\n```\n## 自检清单\n```\n",
    });
    const errors = checkReleaseNotesSections(dir);
    assert.equal(errors.length > 0, true, "围栏里的假标题被当真 ⇒ 判据有洞");
    assert.match(errors.join("\n"), /自检清单/);
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

// ── DOC-DEPLOY-ORDER：部署顺序判据 ──────────────────────────────────────
{
  const name = "部署顺序正例：两处文档均迁移先行 ⇒ 绿";
  try {
    const dir = fixture({
      "docs/deployment.md":
        "### 第 3 步：执行数据库迁移\n```bash\ndocker compose run --rm -T admin-api npm run migration:run:prod\n```\n" +
        "### 第 4 步：启动所有服务\n```bash\ndocker compose up -d\n```\n",
      "docs/operations.md":
        "### 标准升级步骤\n> 约束\n```bash\ndocker compose run --rm -T admin-api npm run migration:run:prod\n" +
        "docker compose up -d --build admin-api\n```\n" +
        "### 升级后验证\nx\n" +
        "### 升级步骤（低峰期执行，预计 10~30 分钟）\n> 约束\n```bash\n" +
        "docker compose run --rm -T admin-api npm run migration:run:prod\n" +
        "docker compose up -d --build admin-api\n```\n" +
        "### 回滚\ny\n",
    });
    assert.deepEqual(checkDeployOrderDocs(dir), []);
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

{
  const name = "部署顺序反例①：deployment.md 先起服务后迁移 ⇒ 红";
  try {
    const dir = fixture({
      "docs/deployment.md":
        "### 第 3 步：启动所有服务\n```bash\ndocker compose up -d\n```\n" +
        "### 第 4 步：执行数据库迁移\n```bash\ndocker compose exec admin-api npm run migration:run:prod\n```\n",
    });
    const errors = checkDeployOrderDocs(dir);
    assert.equal(errors.some((e) => e.includes("deployment.md") && e.includes("42703")), true);
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

{
  const name = "部署顺序反例②：operations.md 两个 runbook 反序 ⇒ 两处各红一次";
  try {
    const bad = (heading) =>
      `${heading}\n\`\`\`bash\ndocker compose up -d --build admin-api\n` +
      `docker compose exec admin-api npm run migration:run:prod\n\`\`\`\n`;
    const dir = fixture({
      "docs/deployment.md": "### 第 3 步：执行数据库迁移\n### 第 4 步：启动所有服务\n",
      "docs/operations.md":
        bad("### 标准升级步骤") + bad("### 升级步骤（低峰期执行，预计 10~30 分钟）"),
    });
    const errors = checkDeployOrderDocs(dir);
    assert.equal(errors.filter((e) => e.includes("operations.md")).length, 2);
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

{
  const name = "部署顺序反例③：步骤标题消失 ⇒ 定位失败红（不许静默绿）";
  try {
    const dir = fixture({ "docs/deployment.md": "没有任何步骤标题\n" });
    const errors = checkDeployOrderDocs(dir);
    assert.equal(errors.some((e) => e.includes("定位失败")), true);
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

// ── DOC-BUDGET：交接文件体积预算（2026-12-24）────────────────────────────
{
  const name = "交接预算正例：预算内 ⇒ 绿；夹具没有该文件 ⇒ 跳过（不误红）";
  try {
    const ok = fixture({ "docs/AGENT_HANDOFF.md": "# 交接\n\n## 本次交接（2026-12-24 · x）\n- 很短\n" });
    assert.deepEqual(checkDocBudget(ok), []);
    const missing = fixture({ "README.md": "# 空仓库\n" });
    assert.deepEqual(checkDocBudget(missing), []);
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

{
  const name = "交接预算反例①：超过体积上限 ⇒ 红，且点名 rotate-handoff 修法";
  try {
    const dir = fixture({
      "docs/AGENT_HANDOFF.md": "x".repeat(HANDOFF_BUDGET.maxBytes + 1),
    });
    const errors = checkDocBudget(dir);
    assert.equal(errors.some((e) => e.includes("AGENT_HANDOFF.md") && e.includes("rotate-handoff.mjs")), true);
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

{
  const name = "交接预算反例②：行数超限（即使体积不大）⇒ 红";
  try {
    const dir = fixture({
      "docs/AGENT_HANDOFF.md": Array.from({ length: HANDOFF_BUDGET.maxLines + 1 }, () => "x").join("\n"),
    });
    assert.equal(checkDocBudget(dir).length, 1);
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

{
  const name = "交接预算反例③：PLAN-CLAIMS 超预算 ⇒ 红（另一份 append-only 事实源同样受管）";
  try {
    const dir = fixture({
      "docs/PLAN-CLAIMS.md": "x".repeat(PLAN_CLAIMS_BUDGET.maxBytes + 1),
    });
    const errors = checkDocBudget(dir);
    assert.equal(errors.some((e) => e.includes("PLAN-CLAIMS.md") && e.includes("docs/archive/plans/")), true);
    passed += 1;
  } catch (err) {
    failures.push([name, err]);
  }
}

// ── 汇总 ─────────────────────────────────────────────────────────────────
console.log(`\n自检结果：${passed} 通过，${failures.length} 失败`);
// 临时目录统一收口：test() 包装器已逐用例清过；R61/R77 系列的 9 个裸块用例
// 不走包装器，在此一次性兜底（selftest 退出即回收，残留不再随运行次数累积）。
for (const dir of tmpDirs) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}
if (failures.length) {
  for (const [name, err] of failures) console.error(`\n[${name}]\n${err.stack}`);
  process.exit(1);
}
