#!/usr/bin/env node
/**
 * API-E2E-COLLECTED：`apps/admin-api/test/**` 下每份 spec 都必须被某个 jest 配置
 * 真实收集（`--listTests` 可见），或登记在下方 EXEMPTIONS 豁免表并带未过期的
 * `review_by`、拥有入口脚本/CI job 与理由。
 *
 * ## 背景（PROBLEM-LEDGER TEST-01，2026-12-15）
 * `attemptseq-http.e2e-spec.ts` / `broadcast-slot-e2e.spec.ts` 两份真栈 e2e 长期
 * 既不被根 jest 配置收集、也不被 e2e 配置收集，CI 无任何引用——静默死代码。
 * 本守卫把「收集面」变成可判红的闸：新增一份 spec 没接进任何配置、豁免到期、
 * 豁免条目腐烂（spec 已被收集却仍挂在表里）、扫描面塌成 0 份，都退出 1。
 *
 * ## 收集判定
 * 主跑从 `apps/admin-api` 分别执行：
 *   · `jest --listTests`                          （根配置，package.json）
 *   · `jest --config ./test/jest-e2e.json --listTests`（真 PG e2e 配置）
 *   · `jest --config ./test/jest-attemptseq-http.json --listTests`（attemptSeq HTTP 专用配置）
 * 三份输出的并集即「已收集」。豁免表只登记**确因环境约束不能进通用配置**的 spec：
 * 它们由专用 verify 脚本在一次性库/进程环境里 `--runTestsByPath` 执行，入口与 job
 * 必须写在条目里，到期必须复查。
 *
 * 零依赖（node 内置 + 子进程调本地 jest 二进制）。`--selftest` 用内存夹具跑纯判据
 * 函数，不触发真 jest。
 */

import { spawnSync } from "node:child_process";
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
const ADMIN_API = join(ROOT, "apps/admin-api");
const TEST_DIR = join(ADMIN_API, "test");
const JEST_BIN = join(ADMIN_API, "node_modules/.bin/jest");

/**
 * 豁免登记（棘轮只减不增）。
 * - `spec`：仓库相对路径，必须逐字匹配扫描到的 spec；
 * - `entrypoint`：执行入口（脚本或 CI 命令）；
 * - `ciJob`：接线的 CI job id；
 * - `review_by`：`YYYY-MM-DD`，到期即红（UTC 日期比较）；
 * - `why`：为什么不能进通用 jest 配置（环境约束、一次性库、子进程执行器等）。
 */
// 豁免表：仅登记确因环境约束不能进通用配置、又没有专用 jest 配置的 spec。
// attemptseq-http 已由专用 test/jest-attemptseq-http.json 收集（verify 脚本自建一次性
// throwaway PG + 执行器子进程），故不在此豁免；其环境约束写在 spec 头注里。
const EXEMPTIONS = [];

const SPEC_RE = /(\.spec|\.e2e-spec)\.ts$/;
const HELPERS_SUFFIX = ".helpers.ts";

/** 扫描 test/ 顶层 + factories/__tests__，返回仓库相对路径列表（posix 分隔）。 */
export function scanSpecs(testDir) {
  const out = [];
  const visit = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        visit(full);
        continue;
      }
      if (!SPEC_RE.test(name) || name.endsWith(HELPERS_SUFFIX)) continue;
      out.push(relative(ROOT, full).split("\\").join("/"));
    }
  };
  visit(testDir);
  return out.sort();
}

function parseReviewBy(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return d;
}

/**
 * 纯判据：返回错误字符串数组（空数组 = 绿）。
 * @param {{specs:string[], collected:Set<string>, exemptions:object[], today:Date}} input
 */
export function evaluate({ specs, collected, exemptions, today }) {
  const errors = [];
  if (specs.length === 0) {
    errors.push(`扫描面塌成 0 份 spec：${relative(ROOT, TEST_DIR) ?? "apps/admin-api/test"} 下未找到任何 *.spec.ts`);
    return errors;
  }

  const exemptBySpec = new Map(exemptions.map((e) => [e.spec, e]));

  for (const spec of specs) {
    if (collected.has(spec)) continue;
    const ex = exemptBySpec.get(spec);
    if (!ex) {
      errors.push(
        `孤儿 spec：${spec} 未被根 jest 或 e2e 配置 --listTests 收集，也未登记豁免。` +
          "要么接进对应配置，要么在 check-api-e2e-collected.mjs 的 EXEMPTIONS 登记入口/CI job/review_by/理由。",
      );
      continue;
    }
    for (const field of ["spec", "entrypoint", "ciJob", "review_by", "why"]) {
      if (typeof ex[field] !== "string" || ex[field].trim() === "") {
        errors.push(`豁免条目 ${spec} 缺字段 ${field}。`);
      }
    }
    const due = parseReviewBy(ex.review_by);
    if (!due) {
      errors.push(`豁免条目 ${spec} 的 review_by 不是合法 YYYY-MM-DD：${String(ex.review_by)}`);
    } else if (due < new Date(`${today.toISOString().slice(0, 10)}T00:00:00Z`)) {
      errors.push(`豁免条目 ${spec} 已到期（review_by=${ex.review_by}）：复查该 spec 能否接进真栈 e2e，续期需更新日期并写明理由。`);
    }
    if (typeof ex.why === "string" && ex.why.trim().length < 12) {
      errors.push(`豁免条目 ${spec} 的 why 理由过短（<12 字符），必须写清环境约束。`);
    }
  }

  // 棘轮收紧：豁免条目里的 spec 若已被某配置收集，说明豁免已腐烂，应从表中移除。
  for (const ex of exemptions) {
    if (collected.has(ex.spec)) {
      errors.push(`豁免条目腐烂：${ex.spec} 已被 jest 配置收集，应从 EXEMPTIONS 移除（棘轮只减不增）。`);
    }
    if (!specs.includes(ex.spec)) {
      errors.push(`豁免条目指向不存在的 spec：${ex.spec}（文件已删/改名需同步删豁免）。`);
    }
  }

  return errors;
}

/** 跑一次 jest --listTests，返回仓库相对路径集合。命令失败抛错（不静默当空集）。 */
function listTests(args) {
  const r = spawnSync(JEST_BIN, args, { cwd: ADMIN_API, encoding: "utf8" });
  if (r.status !== 0) {
    throw new Error(`jest --listTests 退出 ${r.status}：\n${(r.stderr || r.stdout || "").slice(0, 2000)}`);
  }
  const out = new Set();
  for (const line of (r.stdout || "").split(/\r?\n/)) {
    const p = line.trim();
    if (!p) continue;
    out.add(relative(ROOT, resolve(ADMIN_API, p)).split("\\").join("/"));
  }
  return out;
}

function runMain() {
  const collected = new Set([
    ...listTests(["--listTests"]),
    ...listTests(["--config", "./test/jest-e2e.json", "--listTests"]),
    ...listTests(["--config", "./test/jest-attemptseq-http.json", "--listTests"]),
  ]);
  const specs = scanSpecs(TEST_DIR);
  const errors = evaluate({ specs, collected, exemptions: EXEMPTIONS, today: new Date() });

  const collectedTest = [...collected].filter((p) => p.startsWith("apps/admin-api/test/")).length;
  if (errors.length > 0) {
    console.error(`API-E2E-COLLECTED 判红（${errors.length} 项）：`);
    for (const e of errors) console.error(`  · ${e}`);
    console.error(`\n收集面：${specs.length} 份 test spec，jest 并集收集 ${collectedTest} 份，豁免 ${EXEMPTIONS.length} 份。`);
    process.exit(1);
  }
  console.log(`API-E2E-COLLECTED 绿：${specs.length} 份 test spec，jest 并集收集 ${collectedTest} 份，豁免 ${EXEMPTIONS.length} 份。`);
}

function selftest() {
  const cases = [
    {
      name: "全被收集 → 绿",
      fn() {
        const errors = evaluate({
          specs: ["apps/admin-api/test/foo.e2e-spec.ts"],
          collected: new Set(["apps/admin-api/test/foo.e2e-spec.ts"]),
          exemptions: [],
          today: new Date("2026-12-16T00:00:00Z"),
        });
        if (errors.length !== 0) throw new Error(`应为空，实得 ${errors.join(";")}`);
      },
    },
    {
      name: "未收集且未登记 → 红（孤儿）",
      fn() {
        const errors = evaluate({
          specs: ["apps/admin-api/test/bar.e2e-spec.ts"],
          collected: new Set(),
          exemptions: [],
          today: new Date("2026-12-16T00:00:00Z"),
        });
        if (!errors.some((e) => e.includes("孤儿 spec"))) throw new Error("缺孤儿判据");
      },
    },
    {
      name: "豁免到期 → 红",
      fn() {
        const errors = evaluate({
          specs: ["apps/admin-api/test/bar.e2e-spec.ts"],
          collected: new Set(),
          exemptions: [{
            spec: "apps/admin-api/test/bar.e2e-spec.ts",
            entrypoint: "scripts/verify-x.sh",
            ciJob: "admin-api-e2e",
            review_by: "2026-12-01",
            why: "一次性 throwaway PG 库，通用配置加载期会抛错。",
          }],
          today: new Date("2026-12-16T00:00:00Z"),
        });
        if (!errors.some((e) => e.includes("已到期"))) throw new Error("缺到期判据");
      },
    },
    {
      name: "豁免缺字段/坏日期 → 红",
      fn() {
        const errors = evaluate({
          specs: ["apps/admin-api/test/bar.e2e-spec.ts"],
          collected: new Set(),
          exemptions: [{ spec: "apps/admin-api/test/bar.e2e-spec.ts", review_by: "2027-13-99" }],
          today: new Date("2026-12-16T00:00:00Z"),
        });
        if (errors.length < 3) throw new Error(`缺字段/坏日期判据，实得 ${errors.join(";")}`);
      },
    },
    {
      name: "豁免腐烂（已被收集仍挂表）→ 红",
      fn() {
        const errors = evaluate({
          specs: ["apps/admin-api/test/bar.e2e-spec.ts"],
          collected: new Set(["apps/admin-api/test/bar.e2e-spec.ts"]),
          exemptions: [{
            spec: "apps/admin-api/test/bar.e2e-spec.ts",
            entrypoint: "scripts/verify-x.sh",
            ciJob: "admin-api-e2e",
            review_by: "2027-01-31",
            why: "一次性 throwaway PG 库，通用配置加载期会抛错。",
          }],
          today: new Date("2026-12-16T00:00:00Z"),
        });
        if (!errors.some((e) => e.includes("豁免条目腐烂"))) throw new Error("缺棘轮判据");
      },
    },
    {
      name: "扫描面塌成 0 → 红（反永真）",
      fn() {
        const errors = evaluate({ specs: [], collected: new Set(), exemptions: [], today: new Date("2026-12-16T00:00:00Z") });
        if (!errors.some((e) => e.includes("扫描面塌成 0"))) throw new Error("缺塌面判据");
      },
    },
    {
      name: "豁免指向不存在的 spec → 红",
      fn() {
        const errors = evaluate({
          specs: ["apps/admin-api/test/foo.e2e-spec.ts"],
          collected: new Set(["apps/admin-api/test/foo.e2e-spec.ts"]),
          exemptions: [{
            spec: "apps/admin-api/test/ghost.e2e-spec.ts",
            entrypoint: "x", ciJob: "y", review_by: "2027-01-31", why: "一次性 throwaway PG 库，通用配置加载期会抛错。",
          }],
          today: new Date("2026-12-16T00:00:00Z"),
        });
        if (!errors.some((e) => e.includes("不存在的 spec"))) throw new Error("缺腐烂指针判据");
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
    console.error(`\ncheck-api-e2e-collected selftest：${failed}/${cases.length} 例失败`);
    process.exit(1);
  }
  console.log(`\ncheck-api-e2e-collected selftest：${cases.length} 例全绿`);
}

if (isMainEntry(import.meta.url, process.argv)) {
  if (process.argv.includes("--selftest")) selftest();
  else runMain();
}
