// MCP 工具 schema ↔ admin-api DTO 的**对账内核**（R21/task-84）。
//
// 本文件只有纯函数（不读盘、不 exit），供 `scripts/check-mcp-admin-dto-reconcile.mjs`
// 与它的 `--selftest` 共用。I/O 与退出码在守卫里，判据在这里。
//
// ## 为什么需要它（R20 的两个真错）
//
// R20 审计 `packages/*` 时抓到两处**真错**，而当时**所有** MCP 守卫都是绿的：
//   ① `send_agent_message.content` 的 schema 写 8000，后端 `AgentMessageDto.content`
//      是 `@MaxLength(4000)` ⇒ 4001–8000 字的消息 MCP 放行、后端必 400（白跑往返）；
//   ② `decide_agent_approval.note` 是**幽灵参数** —— schema 收，而 `/grant` `/deny`
//      两个端点**没有 `@Body()`**，NestJS 直接忽略请求体，理由被静默丢弃。
//
// `scripts/mcp-tools-probe.cjs --check` 两处都绿，因为它的判据是
// 「annotations 齐不齐 / runMode 是不是 enum / required 有没有 description」——
// **数值上限**与**参数在不在后端**都不在它的判据里。`admin-hints.test.ts` 判的是
// `ADMIN only.` 前缀，`check-mcp-tool-surface`（= 同一个 probe 的 npm 别名）判的是
// 工具数与 annotations。三者的交集之外，正是这两个真错待的地方。
//
// ## 判据（本文件实现 ①~⑧）
//
//   ① **存在性**：schema 有 → DTO 有（不许幽灵参数）；DTO 必填 → schema 有。
//   ② **数值上限一致**：schema 的上限必须**逐字等于** DTO 的上限。
//   ③ **数值下限一致**（R22）：`@Min` ↔ 数值参数 `.min`。
//   ④ **枚举集合完全相等**（R22）：`@IsIn` / `@IsEnum` / TS enum ↔ `z.enum`。
//   ⑤ **正则**（R22）：双方都有正则时 pattern+flags 逐字相等（只做交集，不强制存在性）。
//   ⑥ **UTF-8 字节上限**（R23）：`@Validate(Buffer.byteLength 约束)` ↔
//      `taskParamsWithinLimits()` / `applicationManifestWithinLimits()` /
//      `deploymentEnvWithinLimits()`，逐项比数值。
//   ⑦ **嵌套 DTO 一级属性上限**（R23）：`MaintenanceWindowDto[]` 等嵌套 class 的
//      `@MaxLength/@Max/@ArrayMaxSize` ↔ `z.array(z.object(...))/z.array(CONST)` 元素属性。
//   ⑧ **query 参数存在性**（R23）：schema query 参数 ⊆ DTO 属性 ∪ controller 的
//      具名 `@Query("x")` ∪ 显式 pathParams；`dto:null` 的工具也必须能解析出名称集合。
//   ⑨ **计数口径**：`textWithin` 数**码点**，后端 `@MaxLength` 走 validator.js
//      `isLength`（同样减掉代理对 ⇒ 也是码点）。见 `COUNT_UNIT` 与守卫里的
//      `assertCountUnit`。两个数字因此可以**直接比大小**，不需要换算。
//
// ## 映射从哪来
//
// 工具名 ↔ admin 路由/DTO **没有**可推导的命名约定（`send_agent_message` 打的是
// `POST /agent/sessions/:id/messages`），所以对账**不猜**：全部映射写死在
// `scripts/mcp-admin-dto-map.json`，本文件只负责「按表核对 + 反向核对表本身」。
// 表里登记的 controller 方法会被**回读源码验证**（方法存在、`@Body()` 类型等于
// 登记的 DTO）—— 表过期会红，不会静默失效。
import { stripComments } from "./strip-comments.mjs";

/** 计数口径标记：`textWithin` 与 `@MaxLength` 都是**码点**（见守卫头注的实测）。 */
export const COUNT_UNIT = "codepoint";

/**
 * `kind:"local"` 豁免的**冻结棘轮**（R23/task-95，P1-B）。
 *
 * 背景（`docs/archive/audits/2026-11-round23-review-3.md` §1.2 实测）：`why` 原判据只有 truthy，
 * `local` 也没有数量/身份约束 ⇒ 把任意一条映射改成
 * `{"kind":"local","why":"x"}`（1 个字符）就能关掉该工具的全属性对账，
 * 与 R21 删掉的「文件级自豁免」是同一族，只是粒度换成工具。
 *
 * 三条一起才够：
 *   · `LOCAL_WHY_MIN_CHARS`：短理由 = 没理由（24 字符与 `check-package-adoption`
 *     的 `MIN_WHY_LEN` 同口径）；
 *   · `MAX_LOCAL_TOOLS`：数量上界。当前正好 1 条（`tool_search`），只许减不许增；
 *   · `LOCAL_TOOL_ALLOWLIST`：身份冻结。只压数量挡不住「把唯一一条豁免换给别的
 *     工具」—— 换完仍是 1 条，但被关灯的工具变了。新增 local 必须改这里并复核。
 */
export const LOCAL_WHY_MIN_CHARS = 24;
export const MAX_LOCAL_TOOLS = 1;
export const LOCAL_TOOL_ALLOWLIST = Object.freeze(["tool_search"]);

/**
 * `why` 必须说明「为什么没有后端路由」，不能只写长度够的泛泛理由。
 * 当前 `tool_search` 的 why 含「纯本地」，命中。
 */
export const LOCAL_WHY_KEYWORDS = /纯本地|无后端路由|没有后端路由|不发(?:任何)?\s*HTTP|仅(?:在)?本地/;

/**
 * local 工具与后端路由的**关键词匹配**口径。
 *
 * 只从 controller 的 `@Controller/@Get/@Post/...` 路径 + 方法名里取词（不扫全文，
 * 避免注释/变量名里的 `tool` 之类误报）；工具名按 snake/camel 拆词，去掉通用动词
 * 与 `tool/mcp` 这类域名词后，**所有实词都出现在同一条路由里**才算「疑似后端路由」。
 * 例：`send_agent_message` → [agent, message]，命中 `POST /agent/sessions/:id/messages`；
 * `tool_search` → 实词为空，不会误报。
 */
const LOCAL_ROUTE_STOPWORDS = new Set([
  "get", "set", "list", "create", "update", "delete", "remove", "add", "send",
  "read", "fetch", "query", "search", "run", "exec", "execute", "do", "decide",
  "deploy", "tool", "mcp", "admin", "api", "the", "and", "for", "with",
]);

function stemRouteToken(token) {
  if (token.endsWith("ies") && token.length > 4) return `${token.slice(0, -3)}y`;
  if (token.endsWith("ss") || token.endsWith("us")) return token;
  if (token.endsWith("s") && token.length > 3) return token.slice(0, -1);
  return token;
}

function routeTokens(raw) {
  return String(raw ?? "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !LOCAL_ROUTE_STOPWORDS.has(t))
    .map(stemRouteToken);
}

/** 按完整标识符/词边界匹配，避免 `toolSearch` 误命中 `toolSearchMicrocompactService` 这类前缀子串。 */
function containsWholeToken(haystack, needle) {
  if (!needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`).test(haystack);
}

/** 找 local 工具在 controller 里疑似对应的后端路由；找不到返回 null。 */
function findLocalBackendRoute(toolName, controllerSources) {
  if (!Array.isArray(controllerSources) || controllerSources.length === 0) return null;
  const name = String(toolName ?? "");
  const wanted = [...new Set(routeTokens(name))];
  for (const source of controllerSources) {
    const text = typeof source === "string" ? source : source?.text;
    if (typeof text !== "string") continue;
    const file = typeof source === "string" ? "(controller)" : (source.file ?? "(controller)");
    const stripped = stripComments(text);
    const camel = name.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
    if (name && (containsWholeToken(stripped, name) || (camel !== name && containsWholeToken(stripped, camel)))) {
      return `${file}（源码里出现工具名 ${JSON.stringify(name)}）`;
    }
    if (wanted.length === 0) continue;
    for (const method of parseControllerMethods(text)) {
      const available = new Set(routeTokens(`${method.path} ${method.method}`));
      if (wanted.every((t) => available.has(t))) {
        return `${file}#${method.method} ${method.verb} ${method.path}`;
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 通用文本工具
// ---------------------------------------------------------------------------

/** 从 `openIdx` 处的开括号找到配对的闭括号下标；找不到返回 -1。字符串字面量内的括号不计数。 */
export function findBalanced(text, openIdx) {
  const open = text[openIdx];
  const close = open === "(" ? ")" : open === "{" ? "}" : open === "[" ? "]" : null;
  if (!close) return -1;
  let depth = 0;
  let inString = null;
  for (let i = openIdx; i < text.length; i += 1) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i += 1;
      else if (c === inString) inString = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      inString = c;
      continue;
    }
    if (c === open) depth += 1;
    else if (c === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 按**顶层**逗号切分（忽略字符串与嵌套括号内的逗号）。 */
export function splitTopLevel(text) {
  const out = [];
  let depth = 0;
  let cur = "";
  let inString = null;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (inString) {
      cur += c;
      if (c === "\\") {
        cur += text[(i += 1)] ?? "";
        continue;
      }
      if (c === inString) inString = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      inString = c;
      cur += c;
      continue;
    }
    if ("([{".includes(c)) depth += 1;
    else if (")]}".includes(c)) depth -= 1;
    else if (c === "," && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** `2_147_483` → 2147483647；不是纯数字字面量则返回 null。 */
export function numericLiteral(token) {
  const t = String(token ?? "").trim();
  if (!/^[0-9][0-9_]*$/.test(t)) return null;
  return Number(t.replace(/_/g, ""));
}

/**
 * 取**顶层链**上某个方法的第一个参数源码（`z.array(z.string().min(1)).min(2)` 只取
 * 外层 `.min(2)`，不会把元素里的 `.min(1)` 误当成数组下限）。
 *
 * 为什么需要：zod 的 `.min()` 在 string/number/array 上语义不同——`z.array(z.string().min(1))`
 * 的 `.min(1)` 是**元素**最短长度，不是数组 `minItems`。直接正则会把两者混为一谈，
 * 于是「数组元素至少要 1 个字符」被当成「数组至少 1 项」，判据静默错位。
 */
export function topLevelCallArg(text, method) {
  const src = String(text ?? "");
  const needle = `.${method}(`;
  let depth = 0;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (c === "(") {
      depth += 1;
      continue;
    }
    if (c === ")") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0 && src.startsWith(needle, i)) {
      const open = i + needle.length - 1;
      const end = findBalanced(src, open);
      if (end > open) return src.slice(open + 1, end);
    }
  }
  return null;
}

/** 解析 `"x"` / `'x'` / `\`x\`` 三种字符串字面量；其他形态返回 null。 */
export function stringLiteral(token) {
  const t = String(token ?? "").trim();
  const m = /^(["'`])((?:\\.|(?!\1)[^\\])*)\1$/.exec(t);
  if (!m) return null;
  return m[2].replace(/\\(.)/g, "$1");
}

/**
 * 解析 `const NAME = 123` / `export const NAME = 1_000;` 形态的数值常量。
 *
 * 必须能解析：`textWithin(TASK_NAME_MAX_LENGTH)`、`@Max(MUTEX_GROUP_MAX_CONCURRENT_CEILING)`
 * 这类**常量间接**。解析不到时返回 null，调用方**必须判红**（不许当成"没有上限"跳过，
 * 那会让改常量名的人把闸关掉而没人知道）。
 */
export function resolveNumericConst(sources, name) {
  const ident = String(name ?? "").trim();
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(ident)) return null;
  const re = new RegExp(
    `(?:export\\s+)?const\\s+${ident.replace(/\$/g, "\\$")}\\s*(?::\\s*number\\s*)?=\\s*([0-9][0-9_]*)`,
  );
  for (const src of sources) {
    const m = re.exec(stripComments(String(src ?? "")));
    if (m) return numericLiteral(m[1]);
  }
  return null;
}

// ---------------------------------------------------------------------------
// MCP 工具 schema
// ---------------------------------------------------------------------------

/**
 * 抽 `server.tool("name", "desc", <schema>, ...)` 的 name 与 schema 源码片段。
 *
 * schema 允许两种形态：**对象字面量**，或**同文件顶层的 `const X_SCHEMA = {...}`**
 * （实测 `create_task` / `update_task` 两个工具这么写）。两种都解析不了 ⇒ 该工具
 * 返回 `schemaText: null`，守卫据此判**结构红**：读不到 schema 时若静默当成
 * "0 个参数"，漂移就永远查不出来了 —— 这正是「守卫覆盖不到真错」的形态。
 *
 * @param {string} rawText 单个源文件原文
 * @returns {Array<{name: string, schemaText: string|null, line: number}>}
 */
export function parseToolBlocks(rawText) {
  const text = stripComments(String(rawText ?? ""));
  const out = [];
  const re = /server\.tool\(\s*["']([a-z0-9_]+)["']/g;
  let m;
  while ((m = re.exec(text))) {
    const parenStart = text.indexOf("(", m.index);
    const parenEnd = findBalanced(text, parenStart);
    if (parenEnd < 0) continue;
    const args = splitTopLevel(text.slice(parenStart + 1, parenEnd));
    const raw = (args[2] ?? "").trim();
    let schemaText = null;
    if (raw.startsWith("{")) {
      schemaText = raw;
    } else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(raw)) {
      const decl = new RegExp(
        `(?:export\\s+)?const\\s+${raw}\\s*(?::[^=]+)?=\\s*\\{`,
      ).exec(text);
      if (decl) {
        const braceStart = text.indexOf("{", decl.index + decl[0].length - 1);
        const braceEnd = findBalanced(text, braceStart);
        if (braceEnd > braceStart) schemaText = text.slice(braceStart, braceEnd + 1);
      }
    }
    out.push({
      name: m[1],
      schemaText,
      schemaRef: raw.slice(0, 40),
      line: text.slice(0, m.index).split("\n").length,
    });
  }
  return out;
}

/** schema 对象字面量 → 顶层属性片段 `[{ name, text }]`。 */
export function parseSchemaProps(schemaText) {
  const s = String(schemaText ?? "").trim();
  if (!s.startsWith("{") || !s.endsWith("}")) return [];
  const out = [];
  for (const part of splitTopLevel(s.slice(1, -1))) {
    const m = /^\s*([A-Za-z0-9_$]+)\s*:/.exec(part);
    if (m) out.push({ name: m[1], text: part });
  }
  return out;
}

/** 由参数片段推断 zod 基类型（决定 `.max(N)` 落在哪个 JSON-Schema 关键字上）。 */
export function zodBaseKind(propText) {
  // ⚠️ 必须**先去掉空白**再判：本仓的链式写法经常跨行，
  //     `maxConcurrentPerDevice: z\n  .number()\n  .int()\n  .max(100)`
  // 直接匹配 `z\.number\(` 会失配 ⇒ 把数值上限误判成字符串 `maxLength` ⇒
  // 与 DTO 的 `@Max` 关键字不相等 ⇒ 该参数被**静默跳过**（"查不到 = 通过"）。
  // 这条是实测踩到的：修前 69 个上限里 maximum 记 0，而仓里明明有 @Min/@Max 对。
  const t = String(propText ?? "").replace(/\s+/g, "");
  if (/z\.array\(|\.array\(/.test(t)) return "array";
  if (/z\.(?:coerce\.)?number\(|z\.(?:coerce\.)?int\(/.test(t)) return "number";
  return "string";
}

/**
 * 抽一个 MCP 参数片段上的**上限**（下限见 {@link extractSchemaMin}，枚举见 {@link extractSchemaEnum}）。
 *
 * 认三种写法：
 *   · `textWithin(N)` —— 码点上限，落在字符串 `maxLength`；
 *   · `.max(N)` —— 按基类型落到 `maxLength` / `maximum` / `maxItems`；
 *   · `.length(N)` —— 定长，等价于 max=min=N。
 *
 * @returns {{keyword: "maxLength"|"maximum"|"maxItems", value: number|null, expr: string}|null}
 */
export function extractSchemaBound(propText, sources) {
  const text = String(propText ?? "");
  const kind = zodBaseKind(text);
  const keyword = kind === "array" ? "maxItems" : kind === "number" ? "maximum" : "maxLength";
  const tw = /\btextWithin\(\s*([0-9][0-9_]*|[A-Za-z_$][A-Za-z0-9_$]*)\s*\)/.exec(text);
  if (tw) {
    const value = numericLiteral(tw[1]) ?? resolveNumericConst(sources, tw[1]);
    return { keyword: "maxLength", value, expr: `textWithin(${tw[1]})` };
  }
  const maxArg = topLevelCallArg(text, "max");
  if (maxArg !== null && /^\s*([0-9][0-9_]*|[A-Za-z_$][A-Za-z0-9_$]*)\s*$/.test(maxArg)) {
    const token = maxArg.trim();
    const value = numericLiteral(token) ?? resolveNumericConst(sources, token);
    return { keyword, value, expr: `.max(${token})` };
  }
  const lenArg = topLevelCallArg(text, "length");
  if (lenArg !== null && /^\s*([0-9][0-9_]*|[A-Za-z_$][A-Za-z0-9_$]*)\s*$/.test(lenArg)) {
    const token = lenArg.trim();
    const value = numericLiteral(token) ?? resolveNumericConst(sources, token);
    return { keyword, value, expr: `.length(${token})` };
  }
  return null;
}

/**
 * 抽一个 MCP 参数片段上的**数值下限**（`@Min` 对账用）。
 *
 * 只认 `.min(N)`；`z.string().min(N)` / `z.array(...).min(N)` 也会返回对应关键字，
 * 由调用方只在 `minimum ↔ @Min` 时比较（类型不同不硬比）。
 *
 * @returns {{keyword: "minLength"|"minimum"|"minItems", value: number|null, expr: string}|null}
 */
export function extractSchemaMin(propText, sources) {
  const text = String(propText ?? "");
  const kind = zodBaseKind(text);
  const keyword = kind === "array" ? "minItems" : kind === "number" ? "minimum" : "minLength";
  const arg = topLevelCallArg(text, "min");
  if (arg === null || !/^\s*([0-9][0-9_]*|[A-Za-z_$][A-Za-z0-9_$]*)\s*$/.test(arg)) return null;
  const token = arg.trim();
  const value = numericLiteral(token) ?? resolveNumericConst(sources, token);
  return { keyword, value, expr: `.min(${token})` };
}

/** 解析 zod `z.enum([...])` 的数组字面量（只认全字符串字面量，其他形态返回 null）。 */
function parseZodEnumArray(inner) {
  const s = String(inner ?? "").trim();
  if (!s.startsWith("[") || !s.endsWith("]")) return null;
  const values = [];
  for (const part of splitTopLevel(s.slice(1, -1))) {
    const v = stringLiteral(part);
    if (v === null) return null;
    values.push(v);
  }
  return values.length > 0 ? values : null;
}

/** 解析 `z.union([z.enum([...]), z.int().min(1).max(4)])` 这种「枚举 + 小整数区间」值域。 */
function parseZodEnumUnion(inner) {
  const s = String(inner ?? "").trim();
  if (!s.startsWith("[") || !s.endsWith("]")) return null;
  const values = [];
  for (const part of splitTopLevel(s.slice(1, -1))) {
    const p = part.trim();
    const enumMatch = /z\s*\.\s*enum\s*\(/.exec(p);
    if (enumMatch) {
      const open = p.indexOf("(", enumMatch.index + enumMatch[0].length - 1);
      const end = findBalanced(p, open);
      const vals = end > open ? parseZodEnumArray(p.slice(open + 1, end)) : null;
      if (!vals) return null;
      values.push(...vals);
      continue;
    }
    if (/z\s*\.\s*(?:int|number)\s*\(/.test(p)) {
      const minArg = topLevelCallArg(p, "min");
      const maxArg = topLevelCallArg(p, "max");
      const min = minArg === null ? null : numericLiteral(minArg);
      const max = maxArg === null ? null : numericLiteral(maxArg);
      if (min === null || max === null || max - min > 1000 || !/\.int\s*\(/.test(p)) return null;
      for (let n = min; n <= max; n += 1) values.push(String(n));
      continue;
    }
    return null;
  }
  return values.length > 0 ? [...new Set(values)] : null;
}

/** 在 sources 里解析 `const NAME = z.enum([...])`（兼容 `z.union([enum, int-range])`）。 */
export function resolveZodEnumConst(sources, name) {
  const ident = String(name ?? "").trim();
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(ident)) return null;
  const enumRe = new RegExp(`(?:export\\s+)?const\\s+${ident.replace(/\$/g, "\\$")}\\s*(?::[^=]+)?=\\s*z\\.enum\\s*\\(`);
  const unionRe = new RegExp(`(?:export\\s+)?const\\s+${ident.replace(/\$/g, "\\$")}\\s*(?::[^=]+)?=\\s*z\\.union\\s*\\(`);
  for (const src of sources) {
    const text = stripComments(String(src ?? ""));
    const em = enumRe.exec(text);
    if (em) {
      const open = text.indexOf("(", em.index + em[0].length - 1);
      const end = findBalanced(text, open);
      const values = end > open ? parseZodEnumArray(text.slice(open + 1, end)) : null;
      if (values) return values;
    }
    const um = unionRe.exec(text);
    if (um) {
      const open = text.indexOf("(", um.index + um[0].length - 1);
      const end = findBalanced(text, open);
      const values = end > open ? parseZodEnumUnion(text.slice(open + 1, end)) : null;
      if (values) return values;
    }
  }
  return null;
}

/**
 * 抽一个 MCP 参数片段上的**枚举值域**：`z.enum([...])` 或指向 `const X = z.enum([...])`
 * 的标识符（本仓 shared.ts 里的 TASK_STATUS / TASK_RUNTIME 等都是后者）。
 *
 * @returns {{values: string[], expr: string}|{unsupported: string, expr: string}|null}
 */
export function extractSchemaEnum(propText, sources) {
  const text = String(propText ?? "");
  const inline = /z\s*\.\s*enum\s*\(/.exec(text);
  if (inline) {
    const open = text.indexOf("(", inline.index + inline[0].length - 1);
    const end = findBalanced(text, open);
    if (end < 0) return { unsupported: "z.enum 括号不配平", expr: "z.enum(...)" };
    const values = parseZodEnumArray(text.slice(open + 1, end));
    return values ? { values, expr: `z.enum([${values.join(", ")}])` } : { unsupported: "z.enum 不是全字符串数组字面量", expr: "z.enum(...)" };
  }
  const colon = text.indexOf(":");
  const rest = (colon >= 0 ? text.slice(colon + 1) : text).trim();
  const ref = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:\.|$)/.exec(rest);
  if (!ref || ref[1] === "z") return null;
  const values = resolveZodEnumConst(sources, ref[1]);
  if (values) return { values, expr: ref[1] };
  return null;
}

/** 解析正则字面量 `/body/flags`。 */
export function parseRegexLiteral(raw) {
  const text = String(raw ?? "").trim();
  const m = /^\/((?:\\\/|\\[^/]|[^/\\\n])+)\/([a-z]*)$/.exec(text);
  if (!m) return null;
  return { body: m[1], flags: m[2] };
}

/** 在 sources 里解析 `const NAME: RegExp = /body/flags`。 */
export function resolveRegexConst(sources, name) {
  const ident = String(name ?? "").trim();
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(ident)) return null;
  const re = new RegExp(`(?:export\\s+)?const\\s+${ident.replace(/\$/g, "\\$")}\\s*(?::\\s*(?:RegExp|any))?\\s*=\\s*(/(?:\\\\/|[^/\\n])+/[a-z]*)`);
  for (const src of sources) {
    const m = re.exec(stripComments(String(src ?? "")));
    if (m) {
      const lit = parseRegexLiteral(m[1]);
      if (lit) return lit;
    }
  }
  return null;
}

/**
 * R23/task-94：MCP schema 上的 UTF-8 字节上限 helpers。
 *
 * 映射保持**显式**：helper 的语义（jsonb 序列化体积 / env 键数+键值字节）无法从
 * 调用点推断；但 helper 的实现会被回读核对（必须仍然出现字节调用），所以
 * 「helper 名还在、实现被换成 `.length`」会判红，而不是假绿。
 */
const SCHEMA_BYTE_HELPERS = {
  taskParamsWithinLimits: {
    kind: "jsonBytes",
    constant: "TASK_PARAMS_MAX_BYTES",
  },
  applicationManifestWithinLimits: {
    kind: "jsonBytes",
    constant: "APPLICATION_MANIFEST_MAX_BYTES",
  },
  deploymentEnvWithinLimits: {
    kind: "envBytes",
    maxKeys: "DEPLOYMENT_ENV_MAX_KEYS",
    maxValueBytes: "DEPLOYMENT_ENV_VALUE_MAX_BYTES",
    maxKeyBytes: "DEPLOYMENT_ENV_VALUE_MAX_BYTES",
  },
};

function findFunctionBody(sources, name) {
  const re = new RegExp(`(?:export\\s+)?function\\s+${name}\\s*\\(`);
  for (const src of sources ?? []) {
    const text = stripComments(String(src ?? ""));
    const m = re.exec(text);
    if (!m) continue;
    const brace = text.indexOf("{", m.index + m[0].length);
    if (brace < 0) continue;
    const end = findBalanced(text, brace);
    if (end > brace) return text.slice(brace + 1, end);
  }
  return null;
}

/** helper 的实现里必须仍有字节口径调用（防止 helper 被改成字符长度后仍被信任）。 */
function helperHasByteCheck(sources, name) {
  const body = findFunctionBody(sources, name);
  if (body === null) return false;
  return /Buffer\s*\.\s*byteLength|jsonByteLength\s*\(|utf8ByteLength\s*\(/.test(body);
}

/**
 * 抽一个 MCP 参数片段上的字节上限。
 *
 * @returns {{kind: "jsonBytes"|"envBytes", values: object, expr: string}|{unsupported: string, expr: string}|null}
 */
export function extractSchemaByteBound(propText, sources) {
  const text = String(propText ?? "");
  for (const [helper, spec] of Object.entries(SCHEMA_BYTE_HELPERS)) {
    if (!new RegExp(`\\b${helper}\\s*\\(`).test(text)) continue;
    if (!helperHasByteCheck(sources, helper)) {
      return { unsupported: `${helper}() 的实现里找不到字节口径调用`, expr: `${helper}()` };
    }
    const resolved = resolveDtoByteConstraint(spec, sources);
    return resolved ? { ...resolved, expr: `${helper}()` } : { unsupported: `${helper}() 的常量解析不到`, expr: `${helper}()` };
  }
  // 内联 Buffer.byteLength / jsonByteLength 无法安全还原语义：明确判红，不许当没有。
  if (/Buffer\s*\.\s*byteLength|jsonByteLength\s*\(|utf8ByteLength\s*\(/.test(text)) {
    return { unsupported: "内联字节检查无法解析", expr: text.trim().slice(0, 80) };
  }
  return null;
}

/** 解析 `const NAME = z.object({ ... })`（兼容 `.strict()` 等后缀）。 */
export function resolveZodObjectConst(sources, name) {
  const ident = String(name ?? "").trim();
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(ident)) return null;
  const re = new RegExp(
    `(?:export\\s+)?const\\s+${ident.replace(/\$/g, "\\$")}\\s*(?::[^=]+)?=\\s*z\\s*\\.\\s*object\\s*\\(\\s*\\{`,
  );
  for (const src of sources ?? []) {
    const text = stripComments(String(src ?? ""));
    const m = re.exec(text);
    if (!m) continue;
    const brace = text.indexOf("{", m.index + m[0].length - 1);
    const end = findBalanced(text, brace);
    if (end > brace) return text.slice(brace, end + 1);
  }
  return null;
}

/**
 * 从嵌套 schema 参数里解析出**一级对象属性**：
 *   · `z.array(MAINTENANCE_WINDOW_ITEM)` → 解析 shared.ts 的 `const ... = z.object({...})`
 *   · `z.array(z.object({...}))` / `z.object({...})` → 直接切对象字面量
 *
 * 只做一层；嵌套 DTO 的嵌套 DTO 不在本轮判据内（见守卫头注的残余风险）。
 *
 * @returns {{props: Array<{name: string, text: string}>, expr: string}|null}
 */
export function extractNestedSchemaProps(propText, sources) {
  const text = String(propText ?? "");
  const arrayRef = /z\s*\.\s*array\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\)/.exec(text);
  if (arrayRef) {
    const objectText = resolveZodObjectConst(sources, arrayRef[1]);
    if (!objectText) return null;
    return { props: parseSchemaProps(objectText), expr: arrayRef[0].replace(/\s+/g, "") };
  }
  const objectAt = /z\s*\.\s*object\s*\(\s*\{/.exec(text);
  if (objectAt) {
    const brace = text.indexOf("{", objectAt.index + objectAt[0].length - 1);
    const end = findBalanced(text, brace);
    if (end > brace) return { props: parseSchemaProps(text.slice(brace, end + 1)), expr: "z.object({...})" };
  }
  return null;
}

/**
 * 抽一个 MCP 参数片段上的 `.regex(/.../)`（数组元素里的 `.regex` 也算——`@Matches(..., {each:true})`
 * 对应的正是元素级正则）。
 */
export function extractSchemaRegex(propText, sources) {
  const text = String(propText ?? "");
  const m = /\.regex\s*\(/.exec(text);
  if (!m) return null;
  const open = text.indexOf("(", m.index);
  const end = findBalanced(text, open);
  if (end < 0) return { unsupported: ".regex 括号不配平", expr: ".regex(...)" };
  const arg = splitTopLevel(text.slice(open + 1, end))[0] ?? "";
  const lit = parseRegexLiteral(arg);
  if (lit) return { ...lit, expr: arg.trim() };
  const ident = /^[A-Za-z_$][A-Za-z0-9_$]*$/.exec(arg.trim());
  if (ident) {
    const resolved = resolveRegexConst(sources, ident[0]);
    if (resolved) return { ...resolved, expr: ident[0] };
  }
  return { unsupported: ".regex 首参不是可解析的正则字面量/常量", expr: arg.trim().slice(0, 80) };
}

// ---------------------------------------------------------------------------
// admin-api DTO
// ---------------------------------------------------------------------------

const DTO_BOUND_DECORATORS = {
  MaxLength: "maxLength",
  Max: "maximum",
  ArrayMaxSize: "maxItems",
};

/**
 * R23/task-94：**UTF-8 字节**上限的约束名登记表。
 *
 * 为什么是「显式登记」而不是通用解析 `@Validate(...)`：字节判定写在任意
 * `ValidatorConstraint` 的 `validate()` 里，可能是 `Buffer.byteLength(JSON.stringify(v))`
 * （jsonb 载荷体积），也可能是「键数 + 每个键/值各算字节」（env），还可能夹带
 * 无法从 AST 恢复的语义。这里只收**已经人工确认**的三个实现，并在
 * `findByteConstraintNames()` 里扫源码：某个 `@Validate` 指向的约束类含
 * `Buffer.byteLength` 却不在本表 ⇒ 守卫判红（`BYTE_CONSTRAINT_UNSUPPORTED`），
 * 新加字节约束必须显式登记，不能静默漏过。值本身仍从源码常量解析，不写死数字。
 */
export const DTO_BYTE_CONSTRAINTS = {
  TaskParamsMaxBytes: {
    kind: "jsonBytes",
    constant: "TASK_PARAMS_MAX_BYTES",
  },
  TaskParamsMaxBytesConstraint: {
    kind: "jsonBytes",
    constant: "TASK_PARAMS_MAX_BYTES",
  },
  ApplicationManifestSizeConstraint: {
    kind: "jsonBytes",
    constant: "APPLICATION_MANIFEST_MAX_BYTES",
  },
  DeploymentEnvSizeConstraint: {
    kind: "envBytes",
    maxKeys: "DEPLOYMENT_ENV_MAX_KEYS",
    maxValueBytes: "DEPLOYMENT_ENV_VALUE_MAX_BYTES",
    maxKeyBytes: "DEPLOYMENT_ENV_VALUE_MAX_BYTES",
  },
};

/** 把 DTO 属性上的装饰器识别成字节约束（只认登记表内的名字）。 */
export function pickDtoByteConstraint(decorators) {
  for (const d of decorators ?? []) {
    let target = null;
    if (d.name === "Validate") {
      const m = /^([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(String(d.args ?? "").trim());
      target = m ? m[1] : null;
    } else {
      target = d.name;
    }
    if (!target) continue;
    const spec = DTO_BYTE_CONSTRAINTS[target];
    if (spec) {
      return { ...spec, decorator: target, expr: `@${d.name}(${String(d.args ?? "")})` };
    }
  }
  return null;
}

/**
 * 扫 admin-api 源码里所有含 `Buffer.byteLength` 的 `class` 名。
 *
 * 只用于**发现未登记的字节约束**：`@Validate(FooConstraint)` 若 Foo 的实现里出现
 * 字节调用、又不在 {@link DTO_BYTE_CONSTRAINTS}，守卫判结构红，而不是当成
 * 「没有字节上限」静默跳过。`TaskParamsMaxBytes()` 这种**函数形态**的装饰器
 * 不在类扫描面里，由登记表直接覆盖（它是本仓唯一的函数形态，且登记表回读
 * 装饰器名本身）。
 */
export function findByteConstraintNames(sources) {
  const out = new Set();
  for (const src of sources ?? []) {
    const text = stripComments(String(src ?? ""));
    const re = /\bclass\s+([A-Za-z0-9_$]+)[^{]*\{/g;
    let m;
    while ((m = re.exec(text))) {
      const brace = text.indexOf("{", m.index + m[0].length - 1);
      const end = findBalanced(text, brace);
      if (end <= brace) continue;
      const body = text.slice(brace + 1, end);
      if (/Buffer\s*\.\s*byteLength|byteLength\s*\(/.test(body)) out.add(m[1]);
    }
  }
  return out;
}

/** 字节约束的数值解析：常量名 → 数字，解析不到返回 null。 */
export function resolveDtoByteConstraint(spec, sources) {
  if (!spec) return null;
  if (spec.kind === "jsonBytes") {
    const value = resolveNumericConst(sources, spec.constant);
    return value === null ? null : { kind: spec.kind, values: { maxBytes: value } };
  }
  if (spec.kind === "envBytes") {
    const maxKeys = resolveNumericConst(sources, spec.maxKeys);
    const maxValueBytes = resolveNumericConst(sources, spec.maxValueBytes);
    const maxKeyBytes = resolveNumericConst(sources, spec.maxKeyBytes);
    if (maxKeys === null || maxValueBytes === null || maxKeyBytes === null) return null;
    return { kind: spec.kind, values: { maxKeys, maxKeyBytes, maxValueBytes } };
  }
  return null;
}

/**
 * 抽一个 DTO 类（**不要求 `export`** —— `HumanReplyDto` 就内联在
 * `sop.controller.ts` 里且没有 export）的属性与 class-validator 上限。
 *
 * @returns {{found: boolean, props: Array<{name: string, optional: boolean,
 *   bound: {decorator: string, keyword: string, value: number|null, expr: string}|null}>}}
 */
export function parseDtoClass(rawText, className) {
  const text = stripComments(String(rawText ?? ""));
  const declRe = new RegExp(
    `(?:^|\\n)\\s*(?:export\\s+)?(?:abstract\\s+)?class\\s+${className}\\b([^{]*)\\{`,
  );
  const decl = declRe.exec(text);
  if (!decl) return { found: false, props: [], extends: null };
  const ext = /\bextends\s+([A-Za-z0-9_$.]+(?:\s*\([^)]*\))?)/.exec(decl[1] ?? "");
  const braceStart = text.indexOf("{", decl.index + decl[0].length - 1);
  const braceEnd = findBalanced(text, braceStart);
  if (braceEnd < 0) return { found: false, props: [], extends: null };
  const body = text.slice(braceStart + 1, braceEnd);

  const props = [];
  let decorators = [];
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /\s/.test(body[i])) i += 1;
    if (i >= body.length) break;
    if (body[i] === "@") {
      let j = i + 1;
      while (j < body.length && /[A-Za-z0-9_.$]/.test(body[j])) j += 1;
      const name = body.slice(i + 1, j);
      while (j < body.length && /\s/.test(body[j])) j += 1;
      if (body[j] === "(") {
        const end = findBalanced(body, j);
        if (end < 0) break;
        decorators.push({ name, args: body.slice(j + 1, end) });
        i = end + 1;
      } else {
        decorators.push({ name, args: "" });
        i = j;
      }
      continue;
    }
    // 属性声明：读到顶层 `;`
    let j = i;
    let depth = 0;
    while (j < body.length) {
      const c = body[j];
      if ("([{<".includes(c)) depth += 1;
      else if (")]}>".includes(c)) depth -= 1;
      else if (c === ";" && depth <= 0) break;
      j += 1;
    }
    const declText = body.slice(i, j);
    // 跳过静态辅助字段/方法（如 `static formatDeniedError = ...`），它们不是实例请求 DTO 字段。
    if (/^\s*(?:(?:public|private|protected)\s+)?static\b/.test(declText)) {
      decorators = [];
      i = j + 1;
      continue;
    }
    const pm = /^\s*([A-Za-z0-9_$]+)\s*(\?)?\s*(?::\s*([^;=]+))?/.exec(declText);
    if (pm) {
      const type = pm[3] ? pm[3].trim() : null;
      props.push({
        name: pm[1],
        optional: pm[2] === "?",
        type,
        bound: pickDtoBound(decorators),
        min: pickDtoMin(decorators),
        enumSpec: pickDtoEnum(decorators, type),
        regexSpec: pickDtoRegex(decorators),
        byteSpec: pickDtoByteConstraint(decorators),
        // 仅用于发现「含 Buffer.byteLength 但未登记」的 @Validate 约束。
        decoratorTargets: decorators
          .map((d) =>
            d.name === "Validate"
              ? /^([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(String(d.args ?? "").trim())?.[1] ?? null
              : d.name,
          )
          .filter(Boolean),
      });
    }
    decorators = [];
    i = j + 1;
  }
  return { found: true, props, extends: ext ? ext[1] : null };
}

/**
 * 合并继承链上的属性（**基类在前、子类覆盖**）。
 *
 * 必须做：`AuditQueryDto extends PaginationDto extends PageQueryDto`，
 * `pageSize` 的 `@Max(100)` 写在**基类**里。只看子类自己的 body 会让
 * `pageSize` 在上限对账里被**静默跳过** —— 又一处「查不到 = 通过」。
 *
 * @param {string} className
 * @param {(name: string) => {found: boolean, props: Array<object>, extends: string|null}|null} lookup
 * @returns {Array<object>} 属性表（同名取子类）
 */
export function mergeInheritedProps(className, lookup) {
  const chain = [];
  const seen = new Set();
  let cur = className;
  let forceOptional = false;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const parsed = lookup(cur);
    if (!parsed?.found) break;
    // `extends PartialType(CreateXDto)`（@nestjs/swagger）：**基类**属性全量继承**并置为可选**。
    // `UpdateTaskDto` / `UpdateApplicationDto` / `UpdateMutexGroupDto` 三个都是这个形态 ——
    // 不解析它，这三个工具的每个参数都会被误判成「幽灵参数」。
    // 注意 forceOptional 要作用在**父类**那一段，不能只作用在当前类自己的属性上。
    const partial = /^PartialType\(\s*([A-Za-z0-9_$.]+)\s*\)$/.exec(parsed.extends ?? "");
    chain.unshift({ parsed, optional: forceOptional });
    forceOptional = forceOptional || Boolean(partial);
    cur = partial ? partial[1] : parsed.extends;
  }
  const merged = new Map();
  for (const { parsed, optional } of chain) {
    for (const p of parsed.props) merged.set(p.name, optional ? { ...p, optional: true } : p);
  }
  return [...merged.values()];
}

function pickDtoBound(decorators) {
  for (const d of decorators) {
    const keyword = DTO_BOUND_DECORATORS[d.name];
    if (!keyword) continue;
    const arg = String(d.args ?? "").trim();
    return { decorator: d.name, keyword, value: numericLiteral(arg), expr: `@${d.name}(${arg})` };
  }
  return null;
}

/** `@Min(N)`（数值下限）。解析不到数值时保留 `arg` 让对账层再按常量表解析。 */
function pickDtoMin(decorators) {
  for (const d of decorators) {
    if (d.name !== "Min") continue;
    const arg = String(d.args ?? "").trim();
    return { decorator: "Min", keyword: "minimum", value: numericLiteral(arg), arg, expr: `@Min(${arg})` };
  }
  return null;
}

/**
 * DTO 的枚举值域来源（优先级）：`@IsIn(...)` > `@IsEnum(...)` > 属性类型本身。
 *
 * 属性类型只有在能解析成 TS `enum` 时才成立（解析失败按「没有枚举」处理，
 * 因为 `Record<string, any>` / 嵌套 DTO 类也长得像标识符，不能一律当枚举）。
 */
function pickDtoEnum(decorators, type) {
  const isIn = decorators.find((d) => d.name === "IsIn");
  if (isIn) return { kind: "isIn", arg: String(isIn.args ?? "").trim(), expr: `@IsIn(${String(isIn.args ?? "").trim()})` };
  const isEnum = decorators.find((d) => d.name === "IsEnum");
  if (isEnum) return { kind: "isEnum", arg: String(isEnum.args ?? "").trim(), expr: `@IsEnum(${String(isEnum.args ?? "").trim()})` };
  const base = String(type ?? "").replace(/\s*\|\s*null\s*$/, "").trim();
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(base)) return { kind: "type", arg: base, expr: base };
  return null;
}

/** `@Matches(/.../)`（元素级用 `{ each: true }`，正则仍取首参）。 */
function pickDtoRegex(decorators) {
  for (const d of decorators) {
    if (d.name !== "Matches") continue;
    const args = String(d.args ?? "").trim();
    return { arg: splitTopLevel(args)[0]?.trim() ?? args, expr: `@Matches(${args})` };
  }
  return null;
}

/** DTO 类里出现的数值常量（用于 `@Max(SOME_CONST)` 的解析）。 */
export function dtoConstSources(rawText) {
  return [String(rawText ?? "")];
}

/**
 * 从 admin-api 源码里抽所有 TS `enum` 的值域。
 *
 * 字符串枚举取成员值（`ACTIVE="active"` ⇒ active）；数字枚举按 class-validator /
 * `Object.values` 的实际行为同时收录**数值与成员名**（`LOW=1` ⇒ 1 + "LOW"）。
 * 后者只在 `@IsEnum(TaskPriority)` 这类数字枚举上出现，属于已知特殊形态。
 */
export function parseEnumDeclarations(sources) {
  const out = new Map();
  for (const src of sources) {
    const text = stripComments(String(src ?? ""));
    const re = /(?:export\s+)?enum\s+([A-Za-z0-9_$]+)\s*\{/g;
    let m;
    while ((m = re.exec(text))) {
      const open = text.indexOf("{", m.index + m[0].length - 1);
      const end = findBalanced(text, open);
      if (end < 0) continue;
      const parts = splitTopLevel(text.slice(open + 1, end)).map((p) => p.trim()).filter(Boolean);
      const values = [];
      let numeric = false;
      for (const part of parts) {
        const mm = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|(-?\d+)))?/.exec(part);
        if (!mm) continue;
        if (mm[2] !== undefined) values.push(mm[2]);
        else if (mm[3] !== undefined) values.push(mm[3]);
        else if (mm[4] !== undefined) {
          numeric = true;
          values.push(String(Number(mm[4])));
        } else values.push(mm[1]);
      }
      if (numeric) {
        for (const part of parts) {
          const mm = /^([A-Za-z_$][A-Za-z0-9_$]*)/.exec(part);
          if (mm) values.push(mm[1]);
        }
      }
      if (values.length > 0 && !out.has(m[1])) out.set(m[1], [...new Set(values)]);
    }
  }
  return out;
}

/** 解析 `const NAME = "x"` / `export const NAME = "x"` 的字符串常量。 */
export function resolveStringConst(sources, name) {
  const ident = String(name ?? "").trim();
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(ident)) return null;
  const re = new RegExp(`(?:export\\s+)?const\\s+${ident.replace(/\$/g, "\\$")}\\s*(?::[^=]+)?=\\s*(["'])([^"']*)\\1`);
  for (const src of sources) {
    const m = re.exec(stripComments(String(src ?? "")));
    if (m) return m[2];
  }
  return null;
}

/**
 * 解析 `const NAME = ["a", ...OTHER] as const` 这类字符串数组常量。
 * 解析不到返回 null（调用方决定是结构红还是跳过）。
 */
export function resolveConstArray(sources, name, seen = new Set()) {
  const ident = String(name ?? "").trim();
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(ident) || seen.has(ident)) return null;
  seen.add(ident);
  const re = new RegExp(`(?:export\\s+)?const\\s+${ident.replace(/\$/g, "\\$")}\\s*(?::[^=]+)?=\\s*\\[`);
  for (const src of sources) {
    const text = stripComments(String(src ?? ""));
    const m = re.exec(text);
    if (!m) continue;
    const open = text.indexOf("[", m.index + m[0].length - 1);
    const end = findBalanced(text, open);
    if (end < 0) continue;
    const values = [];
    let ok = true;
    for (const part of splitTopLevel(text.slice(open + 1, end))) {
      const p = part.trim();
      if (!p) continue;
      if (p.startsWith("...")) {
        const sub = resolveConstArray(sources, p.slice(3).trim(), seen);
        if (!sub) {
          ok = false;
          break;
        }
        values.push(...sub);
        continue;
      }
      const s = stringLiteral(p);
      if (s !== null) {
        values.push(s);
        continue;
      }
      const n = numericLiteral(p);
      if (n !== null) {
        values.push(String(n));
        continue;
      }
      const c = resolveStringConst(sources, p);
      if (c !== null) values.push(c);
      else {
        ok = false;
        break;
      }
    }
    if (ok && values.length > 0) return values;
  }
  return null;
}

/**
 * 把 `parseDtoClass` 抽出的枚举来源解析成**字符串集合**。
 *
 * @returns {{values: string[], expr: string}|{error: string}|null} null = 该属性不是枚举
 */
export function resolveDtoEnum(spec, sources, enums) {
  if (!spec) return null;
  if (spec.kind === "isEnum" || spec.kind === "type") {
    const name = /^[A-Za-z_$][A-Za-z0-9_$]*$/.exec(String(spec.arg ?? "").trim());
    if (!name) return spec.kind === "isEnum" ? { error: `@IsEnum(${spec.arg}) 不是枚举标识符` } : null;
    const values = enums.get(name[0]);
    if (values) return { values: [...values], expr: spec.expr };
    return spec.kind === "isEnum" ? { error: `@IsEnum(${name[0]}) 在 admin-api 源码里找不到对应 enum` } : null;
  }
  let expr = String(spec.arg ?? "")
    .replace(/\s+as\s+unknown\s+as\s+string\[\]\s*$/, "")
    .replace(/\s+as\s+(?:readonly\s+)?string\[\]\s*$/, "")
    .trim();
  const obj = /^Object\.values\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\)$/.exec(expr);
  if (obj) {
    const values = enums.get(obj[1]);
    return values ? { values: [...values], expr: spec.expr } : { error: `@IsIn(Object.values(${obj[1]})) 的 enum 找不到` };
  }
  if (expr.startsWith("[") && expr.endsWith("]")) {
    const values = [];
    for (const part of splitTopLevel(expr.slice(1, -1))) {
      const p = part.trim();
      if (!p) continue;
      if (p.startsWith("...")) {
        const sub = resolveConstArray(sources, p.slice(3).trim());
        if (!sub) return { error: `@IsIn 展开常量 ${p.slice(3).trim()} 解析不到` };
        values.push(...sub);
        continue;
      }
      const s = stringLiteral(p);
      if (s !== null) {
        values.push(s);
        continue;
      }
      const n = numericLiteral(p);
      if (n !== null) {
        values.push(String(n));
        continue;
      }
      const c = resolveStringConst(sources, p);
      if (c !== null) values.push(c);
      else return { error: `@IsIn 数组元素 ${p} 解析不到` };
    }
    return values.length > 0 ? { values, expr: spec.expr } : { error: `@IsIn(${expr}) 是空数组` };
  }
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(expr)) {
    const arr = resolveConstArray(sources, expr);
    if (arr) return { values: arr, expr: spec.expr };
    const single = resolveStringConst(sources, expr);
    if (single !== null) return { values: [single], expr: spec.expr };
  }
  return { error: `@IsIn(${spec.arg}) 无法解析成字符串集合` };
}

/** 把 DTO `@Matches` 首参解析成 `{body, flags}`（字面量或 RegExp 常量）。 */
export function resolveDtoRegex(spec, sources) {
  if (!spec) return null;
  const raw = String(spec.arg ?? "").trim();
  const lit = parseRegexLiteral(raw);
  if (lit) return { ...lit, expr: spec.expr };
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(raw)) {
    const resolved = resolveRegexConst(sources, raw);
    if (resolved) return { ...resolved, expr: raw };
  }
  return { error: `@Matches(${raw}) 不是可解析的正则字面量/常量` };
}

// ---------------------------------------------------------------------------
// admin-api controller
// ---------------------------------------------------------------------------

/**
 * 抽 controller 的方法表：`{ verb, path, method, bodyDto, hasBody, line }`。
 *
 * `bodyDto` 为 `null` 表示该方法**没有 `@Body()`** —— 这正是「幽灵参数」判据的
 * 事实源：端点不收请求体时，schema 里任何非路径参数都会被 NestJS 静默丢弃。
 */
export function parseControllerMethods(rawText) {
  const text = stripComments(String(rawText ?? ""));
  const cm = /@Controller\(\s*["'`]([^"'`]*)["'`]\s*\)/.exec(text);
  const prefix = cm ? cm[1] : "";
  const out = [];
  const re = /@(Get|Post|Put|Patch|Delete)\(\s*(?:["'`]([^"'`]*)["'`])?\s*\)/g;
  let m;
  while ((m = re.exec(text))) {
    let i = m.index + m[0].length;
    for (;;) {
      while (i < text.length && /\s/.test(text[i])) i += 1;
      if (text[i] !== "@") break;
      i += 1;
      while (i < text.length && /[A-Za-z0-9_.$]/.test(text[i])) i += 1;
      while (i < text.length && /\s/.test(text[i])) i += 1;
      if (text[i] === "(") {
        const end = findBalanced(text, i);
        i = end < 0 ? text.length : end + 1;
      }
    }
    const nameM = /^(?:async\s+)?([A-Za-z0-9_$]+)/.exec(text.slice(i));
    if (!nameM) continue;
    let j = i + nameM[0].length;
    while (j < text.length && /\s/.test(text[j])) j += 1;
    if (text[j] === "<") {
      const g = findBalanced(text, j);
      if (g > 0) j = g + 1;
    }
    while (j < text.length && /\s/.test(text[j])) j += 1;
    if (text[j] !== "(") continue;
    const end = findBalanced(text, j);
    if (end < 0) continue;
    const params = text.slice(j + 1, end);
    const bodyM = /@Body\(\)\s*[A-Za-z0-9_$]+\s*\??\s*:\s*([A-Za-z0-9_$.]+)/.exec(params);
    // R23/task-94：query 面的**名称集合**来自方法签名本身（不是 @ApiQuery 文档装饰器，
    // 那是 Swagger 元数据，删掉不影响运行期接收）。`@Query("x")` 与 `@Query() dto: Dto`
    // 两种形态都要认；`@Param("x")` 用于把路径参数从 ghost 判据里排除。
    const queryParams = [...params.matchAll(/@Query\(\s*["'`]([^"'`]+)["'`]\s*\)/g)].map((x) => x[1]);
    const queryDtoM = /@Query\(\)\s*[A-Za-z0-9_$]+\s*\??\s*:\s*([A-Za-z0-9_$.]+)/.exec(params);
    const paramNames = [...params.matchAll(/@Param\(\s*["'`]([^"'`]+)["'`]/g)].map((x) => x[1]);
    out.push({
      verb: m[1].toUpperCase(),
      path: `/${prefix}${m[2] ? `/${m[2]}` : ""}`,
      method: nameM[1],
      bodyDto: bodyM ? bodyM[1] : null,
      hasBody: params.includes("@Body()"),
      queryParams: [...new Set(queryParams)],
      queryDto: queryDtoM ? queryDtoM[1] : null,
      paramNames: [...new Set(paramNames)],
      line: text.slice(0, m.index).split("\n").length,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 对账
// ---------------------------------------------------------------------------

/** 对账维度 ① 的上限类关键字 → 中文说明（报错文本用）。 */
const BOUND_LABEL = {
  maxLength: "字符数上限（码点）",
  maximum: "数值上限",
  maxItems: "数组元素上限",
};

/**
 * 把「源码抽出来的工具表」与「显式映射表 + 后端 DTO」对起来，返回 findings。
 *
 * findings 为空 = 全绿。每条 finding 都带 `code`（机读）与 `message`（人读），
 * 守卫只负责打印与退出码 —— 判据全在这里，selftest 才能黑盒验它。
 *
 * @param {object} input
 * @param {Map<string, {file: string, params: Array<{name: string, text: string}>}>} input.tools
 * @param {{tools: Array<object>}} input.map
 * @param {(file: string) => string|null} input.readFile 读仓库内相对路径（读不到返回 null）
 * @param {(cls: string) => {file: string, props: Array<object>}|null} input.lookupDto
 *   按类名查 DTO（**已合并继承链**）；查不到返回 null
 * @param {(relFile: string) => Array<object>} input.controllerMethods
 * @param {string[]} input.constSources 解析 `@Max(SOME_CONST)` 用的源码集合
 * @param {{min?: number, enum?: number, regex?: number}} [input.pairCounts]
 *   可选计数器：本次对账实际形成的 min/enum/regex **可比对配对数**（就地累加）。
 *   守卫据此执行「配对数下界冻结」；selftest 的纯函数用例也复用它。
 * @returns {Array<{code: string, tool: string, detail: string}>}
 */
export function reconcile(input) {
  const { tools, map, readFile, controllerMethods, lookupDto, constSources = [] } = input;
  const controllerSources = input.controllerSources ?? [];
  const enums = input.enums ?? parseEnumDeclarations(constSources);
  const byteConstraintNames = input.byteConstraintNames ?? new Set();
  const mcpSources = input.mcpSources ?? [];
  const dtoSources = input.dtoSources ?? constSources;
  const pairCounts = input.pairCounts ?? {};
  for (const key of ["min", "enum", "regex"]) pairCounts[key] ??= 0;
  const findings = [];
  const add = (code, tool, detail) => findings.push({ code, tool, detail });

  const entries = Array.isArray(map?.tools) ? map.tools : [];
  const byTool = new Map(entries.map((e) => [e.tool, e]));

  for (const e of entries) {
    if (!byTool.has(e.tool)) continue;
    if (!tools.has(e.tool)) {
      add("TOOL_MISSING", e.tool, `映射表登记了该工具，但工具源码里没有 server.tool("${e.tool}") —— 工具改名/删除后表没跟着改`);
    }
  }
  for (const name of tools.keys()) {
    if (!byTool.has(name)) {
      add("TOOL_UNREGISTERED", name, `工具未登记进 scripts/mcp-admin-dto-map.json —— 未登记的工具**不许**静默跳过，要么补映射，要么显式标 kind:"local" 并写 why`);
    }
  }

  // `kind:"local"` 的**数量与身份**棘轮（R23 P1-B）。只看 why 长度不够：
  // 把唯一一条豁免换给另一个工具，why 可以写得很长而照样关掉对账。
  const localEntries = entries.filter((e) => e.kind === "local");
  if (localEntries.length > MAX_LOCAL_TOOLS) {
    add(
      "LOCAL_TOOL_CAP",
      "-",
      `kind:"local" 有 ${localEntries.length} 条（${localEntries.map((e) => e.tool).join(", ")}），冻结上界是 ${MAX_LOCAL_TOOLS} —— local 会关掉该工具的全部属性对账，新增豁免必须显式改守卫常量并复核（R23 P1-B）`,
    );
  }
  for (const e of localEntries) {
    if (!LOCAL_TOOL_ALLOWLIST.includes(e.tool)) {
      add(
        "LOCAL_TOOL_NOT_ALLOWLISTED",
        String(e.tool ?? "-"),
        `工具 ${JSON.stringify(e.tool)} 不在 local 冻结名单 [${LOCAL_TOOL_ALLOWLIST.join(", ")}] 里 —— 把已有豁免「换给」另一个工具同样是关灯（数量仍是 ${MAX_LOCAL_TOOLS} 也挡不住），必须显式改守卫常量并复核`,
      );
    }
  }

  for (const e of entries) {
    const tool = tools.get(e.tool);
    if (!tool) continue;
    if (tool.schemaText === null) {
      add("SCHEMA_UNPARSEABLE", e.tool, `schema 既不是对象字面量也不是可解析的 const（看到的是 \`${tool.schemaRef}\`）—— 读不到参数面就查不出漂移，按结构错处理`);
      continue;
    }
    // MCP 侧常量只从 MCP 自己的源码解析（shared.ts + 工具文件）。若混入 admin
    // 源码，同名常量（TASK_PARAMS_MAX_BYTES 两边各有一份）会掩盖漂移。
    const schemaSources = [tool.source, ...mcpSources];
    const params = parseSchemaProps(tool.schemaText).map((p) => ({
      ...p,
      bound: extractSchemaBound(p.text, schemaSources),
      min: extractSchemaMin(p.text, schemaSources),
      enumSpec: extractSchemaEnum(p.text, schemaSources),
      regexSpec: extractSchemaRegex(p.text, schemaSources),
      byte: extractSchemaByteBound(p.text, schemaSources),
    }));
    if (e.kind === "local") {
      const why = typeof e.why === "string" ? e.why.trim() : "";
      if (why.length < LOCAL_WHY_MIN_CHARS) {
        add(
          "MAP_KIND_INVALID",
          e.tool,
          `kind:"local" 的 why 太短（${why.length} < ${LOCAL_WHY_MIN_CHARS} 字符）—— 短理由等于没有理由，必须说明为什么这个工具没有后端 DTO 约束（R23 P1-B）`,
        );
      } else if (!LOCAL_WHY_KEYWORDS.test(why)) {
        add(
          "MAP_KIND_INVALID",
          e.tool,
          `kind:"local" 的 why 没有说明「无后端路由/纯本地」（当前 ${JSON.stringify(why)}）—— 泛泛的长理由同样不能豁免对账（R23 P1-B）`,
        );
      }
      const route = findLocalBackendRoute(e.tool, controllerSources);
      if (route) {
        add(
          "LOCAL_HAS_BACKEND_ROUTE",
          e.tool,
          `工具被标成 kind:"local"，但后端 controller 里有疑似对应路由：${route} —— 有后端路由就必须改成真实 body/noBody/query 映射，不许用 local 关掉对账（R23 P1-B）`,
        );
      }
      continue;
    }
    if (e.kind === "query") {
      reconcileQuery({ e, params, add, readFile, controllerMethods, lookupDto, constSources, enums, byteConstraintNames, mcpSources, dtoSources, toolSource: tool.source, pairCounts });
      continue;
    }
    if (e.kind === "passthrough") {
      reconcilePassthrough({ e, add, readFile, controllerMethods, lookupDto });
      continue;
    }
    if (e.kind !== "body" && e.kind !== "noBody") {
      add("MAP_KIND_INVALID", e.tool, `未知 kind:${JSON.stringify(e.kind)}（只认 body / noBody / query / local）`);
      continue;
    }
    reconcileHttp({ e, params, add, readFile, controllerMethods, lookupDto, constSources, enums, byteConstraintNames, mcpSources, dtoSources, toolSource: tool.source, pairCounts });
  }
  return findings;
}

/**
 * `passthrough`：**单个参数整体就是请求体**（`import_task.payload` 原样 POST；
 * `create_task_from_template` 的体是 `Record<string, unknown>`）。
 *
 * 这类工具没有「param ↔ DTO 属性」的一一对应，属性级对账无从下手 —— 但**必须显式
 * 登记 why**，并且仍然核对 `@Body()` 的类型没有漂移。不许静默跳过。
 */
function reconcilePassthrough({ e, add, readFile, controllerMethods, lookupDto }) {
  if (!e.why) {
    add("MAP_KIND_INVALID", e.tool, 'kind:"passthrough" 必须写 why（说明为什么无法做属性级对账）');
    return;
  }
  const ctrlText = readFile(e.controller);
  if (ctrlText === null) {
    add("CONTROLLER_MISSING", e.tool, `映射表指向的 controller 读不到：${e.controller}`);
    return;
  }
  const methods = controllerMethods(e.controller);
  const wanted = Array.isArray(e.method) ? e.method : [e.method];
  for (const m of wanted) {
    const hit = methods.find((x) => x.method === m);
    if (!hit) {
      add("CONTROLLER_METHOD_MISSING", e.tool, `${e.controller} 里没有方法 ${m}() —— 映射表过期`);
      continue;
    }
    if (!hit.hasBody) {
      add("CONTROLLER_BODY_MISMATCH", e.tool, `${e.controller}#${m} 没有 @Body()，但映射表标的是 passthrough（请求体）`);
      continue;
    }
    if (e.dto && hit.bodyDto !== e.dto) {
      add("CONTROLLER_BODY_MISMATCH", e.tool, `${e.controller}#${m} 的 @Body() 类型是 ${hit.bodyDto ?? "(未标注)"}，映射表登记的是 ${e.dto}`);
    }
  }
  if (e.dto && !lookupDto(e.dto)) {
    add("DTO_CLASS_MISSING", e.tool, `映射表登记的 class ${e.dto} 找不到（${e.dtoFile}）`);
  }
}

/** `body` / `noBody`：先回读 controller 验证映射本身，再对参数面。 */
function reconcileHttp({ e, params, add, readFile, controllerMethods, lookupDto, constSources, enums, byteConstraintNames, mcpSources = [], dtoSources = constSources, toolSource = "", pairCounts = {} }) {
  const ctrlText = readFile(e.controller);
  if (ctrlText === null) {
    add("CONTROLLER_MISSING", e.tool, `映射表指向的 controller 读不到：${e.controller}`);
    return;
  }
  const methods = controllerMethods(e.controller);
  const wanted = Array.isArray(e.method) ? e.method : [e.method];
  for (const m of wanted) {
    const hit = methods.find((x) => x.method === m);
    if (!hit) {
      add("CONTROLLER_METHOD_MISSING", e.tool, `${e.controller} 里没有方法 ${m}() —— 映射表过期（后端改了方法名，或表写错了）`);
      continue;
    }
    if (e.kind === "noBody") {
      if (hit.hasBody) {
        add("CONTROLLER_BODY_MISMATCH", e.tool, `${e.controller}#${m} 现在**有** @Body() 了，而映射表登记的是 noBody —— 请改表并补 DTO`);
      }
      continue;
    }
    if (!hit.hasBody) {
      add("CONTROLLER_BODY_MISMATCH", e.tool, `${e.controller}#${m} **没有** @Body()，而映射表登记 DTO=${e.dto} —— 请求体被 NestJS 忽略，schema 里所有非路径参数都会静默丢弃`);
      continue;
    }
    if (hit.bodyDto !== e.dto) {
      add("CONTROLLER_BODY_MISMATCH", e.tool, `${e.controller}#${m} 的 @Body() 类型是 ${hit.bodyDto ?? "(未标注)"}，映射表登记的是 ${e.dto}`);
    }
  }

  const pathParams = new Set(e.pathParams ?? []);
  const localParams = new Set(e.localParams ?? []);
  const queryParams = new Set(e.queryParams ?? []);
  if (e.kind === "noBody") {
    for (const p of params) {
      if (!pathParams.has(p.name) && !localParams.has(p.name) && !queryParams.has(p.name)) {
        add("GHOST_PARAM", e.tool, `参数 ${p.name} 是**幽灵参数**：${e.controller}#${wanted.join("/")} 没有 @Body()，后端不接收请求体 ⇒ 传了也被静默丢弃（R20 的 decide_agent_approval.note 就是这个形态）`);
      }
    }
    return;
  }

  const dto = lookupDto(e.dto);
  if (!dto) {
    add("DTO_CLASS_MISSING", e.tool, `映射表登记的 class ${e.dto} 在 ${e.dtoFile} 及后端源码里都找不到 —— 映射表过期`);
    return;
  }
  if (dto.file !== e.dtoFile) {
    add("DTO_FILE_MISMATCH", e.tool, `class ${e.dto} 实际在 ${dto.file}，映射表写的是 ${e.dtoFile}`);
  }
  const dtoProps = new Map(dto.props.map((p) => [p.name, p]));
  const localConsts = [readFile(e.dtoFile) ?? "", ...constSources];
  const dtoConsts = [readFile(e.dtoFile) ?? "", ...dtoSources];

  // ① 存在性：schema → DTO（幽灵参数）
  const bodyParams = params.filter(
    (p) => !pathParams.has(p.name) && !localParams.has(p.name) && !queryParams.has(p.name),
  );
  for (const p of bodyParams) {
    if (!dtoProps.has(p.name)) {
      add("GHOST_PARAM", e.tool, `参数 ${p.name} 不在 ${e.dto} 里 —— 后端会把它当未知字段剥掉（whitelist）或直接 400，无论哪种都是白跑一趟`);
    }
  }
  // ① 存在性：DTO 必填 → schema
  for (const dp of dto.props) {
    if (dp.optional) continue;
    if (!bodyParams.some((p) => p.name === dp.name)) {
      add("DTO_REQUIRED_MISSING", e.tool, `${e.dto}.${dp.name} 是必填，但 schema 里没有这个参数 —— agent 永远填不了它，调用必 400`);
    }
  }
  reconcileValueConstraints({
    e,
    params: bodyParams,
    dtoProps,
    add,
    constSources: localConsts,
    enums,
    enforceDtoToSchema: true,
    byteConstraintNames,
    dtoSources: dtoConsts,
    pairCounts,
  });
  reconcileNestedDtoBounds({
    e,
    params: bodyParams,
    dtoProps,
    add,
    lookupDto,
    mcpSources: [toolSource, ...mcpSources].filter(Boolean),
    dtoSources: dtoConsts,
  });
}

/**
 * R23/task-94：**嵌套 DTO 的一级属性上限**对账。
 *
 * 背景：顶层对账只看 `CreateTaskDto` 自己的属性，`maintenanceWindows` 里的
 * `MaintenanceWindowDto.description`（@MaxLength(200)）在 schema 中对应
 * `MAINTENANCE_WINDOW_ITEM.description`，此前是盲区。这里只递归**一层**：
 *   · DTO 属性类型能解析成已知 class（`XDto[]` / `XDto`）；
 *   · schema 属性是 `z.array(z.object({...}))` / `z.array(CONST)` / `z.object({...})`；
 *   · 只比较嵌套 DTO 属性上的**上限**（`@MaxLength`/`@Max`/`@ArrayMaxSize`）。
 *
 * 嵌套 DTO 的枚举/正则/必填不在本轮范围（没有 MCP 侧对应时容易大规模误报）。
 */
function reconcileNestedDtoBounds({ e, params, dtoProps, add, lookupDto, mcpSources = [], dtoSources = [] }) {
  for (const p of params) {
    const dp = dtoProps.get(p.name);
    if (!dp?.type) continue;
    const base = String(dp.type).replace(/\s*\|\s*null/g, "").trim();
    const nestedName = base.endsWith("[]") ? base.slice(0, -2).trim() : base;
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(nestedName)) continue;
    const nestedDto = lookupDto(nestedName);
    if (!nestedDto) continue; // 类型是枚举/Record 等，不是嵌套 DTO
    const boundedProps = nestedDto.props.filter((x) => x.bound);
    if (boundedProps.length === 0) continue;
    const nestedSchema = extractNestedSchemaProps(p.text, mcpSources);
    if (!nestedSchema) {
      add(
        "NESTED_SCHEMA_UNRESOLVED",
        e.tool,
        `参数 ${p.name} 的类型是嵌套 DTO ${nestedName}（有 ${boundedProps.map((x) => x.name).join("/")} 的上限），但 schema 读不出嵌套对象属性 —— 读不到就不许当成「没约束」放过`,
      );
      continue;
    }
    const schemaProps = new Map(nestedSchema.props.map((x) => [x.name, x]));
    for (const np of boundedProps) {
      const sp = schemaProps.get(np.name);
      if (!sp) {
        add(
          "NESTED_BOUND_MISSING_IN_SCHEMA",
          e.tool,
          `嵌套 DTO ${nestedName}.${np.name} 有 ${np.bound.expr}，而 schema 的 ${p.name} 元素里没有该属性 —— 超限值会在 MCP 侧放行、后端 400`,
        );
        continue;
      }
      if (np.bound.value === null) {
        const resolved = resolveNumericConst(dtoSources, np.bound.arg ?? String(np.bound.expr).replace(/^@\w+\(|\)$/g, ""));
        if (resolved === null) {
          add("NESTED_BOUND_UNRESOLVED", e.tool, `嵌套 DTO ${nestedName}.${np.name} 的 ${np.bound.expr} 解析不到数值`);
          continue;
        }
        np.bound.value = resolved;
      }
      const sb = extractSchemaBound(sp.text, mcpSources);
      if (!sb || sb.value === null) {
        add(
          "NESTED_BOUND_MISSING_IN_SCHEMA",
          e.tool,
          `嵌套 DTO ${nestedName}.${np.name} 有 ${np.bound.expr}，而 schema 的 ${p.name}.${np.name} 没有可解析的上限`,
        );
        continue;
      }
      if (sb.keyword !== np.bound.keyword || sb.value !== np.bound.value) {
        add(
          "NESTED_BOUND_DRIFT",
          e.tool,
          `嵌套参数 ${p.name}.${np.name}：schema \`${sb.expr}\` = ${sb.value}，后端 ${nestedName}.${np.name} \`${np.bound.expr}\` = ${np.bound.value} —— 两边必须逐字相等`,
        );
      }
    }
  }
}

/**
 * 参数级约束对账（上限 / 下限 / 枚举 / 正则），body 与 query 共用。
 *
 * 方向性沿用 R21 的威胁模型：**DTO 有约束而 schema 没有 ⇒ 红**（MCP 放行、后端 400）；
 * schema 有而 DTO 没有不红（更严只会误拒，不会放过非法值）。两边都有但不等 ⇒ 红。
 */
function reconcileValueConstraints({ e, params, dtoProps, add, constSources, enums, enforceDtoToSchema, byteConstraintNames = new Set(), dtoSources = constSources, pairCounts = {} }) {
  for (const p of params) {
    const dp = dtoProps.get(p.name);
    if (!dp) continue;
    // ② 数值上限一致
    if (p.bound && p.bound.value === null) {
      add("BOUND_UNRESOLVED", e.tool, `参数 ${p.name} 的上限 \`${p.bound.expr}\` 里的常量解析不到 —— 解析不了就不许当成「没上限」放过`);
      continue;
    }
    if (dp.bound) {
      if (dp.bound.value === null) {
        const resolved = resolveNumericConst(constSources, dp.bound.arg ?? String(dp.bound.expr).replace(/^@\w+\(|\)$/g, ""));
        if (resolved === null) {
          add("BOUND_UNRESOLVED", e.tool, `${e.dto}.${p.name} 的 ${dp.bound.expr} 解析不到数值`);
        } else dp.bound.value = resolved;
      }
      if (dp.bound.value !== null) {
        if (!p.bound) {
          if (enforceDtoToSchema) {
            add("BOUND_MISSING_IN_SCHEMA", e.tool, `后端 ${e.dto}.${p.name} 有 ${dp.bound.expr}（${BOUND_LABEL[dp.bound.keyword]}），而 schema 没有上限 —— 超长值会在 MCP 侧放行、后端 400`);
          }
        } else if (p.bound.keyword === dp.bound.keyword && p.bound.value !== dp.bound.value) {
          add("BOUND_DRIFT", e.tool, `参数 ${p.name}：schema \`${p.bound.expr}\` = ${p.bound.value}，后端 ${e.dto}.${p.name} \`${dp.bound.expr}\` = ${dp.bound.value}（${BOUND_LABEL[p.bound.keyword]}）—— 两边必须逐字相等`);
        }
      }
    }
    // ②c UTF-8 字节上限一致（R23/task-94）
    const unknownByteConstraint = (dp.decoratorTargets ?? []).find((n) => byteConstraintNames.has(n));
    if (unknownByteConstraint && !dp.byteSpec) {
      add(
        "BYTE_CONSTRAINT_UNSUPPORTED",
        e.tool,
        `${e.dto}.${p.name} 的 @Validate(${unknownByteConstraint}) 实现里有 Buffer.byteLength，但不在字节约束登记表里 —— 新字节约束必须显式登记，不能静默漏过`,
      );
    }
    if (dp.byteSpec) {
      const dtoByte = resolveDtoByteConstraint(dp.byteSpec, dtoSources);
      if (!dtoByte) {
        add("BYTE_BOUND_UNRESOLVED", e.tool, `${e.dto}.${p.name} 的 ${dp.byteSpec.expr} 常量解析不到 —— 解析不了就不许当成「没字节上限」放过`);
      } else if (p.byte?.unsupported) {
        add("BYTE_BOUND_UNRESOLVED", e.tool, `参数 ${p.name} 的字节上限无法解析（${p.byte.unsupported}）`);
      } else if (!p.byte) {
        if (enforceDtoToSchema) {
          add(
            "BYTE_BOUND_MISSING_IN_SCHEMA",
            e.tool,
            `后端 ${e.dto}.${p.name} 有 ${dp.byteSpec.expr}（UTF-8 字节上限 ${JSON.stringify(dtoByte.values)}），而 schema 没有字节口径约束 —— 超限载荷会在 MCP 侧放行、后端 400`,
          );
        }
      } else if (p.byte.kind !== dtoByte.kind || JSON.stringify(p.byte.values) !== JSON.stringify(dtoByte.values)) {
        add(
          "BYTE_BOUND_DRIFT",
          e.tool,
          `参数 ${p.name}：schema \`${p.byte.expr}\` = ${JSON.stringify(p.byte.values)}，后端 ${e.dto}.${p.name} \`${dp.byteSpec.expr}\` = ${JSON.stringify(dtoByte.values)} —— UTF-8 字节口径必须逐项相等`,
        );
      }
    }
    // ②b 数值下限一致（@Min ↔ .min，仅数值参数）
    if (!dp.min) continue;
    if (dp.min.value === null) {
      const resolved = resolveNumericConst(constSources, dp.min.arg);
      if (resolved === null) {
        add("MIN_UNRESOLVED", e.tool, `${e.dto}.${p.name} 的 ${dp.min.expr} 解析不到数值`);
        continue;
      }
      dp.min.value = resolved;
    }
    if (p.min && p.min.value === null) {
      add("MIN_UNRESOLVED", e.tool, `参数 ${p.name} 的下限 \`${p.min.expr}\` 里的常量解析不到 —— 解析不了就不许当成「没下限」放过`);
      continue;
    }
    if (!p.min) {
      if (enforceDtoToSchema) {
        add("MIN_MISSING_IN_SCHEMA", e.tool, `后端 ${e.dto}.${p.name} 有 ${dp.min.expr}（数值下限），而 schema 没有 .min —— 传更小值会在 MCP 侧放行、后端 400`);
      }
      continue;
    }
    if (p.min.keyword !== "minimum" || dp.min.keyword !== "minimum") continue;
    pairCounts.min = (pairCounts.min ?? 0) + 1;
    if (p.min.value !== dp.min.value) {
      add("MIN_DRIFT", e.tool, `参数 ${p.name}：schema \`${p.min.expr}\` = ${p.min.value}，后端 ${e.dto}.${p.name} \`${dp.min.expr}\` = ${dp.min.value}（数值下限）—— 两边必须逐字相等`);
    }
  }

  for (const p of params) {
    const dp = dtoProps.get(p.name);
    if (!dp?.enumSpec) continue;
    const dtoEnum = resolveDtoEnum(dp.enumSpec, constSources, enums);
    if (dtoEnum?.error) {
      add("ENUM_UNRESOLVED", e.tool, `${e.dto}.${p.name} 的 ${dp.enumSpec.expr} 解析不到枚举集合：${dtoEnum.error}`);
      continue;
    }
    if (!dtoEnum?.values) continue;
    if (p.enumSpec?.unsupported) {
      add("ENUM_UNRESOLVED", e.tool, `参数 ${p.name} 的 schema 枚举无法解析（${p.enumSpec.unsupported}）—— 读不到值域就不许放过`);
      continue;
    }
    if (!p.enumSpec?.values) {
      if (enforceDtoToSchema) {
        add("ENUM_MISSING_IN_SCHEMA", e.tool, `后端 ${e.dto}.${p.name} 是枚举 ${dp.enumSpec.expr}，而 schema 没有 z.enum —— 客户端可以传任意值，后端必 400`);
      }
      continue;
    }
    const left = [...new Set(dtoEnum.values)].sort();
    const right = [...new Set(p.enumSpec.values)].sort();
    pairCounts.enum = (pairCounts.enum ?? 0) + 1;
    if (left.join("\u0000") !== right.join("\u0000")) {
      add("ENUM_DRIFT", e.tool, `参数 ${p.name}：schema z.enum = [${right.join(", ")}]，后端 ${e.dto}.${p.name} ${dp.enumSpec.expr} = [${left.join(", ")}] —— 集合必须完全相等（不是包含）`);
    }
  }

  for (const p of params) {
    const dp = dtoProps.get(p.name);
    if (!dp?.regexSpec) continue;
    const dtoRe = resolveDtoRegex(dp.regexSpec, constSources);
    if (dtoRe?.error) {
      add("REGEX_UNRESOLVED", e.tool, `${e.dto}.${p.name} 的 ${dp.regexSpec.expr} 解析不到正则：${dtoRe.error}`);
      continue;
    }
    if (!dtoRe) continue;
    // 双方都有正则才比对：MCP 用 z.number().int() 表达 DTO 的 @Matches(/^\d+$/) 是
    // 合法等价形态（query string），强行要求 .regex 会大量误报。
    if (!p.regexSpec) continue;
    if (p.regexSpec.unsupported) {
      add("REGEX_UNRESOLVED", e.tool, `参数 ${p.name} 的 schema 正则无法解析（${p.regexSpec.unsupported}）`);
      continue;
    }
    const normalize = (r) => `/${r.body}/${(r.flags ?? "").toLowerCase()}`;
    pairCounts.regex = (pairCounts.regex ?? 0) + 1;
    if (normalize(dtoRe) !== normalize(p.regexSpec)) {
      add("REGEX_DRIFT", e.tool, `参数 ${p.name}：schema ${normalize(p.regexSpec)}，后端 ${e.dto}.${p.name} ${normalize(dtoRe)} —— 正则字面量（含 flags）必须逐字相等`);
    }
  }
}

/** `query`：参数走 query string，只对账约束（不判幽灵参数）。 */
function reconcileQuery({ e, params, add, readFile, controllerMethods, lookupDto, constSources, enums, byteConstraintNames, mcpSources = [], dtoSources = constSources, toolSource = "", pairCounts = {} }) {
  if (!e.dto && !e.why) add("MAP_KIND_INVALID", e.tool, `kind:"query" 且没登记 dto 时必须写 why`);
  // localParams 与 body/noBody 同口径：MCP 侧自己消费、不进 query 的参数
  // （如 employee_list.directory 路由开关）必须显式登记并写 why，
  // 否则按幽灵参数红——不许靠「不在 DTO 里就静默放行」。
  const localParams = new Set(e.localParams ?? []);
  if (localParams.size > 0 && !e.why) {
    add("MAP_KIND_INVALID", e.tool, `登记了 localParams [${[...localParams].join(", ")}] 却没写 why —— 本地参数必须说明为什么不发给后端`);
  }
  const ctrlText = readFile(e.controller);
  if (ctrlText === null) {
    add("CONTROLLER_MISSING", e.tool, `映射表指向的 controller 读不到：${e.controller}`);
    return;
  }
  const wanted = Array.isArray(e.method) ? e.method : [e.method];
  const methods = controllerMethods(e.controller);
  const hits = [];
  for (const m of wanted) {
    const hit = methods.find((x) => x.method === m);
    if (!hit) add("CONTROLLER_METHOD_MISSING", e.tool, `${e.controller} 里没有方法 ${m}() —— 映射表过期`);
    else hits.push(hit);
  }
  if (hits.length === 0) return;

  // R23/task-94：**从方法签名**取 query 名称集合。`@ApiQuery` 只是文档，不作为事实源。
  const queryNames = [...new Set(hits.flatMap((h) => h.queryParams ?? []))];
  const paramNames = [...new Set(hits.flatMap((h) => h.paramNames ?? []))];
  const methodDtos = [...new Set(hits.map((h) => h.queryDto).filter(Boolean))];

  if (!e.dto) {
    if (methodDtos.length > 0) {
      add(
        "QUERY_DTO_UNMAPPED",
        e.tool,
        `${e.controller}#${wanted.join("/")} 的 @Query() 已绑定 DTO ${methodDtos.join("/")}，但映射表登记 dto:null —— 表过期，query 约束会整片漏判`,
      );
    }
    if (queryNames.length === 0) {
      add(
        "QUERY_SURFACE_UNPARSEABLE",
        e.tool,
        `${e.controller}#${wanted.join("/")} 没有任何具名 @Query("x") 参数，而映射表登记 dto:null —— 读不到 query 名称集合，判据不能当成通过`,
      );
    }
    const allowed = new Set([...(e.pathParams ?? []), ...paramNames, ...queryNames, ...localParams]);
    for (const p of params) {
      if (!allowed.has(p.name)) {
        add(
          "QUERY_GHOST_PARAM",
          e.tool,
          `参数 ${p.name} 是**幽灵 query 参数**：${e.controller}#${wanted.join("/")} 的签名里没有 @Query("${p.name}")（也没有对应的路径参数）—— NestJS 会忽略它`,
        );
      }
    }
    return;
  }

  const dto = lookupDto(e.dto);
  if (!dto) {
    add("DTO_CLASS_MISSING", e.tool, `映射表登记的 query DTO class ${e.dto} 找不到（${e.dtoFile}）`);
    return;
  }
  if (e.dtoFile && dto.file !== e.dtoFile) {
    add("DTO_FILE_MISMATCH", e.tool, `class ${e.dto} 实际在 ${dto.file}，映射表写的是 ${e.dtoFile}`);
  }
  for (const qd of methodDtos) {
    if (qd !== e.dto) {
      add("QUERY_DTO_MISMATCH", e.tool, `${e.controller}#${wanted.join("/")} 的 @Query() 类型是 ${qd}，映射表登记的是 ${e.dto}`);
    }
  }
  if (queryNames.length === 0 && methodDtos.length === 0) {
    add(
      "QUERY_SURFACE_UNPARSEABLE",
      e.tool,
      `${e.controller}#${wanted.join("/")} 既没有 @Query("x") 也没有 @Query() DTO —— 读不到 query 面，判据不能当成通过`,
    );
  }
  const dtoProps = new Map(dto.props.map((p) => [p.name, p]));
  const allowed = new Set([...dtoProps.keys(), ...paramNames, ...queryNames, ...(e.pathParams ?? []), ...localParams]);
  for (const p of params) {
    if (!allowed.has(p.name)) {
      add(
        "QUERY_GHOST_PARAM",
        e.tool,
        `参数 ${p.name} 不在 ${e.dto} 里，也不是 ${e.controller}#${wanted.join("/")} 的具名 @Query/@Param —— 后端会忽略它（白跑一趟）`,
      );
    }
  }
  reconcileValueConstraints({
    e,
    params: params.filter((p) => !localParams.has(p.name)),
    dtoProps,
    add,
    constSources: [readFile(e.dtoFile) ?? "", ...constSources],
    enums,
    enforceDtoToSchema: true,
    byteConstraintNames,
    dtoSources: [readFile(e.dtoFile) ?? "", ...dtoSources],
    pairCounts,
  });
}
