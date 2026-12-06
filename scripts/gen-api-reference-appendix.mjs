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
 *   ⑤ 枚举新鲜度：openapi.json 里由源码 enum 直出的值域必须与最新源码一致——
 *      swagger 导出后若改了 `export enum` 却忘了重导出，端点附录完全看不出
 *      （summary 没变），这里按「源码 enum ↔ openapi enum 节点」的**明确映射**
 *      逐值对账；映射不明确的不猜，只列「未覆盖」，避免假红。
 *      映射形态：A 顶层 schema / B DTO 属性直引 / C query 参数 / D 手工确认的
 *      DTO 字面量数组 / E 实体 enum 经 `Object.values(X)` 或字面量数组进 openapi。
 *
 * 用法：
 *   node scripts/gen-api-reference-appendix.mjs            # 重新生成附录（写回文档）
 *   node scripts/gen-api-reference-appendix.mjs --check    # 守卫（CI）：漂移即失败
 *   node scripts/gen-api-reference-appendix.mjs --selftest # 验证判据本身（含反证）
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { checkEnumFreshness } from "./api-reference-enum-freshness.mjs";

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

function reportEnumFreshness(result) {
  if (result.errors.length > 0) {
    console.error("");
    console.error(`✖ 枚举新鲜度：源码 export enum 与 openapi.json 不一致（${result.errors.length} 处）：`);
    for (const e of result.errors) console.error("  " + e);
    console.error("");
    console.error("  修法：改完枚举/装饰器后跑 `npm run openapi:export` 重导出；**不要**改守卫放行。");
    return false;
  }
  const uncovered = result.uncovered.length
    ? result.uncovered.map((name) => `${name}（${result.reasons.get(name) ?? "原因未知"}）`).join("；")
    : "无";
  console.log(
    `✔ 枚举新鲜度：${result.checked} 处「源码 enum ↔ openapi enum 节点」逐值一致` +
      `（覆盖 ${result.covered.size}/${result.total} 个源码 export enum）；` +
      `未覆盖 ${result.uncovered.length} 个（映射不明确，不猜）：${uncovered}`,
  );
  return true;
}

// ---------------------------------------------------------------------------
// selftest：fixture 树 + 真子进程，正例必须绿、反证必须红且点名
// ---------------------------------------------------------------------------

function fixtureSpec(openapiExtraIndex = null) {
  const spec = {
    openapi: "3.0.0",
    info: { title: "fixture", version: "1.0.0" },
    paths: {},
    components: { schemas: {} },
  };
  // 规模下界 MIN_EXPECTED_PATHS=100：fixture 必须够 100 个路径才可能绿。
  for (let i = 0; i < 100; i++) {
    const p = `/dummy-${String(i).padStart(3, "0")}`;
    spec.paths[p] = {
      get: { summary: `dummy ${i}`, operationId: `dummy${i}`, responses: { "200": { description: "ok" } } },
    };
  }
  for (let i = 0; i < 15; i++) {
    const values = i === openapiExtraIndex ? ["v1", "v2", "vX"] : ["v1", "v2"];
    spec.components.schemas[`Sample${i}Dto`] = {
      type: "object",
      properties: { status: { type: "string", enum: values } },
    };
  }
  // 形态 D 夹具：手写字面量数组（源码 enum 在 entities/）。DeploymentStatus 的
  // 两条登记映射都必须有对应 openapi 节点（映射表缺失节点按结构红处理）。
  spec.components.schemas.AppDeploymentResponseDto = {
    type: "object",
    properties: { status: { type: "string", enum: ["s1", "s2"] } },
  };
  spec.components.schemas.AppReleaseRowDto = {
    type: "object",
    properties: { deploymentStatus: { type: "string", nullable: true, enum: ["s1", "s2"] } },
  };
  // 形态 E 夹具：实体 enum 经 DTO `[Object.values(X), null]` 进 openapi（嵌套数组）。
  spec.components.schemas.TaskExecutionResponseDto = {
    type: "object",
    properties: { failureReason: { type: "string", nullable: true, enum: [["reason-a", "reason-b"], null] } },
  };
  // 歧义夹具：两个字面量数组精确命中两个同值域 enum，必须不猜、只进未覆盖清单。
  spec.components.schemas.AmbiguousStatusDto = {
    type: "object",
    properties: { status: { type: "string", enum: ["dup-a", "dup-b"] } },
  };
  return spec;
}

function writeFixtureOpenapi(root, openapiExtraIndex = null) {
  writeFileSync(
    join(root, "apps", "admin-api", "openapi.json"),
    JSON.stringify(fixtureSpec(openapiExtraIndex), null, 2) + "\n",
    "utf8",
  );
}

/**
 * 写 selftest 源码夹具。`sourceExtraIndex` 控制反证 1（E{n} 加 v3）；
 * `extra.literalExtra` 控制反证 3（DeploymentStatus 加 s3，DTO 字面量数组不跟）；
 * `extra.entityExtra` 控制反证 4（ExecutionFailureReason 加 reason-c，openapi 不跟）。
 */
function writeFixtureSource(root, sourceExtraIndex = null, extra = {}) {
  const lines = [];
  for (let i = 0; i < 15; i++) {
    lines.push(`export enum E${i} {`, `  V1 = "v1",`);
    if (i === sourceExtraIndex) lines.push(`  V2 = "v2",`, `  V3 = "v3",`);
    else lines.push(`  V2 = "v2",`);
    lines.push(`}`);
  }
  // 14 个可对账映射（E0..E13）；E14 刻意没有 @ApiProperty 引用 → 未覆盖清单。
  for (let i = 0; i < 14; i++) {
    lines.push(
      `export class Sample${i}Dto {`,
      `  @ApiProperty({ enum: E${i} })`,
      `  status!: E${i};`,
      `}`,
    );
  }
  lines.push(
    `export class AmbiguousStatusDto {`,
    `  @ApiProperty({ enum: ["dup-a", "dup-b"] })`,
    `  status!: string;`,
    `}`,
  );
  const dtoDir = join(root, "apps", "admin-api", "src", "modules", "sample", "dto");
  writeFileSync(join(dtoDir, "sample.dto.ts"), lines.join("\n") + "\n", "utf8");

  const deploymentEntity = [
    `export enum DeploymentStatus {`,
    `  S1 = "s1",`,
    `  S2 = "s2",`,
    ...(extra.literalExtra ? [`  S3 = "s3",`] : []),
    `}`,
  ];
  writeFileSync(
    join(root, "apps", "admin-api", "src", "modules", "application", "entities", "app-deployment.entity.ts"),
    deploymentEntity.join("\n") + "\n",
    "utf8",
  );
  writeFileSync(
    join(root, "apps", "admin-api", "src", "modules", "application", "dto", "app-deployment-response.dto.ts"),
    [
      `export class AppDeploymentResponseDto {`,
      `  @ApiProperty({ enum: ["s1", "s2"] })`,
      `  status!: "s1" | "s2";`,
      `}`,
      `export class AppReleaseRowDto {`,
      `  @ApiProperty({ enum: ["s1", "s2"] })`,
      `  deploymentStatus!: "s1" | "s2" | null;`,
      `}`,
    ].join("\n") + "\n",
    "utf8",
  );

  const failureEntity = [
    `export enum ExecutionFailureReason {`,
    `  REASON_A = "reason-a",`,
    `  REASON_B = "reason-b",`,
    ...(extra.entityExtra ? [`  REASON_C = "reason-c",`] : []),
    `}`,
  ];
  writeFileSync(
    join(root, "apps", "admin-api", "src", "modules", "task", "entities", "task-execution.entity.ts"),
    failureEntity.join("\n") + "\n",
    "utf8",
  );
  writeFileSync(
    join(root, "apps", "admin-api", "src", "modules", "task", "dto", "task-response.dto.ts"),
    [
      `export class TaskExecutionResponseDto {`,
      `  @ApiProperty({ enum: [Object.values(ExecutionFailureReason), null] })`,
      `  failureReason!: ExecutionFailureReason | null;`,
      `}`,
    ].join("\n") + "\n",
    "utf8",
  );

  writeFileSync(
    join(root, "apps", "admin-api", "src", "modules", "sample", "entities", "dup.entity.ts"),
    [
      `export enum DupStatusAlpha {`,
      `  A = "dup-a",`,
      `  B = "dup-b",`,
      `}`,
      `export enum DupStatusBeta {`,
      `  A = "dup-a",`,
      `  B = "dup-b",`,
      `}`,
    ].join("\n") + "\n",
    "utf8",
  );
}

function writeFixtureDoc(root) {
  const toc = [];
  const sections = [];
  for (let i = 1; i <= 10; i++) {
    toc.push(`- [Section ${i}](#section-${i})`);
    sections.push(`## Section ${i}\n\n内容 ${i}`);
  }
  toc.push("- [补充端点（由 `openapi.json` 生成，勿手改）](#补充端点由-openapijson-生成勿手改)");
  const doc = `# API 参考\n\n## 目录\n\n${toc.join("\n")}\n\n---\n\n${sections.join("\n\n")}\n`;
  writeFileSync(join(root, "docs", "api-reference.md"), doc, "utf8");
}

function runSelftest() {
  console.log("api-reference 枚举新鲜度 selftest:");
  let fail = 0;
  const t = (name, cond, detail = "") => {
    if (cond) {
      console.log(`  ✔ ${name}`);
    } else {
      fail += 1;
      console.error(`  ✘ ${name}${detail ? `\n      ${detail.slice(0, 500)}` : ""}`);
    }
  };

  const root = mkdtempSync(join(tmpdir(), "acf-api-reference-selftest-"));
  const scriptPath = fileURLToPath(import.meta.url);
  const run = (args) =>
    spawnSync(process.execPath, [scriptPath, ...args], {
      cwd: root,
      encoding: "utf8",
      timeout: 120_000,
    });

  try {
    mkdirSync(join(root, "docs"), { recursive: true });
    for (const dir of [
      ["sample", "dto"],
      ["sample", "entities"],
      ["application", "dto"],
      ["application", "entities"],
      ["task", "dto"],
      ["task", "entities"],
    ]) {
      mkdirSync(join(root, "apps", "admin-api", "src", "modules", ...dir), { recursive: true });
    }
    writeFixtureOpenapi(root);
    writeFixtureSource(root);
    writeFixtureDoc(root);

    const gen = run([]);
    t("fixture 附录生成成功", gen.status === 0, gen.stderr);

    const green = run(["--check"]);
    t("正常场景绿灯（退出码 0）", green.status === 0, green.stderr);
    t(
      "正常场景报告枚举新鲜度与未覆盖清单",
      /枚举新鲜度/.test(green.stdout) && /E14/.test(green.stdout),
      green.stdout,
    );
    const uncoveredOf = (stdout) => (stdout.split("\n").find((l) => l.includes("未覆盖")) ?? "");
    t(
      "新增形态 D/E 已建立映射（DeploymentStatus / ExecutionFailureReason 不在未覆盖清单）",
      !/DeploymentStatus/.test(uncoveredOf(green.stdout)) &&
        !/ExecutionFailureReason/.test(uncoveredOf(green.stdout)),
      uncoveredOf(green.stdout),
    );

    // 反证 1：源码新增一个 enum 值、openapi 没加 → 必须红并点名。
    writeFixtureSource(root, 0);
    const redMissing = run(["--check"]);
    t("反证 1：源码新增 enum 值 → 红（退出码 1）", redMissing.status === 1, `status=${redMissing.status}`);
    t(
      "反证 1：点名 Sample0Dto.status 与缺失值 v3",
      /Sample0Dto\.status/.test(redMissing.stderr) && /v3/.test(redMissing.stderr),
      redMissing.stderr,
    );

    // 反证 2：openapi 多出一个源码没有的值 → 同样必须红并点名。
    writeFixtureSource(root, null);
    writeFixtureOpenapi(root, 1);
    const redExtra = run(["--check"]);
    t("反证 2：openapi 多出 enum 值 → 红（退出码 1）", redExtra.status === 1, `status=${redExtra.status}`);
    t(
      "反证 2：点名 Sample1Dto.status 与多余值 vX",
      /Sample1Dto\.status/.test(redExtra.stderr) && /vX/.test(redExtra.stderr),
      redExtra.stderr,
    );

    // 反证 3（新增）：手写字面量数组形态 —— 源码 enum 加值、DTO 数组没跟 ⇒ 红并点名。
    writeFixtureOpenapi(root, null);
    writeFixtureSource(root, null, { literalExtra: true });
    const redLiteral = run(["--check"]);
    t(
      "反证 3：手写字面量数组的源码 enum 加值 → 红（退出码 1）",
      redLiteral.status === 1,
      `status=${redLiteral.status}`,
    );
    t(
      "反证 3：点名 AppDeploymentResponseDto.status 与缺失值 s3",
      /AppDeploymentResponseDto\.status/.test(redLiteral.stderr) && /s3/.test(redLiteral.stderr),
      redLiteral.stderr,
    );

    // 反证 4（新增）：实体 enum 经 DTO `[Object.values(X), null]` 进 openapi ——
    // 源码加值、openapi 未跟 ⇒ 红并点名（实体本身不在 components.schemas）。
    writeFixtureSource(root, null, { entityExtra: true });
    const redEntity = run(["--check"]);
    t(
      "反证 4：实体 enum 源码加值、openapi 未跟 → 红（退出码 1）",
      redEntity.status === 1,
      `status=${redEntity.status}`,
    );
    t(
      "反证 4：点名 TaskExecutionResponseDto.failureReason 与缺失值 reason-c",
      /TaskExecutionResponseDto\.failureReason/.test(redEntity.stderr) &&
        /reason-c/.test(redEntity.stderr),
      redEntity.stderr,
    );

    // 反证 5（新增）：两个源码 enum 值集合完全相同，DTO 字面量数组同时命中两者 ⇒
    // 必须**保持绿灯**且两个 enum 都进未覆盖清单（不猜），绝不能任选其一出映射。
    writeFixtureSource(root);
    writeFixtureOpenapi(root);
    const greenAmbiguous = run(["--check"]);
    const ambiguousUncovered = uncoveredOf(greenAmbiguous.stdout);
    t(
      "反证 5：同值域两个 enum（歧义）→ 绿（退出码 0）",
      greenAmbiguous.status === 0,
      `status=${greenAmbiguous.status}\n${greenAmbiguous.stderr}`,
    );
    t(
      "反证 5：DupStatusAlpha / DupStatusBeta 均记入未覆盖清单（原因为歧义）",
      /DupStatusAlpha/.test(ambiguousUncovered) &&
        /DupStatusBeta/.test(ambiguousUncovered) &&
        /同时命中多个 enum/.test(ambiguousUncovered),
      ambiguousUncovered,
    );

    // 恢复后必须重新绿（证明反证不是靠永久红）。
    const greenAgain = run(["--check"]);
    t("恢复后重新绿灯", greenAgain.status === 0, greenAgain.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  if (fail > 0) {
    console.error(`\n✖ 枚举新鲜度 selftest 失败：${fail} 项`);
    return 1;
  }
  console.log("\n✔ 枚举新鲜度 selftest 通过：正例绿 + 5 条反证（缺值/多值/字面量数组/实体 enum/歧义不猜）均符合预期。");
  return 0;
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

const argv = process.argv.slice(2);
if (argv.includes("--selftest")) {
  process.exit(runSelftest());
}

const check = argv.includes("--check");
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

const enumResult = checkEnumFreshness(spec, ROOT);
if (!reportEnumFreshness(enumResult)) process.exit(1);

console.log(
  "✔ api-reference 端点完整：" + apiPaths.length + " 个路径全部覆盖，附录与 openapi 逐字节一致；文首目录与 h2/h3 标题双向一致。",
);
