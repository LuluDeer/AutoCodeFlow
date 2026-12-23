#!/usr/bin/env node
// DOC-GOV：文档仓库守卫（死链 / 孤儿 / 根目录洁癖）。
//
// 为什么需要它：治理前仓库有 51 条死链、77 篇孤儿文档、13 份一次性报告堆在
// 根目录，而且**没有任何东西会读它们**——问题可以静默存在几个月。本脚本把
// 这三类退化变成 CI 红灯。
//
// 判据（可用 --only=<name> 单独跑）：
//   ① links     —— Markdown 相对链接必须可解析。支持三种约定：
//                  · 原样路径存在
//                  · 无扩展名 → 补 `.md`（VitePress / GitHub 约定）
//                  · 目录 → 目录下存在 README.md 或 index.md
//   ② orphans   —— docs/ 下的文档必须能从「入口文件」沿链接走到，
//                  入口 = docs/README.md、仓库根 README.md、docs/atlas/README.md。
//                  archive/ 豁免（归档区不要求入链，见 docs/archive/README.md）。
//   ③ root-hygiene —— 仓库根目录只允许白名单内的 Markdown（README / LICENSE /
//                  CHANGELOG / CONTRIBUTING / AGENTS 等）。一次性报告一律进
//                  docs/archive/。
//   ④ bare-paths  —— 正文里用反引号写的**仓库相对路径**（`docs/…` / `scripts/…` /
//                  `apps/…` / `packages/…`）必须真实存在。
//                  为什么单列一条：①（死链）只认 Markdown 链接，而本仓的「证据出处」
//                  大量写成行内裸路径（尤其 PLAN-CLAIMS 的认领记录）。文件被移到
//                  docs/archive/ 或改名后，这类指针就**静默失效**——复核者点不开、
//                  也无法判断它是"结论的来源"还是"作者写错的名字"。判据①看不见它们，
//                  所以必须有一条专门盯它（2026-10-27 实测一次就抓到 15 处）。
//   ⑤ readme-sync —— `README.en.md` / `README.zh.md` 必须**逐字节等于**
//                  `README.md` 的 awk 切片 + 固定尾注（照抄
//                  `.github/workflows/readme-sync.yml` 的两个 step）。
//                  这两份是**构建产物**（CI 自动生成并提交），但此前没有任何判据看它们：
//                  改了 `README.md` 忘了重跑生成 → 英文/中文页停在旧内容；
//                  手改产物 → 下一次 CI 生成又把它冲掉，且没人知道曾经手改过。
//                  两种都是「文档说 A、代码/生成器说 B」，且完全静默。
//   ⑥ budget     —— 两份 append-only 内部事实源不得超过体积预算：
//                  `docs/AGENT_HANDOFF.md`（140KB / 1200 行）与
//                  `docs/PLAN-CLAIMS.md`（180KB / 600 行）。为什么单列一条：滚动归档规则（只留近 30 天）
//                  管不住**体积**——2026-12-24 实测 30 天里写了 7518 行 / 1387KB
//                  （≈645k tokens），没有 agent 能一次读进来，只能 grep 找「本次交接」。
//                  超限时运行 `node scripts/docs/rotate-handoff.mjs` 把较早段落按月份
//                  滚入 `docs/archive/handoffs/`（原文逐字保留、只重写相对链接）。
//                  夹具/临时仓库没有该文件时跳过（不静默绿：留空则视为无交接面）。
//
// 零依赖：仅 node:fs / node:path，node ≥ 18 可直接跑。
// 用法：node scripts/docs/check-docs.mjs [--only=links|orphans|root-hygiene|bare-paths|readme-sync|budget] [--json]
// 自检：node scripts/docs/check-docs.selftest.mjs
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isMainEntry } from "../lib/script-entry.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..", "..");

// 不参与扫描的目录：依赖 / 产物 / 本地索引 / 第三方包 / 工作草稿。
//
// 扫描面口径（2026-12-16，DOCS-05）：**默认只看 git 受控文件**（`git ls-files`），
// 磁盘遍历仅作为「不是 git 仓库 / git 不可用」时的兜底（自检夹具就是临时目录）。
// 因此被 `.gitignore` / `.git/info/exclude` 排除的本地草稿（`artifacts/`、
// `docs/audit-live/` 等）天然不在受控面内——不需要在这里给它们开目录后门。
// 下面这些目录名只在兜底磁盘遍历时起防御作用（受控面里本来也不会出现）。
const SKIP_DIR = new Set([
  "node_modules", ".git", ".codegraph", ".turbo", "dist", "coverage",
  ".vitepress", "dist-electron", "dist-selftest", "build", ".next",
  "test-results", "playwright-report", ".pytest_cache", ".cache",
  ".workbuddy", ".workbuddy-ai", ".kiro", ".qoder", ".zcode",
  ".codeartsdoer", ".devin", ".vscode", ".venv", "venv", "site-packages",
  "artifacts",
]);

// 仓库根允许存在的 Markdown（其余必须进 docs/archive/）
// 注：README.en.md / README.zh.md 是 readme-sync workflow 从 README.md 拆出的
// **构建产物**（CI 自动生成并提交），必须留在根目录供 GitHub / npm 直接读取。
export const ROOT_MD_ALLOWLIST = new Set([
  "README.md",
  "README.en.md",
  "README.zh.md",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "CODE_OF_CONDUCT.md",
  "SUPPORT.md",
  "AGENTS.md",
]);

// 孤儿检查的入口（从这里出发沿链接遍历，走不到的 docs 文档即孤儿）
export const ENTRY_POINTS = ["docs/README.md", "README.md", "docs/atlas/README.md"];

// 孤儿检查豁免的前缀
export const ORPHAN_EXEMPT = ["docs/archive/"];

const norm = (p) => p.replace(/\\/g, "/");

/**
 * 列出 git 受控的 Markdown 文件（仓库相对路径）；不是 git 仓库 / git 不可用时返回 null，
 * 由调用方退回磁盘遍历兜底（自检夹具目录没有 `.git`，走兜底）。
 *
 * 为什么受控面而不是磁盘面（DOCS-05）：被 `.gitignore` / `.git/info/exclude` 排除的
 * 本地草稿（`artifacts/`、`docs/audit-live/`）在 CI 克隆里根本不存在，磁盘遍历会把
 * 它们当仓库文档判孤儿/死链，制造「本地红、CI 绿」的假红。受控文件集才是判据要管的面。
 */
function gitTrackedMarkdown(root) {
  try {
    const out = execFileSync(
      "git",
      ["ls-files", "-z", "--", "*.md"],
      { cwd: root, encoding: "buffer", stdio: ["ignore", "pipe", "ignore"] },
    );
    return out
      .toString("utf8")
      .split("\0")
      .filter(Boolean)
      .map(norm)
      .sort();
  } catch {
    return null;
  }
}

/** 递归列出仓库内的 Markdown 文件（仓库相对路径；兜底磁盘遍历）。 */
export function listMarkdown(root = REPO_ROOT) {
  const tracked = gitTrackedMarkdown(root);
  if (tracked) return tracked;
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIR.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.name.endsWith(".md")) out.push(norm(path.relative(root, abs)));
    }
  })(root);
  return out.sort();
}

/**
 * 剥掉围栏代码块（``` / ~~~），只留会真正渲染成链接的正文。
 *
 * 为什么必须剥：审计报告常把命令输出原样贴进代码块，里面的
 * `[1.9.0](…compare/v1.8.0...v1.9.0)` 在 GitHub/文档站上**不是链接**（代码块
 * 内的 Markdown 不渲染），但抽取器照样把它当相对链接 → 报 4 条死链。
 * 这是判据的假红：修法只能是改审计证据原文，等于让守卫逼人篡改证据。
 */
export function stripFencedBlocks(text) {
  const out = [];
  let fence = null;
  for (const line of text.split("\n")) {
    const trimmed = line.trimStart();
    if (fence) {
      if (trimmed.startsWith(fence)) fence = null;
      continue;
    }
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      fence = trimmed.slice(0, 3);
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

/** 抽取一段 Markdown 里的所有内联链接目标（跳过外链与纯锚点）。 */
export function extractLinks(text) {
  const links = [];
  const re = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  const visible = stripFencedBlocks(text);
  while ((m = re.exec(visible))) {
    const url = m[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) continue; // http:, mailto:, data:
    if (url.startsWith("#")) continue;
    links.push(url.split("#")[0]);
  }
  return links.filter(Boolean);
}

/** 把链接解析成仓库内实际存在的目标；解析不到返回 null。 */
export function resolveTarget(root, fromRel, url) {
  const base = url.startsWith("/")
    ? path.join(root, url.slice(1))
    : path.resolve(root, path.dirname(fromRel), url);
  if (fs.existsSync(base) && fs.statSync(base).isFile()) return norm(path.relative(root, base));
  // 目录 → README.md / index.md
  if (fs.existsSync(base) && fs.statSync(base).isDirectory()) {
    for (const idx of ["README.md", "index.md"]) {
      const p = path.join(base, idx);
      if (fs.existsSync(p)) return norm(path.relative(root, p));
    }
    return null;
  }
  // 无扩展名约定 → 补 .md
  if (!path.extname(base) && fs.existsSync(`${base}.md`)) {
    return norm(path.relative(root, `${base}.md`));
  }
  return null;
}

/** 判据 ①：死链。 */
export function checkLinks(root = REPO_ROOT) {
  const errors = [];
  for (const rel of listMarkdown(root)) {
    const text = fs.readFileSync(path.join(root, rel), "utf8");
    for (const url of extractLinks(text)) {
      if (resolveTarget(root, rel, url) === null) errors.push(`${rel} → ${url}`);
    }
  }
  return errors;
}

/** 判据 ②：孤儿文档（docs/ 下从入口走不到的文档）。 */
export function checkOrphans(root = REPO_ROOT) {
  const reachable = new Set();
  const queue = ENTRY_POINTS.filter((p) => fs.existsSync(path.join(root, p)));
  for (const p of queue) reachable.add(p);
  while (queue.length) {
    const cur = queue.shift();
    const text = fs.readFileSync(path.join(root, cur), "utf8");
    for (const url of extractLinks(text)) {
      const target = resolveTarget(root, cur, url);
      if (!target || !target.endsWith(".md")) continue;
      if (reachable.has(target)) continue;
      reachable.add(target);
      queue.push(target);
    }
  }
  return listMarkdown(root)
    .filter((rel) => rel.startsWith("docs/"))
    .filter((rel) => !ORPHAN_EXEMPT.some((p) => rel.startsWith(p)))
    .filter((rel) => !reachable.has(rel));
}

/** 判据 ③：根目录 Markdown 洁癖。 */
export function checkRootHygiene(root = REPO_ROOT) {
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => e.name)
    .filter((name) => !ROOT_MD_ALLOWLIST.has(name))
    .map((name) => `${name}（根目录不允许放一次性文档，请移入 docs/archive/）`);
}

/**
 * 判据 ④ 扫的形态：正文里用行内代码写出的**仓库相对路径**。
 *
 * 为什么单列一条：判据 ①（死链）只认 Markdown 链接，而本仓的「证据出处」大量写成
 * 行内裸路径（尤其 PLAN-CLAIMS 的认领记录）。文件被移到 docs/archive/ 或改名后，
 * 这类指针**静默失效**——复核者点不开，也无法判断它是结论的来源还是作者写错的名字。
 * 判据 ① 看不见它们，所以必须有一条专门盯它（2026-10-27 实测一次抓到 15 处）。
 *
 * 三种刻意豁免（不然这条会变成噪音源而被关掉）：
 *   · 围栏代码块整体跳过——里面的路径可能是示例/模板，本就不承诺指向仓内文件；
 *   · 含三个连续点的省略写法跳过——作者主动省略了中间目录，无法按字面解析；
 *   · 源文件在 docs/archive/ 的整篇豁免——归档是历史快照，改它等于篡改当时记录。
 *
 * 实现上刻意**不用正则匹配"带反引号的大表达式"**，而是按反引号切分取奇数段
 * （行内代码总是成对出现，奇数下标即代码段）。反引号在正则字面量里要转义，
 * 两层规则叠在一起既难读也容易写错——首版正是这么写坏的。
 */
const BACKTICK = String.fromCharCode(96);

const REPO_PATH_PREFIXES = ["docs/", "scripts/", "apps/", "packages/"];
const REPO_PATH_EXTS = [
  ".md", ".mjs", ".cjs", ".js", ".ts", ".tsx",
  ".sh", ".json", ".py", ".yml", ".yaml",
];

/** 去掉围栏代码块（按行状态机，不依赖正则转义）。 */
export function stripFencedCode(text) {
  const fence = BACKTICK + BACKTICK + BACKTICK;
  const kept = [];
  let inFence = false;
  for (const line of text.split("\n")) {
    if (line.trimStart().startsWith(fence)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) kept.push(line);
  }
  return kept.join("\n");
}

/** 取出一段 Markdown 里的所有行内代码内容（已剔除围栏块）。 */
export function extractInlineCode(text) {
  const parts = stripFencedCode(text).split(BACKTICK);
  return parts.filter((_, i) => i % 2 === 1);
}

/** 这段行内代码看起来是不是一个仓库相对路径？ */
export function looksLikeRepoPath(s) {
  const v = s.trim();
  if (!REPO_PATH_PREFIXES.some((p) => v.startsWith(p))) return false;
  if (v.includes(" ") || v.includes("*") || v.includes("<") || v.includes(">")) return false;
  return REPO_PATH_EXTS.some((e) => v.endsWith(e));
}

/**
 * 判据 ④：正文裸路径指针必须指向真实存在的文件。
 *
 * 解析顺序与判据 ①（链接）保持一致，否则会大量误伤**文档内相对路径**：
 * `apps/admin-web/lighthouserc.md` 里写的 `scripts/lhci-serve.cjs` 指的是
 * `apps/admin-web/scripts/lhci-serve.cjs`，不是仓库根的 `scripts/`。
 *   1) 先按仓库根解析（本仓多数证据指针是这种写法）；
 *   2) 再按文档所在目录解析（文档内相对引用）。
 *
 * 再叠加两类**写法约定**豁免：
 *   · 花括号简写（`src/routes/{execute,deploy}.ts`）——一条写多个文件，无法按字面解析；
 *   · 省略号（三个点或 `…`）——作者主动省略中间目录。
 * 这些不是"指针失效"，是"指针本来就是一组/一段"，强行展开只会让作者放弃写指针。
 */
export function checkBarePaths(root = REPO_ROOT) {
  const errors = [];
  for (const rel of listMarkdown(root)) {
    if (rel.startsWith("docs/archive/")) continue;
    const text = fs.readFileSync(path.join(root, rel), "utf8");
    for (const span of extractInlineCode(text)) {
      if (!looksLikeRepoPath(span)) continue;
      if (span.includes("...") || span.includes("…")) continue;
      if (span.includes("{") || span.includes("}")) continue;
      if (fs.existsSync(path.join(root, span))) continue;
      if (fs.existsSync(path.resolve(root, path.dirname(rel), span))) continue;
      errors.push(rel + " → " + span + "（正文裸路径指针指向不存在的文件）");
    }
  }
  return errors;
}

/**
 * 判据 ⑥：`文件:行号` 锚点可机检（DOCS-02 / DOCS-07）。
 *
 * 背景：本仓把「引用行号」当证据纪律，但旧守卫的裸路径判据要求**以扩展名结尾**
 * 才算路径 ⇒ `file.ts:123` 形态整条逃逸；行号漂移（指向无关行、甚至超文件长度）
 * 长期存在而 CI 绿。本判据：
 *   · 只盯**带行号后缀**的锚点（`file.ts:123` / `file.ts:123-126`，en-dash 同样认）；
 *     不带行号的文件引用归判据 ④（裸路径）管，这里不重复报；
 *   · 剥掉行号后缀再判文件存在：仓库根相对 → 文档目录相对 → 唯一 basename 回退
 *     （basename 只在 `apps/` `packages/` `scripts/` 源码面查；命中多个不猜，跳过）；
 *   · 带行号时校验行号 ≤ 文件总行数（区间右端点同样校验）。
 *
 * 口径边界（避免把第三方案例 / 历史证据文档塞回假红）：
 *   · 不存在性只对**带仓库前缀**（apps/ packages/ scripts/ docs/）的路径报错；
 *     裸 basename 解析不到多半是第三方 / 示例 / 他仓引用，不猜也不红；
 *   · 路径段含 node_modules / dist / examples / open_sourse 等外置面时跳过；
 *   · 时点记录类文档豁免行号核验：ADR（决策时点快照）、plan（任务书）、design
 *     （设计/审计记录）、archive（归档），以及交接/认领/依赖评审/升级核查这类
 *     「某轮某次核实」的证据本——它们的行号属于当时快照，源码重构后漂移是预期内的，
 *     各自已有结构/新鲜度判据约束；行号核验只盯 `docs/atlas/**` 这类现状架构图。
 *   · 豁免与裸路径判据一致：围栏代码块、省略号、花括号简写。
 */
const ANCHOR_EXTS = [
  ".md", ".mjs", ".cjs", ".js", ".ts", ".tsx", ".jsx",
  ".sh", ".json", ".py", ".yml", ".yaml", ".sql", ".proto",
];
const ANCHOR_RE =
  /^([A-Za-z0-9][A-Za-z0-9._/-]*\.(?:ts|tsx|mjs|cjs|js|jsx|sh|json|py|yml|yaml|md|sql|proto))(?::(\d+)(?:[-–—](\d+))?)?$/;
const ANCHOR_PREFIXES = ["apps/", "packages/", "scripts/", "docs/"];
const ANCHOR_SKIP_SEGMENTS = ["node_modules", "dist", "examples", "open_sourse", "test-results"];
const ANCHOR_EXEMPT_PREFIX = ["docs/archive/", "docs/plan/", "docs/design/", "docs/adr/"];
const ANCHOR_EXEMPT_FILES = new Set([
  "docs/PLAN-CLAIMS.md",
  "docs/AGENT_HANDOFF.md",
  "docs/OPEN-DECISIONS.md",
  "docs/DEPENDENCY-REVIEW-LOG.md",
  "docs/AGENT-SWARM-PLAYBOOK.md",
  "docs/UPGRADING.md",
]);

/** 源文件 basename 索引（按 root 缓存）：basename → 仓库相对路径列表。 */
function basenameIndex(root) {
  const cache = basenameIndex.cache ?? (basenameIndex.cache = new Map());
  if (cache.has(root)) return cache.get(root);
  const index = new Map();
  const sourceRoots = ["apps", "packages", "scripts"];
  const indexDir = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      // 注意：不能整段套用 SKIP_DIR——顶层 `artifacts/` 草稿目录与嵌套的
      // `modules/artifacts/` 源码目录同名，后者必须进索引。
      if (["node_modules", ".git", ".codegraph", ".turbo", "dist", "coverage", ".venv", "venv"].includes(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) indexDir(abs);
      else if (ANCHOR_EXTS.some((x) => e.name.endsWith(x))) {
        const rel = norm(path.relative(root, abs));
        const list = index.get(e.name) ?? [];
        list.push(rel);
        index.set(e.name, list);
      }
    }
  };
  for (const sr of sourceRoots) indexDir(path.join(root, sr));
  cache.set(root, index);
  return index;
}

/** 解析锚点路径（已剥行号）；命中返回仓库相对路径，解析不到返回 null，歧义返回 "ambiguous"。 */
function resolveAnchorPath(root, fromRel, pathPart) {
  const rootAbs = path.join(root, pathPart);
  if (fs.existsSync(rootAbs) && fs.statSync(rootAbs).isFile()) return norm(path.relative(root, rootAbs));
  const docAbs = path.resolve(root, path.dirname(fromRel), pathPart);
  if (fs.existsSync(docAbs) && fs.statSync(docAbs).isFile()) return norm(path.relative(root, docAbs));
  const base = path.basename(pathPart);
  const hits = basenameIndex(root).get(base) ?? [];
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) return "ambiguous";
  return null;
}

/** 文件总行数（与 readme-sync 同口径：末尾换行切出的空串不计行）。 */
function fileLineCount(abs) {
  const lines = fs.readFileSync(abs, "utf8").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines.length;
}

export function checkAnchors(root = REPO_ROOT) {
  const errors = [];
  for (const rel of listMarkdown(root)) {
    if (ANCHOR_EXEMPT_PREFIX.some((p) => rel.startsWith(p))) continue;
    if (ANCHOR_EXEMPT_FILES.has(rel)) continue;
    const text = fs.readFileSync(path.join(root, rel), "utf8");
    for (const span of extractInlineCode(text)) {
      const v = span.trim();
      if (v.includes(" ") || v.includes("*") || v.includes("<") || v.includes(">")) continue;
      if (v.includes("...") || v.includes("…") || v.includes("{") || v.includes("}")) continue;
      const m = ANCHOR_RE.exec(v);
      if (!m) continue;
      const [, pathPart, lineStr, endStr] = m;
      if (!lineStr) continue; // 不带行号的文件引用归判据 ④ 管
      if (ANCHOR_SKIP_SEGMENTS.some((s) => pathPart.includes(s))) continue;
      const target = resolveAnchorPath(root, rel, pathPart);
      if (target === null) {
        // 不存在性只对带仓库前缀的路径报错；裸 basename 多半是第三方/示例/他仓引用。
        if (ANCHOR_PREFIXES.some((p) => pathPart.startsWith(p))) {
          errors.push(`${rel} → ${span}（锚点文件不存在：剥掉行号后缀后解析不到仓库内文件）`);
        }
        continue;
      }
      if (target === "ambiguous") continue; // basename 歧义：不猜，跳过
      const line = Number(lineStr);
      const end = endStr ? Number(endStr) : line;
      const count = fileLineCount(path.join(root, target));
      if (line > count || end > count) {
        errors.push(
          `${rel} → ${span}（行号 ${endStr ? `${line}-${end}` : line} 超出文件 ${count} 行：${target}）`,
        );
      }
    }
  }
  return errors;
}

/**
 * 判据 ⑤ 的生成规则：**逐字照抄 `.github/workflows/readme-sync.yml`**。
 *
 * workflow 里是两条 `awk` + 三行 `echo`：
 *   awk '/<a name="english">/,/<a name="chinese">/{ if (/<a name="chinese">/) exit; print }' README.md > README.en.md
 *   echo "" >> README.en.md; echo "---" >> README.en.md; echo "" >> README.en.md
 *   echo "📖 **[查看中文版](README.md#chinese) | View Chinese Version**" >> README.en.md
 *   awk '/<a name="chinese">/,0' README.md > README.zh.md   # 起点到文件末尾
 *
 * 这里把「切片区间 + 尾注」写成数据，而不是再实现一个生成器：口径只有一处来源
 * （workflow），本判据只做**比对**。若 workflow 改了切片规则，这里必须同步改，
 * 否则守卫会红——那是提醒，不是误报。
 */
export const README_SYNC = {
  source: "README.md",
  targets: [
    {
      product: "README.en.md",
      start: '<a name="english">',
      end: '<a name="chinese">',
      footer: "📖 **[查看中文版](README.md#chinese) | View Chinese Version**",
    },
    {
      product: "README.zh.md",
      start: '<a name="chinese">',
      end: null, // `awk '/start/,0'`：一直打印到文件末尾
      footer: "📖 **[View English Version](README.md#english) | 查看英文版**",
    },
  ],
};

/**
 * 复刻 `awk '/<start>/,/<end>/{ if (/<end>/) exit; print }'`：
 * 从**第一个**含 `start` 的行开始收集，到**第一个**含 `end` 的行为止（该行不打印）；
 * `end === null` 时收到文件末尾；`start` 找不到时返回 `null`（awk 会产出空文件）。
 *
 * `lines` 必须是「真实行」（末尾换行切出来的空串要先去掉），否则切片尾部会多一个空行。
 */
export function readmeSlice(lines, start, end) {
  const from = lines.findIndex((line) => line.includes(start));
  if (from < 0) return null;
  if (!end) return lines.slice(from);
  for (let i = from; i < lines.length; i += 1) {
    if (lines[i].includes(end)) return lines.slice(from, i);
  }
  return lines.slice(from);
}

/** 切片 + workflow 的固定尾注（三段 echo）= 产物应当逐字节等于的内容。 */
export function expectedReadmeProduct(sourceText, target) {
  const lines = sourceText.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const slice = readmeSlice(lines, target.start, target.end);
  if (slice === null) return null;
  return `${[...slice, "", "---", "", target.footer].join("\n")}\n`;
}

/**
 * 判据 ⑤：README 三语切片一致性。
 *
 * 能同时拦住两类静默腐烂：
 *   · **改了 `README.md` 忘了重跑生成** → 产物停在旧内容；
 *   · **手改产物** → 与生成规则不符，下一次 CI 生成会静默冲掉它。
 *
 * 报错刻意带「第几行起不同 + 两侧行数 + 两侧首行差异」，因为这条判据的修法永远是
 * 「重新生成」，而不是「改守卫」——必须让人一眼看出该跑什么。
 */
export function checkReadmeSync(root = REPO_ROOT) {
  const srcAbs = path.join(root, README_SYNC.source);
  if (!fs.existsSync(srcAbs)) {
    return [`${README_SYNC.source} 不存在 —— 三语切片无从核对（不是「没有产物要检查」）`];
  }
  const source = fs.readFileSync(srcAbs, "utf8");
  const errors = [];
  for (const target of README_SYNC.targets) {
    const expected = expectedReadmeProduct(source, target);
    if (expected === null) {
      errors.push(
        `${target.product}：${README_SYNC.source} 里找不到切片起点 ${target.start}` +
          `（readme-sync 的 awk 会产出空文件 → ${target.product} 会变成空文档）`,
      );
      continue;
    }
    const productAbs = path.join(root, target.product);
    if (!fs.existsSync(productAbs)) {
      errors.push(
        `${target.product} 缺失：它是 readme-sync workflow 的**构建产物**（` +
          `${README_SYNC.source} 的 awk 切片 + 固定尾注），别删、也别手工造`,
      );
      continue;
    }
    const actual = fs.readFileSync(productAbs, "utf8");
    if (actual === expected) continue;
    // 末尾换行切出来的空串不是「一行内容」——去掉它，行数才与 `wc -l` 同口径。
    const a = actual.split("\n");
    const e = expected.split("\n");
    if (a[a.length - 1] === "") a.pop();
    if (e[e.length - 1] === "") e.pop();
    const at = a.findIndex((line, idx) => line !== e[idx]);
    const lineNo = at < 0 ? Math.min(a.length, e.length) : at + 1;
    const brief = (s) => (s === undefined ? "（无此行）" : s.length > 60 ? `${s.slice(0, 60)}…` : s || "（空行）");
    errors.push(
      `${target.product} 与 ${README_SYNC.source} 的切片 + 尾注不一致：第 ${lineNo} 行起不同` +
        `（产物 ${a.length} 行 / 期望 ${e.length} 行）· 产物「${brief(a[at])}」/ 期望「${brief(e[at])}」` +
        "；修法：重跑 readme-sync workflow 的两条 awk + 尾注（见 .github/workflows/readme-sync.yml），不要手改产物",
    );
  }
  return errors;
}


/**
 * ADR 状态 base token：只取值的第一个 ASCII 词（Accepted / Proposed / Superseded）。
 * `Accepted（已落地）`、`Proposed（步骤 1/2 已落地）`、`Superseded by ADR-XXX` 一律归一到 base，
 * 括号补充说明与 "by ADR-XXX" 都不参与比较 —— 两处写法可不同，语义必须相同。
 * 解析不出（缺列 / 写法不认识 / 空串）返回 null，由调用方按结构红处理，绝不静默跳过。
 */
function adrStatusBase(raw) {
  const m = /^\s*([A-Za-z]+)/.exec(raw ?? "");
  const token = m?.[1] ?? null;
  return token !== null && /^(Accepted|Proposed|Superseded)$/.test(token) ? token : null;
}

/**
 * R60（2026-11-05）：**ADR 结构断言**（来源：`docs/adr/adr-031-replay-decision-hoist.md` 附录 A 的六条）。
 *
 * 为什么抽成通用判据而不是只查 ADR-031：附录 A 的六条其实是**任何 ADR 的最低要求**
 * （有动机/方案/影响面/回滚/分步计划/明确不做 + 状态行 + 证据锚点 + README 索引恰好 1 行）。
 * 只对 `adr-031` 硬编码，等于下一次写 ADR-032 时同一套要求要再抄一遍 ⇒ 用 **`adr-0*.md` 前缀**泛化，
 * 新增 ADR 自动被同一套规则约束（`README.md` 等非 `adr-0*` 文件不参与）。
 */
export function checkAdrStructure(root = REPO_ROOT) {
  const errors = [];
  const dir = path.join(root, "docs/adr");
  if (!fs.existsSync(dir)) return [`读不到 docs/adr/ —— ADR 目录被删了？`];
  const adrFiles = fs
    .readdirSync(dir)
    .filter((f) => /^adr-0\d+.*\.md$/.test(f))
    .sort();
  if (adrFiles.length === 0) return [`docs/adr/ 下没有任何 adr-0*.md —— 扫描面塌方`];

  const REQUIRED_SECTIONS = ["动机", "方案", "影响面", "回滚", "分步计划", "明确不做"];
  let idxText = null;
  try {
    idxText = fs.readFileSync(path.join(dir, "README.md"), "utf8");
  } catch {
    errors.push(`docs/adr/README.md 不存在 —— 索引面缺失，任何 ADR 都会"文件在、没人找得到"`);
  }

  for (const file of adrFiles) {
    // **祖父条款**：本判据源自 ADR-031 附录 A，从 ADR-031 起生效。
    // 更早的 ADR（adr-001..adr-030）写于模板成型之前，强行套用会让 30 篇存量文档同时红 ——
    // 那属于"重写历史"，应由独立立项处理；这里**明确登记**为遗留，而不是偷偷降低判据。
    const num = Number((file.match(/^adr-0*(\d+)/) ?? [])[1] ?? 0);
    if (num < 31) continue;
    const rel = `docs/adr/${file}`;
    const text = fs.readFileSync(path.join(dir, file), "utf8");
    const heads = text.split("\n").filter((l) => /^##\s/.test(l));
    for (const key of REQUIRED_SECTIONS) {
      if (!heads.some((h) => h.includes(key))) {
        errors.push(`${rel} 缺少「## …${key}…」小节 —— ADR 的最低结构要求（附录 A 第 2 条）`);
      }
    }
    const lines = text.split("\n");
    // 状态行：不止验"存在"，还要抽出 base token 供下面与索引列比对。
    const statusIdx = lines.findIndex((l) => /^状态：\S+/.test(l));
    const bodyStatus = statusIdx >= 0 ? adrStatusBase(lines[statusIdx].slice(lines[statusIdx].indexOf("：") + 1)) : null;
    if (bodyStatus === null) {
      errors.push(
        `${rel}${statusIdx >= 0 ? `:${statusIdx + 1}` : ""} 缺少/无法解析 \`状态：<Proposed|Accepted|…>\` 行` +
          `（附录 A 第 3 条；base token 必须是 Accepted / Proposed / Superseded）`,
      );
    }
    const anchors = (text.match(/[\w-]+\.(?:ts|mjs|py):\d+/g) ?? []).length;
    if (anchors < 3) {
      errors.push(`${rel} 证据锚点（\`文件:行号\`）不足 3 处（实际 ${anchors}）—— 防"无证据的架构文"（附录 A 第 4 条）`);
    }
    if (idxText !== null) {
      const id = (file.match(/^(adr-0\d+)/) ?? [])[1] ?? file;
      // 用**纯文本计数**而不是正则：`[ADR-001](file.md)` 里的方括号在正则里是字符类（R60 实测踩到 RangeError）。
      const needle = `[${id.toUpperCase()}](${file})`;
      const hit = idxText.split(needle).length - 1;
      if (hit !== 1) {
        errors.push(`docs/adr/README.md 里 ${id.toUpperCase()} 的索引行出现 ${hit} 次（要求恰好 1 次，附录 A 第 5 条）`);
      } else {
        // 值一致性：正文状态行 vs 索引表**第三列**，两侧都抽 base token。
        const idxLines = idxText.split("\n");
        const idxLineNo = idxLines.findIndex((l) => l.includes(needle)) + 1;
        const cells = idxLines[idxLineNo - 1].split("|").map((c) => c.trim());
        // 形如 `| [ADR-099](f.md) | 标题 | Proposed |`：split("|") 后 ADR 格再后两格就是状态格。
        const statusCell = cells[cells.findIndex((c) => c.includes(needle)) + 2];
        const idxStatus = adrStatusBase(statusCell);
        if (idxStatus === null) {
          errors.push(
            `docs/adr/README.md:${idxLineNo} 解析不到 ${id.toUpperCase()} 索引行第三列的状态 base token` +
              `（Accepted / Proposed / Superseded）—— 状态列缺失或写法不认识，按结构红处理`,
          );
        } else if (bodyStatus !== null && bodyStatus !== idxStatus) {
          errors.push(
            `${rel}:${statusIdx + 1} 正文状态 \`${bodyStatus}\` 与 docs/adr/README.md:${idxLineNo} 索引状态 \`${idxStatus}\` 不一致` +
              `（base token 比对，括号补充说明不参与）—— 两处必须同步`,
          );
        }
      }
    }
  }
  return errors;
}

/**
 * R77-B（2026-11-06）：**发版公告五节判据**（与 `checkAdrStructure` **平级**，不塞进它 ——
 * 否则「ADR 白名单外不参与」的边界会消失）。
 *
 * 白名单：`^docs/RELEASE-NOTES-[^/]*\.md$`（只会看发版公告，其它文档缺小节**不红**，防误伤）。
 *
 * 五节 = 一句话影响面 / 谁会被打断 / 升级步骤 / 回滚 / 自检清单，判定方式是**二级标题关键词**
 * （先剥掉围栏代码块再扫 `^## `，避免把示例里的标题当真标题）。
 */
export const RELEASE_NOTES_RE = /^docs\/RELEASE-NOTES-[^/]*\.md$/;
export const RELEASE_NOTES_SECTIONS = ["一句话影响面", "谁会被打断", "升级步骤", "回滚", "自检清单"];

export function checkReleaseNotesSections(root = REPO_ROOT) {
  const errors = [];
  const dir = path.join(root, "docs");
  if (!fs.existsSync(dir)) return ["读不到 docs/ —— 发版公告判据失去对象"];
  const files = fs
    .readdirSync(dir)
    .filter((f) => RELEASE_NOTES_RE.test(`docs/${f}`));
  if (files.length === 0) {
    errors.push("docs/ 下没有任何 RELEASE-NOTES-*.md —— 发版公告判据面为空（不许静默绿）");
    return errors;
  }
  for (const f of files) {
    const rel = `docs/${f}`;
    const raw = fs.readFileSync(path.join(dir, f), "utf8");
    // 剥围栏代码块（``` 与 ~~~ 两种），再取 `## ` 标题
    const noFence = raw.replace(/^```[\s\S]*?^```$/gm, "").replace(/^~~~[\s\S]*?^~~~$/gm, "");
    const heads = noFence.split("\n").filter((l) => /^##\s/.test(l));
    for (const key of RELEASE_NOTES_SECTIONS) {
      if (!heads.some((h) => h.includes(key))) {
        errors.push(`${rel} 缺少「## …${key}…」小节 —— 发版公告五节是硬要求（R77-B）`);
      }
    }
  }
  return errors;
}

/**
 * DOC-DEPLOY-ORDER（2026-12-05）：部署/升级文档必须与 deploy.sh 同序——
 * **迁移先于服务启动**（deploy.sh:1147 明写「迁移发生在 ⑦ start 之前」）。
 * 为什么单列一条：0206 `agent_sessions.reviewKey` / 0207 `sops.convertKey`
 * 这类「加列即写」迁移，新服务 INSERT 立即带新列；文档若把「起服务」写在
 * 「跑迁移」前面，值班照抄就会撞 `42703 undefined column`。此前两处文档
 * （deployment.md 快速部署、operations.md 两个升级 runbook）正是反序且无判据。
 * 只盯顺序，不替文档写内容；判据面为空同样红（不许静默绿）。
 */
export function checkDeployOrderDocs(root = REPO_ROOT) {
  const errors = [];
  const read = (rel) => {
    const p = path.join(root, rel);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
  };

  const dep = read("docs/deployment.md");
  if (!dep) {
    errors.push("docs/deployment.md 缺失 —— 部署顺序判据面为空（不许静默绿）");
  } else {
    const mig = dep.match(/^### 第 (\d+) 步：执行数据库迁移/m);
    const start = dep.match(/^### 第 (\d+) 步：启动所有服务/m);
    if (!mig || !start) {
      errors.push("docs/deployment.md 未同时定位到「执行数据库迁移」与「启动所有服务」步骤 —— 顺序判据定位失败");
    } else if (Number(mig[1]) >= Number(start[1])) {
      errors.push(
        `docs/deployment.md：迁移(第${mig[1]}步) 晚于 启动服务(第${start[1]}步) —— 加列即写迁移反序会撞 42703`,
      );
    }
  }

  const ops = read("docs/operations.md");
  if (!ops) {
    errors.push("docs/operations.md 缺失 —— 升级顺序判据面为空（不许静默绿）");
  } else {
    for (const heading of ["### 标准升级步骤", "### 升级步骤（低峰期执行"]) {
      const at = ops.indexOf(heading);
      if (at < 0) {
        errors.push(`docs/operations.md 缺少「${heading}」小节 —— 顺序判据定位失败`);
        continue;
      }
      const fence = ops.slice(at + heading.length).match(/```bash\n([\s\S]*?)```/);
      if (!fence) {
        errors.push(`docs/operations.md「${heading}」下无 bash 步骤块 —— 顺序判据定位失败`);
        continue;
      }
      const body = fence[1];
      const migAt = body.indexOf("migration:run:prod");
      const startAt = body.indexOf("up -d --build admin-api");
      if (migAt < 0 || startAt < 0) {
        errors.push(`docs/operations.md「${heading}」未同时出现迁移与 admin-api 启动命令 —— 判据面不完整`);
      } else if (migAt > startAt) {
        errors.push(`docs/operations.md「${heading}」先启动服务后跑迁移 —— 加列即写迁移会撞 42703`);
      }
    }
  }
  return errors;
}

export const HANDOFF_BUDGET = {
  file: "docs/AGENT_HANDOFF.md",
  maxBytes: 140 * 1024,
  maxLines: 1200,
  fix: "node scripts/docs/rotate-handoff.mjs 把较早段落滚入 docs/archive/handoffs/",
};
export const PLAN_CLAIMS_BUDGET = {
  file: "docs/PLAN-CLAIMS.md",
  maxBytes: 180 * 1024,
  maxLines: 600,
  fix: "把已完成批次迁到 docs/archive/plans/（参见文件头的归档注记）",
};
export const DOC_BUDGETS = [HANDOFF_BUDGET, PLAN_CLAIMS_BUDGET];

/**
 * DOC-BUDGET（2026-12-24）：两份会 append-only 的内部事实源的体积预算。
 *
 * 为什么需要：`docs/AGENT_HANDOFF.md` 的文件头写着「只留近 30 天」，但一天能写十几段、
 * 一段 2–6KB —— 实测 2026-12-24 为 7518 行 / 1387KB（≈645k tokens）。规则管住了**时间**，
 * 没管**体积**：没有 agent 能一次读完，只能 grep 找「本次交接」，还容易命中过期段。
 * `docs/PLAN-CLAIMS.md` 同型：663 行 604KB，其中 470KB 是 2026-09~10 的历史认领表/任务池
 * （126 行里 124 done），真正还被脚本解析的常设段（迁移时间戳分配表）只有 123KB。
 *
 * 判据只回答「超没超」（交接文件交 `scripts/docs/rotate-handoff.mjs` 切；PLAN-CLAIMS 迁归档）。
 * 上限留出余量：交接目标档 100KB / 判红 140KB；PLAN-CLAIMS 现 ~130KB / 判红 180KB。
 * 夹具/临时仓库没有该文件时跳过。
 */
export function checkDocBudget(root = REPO_ROOT) {
  const errors = [];
  for (const b of DOC_BUDGETS) {
    const abs = path.join(root, b.file);
    if (!fs.existsSync(abs)) continue; // 夹具说明：临时仓库没有这份事实源
    const text = fs.readFileSync(abs, "utf8");
    const bytes = Buffer.byteLength(text, "utf8");
    const lines = text.split("\n").length;
    if (bytes > b.maxBytes || lines > b.maxLines) {
      errors.push(
        `${b.file}：${(bytes / 1024).toFixed(1)}KB / ${lines} 行，超过预算 ${(b.maxBytes / 1024).toFixed(0)}KB / ${b.maxLines} 行 —— ${b.fix}`,
      );
    }
  }
  return errors;
}

const CHECKS = {
  links: { run: checkLinks, label: "死链" },
  orphans: { run: checkOrphans, label: "孤儿文档" },
  "root-hygiene": { run: checkRootHygiene, label: "根目录洁癖" },
  "bare-paths": { run: checkBarePaths, label: "正文裸路径指针" },
  anchors: { run: checkAnchors, label: "文件:行号锚点" },
  "readme-sync": { run: checkReadmeSync, label: "README 三语切片" },
  "adr-structure": { run: checkAdrStructure, label: "ADR 结构断言" },
  "release-notes": { run: checkReleaseNotesSections, label: "发版公告五节" },
  "deploy-order": { run: checkDeployOrderDocs, label: "部署迁移顺序" },
  budget: { run: checkDocBudget, label: "交接文件体积预算" },
};

/**
 * 报告编排：**通过项先打、失败项后打，最后一行永远是终态摘要**。
 *
 * 为什么顺序是判据的一部分（2026-11-05 R02 实测的缺陷）：
 * `npm run test:guards:repo` 是 85 段 `&&` 链，第一段 `test:docs` 就是本脚本。
 * 旧实现在循环里按 `CHECKS` 声明顺序逐条打印，失败判据在**第 2 位**、后面 3 条
 * 通过判据继续打 ✔，且没有终态行 —— 于是链断裂时可见的最后 4 行全是 ✔，
 * 退出码是 1 但没人会去读它。人读尾部判绿，agent 读尾部判绿，报告在说谎。
 *
 * 现在的契约（由 `check-docs.selftest.mjs` 的三条 CLI 黑盒用例钉住）：
 *   ① 失败时最后一行是 `✘ 判据失败：X/Y 项…`；
 *   ② ✘ 之后不再出现任何 ✔；
 *   ③ 全绿时最后一行是 `✔ 判据全过：Y/Y 项`。
 * `--json` 机器面不变（只输出 JSON，不掺人读行）。
 * `--root=<dir>` 是**测试可注入面**：让黑盒用例能在临时仓库上跑真 CLI，
 * 而不是把 main() 搬进进程里测（同 `scripts/lib/guard-selftest.mjs` 的立场）。
 */
function main(argv) {
  const onlyArg = argv.find((a) => a.startsWith("--only="));
  const rootArg = argv.find((a) => a.startsWith("--root="));
  const asJson = argv.includes("--json");
  const root = rootArg ? path.resolve(rootArg.slice("--root=".length)) : REPO_ROOT;
  const names = onlyArg ? onlyArg.slice("--only=".length).split(",") : Object.keys(CHECKS);

  let failed = 0;
  const report = {};
  const green = [];
  const red = [];
  for (const name of names) {
    const check = CHECKS[name];
    if (!check) {
      console.error(`未知判据：${name}（可选：${Object.keys(CHECKS).join(" / ")}）`);
      return 2;
    }
    const errors = check.run(root);
    report[name] = errors;
    if (errors.length) {
      failed++;
      red.push(`✘ ${check.label}：${errors.length} 项`);
      errors.forEach((e) => red.push(`   · ${e}`));
    } else {
      green.push(`✔ ${check.label}检查通过`);
    }
  }
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    green.forEach((line) => console.log(line));
    red.forEach((line) => console.error(line));
    if (failed === 0) console.log(`✔ 判据全过：${names.length}/${names.length} 项`);
    else console.error(`✘ 判据失败：${failed}/${names.length} 项未通过 —— 退出码 1，原因见上一行`);
  }
  return failed === 0 ? 0 : 1;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
