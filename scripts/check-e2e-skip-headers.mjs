#!/usr/bin/env node
/**
 * E2E-SKIP-HEADERS：`apps/admin-web/e2e/*.spec.ts` 里带 `CI-SKIP:` / `CI-SKIP-NONPUSH:`
 * 头注的豁免 spec，必须同时登记 `review_by: YYYY-MM-DD` 与理由；到期即红，缺字段/坏日期/
 * 理由过短也红。
 *
 * ## 背景（PROBLEM-LEDGER TEST-03，2026-12-15）
 * 浏览器真栈 spec 长期挂 CI-SKIP 头注但没有复查期限——豁免只会堆积、不会到期。
 * 本守卫把豁免变成带时效的登记：review_by 到期必须复查（接进现有 PG/Redis/Chromium
 * job 或写明续期理由），不能静默保留。
 *
 * 判据：
 *   · 头注（前 40 行）出现 CI-SKIP/CI-SKIP-NONPUSH ⇒ 必须有可解析的 review_by；
 *   · review_by 早于今天（UTC）⇒ 红；
 *   · 标记行理由（冒号后文本）过短（<6 字符）⇒ 红；
 *   · 扫描面塌成 0 份 spec ⇒ 红（反永真）。
 * 非 SKIP spec 由 check-admin-web-e2e-wired 守卫覆盖，本脚本不重复判。
 *
 * 零依赖。`--selftest` 用内存夹具跑纯判据函数。
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { countTableEntries, printTableCoverageBanner } from "./lib/agent-coverage.mjs";
import { isMainEntry } from "./lib/script-entry.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// 覆盖计数（R168 数据驱动表形态）：用例表 `cases` 的顶层条目数，由源码现算。
printTableCoverageBanner({
  cases: countTableEntries(readFileSync(fileURLToPath(import.meta.url), "utf8"), "cases"),
});
const E2E_DIR = join(ROOT, "apps/admin-web/e2e");
const HEADER_LINES = 40;

const SKIP_MARKER_RE = /CI-SKIP(?:-NONPUSH)?\s*[:：]/;
const REVIEW_BY_RE = /review_by\s*:\s*(\d{4}-\d{2}-\d{2})/i;
const SPEC_RE = /\.spec\.ts$/;

function parseReviewBy(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

/**
 * 纯判据：返回错误字符串数组（空数组 = 绿）。
 * @param {{specs:{name:string, header:string}[], today:Date}} input
 */
export function evaluate({ specs, today }) {
  const errors = [];
  if (specs.length === 0) {
    errors.push(`扫描面塌成 0 份 spec：apps/admin-web/e2e 下未找到任何 *.spec.ts`);
    return errors;
  }

  const todayIso = today.toISOString().slice(0, 10);
  for (const spec of specs) {
    if (!SKIP_MARKER_RE.test(spec.header)) continue;

    const review = spec.header.match(REVIEW_BY_RE);
    if (!review) {
      errors.push(`${spec.name}：CI-SKIP 头注缺 review_by: YYYY-MM-DD（豁免必须带复查期限与理由）。`);
      continue;
    }
    const due = parseReviewBy(review[1]);
    if (!due) {
      errors.push(`${spec.name}：review_by 不是合法 YYYY-MM-DD：${review[1]}`);
    } else if (due < new Date(`${todayIso}T00:00:00Z`)) {
      errors.push(`${spec.name}：CI-SKIP 豁免已到期（review_by=${review[1]}）：复查该 spec 能否接进现有真栈 job，续期需更新日期并写明理由。`);
    }

    for (const line of spec.header.split(/\r?\n/)) {
      const m = line.match(SKIP_MARKER_RE);
      if (!m) continue;
      const reason = line
        .slice(m.index + m[0].length)
        .replace(REVIEW_BY_RE, "")
        .replace(/^\s*\*?\s*/, "")
        .trim();
      if (reason.length < 6) {
        errors.push(`${spec.name}：CI-SKIP 理由过短（<6 字符），必须写清环境/基建约束。`);
      }
    }
  }

  return errors;
}

function scanSpecs() {
  const out = [];
  let entries;
  try {
    entries = readdirSync(E2E_DIR);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = join(E2E_DIR, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (!st.isFile() || !SPEC_RE.test(name)) continue;
    const header = readFileSync(full, "utf8").split(/\r?\n/).slice(0, HEADER_LINES).join("\n");
    out.push({ name: relative(ROOT, full), header });
  }
  return out;
}

function runMain() {
  const specs = scanSpecs();
  const errors = evaluate({ specs, today: new Date() });
  const skipped = specs.filter((s) => SKIP_MARKER_RE.test(s.header)).length;

  if (errors.length > 0) {
    console.error(`E2E-SKIP-HEADERS 判红（${errors.length} 项）：`);
    for (const e of errors) console.error(`  · ${e}`);
    console.error(`\n扫描面：${specs.length} 份 spec，其中 CI-SKIP/NONPUSH ${skipped} 份。`);
    process.exit(1);
  }
  console.log(`E2E-SKIP-HEADERS 绿：${specs.length} 份 spec，CI-SKIP/NONPUSH ${skipped} 份均带未过期 review_by。`);
}

function selftest() {
  const cases = [
    {
      name: "未来 review_by + 理由 → 绿",
      fn() {
        const errors = evaluate({
          specs: [{ name: "apps/admin-web/e2e/a.spec.ts", header: "CI-SKIP: 需要本机真 PG/Redis 容器。\n * review_by: 2027-01-31" }],
          today: new Date("2026-12-16T00:00:00Z"),
        });
        if (errors.length !== 0) throw new Error(`应为空，实得 ${errors.join(";")}`);
      },
    },
    {
      name: "缺 review_by → 红",
      fn() {
        const errors = evaluate({
          specs: [{ name: "apps/admin-web/e2e/b.spec.ts", header: "CI-SKIP: 需要本机真 PG/Redis 容器。" }],
          today: new Date("2026-12-16T00:00:00Z"),
        });
        if (!errors.some((e) => e.includes("缺 review_by"))) throw new Error("缺 review_by 判据");
      },
    },
    {
      name: "到期 review_by → 红",
      fn() {
        const errors = evaluate({
          specs: [{ name: "apps/admin-web/e2e/c.spec.ts", header: "CI-SKIP: 需要本机真 PG/Redis 容器。\n * review_by: 2026-12-01" }],
          today: new Date("2026-12-16T00:00:00Z"),
        });
        if (!errors.some((e) => e.includes("已到期"))) throw new Error("缺到期判据");
      },
    },
    {
      name: "坏日期 → 红",
      fn() {
        const errors = evaluate({
          specs: [{ name: "apps/admin-web/e2e/d.spec.ts", header: "CI-SKIP: 需要本机真 PG/Redis 容器。review_by: 2027-13-99" }],
          today: new Date("2026-12-16T00:00:00Z"),
        });
        if (!errors.some((e) => e.includes("合法"))) throw new Error("缺坏日期判据");
      },
    },
    {
      name: "理由过短 → 红",
      fn() {
        const errors = evaluate({
          specs: [{ name: "apps/admin-web/e2e/e.spec.ts", header: "CI-SKIP: 略。review_by: 2027-01-31" }],
          today: new Date("2026-12-16T00:00:00Z"),
        });
        if (!errors.some((e) => e.includes("理由过短"))) throw new Error("缺理由判据");
      },
    },
    {
      name: "非 SKIP spec 不参与判定 → 绿",
      fn() {
        const errors = evaluate({
          specs: [{ name: "apps/admin-web/e2e/f.spec.ts", header: "describe('x', ...)" }],
          today: new Date("2026-12-16T00:00:00Z"),
        });
        if (errors.length !== 0) throw new Error(`不应判红，实得 ${errors.join(";")}`);
      },
    },
    {
      name: "扫描面塌成 0 → 红",
      fn() {
        const errors = evaluate({ specs: [], today: new Date("2026-12-16T00:00:00Z") });
        if (!errors.some((e) => e.includes("扫描面塌成 0"))) throw new Error("缺塌面判据");
      },
    },
  ];

  let failed = 0;
  for (const c of cases) {
    try {
      c.fn();
      console.log(`  ✔ ${c.name}`);
    } catch (e) {
      failed += 1;
      console.log(`  ✘ ${c.name} — ${e.message}`);
    }
  }
  if (failed > 0) {
    console.error(`\ncheck-e2e-skip-headers selftest：${failed}/${cases.length} 例失败`);
    process.exit(1);
  }
  console.log(`\ncheck-e2e-skip-headers selftest：${cases.length} 例全绿`);
}

if (isMainEntry(import.meta.url, process.argv)) {
  if (process.argv.includes("--selftest")) selftest();
  else runMain();
}
