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
// ## 判据的三个维度（本文件实现 ① ②）
//
//   ① **存在性**：schema 有 → DTO 有（不许幽灵参数）；DTO 必填 → schema 有。
//   ② **数值上限一致**：schema 的上限必须**逐字等于** DTO 的上限。
//   ③ **计数口径**：`textWithin` 数**码点**，后端 `@MaxLength` 走 validator.js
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
 * 抽一个 MCP 参数片段上的**上限**（本守卫只对账上限；下限不判）。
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
  const mx = /\.max\(\s*([0-9][0-9_]*|[A-Za-z_$][A-Za-z0-9_$]*)\s*\)/.exec(text);
  if (mx) {
    const value = numericLiteral(mx[1]) ?? resolveNumericConst(sources, mx[1]);
    return { keyword, value, expr: `.max(${mx[1]})` };
  }
  const ln = /\.length\(\s*([0-9][0-9_]*|[A-Za-z_$][A-Za-z0-9_$]*)\s*\)/.exec(text);
  if (ln) {
    const value = numericLiteral(ln[1]) ?? resolveNumericConst(sources, ln[1]);
    return { keyword, value, expr: `.length(${ln[1]})` };
  }
  return null;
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
    const pm = /^\s*([A-Za-z0-9_$]+)\s*(\?)?\s*:/.exec(declText);
    if (pm) {
      props.push({
        name: pm[1],
        optional: pm[2] === "?",
        bound: pickDtoBound(decorators),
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

/** DTO 类里出现的数值常量（用于 `@Max(SOME_CONST)` 的解析）。 */
export function dtoConstSources(rawText) {
  return [String(rawText ?? "")];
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
    const bodyM = /@Body\(\)\s*[A-Za-z0-9_$]+\s*:\s*([A-Za-z0-9_$.]+)/.exec(params);
    out.push({
      verb: m[1].toUpperCase(),
      path: `/${prefix}${m[2] ? `/${m[2]}` : ""}`,
      method: nameM[1],
      bodyDto: bodyM ? bodyM[1] : null,
      hasBody: params.includes("@Body()"),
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
 * @returns {Array<{code: string, tool: string, detail: string}>}
 */
export function reconcile(input) {
  const { tools, map, readFile, controllerMethods, lookupDto, constSources = [] } = input;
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

  for (const e of entries) {
    const tool = tools.get(e.tool);
    if (!tool) continue;
    if (tool.schemaText === null) {
      add("SCHEMA_UNPARSEABLE", e.tool, `schema 既不是对象字面量也不是可解析的 const（看到的是 \`${tool.schemaRef}\`）—— 读不到参数面就查不出漂移，按结构错处理`);
      continue;
    }
    const params = parseSchemaProps(tool.schemaText).map((p) => ({
      ...p,
      bound: extractSchemaBound(p.text, [tool.source, ...constSources]),
    }));
    if (e.kind === "local") {
      if (!e.why) add("MAP_KIND_INVALID", e.tool, `kind:"local" 必须写 why（说明为什么这个工具没有后端 DTO 约束）`);
      continue;
    }
    if (e.kind === "query") {
      reconcileQuery({ e, params, add, readFile, controllerMethods, lookupDto });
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
    reconcileHttp({ e, params, add, readFile, controllerMethods, lookupDto, constSources });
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
function reconcileHttp({ e, params, add, readFile, controllerMethods, lookupDto, constSources }) {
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
  // ② 数值上限一致
  for (const p of bodyParams) {
    const dp = dtoProps.get(p.name);
    if (!dp) continue;
    if (p.bound && p.bound.value === null) {
      add("BOUND_UNRESOLVED", e.tool, `参数 ${p.name} 的上限 \`${p.bound.expr}\` 里的常量解析不到 —— 解析不了就不许当成「没上限」放过`);
      continue;
    }
    if (!dp.bound) continue;
    if (dp.bound.value === null) {
      const resolved = resolveNumericConst(localConsts, String(dp.bound.expr).replace(/^@\w+\(|\)$/g, ""));
      if (resolved === null) {
        add("BOUND_UNRESOLVED", e.tool, `${e.dto}.${p.name} 的 ${dp.bound.expr} 解析不到数值`);
        continue;
      }
      dp.bound.value = resolved;
    }
    if (!p.bound) {
      add("BOUND_MISSING_IN_SCHEMA", e.tool, `后端 ${e.dto}.${p.name} 有 ${dp.bound.expr}（${BOUND_LABEL[dp.bound.keyword]}），而 schema 没有上限 —— 超长值会在 MCP 侧放行、后端 400`);
      continue;
    }
    if (p.bound.keyword !== dp.bound.keyword) continue; // 类型不同（如 string vs array）不硬比
    if (p.bound.value !== dp.bound.value) {
      add("BOUND_DRIFT", e.tool, `参数 ${p.name}：schema \`${p.bound.expr}\` = ${p.bound.value}，后端 ${e.dto}.${p.name} \`${dp.bound.expr}\` = ${dp.bound.value}（${BOUND_LABEL[p.bound.keyword]}）—— 两边必须逐字相等`);
    }
  }
}

/** `query`：参数走 query string，只对账「schema 有上限」的那些，且不判幽灵参数。 */
function reconcileQuery({ e, params, add, readFile, controllerMethods, lookupDto }) {
  if (!e.dto) {
    if (!e.why) add("MAP_KIND_INVALID", e.tool, `kind:"query" 且没登记 dto 时必须写 why`);
    return;
  }
  const dto = lookupDto(e.dto);
  if (!dto) {
    add("DTO_CLASS_MISSING", e.tool, `映射表登记的 query DTO class ${e.dto} 找不到（${e.dtoFile}）`);
    return;
  }
  const ctrlText = readFile(e.controller);
  if (ctrlText === null) {
    add("CONTROLLER_MISSING", e.tool, `映射表指向的 controller 读不到：${e.controller}`);
    return;
  }
  const wanted = Array.isArray(e.method) ? e.method : [e.method];
  for (const m of wanted) {
    if (!controllerMethods(e.controller).some((x) => x.method === m)) {
      add("CONTROLLER_METHOD_MISSING", e.tool, `${e.controller} 里没有方法 ${m}() —— 映射表过期`);
    }
  }
  const dtoProps = new Map(dto.props.map((p) => [p.name, p]));
  for (const p of params) {
    const dp = dtoProps.get(p.name);
    if (!p.bound || !dp?.bound || p.bound.value === null || dp.bound.value === null) continue;
    if (p.bound.keyword !== dp.bound.keyword) continue;
    if (p.bound.value !== dp.bound.value) {
      add("BOUND_DRIFT", e.tool, `参数 ${p.name}：schema \`${p.bound.expr}\` = ${p.bound.value}，后端 ${e.dto}.${p.name} \`${dp.bound.expr}\` = ${dp.bound.value}（${BOUND_LABEL[p.bound.keyword]}）`);
    }
  }
}
