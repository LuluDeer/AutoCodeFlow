#!/usr/bin/env node
/**
 * api-reference.md 的**端点清单**与 OpenAPI 的同步守卫（含生成器）。
 *
 * 背景：`docs/api-reference.md` 里的端点表是**手写**的。实测漂移很大——OpenAPI 里 194 个路径，
 * 文档里缺 **47 个**（整个 SOP 面、agent-collab、agent sessions、通知静默、若干 removal-impact /
 * 机器面端点）。**API 参考缺端点比缺形容词严重**：读的人会以为「这个能力没有接口」。
 *
 * 做法（与 audit.md 同一模式：把易腐化的枚举交给代码）：
 *   ① 生成一段「补充端点」附录，插在 API-APPENDIX 标记之间，内容来自 openapi.json；
 *   ② 守卫要求**每个 OpenAPI 路径都出现在文档里**（正文或附录），且附录与生成结果**逐字节一致**；
 *   ③ 正文仍手写（职责、约定、鉴权说明是描述不是清单，腐化速度完全不同）。
 *   ④ 文首目录（TOC）完整性：每个 h2/h3 标题都必须登记到「目录」，反之亦然——
 *      2026-11-08 的「暂时没有可用执行器 = 503」小节（c51f4fea）新增时漏登记，
 *      而 TOC 是读者定位长文（1783 行）的唯一入口，漏登记 = 该节不可发现。
 *
 * 用法：
 *   node scripts/gen-api-reference-appendix.mjs          # 重新生成附录（写回文档）
 *   node scripts/gen-api-reference-appendix.mjs --check  # 守卫（CI）：漂移即失败
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const OPENAPI = join(ROOT, "apps", "admin-api", "openapi.json");
const DOC = join(ROOT, "docs", "api-reference.md");
const START = "<!-- API-APPENDIX:START -->";
const END = "<!-- API-APPENDIX:END -->";
const METHODS = ["get", "post", "patch", "put", "delete"];

/** 文档里的路径写法是 `:param`，OpenAPI 是 `{param}`；比对前统一成后者。 */
function normalize(p) {
  let s = p.split("?")[0].trim();
  s = s.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
  if (s.startsWith("/api/")) s = s.slice(4);
  return s;
}

function buildAppendix() {
  const spec = JSON.parse(readFileSync(OPENAPI, "utf8"));
  const rows = [];
  for (const [p, ops] of Object.entries(spec.paths ?? {})) {
    for (const m of METHODS) {
      const op = ops[m];
      if (!op) continue;
      const summary = String(op.summary ?? "").replace(/\|/g, "\\|").trim();
      rows.push({ method: m.toUpperCase(), path: p, summary });
    }
  }
  rows.sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path)));
  const lines = [];
  lines.push(START);
  lines.push("");
  lines.push("## 补充端点（由 `openapi.json` 生成，勿手改）");
  lines.push("");
  lines.push(
    "> 本节由 `scripts/gen-api-reference-appendix.mjs` 从 `apps/admin-api/openapi.json` 生成，" +
      "`scripts/gen-api-reference-appendix.mjs --check` 守卫：**少一个端点或多一个端点都会红**。",
  );
  lines.push("> 上面各节按模块手写（职责 / 约定 / 鉴权），本节只保证**端点集合完整**。");
  lines.push("");
  lines.push("共 " + rows.length + " 个操作，覆盖 " + (spec.paths ? Object.keys(spec.paths).length : 0) + " 个路径。");
  lines.push("");
  lines.push("| 方法 | 路径 | 摘要 |");
  lines.push("|---|---|---|");
  for (const r of rows) lines.push("| " + r.method + " | `" + r.path + "` | " + (r.summary || "-") + " |");
  lines.push("");
  lines.push(END);
  return lines.join("\n");
}

function extractDocPaths(doc) {
  const body = doc.split(START)[0];
  return new Set(
    [...body.matchAll(/^\|\s*(GET|POST|PATCH|PUT|DELETE)\s*\|\s*`([^`]+)`/gm)].map((m) => normalize(m[2])),
  );
}

/**
 * TOC 完整性：h2/h3 标题 ↔「## 目录」条目双向对应。
 *
 * 只比对**标签文本**而非重新实现 github-slugger：锚点形态（⚠️ 保留 FE0F、去 U+26A0
 * 之类）交给渲染器，守卫只负责「有没有登记」，避免自带一套易错的 slug 规则制造假红。
 * 剥离围栏代码块——curl 示例里的 `# 创建…` 不是标题。
 */
function checkToc(doc) {
  const visible = [];
  let fence = null;
  for (const line of doc.split("\n")) {
    const t = line.trimStart();
    if (fence) {
      if (t.startsWith(fence)) fence = null;
      visible.push("");
      continue;
    }
    if (t.startsWith("```") || t.startsWith("~~~")) {
      fence = t.slice(0, 3);
      visible.push("");
      continue;
    }
    visible.push(line);
  }
  const headings = [];
  for (let i = 0; i < visible.length; i++) {
    const m = visible[i].match(/^(#{2,3})\s+(.+?)\s*$/);
    if (m) headings.push({ line: i + 1, text: m[2] });
  }
  const tocStart = visible.findIndex((l) => l.trim() === "## 目录");
  const toc = [];
  if (tocStart >= 0) {
    for (let i = tocStart + 1; i < visible.length; i++) {
      const l = visible[i];
      if (/^---/.test(l.trim()) || (/^#{1,6}\s/.test(l) && l.trim() !== "## 目录")) break;
      const m = l.match(/^\s*-\s+\[([^\]]+)\]\(#([^)]+)\)\s*$/);
      if (m) toc.push({ line: i + 1, label: m[1] });
    }
  }
  // 规模下界：目录丢失/结构失效时不能「0 项」永真变绿
  if (toc.length < 10) return [`目录结构失效：只解析出 ${toc.length} 条 TOC 项`];
  const norm = (s) => s.replace(/`/g, "").replace(/\s+/g, " ").trim();
  const errors = [];
  for (const h of headings) {
    if (h.text === "目录") continue;
    if (!toc.some((t) => norm(t.label) === norm(h.text))) {
      errors.push(`L${h.line} 标题「${h.text}」未登记到文首目录`);
    }
  }
  for (const t of toc) {
    if (!headings.some((h) => norm(t.label) === norm(h.text))) {
      errors.push(`L${t.line} 目录项「${t.label}」没有对应标题`);
    }
  }
  return errors;
}

const check = process.argv.includes("--check");
const doc = readFileSync(DOC, "utf8");
const generated = buildAppendix();

if (!check) {
  const startIdx = doc.indexOf(START);
  const endIdx = doc.indexOf(END);
  const next =
    startIdx >= 0 && endIdx > startIdx
      ? doc.slice(0, startIdx) + generated + doc.slice(endIdx + END.length)
      : doc.trimEnd() + "\n\n" + generated + "\n";
  writeFileSync(DOC, next, "utf8");
  console.log("✔ 已生成补充端点附录（" + generated.split("\n").length + " 行）");
  process.exit(0);
}

const spec = JSON.parse(readFileSync(OPENAPI, "utf8"));
const apiPaths = Object.keys(spec.paths ?? {});
// 规模下界：openapi 结构若变（paths 被改名/嵌套），下面会「0 个路径、0 个缺失」永真变绿。
const MIN_EXPECTED_PATHS = 100;
if (apiPaths.length < MIN_EXPECTED_PATHS) {
  console.error(
    "✖ openapi.json 只解析出 " + apiPaths.length + " 个路径（下界 " + MIN_EXPECTED_PATHS + "）—— 解析失效，不是端点变少。",
  );
  process.exit(1);
}
const docPaths = extractDocPaths(doc);
const appendixOk = doc.includes(generated);
const missing = apiPaths.filter((p) => !docPaths.has(p) && !doc.includes("`" + p + "`"));

if (!appendixOk || missing.length > 0) {
  console.error("");
  if (!appendixOk) console.error("✖ 补充端点附录与 openapi.json 不一致（或缺失）");
  if (missing.length > 0) {
    console.error("✖ " + missing.length + " 个端点没出现在 api-reference.md：");
    for (const p of missing.slice(0, 20)) console.error("  " + p);
    if (missing.length > 20) console.error("  …（共 " + missing.length + " 个）");
  }
  console.error("");
  console.error("  修法：node scripts/gen-api-reference-appendix.mjs（重新生成附录）。**不要**改守卫放行。");
  process.exit(1);
}

const tocErrors = checkToc(doc);
if (tocErrors.length > 0) {
  console.error("");
  console.error("✖ api-reference 文首目录与章节标题不一致（" + tocErrors.length + " 处）：");
  for (const e of tocErrors) console.error("  " + e);
  console.error("");
  console.error("  修法：在 docs/api-reference.md「目录」补/改对应条目（锚点由渲染器按 github-slugger 生成）。");
  process.exit(1);
}

console.log(
  "✔ api-reference 端点完整：" + apiPaths.length + " 个路径全部覆盖，附录与 openapi 逐字节一致；文首目录与 h2/h3 标题双向一致。",
);
