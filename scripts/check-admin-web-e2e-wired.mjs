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
 *     逐个 spec 真匹配。**静态结构解析**（不执行配置，避免 webServer 等副作用）：
 *     支持多行/单行 `defineConfig`、`module.exports`、`...base`（同文件 const /
 *     import default / require 相对路径）；`testMatch` 必须显式且可解析，
 *     `testIgnore` 同样不得是动态表达式。解析不出 ⇒ **结构红**，绝不当「全绿」——
 *     否则一次 prettier 折叠或抽公共 base 就能让守卫永久假绿（R23 P1-A）。
 *
 * ## 自检（`--selftest`，全部真子进程）
 *
 * 26 条：干净夹具绿、新增未接线 spec 红、删 CI 命令红、testIgnore 排除红、
 * 登记表陈旧红、扫描面塌方红、事实源缺失红、job/step 级 `if:` 常量假值红、
 * YAML 等价写法（`if :` / `"if":` / 锚点 / 块标量）红、无关 job 误红控制组、
 * 精确归属等式与 4 类绕过回归、非 push-only 红灯与 `CI-SKIP-NONPUSH` 豁免、
 * `schedule || github.ref==develop` 的 push 可执行控制组；R23 P1-A 3 条：
 * 单行 defineConfig / `...base` 组合式 / 不可解析 testIgnore。每条断言退出码 + 关键文本。
 *
 * ## 扫描面与归属等式（R21 复核 P1 的修法）
 *
 * 早先 `MIN_SPECS = 5` 对 29 个 spec 形同虚设：删掉 23 个已接 CI 的 spec、只留 6 个
 * 全接线的，仍然 exit 0。修法是把下界做成**冻结棘轮**（按当前实测数定，不随扫描
 * 结果联动——联动就是「删文件自动降下界」= 静默塌方）。
 *
 * 比例下界（`ci / specs >= 0.8`）本身仍有 20% 的漏网：新增 1 个未接线 spec 或
 * 停掉 1 个 step，比例仍可能 ≥ 0.8。R21 复核因此改成**精确等式**：
 *
 *   实际 spec 数 == CI 实跑数 + 头注 CI-SKIP 数 + 非 push 跳过数 + 手工登记数
 *
 * 并冻结手工登记表上限 `MAX_MANUAL_SPECS = 5`（只许减不许增）：新增 spec 要么真接
 * CI，要么只能从存量登记表里挪名额，不能靠「再往 JSON 里加一条」变绿。`MIN_SPECS`
 * 继续兜住「删 spec 后分子分母一起降」的塌方。
 *
 * ## `if:` 解析（同一个 P1 的另一半）
 *
 * **job 级与 step 级** `if:` 都解析。常量假值（`false` / `0` / `''` / `null` /
 * `${{ false }}` / `false && …`）⇒ 该执行点永不跑，它执行的 spec **不算覆盖**，
 * 并且结构红。解析面覆盖 YAML 等价写法：`if :`（冒号前空格）、`"if":` / `'if':`
 * （引号键）、`if: &anchor false`（锚点）与 `if: *anchor`（别名）、`if: >-` / `if: |`
 * （块标量）。作用域严格按「它所在的那个 job/step」：无关 job 的 `if: false`
 * 不误红；同一个 job 里其他 step 的 `if: true` 也不受牵连。
 * 非恒假的表达式（`github.event_name != 'schedule'` 之类）照旧算覆盖：静态判据
 * 不替 CI 求值，只拒绝「明写着永不跑」。
 *
 * ## 非 push 条件（R22/task-90：R21 登记的残余）
 *
 * R21 把 `if: github.event_name == 'workflow_dispatch'` 也当「可能执行」⇒ 算覆盖，
 * 但这种 job **push 时一定不跑**，等于「写了但平时不跑」。R22 实测真实 `ci.yml`
 * （2026-12-04）：`if:` 共 54 处；job 级「非 push-only」7 个（`!= 'push'` 1、
 * `== 'pull_request'` 1、PR+dispatch 4、schedule+dispatch 1），但它们都**不执行
 * admin-web Playwright**；真正跑 admin-web Playwright 的 4 个 job（`e2e-full` /
 * `north-star-real-e2e` / `admin-web-browser-e2e` / `admin-web-e2e-authoritative`）
 * 全部是 `!= 'schedule'` ⇒ **push 会跑**。所以收紧后当前受影响 spec = **0 条**，
 * 不会误红任何合法接线；仍值得修，因为这是未来新增手动 job 的静默盲区。
 *
 * 保守判定 {@link isNonPushCondition}：只解析**完整**的布尔式，且表达式中只允许
 * `github.event_name` 比较 + `&&` / `||` / `!` / 括号；代入 `event_name='push'`
 * 求值为 false 才算非 push。出现 `github.ref` / `matrix.*` / `always()` 等任何
 * 其它变量 ⇒ 一律当「可能 push」（宁漏判不误红，控制组 ㉑ 钉住）。
 * 被非 push 执行点覆盖的 spec 必须写头注 `CI-SKIP-NONPUSH: <≥8 字理由>` 才计入
 * 归属；守卫还会核对该 spec **真的**被某个非 push job/step 执行，防止用它绕过接线。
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
import { regexEnd, stripComments } from "./lib/strip-comments.mjs";
import { isMainEntry } from "./lib/script-entry.mjs";

printCoverageBanner(import.meta.url, "subprocess");

const SELF = fileURLToPath(import.meta.url);
export const WEB_REL = "apps/admin-web";
export const E2E_REL = "apps/admin-web/e2e";
export const PKG_REL = "apps/admin-web/package.json";
export const CI_REL = ".github/workflows/ci.yml";
export const MANUAL_REL = "scripts/admin-web-e2e-manual.json";
/**
 * 扫描面下界（**冻结棘轮**）：2026-12-04 实测 30 份（干净 HEAD；当前工作树 +1 个
 * 未提交 R21 spec 时为 31），下界 = 冻结实测值 30。
 *
 * 为什么不写成「扫到的数量 × 0.9」：那是**自毁**的——删掉 23 个 spec 后
 * 「6 ≥ 6 × 0.9」依然成立，塌方照样绿（R20 复核实测的正是这个形态）。下界必须
 * 与本次扫描结果无关；确属有意删除 spec 时，同步下调本常量并在提交说明里写明。
 */
export const MIN_SPECS = 30;
/**
 * 手工登记表上限（**冻结棘轮**）：当前 `scripts/admin-web-e2e-manual.json` 实测 5 条。
 *
 * R21 复核实测：比例下界允许「新增 1 个已登记未接线 spec」仍绿（30→31，25/31=0.806）。
 * 精确等式若用**实时**登记数，同样会被「顺便往 JSON 加一条」重装下界。故把存量
 * 手工豁免冻结成上限：只许随着真接线而减少，不允许新增。新增 spec 必须接 CI。
 */
export const MAX_MANUAL_SPECS = 5;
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

/**
 * 匹配 YAML 的 `if` 键：`if:` / `if :` / `"if":` / `'if':`，也允许列表项前缀 `- `。
 *
 * `keyIndent` 是 **`if` 键本身的缩进**（`      - if:` 的键缩进是 8，不是 6），
 * 这样 job 属性（4）与 step 属性（8）可以用同一个解析器且不会串层。
 */
const IF_KEY_RE = /^(\s*)(?:-\s+)?(?:"if"|'if'|if)\s*:\s*(.*)$/;

function lineIndent(line) {
  return (line.match(/^ */) ?? [""])[0].length;
}

function parseIfKeyLine(line) {
  const m = IF_KEY_RE.exec(line);
  if (!m) return null;
  const leading = m[1].length;
  const keyIndent = leading + (line.trimStart().startsWith("- ") ? 2 : 0);
  return { keyIndent, value: m[2].trim() };
}

/**
 * 收集块标量 / 锚点后续缩进块（`if: >-` 的 `false`、`if: &x` 的下一行值）。
 * 只做判据需要的最小子集：按缩进收行，`>` 折叠成空格、`|` 保留换行。
 */
function collectIndentedScalar(lines, startIdx, keyIndent, indicator = "") {
  const parts = [];
  for (let j = startIdx + 1; j < lines.length; j += 1) {
    const line = lines[j];
    if (!line.trim()) {
      parts.push("");
      continue;
    }
    if (lineIndent(line) <= keyIndent) break;
    parts.push(line.trim());
  }
  while (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  return parts.join(indicator.startsWith("|") ? "\n" : " ").trim();
}

/** 收集整份 YAML 的锚点 `&name <value>`（`if: *name` 别名解析用）。 */
export function collectYamlAnchors(text) {
  const anchors = new Map();
  const lines = stripYamlComments(text).split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const m = /&([A-Za-z0-9_-]+)(?:\s+(.*))?$/.exec(lines[i]);
    if (!m) continue;
    let value = (m[2] ?? "").trim();
    if (!value || /^[|>][+-]?\d*$/.test(value)) {
      value = collectIndentedScalar(lines, i, lineIndent(lines[i]), value);
    }
    anchors.set(m[1], value);
  }
  return anchors;
}

/**
 * 解析一条 `if:` 的 YAML 值：支持 `false` / 引号 / `${{ … }}` / 锚点 / 别名 /
 * `>` `|` 块标量。返回值统一是字符串，交给 {@link isConstantFalsyCondition}。
 */
export function parseIfValue(lines, index, keyIndent, anchors = new Map()) {
  const parsed = parseIfKeyLine(lines[index]);
  let value = parsed?.value ?? "";
  const block = /^([|>][+-]?\d*)(?:\s+.*)?$/.exec(value);
  if (block) return collectIndentedScalar(lines, index, keyIndent, block[1]);
  const anchored = /^&([A-Za-z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(value);
  if (anchored) {
    value = (anchored[2] ?? "").trim();
    if (!value) value = collectIndentedScalar(lines, index, keyIndent, "");
    anchors.set(anchored[1], value);
    return value;
  }
  const alias = /^\*([A-Za-z0-9_-]+)$/.exec(value);
  if (alias) return anchors.get(alias[1]) ?? value;
  // YAML 显式 tag：`!!bool false` / `!!str "false"`。
  value = value.replace(/^!![A-Za-z0-9_-]+\s+/, "").trim();
  return value;
}

/** 取 job 块里 job 级 `if:` 的值（job 属性缩进 = 4 空格；无则 null）。 */
export function jobCondition(jobLines, anchors = new Map()) {
  for (let i = 1; i < jobLines.length; i += 1) {
    const parsed = parseIfKeyLine(jobLines[i]);
    if (!parsed || parsed.keyIndent !== 4) continue;
    return parseIfValue(jobLines, i, parsed.keyIndent, anchors);
  }
  return null;
}

/** GHA 里恒假的字面量（YAML 解析后 false / 0 / '' / null，`~` 是 null 的别名）。 */
const FALSY_LITERALS = new Set(["false", "0", "null", "~"]);

/**
 * `if:` 是否**恒假**（该 job/step 永不执行）。
 *
 * 只认常量假值，不做表达式求值：`false` / `0` / `''` / `null` / `${{ false }}` /
 * `false && …` / `!true`。像 `github.event_name != 'schedule'` 这种条件式照旧
 * 算「可能执行」——静态判据不替 CI 求值，只拒绝**明写着永不跑**的执行点。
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

/**
 * `if:` 是否**只在非 push 事件**上执行（push 时一定不跑）。
 *
 * 只做**保守的静态判定**：把表达式完整解析成只由 `github.event_name` 比较、
 * `&&` / `||` / `!` / 括号组成的布尔式，然后代入 `github.event_name = 'push'`
 * 求值；只有求值为 false 才认定「非 push」。任何包含其它变量（`github.ref`、
 * `matrix.*`、`always()` 等）的表达式一律返回 false（视为可能在 push 跑），
 * 宁可漏判也不误红——这是本守卫的保守边界。
 *
 * 能识别的典型形态：`github.event_name == 'workflow_dispatch'`、
 * `== 'schedule'`、`== 'pull_request'`、`!= 'push'` 及其 `||` 组合。
 */
export function isNonPushCondition(raw) {
  if (typeof raw !== "string") return false;
  let v = raw.trim();
  if (!v) return false;
  const wrapped = /^\$\{\{([\s\S]*)\}\}$/.exec(v);
  if (wrapped) v = wrapped[1].trim();
  const quoted = /^(['"])([\s\S]*)\1$/.exec(v);
  if (quoted) v = quoted[2].trim();
  if (!v) return false;

  const tokens = [];
  let i = 0;
  while (i < v.length) {
    const c = v[i];
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    if (v.startsWith("&&", i) || v.startsWith("||", i) || v.startsWith("==", i) || v.startsWith("!=", i)) {
      tokens.push(v.slice(i, i + 2));
      i += 2;
      continue;
    }
    if (c === "(" || c === ")" || c === "!") {
      tokens.push(c);
      i += 1;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < v.length && v[j] !== c) j += 1;
      if (j >= v.length) return false;
      tokens.push({ string: v.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    const ident = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(v.slice(i));
    if (ident) {
      tokens.push({ ident: ident[0] });
      i += ident[0].length;
      continue;
    }
    return false; // 出现不认识的字符 ⇒ 不替 CI 猜
  }

  let pos = 0;
  const fail = () => {
    throw new Error("unsupported");
  };
  const parseOr = () => {
    let left = parseAnd();
    while (tokens[pos] === "||") {
      pos += 1;
      const right = parseAnd();
      left = left || right;
    }
    return left;
  };
  const parseAnd = () => {
    let left = parseUnary();
    while (tokens[pos] === "&&") {
      pos += 1;
      const right = parseUnary();
      left = left && right;
    }
    return left;
  };
  const parseUnary = () => {
    if (tokens[pos] === "!") {
      pos += 1;
      return !parseUnary();
    }
    return parsePrimary();
  };
  const parsePrimary = () => {
    if (tokens[pos] === "(") {
      pos += 1;
      const value = parseOr();
      if (tokens[pos] !== ")") fail();
      pos += 1;
      return value;
    }
    const left = tokens[pos];
    if (!left || typeof left !== "object" || left.ident !== "github.event_name") fail();
    pos += 1;
    const op = tokens[pos];
    if (op !== "==" && op !== "!=") fail();
    pos += 1;
    const right = tokens[pos];
    if (!right || typeof right !== "object" || typeof right.string !== "string") fail();
    pos += 1;
    return op === "==" ? "push" === right.string : "push" !== right.string;
  };

  try {
    const result = parseOr();
    return pos === tokens.length && result === false;
  } catch {
    return false;
  }
}

/** 取一个 job 块里所有 `run:` 命令（含 `run: |` 的后续缩进块）——扁平兜底。 */
export function runCommands(jobLines) {
  const out = [];
  for (let i = 0; i < jobLines.length; i += 1) {
    const m = /^\s*(?:-\s*)?run:\s*(.*)$/.exec(jobLines[i]);
    if (!m) continue;
    const value = m[1].trim();
    const block = /^([|>][+-]?\d*)(?:\s+.*)?$/.exec(value);
    if (!block) {
      if (value) out.push(value);
      continue;
    }
    const baseIndent = lineIndent(jobLines[i]);
    for (let j = i + 1; j < jobLines.length; j += 1) {
      const indent = lineIndent(jobLines[j]);
      if (jobLines[j].trim() && indent <= baseIndent) break;
      if (jobLines[j].trim()) out.push(jobLines[j].trim());
      i = j;
    }
  }
  return out;
}

/**
 * 把 job 块拆成 step，保留每个 step 自己的 `if:`。
 *
 * 关键点（R21 复核）：step 的 `if: false` 只影响**这个 step**，不能因为某个无关
 * step/job 关了就把整个 job（或别的 job）判红。`steps:` 必须是 job 属性缩进 4，
 * step 列表项必须在 6，step 属性在 8。
 */
export function parseStepBlocks(jobLines, anchors = new Map()) {
  const stepsIdx = jobLines.findIndex((line) => /^ {4}steps:\s*$/.test(line));
  if (stepsIdx < 0) return null;
  const raw = [];
  let current = null;
  for (let i = stepsIdx + 1; i < jobLines.length; i += 1) {
    const line = jobLines[i];
    if (!line.trim()) continue;
    const indent = lineIndent(line);
    if (indent <= 4) break;
    if (/^ {6}-(?:\s|$)/.test(line)) {
      if (current) raw.push(current);
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) raw.push(current);
  return raw.map((stepLines) => parseStepBlock(stepLines, anchors));
}

function parseStepBlock(stepLines, anchors) {
  let name = null;
  for (const line of stepLines) {
    const m = /^\s*(?:-\s+)?name\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const keyIndent = lineIndent(line) + (line.trimStart().startsWith("- ") ? 2 : 0);
    if (keyIndent === 8) {
      name = m[1].trim();
      break;
    }
  }
  let condition = null;
  for (let i = 0; i < stepLines.length; i += 1) {
    const parsed = parseIfKeyLine(stepLines[i]);
    if (!parsed || parsed.keyIndent !== 8) continue;
    condition = parseIfValue(stepLines, i, parsed.keyIndent, anchors);
    break;
  }
  const commands = [];
  for (let i = 0; i < stepLines.length; i += 1) {
    const m = /^(\s*)(?:-\s+)?run\s*:\s*(.*)$/.exec(stepLines[i]);
    if (!m) continue;
    const keyIndent = m[1].length + (stepLines[i].trimStart().startsWith("- ") ? 2 : 0);
    if (keyIndent !== 8) continue;
    const value = m[2].trim();
    const block = /^([|>][+-]?\d*)(?:\s+.*)?$/.exec(value);
    if (block) commands.push(collectIndentedScalar(stepLines, i, keyIndent, block[1]));
    else if (value) commands.push(value);
  }
  return { name, condition, commands };
}

/** 一个 `run:` 命令会执行的 Playwright config（npm script 间接调用 + 直接调用）。 */
function commandPlaywrightConfigs(cmd, pkg) {
  const out = [];
  for (const m of cmd.matchAll(/npm run ([\w:-]+)/g)) {
    const body = pkg.scripts?.[m[1]];
    const cfg = typeof body === "string" ? configFromScript(body) : null;
    if (cfg) out.push(cfg);
  }
  if (/playwright\s+test\b/.test(cmd)) {
    const m = /--config(?:=|\s+)([^\s'"]+)/.exec(cmd);
    if (m) out.push(m[1]);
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

class ConfigParseError extends Error {}

/**
 * 找 `text[openIdx] === "{"` 配对的 `}`（跳过字符串字面量；调用前已剥注释）。
 *
 * 正则里的 `{n}` 量词虽然也会被计数，但 `{`/`}` 成对出现，不影响对象边界；
 * 字符串里的花括号必须先跳过，否则 `'use {x}'` 这类值会把深度算坏。
 */
function findObjectEnd(text, openIdx) {
  let depth = 0;
  let quote = null;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function noteMemberToken(state, ch) {
  if (/\s/.test(ch)) return;
  if (/[A-Za-z0-9_$]/.test(ch)) {
    state.prevWord = /[A-Za-z0-9_$]/.test(state.prevChar) ? state.prevWord + ch : ch;
  } else {
    state.prevWord = "";
  }
  state.prevChar = ch;
}

/** 按**顶层**逗号切对象成员（跳过字符串 / 正则 / 嵌套括号）。 */
function splitConfigMembers(text) {
  const out = [];
  let current = "";
  let depth = 0;
  let quote = null;
  const state = { prevChar: "", prevWord: "" };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === "\\") {
        current += text[(i += 1)] ?? "";
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "/") {
      const end = regexEnd(text, i, state);
      if (end > i) {
        current += text.slice(i, end);
        i = end - 1;
        state.prevChar = "/";
        state.prevWord = "";
        continue;
      }
    }
    if ("([{".includes(ch)) depth += 1;
    else if (")]}".includes(ch)) depth -= 1;
    if (ch === "," && depth === 0) {
      out.push(current);
      current = "";
      continue;
    }
    current += ch;
    noteMemberToken(state, ch);
  }
  if (current.trim()) out.push(current);
  return out;
}

/** 取配置文件导出的对象体：`defineConfig({...})` / `module.exports = {...}` / `export default {...}`。 */
function extractConfigObject(src) {
  const direct = [
    [/defineConfig\s*\(\s*\{/, "defineConfig({...})"],
    [/module\.exports\s*=\s*\{/, "module.exports = {...}"],
    [/export\s+default\s*\{/, "export default {...}"],
  ];
  for (const [re, label] of direct) {
    const m = re.exec(src);
    if (!m) continue;
    const open = src.indexOf("{", m.index);
    const end = findObjectEnd(src, open);
    if (end < 0) throw new ConfigParseError(`${label} 的对象字面量没有闭合`);
    return src.slice(open + 1, end);
  }
  // `const config = defineConfig({...}); export default config;`
  const exported = /export\s+default\s+([A-Za-z_$][\w$]*)\s*;?/.exec(src);
  if (exported) {
    const bound = new RegExp(
      `(?:const|let|var)\\s+${exported[1]}\\s*=\\s*(?:defineConfig\\s*\\(\\s*)?\\{`,
    ).exec(src);
    if (bound) {
      const open = src.indexOf("{", bound.index);
      const end = findObjectEnd(src, open);
      if (end < 0) throw new ConfigParseError(`export default ${exported[1]} 的对象字面量没有闭合`);
      return src.slice(open + 1, end);
    }
  }
  throw new ConfigParseError(
    "找不到 defineConfig({...}) / module.exports = {...} / export default {...}",
  );
}

function resolveImportFile(spec, baseDir) {
  if (!spec.startsWith(".")) return null;
  const base = resolve(baseDir, spec);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.mts`,
    `${base}.cts`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.cjs`,
    join(base, "index.ts"),
    join(base, "index.js"),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new ConfigParseError(`import 的 config 文件不存在：${spec}`);
}

/** 解析 `...base` 的展开目标（对象字面量 / 同文件 const / import default / require）。 */
function resolveObjectExpression(expr, ctx) {
  const value = expr.trim();
  if (value.startsWith("{")) {
    const end = findObjectEnd(value, 0);
    if (end < 0) throw new ConfigParseError(`展开对象没有闭合：${value.slice(0, 60)}`);
    return parseConfigObject(value.slice(1, end), ctx);
  }
  const name = /^([A-Za-z_$][\w$]*)$/.exec(value);
  if (!name) return null;
  const ident = name[1];
  const bound = new RegExp(
    `(?:const|let|var)\\s+${ident}\\s*=\\s*(?:defineConfig\\s*\\(\\s*)?\\{`,
  ).exec(ctx.src);
  if (bound) {
    const open = ctx.src.indexOf("{", bound.index);
    const end = findObjectEnd(ctx.src, open);
    if (end < 0) throw new ConfigParseError(`展开目标 ${ident} 的对象字面量没有闭合`);
    return parseConfigObject(ctx.src.slice(open + 1, end), ctx);
  }
  const imported = new RegExp(
    `import\\s+${ident}\\s*(?:,\\s*\\{[^}]*\\})?\\s+from\\s+["']([^"']+)["']`,
  ).exec(ctx.src);
  if (imported) {
    const abs = resolveImportFile(imported[1], ctx.baseDir);
    if (abs) return parseConfigFile(abs, ctx.seen);
  }
  const required = new RegExp(
    `(?:const|let|var)\\s+${ident}\\s*=\\s*require\\(\\s*["']([^"']+)["']\\s*\\)`,
  ).exec(ctx.src);
  if (required) {
    const abs = resolveImportFile(required[1], ctx.baseDir);
    if (abs) return parseConfigFile(abs, ctx.seen);
  }
  return null;
}

/** 解析一个 config 对象体，返回 `{testMatch, testIgnore}`（null = 未声明）。 */
function parseConfigObject(objectText, ctx) {
  const out = { testMatch: null, testIgnore: null };
  for (const rawMember of splitConfigMembers(objectText)) {
    const member = rawMember.trim();
    if (!member) continue;
    if (member.startsWith("...")) {
      const spread = resolveObjectExpression(member.slice(3).trim(), ctx);
      if (spread === null) {
        throw new ConfigParseError(`无法解析展开 ...${member.slice(3).trim()}（只认对象字面量/const/import default）`);
      }
      if (spread.testMatch !== null) out.testMatch = spread.testMatch;
      if (spread.testIgnore !== null) out.testIgnore = spread.testIgnore;
      continue;
    }
    const m = /^([A-Za-z_$][\w$]*|["'][^"']+["'])\s*:\s*([\s\S]*)$/.exec(member);
    if (!m) continue;
    const key = m[1].replace(/^["']|["']$/g, "");
    if (key !== "testMatch" && key !== "testIgnore") continue;
    out[key] = parsePatternList(m[2].trim().replace(/;$/, ""), ctx, `${ctx.file} 的 ${key}`);
  }
  return out;
}

/** 解析 testMatch/testIgnore 的值：单个字面量或数组；任何动态写法都抛结构错。 */
function parsePatternList(value, ctx, label) {
  const text = value.trim().replace(/;$/, "").trim();
  if (text.startsWith("[")) {
    if (!text.endsWith("]")) throw new ConfigParseError(`${label} 的数组没有闭合：${JSON.stringify(text)}`);
    const members = splitConfigMembers(text.slice(1, -1))
      .map((m) => m.trim())
      .filter(Boolean);
    if (members.length === 0) return [];
    return members.flatMap((m) => parsePatternList(m, ctx, label));
  }
  return [parseLiteralPattern(text, ctx, label)];
}

function parseLiteralPattern(text, ctx, label) {
  const value = text.trim().replace(/,$/, "").trim();
  if (!value) throw new ConfigParseError(`${label} 为空`);
  if (value.startsWith("/")) {
    const end = regexEnd(value, 0, { prevChar: ":", prevWord: "" });
    if (end < 0) throw new ConfigParseError(`${label} 的正则字面量不完整：${JSON.stringify(value)}`);
    const flags = /^[a-z]*/.exec(value.slice(end))?.[0] ?? "";
    const rest = value.slice(end + flags.length).trim();
    if (rest) throw new ConfigParseError(`${label} 的正则后还有表达式：${JSON.stringify(rest)}`);
    return { kind: "regex", body: value.slice(1, end - 1), flags };
  }
  if (value[0] === '"' || value[0] === "'" || value[0] === "`") {
    const quote = value[0];
    let i = 1;
    let body = "";
    for (; i < value.length; i += 1) {
      if (value[i] === "\\") {
        body += value[i] + (value[i + 1] ?? "");
        i += 1;
        continue;
      }
      if (value[i] === quote) break;
      body += value[i];
    }
    if (i >= value.length) throw new ConfigParseError(`${label} 的字符串字面量没有闭合`);
    if (value.slice(i + 1).trim()) {
      throw new ConfigParseError(`${label} 的字符串后还有表达式：${JSON.stringify(value.slice(i + 1).trim())}`);
    }
    return { kind: "glob", body };
  }
  const ident = /^([A-Za-z_$][\w$]*)$/.exec(value);
  if (ident) {
    const bound = new RegExp(`(?:const|let|var)\\s+${ident[1]}\\s*=\\s*([^;]+)`).exec(ctx.src);
    if (bound) return parsePatternList(bound[1], ctx, label);
  }
  throw new ConfigParseError(`${label} 的值无法解析为 Playwright 匹配模式（${JSON.stringify(value)}）`);
}

/** 解析一个 config 文件（递归入口；`seen` 防 import 循环）。 */
function parseConfigFile(absPath, seen) {
  const file = resolve(absPath);
  if (seen.has(file)) throw new ConfigParseError(`配置循环引用：${file}`);
  seen.add(file);
  try {
    // 必须先剥注释：注释里写 `// testMatch: /.*/` 不是声明，否则一行注释就能关灯。
    const src = stripComments(readFileSync(file, "utf8"));
    return parseConfigObject(extractConfigObject(src), { baseDir: dirname(file), src, seen, file });
  } finally {
    seen.delete(file);
  }
}

/**
 * 读一份 Playwright config 的 testMatch / testIgnore。
 *
 * R23/P1-A：解析不到 testMatch 绝不能当成「全收」——单行 defineConfig、`...base`
 * 组合式配置一次格式化/重构就会让旧实现恒绿。这里做**静态结构解析**（不执行
 * 配置代码；`playwright.*.config.ts` 在 Node 26 上也未必能 require，且执行配置
 * 会带上 webServer 等副作用）：
 *   · 支持多行 / 单行 `defineConfig({...})`、`module.exports = {...}`；
 *   · 支持 `...base` 展开（同文件 const / import default / require 相对路径）；
 *   · `testMatch` / `testIgnore` 的值只认正则字面量、字符串字面量与数组；
 *     动态写法（函数调用、模板插值、`process.env`）一律抛错 ⇒ 调用方结构红。
 */
export function readConfig(absPath) {
  const parsed = parseConfigFile(absPath, new Set());
  if (parsed.testMatch === null || parsed.testMatch.length === 0) {
    throw new ConfigParseError(
      "没有可解析的 testMatch（Playwright 缺省 testMatch 等于全收；守卫不允许把「解析不到」当成「覆盖全部 spec」）",
    );
  }
  return { testMatch: parsed.testMatch, testIgnore: parsed.testIgnore ?? [] };
}

export function configCovers(config, spec, webRel = WEB_REL) {
  // 防御：即使调用方漏看解析错误，也绝不把 null 当成「覆盖全部」。
  if (config.testMatch === null || config.testMatch === undefined) return false;
  const targets = [`e2e/${spec}`, `${webRel}/e2e/${spec}`];
  const hit = (patterns) =>
    targets.some((target) => patterns.some((p) => toRegExp(p).test(target)));
  if (config.testIgnore.length > 0 && hit(config.testIgnore)) return false;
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

/**
 * 非 push-only 的显式豁免：`CI-SKIP-NONPUSH: <≥8 字理由>`。
 *
 * 语义与 `CI-SKIP` 不同：spec **确实会被某个 CI job 执行**，只是那个 job 的
 * `if:` 决定了 push 时永远不跑（手动/定时/PR-only）。只有守卫确认该 spec 真被
 * 非 push 执行点覆盖时才承认这条头注——防止把「完全没接线」伪装成「只是非 push」。
 */
export function headerNonPushReason(src) {
  const header = String(src).split("\n").slice(0, HEADER_LINES).join("\n");
  const marked = /CI-SKIP-NONPUSH\s*[:：]\s*([^\n]+)/.exec(header);
  if (!marked) return null;
  const reason = marked[1].replace(/\*\/\s*$/, "").replace(/^\s*[*/-]+\s*/, "").trim();
  return reason.length >= MIN_REASON ? reason : null;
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
 * 返回 `{ configs, disabled, nonPush }`：`configs` = `[{job, config}]`（只含**push
 * 可执行**的 job/step）；`disabled` = `[{scope, job, step?, condition}]`（`if:` 恒假 ⇒
 * 永不执行，调用方必须判红且**不得**把这些执行点算作覆盖）；`nonPush` = 结构相同的
 * 条目（额外带 `configs`）——只在非 push 事件执行，不算 push 覆盖，由调用方交给
 * `CI-SKIP-NONPUSH` 豁免通道或判红。
 *
 * R21 复核修正：只登记**真的跑 admin-web Playwright** 的禁用执行点。无关 job
 * （docs/lint）写 `if: false` 不误红；同一个 job 里某个无关 step 写 `if: false`
 * 也不影响其他 step 的覆盖率。
 */
export function collectCiConfigs(root, pkg) {
  const ciAbs = join(root, CI_REL);
  if (!existsSync(ciAbs)) throw new Error(`找不到 ${CI_REL}`);
  const text = readFileSync(ciAbs, "utf8");
  const anchors = collectYamlAnchors(text);
  const configs = [];
  const disabled = [];
  const nonPush = [];
  const addDisabled = (entry) => {
    if (disabled.some((d) => d.scope === entry.scope && d.job === entry.job && d.step === entry.step)) return;
    disabled.push(entry);
  };
  const addNonPush = (entry) => {
    if (nonPush.some((d) => d.scope === entry.scope && d.job === entry.job && d.step === entry.step)) return;
    nonPush.push(entry);
  };
  for (const job of jobBlocks(text)) {
    const condition = jobCondition(job.lines, anchors);
    const jobDisabled = isConstantFalsyCondition(condition);
    const jobNonPush = !jobDisabled && isNonPushCondition(condition);
    const steps = parseStepBlocks(job.lines, anchors);
    const entries = steps ?? [{ name: null, condition: null, commands: runCommands(job.lines) }];
    for (const step of entries) {
      const stepDisabled = !jobDisabled && isConstantFalsyCondition(step.condition);
      const stepNonPush = !jobDisabled && !stepDisabled && !jobNonPush && isNonPushCondition(step.condition);
      for (const cmd of step.commands) {
        const cfgs = commandPlaywrightConfigs(cmd, pkg);
        if (cfgs.length === 0) continue;
        if (jobDisabled) {
          addDisabled({ scope: "job", job: job.name, condition });
        } else if (stepDisabled) {
          addDisabled({ scope: "step", job: job.name, step: step.name, condition: step.condition });
        } else if (jobNonPush) {
          addNonPush({ scope: "job", job: job.name, condition, configs: cfgs });
        } else if (stepNonPush) {
          addNonPush({ scope: "step", job: job.name, step: step.name, condition: step.condition, configs: cfgs });
        } else {
          for (const config of cfgs) configs.push({ job: job.name, config });
        }
      }
    }
  }
  return { configs, disabled, nonPush };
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
  const counts = { specs: 0, ci: 0, headerSkip: 0, nonPushSkip: 0, manual: 0 };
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
  const manualRegistered = Object.keys(manual).length;
  if (manualRegistered > MAX_MANUAL_SPECS) {
    structure.push(
      `手工登记表 ${MANUAL_REL} 有 ${manualRegistered} 条，超过冻结上限 ${MAX_MANUAL_SPECS} ` +
        `—— 棘轮只允许存量手工取证，不允许新增 spec 靠登记表变绿（新增必须接 CI）。`,
    );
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
  let disabled;
  let nonPush;
  try {
    ({ configs: ciConfigs, disabled, nonPush } = collectCiConfigs(root, pkg));
  } catch (error) {
    structure.push(`${error.message} —— 无法验证是否被 CI 执行。`);
    return { structure, problems, counts, manual: manualRows };
  }
  /*
   * `if: false` 的 job/step 是**明写着永不跑**：它执行的 spec 一个都不算接线。
   * R20 复核实测 job 级；R21 复核实测 step 级（真实 ci.yml 本来就有 step 级 if）。
   * 只有真的包含 admin-web Playwright 执行点的禁用项才登记（无关 job 不误红）。
   */
  for (const entry of disabled) {
    if (entry.scope === "job") {
      structure.push(
        `CI job "${entry.job}" 的 if: ${entry.condition} 是常量假值 —— 该 job 永不执行，` +
          `它跑的 spec 不算「已接线」（删掉 job 或改成真实条件，别用 if: false 关灯）。`,
      );
    } else {
      const label = entry.step ? `step "${entry.step}"` : "step（未命名）";
      structure.push(
        `CI job "${entry.job}" 的 ${label} 的 if: ${entry.condition} 是常量假值 —— 该 step 永不执行，` +
          `它跑的 spec 不算「已接线」（删掉 step 的 if 或改成真实条件，别用 if: false 关灯）。`,
      );
    }
  }
  if (ciConfigs.length === 0) {
    structure.push(`${CI_REL} 里解析不到任何 admin-web Playwright 执行点 —— 「0 个未接线」不代表接好了。`);
  }

  const configCache = new Map();
  const coverage = new Map();
  const nonPushCoverage = new Map();
  const addCoverage = (bucket, job, config, condition = null) => {
    const abs = resolveConfig(root, config);
    if (!existsSync(abs)) {
      problems.push({ kind: "missing-config", items: [`${job} → ${config}`] });
      return;
    }
    if (!configCache.has(abs)) {
      try {
        configCache.set(abs, { parsed: readConfig(abs) });
      } catch (error) {
        configCache.set(abs, { error });
      }
    }
    const cached = configCache.get(abs);
    if (cached.error) {
      structure.push(
        `Playwright config ${config} 解析失败：${cached.error.message} ` +
          `—— 不能把「没解析到」当成「覆盖全部 spec」（R23/P1-A）。`,
      );
      return;
    }
    const parsed = cached.parsed;
    const label = `${job} (${config})${condition ? ` — if: ${condition}` : ""}`;
    for (const spec of specs) {
      if (configCovers(parsed, spec) && !bucket.has(spec)) bucket.set(spec, label);
    }
  };
  for (const { job, config } of ciConfigs) addCoverage(coverage, job, config);
  counts.ci = coverage.size;
  for (const entry of nonPush ?? []) {
    for (const config of entry.configs ?? []) {
      addCoverage(nonPushCoverage, entry.job, config, entry.condition);
    }
  }

  const specSet = new Set(specs);
  for (const spec of specs) {
    const src = readFileSync(join(e2eAbs, spec), "utf8");
    if (coverage.has(spec)) continue;
    /*
     * 非 push-only 执行点：spec 确实被 CI 配置拾取，但 push 时一定不跑。
     * 只有在**该 spec 真的被某个非 push job/step 执行**时才承认
     * `CI-SKIP-NONPUSH:` 豁免（否则一行头注就能绕过全部接线判据）。
     */
    if (nonPushCoverage.has(spec)) {
      const nonPushReason = headerNonPushReason(src);
      if (nonPushReason) {
        counts.nonPushSkip += 1;
        continue;
      }
      problems.push({ kind: "non-push-only", items: [`${spec} — ${nonPushCoverage.get(spec)}`] });
      continue;
    }
    const reason = headerSkipReason(src);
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

  /*
   * 精确归属等式（R21 复核 P1）：不允许 20% 的比例容差。每个 spec 必须能且只能
   * 落到 CI 实跑 / 头注 CI-SKIP / 手工登记三类之一。新增 1 个未接线 spec、或停掉
   * 1 个 job/step（哪怕它只覆盖 1 个 spec），等式立刻对不上。
   */
  const accounted = counts.ci + counts.headerSkip + counts.nonPushSkip + counts.manual;
  if (counts.specs !== accounted) {
    structure.push(
      `归属计数对不上：实际扫到 ${counts.specs} 个 spec，但 CI 实跑 ${counts.ci} + 头注 CI-SKIP ${counts.headerSkip} + 非 push 跳过 ${counts.nonPushSkip} + 手工登记 ${counts.manual} = ${accounted}（差 ${counts.specs - accounted}）` +
        ` —— 不允许按比例漏网：新增 spec 必须接 CI，非 push-only 的 job/step 也不得算覆盖。`,
    );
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
  }
  if (problems.length > 0) {
    console.error(`✖ admin-web e2e 接线：${counts.specs} 个 spec 里有未接线/登记腐烂项`);
    for (const p of problems) {
      if (p.kind === "not-wired") {
        console.error(`  · ${p.items[0]} —— 既没有被任何 CI job 执行，也没有 CI-SKIP 头注/登记理由`);
      } else if (p.kind === "non-push-only") {
        console.error(
          `  · ${p.items[0]} —— 只被非 push 的 job/step 执行（push 时一定不跑）；` +
            `若这是有意为之，在该 spec 头注写 CI-SKIP-NONPUSH: <≥${MIN_REASON} 字理由>，否则改为 push 可执行`,
        );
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
  }
  if (structure.length > 0 || problems.length > 0) return 1;
  console.log(
    `✔ admin-web e2e 接线：${counts.specs} 个 spec 全部有归属` +
      `（CI job ${counts.ci} / 头注 CI-SKIP ${counts.headerSkip} / 非 push 跳过 ${counts.nonPushSkip} / 显式登记 ${counts.manual}）`,
  );
  if (manual.length > 0) {
    console.log(`⚠ 不在 CI 跑的存量 spec ${manual.length} 份（每条都有 why，新增必须接 CI）：`);
    for (const row of manual) console.log(`  · ${row}`);
  }
  return 0;
}

// ── 自检：全部跑真脚本子进程（25 条）───────────────────────────────────────
/**
 * 夹具的扫描面必须**不低于** `MIN_SPECS`，否则「绿」是被下界挡出来的假象：
 * 一个 5 个 spec 的夹具在 30 的下界下永远结构红，测不到接线判据本身。
 */
const BULK_SPECS = Array.from({ length: 29 }, (_, i) => `bulk-${String(i).padStart(2, "0")}.spec.ts`);
const BASE_SPECS = ["foo.spec.ts", "bar.spec.ts", ...BULK_SPECS]; // 31 = MIN_SPECS(30) + 当前工作树 1

const FIXTURE_CI = (
  runs = ["npm run test:e2e:foo", "npm run test:e2e:bar", "npm run test:e2e:bulk"],
  jobLines = [],
  extraJobs = "",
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
    ...runs.flatMap((r) =>
      typeof r === "string"
        ? [`      - run: ${r}`]
        : [`      - if: ${r.condition}`, `        run: ${r.command}`],
    ),
    extraJobs,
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
const NONPUSH_SKIP =
  "// CI-SKIP-NONPUSH: 只在手动 workflow_dispatch 取证 job 跑，push 时按设计不执行";

const fixtureTree = ({
  specs = BASE_SPECS,
  skipSpecs = [],
  nonPushSkipSpecs = [],
  fooConfig = fixtureConfig(String.raw`e2e\/foo\.spec\.ts$`),
  bulkConfig = fixtureConfig(String.raw`e2e\/bulk-\d+\.spec\.ts$`),
  ci = FIXTURE_CI(),
  manual = { specs: {} },
  extra = {},
  drop = [],
} = {}) => {
  const files = {
    [PKG_REL]: fixturePkg(),
    [CI_REL]: ci,
    [MANUAL_REL]: manual,
    [`${WEB_REL}/playwright.foo.config.ts`]: fooConfig,
    [`${WEB_REL}/playwright.bar.config.ts`]: fixtureConfig(String.raw`e2e\/bar\.spec\.ts$`),
    [`${WEB_REL}/playwright.bulk.config.ts`]: bulkConfig,
    ...extra,
  };
  for (const spec of specs) {
    files[`${E2E_REL}/${spec}`] =
      skipSpecs.includes(spec) || spec.startsWith("skip-")
        ? `${SKIP}\n`
        : nonPushSkipSpecs.includes(spec)
          ? `${NONPUSH_SKIP}\n`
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
    "① 干净夹具：31 个 CI spec + 1 头注 CI-SKIP + 1 登记 → 绿",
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
      contains: ["33 个 spec 全部有归属", "CI job 31", "头注 CI-SKIP 1", "显式登记 1"],
      absent: ["未接线", "结构错误"],
    },
  );

  subprocess(
    "② 新增一个未接线 spec → 红并点名 + 归属等式对不上",
    fixtureTree({ specs: [...BASE_SPECS, "orphan.spec.ts"] }),
    {
      code: 1,
      contains: ["orphan.spec.ts", "既没有被任何 CI job 执行", "归属计数对不上"],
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
   * （且 6 个都接线）⇒ exit 0 全绿。修后下界是冻结棘轮 30 ⇒ 结构红。
   */
  subprocess(
    "⑥ 扫描面塌方（6 个 spec 全接线，原 30+）→ 结构红（R20 前为绿）",
    fixtureTree({
      specs: ["foo.spec.ts", "bar.spec.ts", ...BULK_SPECS.slice(0, 4)],
    }),
    {
      code: 1,
      contains: ["结构错误", "只扫到 6 个 *.spec.ts", "下界 30"],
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
   * ⑩ 精确等式的**控制组**：33 个 spec 全部有归属（2 个接 CI、31 个头注跳过），
   * `33 == 2 + 31 + 0` 成立 ⇒ 必须绿。没有这条，把等式写成「ci 必须等于 specs」
   * 也能让 ② 通过。
   */
  subprocess(
    "⑩ 33 个 spec = 2 CI + 31 头注 → 绿（精确等式控制组）",
    fixtureTree({
      specs: [...BASE_SPECS, "skip-a.spec.ts", "skip-b.spec.ts"],
      skipSpecs: [...BULK_SPECS, "skip-a.spec.ts", "skip-b.spec.ts"],
      ci: FIXTURE_CI(["npm run test:e2e:foo", "npm run test:e2e:bar"]),
    }),
    {
      code: 0,
      contains: ["33 个 spec 全部有归属", "CI job 2", "头注 CI-SKIP 31"],
      absent: ["结构错误", "归属计数对不上"],
    },
  );

  /*
   * ⑪ 控制组：`if:` 是**条件式**（不是常量假值）⇒ 照旧算覆盖、必须绿。
   * 没有这条，把 `isConstantFalsyCondition` 写成「有 if 就红」也能让 ⑧⑨ 通过。
   */
  subprocess(
    "⑪ job 写真实条件 `if: github.event_name != 'schedule'` → 仍绿（控制组）",
    fixtureTree({ ci: FIXTURE_CI(undefined, ["    if: github.event_name != 'schedule'"]) }),
    { code: 0, contains: ["CI job 31", "全部有归属"], absent: ["结构错误", "常量假值"] },
  );

  /*
   * ⑫~⑯ 是 R21 复核的二轮绕过形态：step 级 `if:` 与 YAML 等价写法。
   * 每一条修前都是 GREEN（见复核报告 §1.2），必须逐条变红。
   */
  subprocess(
    "⑫ step 级 `- if: false` → 结构红（R21 复核主回归）",
    fixtureTree({
      ci: FIXTURE_CI([
        { condition: "false", command: "npm run test:e2e:foo" },
        "npm run test:e2e:bar",
        "npm run test:e2e:bulk",
      ]),
    }),
    {
      code: 1,
      contains: ["结构错误", "step", "常量假值", "if: false", "永不执行", "归属计数对不上"],
      absent: ["全部有归属"],
    },
  );

  subprocess(
    "⑬ job 写 `if : false`（冒号前空格）→ 结构红",
    fixtureTree({ ci: FIXTURE_CI(undefined, ["    if : false"]) }),
    { code: 1, contains: ["常量假值", "if: false", "永不执行"], absent: ["全部有归属"] },
  );

  subprocess(
    '⑭ job 写 `"if": false`（引号键）→ 结构红',
    fixtureTree({ ci: FIXTURE_CI(undefined, ['    "if": false']) }),
    { code: 1, contains: ["常量假值", "if: false", "永不执行"], absent: ["全部有归属"] },
  );

  subprocess(
    "⑮ job 写 `if: &never false`（锚点）→ 结构红",
    fixtureTree({ ci: FIXTURE_CI(undefined, ["    if: &never false"]) }),
    { code: 1, contains: ["常量假值", "if: false", "永不执行"], absent: ["全部有归属"] },
  );

  subprocess(
    "⑯ job 写 `if: >-` 块标量 false → 结构红",
    fixtureTree({ ci: FIXTURE_CI(undefined, ["    if: >-", "      false"]) }),
    { code: 1, contains: ["常量假值", "if: false", "永不执行"], absent: ["全部有归属"] },
  );

  /*
   * ⑰ 引用/分组修正的控制组：无关 job 的 `if: false` 不许误红。
   * 修前 `collectCiConfigs` 把所有 disabled job 都当结构红（R21 复核实测 docs job 误红）。
   */
  subprocess(
    "⑰ 无关 docs job 写 `if: false` → 仍绿（作用域控制组）",
    fixtureTree({
      ci: FIXTURE_CI(
        undefined,
        [],
        "\n  docs:\n    if: false\n    runs-on: ubuntu-24.04\n    steps:\n      - run: npm run docs\n",
      ),
    }),
    { code: 0, contains: ["CI job 31", "全部有归属"], absent: ["结构错误", "常量假值"] },
  );

  /*
   * ⑱ 手工登记表冻结上限：37 个 spec = 31 CI + 6 手工，等式本身成立，
   * 但超过了存量上限 5 ⇒ 必须结构红（否则「加 spec + 加登记」可无限重装下界）。
   */
  subprocess(
    "⑱ 手工登记表从 5 涨到 6 → 结构红（棘轮不允许新增登记）",
    fixtureTree({
      specs: [...BASE_SPECS, ...["manual-a", "manual-b", "manual-c", "manual-d", "manual-e", "manual-f"].map((n) => `${n}.spec.ts`)],
      manual: {
        specs: {
          "manual-a.spec.ts": "存量手工取证 spec，需要真实 PostgreSQL 与 admin-api，CI 夹具不提供",
          "manual-b.spec.ts": "存量手工取证 spec，需要真实 PostgreSQL 与 admin-api，CI 夹具不提供",
          "manual-c.spec.ts": "存量手工取证 spec，需要真实 PostgreSQL 与 admin-api，CI 夹具不提供",
          "manual-d.spec.ts": "存量手工取证 spec，需要真实 PostgreSQL 与 admin-api，CI 夹具不提供",
          "manual-e.spec.ts": "存量手工取证 spec，需要真实 PostgreSQL 与 admin-api，CI 夹具不提供",
          "manual-f.spec.ts": "新增手工取证 spec，需要真实 PostgreSQL 与 admin-api，CI 夹具不提供",
        },
      },
    }),
    { code: 1, contains: ["结构错误", "超过冻结上限 5", "手工登记表"], absent: ["全部有归属"] },
  );

  /*
   * ⑲~㉑ 是 R22/task-90 的「非 push 条件」扩展：`== workflow_dispatch` 这类
   * 条件在 push 时一定不跑，不能算「已接线」；给真正只在手动 job 跑的 spec
   * 一个显式豁免通道（且只有它真的被非 push 执行点覆盖时才承认）。
   */
  subprocess(
    "⑲ job 写 `if: github.event_name == 'workflow_dispatch'` → 非 push 不算覆盖，红",
    fixtureTree({
      ci: FIXTURE_CI(undefined, ["    if: github.event_name == 'workflow_dispatch'"]),
    }),
    {
      code: 1,
      contains: ["非 push", "workflow_dispatch", "归属计数对不上"],
      absent: ["全部有归属"],
    },
  );

  subprocess(
    "⑳ 同一非 push job + spec 头注 `CI-SKIP-NONPUSH: <理由>` → 绿（显式豁免通道）",
    fixtureTree({
      ci: FIXTURE_CI([
        { condition: "github.event_name == 'workflow_dispatch'", command: "npm run test:e2e:foo" },
        "npm run test:e2e:bar",
        "npm run test:e2e:bulk",
      ]),
      nonPushSkipSpecs: ["foo.spec.ts"],
    }),
    {
      code: 0,
      contains: ["31 个 spec 全部有归属", "CI job 30", "非 push 跳过 1"],
      absent: ["结构错误", "非 push-only"],
    },
  );

  subprocess(
    "㉑ 控制组：`== 'schedule' || github.ref == 'refs/heads/develop'` 在 push develop 会跑 ⇒ 仍绿",
    fixtureTree({
      ci: FIXTURE_CI(undefined, ["    if: github.event_name == 'schedule' || github.ref == 'refs/heads/develop'"]),
    }),
    { code: 0, contains: ["CI job 31", "全部有归属"], absent: ["结构错误", "非 push-only"] },
  );

  subprocess(
    "㉒ job 写 `if: github.event_name != 'push'`（取反形态）→ 非 push 不算覆盖，红",
    fixtureTree({
      ci: FIXTURE_CI(undefined, ["    if: github.event_name != 'push'"]),
    }),
    { code: 1, contains: ["非 push", "!= 'push'", "归属计数对不上"], absent: ["全部有归属"] },
  );

  /*
   * ㉓/㉔ 是 R23 第三轮复核的 P1-A：旧 readConfig 只认行首 `testMatch:`，解析
   * 不到就 `configCovers === true`（当成覆盖全部 spec）。单行 defineConfig 或
   * `...base` 组合式配置一次格式化就能把「只跑 foo」伪装成「31 个全接线」。
   */
  subprocess(
    "㉓ 单行 defineConfig 只匹配 foo → 红（旧实现把解析不到当「覆盖全部」）",
    fixtureTree({
      ci: FIXTURE_CI(["npm run test:e2e:foo"]),
      fooConfig:
        "import { defineConfig } from '@playwright/test';\n" +
        "export default defineConfig({ testDir: './e2e', testMatch: /e2e\\/foo\\.spec\\.ts$/ });\n",
    }),
    { code: 1, contains: ["既没有被任何 CI job 执行"], absent: ["全部有归属"] },
  );

  subprocess(
    "㉔ 组合式 `...base`（testMatch 在 base 里）→ 真正解析 base，只覆盖 foo，bar/bulk 红",
    fixtureTree({
      ci: FIXTURE_CI(["npm run test:e2e:foo"]),
      fooConfig:
        "import { defineConfig } from '@playwright/test';\n" +
        "import base from './playwright.base.config';\n" +
        "export default defineConfig({ ...base, testDir: './e2e' });\n",
      extra: {
        [`${WEB_REL}/playwright.base.config.ts`]:
          "import { defineConfig } from '@playwright/test';\n" +
          "export default defineConfig({ testMatch: /e2e\\/foo\\.spec\\.ts$/ });\n",
      },
    }),
    {
      code: 1,
      contains: ["bar.spec.ts", "既没有被任何 CI job 执行", "归属计数对不上"],
      absent: ["全部有归属", "解析失败"],
    },
  );

  subprocess(
    "㉕ testIgnore 不可解析（函数调用）→ 结构红（旧实现把它当「无排除」后全绿）",
    fixtureTree({
      ci: FIXTURE_CI(["npm run test:e2e:foo"]),
      fooConfig: fixtureConfig(String.raw`e2e\/.*\.spec\.ts$`, "testIgnore: makeIgnore()"),
    }),
    { code: 1, contains: ["结构错误", "testIgnore", "解析失败"], absent: ["全部有归属"] },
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
