#!/usr/bin/env node
/**
 * check-fact-source-freshness.mjs — 事实源「最后核对」新鲜度守卫（ROAD-06）。
 *
 * ## 为什么需要它
 *
 * 三份对外事实源（`docs/ROADMAP.md`、`docs/OPEN-DECISIONS.md`、`docs/PLAN-CLAIMS.md`）
 * 的头部「最后核对 / 最后更新」日期一旦停在旧轮次，正文却已写到本轮，读者用头部日期
 * 判断新鲜度会得出错误结论；PLAN-CLAIMS 停了六周仍自称「唯一认领事实源」就是这种形态。
 * 本守卫把这条一致性变成机检判据：**头部日期不得早于文内任一正文事件日期**。
 *
 * ## 判据（可机检）
 *
 * 头部统一写法（两种标签都认）：
 *
 *   > 最后核对：YYYY-MM-DD（校验：本行日期不得早于文内任一 YYYY-MM-DD 日期）
 *   > 最后更新：YYYY-MM-DD（校验：本行日期不得早于文内任一 YYYY-MM-DD 日期）
 *
 * 逐文件：
 *   1. 解析头部日期（前 6 行内 `最后核对` / `最后更新` 标签后第一个 ISO 日期）；
 *      缺标签 / 日期非法 ⇒ **结构红**（守卫自身失效不许静默通过）。
 *   2. 收集正文 ISO 日期；落在「复核 / review_by / 续期 / 到期 / 截止」行上的日期
 *      属于**复核期限**（未来计划日，不是事件日），不参与新鲜度比较，仅在报告里列出。
 *   3. 判据：头部日期 ≥ 正文最新事件日期；头部早于任一事件日期 ⇒ **红**，点名文件与
 *      两侧日期。
 *
 * ## 边界
 *
 * - 只比日期新鲜度，不校验事实真伪；事实对账由各域守卫负责。
 * - 复核期限日期（`review_by` / 续期日）是合法的未来日，不要求头部覆盖它们。
 * - 纯静态读文件，零依赖、无 DB/网络。
 *
 * CLI:
 *   node scripts/check-fact-source-freshness.mjs [--root <dir>]
 *   node scripts/check-fact-source-freshness.mjs --selftest
 *
 * 退出码：0 三份全部新鲜 / 1 有过期或结构错 / 2 参数错误。
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainEntry } from "./lib/script-entry.mjs";
import { printCoverageBanner } from "./lib/agent-coverage.mjs";

// 覆盖计数：自检断言调用点 `expectExit` 数。
printCoverageBanner(import.meta.url, "expectExit");
import {
  expectExit,
  makeFixtureRepo,
  reportCases,
  runGuard,
  REPO_ROOT,
} from "./lib/guard-selftest.mjs";

const SELF = import.meta.filename;

/** 受管事实源（相对仓库根）。 */
const TARGETS = [
  { rel: "docs/ROADMAP.md", label: "ROADMAP" },
  { rel: "docs/OPEN-DECISIONS.md", label: "OPEN-DECISIONS" },
  { rel: "docs/PLAN-CLAIMS.md", label: "PLAN-CLAIMS" },
];

const HEADER_DATE_RE = /(?:最后核对|最后更新)[*\s]*[：:]\s*(20\d{2}-\d{2}-\d{2})/;
const ISO_DATE_RE = /\b(20\d{2}-\d{2}-\d{2})\b/g;
/**
 * 复核期限行标记：该行上的日期按 review deadline 处理，不计入事件日。
 * 只认显式复核字段 / 期限短语，不用裸「复核」「复查」——避免把普通事件日误判为
 * 期限日而放宽判据。
 */
const REVIEW_LINE_RE =
  /review_by|reviewBy|review by|续期至|到期|截止|复核期限|review deadline/i;

/** 校验 ISO 日期合法（月 1-12、日 1-31）。返回 Date 或 null。 */
function parseIsoDate(raw) {
  const m = /^(20\d{2})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return null;
  const [, y, mo, d] = m;
  const month = Number(mo);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return new Date(Number(y), month - 1, day);
}

/**
 * 解析单份事实源。
 *
 * 返回 { rel, headerDate, headerRaw, eventDates, reviewDates, problems }：
 *   eventDates 为正文事件日（已去重）；reviewDates 为复核期限日（已去重）。
 *   problems 收结构类问题（缺头部日期 / 日期非法）。
 */
export function parseFactSource(rel, text) {
  const lines = text.split(/\r?\n/);
  const problems = [];

  let headerRaw = null;
  let headerDate = null;
  for (let i = 0; i < Math.min(lines.length, 6); i += 1) {
    const m = HEADER_DATE_RE.exec(lines[i]);
    if (m) {
      headerRaw = m[1];
      const parsed = parseIsoDate(m[1]);
      if (parsed === null) {
        problems.push(`${rel}：头部日期 \`${m[1]}\` 非法（月/日越界）`);
      } else {
        headerDate = parsed;
      }
      break;
    }
  }
  if (headerRaw === null) {
    problems.push(
      `${rel}：头部缺少「最后核对 / 最后更新」日期标签（格式：最后核对：YYYY-MM-DD）`,
    );
  }

  const eventDates = new Set();
  const reviewDates = new Set();
  lines.forEach((line, idx) => {
    if (headerRaw !== null && idx < 6 && HEADER_DATE_RE.test(line)) return;
    const isReviewLine = REVIEW_LINE_RE.test(line);
    for (const m of line.matchAll(ISO_DATE_RE)) {
      const raw = m[1];
      if (parseIsoDate(raw) === null) continue;
      if (isReviewLine) reviewDates.add(raw);
      else eventDates.add(raw);
    }
  });

  return {
    rel,
    headerDate,
    headerRaw,
    eventDates: [...eventDates].sort(),
    reviewDates: [...reviewDates].sort(),
    problems,
  };
}

/**
 * 纯数据判定：读三份事实源并逐份对账。
 * 返回 { exitCode, configErrors, stale, parsed }。
 */
export function analyze(root) {
  const configErrors = [];
  const stale = [];
  const parsed = [];

  for (const target of TARGETS) {
    const abs = join(root, target.rel);
    if (!existsSync(abs)) {
      configErrors.push(`${target.rel} 不存在——事实源被挪动/改名了？`);
      continue;
    }
    let text;
    try {
      text = readFileSync(abs, "utf8");
    } catch (err) {
      configErrors.push(`${target.rel} 不可读（${err.code ?? err.message}）`);
      continue;
    }
    const file = parseFactSource(target.rel, text);
    parsed.push({ label: target.label, ...file });
    configErrors.push(...file.problems);

    if (file.headerDate === null) continue;
    const latestRaw = file.eventDates.at(-1) ?? null;
    const latestEvent = latestRaw ? parseIsoDate(latestRaw) : null;
    if (latestEvent && file.headerDate < latestEvent) {
      stale.push({
        rel: target.rel,
        header: file.headerRaw,
        latestEvent: latestRaw,
      });
    }
  }

  const exitCode = configErrors.length > 0 || stale.length > 0 ? 1 : 0;
  return { exitCode, configErrors, stale, parsed };
}

function printReport(result) {
  if (result.configErrors.length > 0) {
    console.error("✗ 事实源新鲜度守卫自身失效（结构错）：");
    for (const err of result.configErrors) console.error(`  - ${err}`);
  }
  if (result.stale.length > 0) {
    console.error("");
    console.error("✗ 以下事实源头部「最后核对」日期早于正文事件日期（已过期）：");
    for (const s of result.stale) {
      console.error(`  - ${s.rel}：头部 ${s.header} < 正文最新 ${s.latestEvent}`);
    }
  }
  if (result.exitCode === 0) {
    for (const p of result.parsed) {
      const review = p.reviewDates.length
        ? `（复核期限日不计入：${p.reviewDates.join(", ")}）`
        : "";
      console.log(`✓ ${p.label}：头部 ${p.headerRaw} ≥ 正文最新事件日 ${p.eventDates.at(-1) ?? "—"}${review}`);
    }
    console.log("✓ 事实源新鲜度守卫通过：三份头部日期均不早于正文事件日期。");
  }
}

// ── selftest：临时树 + 真子进程断言退出码与报错文本 ──────────────────────────

function fixtureFiles(headerRaw, bodyLines) {
  const header = headerRaw
    ? `> **最后核对**：${headerRaw}（校验：本行日期不得早于文内任一 YYYY-MM-DD 日期）\n`
    : "> **最后核对**：（校验：本行日期不得早于文内任一 YYYY-MM-DD 日期）\n";
  const body = bodyLines.join("\n");
  const doc = `# 事实源夹具\n\n${header}\n${body}\n`;
  return Object.fromEntries(TARGETS.map((t) => [t.rel, doc]));
}

const SELFTEST_CASES = [
  {
    name: "头部与正文一致（头部 ≥ 正文最新事件日）应 exit 0",
    header: "2026-12-16",
    body: ["截至 2026-12-15，本轮批次已交付。"],
    expectCode: 0,
    expectText: ["通过"],
    expectAbsent: ["已过期"],
  },
  {
    name: "头部停在旧轮次（早于正文事件日）应 exit 1，点名文件与两侧日期",
    header: "2026-11-05",
    body: ["正文已写到 2026-12-15。"],
    expectCode: 1,
    expectText: ["已过期", "docs/ROADMAP.md", "2026-11-05", "2026-12-15"],
  },
  {
    name: "头部缺日期标签应结构红 exit 1",
    header: null,
    body: ["正文事件日 2026-12-15。"],
    expectCode: 1,
    expectText: ["缺少", "最后核对"],
  },
  {
    name: "复核期限日（review_by 续期到未来）不算过期，应 exit 0",
    header: "2026-12-16",
    body: ["review_by 由 2026-12-15 续期至 2027-03-31，复核期限不计入新鲜度。"],
    expectCode: 0,
    expectText: ["通过", "2027-03-31"],
  },
];

function runSelftest() {
  const cases = SELFTEST_CASES.map((testCase) => ({
    name: testCase.name,
    fn: () => {
      const repo = makeFixtureRepo(
        fixtureFiles(testCase.header, testCase.body),
        { prefix: "fact-source-freshness-" },
      );
      try {
        const result = runGuard(SELF, { args: ["--root", repo.dir] });
        expectExit(result, {
          code: testCase.expectCode,
          contains: testCase.expectText,
          absent: testCase.expectAbsent ?? [],
          withinMs: 1000,
          label: testCase.name,
        });
      } finally {
        repo.cleanup();
      }
    },
  }));

  // 反证收口：把过期头部改回本轮日期后必须 exit 0（「改回 ⇒ 绿」闭环）。
  cases.push({
    name: "反证：过期头部改回 2026-12-16 后 exit 0",
    fn: () => {
      const repo = makeFixtureRepo(
        fixtureFiles("2026-12-16", ["正文事件日 2026-12-15。"]),
        { prefix: "fact-source-restore-" },
      );
      try {
        const result = runGuard(SELF, { args: ["--root", repo.dir] });
        expectExit(result, { code: 0, contains: ["通过"], label: "反证改回" });
      } finally {
        repo.cleanup();
      }
    },
  });

  const failed = reportCases(cases, { title: "check-fact-source-freshness selftest" });
  return failed > 0 ? 1 : 0;
}

function parseArgs(argv) {
  const o = { selftest: false, root: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--selftest") o.selftest = true;
    else if (a === "--root") o.root = argv[++i];
    else if (a.startsWith("--root=")) o.root = a.slice(7);
    else return { ...o, bad: true };
  }
  return o;
}

export function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.bad) {
    console.error("用法：node scripts/check-fact-source-freshness.mjs [--root <dir>] [--selftest]");
    return 2;
  }
  if (opts.selftest) return runSelftest();

  const root = resolve(opts.root ?? REPO_ROOT);
  const result = analyze(root);
  printReport(result);
  return result.exitCode;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  try {
    process.exit(main());
  } catch (err) {
    console.error("check-fact-source-freshness 失败:", err.message);
    process.exit(2);
  }
}
