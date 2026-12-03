#!/usr/bin/env node
/**
 * R21 / task-84：**MCP 工具 schema ↔ admin-api DTO 的自动对账**。
 *
 * ## 为什么要有它（R20 的两个真错，以及「全绿」是怎么发生的）
 *
 * R20 首次审计 `packages/*` 抓到两处**真错**：
 *   ① `send_agent_message.content` schema 写 8000，后端 `AgentMessageDto.content`
 *      是 `@MaxLength(4000)` ⇒ 4001–8000 字的消息 MCP 放行、后端必 400（白跑一次往返）；
 *   ② `decide_agent_approval.note` 是**幽灵参数**：schema 收，而 `/grant` `/deny`
 *      **没有 `@Body()`**，NestJS 直接忽略请求体 ⇒ 理由被静默丢弃（审计里只剩 decidedBy）。
 *
 * 两处当时**所有**守卫都是绿的。三面现有判据各自覆盖到哪：
 *
 * | 守卫 | 判什么 | 漏什么 |
 * |---|---|---|
 * | `scripts/mcp-tools-probe.cjs --check`（npm `test:mcp-tool-surface`） | 工具数=63、annotations、destructive/readOnly 集合、`deploy*.runMode` 是 enum、required 参数有 description | **数值上限**、**参数在不在后端**、非 required 参数 |
 * | `packages/mcp-server/src/__tests__/admin-hints.test.ts` | description 的 `ADMIN only.` 前缀 ↔ controller `@Roles` | 同上（它只读 description 与 roles） |
 * | `scripts/check-mcp-error-hints.mjs` | 错误码表 ↔ 后端错误码字典 | 与本议题无关 |
 *
 * 三者交集之外正是那两个真错待的地方 —— 所以本守卫补的是**第四个维度**。
 *
 * ## 判据（三个维度）
 *
 *   ① **存在性**：schema 有的参数，后端必须真的接收（body 工具：DTO 属性；
 *      noBody 工具：只允许 URL 路径参数）；DTO 必填属性必须在 schema 里。
 *   ② **数值上限一致**：schema 的上限（`textWithin(N)` / `.max(N)` / `.length(N)`）
 *      必须**逐字等于**后端 DTO 的 `@MaxLength` / `@Max` / `@ArrayMaxSize`；
 *      反过来，DTO 有上限而 schema 没有 ⇒ 也红（那是同一个失效方向：MCP 放行、后端 400）。
 *   ③ **计数口径**：见下节。两个数字能直接比大小，不需要换算。
 *
 * ## 计数口径的**实测结论**（R20 留下的残余风险是伪命题）
 *
 * R20 的残余风险原话是「`textWithin` 数**码点**而 class-validator `@MaxLength`
 * 数 **UTF-16 单元** —— emoji 仍可超 2×」。本轮**核实为假**：
 *
 *   · `'😀'.length === 2`，`Array.from('😀').length === 1` —— 前半句对；
 *   · 但 `@MaxLength` 并不用 `.length`：它走 `validator/lib/isLength`，而后者是
 *     `str.length - presentationSequences.length - surrogatePairs.length`
 *     （`apps/admin-api/node_modules/validator/lib/isLength.js:20-23`），
 *     `class-validator/.../string/MaxLength.js` 的注释也写着 "takes into account
 *     surrogate pairs"。**减掉代理对 ⇒ 它数的也是码点**。
 *   · 实测（本轮真跑）：`isLength('😀'.repeat(4000), {max:4000}) === true`、
 *     `4001` ⇒ `false`。若按 UTF-16 数，2001 个 emoji 就该被拒，实际通过。
 *
 * 所以**不改** `textWithin` 的码点口径，也**不做**换算：两者同口径，直接比数字。
 *
 * 已知的**安全侧偏差**（记录下来，不修）：少数参数用的是 `z.string().max(N)`
 * （zod 的 `.max()` 数 UTF-16 码元），比后端的码点口径**更严** —— 例如 100 个 emoji
 * 在 `.max(100)` 下被拒、后端会接受。方向安全（绝不会放过后端要拒的串），代价是
 * 可能误拒；也正因如此本守卫只比**数字**，不把 `.max(N)` 判成"口径不一致"。
 * 唯一的偏差方向是**安全**的 —— 对 `❤️`（U+2764 U+FE0F）这类「基字符+变体选择符」
 * 序列，isLength 还会再减 1，即后端比 MCP 更宽松；MCP 侧**只会更严**（可能误拒
 * 后端愿意收的串），绝不会放过后端要拒的串。`assertCountUnit` 把这个前提钉在
 * `textWithin` 的实现上：谁把它改成 `.length`（UTF-16），本守卫立刻红。
 *
 * ## 映射表：为什么必须显式
 *
 * 工具名 ↔ admin 路由/DTO **没有**命名约定（`send_agent_message` → `POST /agent/sessions/:id/messages`），
 * 任何「按名字猜」的对账都会在第一个例外上静默失效。所以映射写死在
 * `scripts/mcp-admin-dto-map.json`，**63 个工具逐个登记**，每个要么指向
 * controller 方法 + DTO 类，要么显式 `kind:"local"` 并写 `why`。
 *
 * 表本身也被**回读源码核对**（方法存在吗？`@Body()` 类型是登记的那个 DTO 吗？
 * DTO 类在那个文件里吗？）—— 表过期会红，不会因为"反正表是我写的"而静默失效。
 *
 * ## 反证（`--selftest` 逐条真跑子进程）
 *
 * 见 `runSelftest()`（12 条）：一致绿 / 上限漂移红·schema 侧（R20 ①）/ 上限漂移红·DTO 侧 /
 * 幽灵参数红·body（R20 ②）/ 幽灵参数红·noBody / 缺登记红 / 扫描面塌方红（tools.ts 缺失、
 * schema 不可解析）/ 映射表过期红 / 计数口径红 / DTO 有上限而 schema 没有 ⇒ 红 / local 缺 why ⇒ 红。
 *
 * 用法：`node scripts/check-mcp-admin-dto-reconcile.mjs [--check|--report] [--selftest] [--root=<dir>]`
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  expectExit,
  makeFixtureRepo,
  reportCases,
  runGuard,
} from "./lib/guard-selftest.mjs";
import { printCoverageBanner } from "./lib/agent-coverage.mjs";
import { isMainEntry } from "./lib/script-entry.mjs";
import { stripComments } from "./lib/strip-comments.mjs";
import {
  COUNT_UNIT,
  mergeInheritedProps,
  parseControllerMethods,
  parseDtoClass,
  parseSchemaProps,
  parseToolBlocks,
  reconcile,
} from "./lib/mcp-admin-dto-reconcile.mjs";
import { EXPECTED_TOOL_COUNT, isRealRepoRoot, toolSourceFiles, toolSourceText } from "./lib/mcp-tool-sources.mjs";

printCoverageBanner(import.meta.url, "expectExit");

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(HERE, "..");
const MAP_REL = "scripts/mcp-admin-dto-map.json";
const SHARED_REL = "packages/mcp-server/src/tools/shared.ts";

/** 解析 CLI：`--root=<dir>` 与 `--root <dir>` 两种形态都要认。 */
function parseArgs(argv) {
  const out = { root: DEFAULT_ROOT, selftest: false, report: false, check: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--selftest") out.selftest = true;
    else if (a === "--report") out.report = true;
    else if (a === "--check") out.check = true;
    else if (a === "--root") out.root = resolve(argv[(i += 1)] ?? ".");
    else if (a.startsWith("--root=")) out.root = resolve(a.slice("--root=".length));
  }
  return out;
}

/**
 * 读工具注册面，返回 `Map<name, {file, source, schemaText}>`。
 *
 * 取数面来自 `scripts/lib/mcp-tool-sources.mjs`（**单一取数点**：`tools.ts` +
 * `tools/*.ts`）。该库自带「`server.tool(` 计数 = EXPECTED_TOOL_COUNT」的扫描面
 * 自检，这里再补一条：**解析出的工具名数**必须等于 `server.tool(` 出现次数 ——
 * 少一个就说明有块没解析出来（不是"工具变少了"）。
 */
export function loadTools(root) {
  // 先过 `toolSourceText`：它自带「tools.ts 必须存在 + server.tool( 计数自检」。
  // 少了这一步，`tools.ts` 消失时 files 里只剩别的文件 ⇒ occurrences=0、tools=0，
  // 「0 === 0」把「取数面塌了」判成通过 —— 正是最贵的那种假绿。
  toolSourceText(root);
  const files = toolSourceFiles(root);
  const tools = new Map();
  let occurrences = 0;
  for (const abs of files) {
    if (!existsSync(abs)) continue;
    const source = readFileSync(abs, "utf8");
    const stripped = stripComments(source);
    occurrences += (stripped.match(/server\.tool\(/g) ?? []).length;
    for (const block of parseToolBlocks(source)) {
      tools.set(block.name, {
        file: abs.slice(root.length + 1),
        source,
        schemaText: block.schemaText,
        schemaRef: block.schemaRef,
        line: block.line,
      });
    }
  }
  return { tools, occurrences, files };
}

/** 计数器：把 findings 按 code 汇总成一行行人类可读的失败。 */
function formatFinding(f) {
  return `[${f.code}] ${f.tool}: ${f.detail}`;
}

/**
 * 计数口径的**结构性前提**：`textWithin` 必须按码点计（与后端 `@MaxLength` 同口径）。
 *
 * 只读实现源码，不跑 zod：判据是「`textWithin` 的实现里出现 `codePointLength`」。
 * 谁把它换成 `v.length`（UTF-16 码元）或 `.max()`，这里立刻红 —— 因为那会让
 * 「schema 上限 4000 ↔ DTO 4000」的**直接比较**失去意义（emoji 场景下差 2×）。
 */
export function assertCountUnit(root) {
  const abs = join(root, SHARED_REL);
  if (!existsSync(abs)) return [`读不到 ${SHARED_REL} —— 计数口径无从核实`];
  const text = stripComments(readFileSync(abs, "utf8"));
  const fn = /export function textWithin\([\s\S]*?\n\}/.exec(text);
  if (!fn) return [`${SHARED_REL} 里找不到 textWithin 的实现`];
  if (!/codePointLength\(/.test(fn[0])) {
    return [
      `textWithin 的实现不再调用 codePointLength —— 计数口径已从「码点」变成别的口径。`,
      `后端 @MaxLength 走 validator.js isLength（减代理对 ⇒ 码点），两边同口径是`,
      `「schema 上限 == DTO 上限」可以直接比数字的前提。改口径必须同时改本守卫的换算。`,
    ];
  }
  return [];
}

/** 跑一次完整对账。返回 `{ findings, stats }`（不打印、不退出）。 */
export function runCheck(root, { verbose = false } = {}) {
  const problems = [];
  let map;
  try {
    map = JSON.parse(readFileSync(join(root, MAP_REL), "utf8"));
  } catch (error) {
    return { findings: [{ code: "MAP_UNREADABLE", tool: "-", detail: `${MAP_REL} 读不到或不是 JSON：${error.message}` }], stats: null };
  }
  let loaded;
  try {
    loaded = loadTools(root);
  } catch (error) {
    return { findings: [{ code: "TOOL_SOURCE_UNREADABLE", tool: "-", detail: `工具注册面读不到：${error.message}` }], stats: null };
  }
  const { tools, occurrences, files } = loaded;
  if (tools.size !== occurrences) {
    problems.push({
      code: "SCAN_SURFACE_COLLAPSE",
      tool: "-",
      detail: `server.tool( 出现 ${occurrences} 次，但只解析出 ${tools.size} 个工具名 —— 有工具块没被解析出来（不是"工具变少了"）`,
    });
  }
  if (isRealRepoRoot(root) && tools.size !== EXPECTED_TOOL_COUNT) {
    problems.push({
      code: "SCAN_SURFACE_COLLAPSE",
      tool: "-",
      detail: `解析出 ${tools.size} 个工具，期望 ${EXPECTED_TOOL_COUNT} —— 取数面漏了文件（EXPECTED_TOOL_COUNT 是取数面自检，不是可通融的常量）`,
    });
  }
  for (const p of assertCountUnit(root)) problems.push({ code: "COUNT_UNIT", tool: "-", detail: p });

  const cache = new Map();
  const readFile = (rel) => {
    if (cache.has(rel)) return cache.get(rel);
    const abs = join(root, rel);
    const text = existsSync(abs) ? readFileSync(abs, "utf8") : null;
    cache.set(rel, text);
    return text;
  };
  const ctrlCache = new Map();
  const controllerMethods = (rel) => {
    if (ctrlCache.has(rel)) return ctrlCache.get(rel);
    const text = readFile(rel);
    const methods = text === null ? [] : parseControllerMethods(text);
    ctrlCache.set(rel, methods);
    return methods;
  };
  const constSources = collectConstSources(root);
  const classIndex = buildClassIndex(root);
  const lookupDto = (cls) => {
    const hit = classIndex.get(cls);
    if (!hit) return null;
    return {
      file: hit.file,
      props: mergeInheritedProps(cls, (name) => {
        const h = classIndex.get(name);
        return h ? parseDtoClass(h.text, name) : null;
      }),
    };
  };
  const findings = [...problems, ...reconcile({ tools, map, readFile, controllerMethods, lookupDto, constSources })];

  const stats = {
    tools: tools.size,
    occurrences,
    files: files.length,
    registered: Array.isArray(map?.tools) ? map.tools.length : 0,
    params: [...tools.values()].reduce((n, t) => n + (t.schemaText ? parseSchemaProps(t.schemaText).length : 0), 0),
    bounded: [...tools.values()].reduce(
      (n, t) => n + (t.schemaText ? parseSchemaProps(t.schemaText).filter((p) => /textWithin\(|\.max\(|\.length\(/.test(p.text)).length : 0),
      0,
    ),
    byKind: countKinds(map),
  };
  if (verbose) printReport(tools, map);
  return { findings, stats };
}

/**
 * 后端**类名索引**：`apps/admin-api/src` 下所有 `.ts` 里的 `class X`。
 *
 * 为什么要全量索引而不是只读映射表点名的文件：
 *   · `HumanReplyDto` **不在** `*.dto.ts` 里，它内联在 `sop.controller.ts:211`；
 *   · `PageQueryDto` 的 `@Max(100)` 写在**基类**，子类文件里只有 `extends`。
 * 只读点名文件会让这两类属性在上限对账里被**静默跳过**（查不到 = 通过）。
 */
function buildClassIndex(root) {
  const index = new Map();
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const abs = join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === "node_modules" || ent.name === "__tests__") continue;
        walk(abs);
      } else if (ent.name.endsWith(".ts") && !ent.name.endsWith(".d.ts")) {
        const text = readFileSync(abs, "utf8");
        if (!/\bclass\s+[A-Za-z0-9_$]+/.test(text)) continue;
        for (const m of stripComments(text).matchAll(/\bclass\s+([A-Za-z0-9_$]+)/g)) {
          if (!index.has(m[1])) index.set(m[1], { file: abs.slice(root.length + 1), text });
        }
      }
    }
  };
  walk(join(root, "apps/admin-api/src"));
  return index;
}

/** 解析 `@Max(SOME_CONST)` 这类间接引用时，允许在哪些源码里找常量。 */
function collectConstSources(root) {
  const out = [];
  const addDir = (rel) => {
    const abs = join(root, rel);
    if (!existsSync(abs)) return;
    for (const f of readdirSync(abs)) {
      if (f.endsWith(".ts") && !f.endsWith(".d.ts")) out.push(readFileSync(join(abs, f), "utf8"));
    }
  };
  addDir("apps/admin-api/src/modules/application/dto");
  addDir("apps/admin-api/src/modules/task/dto");
  addDir("apps/admin-api/src/modules/agent/dto");
  const shared = join(root, SHARED_REL);
  if (existsSync(shared)) out.push(readFileSync(shared, "utf8"));
  return out;
}

function countKinds(map) {
  const out = {};
  for (const e of map?.tools ?? []) out[e.kind] = (out[e.kind] ?? 0) + 1;
  return out;
}

/** `--report`：逐工具列出对账到的参数与上限（人读，不进 CI）。 */
function printReport(tools, map) {
  const byTool = new Map((map?.tools ?? []).map((e) => [e.tool, e]));
  for (const [name, t] of tools) {
    const e = byTool.get(name);
    const params = t.schemaText ? parseSchemaProps(t.schemaText) : [];
    const bounded = params.filter((p) => /textWithin\(|\.max\(|\.length\(/.test(p.text));
    console.log(
      `${name}\t${e?.kind ?? "<UNREGISTERED>"}\tparams=${params.length}\tbounded=${bounded.length}\t${e?.dto ?? ""}`,
    );
  }
}

/** `--selftest`：全部黑盒 —— 每个用例都真的 spawn 本脚本跑一棵 fixture 树。 */
function runSelftest() {
  const toolSrc = (schema, name = "do_thing") => `import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
export function register(server: McpServer, call: unknown) {
  server.tool(
    "${name}",
    "Test tool.",
    ${schema},
    { destructiveHint: false },
    async (args) => call(args),
  );
}
`;
  const dto = (cls, body) => `import { IsString, MaxLength } from "class-validator";
export class ${cls} {
${body}
}
`;
  const controller = (extra = "") => `import { Controller, Post, Body } from "@nestjs/common";
@Controller("things")
export class ThingController {
  @Post(":id/messages")
  ${extra || "postMessage(@Param(\"id\") id: string, @Body() dto: ThingDto) { return dto; }"}
}
`;
  const baseMap = (entry) => ({
    $comment: ["fixture"],
    tools: [{ tool: "do_thing", controller: "apps/admin-api/src/thing.controller.ts", dto: "ThingDto", dtoFile: "apps/admin-api/src/thing.dto.ts", pathParams: ["id"], ...entry }],
  });
  const fixture = (over = {}) => ({
    "package.json": { name: "fixture-not-real", private: true },
    "scripts/mcp-admin-dto-map.json": over.map ?? baseMap({ kind: "body", method: "postMessage" }),
    "packages/mcp-server/src/tools.ts": over.tools ?? toolSrc("{ id: z.string(), content: textWithin(4000) }"),
    "packages/mcp-server/src/tools/shared.ts": over.shared ?? `export function codePointLength(value: string): number {\n  return Array.from(value).length;\n}\nexport function textWithin(max: number) {\n  return z.string().refine((v) => codePointLength(v) <= max);\n}\n`,
    "apps/admin-api/src/thing.controller.ts": over.controller ?? controller(),
    "apps/admin-api/src/thing.dto.ts": over.dto ?? dto("ThingDto", "  @MaxLength(4000)\n  content: string;"),
  });
  const run = (files) => {
    const repo = makeFixtureRepo(files);
    const result = runGuard(fileURLToPath(import.meta.url), { args: [`--root=${repo.dir}`], cwd: repo.dir });
    return { result, repo };
  };
  const cases = [
    {
      name: "一致绿：schema textWithin(4000) ↔ DTO @MaxLength(4000) ⇒ exit 0",
      fn: () => {
        const { result, repo } = run(fixture());
        try {
          expectExit(result, { code: 0, contains: "OK", absent: ["BOUND_DRIFT", "GHOST_PARAM"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "上限漂移红（R20 ①）：把 content 改回 textWithin(8000) ⇒ exit 1 且点名 BOUND_DRIFT",
      fn: () => {
        const { result, repo } = run(fixture({ tools: toolSrc("{ id: z.string(), content: textWithin(8000) }") }));
        try {
          expectExit(result, { code: 1, contains: ["BOUND_DRIFT", "content", "8000", "4000"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "上限漂移红（**DTO 侧**）：把 DTO 改成 @MaxLength(5000) ⇒ exit 1（证明判据真的读后端，不是只读 schema）",
      fn: () => {
        const { result, repo } = run(fixture({ dto: dto("ThingDto", "  @MaxLength(5000)\n  content: string;") }));
        try {
          expectExit(result, { code: 1, contains: ["BOUND_DRIFT", "5000", "4000"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "幽灵参数红（R20 ②）：schema 加回 note，DTO 没有 ⇒ exit 1 且点名 GHOST_PARAM",
      fn: () => {
        const { result, repo } = run(
          fixture({ tools: toolSrc('{ id: z.string(), content: textWithin(4000), note: z.string().optional() }') }),
        );
        try {
          expectExit(result, { code: 1, contains: ["GHOST_PARAM", "note"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "幽灵参数红（noBody）：端点无 @Body 而 schema 收 note ⇒ exit 1",
      fn: () => {
        const { result, repo } = run(
          fixture({
            map: baseMap({ kind: "noBody", method: "postMessage", dto: undefined, dtoFile: undefined, pathParams: ["id"] }),
            controller: controller('postMessage(@Param("id") id: string) { return id; }'),
            tools: toolSrc('{ id: z.string(), note: z.string().optional() }'),
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["GHOST_PARAM", "note"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "缺登记红：源码里多一个工具而映射表没有 ⇒ exit 1 且点名 TOOL_UNREGISTERED",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: `${toolSrc("{ id: z.string(), content: textWithin(4000) }")}
export function register2(server: McpServer, call: unknown) {
  server.tool("extra_tool", "Extra.", { x: z.string() }, {}, async () => call({}));
}
`,
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["TOOL_UNREGISTERED", "extra_tool"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "扫描面塌方红：tools.ts 消失 ⇒ exit 1（不许当成 0 个工具静默通过）",
      fn: () => {
        const files = fixture();
        delete files["packages/mcp-server/src/tools.ts"];
        const { result, repo } = run(files);
        try {
          expectExit(result, { code: 1, contains: ["TOOL_SOURCE_UNREADABLE"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "扫描面塌方红：schema 是不可解析的常量 ⇒ exit 1（读不到参数面 = 查不出漂移）",
      fn: () => {
        const { result, repo } = run(fixture({ tools: toolSrc("MYSTERY_SCHEMA") }));
        try {
          expectExit(result, { code: 1, contains: ["SCHEMA_UNPARSEABLE"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "映射表过期红：登记的方法在 controller 里不存在 ⇒ exit 1",
      fn: () => {
        const { result, repo } = run(fixture({ map: baseMap({ kind: "body", method: "renamedAway" }) }));
        try {
          expectExit(result, { code: 1, contains: ["CONTROLLER_METHOD_MISSING", "renamedAway"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "计数口径红：textWithin 改成按 UTF-16（v.length）计 ⇒ exit 1 且点名 COUNT_UNIT",
      fn: () => {
        const shared = `export function textWithin(max: number) {\n  return z.string().refine((v) => v.length <= max);\n}\n`;
        const { result, repo } = run(fixture({ shared }));
        try {
          expectExit(result, { code: 1, contains: ["COUNT_UNIT"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "反方向也红：DTO 有上限而 schema 没有 ⇒ exit 1（同一个「MCP 放行、后端 400」方向）",
      fn: () => {
        const { result, repo } = run(fixture({ tools: toolSrc("{ id: z.string(), content: z.string() }") }));
        try {
          expectExit(result, { code: 1, contains: ["BOUND_MISSING_IN_SCHEMA", "content"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "local 工具必须写 why：不写 ⇒ exit 1",
      fn: () => {
        const { result, repo } = run(
          fixture({
            map: { $comment: ["fixture"], tools: [{ tool: "do_thing", kind: "local" }] },
            tools: toolSrc('{ q: z.string() }'),
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["MAP_KIND_INVALID", "why"] });
        } finally {
          repo.cleanup();
        }
      },
    },
  ];
  const failed = reportCases(cases, { title: "mcp-admin-dto-reconcile selftest" });
  console.log(`  计数口径：${COUNT_UNIT}（textWithin 与 @MaxLength 同口径，直接比数字）`);
  return failed;
}

/** 主跑：打印 findings 并给退出码。 */
function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.selftest) {
    process.exit(runSelftest() === 0 ? 0 : 1);
  }
  const { findings, stats } = runCheck(args.root, { verbose: args.report });
  if (!stats) {
    console.error("\nMCP ↔ admin DTO 对账：**无法开始**");
    for (const f of findings) console.error("  ✘ " + formatFinding(f));
    process.exit(1);
  }
  console.log(
    `扫描：${stats.tools} 个工具（${stats.files} 个源文件）· ${stats.params} 个参数 · ` +
      `${stats.bounded} 个带数值上限 · 映射表 ${stats.registered} 条 ` +
      `(${Object.entries(stats.byKind).map(([k, v]) => `${k}=${v}`).join(" ")})`,
  );
  if (findings.length) {
    console.error(`\nMCP ↔ admin DTO 对账 FAILED：${findings.length} 处不一致`);
    for (const f of findings) console.error("  ✘ " + formatFinding(f));
    console.error(
      `\n处置：数值上限必须与后端 DTO 的 @MaxLength/@Max/@ArrayMaxSize 逐字相等；` +
        `schema 里的参数必须真的被后端接收（noBody 端点不许有非路径参数）。`,
    );
    process.exit(1);
  }
  console.log(`MCP ↔ admin DTO 对账 OK：${stats.registered} 个工具的参数存在性与数值上限全部对齐后端 DTO（计数口径 ${COUNT_UNIT}）。`);
  process.exit(0);
}

if (isMainEntry(import.meta.url)) main();
