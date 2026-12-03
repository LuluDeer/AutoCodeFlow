#!/usr/bin/env node
/**
 * ADMIN-WEB-E2E-WIRED：`apps/admin-web/e2e/*.spec.ts` 的**孤儿 spec 守卫**。
 *
 * ## 为什么需要（R15/R16 的真实教训）
 *
 * R15 的真机 P0（全站 antd 弹层钉在 `inset:-8000px`）与 R16 的两个缺陷
 * （Tooltip 被钉到 x=80331、1024 宽表操作列遮三列）**全部**是在真浏览器里发现的；
 * 同轮的单测/JSDOM 全绿。可这些浏览器 spec 本身也最容易变成「写了但没人跑」：
 * 文件在仓库里、`npx playwright test` 本地能跑、CI 却没有任何 job 执行它。
 *
 * 既有 `apps/admin-web/scripts/check-e2e-wiring.mjs` 只覆盖 `ux-*.spec.ts` 一族，
 * 其余 spec 是否接线没有判据。本守卫把面扩到 **`e2e/*.spec.ts` 全部顶层 spec**：
 *   ① 每个 spec 必须被**某个 CI job 实际执行的 Playwright 配置**拾取；
 *   ② 或者它的**文件头注**里有显式的 `CI-SKIP: <≥8 字理由>`（或 `test.skip(true, "<理由>")`）；
 *   ③ 或者登记在 `scripts/admin-web-e2e-manual.json` 的存量清单里（逐条 why ≥12 字）。
 *
 * ③ 是给**本任务之前就存在**的人工取证 spec 的出口（apps/** 只读，不能给它们补头注）。
 * 这张表是**棘轮**：已接 CI 的、文件已删的登记项都会红；新 spec 不接 CI 也不写
 * `CI-SKIP` 头注 ⇒ 红并点名。
 *
 * ## 接线判据（不是「配置文件存在」而是「CI 真的执行」）
 *
 * 从 `.github/workflows/ci.yml` 的 **`run:` 命令**出发（剥 YAML 注释，注释里提到不算）：
 *   · `npm run <script>` → `apps/admin-web/package.json` 的 script body 里找
 *     `playwright test --config=<cfg>`（缺省 `playwright.config.ts`）；
 *   · `npx playwright test --config=<cfg>` 直接调用也认；
 *   · 解析该 config 的 `testMatch` / `testIgnore`（正则字面量或 glob 字符串），
 *     逐个 spec 真匹配。只多不少：解析不到任何 config ⇒ 结构红，绝不当「全绿」。
 *
 * ## 自检（`--selftest`，全部真子进程）
 *
 * 12 条：干净夹具绿、新增未接线 spec 红、删 CI 命令红、testIgnore 排除红、
 * 登记表陈旧红、扫描面塌方红（R20 前的绿）、事实源缺失红、`if: false` 红、
 * `if: ${{ false }}` 红、CI 覆盖率低于下界红。每条断言退出码 + 关键文本。
 *
 * ## 扫描面下界（R20 复核 P1 的修法）
 *
 * 早先 `MIN_SPECS = 5` 对 29 个 spec 形同虚设：删掉 23 个已接 CI 的 spec、只留 6 个
 * 全接线的，仍然 exit 0。修法是把下界做成**冻结棘轮**（按当前实测数定，不随扫描
 * 结果联动——联动就是「删文件自动降下界」= 静默塌方），并加一条 **CI 实跑覆盖率**
 * 下界：文件都还在、但 job 被拆掉/跳过时，`ci / specs` 会掉下去。
 *
 * ## `if:` 解析（同一个 P1 的另一半）
 *
 * job 级 `if:` 是**常量假值**（`false` / `0` / `''` / `null` / `${{ false }}` /
 * `false && …`）时，该 job 永不执行 ⇒ 它执行的 spec **不算覆盖**，并且结构红。
 * 非恒假的表达式（`github.event_name != 'schedule'` 之类）照旧算覆盖：静态判据
 * 不替 CI 求值，只拒绝「明写着永不跑」。
 *
 * 入口判定用 `scripts/lib/script-entry.mjs` 的 `isMainEntry`（禁止裸比较 argv[1]）。
 *
 * 用法：`node scripts/check-admin-web-e2e-wired.mjs [--selftest] [--root <dir>]`
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expectExit, makeFixtureRepo, reportCases, runGuard } from "./lib/guard-selftest.mjs";
import { printCoverageBanner } from "./lib/agent-coverage.mjs";
import { isMainEntry } from "./lib/script-entry.mjs";

printCoverageBanner(import.meta.url, "subprocess");

const SELF = fileURLToPath(import.meta.url);
export const WEB_REL = "apps/admin-web";
export const E2E_REL = "apps/admin-web/e2e";
export const PKG_REL = "apps/admin-web/package.json";
export const CI_REL = ".github/workflows/ci.yml";
export const MANUAL_REL = "scripts/admin-web-e2e-manual.json";
/**
 * 扫描面下界（**冻结棘轮**）：2026-12-04 实测 29 份（干净 HEAD），下界 = ⌈29 × 0.9⌉ = 27。
 *
 * 为什么不写成「扫到的数量 × 0.9」：那是**自毁**的——删掉 23 个 spec 后
 * 「6 ≥ 6 × 0.9」依然成立，塌方照样绿（R20 复核实测的正是这个形态）。下界必须
 * 与本次扫描结果无关；确属有意删除 spec 时，同步下调本常量并在提交说明里写明。
 */
export const MIN_SPECS = 27;
/**
 * CI 实跑覆盖率下界：已接 CI 的 spec 数 / 扫描到的 spec 数。
 *
 * 实测 24/29 ≈ 0.83（干净 HEAD）、25/30 ≈ 0.83（含 R20 新增 spec）。取 0.8 是
 * 「比实测低一档」的棘轮：文件都还在、只是把某个 job 拆掉/跳过时，比例会掉下来。
 * 注意它**不能**单独承担防塌方职责（分子分母一起降），必须与 MIN_SPECS 并用。
 */
export const MIN_CI_RATIO = 0.8;
const HEADER_LINES = 40;
const MIN_REASON = 8;
const MIN_MANUAL_REASON = 12;

/** 剥 YAML 注释（整行 + 行内 ` #…`）：注释掉的 run 命令不算接线。 */
export function stripYamlComments(text) {
  return String(text)
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .map((line) => line.replace(/\s+#.*$/, ""))
    .join("\n");
}

/** 按 2 空格缩进的 job 名切块（与 check-desktop-selftests-wired 同口径）。 */
export function jobBlocks(ciText) {
  const lines = stripYamlComments(ciText).split("\n");
  const starts = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[i])) starts.push(i);
  }
  return starts.map((start, idx) => ({
    name: lines[start].trim().replace(/:$/, ""),
    lines: lines.slice(start, starts[idx + 1] ?? lines.length),
  }));
}

/** 取 job 块里 job 级 `if:` 的原始表达式（job 属性缩进 = 4 空格；无则 null）。 */
export function jobCondition(jobLines) {
  for (const line of jobLines.slice(1)) {
    const m = /^ {4}if:\s*(.*)$/.exec(line);
    if (m) return m[1].trim();
  }
  return null;
}

/** GHA 里恒假的字面量（YAML 解析后 false / 0 / '' / null，`~` 是 null 的别名）。 */
const FALSY_LITERALS = new Set(["false", "0", "null", "~"]);

/**
 * `if:` 是否**恒假**（该 job 永不执行）。
 *
 * 只认常量假值，不做表达式求值：`false` / `0` / `''` / `null` / `${{ false }}` /
 * `false && …` / `!true`。像 `github.event_name != 'schedule'` 这种条件式照旧
 * 算「可能执行」——静态判据不替 CI 求值，只拒绝**明写着永不跑**的 job。
 */
export function isConstantFalsyCondition(raw) {
  if (typeof raw !== "string") return false;
  let v = raw.trim();
  // `if:` 后面什么都没有 ⇒ YAML null ⇒ 永不执行。
  if (!v) return true;
  const wrapped = /^\$\{\{([\s\S]*)\}\}$/.exec(v);
  if (wrapped) v = wrapped[1].trim();
  const quoted = /^(['"])([\s\S]*)\1$/.exec(v);
  if (quoted) v = quoted[2].trim();
  // `if: ''` / `if: ""` / `if: ${{ '' }}`：空表达式，恒假。
  if (!v) return true;
  const lower = v.toLowerCase();
  if (FALSY_LITERALS.has(lower)) return true;
  // `false && …` / `0 && …`：短路后恒假；`!true` 同理。
  const head = /^([a-z0-9_'"~]+)\s*&&/.exec(lower);
  if (head && FALSY_LITERALS.has(head[1])) return true;
  if (/^!\s*true$/.test(lower)) return true;
  return false;
}

/** 取 job 块里 `run:` 的命令（含 `run: |` 的后续缩进块），返回原始命令行数组。 */
export function runCommands(jobLines) {
  const out = [];
  for (let i = 0; i < jobLines.length; i += 1) {
    const m = /^\s*(?:-\s*)?run:\s*(.*)$/.exec(jobLines[i]);
    if (!m) continue;
    const value = m[1].trim();
    if (value !== "|" && value !== ">") {
      if (value) out.push(value);
      continue;
    }
    const baseIndent = jobLines[i].match(/^\s*/)[0].length;
    for (let j = i + 1; j < jobLines.length; j += 1) {
      const indent = jobLines[j].match(/^\s*/)[0].length;
      if (jobLines[j].trim() && indent <= baseIndent) break;
      if (jobLines[j].trim()) out.push(jobLines[j].trim());
      i = j;
    }
  }
  return out;
}

function configFromScript(body) {
  if (!/playwright\s+test\b/.test(body)) return null;
  const m = /--config(?:=|\s+)([^\s'"]+)/.exec(body);
  return m ? m[1] : "playwright.config.ts";
}

/** 从一行 `testMatch:` / `testIgnore:` 里抽正则字面量与字符串字面量。 */
export function extractPatterns(raw) {
  const out = [];
  // 先摘字符串字面量并从扫描面抹掉：`'**/legacy/**'` 里的 `/legacy/` 不是正则。
  const strRe = /['"]([^'"]+)['"]/g;
  let m;
  let masked = String(raw);
  while ((m = strRe.exec(raw))) {
    out.push({ kind: "glob", body: m[1] });
    masked = masked.slice(0, m.index) + " ".repeat(m[0].length) + masked.slice(m.index + m[0].length);
  }
  const reRe = /\/((?:\\.|[^/\\\n])+)\/([a-z]*)/g;
  while ((m = reRe.exec(masked))) out.push({ kind: "regex", body: m[1], flags: m[2] });
  return out;
}

export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else if ("\\^$+.()|{}[]".includes(ch)) re += `\\${ch}`;
    else re += ch;
  }
  return new RegExp(`^${re}$`);
}

function toRegExp(pattern) {
  if (pattern.kind === "regex") return new RegExp(pattern.body, pattern.flags);
  return globToRegExp(pattern.body);
}

/** 读一份 Playwright config 的 testMatch / testIgnore（缺失 testMatch = 全收）。 */
export function readConfig(absPath) {
  const src = readFileSync(absPath, "utf8");
  const pick = (key) => {
    const line = src.split("\n").find((l) => new RegExp(`^\\s*${key}:`).test(l));
    return line ? extractPatterns(line.slice(line.indexOf(":") + 1)) : null;
  };
  return { testMatch: pick("testMatch"), testIgnore: pick("testIgnore") ?? [] };
}

export function configCovers(config, spec, webRel = WEB_REL) {
  const targets = [`e2e/${spec}`, `${webRel}/e2e/${spec}`];
  const hit = (patterns) =>
    targets.some((target) => patterns.some((p) => toRegExp(p).test(target)));
  if (config.testIgnore.length > 0 && hit(config.testIgnore)) return false;
  if (config.testMatch === null) return true;
  return hit(config.testMatch);
}

/** 头注里的显式跳过理由：`CI-SKIP: …` / `E2E-CI-SKIP: …` / `test.skip(true, '…')`。 */
export function headerSkipReason(src) {
  const header = String(src).split("\n").slice(0, HEADER_LINES).join("\n");
  const marked = /(?:CI-SKIP|E2E-CI-SKIP)\s*[:：]\s*([^\n]+)/.exec(header);
  if (marked) {
    const reason = marked[1].replace(/\*\/\s*$/, "").replace(/^\s*[*/-]+\s*/, "").trim();
    if (reason.length >= MIN_REASON) return reason;
  }
  const skipped = /^(?:test|describe)\.skip\(\s*(?:true\s*,\s*)?['"`]([^'"`\n]+)['"`]/m.exec(header);
  if (skipped && skipped[1].trim().length >= MIN_REASON) return skipped[1].trim();
  return null;
}

function readManual(root) {
  const abs = join(root, MANUAL_REL);
  const doc = JSON.parse(readFileSync(abs, "utf8"));
  const specs = doc?.specs;
  if (!specs || typeof specs !== "object" || Array.isArray(specs)) {
    throw new Error(`${MANUAL_REL} 缺 specs 对象`);
  }
  return specs;
}

/**
 * 扫 CI 里真正会执行的 admin-web Playwright config。
 *
 * 返回 `{ configs, disabledJobs }`：`configs` = `[{job, config}]`（只含**可能执行**
 * 的 job）；`disabledJobs` = `[{job, condition}]`（`if:` 恒假 ⇒ 永不执行，调用方
 * 必须判红且**不得**把这些 job 算作覆盖）。
 */
export function collectCiConfigs(root, pkg) {
  const ciAbs = join(root, CI_REL);
  if (!existsSync(ciAbs)) throw new Error(`找不到 ${CI_REL}`);
  const configs = [];
  const disabledJobs = [];
  for (const job of jobBlocks(readFileSync(ciAbs, "utf8"))) {
    const condition = jobCondition(job.lines);
    if (isConstantFalsyCondition(condition)) {
      disabledJobs.push({ job: job.name, condition });
      continue;
    }
    for (const cmd of runCommands(job.lines)) {
      const names = [...cmd.matchAll(/npm run ([\w:-]+)/g)].map((m) => m[1]);
      for (const name of names) {
        const body = pkg.scripts?.[name];
        const cfg = typeof body === "string" ? configFromScript(body) : null;
        if (cfg) configs.push({ job: job.name, config: cfg });
      }
      if (/playwright\s+test\b/.test(cmd)) {
        const m = /--config(?:=|\s+)([^\s'"]+)/.exec(cmd);
        if (m) configs.push({ job: job.name, config: m[1] });
      }
    }
  }
  return { configs, disabledJobs };
}

function resolveConfig(root, cfg) {
  return resolve(join(root, WEB_REL), cfg);
}

/**
 * 判据本体。返回 `{ structure, problems, counts, manual }`。
 * structure = 判据不可信（事实源缺失 / 扫描面塌方）；problems = 接线漂移。
 */
export function check({ root = process.cwd() } = {}) {
  const structure = [];
  const problems = [];
  const counts = { specs: 0, ci: 0, headerSkip: 0, manual: 0 };
  const manualRows = [];

  let pkg;
  try {
    pkg = JSON.parse(readFileSync(join(root, PKG_REL), "utf8"));
  } catch (error) {
    structure.push(`读不到/解析不了 ${PKG_REL}（${error.code ?? error.message}）—— 无法核对 CI 调用的 npm script。`);
    return { structure, problems, counts, manual: manualRows };
  }

  let manual;
  try {
    manual = readManual(root);
  } catch (error) {
    structure.push(`读不到/解析不了 ${MANUAL_REL}（${error.code ?? error.message}）—— 存量 skip 登记面失效。`);
    return { structure, problems, counts, manual: manualRows };
  }

  const e2eAbs = join(root, E2E_REL);
  let specs;
  try {
    specs = readdirSync(e2eAbs).filter((f) => f.endsWith(".spec.ts")).sort();
  } catch (error) {
    structure.push(`读不到目录 ${E2E_REL}（${error.code ?? error.message}）—— 扫描面为 0（不是「没有孤儿」）。`);
    return { structure, problems, counts, manual: manualRows };
  }
  counts.specs = specs.length;
  if (specs.length === 0) structure.push(`${E2E_REL} 下一个 *.spec.ts 都没扫到 —— 路径或后缀变了。`);
  else if (specs.length < MIN_SPECS) structure.push(`只扫到 ${specs.length} 个 *.spec.ts（下界 ${MIN_SPECS}）—— 扫描面塌方，判据不可信。`);

  let ciConfigs;
  let disabledJobs;
  try {
    ({ configs: ciConfigs, disabledJobs } = collectCiConfigs(root, pkg));
  } catch (error) {
    structure.push(`${error.message} —— 无法验证是否被 CI 执行。`);
    return { structure, problems, counts, manual: manualRows };
  }
  /*
   * `if: false` 的 job 是**明写着永不跑**：它执行的 spec 一个都不算接线。
   * R20 复核实测：给 `admin-web-browser-e2e` 加 `if: false` 后守卫仍报 `ci:6` 全绿。
   */
  for (const { job, condition } of disabledJobs) {
    structure.push(
      `CI job "${job}" 的 if: ${condition} 是常量假值 —— 该 job 永不执行，` +
        `它跑的 spec 不算「已接线」（删掉 job 或改成真实条件，别用 if: false 关灯）。`,
    );
  }
  if (ciConfigs.length === 0) {
    structure.push(`${CI_REL} 里解析不到任何 admin-web Playwright 执行点 —— 「0 个未接线」不代表接好了。`);
  }

  const configCache = new Map();
  const coverage = new Map();
  for (const { job, config } of ciConfigs) {
    const abs = resolveConfig(root, config);
    if (!existsSync(abs)) {
      problems.push({ kind: "missing-config", items: [`${job} → ${config}`] });
      continue;
    }
    if (!configCache.has(abs)) configCache.set(abs, readConfig(abs));
    const parsed = configCache.get(abs);
    for (const spec of specs) {
      if (configCovers(parsed, spec) && !coverage.has(spec)) coverage.set(spec, `${job} (${config})`);
    }
  }
  counts.ci = coverage.size;
  /*
   * CI 实跑覆盖率下界（R20 复核 P1）：文件都还在、只是 job 被拆掉/跳过时，
   * 分子会掉而分母不变 ⇒ 这条能抓住「接线面塌方」，MIN_SPECS 抓不住。
   */
  const ciFloor = Math.ceil(counts.specs * MIN_CI_RATIO);
  if (counts.specs >= MIN_SPECS && counts.ci < ciFloor) {
    structure.push(
      `CI 实跑覆盖只有 ${counts.ci}/${counts.specs} 个 spec，低于下界 ${ciFloor}` +
        `（${Math.round(MIN_CI_RATIO * 100)}%）—— 文件还在但 job 被拆/跳过，接线面塌了。`,
    );
  }

  const specSet = new Set(specs);
  for (const spec of specs) {
    const reason = headerSkipReason(readFileSync(join(e2eAbs, spec), "utf8"));
    if (coverage.has(spec)) continue;
    if (reason) {
      counts.headerSkip += 1;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(manual, spec)) {
      const row = manual[spec];
      const why = typeof row === "string" ? row : row?.why;
      if (typeof why !== "string" || why.trim().length < MIN_MANUAL_REASON) {
        problems.push({ kind: "manual-weak", items: [spec] });
      } else {
        counts.manual += 1;
        manualRows.push(`${spec} — ${why.trim()}`);
      }
      continue;
    }
    problems.push({ kind: "not-wired", items: [spec] });
  }

  for (const spec of Object.keys(manual)) {
    if (!specSet.has(spec)) problems.push({ kind: "manual-stale", items: [spec] });
    else if (coverage.has(spec)) problems.push({ kind: "manual-redundant", items: [spec] });
  }

  return { structure, problems, counts, manual: manualRows };
}

function argValue(argv, flag) {
  const eq = argv.find((a) => a.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  const at = argv.indexOf(flag);
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : null;
}

function render({ structure, problems, counts, manual }) {
  if (structure.length > 0) {
    console.error("✖ admin-web e2e 接线：结构错误（判据不可信，不是「全绿」）");
    for (const row of structure) console.error(`  · ${row}`);
    return 1;
  }
  if (problems.length > 0) {
    console.error(`✖ admin-web e2e 接线：${counts.specs} 个 spec 里有未接线/登记腐烂项`);
    for (const p of problems) {
      if (p.kind === "not-wired") {
        console.error(`  · ${p.items[0]} —— 既没有被任何 CI job 执行，也没有 CI-SKIP 头注/登记理由`);
      } else if (p.kind === "manual-stale") {
        console.error(`  · ${p.items[0]} —— 登记在 ${MANUAL_REL}，但文件不存在（陈旧登记，必须删除）`);
      } else if (p.kind === "manual-redundant") {
        console.error(`  · ${p.items[0]} —— 已接 CI，但仍登记在 ${MANUAL_REL}（棘轮：必须删除）`);
      } else if (p.kind === "manual-weak") {
        console.error(`  · ${p.items[0]} —— 登记理由少于 ${MIN_MANUAL_REASON} 字，等于没写`);
      } else if (p.kind === "missing-config") {
        console.error(`  · ${p.items[0]} —— CI 调用的 Playwright config 不存在`);
      }
    }
    return 1;
  }
  console.log(
    `✔ admin-web e2e 接线：${counts.specs} 个 spec 全部有归属` +
      `（CI job ${counts.ci} / 头注 CI-SKIP ${counts.headerSkip} / 显式登记 ${counts.manual}）`,
  );
  if (manual.length > 0) {
    console.log(`⚠ 不在 CI 跑的存量 spec ${manual.length} 份（每条都有 why，新增必须接 CI）：`);
    for (const row of manual) console.log(`  · ${row}`);
  }
  return 0;
}

// ── 自检：全部跑真脚本子进程（12 条）───────────────────────────────────────
/**
 * 夹具的扫描面必须**不低于** `MIN_SPECS`，否则「绿」是被下界挡出来的假象：
 * 一个 5 个 spec 的夹具在 27 的下界下永远结构红，测不到接线判据本身。
 */
const BULK_SPECS = Array.from({ length: 25 }, (_, i) => `bulk-${String(i).padStart(2, "0")}.spec.ts`);
const BASE_SPECS = ["foo.spec.ts", "bar.spec.ts", ...BULK_SPECS]; // 27 = MIN_SPECS

const FIXTURE_CI = (
  runs = ["npm run test:e2e:foo", "npm run test:e2e:bar", "npm run test:e2e:bulk"],
  jobLines = [],
) =>
  [
    "name: fixture",
    "on:",
    "  push:",
    "    branches: [develop]",
    "jobs:",
    "  admin-web-browser-e2e:",
    ...jobLines,
    "    runs-on: ubuntu-24.04",
    "    steps:",
    "      - run: npm ci",
    ...runs.map((r) => `      - run: ${r}`),
    "",
  ].join("\n");

const fixturePkg = () => ({
  name: "fixture-admin-web",
  private: true,
  scripts: {
    "test:e2e:foo": "playwright test --config=playwright.foo.config.ts",
    "test:e2e:bar": "playwright test --config=playwright.bar.config.ts",
    "test:e2e:bulk": "playwright test --config=playwright.bulk.config.ts",
  },
});

/** `body` 是 testMatch 的正则**体**（不含定界斜杠），这样 bulk 也能复用。 */
const fixtureConfig = (body, extra = "") =>
  [
    "import { defineConfig } from '@playwright/test';",
    "export default defineConfig({",
    "  testDir: './e2e',",
    `  testMatch: /${body}/,`,
    ...(extra ? [`  ${extra},`] : []),
    "});",
    "",
  ].join("\n");

const SKIP = "// CI-SKIP: 需要真实 PostgreSQL 与 admin-api，CI 夹具不提供";

const fixtureTree = ({
  specs = BASE_SPECS,
  skipSpecs = [],
  fooConfig = fixtureConfig(String.raw`e2e\/foo\.spec\.ts$`),
  bulkConfig = fixtureConfig(String.raw`e2e\/bulk-\d+\.spec\.ts$`),
  ci = FIXTURE_CI(),
  manual = { specs: {} },
  drop = [],
} = {}) => {
  const files = {
    [PKG_REL]: fixturePkg(),
    [CI_REL]: ci,
    [MANUAL_REL]: manual,
    [`${WEB_REL}/playwright.foo.config.ts`]: fooConfig,
    [`${WEB_REL}/playwright.bar.config.ts`]: fixtureConfig(String.raw`e2e\/bar\.spec\.ts$`),
    [`${WEB_REL}/playwright.bulk.config.ts`]: bulkConfig,
  };
  for (const spec of specs) {
    files[`${E2E_REL}/${spec}`] =
      skipSpecs.includes(spec) || spec.startsWith("skip-")
        ? `${SKIP}\n`
        : "import { test } from '@playwright/test';\n";
  }
  for (const f of drop) delete files[f];
  return files;
};

export function selftest() {
  const cases = [];
  const subprocess = (name, files, expect) => {
    cases.push({
      name,
      fn: () => {
        const repo = makeFixtureRepo(files, { prefix: "admin-web-e2e-wired-" });
        try {
          expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
            ...expect,
            withinMs: 2000,
            label: name,
          });
        } finally {
          repo.cleanup();
        }
      },
    });
  };

  subprocess(
    "① 干净夹具：27 个 CI spec + 1 头注 CI-SKIP + 1 登记 → 绿",
    fixtureTree({
      specs: [...BASE_SPECS, "skip-db.spec.ts", "manual-legacy.spec.ts"],
      manual: {
        specs: {
          "manual-legacy.spec.ts": "存量手工取证 spec，需要真实 PostgreSQL 与 admin-api，CI 夹具不提供",
        },
      },
    }),
    {
      code: 0,
      contains: ["29 个 spec 全部有归属", "CI job 27", "头注 CI-SKIP 1", "显式登记 1"],
      absent: ["未接线", "结构错误"],
    },
  );

  subprocess(
    "② 新增一个未接线 spec → 红并点名",
    fixtureTree({ specs: [...BASE_SPECS, "orphan.spec.ts"] }),
    {
      code: 1,
      contains: ["orphan.spec.ts", "既没有被任何 CI job 执行"],
      absent: ["全部有归属"],
    },
  );

  subprocess(
    "③ CI 删掉 bar 的执行命令 → 红（bar 变孤儿）",
    fixtureTree({ ci: FIXTURE_CI(["npm run test:e2e:foo", "npm run test:e2e:bulk"]) }),
    {
      code: 1,
      contains: ["bar.spec.ts", "既没有被任何 CI job 执行"],
      absent: ["全部有归属"],
    },
  );

  subprocess(
    "④ config 用 testIgnore 排除 foo → 红（被配置拾取 ≠ 被 CI 执行）",
    fixtureTree({
      fooConfig: fixtureConfig(
        String.raw`e2e\/foo\.spec\.ts$`,
        String.raw`testIgnore: [/e2e\/foo\.spec\.ts$/]`,
      ),
    }),
    {
      code: 1,
      contains: ["foo.spec.ts", "既没有被任何 CI job 执行"],
      absent: ["全部有归属"],
    },
  );

  subprocess(
    "⑤ 登记表写了已删除的 spec → 红（陈旧登记必须回收）",
    fixtureTree({
      manual: { specs: { "ghost.spec.ts": "这是一条足够长的陈旧登记理由，应该被判红" } },
    }),
    { code: 1, contains: ["ghost.spec.ts", "陈旧登记"], absent: ["全部有归属"] },
  );

  /*
   * ⑥ 是 **R20 复核 P1 的主回归用例**：修前 `MIN_SPECS = 5`，把 29 个 spec 删到 6 个
   * （且 6 个都接线）⇒ exit 0 全绿。修后下界是冻结棘轮 27 ⇒ 结构红。
   */
  subprocess(
    "⑥ 扫描面塌方（6 个 spec 全接线，原 29）→ 结构红（R20 前为绿）",
    fixtureTree({
      specs: ["foo.spec.ts", "bar.spec.ts", ...BULK_SPECS.slice(0, 4)],
    }),
    {
      code: 1,
      contains: ["结构错误", "只扫到 6 个 *.spec.ts", "下界 27"],
      absent: ["全部有归属"],
    },
  );

  subprocess("⑦ 事实源缺失（删 ci.yml）→ 结构红且不崩栈", fixtureTree({ drop: [CI_REL] }), {
    code: 1,
    contains: ["结构错误", "找不到 .github/workflows/ci.yml"],
    absent: ["全部有归属", "Error:", "\n    at "],
  });

  /*
   * ⑧/⑨ 是 P1 的另一半：`if:` 恒假 ⇒ 永不执行。修前 jobBlocks 完全不读 `if:`，
   * 实测给 job 加 `if: false` 仍报 `ci:6` 全绿；修后必须结构红且不算覆盖。
   */
  subprocess(
    "⑧ job 写 `if: false` → 结构红（永不执行的 job 不算覆盖）",
    fixtureTree({ ci: FIXTURE_CI(undefined, ["    if: false"]) }),
    {
      code: 1,
      contains: ["结构错误", "常量假值", "if: false", "永不执行"],
      absent: ["全部有归属"],
    },
  );

  subprocess(
    "⑨ job 写 `if: ${{ false }}` → 结构红",
    fixtureTree({ ci: FIXTURE_CI(undefined, ["    if: ${{ false }}"]) }),
    { code: 1, contains: ["常量假值", "${{ false }}"], absent: ["全部有归属"] },
  );

  subprocess(
    "⑨-b job 写 `if: \'\'`（空表达式）→ 结构红",
    fixtureTree({ ci: FIXTURE_CI(undefined, ["    if: \'\'"]) }),
    { code: 1, contains: ["常量假值", "永不执行"], absent: ["全部有归属"] },
  );

  /*
   * ⑩ 只测**覆盖率**判据：29 个 spec 全部有归属（2 个接 CI、27 个头注跳过），
   * 扫描面下界满足，但 ci/specs = 2/29 远低于 0.8 ⇒ 结构红。
   */
  subprocess(
    "⑩ 文件都在、CI 覆盖掉到 2/29 → 结构红（覆盖率下界）",
    fixtureTree({
      specs: [...BASE_SPECS, "skip-a.spec.ts", "skip-b.spec.ts"],
      skipSpecs: [...BULK_SPECS, "skip-a.spec.ts", "skip-b.spec.ts"],
      ci: FIXTURE_CI(["npm run test:e2e:foo", "npm run test:e2e:bar"]),
    }),
    {
      code: 1,
      contains: ["CI 实跑覆盖只有 2/29", "低于下界 24"],
      absent: ["全部有归属"],
    },
  );

  /*
   * ⑪ 控制组：`if:` 是**条件式**（不是常量假值）⇒ 照旧算覆盖、必须绿。
   * 没有这条，把 `isConstantFalsyCondition` 写成「有 if 就红」也能让 ⑧⑨ 通过。
   */
  subprocess(
    "⑪ job 写真实条件 `if: github.event_name != 'schedule'` → 仍绿（控制组）",
    fixtureTree({ ci: FIXTURE_CI(undefined, ["    if: github.event_name != 'schedule'"]) }),
    { code: 0, contains: ["CI job 27", "全部有归属"], absent: ["结构错误", "常量假值"] },
  );

  return reportCases(cases, { title: "check-admin-web-e2e-wired selftest" });
}

function main(argv) {
  if (argv.includes("--selftest")) {
    process.exit(selftest() > 0 ? 1 : 0);
  }
  const root = resolve(argValue(argv, "--root") ?? process.cwd());
  process.exit(render(check({ root })));
}

if (isMainEntry(import.meta.url)) main(process.argv.slice(2));
