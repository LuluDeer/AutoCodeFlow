#!/usr/bin/env node
/**
 * CI 链段调用者守卫 —— 断言 `guards-chain-steps.json` 的**每一段**在 CI workflow 里都有调用者。
 *
 * ## 病（为什么要这条守卫）
 *
 * 上轮 `audit-ci-guard-parity` 查到系统性根因：**任何 workflow 都不跑 `test:guards:chain`**，
 * CI 是一条条 `npm run check:*` / `node scripts/...` 直连。于是「文件名不带 check-/agent- 前缀、
 * 只加进 chain 的守卫」在 CI 静默裸奔（已发生 2 次：mcp-doc-params / execution-status-enum，
 * 上轮手工补了 CI step）。`check-guards-wired` 管的是「脚本有没有被跑到」，管不到「chain 段
 * 有没有 CI 调用者」—— 本守卫补这个缺口。
 *
 * ## 判据（一段 chain 有 CI 调用者 = 满足任一条）
 *
 *   ① CI 的 `run:` 段里出现 `npm run <同名 script>`（含 package.json 传递闭包展开）；
 *   ② CI 的 `run:` 段里出现 `node|tsx|bash|sh <该段 script 引用的脚本文件>`
 *      （CI 大量直调文件名而不走 npm script；`node scripts/check-x.mjs` 就是
 *      `npm run check:x` 的真实调用者）；
 *   ③ 该段是 `cd <dir> && npx eslint …` 这类**无脚本文件**的封装：CI 在**同一目录**用
 *      `working-directory: <dir>` + `npm run <子项目脚本>` 跑同类工具（eslint 等）。
 *      7 条 `lint:*` 段靠这条覆盖 —— 不是豁免，是 CI 真在跑。
 *
 * 只认 `run:`：注释掉的 step、只写在 `name:`/`env:` 里的文件名都不算（先剥 YAML 注释）。
 * 只展开 `npm|pnpm|yarn run`；`npm test` 别名不展开（方向是「少匹配」，宁可误红）。
 * `$GITHUB_WORKSPACE/` / `./` 前缀归一；深度上限 10 + 按 script 名环检测。
 *
 * ## 附加判据（同一 workflow 闭包内产物 parity / needs 目标）
 *
 *   ④ `actions/download-artifact` 的**静态** `with.name` 必须在本 workflow 的
 *      `actions/upload-artifact` 静态 `with.name` 集合里 —— 未来拼写漂移自动红；
 *   ⑤ job 的 `needs` 目标必须指向本 workflow 已定义的 job —— 防悬空。
 *
 * ④/⑤ 与本脚本①~③**共用 script 名 + CI caller**（`npm run check:ci-chain-parity`），
 * 不往 chain 加新段 —— 本守卫自己就是 chain 末段，新增段会自指红。
 * 表达式名（`${{ }}`）/ 跨 workflow run 下载（`workflow:` / `run_id:`、非 actions 下载 action）/
 * 无静态 name 一律跳过；保守方向是「少判，不误红」。
 *
 * ## 豁免（EXEMPTIONS，只保留 2 段边际价值低的辅助库自检）
 *
 * 上轮确认的 5 段里，check:private-ip / check:strip-comments /
 * test:health-snapshot-selftest 经 fix-ci-remainder 审计评为 Tier A（有检出力、
 * 零依赖、秒级），已在 ci.yml 的 check-migrations job 补 CI 调用者并从本表删除；
 * 余下 check:guard-harness（纯 selftest harness 自身）与 test:dev-supervisor
 * （4.18s，涉及 ps/信号，共享 runner 轻微抖动风险）保留豁免。
 * 每条**必须**带 `owner` / `reviewBy` / `reason`；`reviewBy` 过期 ⇒ 红（腐烂即红）；
 * 豁免段一旦有了 CI 调用者 ⇒ 陈旧豁免 ⇒ 红（逼人删掉它）。
 * `ACF_CI_CHAIN_PARITY_EXEMPTIONS`（JSON 环境变量）**仅给 `--selftest` 注入夹具用**，
 * 真实 CI 不设置；设置后整体替换表，便于反证「缺 owner / 过期 / 陈旧」三种腐烂。
 *
 * ## 用法
 *
 *   node scripts/ci-chain-parity-guard.mjs                  # 主跑
 *   node scripts/ci-chain-parity-guard.mjs --selftest       # 真子进程反证
 *   node scripts/ci-chain-parity-guard.mjs --root <dir>     # 扫指定根（selftest 用）
 *
 * 退出码：0 全绿；1 有裸奔段 / 豁免腐烂；2 结构错误（链事实源坏、script 不存在、workflow 缺失）。
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expectExit, makeFixtureRepo, reportCases, runGuard } from "./lib/guard-selftest.mjs";
import { isMainEntry } from "./lib/script-entry.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, "..");
const CHAIN_STEPS_REL = "scripts/guards-chain-steps.json";
const WORKFLOWS_REL = ".github/workflows";
const MAX_DEPTH = 10;
const ENV_EXEMPTIONS = "ACF_CI_CHAIN_PARITY_EXEMPTIONS";

/** 上轮 audit 确认保留的 2 段辅助库自检（CI 无独立调用者，本地 chain 覆盖即可）。 */
export const EXEMPTIONS = {
  "check:guard-harness": {
    owner: "guard-ci-chain-parity",
    reviewBy: "2027-03-05",
    reason:
      "scripts/lib/guard-selftest.selftest.mjs 是 selftest harness 自身的离线自检（退出码/文本断言/夹具清理），不是独立判据；每个用它的守卫已在 CI 间接执行 harness。",
  },
  "test:dev-supervisor": {
    owner: "guard-ci-chain-parity",
    reviewBy: "2027-03-05",
    reason:
      "scripts/dev-supervisor.selftest.sh 是本地开发监督器的交互夹具自检，依赖本地进程环境，不适合放进 CI job；保留 chain 本地覆盖。",
  },
};

// ───────────────────────────── 基础解析件 ─────────────────────────────

/** 剥 YAML 注释（整行 + 行内 ` #`）；注释掉的 step 不得算调用者。 */
export function stripYamlComments(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .map((line) => line.replace(/\s+#.*$/, ""))
    .join("\n");
}

/** 按 `&&` / `||` / `;` / 换行切命令；`\` 续行先接上。 */
export function splitCommand(text) {
  return String(text ?? "")
    .replace(/\\\r?\n/g, " ")
    .split(/\r?\n|&&|\|\||;/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function readJson(rel, root) {
  return JSON.parse(readFileSync(join(root, rel), "utf8"));
}

/** 子项目 package.json 的 scripts（working-directory 命中时用）；读不到返回空表。 */
function pkgScriptsAt(root, dir) {
  if (!dir) return null;
  try {
    return readJson(join(dir, "package.json"), root).scripts ?? {};
  } catch {
    return {};
  }
}

/**
 * 取出 workflow 里所有 `run:` 段，并向上找同一 step 的 `working-directory:`。
 * 只认 run:（name:/env:/artifact path: 里的文件名不算调用者）。
 */
export function runBlocksWithWd(yamlText) {
  const lines = stripYamlComments(yamlText).split(/\r?\n/);
  const isStepStart = (line) => /^\s*-\s/.test(line);
  const indentOf = (line) => line.length - line.trimStart().length;
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^(\s*(?:-\s+)?)run:\s*(.*)$/.exec(lines[i]);
    if (!match) continue;
    const keyIndent = match[1].length;
    const inline = match[2].trim();
    let body;
    if (/^[|>][-+]?\d*$/.test(inline)) {
      const buf = [];
      let j = i + 1;
      for (; j < lines.length; j += 1) {
        const line = lines[j];
        if (line.trim() === "") {
          buf.push("");
          continue;
        }
        if (indentOf(line) <= keyIndent) break;
        buf.push(line);
      }
      const nonEmpty = buf.filter((l) => l.trim() !== "");
      const minIndent = nonEmpty.length
        ? Math.min(...nonEmpty.map((l) => l.length - l.trimStart().length))
        : 0;
      body = buf.map((l) => (l.trim() === "" ? "" : l.slice(minIndent))).join("\n");
    } else {
      body = inline.replace(/^["']|["']$/g, "");
    }

    // step 边界：当前 run 所在的列表项，从最近的 `^\s*- ` 起、到下一个同层 `^\s*- ` 止。
    // working-directory 可以在 run 之前（- name / wd / run）也可以在 run 之后（run / wd）。
    let start = i;
    // `- run: …` 这一行本身就是 step 起点；只有 `run:`（无 `-`）才需要向上找起点。
    if (!isStepStart(lines[i])) {
      for (let j = i - 1; j >= 0 && j >= i - 25; j -= 1) {
        if (isStepStart(lines[j]) && indentOf(lines[j]) <= keyIndent) {
          start = j;
          break;
        }
      }
    }
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j += 1) {
      if (isStepStart(lines[j]) && indentOf(lines[j]) <= keyIndent) {
        end = j;
        break;
      }
    }
    let wd = null;
    for (let j = start; j < end; j += 1) {
      const w = /^\s*working-directory:\s*(.*)$/.exec(lines[j]);
      if (w && w[1].trim()) wd = w[1].trim().replace(/^["']|["']$/g, "");
    }
    out.push({ body, wd });
  }
  return out;
}

/**
 * 传递闭包展开 `npm run <name>`。wd 非空时按子项目 package.json 解析；
 * 只展开 `npm|pnpm|yarn run`（别名不展开：少匹配方向），按 script 名环检测。
 */
export function expandNpm(texts, scripts, root, wd, depth = 0, seen = new Set()) {
  const out = [];
  const list = Array.isArray(texts) ? texts : [texts];
  for (const text of list) {
    out.push(String(text ?? ""));
    if (depth >= MAX_DEPTH) continue;
    for (const segment of splitCommand(text)) {
      const re = /(?:npm|pnpm|yarn)\s+run\s+([A-Za-z0-9:@._/-]+)/g;
      let match;
      while ((match = re.exec(segment)) !== null) {
        const name = match[1].replace(/[.,]+$/, "");
        if (seen.has(name)) continue;
        const table = wd ? pkgScriptsAt(root, wd) : scripts;
        const command = table?.[name];
        if (typeof command !== "string") continue;
        seen.add(name);
        out.push(...expandNpm([command], scripts, root, wd, depth + 1, seen));
      }
    }
  }
  return out;
}

/** 收集展开文本里的全部 npm script 名。 */
export function npmNames(texts) {
  const out = new Set();
  for (const text of texts) {
    const re = /(?:npm|pnpm|yarn)\s+run\s+([A-Za-z0-9:@._/-]+)/g;
    let match;
    while ((match = re.exec(text)) !== null) out.add(match[1].replace(/[.,]+$/, ""));
  }
  return out;
}

function normalizeScriptToken(token) {
  return String(token ?? "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/^\$\{?GITHUB_WORKSPACE\}?\/?/, "")
    .replace(/^\$\{?(?:PWD|CI_PROJECT_DIR)\}?\/?/, "")
    .replace(/^\.\//, "");
}

/** 收集 `node|tsx|bash|sh <file>` 调用的脚本路径（CI 直调文件名那条判据）。 */
export function scriptFiles(texts) {
  const out = new Set();
  const re =
    /(?:^|[\s;&|(`])(?:node|tsx|bash|sh)\s+((?:--?[^\s]+|-[A-Za-z])\s+)*(?:"([^"]+)"|'([^']+)'|([^\s;&|()]+))/g;
  for (const text of texts) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(text)) !== null) {
      const file = normalizeScriptToken(match[2] ?? match[3] ?? match[4] ?? "");
      if (/\.(?:mjs|cjs|js|sh)$/i.test(file)) out.add(file);
    }
  }
  return out;
}

/**
 * 无脚本文件封装（lint:*）的「同目录 + 同类工具」签名。
 * `cd <dir> && npx eslint …` ⇒ {dir, exe:'eslint'}；
 * CI 的 `working-directory: <dir>` + `npm run lint`（→ 子项目 eslint）同理。
 * 目录状态跨 `cd` 段保持，避免 `cd … && …` 被切段后丢目录。
 */
export function execSignatures(text, dir0, root, baseScripts, seen = new Set()) {
  const out = [];
  let dir = dir0 || "";
  for (const segment of splitCommand(text)) {
    let s = segment.replace(/^\$\{?GITHUB_WORKSPACE\}?\/?/, "").replace(/^\.\//, "");
    let m = /^cd\s+([^\s;&|]+)/.exec(s);
    if (m) {
      dir = m[1].replace(/^["']|["']$/g, "");
      continue;
    }
    m = /^(?:npm|pnpm|yarn)\s+run\s+([A-Za-z0-9:@._/-]+)/.exec(s);
    if (m) {
      const name = m[1].replace(/[.,]+$/, "");
      if (seen.has(name)) continue;
      const table = dir ? pkgScriptsAt(root, dir) : baseScripts;
      const command = table?.[name];
      if (typeof command === "string") {
        seen.add(name);
        out.push(...execSignatures(command, dir, root, baseScripts, seen));
        continue;
      }
    }
    s = s.replace(/^npx\s+/, "").replace(/^[A-Za-z_][A-Za-z0-9_]*=\S+\s+/, "").trim();
    const tok = /^([A-Za-z0-9_./-]+)/.exec(s);
    if (tok && tok[1] !== "cd") out.push({ dir, exe: tok[1].replace(/^.*\//, "") });
  }
  return out;
}

const sigKey = (sig) => `${sig.dir}|${sig.exe}`;

// ─────────────── workflow 内产物 parity / needs 目标（同一 workflow 闭包） ───────────────

/** YAML 行缩进（空格数）。 */
const yamlIndent = (line) => line.length - line.trimStart().length;

/**
 * 单 workflow 自洽判据（纯文本，不跑 CI）：
 *   ① `actions/download-artifact` 的**静态** `with.name` 必须在本 workflow 的
 *      `actions/upload-artifact` `with.name` 集合里 —— 拼写漂移即刻红；
 *   ② job 的 `needs` 目标必须指向**本 workflow 已定义**的 job —— 防悬空。
 *
 * 保守跳过（宁可少判，不误红）：
 *   - name 含 `${{`（表达式名静态不可解析，如 admin-web-ux-e2e-${{ matrix.mode }}）；
 *   - 非 `actions/download-artifact` 的下载 action（跨 workflow run 的外部消费）；
 *   - `with:` 里出现 `workflow:` / `run_id:` / `run-id:`（跨 run 下载，名字不归本 workflow）；
 *   - download 没有静态 `name:`（下载全部 / pattern:，无可比名字）；
 *   - `needs` 里的表达式同跳（GitHub 实际不允许，留作防御）。
 *
 * 返回 { problems, uploads, downloads, jobs, needs }：problems 是**违规**（红），
 * 不是判据瞎了；结构错误（workflow 目录读不到）由 analyze.problems 负责。
 */
export function checkWorkflowArtifactParity(yamlText, rel = "") {
  const lines = stripYamlComments(yamlText).split(/\r?\n/);
  const where = (lineNo) => `${rel || "workflow"}:${lineNo}`;
  const problems = [];
  const uploads = new Set();
  const downloads = [];
  const jobs = new Set();
  const needs = [];

  // step 边界：uses 行向上找最近的 `^\s*- `（可能就是 uses 行自身），
  // 向下找首个缩进回退行。with: 与 uses: 同缩进，with.name 再深一级。
  const stepBounds = (idx, ind) => {
    let start = idx;
    for (let j = idx - 1; j >= 0 && j >= idx - 30; j -= 1) {
      if (lines[j].trim() === "") continue;
      if (yamlIndent(lines[j]) >= ind) continue;
      if (/^\s*-\s/.test(lines[j])) start = j;
      break;
    }
    let end = lines.length;
    for (let j = idx + 1; j < lines.length; j += 1) {
      if (lines[j].trim() === "") continue;
      if (yamlIndent(lines[j]) < ind) {
        end = j;
        break;
      }
    }
    return [start, end];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const m = /^\s*uses:\s*actions\/(upload|download)-artifact(?:@\S+)?\s*$/.exec(lines[i]);
    if (!m) continue;
    const kind = m[1];
    const ind = yamlIndent(lines[i]);
    const [start, end] = stepBounds(i, ind);
    let name = null;
    let external = false;
    let withIdx = -1;
    for (let j = start; j < end; j += 1) {
      if (yamlIndent(lines[j]) === ind && /^with:\s*$/.test(lines[j].trim())) {
        withIdx = j;
        break;
      }
    }
    if (withIdx >= 0) {
      for (let j = withIdx + 1; j < end; j += 1) {
        const line = lines[j];
        if (line.trim() === "" || yamlIndent(line) <= ind) continue;
        const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trim());
        if (!kv) continue;
        if (kv[1] === "name") name = kv[2].trim().replace(/^["']|["']$/g, "");
        if (/^(?:workflow|run[_-]?id)$/.test(kv[1])) external = true;
      }
    }
    if (kind === "upload") {
      if (name && !name.includes("${{")) uploads.add(name);
      continue;
    }
    // download：只有「同 run + 静态名」才可比；其余一律跳过。
    if (!name || name.includes("${{") || external) continue;
    downloads.push({ name, line: i + 1 });
  }

  // jobs 定义 @`jobs:` 块内缩进 +2；needs @job 缩进 +4（标量 / [a,b] / 块列表）。
  const jobsAt = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (jobsAt >= 0) {
    const base = yamlIndent(lines[jobsAt]);
    let cur = null;
    for (let i = jobsAt + 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim() === "") continue;
      const ind = yamlIndent(line);
      if (ind <= base) break;
      const jm = ind === base + 2 ? /^([A-Za-z_][A-Za-z0-9_-]*):\s*$/.exec(line.trim()) : null;
      if (jm) {
        cur = jm[1];
        jobs.add(cur);
        continue;
      }
      if (!cur || ind !== base + 4) continue;
      const nm = /^needs:\s*(.*)$/.exec(line.trim());
      if (!nm || nm[1].includes("${{")) continue;
      const raw = nm[1].trim();
      let targets = [];
      if (raw.startsWith("[")) {
        targets = raw
          .slice(1, raw.lastIndexOf("]"))
          .split(",")
          .map((s) => s.trim().replace(/^["']|["']$/g, ""))
          .filter(Boolean);
      } else if (raw) {
        targets = [raw.replace(/^["']|["']$/g, "")];
      } else {
        for (let j = i + 1; j < lines.length; j += 1) {
          const next = lines[j];
          if (next.trim() === "") continue;
          if (yamlIndent(next) <= base + 4) break;
          const item = /^-\s+(.+)$/.exec(next.trim());
          if (!item) break;
          targets.push(item[1].trim().replace(/^["']|["']$/g, ""));
        }
      }
      needs.push({ job: cur, line: i + 1, targets });
    }
  }

  for (const { name, line } of downloads) {
    if (!uploads.has(name)) {
      problems.push(
        `${where(line)} 的 download-artifact 静态名 "${name}" 不在本 workflow 的 upload-artifact 名集合里（产物名漂移）`,
      );
    }
  }
  for (const { job, line, targets } of needs) {
    for (const target of targets) {
      if (!jobs.has(target)) {
        problems.push(`${where(line)} job "${job}" 的 needs 目标 "${target}" 未在本 workflow 定义（悬空 needs）`);
      }
    }
  }
  return { problems, uploads: [...uploads], downloads, jobs: [...jobs], needs };
}

// ───────────────────────────── 核心分析 ─────────────────────────────

/** 环境变量注入的豁免表（仅 selftest）；坏 JSON ⇒ 结构错误。 */
export function exemptionsFromEnv(env = process.env) {
  const raw = env[ENV_EXEMPTIONS];
  if (raw === undefined || raw === "") return EXEMPTIONS;
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${ENV_EXEMPTIONS} 必须是对象`);
  }
  return parsed;
}

/**
 * 分析一个仓库根。返回 { problems(结构), chain, covered, uncovered, exempted,
 * exemptProblems, wfCount }。
 */
export function analyze({ root = REPO_ROOT, exemptions = EXEMPTIONS, today } = {}) {
  const problems = [];
  const artifactProblems = [];
  const artifactFacts = { uploads: 0, downloads: 0, needs: 0 };
  let steps;
  let scripts;
  let wfNames = [];
  try {
    steps = readJson(CHAIN_STEPS_REL, root)?.steps;
  } catch (err) {
    problems.push(`读不到 ${CHAIN_STEPS_REL}：${err.message}`);
  }
  try {
    scripts = readJson("package.json", root).scripts ?? {};
  } catch (err) {
    problems.push(`读不到 package.json：${err.message}`);
  }
  try {
    wfNames = readdirSync(join(root, WORKFLOWS_REL))
      .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
      .sort();
  } catch (err) {
    problems.push(`读不到 ${WORKFLOWS_REL}：${err.message}`);
  }
  if (wfNames.length === 0 && problems.length === 0) {
    problems.push(`${WORKFLOWS_REL} 里没有 .yml/.yaml —— 没有 CI 调用面可查`);
  }
  if (!Array.isArray(steps) || steps.length === 0) {
    problems.push(`${CHAIN_STEPS_REL} 缺 steps 或为空 —— 链事实源损坏`);
  }
  if (problems.length > 0) return { problems, artifactProblems, artifactFacts, chain: [], covered: [], uncovered: [], exempted: [], exemptProblems: [], wfCount: wfNames.length };

  // chain 段解析 + script 存在性（与 run-guards-chain.mjs 同一 fail-closed 纪律）
  const chain = [];
  const seen = new Set();
  for (const raw of steps) {
    const seg = String(raw).trim();
    const m = /^npm\s+run\s+([A-Za-z0-9:@._/-]+)$/.exec(seg);
    if (!m) {
      problems.push(`${CHAIN_STEPS_REL} 出现非 "npm run <name>" 段：${JSON.stringify(seg)}`);
      continue;
    }
    const name = m[1].replace(/[.,]+$/, "");
    if (typeof scripts[name] !== "string") {
      problems.push(`${CHAIN_STEPS_REL} 引用的 script "${name}" 在 package.json 里不存在`);
    }
    if (!seen.has(name)) {
      seen.add(name);
      chain.push(name);
    }
  }
  if (problems.length > 0) return { problems, artifactProblems, artifactFacts, chain, covered: [], uncovered: [], exempted: [], exemptProblems: [], wfCount: wfNames.length };

  // CI 调用面：raw run 段 + npm 传递闭包；三种判据各收一份集合。
  const ciNpm = new Set();
  const ciFiles = new Set();
  const ciSigs = new Set();
  for (const name of wfNames) {
    const text = readFileSync(join(root, WORKFLOWS_REL, name), "utf8");
    // 产物 parity / needs 目标：与本守卫共用脚本 + CI caller，不新增 chain 段（防自指红）。
    const parity = checkWorkflowArtifactParity(text, `${WORKFLOWS_REL}/${name}`);
    artifactProblems.push(...parity.problems);
    artifactFacts.uploads += parity.uploads.length;
    artifactFacts.downloads += parity.downloads.length;
    artifactFacts.needs += parity.needs.reduce((n, item) => n + item.targets.length, 0);
    for (const { body, wd } of runBlocksWithWd(text)) {
      const expanded = expandNpm([body], scripts, root, wd);
      for (const n of npmNames(expanded)) ciNpm.add(n);
      for (const f of scriptFiles(expanded)) ciFiles.add(f);
      if (wd) {
        const subScripts = pkgScriptsAt(root, wd);
        for (const segment of splitCommand(body)) {
          const m = /^(?:npm|pnpm|yarn)\s+run\s+([A-Za-z0-9:@._/-]+)/.exec(segment);
          if (!m) continue;
          const sc = subScripts?.[m[1].replace(/[.,]+$/, "")];
          if (typeof sc === "string") {
            for (const sig of execSignatures(sc, wd, root, scripts, new Set())) ciSigs.add(sigKey(sig));
          }
        }
      }
    }
  }

  // 逐段判覆盖
  const covered = [];
  const uncovered = [];
  for (const name of chain) {
    let why = null;
    if (ciNpm.has(name)) {
      why = "CI 直接 npm run（含传递闭包）";
    } else {
      const command = scripts[name];
      const files = scriptFiles(expandNpm([command], scripts, root, null));
      const hit = [...files].find((f) => ciFiles.has(f));
      if (hit) {
        why = `CI 直调脚本文件 ${hit}`;
      } else {
        for (const sig of execSignatures(command, null, root, scripts, new Set())) {
          if (ciSigs.has(sigKey(sig))) {
            why = `CI 在 ${sig.dir || "根"} 跑同类工具 ${sig.exe}`;
            break;
          }
        }
      }
    }
    if (why) covered.push({ name, why });
    else uncovered.push({ name, why: "无任何 CI 调用者" });
  }

  // 豁免校验：字段必填 + reviewBy 未过期 + 段仍在 chain + 确实还没被 CI 覆盖。
  const exemptProblems = [];
  const exempted = [];
  const coveredNames = new Set(covered.map((c) => c.name));
  const stamp = today ?? new Date().toISOString().slice(0, 10);
  for (const [name, ex] of Object.entries(exemptions ?? {})) {
    if (!seen.has(name)) {
      exemptProblems.push(`陈旧豁免 "${name}"：不在 chain 里`);
      continue;
    }
    if (!ex || typeof ex !== "object" || Array.isArray(ex)) {
      exemptProblems.push(`豁免 "${name}" 不是对象`);
      continue;
    }
    for (const field of ["owner", "reviewBy", "reason"]) {
      if (typeof ex[field] !== "string" || ex[field].trim() === "") {
        exemptProblems.push(`豁免 "${name}" 缺 ${field}（豁免必须可证）`);
      }
    }
    if (typeof ex.reviewBy === "string") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(ex.reviewBy)) {
        exemptProblems.push(`豁免 "${name}" 的 reviewBy 必须是 YYYY-MM-DD`);
      } else if (ex.reviewBy <= stamp) {
        exemptProblems.push(`豁免 "${name}" 的 reviewBy(${ex.reviewBy}) 已过期 —— 腐烂即红`);
      }
    }
    if (coveredNames.has(name)) {
      exemptProblems.push(`陈旧豁免 "${name}"：已有 CI 调用者，请删掉这条豁免`);
    } else {
      exempted.push(name);
    }
  }
  const bare = uncovered.filter((u) => !exempted.includes(u.name));

  return {
    problems,
    artifactProblems,
    artifactFacts,
    chain,
    covered,
    uncovered: bare,
    exempted,
    exemptProblems,
    wfCount: wfNames.length,
  };
}

// ───────────────────────────── 主跑 ─────────────────────────────

export function run({ root = REPO_ROOT, env = process.env, today } = {}) {
  let exemptions;
  try {
    exemptions = exemptionsFromEnv(env);
  } catch (err) {
    console.error(`✘ 豁免表结构错误（${ENV_EXEMPTIONS}）：${err.message}`);
    return 2;
  }
  const a = analyze({ root, exemptions, today });
  if (a.problems.length > 0) {
    console.error(`✖ ci-chain-parity 结构错误（判据不可信）：`);
    for (const p of a.problems) console.error(`  · ${p}`);
    return 2;
  }
  console.log(
    `ci-chain-parity: ${a.chain.length} 段 / ${a.covered.length} 有 CI 调用者 / ` +
      `${a.exempted.length} 豁免 / ${a.uncovered.length} 裸奔（${a.wfCount} 个 workflow）`,
  );
  console.log(
    `ci-artifact-parity: ${a.artifactFacts.uploads} 静态上传名 / ${a.artifactFacts.downloads} 静态下载名 / ` +
      `${a.artifactFacts.needs} needs 目标（同一 workflow 闭包；表达式/外部消费跳过）`,
  );
  let bad = 0;
  if (a.artifactProblems.length > 0) {
    console.error(`\n✖ workflow 产物名 / needs 目标不自洽（${a.artifactProblems.length} 条）：`);
    for (const p of a.artifactProblems) console.error(`  · ${p}`);
    console.error("  修法：同一 workflow 内补 upload-artifact 同名产物，或修正 download-artifact 的 name；");
    console.error("        needs 指向本 workflow 已定义的 job（跨 workflow run 消费请显式声明 workflow/run_id）。");
    bad += 1;
  }
  if (a.exemptProblems.length > 0) {
    console.error(`\n✖ 豁免腐烂（${a.exemptProblems.length} 条）：`);
    for (const p of a.exemptProblems) console.error(`  · ${p}`);
    bad += 1;
  }
  if (a.uncovered.length > 0) {
    console.error(`\n✖ chain 段在 CI 没有调用者（${a.uncovered.length} 段）：`);
    for (const u of a.uncovered) {
      console.error(`  - npm run ${u.name} —— ${u.why}`);
    }
    console.error("  修法：在 workflow 的 run: 里加 `npm run <name>` / `node|bash <该段脚本文件>`，");
    console.error("        或经 package.json script 传递闭包接到 CI；确需豁免则在 EXEMPTIONS 写明 owner/reviewBy/reason。");
    bad += 1;
  }
  if (bad > 0) return 1;
  console.log("✔ chain 每段在 CI 都有调用者（直调 / 脚本文件 / 同目录同类工具 / 传递闭包）");
  console.log("✔ 静态 download-artifact 名均有同 workflow 的 upload 对应、needs 均指向已定义 job");
  return 0;
}

// ───────────────────────────── 自检（≥4 条反证） ─────────────────────────────

const SELF = fileURLToPath(import.meta.url);
const EXEMPT_NAMES = Object.keys(EXEMPTIONS);

/** 夹具：2 个豁免段恒定在链里 + 自定义段；脚本文件不真实存在（判据只看文本）。 */
function fixtureFiles({ steps = [], scripts = {}, stepsYaml, extraFiles = {}, exemptScripts = {} } = {}) {
  const allSteps = [
    ...EXEMPT_NAMES.map((n) => `npm run ${n}`),
    ...steps.map((s) => `npm run ${s}`),
  ];
  const builtIn = Object.fromEntries(
    EXEMPT_NAMES.map((n, i) => [n, exemptScripts[n] ?? `node scripts/lib/exempt-${i}.selftest.mjs`]),
  );
  const wf = [
    "name: fixture",
    "on: push",
    "jobs:",
    "  guards:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    ...(stepsYaml ?? ["      - run: echo ok"]),
  ].join("\n") + "\n";
  return {
    "package.json": { name: "fixture", private: true, scripts: { ...builtIn, ...scripts } },
    "scripts/guards-chain-steps.json": { steps: allSteps },
    ".github/workflows/ci.yml": wf,
    ...extraFiles,
  };
}

/** 正例主材：文件直调 + npm 闭包 + 同目录 eslint + 一条间接 wrapper。 */
const HAPPY = {
  steps: ["check:metric-docs", "inner", "lint:api", "wrapperProxy"],
  scripts: {
    "check:metric-docs": "node scripts/check-metric-docs.mjs",
    wrapper: "npm run inner",
    inner: "node scripts/inner-check.mjs",
    "lint:api": "cd apps/admin-api && npx eslint src",
    wrapperProxy: "node scripts/wrapper-proxy.mjs",
  },
  stepsYaml: [
    "      - run: node scripts/check-metric-docs.mjs",
    "      - run: npm run wrapper",
    "      - run: npm run lint",
    "        working-directory: apps/admin-api",
    "      - run: npm run proxy",
  ],
  extraFiles: {
    "apps/admin-api/package.json": { name: "admin-api", scripts: { lint: 'eslint "{src,test}/**/*.ts"' } },
  },
};

export function selftest() {
  const cases = [];
  const subprocess = (name, files, expect, { env, prepare } = {}) => {
    cases.push({
      name,
      fn: () => {
        const repo = makeFixtureRepo(files, { prefix: "ci-chain-parity-selftest-" });
        try {
          if (prepare) prepare(repo);
          expectExit(
            runGuard(SELF, {
              args: ["--root", repo.dir],
              env,
              timeoutMs: 5000,
            }),
            { ...expect, withinMs: 3000, label: name },
          );
        } finally {
          repo.cleanup();
        }
      },
    });
  };

  // ① 正例：4 种覆盖形态全绿（文件直调 / npm 闭包 / working-directory eslint / 子项目 wrapper）
  subprocess(
    "① 正例：四种调用形态 + 2 豁免 → 绿",
    fixtureFiles({ ...HAPPY, scripts: { ...HAPPY.scripts, proxy: "node scripts/wrapper-proxy.mjs" } }),
    { code: 0, contains: ["✔ chain 每段在 CI 都有调用者"] },
  );

  // ② 移除一个 CI step（文件直调那条）⇒ 红（任务指定的反证 1）
  subprocess(
    "② 移除某 CI step ⇒ 该段变裸奔 ⇒ 红",
    fixtureFiles({
      ...HAPPY,
      stepsYaml: HAPPY.stepsYaml.filter((l) => !l.includes("check-metric-docs.mjs")),
      scripts: { ...HAPPY.scripts, proxy: "node scripts/wrapper-proxy.mjs" },
    }),
    { code: 1, contains: ["check:metric-docs", "没有调用者"] },
  );

  // ③ 新增 chain 段但 CI 无调用者 ⇒ 红（任务指定的反证 2）
  subprocess(
    "③ 新增 chain 段且 CI 无调用者 ⇒ 红",
    fixtureFiles({
      ...HAPPY,
      steps: [...HAPPY.steps, "check:brand-new"],
      scripts: { ...HAPPY.scripts, "check:brand-new": "node scripts/check-brand-new.mjs", proxy: "node scripts/wrapper-proxy.mjs" },
    }),
    { code: 1, contains: ["check:brand-new", "没有调用者"] },
  );

  // ④ 注释掉 CI step 不算调用者（子指挥发的注释误绿）
  subprocess(
    "④ CI step 被注释 ⇒ 不算调用者 ⇒ 红",
    fixtureFiles({
      ...HAPPY,
      stepsYaml: HAPPY.stepsYaml.map((l) =>
        l.includes("check-metric-docs.mjs") ? "      # - run: node scripts/check-metric-docs.mjs" : l,
      ),
      scripts: { ...HAPPY.scripts, proxy: "node scripts/wrapper-proxy.mjs" },
    }),
    { code: 1, contains: ["check:metric-docs", "没有调用者"] },
  );

  // ⑤ npm script 名前缀不得误配：ci 调 check:foo，chain 有 check:foo:selftest（不同文件）⇒ 红
  subprocess(
    "⑤ npm 名前缀误配不得算调用者 ⇒ 红",
    fixtureFiles({
      steps: ["check:foo:selftest"],
      scripts: {
        "check:foo": "node scripts/foo-main.mjs",
        "check:foo:selftest": "node scripts/foo-selftest.mjs",
      },
      stepsYaml: ["      - run: npm run check:foo"],
    }),
    { code: 1, contains: ["check:foo:selftest", "没有调用者"] },
  );

  // ⑥ 陈旧豁免：豁免段已有 CI 调用者仍占着豁免 ⇒ 红
  subprocess(
    "⑥ 陈旧豁免（已接线仍豁免）⇒ 红",
    fixtureFiles({
      steps: ["check:metric-docs"],
      scripts: { "check:metric-docs": "node scripts/check-metric-docs.mjs" },
      exemptScripts: { "check:guard-harness": "node scripts/harness.mjs" },
      stepsYaml: [
        "      - run: node scripts/check-metric-docs.mjs",
        "      - run: node scripts/harness.mjs",
      ],
    }),
    { code: 1, contains: ["陈旧豁免", "check:guard-harness"] },
  );

  // ⑦ 豁免缺 owner ⇒ 红
  const noOwner = { ...EXEMPTIONS, "check:guard-harness": { reviewBy: "2027-03-05", reason: "r" } };
  subprocess(
    "⑦ 豁免缺 owner ⇒ 红",
    fixtureFiles(),
    { code: 1, contains: ["缺 owner"] },
    { env: { [ENV_EXEMPTIONS]: JSON.stringify(noOwner) } },
  );

  // ⑧ 豁免 reviewBy 过期 ⇒ 红（腐烂即红）
  const expired = { ...EXEMPTIONS, "check:guard-harness": { owner: "x", reviewBy: "2020-01-01", reason: "r" } };
  subprocess(
    "⑧ 豁免 reviewBy 过期 ⇒ 红",
    fixtureFiles(),
    { code: 1, contains: ["已过期", "腐烂即红"] },
    { env: { [ENV_EXEMPTIONS]: JSON.stringify(expired) } },
  );

  // ⑨ chain 事实源缺失 ⇒ 结构红（exit 2，不假装通过）
  const noChain = fixtureFiles();
  subprocess(
    "⑨ 链事实源缺失 ⇒ 结构红 exit 2",
    { "package.json": noChain["package.json"], ".github/workflows/ci.yml": noChain[".github/workflows/ci.yml"] },
    { code: 2, contains: ["guards-chain-steps.json"] },
  );

  // ── 产物 parity / needs 目标（⑩~⑮）：与本守卫共用 script + CI caller，不新增 chain 段 ──
  const artifactFixture = ({
    uploadName = "admin-web-dist",
    downloadName = "admin-web-dist",
    needsTarget = "build",
    withUpload = true,
    withName = true,
    downloadExtra = [],
    extraFiles = {},
  } = {}) => {
    const wf = [
      "name: artifact-fixture",
      "on: push",
      "jobs:",
      "  build:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      ...(withUpload
        ? [
            "      - name: upload",
            "        uses: actions/upload-artifact@v4",
            "        with:",
            `          name: ${uploadName}`,
            "          path: dist",
          ]
        : ["      - run: echo no-upload"]),
      "  consume:",
      `    needs: ${needsTarget}`,
      "    runs-on: ubuntu-latest",
      "    steps:",
      ...[
        "      - name: download",
        "        uses: actions/download-artifact@v4",
        "        with:",
        ...(withName ? [`          name: ${downloadName}`] : ["          pattern: '*'"]),
        "          path: dist",
        ...downloadExtra,
      ],
    ].join("\n") + "\n";
    return { ...fixtureFiles(), ".github/workflows/ci.yml": wf, ...extraFiles };
  };
  const uploadOnlyWf = [
    "name: other",
    "on: push",
    "jobs:",
    "  other-build:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/upload-artifact@v4",
    "        with:",
    "          name: admin-web-dist",
    "          path: dist",
  ].join("\n") + "\n";

  // ⑩ 正例：同 workflow 静态产物名 parity + needs 有效 ⇒ 绿（当前 10 workflow 同形态）
  subprocess("⑩ 产物名 + needs 正例 ⇒ 绿", artifactFixture(), {
    code: 0,
    contains: ["✔ 静态 download-artifact 名均有同 workflow 的 upload"],
  });

  // ⑪ 反证：download 名拼写漂移 ⇒ 红（未来漂移自动发现）
  subprocess("⑪ download-artifact 名拼错 ⇒ 红", artifactFixture({ downloadName: "admin-web-dst" }), {
    code: 1,
    contains: ["download-artifact 静态名", "admin-web-dst", "产物名漂移"],
  });

  // ⑫ 反证：needs 指向未定义 job ⇒ 红（悬空）
  subprocess("⑫ needs 指向未定义 job ⇒ 红", artifactFixture({ needsTarget: "buld" }), {
    code: 1,
    contains: ["needs 目标", "buld", "悬空 needs"],
  });

  // ⑬ 表达式名（matrix 展开）跳过 ⇒ 绿（保守不误红）
  subprocess(
    "⑬ 表达式产物名跳过 ⇒ 绿",
    artifactFixture({ downloadName: "admin-web-ux-e2e-${{ matrix.mode }}" }),
    { code: 0, contains: ["✔ 静态 download-artifact 名均有同 workflow 的 upload"] },
  );

  // ⑭ 跨 workflow run 下载（外部消费，with.workflow）跳过 ⇒ 绿（保守不误红）
  subprocess(
    "⑭ 跨 workflow run 下载跳过 ⇒ 绿",
    artifactFixture({ downloadName: "external-only-artifact", downloadExtra: ["          workflow: other.yml"] }),
    { code: 0, contains: ["✔ 静态 download-artifact 名均有同 workflow 的 upload"] },
  );

  // ⑮ 上传在别的 workflow ⇒ 不算本 workflow 的 parity ⇒ 红（闭包边界）
  subprocess(
    "⑮ 别的 workflow 的上传不算本 workflow parity ⇒ 红",
    artifactFixture({ withUpload: false, extraFiles: { ".github/workflows/other.yml": uploadOnlyWf } }),
    { code: 1, contains: ["download-artifact 静态名", "产物名漂移"] },
  );

  // ⑯ 无静态 name（pattern 下载全部）跳过 ⇒ 绿（无可比名字，不误红）
  subprocess("⑯ pattern 下载（无静态 name）跳过 ⇒ 绿", artifactFixture({ withName: false }), {
    code: 0,
    contains: ["✔ 静态 download-artifact 名均有同 workflow 的 upload"],
  });

  return reportCases(cases, { title: "ci-chain-parity selftest" });
}

if (isMainEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv.includes("--selftest")) {
    process.exitCode = selftest();
  } else {
    const at = argv.indexOf("--root");
    const root = at >= 0 && argv[at + 1] ? resolve(argv[at + 1]) : REPO_ROOT;
    process.exitCode = run({ root });
  }
}
