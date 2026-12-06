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
 *
 * 用法：
 *   node scripts/gen-api-reference-appendix.mjs            # 重新生成附录（写回文档）
 *   node scripts/gen-api-reference-appendix.mjs --check    # 守卫（CI）：漂移即失败
 *   node scripts/gen-api-reference-appendix.mjs --selftest # 验证判据本身（含反证）
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.cwd();
const OPENAPI = join(ROOT, "apps", "admin-api", "openapi.json");
const DOC = join(ROOT, "docs", "api-reference.md");
const START = "<!-- API-APPENDIX:START -->";
const END = "<!-- API-APPENDIX:END -->";
const METHODS = ["get", "post", "patch", "put", "delete"];
/** 源码 enum 只认这三类目录（与任务口径一致；实体/ DTO / enums）。 */
const ENUM_DIR_PARTS = new Set(["entities", "dto", "enums"]);
/** 规模下界：扫描面塌方时不能「0 个 enum / 0 个映射」永真变绿。 */
const MIN_SOURCE_ENUMS = 15;
const MIN_COVERED_ENUM_MAPPINGS = 10;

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

// ---------------------------------------------------------------------------
// 枚举新鲜度（任务 B）
//
// 真实形态（2026-12-06 对 apps/admin-api/openapi.json 实测，共 233 个 enum 节点）：
//   · `components.schemas.*.enum`：0 个（NestJS 未生成具名 enum schema）；
//   · `components.schemas.*.properties.*.enum`：197 个（响应/请求 DTO 属性）；
//   · `components.parameters.*.schema.enum`：0 个（仓库不用 components.parameters）；
//   · `paths.*.*.parameters[].schema.enum`：26 个（query 参数）；
//   · 其余为 items / additionalProperties / 内联对象里的嵌套 enum。
// 硬校验只覆盖「源码 enum 名与 openapi 节点有明确映射」的节点（见下方形态 A/B/C），
// 其余不猜，只在结果里列「未覆盖」清单。
// ---------------------------------------------------------------------------

/** 递归列出 .ts 文件（跳过测试/构建产物）。 */
function listTsFiles(dir, acc = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", "dist", "__tests__", "generated"].includes(entry.name)) continue;
      listTsFiles(p, acc);
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      acc.push(p);
    }
  }
  return acc;
}

/** 去掉块注释与行注释（避免注释里的 @ApiProperty 被当成代码）。 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

/** 从 openIndex 处的括号匹配到对应闭括号；字符串内的括号不计数。 */
const BRACKET_PAIRS = { "{": "}", "(": ")", "[": "]" };
function findMatching(src, openIndex) {
  const open = src[openIndex];
  const close = BRACKET_PAIRS[open];
  if (!close) return -1;
  let depth = 0;
  let quote = null;
  for (let i = openIndex; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 解析 enum body 的成员值；字符串/数字枚举返回数组，含动态表达式则返回 null（不猜）。 */
function parseEnumValues(body) {
  const values = [];
  let nextNumeric = 0;
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("//")) continue;
    const m = line.match(/^([A-Za-z_$][\w$]*)\s*(?:=\s*(.+?))?\s*,?$/);
    if (!m) return null;
    if (m[2] === undefined) {
      values.push(nextNumeric);
      nextNumeric += 1;
      continue;
    }
    const init = m[2].trim();
    const quoted = init.match(/^"([^"]*)"$/s) || init.match(/^'([^']*)'$/s);
    if (quoted) {
      values.push(quoted[1]);
      continue;
    }
    const numeric = init.match(/^-?\d+(?:\.\d+)?$/);
    if (numeric) {
      const n = Number(init);
      values.push(n);
      nextNumeric = n + 1;
      continue;
    }
    return null;
  }
  return values;
}

/** 收集 apps/admin-api/src 下 entities/dto/enums 目录里的 `export enum`。 */
function collectSourceEnums(root) {
  const found = new Map();
  const srcRoot = join(root, "apps", "admin-api", "src");
  for (const file of listTsFiles(srcRoot)) {
    const parts = file.split(/[\\/]/);
    if (!parts.some((p) => ENUM_DIR_PARTS.has(p))) continue;
    let src;
    try {
      src = stripComments(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const re = /export\s+enum\s+([A-Za-z_$][\w$]*)\s*\{/g;
    let m;
    while ((m = re.exec(src))) {
      const open = src.indexOf("{", m.index);
      const close = findMatching(src, open);
      if (close < 0) continue;
      const values = parseEnumValues(src.slice(open + 1, close));
      if (!values) continue;
      found.set(m[1], { name: m[1], file: file.slice(root.length + 1), values });
    }
  }
  return found;
}

/**
 * 收集「`@ApiProperty({ enum: X })` / `enum: Object.values(X)`」这种**直引源码 enum**
 * 的 DTO 属性。只有这种写法才能把 openapi 的 `Schema.property.enum` 明确归因到 X；
 * 手写字面量数组（哪怕值恰好一样）不算——那是另一份事实源，猜了只会制造假红/假绿。
 */
function collectDecoratorEnumRefs(root, sourceEnums) {
  const refs = [];
  for (const file of listTsFiles(join(root, "apps", "admin-api", "src"))) {
    let src;
    try {
      src = stripComments(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const classRe = /(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/g;
    let cm;
    while ((cm = classRe.exec(src))) {
      const classOpen = src.indexOf("{", cm.index);
      const classClose = findMatching(src, classOpen);
      if (classOpen < 0 || classClose < 0) continue;
      const body = src.slice(classOpen + 1, classClose);
      const decRe = /@ApiProperty(?:Optional)?\s*\(/g;
      let dm;
      while ((dm = decRe.exec(body))) {
        const argOpen = body.indexOf("(", dm.index);
        const argClose = findMatching(body, argOpen);
        if (argClose < 0) continue;
        const args = body.slice(argOpen + 1, argClose);
        // 只认 enum: X / enum: Object.values(X)；enum: [Object.values(X), null]
        // 这类嵌套形态不是扁平值域，不在此处建立映射（列入未覆盖）。
        const em = args.match(/\benum\s*:\s*(?:Object\.values\s*\(\s*)?([A-Za-z_$][\w$]*)/);
        if (!em || !sourceEnums.has(em[1])) continue;
        // 跳过后续装饰器（@IsOptional() 等），定位属性名。
        let pos = argClose + 1;
        while (true) {
          while (pos < body.length && /\s/.test(body[pos])) pos++;
          if (body[pos] !== "@") break;
          const nextOpen = body.indexOf("(", pos);
          if (nextOpen < 0) break;
          const nextClose = findMatching(body, nextOpen);
          if (nextClose < 0) break;
          pos = nextClose + 1;
        }
        const pm = body
          .slice(pos)
          .match(/^(?:public\s+|private\s+|protected\s+|readonly\s+)*([A-Za-z_$][\w$]*)\s*[!?]?\s*[:=]/);
        if (!pm) continue;
        refs.push({
          enumName: em[1],
          className: cm[1],
          propertyName: pm[1],
          file: file.slice(root.length + 1),
        });
      }
    }
  }
  return refs;
}

/** 把 `@Controller(prefix)` + `@Get(route)` 拼成 OpenAPI 路径（`:id` → `{id}`）。 */
function joinOpenapiPath(prefix, route) {
  const p = prefix.replace(/^\/+|\/+$/g, "");
  const r = route.replace(/^\/+|\/+$/g, "");
  const full = [p, r].filter(Boolean).join("/");
  return "/" + full.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

/**
 * 收集「query DTO 属性 ←→ 控制器方法 query 参数」的确定性映射。
 *
 * Query DTO 不会被 NestJS swagger 生成为 `components.schemas.*`；它的属性会展开成
 * `paths.<path>.<method>.parameters[].schema`。这里从 `@Controller(prefix)` 与
 * `@Get/@Post/...` 拼出 OpenAPI 路径，再从方法签名里的 `@Query() x: SomeDto` 建立
 * class → operation 的映射。只用于**明确直引源码 enum** 的 DTO 属性（见
 * collectDecoratorEnumRefs），不做任何值域猜测。
 */
function collectQueryDtoRoutes(root) {
  const routes = new Map();
  for (const file of listTsFiles(join(root, "apps", "admin-api", "src"))) {
    let src;
    try {
      src = stripComments(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const ctrlRe = /@Controller\s*\(/g;
    let cm;
    while ((cm = ctrlRe.exec(src))) {
      const ctrlOpen = src.indexOf("(", cm.index);
      const ctrlClose = findMatching(src, ctrlOpen);
      if (ctrlOpen < 0 || ctrlClose < 0) continue;
      const ctrlArgs = src.slice(ctrlOpen + 1, ctrlClose);
      const prefixMatch =
        ctrlArgs.match(/^\s*["'`]([^"'`]*)["'`]/) || ctrlArgs.match(/\bpath\s*:\s*["'`]([^"'`]*)["'`]/);
      const prefix = prefixMatch ? prefixMatch[1] : "";
      const classMatch = src.slice(ctrlClose + 1).match(/^\s*(?:export\s+)?class\s+([A-Za-z_$][\w$]*)/);
      if (!classMatch) continue;
      const classOpen = src.indexOf("{", ctrlClose + 1);
      const classClose = findMatching(src, classOpen);
      if (classOpen < 0 || classClose < 0) continue;
      const body = src.slice(classOpen + 1, classClose);
      const routeRe = /@(Get|Post|Patch|Put|Delete)\s*\(/g;
      let rm;
      while ((rm = routeRe.exec(body))) {
        const routeOpen = body.indexOf("(", rm.index);
        const routeClose = findMatching(body, routeOpen);
        if (routeOpen < 0 || routeClose < 0) continue;
        const routeArgs = body.slice(routeOpen + 1, routeClose);
        const routeMatch = routeArgs.match(/^\s*["'`]([^"'`]*)["'`]/);
        const routePath = routeMatch ? routeMatch[1] : "";
        // 跳过后续装饰器，定位方法签名。
        let pos = routeClose + 1;
        while (true) {
          while (pos < body.length && /\s/.test(body[pos])) pos++;
          if (body[pos] !== "@") break;
          const open = body.indexOf("(", pos);
          if (open < 0) break;
          const close = findMatching(body, open);
          if (close < 0) break;
          pos = close + 1;
        }
        const methodMatch = body.slice(pos).match(/^(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(/);
        if (!methodMatch) continue;
        const sigOpen = body.indexOf("(", pos);
        const sigClose = findMatching(body, sigOpen);
        if (sigOpen < 0 || sigClose < 0) continue;
        const params = body.slice(sigOpen + 1, sigClose);
        const queryMatch = params.match(
          /@Query\s*\([^)]*\)\s*[A-Za-z_$][\w$]*\s*\??\s*:\s*([A-Za-z_$][\w$]*)/,
        );
        if (!queryMatch) continue;
        const dtoName = queryMatch[1];
        const list = routes.get(dtoName) ?? [];
        list.push({ path: joinOpenapiPath(prefix, routePath), method: rm[1].toLowerCase() });
        routes.set(dtoName, list);
      }
    }
  }
  return routes;
}

/** 把一条 query DTO 属性映射解析到 operation parameter 的 enum。 */
function resolveQueryParamEnums(spec, ref, queryRoutes) {
  const routeList = queryRoutes.get(ref.className) ?? [];
  const resolved = [];
  for (const route of routeList) {
    const op = spec.paths?.[route.path]?.[route.method];
    const param = (op?.parameters ?? []).find(
      (p) => p?.name === ref.propertyName && Array.isArray(p?.schema?.enum),
    );
    if (!param) continue;
    resolved.push({
      label: `${route.method.toUpperCase()} ${route.path} 参数 ${ref.propertyName}`,
      values: param.schema.enum,
    });
  }
  return resolved;
}

/** 把一条直引映射解析到 openapi 的组件 schema 属性 enum。 */
function resolvePropertyEnum(spec, ref) {
  const schemas = spec.components?.schemas ?? {};
  const schema = schemas[ref.className];
  let prop = schema?.properties?.[ref.propertyName];
  if (prop && typeof prop === "object" && typeof prop.$ref === "string") {
    prop = schemas[prop.$ref.split("/").pop()];
  }
  if (!prop || !Array.isArray(prop.enum)) return null;
  return { label: `${ref.className}.${ref.propertyName}`, values: prop.enum };
}

const fmtValues = (values) => (values.length ? values.map((v) => JSON.stringify(v)).join(", ") : "无");

/**
 * 枚举新鲜度判据。返回：
 *   errors    — 必须红的漂移/结构问题
 *   checked   — 成功建立并逐值对账的映射数
 *   covered   — 至少有一处可对账映射的源码 enum
 *   uncovered — 没有明确映射、**不猜**的源码 enum（只报告，不判红）
 */
function checkEnumFreshness(spec, root) {
  const sourceEnums = collectSourceEnums(root);
  const errors = [];
  if (sourceEnums.size < MIN_SOURCE_ENUMS) {
    errors.push(
      `源码 enum 扫描面异常：只找到 ${sourceEnums.size} 个 export enum（下界 ${MIN_SOURCE_ENUMS}）—— 解析失效，不是枚举变少。`,
    );
  }

  const targets = [];
  const seen = new Set();
  const pushTarget = (enumName, label, values) => {
    if (seen.has(label)) return;
    seen.add(label);
    targets.push({ enumName, label, values });
  };

  // 形态 A：openapi 顶层具名 enum schema（源码 enum 名 == schema 名）。
  for (const name of sourceEnums.keys()) {
    const schema = spec.components?.schemas?.[name];
    if (schema && Array.isArray(schema.enum)) pushTarget(name, name, schema.enum);
  }

  // 形态 B：`@ApiProperty({ enum: X })` 直引 → `components.schemas.<Dto>.properties.<prop>.enum`。
  // 形态 C：同一 DTO 被 `@Query() x: SomeDto` 使用时，属性会展开为 operation parameter。
  const queryRoutes = collectQueryDtoRoutes(root);
  for (const ref of collectDecoratorEnumRefs(root, sourceEnums)) {
    const target = resolvePropertyEnum(spec, ref);
    if (target) {
      pushTarget(ref.enumName, target.label, target.values);
      continue;
    }
    for (const queryTarget of resolveQueryParamEnums(spec, ref, queryRoutes)) {
      pushTarget(ref.enumName, queryTarget.label, queryTarget.values);
    }
  }

  const covered = new Set();
  let checked = 0;
  for (const target of targets) {
    const flat = target.values.every(
      (v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean",
    );
    if (!flat) continue; // 非扁平值域不参与逐值对账（不猜）。
    checked += 1;
    covered.add(target.enumName);
    const sourceValues = [...new Set(sourceEnums.get(target.enumName).values)];
    const openapiValues = [...new Set(target.values)];
    const missing = sourceValues.filter((v) => !openapiValues.includes(v));
    const extra = openapiValues.filter((v) => !sourceValues.includes(v));
    if (missing.length || extra.length) {
      errors.push(
        `· ${target.label}（源码 enum ${target.enumName}）：缺失 [${fmtValues(missing)}]；多余 [${fmtValues(extra)}]`,
      );
    }
  }

  if (checked < MIN_COVERED_ENUM_MAPPINGS) {
    errors.push(
      `枚举映射覆盖塌方：只建立 ${checked} 处硬校验（下界 ${MIN_COVERED_ENUM_MAPPINGS}）—— 解析失效或映射全断，不是枚举变少。`,
    );
  }

  return {
    errors,
    checked,
    covered,
    uncovered: [...sourceEnums.keys()].filter((name) => !covered.has(name)),
    total: sourceEnums.size,
  };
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
  const uncovered = result.uncovered.length ? result.uncovered.join(", ") : "无";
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
  return spec;
}

function writeFixtureOpenapi(root, openapiExtraIndex = null) {
  writeFileSync(
    join(root, "apps", "admin-api", "openapi.json"),
    JSON.stringify(fixtureSpec(openapiExtraIndex), null, 2) + "\n",
    "utf8",
  );
}

function writeFixtureSource(root, sourceExtraIndex = null) {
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
  writeFileSync(join(root, "apps", "admin-api", "src", "modules", "sample", "dto", "sample.dto.ts"), lines.join("\n") + "\n", "utf8");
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
    mkdirSync(join(root, "apps", "admin-api", "src", "modules", "sample", "dto"), { recursive: true });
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

    // 反证 1：源码新增一个 enum 值、openapi 没加 → 必须红并点名。
    writeFixtureSource(root, 0);
    const redMissing = run(["--check"]);
    t("反证：源码新增 enum 值 → 红（退出码 1）", redMissing.status === 1, `status=${redMissing.status}`);
    t(
      "反证：点名 Sample0Dto.status 与缺失值 v3",
      /Sample0Dto\.status/.test(redMissing.stderr) && /v3/.test(redMissing.stderr),
      redMissing.stderr,
    );

    // 反证 2：openapi 多出一个源码没有的值 → 同样必须红并点名。
    writeFixtureSource(root, null);
    writeFixtureOpenapi(root, 1);
    const redExtra = run(["--check"]);
    t("反证：openapi 多出 enum 值 → 红（退出码 1）", redExtra.status === 1, `status=${redExtra.status}`);
    t(
      "反证：点名 Sample1Dto.status 与多余值 vX",
      /Sample1Dto\.status/.test(redExtra.stderr) && /vX/.test(redExtra.stderr),
      redExtra.stderr,
    );

    // 恢复后必须重新绿（证明反证不是靠永久红）。
    writeFixtureOpenapi(root, null);
    const greenAgain = run(["--check"]);
    t("恢复后重新绿灯", greenAgain.status === 0, greenAgain.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  if (fail > 0) {
    console.error(`\n✖ 枚举新鲜度 selftest 失败：${fail} 项`);
    return 1;
  }
  console.log("\n✔ 枚举新鲜度 selftest 通过：正例绿 + 两条反证均红且逐条点名。");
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
