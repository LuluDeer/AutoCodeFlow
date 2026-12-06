#!/usr/bin/env node
/**
 * `gen-api-reference-appendix.mjs --check` 的**枚举新鲜度判据**（纯库，无顶层动作）。
 *
 * 从守卫脚本外提：判据本体 + 五类映射形态（A 顶层 schema / B DTO 属性直引 /
 * C query 参数 / D 手工确认的 DTO 字面量数组 / E 实体 enum 经 Object.values 或
 * 字面量数组进 openapi）。外提原因是 gen 脚本已超过脚本尺寸阈值，拆出后两边都
 * 保持在可维护范围；文件名刻意不用 `check-` 前缀（避免被 check-guards-wired /
 * check-guard-liveness 当成新守卫登记，本切片不改那两个守卫的登记表）。
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { LITERAL_ENUM_MAPPINGS } from "./api-reference-enum-mappings.mjs";

/** 源码 enum 只认这三类目录（与任务口径一致；实体/ DTO / enums）。 */
const ENUM_DIR_PARTS = new Set(["entities", "dto", "enums"]);
/** 规模下界：扫描面塌方时不能「0 个 enum / 0 个映射」永真变绿。 */
const MIN_SOURCE_ENUMS = 15;
const MIN_COVERED_ENUM_MAPPINGS = 10;

// ---------------------------------------------------------------------------
// 枚举新鲜度（任务 B）
//
// 真实形态（2026-12-06 对 apps/admin-api/openapi.json 实测，共 233 个 enum 节点）：
//   · `components.schemas.*.enum`：0 个（NestJS 未生成具名 enum schema）；
//   · `components.schemas.*.properties.*.enum`：197 个（响应/请求 DTO 属性）；
//   · `components.parameters.*.schema.enum`：0 个（仓库不用 components.parameters）；
//   · `paths.*.*.parameters[].schema.enum`：26 个（query 参数）；
//   · 其余为 items / additionalProperties / 内联对象里的嵌套 enum。
// 硬校验只覆盖「源码 enum 名与 openapi 节点有明确映射」的节点（见下方形态 A/B/C/D/E），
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

/**
 * 解析 enum body 的成员；返回 `{ keys, values }`，含动态表达式则返回 null（不猜）。
 * keys 供 TaskPriority 这类数字枚举的 `keys-lowercase` 值域形态使用
 * （PG label = 成员名小写，见 task.entity.ts 的 normalizeTaskPriority 注释）。
 */
function parseEnumMembers(body) {
  const members = [];
  let nextNumeric = 0;
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("//")) continue;
    const m = line.match(/^([A-Za-z_$][\w$]*)\s*(?:=\s*(.+?))?\s*,?$/);
    if (!m) return null;
    if (m[2] === undefined) {
      members.push({ key: m[1], value: nextNumeric });
      nextNumeric += 1;
      continue;
    }
    const init = m[2].trim();
    const quoted = init.match(/^"([^"]*)"$/s) || init.match(/^'([^']*)'$/s);
    if (quoted) {
      members.push({ key: m[1], value: quoted[1] });
      continue;
    }
    const numeric = init.match(/^-?\d+(?:\.\d+)?$/);
    if (numeric) {
      const n = Number(init);
      members.push({ key: m[1], value: n });
      nextNumeric = n + 1;
      continue;
    }
    return null;
  }
  return { keys: members.map((m) => m.key), values: members.map((m) => m.value) };
}

/** `apps/admin-api/src/modules/<module>/...` → `<module>`；其它目录返回 null。 */
function moduleNameOf(relPath) {
  const parts = relPath.split("\\").join("/").split("/");
  const i = parts.indexOf("modules");
  return i >= 0 && parts[i + 1] ? parts[i + 1] : null;
}

/** 名字归一化（只留小写字母数字），用于属性名 ↔ enum 名的命名线索。 */
const normName = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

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
      const parsed = parseEnumMembers(src.slice(open + 1, close));
      if (!parsed) continue;
      const rel = file.slice(root.length + 1);
      found.set(m[1], {
        name: m[1],
        file: rel,
        module: moduleNameOf(rel),
        values: parsed.values,
        keys: parsed.keys,
      });
    }
  }
  return found;
}

/**
 * 字符串字面量掩码：把引号内的字符替换成空格（保留引号、长度与换行），
 * 用于在装饰器参数里按**括号深度**定位 `enum:`，不会被字符串里的 `:`/`,` 干扰。
 */
function maskStringLiterals(src) {
  let out = "";
  let quote = null;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\") {
        out += "  ";
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
        out += ch;
        continue;
      }
      out += ch === "\n" ? "\n" : " ";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      continue;
    }
    out += ch;
  }
  return out;
}

/** 按顶层逗号切分（括号/方括号/花括号内的逗号不算）。 */
function splitTopLevelCommas(src) {
  const masked = maskStringLiterals(src);
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i];
    if (ch === "{" || ch === "[" || ch === "(") depth += 1;
    else if (ch === "}" || ch === "]" || ch === ")") depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(src.slice(start, i));
      start = i + 1;
    }
  }
  if (src.slice(start).trim()) parts.push(src.slice(start));
  return parts;
}

/**
 * 取 `@ApiProperty(...)` 参数对象里**顶层**的 `enum:` 值表达式。
 * 嵌套对象（如 `properties: { status: { type: "string", enum: [...] } }`）里的
 * enum 不是属性值域，返回 null —— 避免把内联 schema 的枚举误当 DTO 属性枚举。
 */
function extractTopLevelEnumArg(args) {
  let inner = args;
  const trimmed = args.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    inner = trimmed.slice(1, -1);
  }
  const masked = maskStringLiterals(inner);
  let depth = 0;
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i];
    if (ch === "{" || ch === "[" || ch === "(") {
      depth += 1;
      continue;
    }
    if (ch === "}" || ch === "]" || ch === ")") {
      depth -= 1;
      continue;
    }
    if (depth !== 0) continue;
    if (!masked.startsWith("enum", i)) continue;
    if (/[A-Za-z0-9_$]/.test(masked[i - 1] ?? "")) continue;
    let j = i + 4;
    while (/\s/.test(masked[j])) j += 1;
    if (masked[j] !== ":") continue;
    j += 1;
    while (/\s/.test(masked[j])) j += 1;
    let end = j;
    let d = 0;
    for (; end < inner.length; end += 1) {
      const c = masked[end];
      if (c === "{" || c === "[" || c === "(") d += 1;
      else if (c === "}" || c === "]" || c === ")") {
        if (d === 0) break;
        d -= 1;
      } else if (c === "," && d === 0) break;
    }
    return inner.slice(j, end).trim();
  }
  return null;
}

/** 解析 `enum: X` / `enum: Object.values(X)` / 外层套 `[..., null]` 的直引形态。 */
function parseEnumRefExpr(expr) {
  let s = expr.trim();
  let nullableWrapped = false;
  if (s.startsWith("[") && s.endsWith("]")) {
    const parts = splitTopLevelCommas(s.slice(1, -1)).filter((p) => p.trim());
    const nonNull = parts.filter((p) => p.trim() !== "null");
    if (nonNull.length !== 1) return null;
    s = nonNull[0].trim();
    nullableWrapped = true;
  }
  let m = s.match(/^Object\.values\(\s*([A-Za-z_$][\w$]*)\s*\)$/);
  if (!m) m = s.match(/^([A-Za-z_$][\w$]*)$/);
  if (!m) return null;
  return { name: m[1], nullableWrapped };
}

/** 解析纯字面量数组 `["a", "b"]` / `[1, 2]`；含展开/标识符/表达式则返回 null。 */
function parseLiteralArrayExpr(expr) {
  const s = expr.trim();
  if (!s.startsWith("[") || !s.endsWith("]")) return null;
  const parts = splitTopLevelCommas(s.slice(1, -1));
  const values = [];
  for (const raw of parts) {
    const t = raw.trim();
    if (!t) continue;
    let m = t.match(/^"([^"\\]*(?:\\.[^"\\]*)*)"$/s);
    if (m) {
      values.push(m[1].replace(/\\(["\\])/g, "$1"));
      continue;
    }
    m = t.match(/^'([^'\\]*(?:\\.[^'\\]*)*)'$/s);
    if (m) {
      values.push(m[1].replace(/\\(['\\])/g, "$1"));
      continue;
    }
    if ((m = t.match(/^-?\d+(?:\.\d+)?$/))) {
      values.push(Number(t));
      continue;
    }
    if (t === "true" || t === "false") {
      values.push(t === "true");
      continue;
    }
    return null;
  }
  return values.length ? values : null;
}

/** 跳过属性前的后续装饰器（@IsOptional() 等），读属性名。 */
function propertyNameAfterDecorators(body, start) {
  let pos = start;
  while (true) {
    while (pos < body.length && /\s/.test(body[pos])) pos += 1;
    if (body[pos] !== "@") break;
    const open = body.indexOf("(", pos);
    if (open < 0) return null;
    const close = findMatching(body, open);
    if (close < 0) return null;
    pos = close + 1;
  }
  const pm = body
    .slice(pos)
    .match(/^(?:public\s+|private\s+|protected\s+|readonly\s+)*([A-Za-z_$][\w$]*)\s*[!?]?\s*[:=]/);
  return pm ? pm[1] : null;
}

/**
 * 收集 `@ApiProperty*` 里的 enum 值域写法，返回两类 hint：
 *   · kind="ref"    ：`enum: X` / `Object.values(X)` / `[Object.values(X), null]`
 *                     —— 直引源码 enum，可唯一归因（形态 B/C/E）；
 *   · kind="literal"：`enum: ["a", "b", ...]` 手写字面量数组（形态 D），
 *                     不直接建映射（只用于歧义诊断）；实际硬校验只认人工确认表
 *                     LITERAL_ENUM_MAPPINGS（理由见该表头注）。
 * 展开（`...CONST`）、标识符数组、动态表达式、嵌套 `properties.*.enum` 一律不猜。
 */
function collectDecoratorEnumHints(root, sourceEnums) {
  const hints = [];
  const srcRoot = join(root, "apps", "admin-api", "src");
  for (const file of listTsFiles(srcRoot)) {
    let src;
    try {
      src = stripComments(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const rel = file.slice(root.length + 1);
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
        const expr = extractTopLevelEnumArg(body.slice(argOpen + 1, argClose));
        if (!expr) continue;
        const literalValues = parseLiteralArrayExpr(expr);
        const ref = literalValues ? null : parseEnumRefExpr(expr);
        if (!literalValues && (!ref || !sourceEnums.has(ref.name))) continue;
        const propertyName = propertyNameAfterDecorators(body, argClose + 1);
        if (!propertyName) continue;
        hints.push({
          kind: literalValues ? "literal" : "ref",
          enumName: ref?.name ?? null,
          nullableWrapped: ref?.nullableWrapped ?? false,
          values: literalValues,
          className: cm[1],
          propertyName,
          file: rel,
          module: moduleNameOf(rel),
        });
      }
    }
  }
  return hints;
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
 * collectDecoratorEnumHints），不做任何值域猜测。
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

/** 把一条 query DTO 属性映射解析到 operation parameter 的 enum（支持嵌套 `[values, null]`）。 */
function resolveQueryParamEnums(spec, ref, queryRoutes) {
  const routeList = queryRoutes.get(ref.className) ?? [];
  const resolved = [];
  for (const route of routeList) {
    const op = spec.paths?.[route.path]?.[route.method];
    const param = (op?.parameters ?? []).find(
      (p) => p?.name === ref.propertyName && Array.isArray(p?.schema?.enum),
    );
    if (!param) continue;
    const values = normalizeEnumNode(param.schema.enum);
    if (!values) continue;
    resolved.push({
      label: `${route.method.toUpperCase()} ${route.path} 参数 ${ref.propertyName}`,
      values,
    });
  }
  return resolved;
}

/**
 * 归一化 openapi enum 节点。
 * NestJS 对 `enum: [Object.values(X), null]` 会导出成**嵌套数组** `[[...值], null]`
 * （ExecutionFailureReason / TaskCodeSource 实测形态）；只有扁平原始值才可比。
 */
function normalizeEnumNode(enumNode) {
  if (!Array.isArray(enumNode)) return null;
  const flat = (arr) =>
    arr.every((v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean");
  if (flat(enumNode)) return enumNode;
  const nonNull = enumNode.filter((v) => v !== null);
  if (nonNull.length === 1 && Array.isArray(nonNull[0]) && flat(nonNull[0])) return nonNull[0];
  return null;
}

/** 把一条直引映射解析到 openapi 的组件 schema 属性 enum（支持 `[values, null]` 嵌套）。 */
function resolvePropertyEnum(spec, ref) {
  const schemas = spec.components?.schemas ?? {};
  const schema = schemas[ref.className];
  let prop = schema?.properties?.[ref.propertyName];
  if (prop && typeof prop === "object" && typeof prop.$ref === "string") {
    prop = schemas[prop.$ref.split("/").pop()];
  }
  if (!prop || !Array.isArray(prop.enum)) return null;
  const values = normalizeEnumNode(prop.enum);
  if (!values) return null;
  return { label: `${ref.className}.${ref.propertyName}`, values };
}



/**
 * 形态 D 的唯一匹配裁判：只在**同一业务模块**（`modules/<m>/`）、属性名有命名线索
 * （property 去符号后是 enum 名去符号后的子串）且值域完全相同的候选里取唯一一个。
 * 多个候选（典型：两个 enum 值集合完全相同）返回 ambiguous，绝不按顺序取第一个。
 * 本函数只用于**歧义诊断**（把「值集合相同 → 不猜」写进未覆盖原因）；形态 D 的
 * 实际硬校验走人工确认表 LITERAL_ENUM_MAPPINGS，避免漂移后自动映射失配成假绿。
 */
function matchLiteralHint(hint, sourceEnums) {
  const prop = normName(hint.propertyName);
  const candidates = [];
  for (const source of sourceEnums.values()) {
    if (source.module !== hint.module) continue;
    if (!prop || !normName(source.name).includes(prop)) continue;
    const strategy = literalValuesMatch(source, hint.values);
    if (!strategy) continue;
    candidates.push({ name: source.name, valueSource: strategy });
  }
  if (candidates.length === 1) {
    return { enumName: candidates[0].name, valueSource: candidates[0].valueSource, ambiguous: [] };
  }
  return { enumName: null, valueSource: null, ambiguous: candidates.map((c) => c.name) };
}

/**
 * 字面量数组 ↔ 源码 enum 值域：完全相同返回 "values"，
 * 数字枚举按成员名小写（keys-lowercase）匹配返回 "keys-lowercase"，否则 null。
 */
function literalValuesMatch(source, literalValues) {
  const values = [...new Set(source.values)];
  const literals = [...new Set(literalValues)];
  if (values.length === literals.length && values.every((v) => literals.includes(v))) return "values";
  if (values.every((v) => typeof v === "number")) {
    const keyLabels = source.keys.map((k) => k.toLowerCase());
    if (
      keyLabels.length === literals.length &&
      literals.every((v) => typeof v === "string") &&
      keyLabels.every((v) => literals.includes(v))
    ) {
      return "keys-lowercase";
    }
  }
  return null;
}

/** 按映射表声明的 valueSource 取源码侧的期望值域。 */
function expectedValuesFor(enumName, sourceEnums, valueSource) {
  const source = sourceEnums.get(enumName);
  if (!source) return null;
  if (valueSource === "keys-lowercase") {
    if (!source.values.every((v) => typeof v === "number")) return null;
    return source.keys.map((k) => k.toLowerCase());
  }
  return [...new Set(source.values)];
}

const fmtValues = (values) => (values.length ? values.map((v) => JSON.stringify(v)).join(", ") : "无");

/**
 * 枚举新鲜度判据。返回：
 *   errors    — 必须红的漂移/结构问题
 *   checked   — 成功建立并逐值对账的映射数
 *   covered   — 至少有一处可对账映射的源码 enum
 *   uncovered — 没有明确映射、**不猜**的源码 enum（只报告，不判红）
 *   reasons   — uncovered 每个 enum 的具体原因（歧义 / 无映射）
 */
export function checkEnumFreshness(spec, root) {
  const sourceEnums = collectSourceEnums(root);
  const errors = [];
  if (sourceEnums.size < MIN_SOURCE_ENUMS) {
    errors.push(
      `源码 enum 扫描面异常：只找到 ${sourceEnums.size} 个 export enum（下界 ${MIN_SOURCE_ENUMS}）—— 解析失效，不是枚举变少。`,
    );
  }

  const targets = [];
  const seen = new Set();
  const pushTarget = (enumName, label, values, valueSource = "values") => {
    if (seen.has(label)) return;
    seen.add(label);
    targets.push({ enumName, label, values, valueSource });
  };

  // 形态 A：openapi 顶层具名 enum schema（源码 enum 名 == schema 名）。
  for (const name of sourceEnums.keys()) {
    const schema = spec.components?.schemas?.[name];
    if (!schema || !Array.isArray(schema.enum)) continue;
    const values = normalizeEnumNode(schema.enum);
    if (values) pushTarget(name, name, values);
  }

  // 形态 B：`@ApiProperty({ enum: X })` 直引 → `components.schemas.<Dto>.properties.<prop>.enum`。
  // 形态 C：同一 DTO 被 `@Query() x: SomeDto` 使用时，属性会展开为 operation parameter。
  // 形态 E：实体 enum 不在 components.schemas，但 DTO 的 `enum: [Object.values(X), null]`
  //        会把同一个值域带进 openapi（嵌套数组由 normalizeEnumNode 解包）。
  const queryRoutes = collectQueryDtoRoutes(root);
  const hints = collectDecoratorEnumHints(root, sourceEnums);
  for (const hint of hints) {
    // 形态 D 的**稳定映射只认 LITERAL_ENUM_MAPPINGS 人工确认表**：手写字面量数组
    // 没有 enum 名做锚点，源码加值后数组不跟（反证 3）时必须仍能对账；若按运行时
    // 值相等自动建映射，漂移发生瞬间会失配成「未覆盖」＝假绿。字面量 hint 在这里
    // 只参与下方歧义统计，不直接建映射。
    if (hint.kind === "literal") continue;
    const target = resolvePropertyEnum(spec, hint);
    if (target) {
      pushTarget(hint.enumName, target.label, target.values);
      continue;
    }
    for (const queryTarget of resolveQueryParamEnums(spec, hint, queryRoutes)) {
      pushTarget(hint.enumName, queryTarget.label, queryTarget.values);
    }
  }

  // 形态 D：手写字面量数组映射表（人工确认，见 LITERAL_ENUM_MAPPINGS 头注）。
  for (const mapping of LITERAL_ENUM_MAPPINGS) {
    if (!sourceEnums.has(mapping.enum)) continue; // fixture 子集不要求映射表全量存在
    const schema = spec.components?.schemas?.[mapping.schema];
    const prop = schema?.properties?.[mapping.property];
    const values = prop && Array.isArray(prop.enum) ? normalizeEnumNode(prop.enum) : null;
    if (!values) {
      // 映射表条目是人工签字的硬校验点：DTO/property 改名导致节点消失 ≠ 可以静默降级。
      errors.push(
        `· 形态 D 映射表条目失效：${mapping.schema}.${mapping.property} 在 openapi 中不存在或不是扁平 enum（源码 enum ${mapping.enum}）`,
      );
      continue;
    }
    pushTarget(mapping.enum, `${mapping.schema}.${mapping.property}`, values, mapping.valueSource);
  }

  // 歧义统计：同一个字面量数组精确命中多个源码 enum（值集合相同）时，明确记「不猜」。
  const ambiguous = new Map();
  for (const hint of hints) {
    if (hint.kind !== "literal") continue;
    const matched = matchLiteralHint(hint, sourceEnums);
    if (matched.ambiguous.length > 1) {
      for (const name of matched.ambiguous) {
        ambiguous.set(name, `${hint.className}.${hint.propertyName} 的字面量数组同时命中多个 enum`);
      }
    }
  }

  const covered = new Set();
  let checked = 0;
  for (const target of targets) {
    const flat = target.values.every(
      (v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean",
    );
    if (!flat) continue; // 非扁平值域不参与逐值对账（不猜）。
    const sourceValues = expectedValuesFor(target.enumName, sourceEnums, target.valueSource);
    if (!sourceValues) {
      errors.push(`· ${target.label}：映射配置失效（源码 enum ${target.enumName} 不存在或 valueSource 不适用）`);
      continue;
    }
    checked += 1;
    covered.add(target.enumName);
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

  const uncovered = [...sourceEnums.keys()].filter((name) => !covered.has(name));
  const reasons = new Map();
  for (const name of uncovered) {
    reasons.set(name, ambiguous.get(name) ?? "无直引装饰器/DTO 字面量/query 参数映射");
  }
  return { errors, checked, covered, uncovered, reasons, total: sourceEnums.size };
}
