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
 * ## 判据（八个对账维度 + 计数口径）
 *
 *   ① **存在性**：schema 有的参数，后端必须真的接收（body 工具：DTO 属性；
 *      noBody 工具：只允许 URL 路径参数）；DTO 必填属性必须在 schema 里。
 *   ② **数值上限一致**：schema 的上限（`textWithin(N)` / `.max(N)` / `.length(N)`）
 *      必须**逐字等于**后端 DTO 的 `@MaxLength` / `@Max` / `@ArrayMaxSize`；
 *      反过来，DTO 有上限而 schema 没有 ⇒ 也红（那是同一个失效方向：MCP 放行、后端 400）。
 *   ③ **数值下限一致（R22/task-90）**：`@Min(N)` ↔ 数值参数上的 `.min(N)`，两边逐字相等；
 *      DTO 有 `@Min` 而 schema 没有 `.min` ⇒ 红（传更小值 MCP 放行、后端 400）。
 *   ④ **枚举集合完全相等（R22/task-90）**：DTO 的 `@IsIn([...])` / `@IsEnum(TS enum)` / 属性
 *      类型是 `enum` ↔ schema 的 `z.enum([...])`（含 shared.ts 常量与 `z.union([enum, int-range])`），
 *      **集合必须完全相等，不是包含**；DTO 是枚举而 schema 仍是 `z.string()` ⇒ 红。
 *   ⑤ **正则（R22/task-90，可行性受限）**：`@Matches(/.../)` ↔ `.regex(/.../)` **只在对双方
 *      都解析成正则字面量时比对**（pattern + flags 逐字相等）。不做「DTO 有正则 ⇒ schema 必须
 *      有 `.regex`」的存在性强制：`get_execution_logs.fromLine/limit` 的 DTO 是 `@Matches(/^\d+$/)`
 *      而 MCP 用 `z.number().int().min(0)`，二者语义等价、写法不同；强行要求 `.regex` 会大量误报。
 *      MCP 的 `.regex` 全部落在 9 个参数上，与 DTO 实际形成 9 对可比对，当前 0 漂移。
 *   ⑥ **UTF-8 字节上限（R23/task-94）**：DTO 的 `@Validate(...)` / 自定义装饰器里的
 *      `Buffer.byteLength`（登记于 `DTO_BYTE_CONSTRAINTS`：TaskParamsMaxBytes /
 *      ApplicationManifestSizeConstraint / DeploymentEnvSizeConstraint）↔ MCP 的
 *      `taskParamsWithinLimits()` / `applicationManifestWithinLimits()` /
 *      `deploymentEnvWithinLimits()`；逐项比 maxBytes / maxKeys / maxKeyBytes / maxValueBytes。
 *      DTO 有字节约束而 schema 没有 ⇒ 红；MCP helper 的实现会被回读（必须仍有
 *      `jsonByteLength` / `utf8ByteLength` 调用）；`@Validate` 类含 `Buffer.byteLength`
 *      但未登记 ⇒ 结构红，新字节约束不能静默漏过。
 *   ⑦ **嵌套 DTO 一级属性上限（R23/task-94）**：DTO 属性类型解析成已知 class
 *      （如 `MaintenanceWindowDto[]`）且 schema 是 `z.array(z.object(...))` /
 *      `z.array(CONST)` 时，比嵌套 DTO 一级属性的 `@MaxLength` / `@Max` / `@ArrayMaxSize`。
 *      只做一层；嵌套 DTO 的枚举/正则/必填不在本轮。
 *   ⑧ **query 参数存在性（R23/task-94）**：从 controller 方法签名解析 `@Query("x")`
 *      名称集合（**不是** `@ApiQuery` 文档），schema 的 query 参数必须 ⊆ DTO 属性 ∪
 *      具名 `@Query` ∪ 显式 `pathParams`。`dto:null` 的 3 个工具由此真正纳入判据；
 *      方法没有任何具名 `@Query` 且无 `@Query() DTO` ⇒ 结构红，不许静默通过。
 *   ⑨ **计数口径**：见下节。两个数字能直接比大小，不需要换算。
 *
 * ## R22 实测量化（2026-12-04，剥注释后的真实 decorator 数）
 *
 *   · `*.dto.ts`：`@Min` 44 / `@Max` 27 / `@IsIn` 41 / `@Matches` 25（裸 grep 45/29 含注释提及）。
 *   · 全 admin-api（含 controller 内联 DTO）：`@Min` 52 / `@Max` 34 / `@IsIn` 50 / `@Matches` 30。
 *   · MCP tools schema：`.min` 38 个参数 / `.max` 48 / `z.enum` 13 / `.regex` 9。
 *   · 真正进入对账的配对：min 28 / enum 30 / regex 9 / max 64。扩展首跑真不一致 1 处
 *     （`update_application.status` DTO `@IsEnum(ApplicationStatus)` vs schema `z.string()`），
 *     另把 query 分支按同一「DTO 有上限 ⇒ schema 必须有」方向收紧后，补出 6 处
 *     `page @Max(10000)` 缺口（list_audit_logs / list_pending_approvals / list_deployments /
 *     list_tasks / list_executions / list_artifacts）；均修 MCP 侧后 0。
 *     `@Min` 历史数量 45 是 `grep` 把注释也数进去的旧口径。
 *
 * ## R23 实测量化（2026-12-04）
 *
 *   · **字节**：admin-api DTO 层 3 个字节约束实现覆盖 6 个 DTO 属性；MCP schema 中
 *     11 个参数带 byte helper（10 个进入属性级对账；`create_task_from_template.overrides`
 *     是 passthrough，不做属性级对账）。扩展首跑真不一致 **2 处**：`create_application.manifest` /
 *     `update_application.manifest` 缺 65536 字节闸；MCP 侧修后 0。
 *   · **嵌套**：全 admin-api 只有 1 个 MCP 可达嵌套 DTO（`MaintenanceWindowDto`，
 *     2 个工具），一级上限 1 个（description @MaxLength(200)），当前 0 漂移；
 *     通用机制已就位，后续新增嵌套 DTO 会被自动纳入。
 *   · **query**：10 个 query 工具 / 3 个 `dto:null`。扩展首跑抓出映射表 **3 处元数据缺口**
 *     （`sop_assignments_pending` 方法登记成详情 `assignment` 且漏 `pathParams`；
 *     `list_artifacts` / `get_execution_logs` 漏路径参数）—— 修表后 0。
 *   · **自定义 validator（不做自动对账）**：MCP 可达 DTO 里 2 个类 / 9 个属性 / 7 种校验器
 *     （@IsTaskName、@IsCron5Field、@IsIanaTimezone、@IsUuidShape、
 *     @TaskParamsNoKeyCaseCollision、IsSecretKeyMapConstraint、IsDependencyValueMapConstraint）。
 *     语义是任意 JS（IsTaskName 四条规则、IsCron5Field 调 node-cron、IsUuidShape 刻意放宽
 *     版本位），静态解析只能靠手写映射，比漏报更容易制造假绿/误报 ⇒ 明确不做，登记为残余风险。
 *     人工抽查已知未镜像：name 的 trim/控制符、cronExpression/timezone 语义、params 键大小写
 *     冲突、dependencies 空串；以及 `projectId` 用 `.uuid()` 比后端 `@IsUuidShape` **更严**
 *     （会拒默认项目 ID，反向漂移）。
 *   · **仍不覆盖**：`passthrough` 工具的 payload 内部（import_task 的 `ImportTaskDto.task`、
 *     create_task_from_template 的 overrides 合并后校验）；嵌套 DTO 只做一层；这些在
 *     map 的 `why` 与本段显式登记，不做静默跳过。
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
 * `scripts/mcp-admin-dto-map.json`，**67 个工具逐个登记**，每个要么指向
 * controller 方法 + DTO 类，要么显式 `kind:"local"` 并写 `why`。
 *
 * 表本身也被**回读源码核对**（方法存在吗？`@Body()` 类型是登记的那个 DTO 吗？
 * DTO 类在那个文件里吗？）—— 表过期会红，不会因为"反正表是我写的"而静默失效。
 *
 * `kind:"local"` 是唯一的「不对 DTO」出口（当前仅 `tool_search`），R23/task-97 P1-B
 * 把这条出口收紧成四条同时生效的棘轮：
 *   · `why` ≥ 24 字符，且必须说明「纯本地 / 无后端路由」（短理由 = 没理由）；
 *   · `MAX_LOCAL_TOOLS = 1`，只许减不许增；
 *   · `LOCAL_TOOL_ALLOWLIST` 身份冻结：把唯一豁免「换给」别的工具也红；
 *   · **回读 controller 路由**：工具名实词（如 `send_agent_message` →
 *     `agent/message`）命中某条 `@Get/@Post/...` 路径+方法名 ⇒ 说明它其实有后端
 *     路由，必须改成真实映射，不许 local 关灯。
 *
 * ## 反证（`--selftest` 逐条真跑子进程）
 *
 * 见 `runSelftest()`（36 条）：一致绿 / optional @Body 正例 / 上限漂移红·schema 侧（R20 ①）/ 上限漂移红·DTO 侧 /
 * 幽灵参数红·body（R20 ②）/ 幽灵参数红·noBody / 缺登记红 / 扫描面塌方红（tools.ts 缺失、
 * schema 不可解析）/ 映射表过期红 / 计数口径红 / DTO 有上限而 schema 没有 ⇒ 红 / local 缺 why ⇒ 红 /
 * R22 6 条：@Min 漂移红 / 枚举集合不等红 / min+enum 一致绿 / @Min 常量不可解析结构红 /
 * 枚举缺 schema 红 / 正则漂移红；R23 9 条：字节一致绿 / 字节漂移红 / 字节缺失红 /
 * 嵌套一致绿 / 嵌套漂移红 / 嵌套缺失红 / query 一致绿 / query 幽灵红 / query 结构红；
 * query localParams 绿 / query localParams 缺 why 红；
 * R23 P1-B 6 条：why 1 字符红 / 有路由的 send_agent_message 改 local 红（身份+路由）/
 * local 数量超上限红 / 合规 local 控制组绿 / 配对数下界控制组绿 / 删 schema `.regex` ⇒ PAIR_FLOOR 红。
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
  extractSchemaByteBound,
  findByteConstraintNames,
  mergeInheritedProps,
  parseControllerMethods,
  parseDtoClass,
  parseEnumDeclarations,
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

/**
 * R23/task-97 P1-B：**可比对配对数下界**（冻结棘轮，只许持平/上升）。
 *
 * 为什么需要：`update_task.runtimeVersion` 这类「schema 侧删掉 `.regex`」不会触发
 * 任何漂移（`reconcileValueConstraints` 的设计是「双方都有才比对」），删一对就
 * 静默少一对。下界按**当前实测**冻结；新增/删除约束导致配对数下降 ⇒ 结构红，
 * 必须显式改本常量并在提交说明里复核。
 *
 * 数值在本文件 `--report`/主跑输出的 `pairs=min/enum/regex` 里可复现。
 */
export const PAIR_FLOORS = Object.freeze({ min: 28, enum: 30, regex: 9 });

/** 解析 CLI：`--root=<dir>` 与 `--root <dir>` 两种形态都要认。 */
function parseArgs(argv) {
  const out = { root: DEFAULT_ROOT, selftest: false, report: false, check: false, pairFloors: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--selftest") out.selftest = true;
    else if (a === "--report") out.report = true;
    else if (a === "--check") out.check = true;
    else if (a === "--root") out.root = resolve(argv[(i += 1)] ?? ".");
    else if (a.startsWith("--root=")) out.root = resolve(a.slice("--root=".length));
    else if (a.startsWith("--pair-floor=")) {
      // **selftest 专用**：让 fixture 能钉一条任意下界；真实仓库在 runCheck 里
      // 只看冻结的 PAIR_FLOORS，CLI 无法降低它。
      const [key, value] = a.slice("--pair-floor=".length).split(":");
      if (["min", "enum", "regex"].includes(key) && /^\d+$/.test(value ?? "")) {
        out.pairFloors ??= {};
        out.pairFloors[key] = Number(value);
      }
    }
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
export function runCheck(root, { verbose = false, pairFloors = null } = {}) {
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
  const dtoSources = collectConstSources(root, { includeShared: false });
  const enums = parseEnumDeclarations(constSources);
  const byteConstraintNames = findByteConstraintNames(dtoSources);
  const sharedText = readFile(SHARED_REL);
  const mcpSources = sharedText === null ? [] : [sharedText];
  const classIndex = buildClassIndex(root);
  const pairCounts = { min: 0, enum: 0, regex: 0 };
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
  const findings = [
    ...problems,
    ...reconcile({
      tools,
      map,
      readFile,
      controllerMethods,
      lookupDto,
      constSources,
      enums,
      byteConstraintNames,
      dtoSources,
      mcpSources,
      controllerSources: collectControllerSources(root),
      pairCounts,
    }),
  ];

  /*
   * 配对数下界：只在**真实仓库**启用（fixture 是刻意的精简样本）。`--pair-floor`
   * 仅供 selftest 的 fixture 覆盖这条判据；真实仓库永远用冻结常量，不能被 CLI 降低。
   */
  const floors = isRealRepoRoot(root) ? PAIR_FLOORS : pairFloors;
  if (floors) {
    for (const key of ["min", "enum", "regex"]) {
      const floor = floors[key];
      if (typeof floor === "number" && pairCounts[key] < floor) {
        findings.push({
          code: "PAIR_FLOOR",
          tool: "-",
          detail: `${key} 可比对配对数 ${pairCounts[key]} < 冻结下界 ${floor} —— 删掉一侧约束会让这一对静默逃出对账（R23 P1-B），必须补齐或显式改守卫常量并复核`,
        });
      }
    }
  }

  const stats = {
    tools: tools.size,
    occurrences,
    files: files.length,
    registered: Array.isArray(map?.tools) ? map.tools.length : 0,
    pairs: pairCounts,
    params: [...tools.values()].reduce((n, t) => n + (t.schemaText ? parseSchemaProps(t.schemaText).length : 0), 0),
    bounded: [...tools.values()].reduce(
      (n, t) => n + (t.schemaText ? parseSchemaProps(t.schemaText).filter((p) => /textWithin\(|\.max\(|\.length\(/.test(p.text)).length : 0),
      0,
    ),
    byteBounded: [...tools.values()].reduce(
      (n, t) =>
        n +
        (t.schemaText
          ? parseSchemaProps(t.schemaText).filter((p) => extractSchemaByteBound(p.text, [t.source, ...mcpSources])).length
          : 0),
      0,
    ),
    byKind: countKinds(map),
  };
  if (verbose) printReport(tools, map);
  return { findings, stats };
}

/**
 * 收集 `apps/admin-api/src/**\/*.controller.ts` 的全文，供 `kind:"local"` 的
 * 「是否真有后端路由」核对（R23/task-97 P1-B）。
 *
 * 只读 controller（不是全 src）：判据是「@Get/@Post/... 的路径 + 方法名」，
 * 不把 service/util 里出现的同名标识符当成路由。
 */
function collectControllerSources(root) {
  const out = [];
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
        if (ent.name === "node_modules" || ent.name === "__tests__" || ent.name === "dist") continue;
        walk(abs);
      } else if (ent.name.endsWith(".controller.ts")) {
        out.push({ file: abs.slice(root.length + 1), text: readFileSync(abs, "utf8") });
      }
    }
  };
  walk(join(root, "apps/admin-api/src"));
  return out;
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

/**
 * 解析 `@Max(SOME_CONST)` / `@Min(...)` / `@IsIn(...)` / `@Matches(...)` 这类间接引用时，
 * 允许在哪些源码里找常量。
 *
 * R22 起扩到**整个 admin-api src**：枚举/数组常量散落在 `artifacts.constants.ts`、
 * `runtime-version.util.ts`、`log-level.util.ts`、`task-definition.util.ts` 等非 DTO 文件里，
 * 只读 dto 目录会让这些枚举对账**静默跳过**（查不到 = 通过）。同时保留 MCP shared.ts
 * （zod 枚举常量 TASK_STATUS 等的声明处）。
 */
function collectConstSources(root, { includeShared = true } = {}) {
  const out = [];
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
        if (ent.name === "node_modules" || ent.name === "__tests__" || ent.name === "dist") continue;
        walk(abs);
      } else if (ent.name.endsWith(".ts") && !ent.name.endsWith(".d.ts") && !ent.name.includes(".spec.")) {
        out.push(readFileSync(abs, "utf8"));
      }
    }
  };
  walk(join(root, "apps/admin-api/src"));
  if (includeShared) {
    const shared = join(root, SHARED_REL);
    if (existsSync(shared)) out.push(readFileSync(shared, "utf8"));
  }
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
  const toolSrc = (schema, name = "do_thing", prelude = "") => `import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
${prelude}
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
  const dto = (cls, body) => `import { IsString, IsInt, IsIn, Matches, MaxLength, Min } from "class-validator";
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
  const queryController = (params) => `import { Controller, Get, Param, Query } from "@nestjs/common";
@Controller("things")
export class ThingController {
  @Get()
  list(${params}) { return {}; }
}
`;
  const queryMap = (extra = {}) => ({
    $comment: ["fixture"],
    tools: [{ tool: "do_thing", kind: "query", controller: "apps/admin-api/src/thing.controller.ts", method: "list", dto: null, dtoFile: null, why: "fixture：controller 用裸 @Query 字符串参数", ...extra }],
  });
  const byteShared = `export function codePointLength(value: string): number {
  return Array.from(value).length;
}
export function textWithin(max: number) {
  return z.string().refine((v) => codePointLength(v) <= max);
}
export const TASK_PARAMS_MAX_BYTES = 65_536;
export function jsonByteLength(value: unknown): number | null {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");
  } catch {
    return null;
  }
}
export function taskParamsWithinLimits() {
  return z.record(z.string(), z.unknown()).refine((params) => {
    const bytes = jsonByteLength(params);
    return bytes !== null && bytes <= TASK_PARAMS_MAX_BYTES;
  });
}
`;
  const byteDto = `import { MaxLength, Validate, ValidatorConstraint, ValidatorConstraintInterface } from "class-validator";
@ValidatorConstraint({ name: "taskParamsMaxBytes", async: false })
export class TaskParamsMaxBytesConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return value === null || value === undefined || Buffer.byteLength(JSON.stringify(value), "utf8") <= TASK_PARAMS_MAX_BYTES;
  }
}
export class ThingDto {
  @MaxLength(4000)
  content: string;
  @Validate(TaskParamsMaxBytesConstraint)
  params?: Record<string, any>;
}
`;
  const nestedDto = (descMax) => `import { MaxLength, ValidateNested } from "class-validator";
export class WindowItemDto {
  @MaxLength(${descMax})
  description?: string;
}
export class ThingDto {
  @MaxLength(4000)
  content: string;
  @ValidateNested({ each: true })
  windows?: WindowItemDto[];
}
`;
  const nestedTool = (itemSchema) => toolSrc(
    "{ id: z.string(), content: textWithin(4000), windows: z.array(WINDOW_ITEM).optional() }",
    "do_thing",
    `const WINDOW_ITEM = ${itemSchema};`,
  );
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
    ...(over.files ?? {}),
  });
  const run = (files, extraArgs = []) => {
    const repo = makeFixtureRepo(files);
    const result = runGuard(fileURLToPath(import.meta.url), { args: [`--root=${repo.dir}`, ...extraArgs], cwd: repo.dir });
    return { result, repo };
  };
  const LOCAL_WHY = "纯本地工具：只在 MCP 进程内存里执行，没有后端路由";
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
      name: "optional @Body 正例：@Body() dto?: ThingDto 仍解析出 DTO 类型 ⇒ exit 0",
      fn: () => {
        const { result, repo } = run(
          fixture({ controller: controller('postMessage(@Param("id") id: string, @Body() dto?: ThingDto) { return dto; }') }),
        );
        try {
          expectExit(result, { code: 0, contains: "OK", absent: ["CONTROLLER_BODY_MISMATCH", "DTO_CLASS_MISSING"] });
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
      name: "R22 ①：@Min 漂移红 —— schema .min(2) vs DTO @Min(1) ⇒ exit 1 且点名 MIN_DRIFT",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: toolSrc("{ id: z.string(), content: textWithin(4000), count: z.number().int().min(2) }"),
            dto: dto("ThingDto", "  @MaxLength(4000)\n  content: string;\n  @IsInt()\n  @Min(1)\n  count: number;"),
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["MIN_DRIFT", "count", "2", "1"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "R22 ②：枚举集合不等红 —— schema z.enum([a,b]) vs DTO @IsIn([a,c]) ⇒ exit 1 且点名 ENUM_DRIFT",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: toolSrc('{ id: z.string(), content: textWithin(4000), mode: z.enum(["a", "b"]) }'),
            dto: dto("ThingDto", '  @MaxLength(4000)\n  content: string;\n  @IsIn(["a", "c"])\n  mode: string;'),
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["ENUM_DRIFT", "mode", "a", "b", "c"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "R22 ③：一致绿 —— @Min(1)↔.min(1) 且 @IsIn([a,b])↔z.enum([a,b]) ⇒ exit 0",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: toolSrc('{ id: z.string(), content: textWithin(4000), count: z.number().int().min(1), mode: z.enum(["a", "b"]) }'),
            dto: dto("ThingDto", '  @MaxLength(4000)\n  content: string;\n  @IsInt()\n  @Min(1)\n  count: number;\n  @IsIn(["a", "b"])\n  mode: string;'),
          }),
        );
        try {
          expectExit(result, { code: 0, contains: "OK", absent: ["MIN_DRIFT", "ENUM_DRIFT", "MIN_UNRESOLVED", "ENUM_UNRESOLVED"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "R22 ④：结构红 —— schema .min(MIN_COUNT) 常量解析不到 ⇒ exit 1 且点名 MIN_UNRESOLVED（不许当成没下限）",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: toolSrc("{ id: z.string(), content: textWithin(4000), count: z.number().int().min(MIN_COUNT) }"),
            dto: dto("ThingDto", "  @MaxLength(4000)\n  content: string;\n  @IsInt()\n  @Min(1)\n  count: number;"),
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["MIN_UNRESOLVED", "MIN_COUNT"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "R22 ⑤：枚举缺 schema 红 —— DTO @IsIn 而 schema z.string() ⇒ exit 1 且点名 ENUM_MISSING_IN_SCHEMA",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: toolSrc('{ id: z.string(), content: textWithin(4000), mode: z.string() }'),
            dto: dto("ThingDto", '  @MaxLength(4000)\n  content: string;\n  @IsIn(["a", "b"])\n  mode: string;'),
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["ENUM_MISSING_IN_SCHEMA", "mode"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "R22 ⑥：正则漂移红 —— schema .regex(/^[a-z]+$/) vs DTO @Matches(/^[0-9]+$/) ⇒ exit 1 且点名 REGEX_DRIFT",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: toolSrc("{ id: z.string(), content: textWithin(4000), code: z.string().regex(/^[a-z]+$/) }"),
            dto: dto("ThingDto", "  @MaxLength(4000)\n  content: string;\n  @Matches(/^[0-9]+$/)\n  code: string;"),
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["REGEX_DRIFT", "code"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "R23 ① 字节一致绿：DTO @Validate(TaskParamsMaxBytesConstraint) 65536 ↔ schema taskParamsWithinLimits() ⇒ exit 0",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: toolSrc("{ id: z.string(), content: textWithin(4000), params: taskParamsWithinLimits() }"),
            shared: byteShared,
            dto: byteDto,
            files: { "apps/admin-api/src/params-size.util.ts": "export const TASK_PARAMS_MAX_BYTES = 65_536;\n" },
          }),
        );
        try {
          expectExit(result, { code: 0, contains: "OK", absent: ["BYTE_BOUND_DRIFT", "BYTE_BOUND_MISSING_IN_SCHEMA", "BYTE_CONSTRAINT_UNSUPPORTED"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "R23 ② 字节漂移红（反证）：DTO 常量 32768 vs schema 65536 ⇒ exit 1 且点名 BYTE_BOUND_DRIFT",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: toolSrc("{ id: z.string(), content: textWithin(4000), params: taskParamsWithinLimits() }"),
            shared: byteShared,
            dto: byteDto,
            files: { "apps/admin-api/src/params-size.util.ts": "export const TASK_PARAMS_MAX_BYTES = 32_768;\n" },
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["BYTE_BOUND_DRIFT", "params", "65536", "32768"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "R23 ③ 字节上限缺失红：DTO 有字节约束而 schema 只是 z.record ⇒ exit 1 且点名 BYTE_BOUND_MISSING_IN_SCHEMA",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: toolSrc("{ id: z.string(), content: textWithin(4000), params: z.record(z.string(), z.unknown()) }"),
            shared: byteShared,
            dto: byteDto,
            files: { "apps/admin-api/src/params-size.util.ts": "export const TASK_PARAMS_MAX_BYTES = 65_536;\n" },
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["BYTE_BOUND_MISSING_IN_SCHEMA", "params"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "R23 ④ 嵌套一致绿：MaintenanceWindowDto.description @MaxLength(200) ↔ WINDOW_ITEM.description textWithin(200) ⇒ exit 0",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: nestedTool("z.object({ description: textWithin(200) }).strict()"),
            dto: nestedDto(200),
          }),
        );
        try {
          expectExit(result, { code: 0, contains: "OK", absent: ["NESTED_BOUND_DRIFT", "NESTED_BOUND_MISSING_IN_SCHEMA", "NESTED_SCHEMA_UNRESOLVED"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "R23 ⑤ 嵌套漂移红（反证）：嵌套 DTO @MaxLength(100) vs schema textWithin(200) ⇒ exit 1 且点名 NESTED_BOUND_DRIFT",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: nestedTool("z.object({ description: textWithin(200) }).strict()"),
            dto: nestedDto(100),
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["NESTED_BOUND_DRIFT", "windows.description", "200", "100"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "R23 ⑥ 嵌套上限缺失红：schema 元素只有 z.string() 没有上限 ⇒ exit 1 且点名 NESTED_BOUND_MISSING_IN_SCHEMA",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: nestedTool("z.object({ description: z.string() }).strict()"),
            dto: nestedDto(200),
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["NESTED_BOUND_MISSING_IN_SCHEMA", "windows.description"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "R23 ⑦ query 一致绿：schema {id,page,pageSize} ⊆ controller @Param(id)+@Query(page/pageSize) ⇒ exit 0",
      fn: () => {
        const { result, repo } = run(
          fixture({
            map: queryMap({ pathParams: ["id"] }),
            tools: toolSrc("{ id: z.string(), page: z.number(), pageSize: z.number() }"),
            controller: queryController('@Param("id") id: string, @Query("page") page?: string, @Query("pageSize") pageSize?: string'),
          }),
        );
        try {
          expectExit(result, { code: 0, contains: "OK", absent: ["QUERY_GHOST_PARAM", "QUERY_SURFACE_UNPARSEABLE"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "R23 ⑧ query 幽灵参数红（反证）：schema 多 status 而 controller 没有 @Query(\"status\") ⇒ exit 1 且点名 QUERY_GHOST_PARAM",
      fn: () => {
        const { result, repo } = run(
          fixture({
            map: queryMap({ pathParams: ["id"] }),
            tools: toolSrc('{ id: z.string(), page: z.number(), status: z.string() }'),
            controller: queryController('@Param("id") id: string, @Query("page") page?: string'),
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["QUERY_GHOST_PARAM", "status"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "R23 ⑨ query 结构红：controller 用 @Query() DTO 而映射表仍 dto:null ⇒ exit 1 且点名 QUERY_DTO_UNMAPPED",
      fn: () => {
        const { result, repo } = run(
          fixture({
            map: queryMap(),
            tools: toolSrc("{ page: z.number() }"),
            controller: queryController("@Query() dto: ThingQueryDto"),
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["QUERY_DTO_UNMAPPED", "ThingQueryDto"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "query localParams 绿：路由开关参数登记 localParams+why 后不算幽灵（employee_list.directory 形态）⇒ exit 0",
      fn: () => {
        const { result, repo } = run(
          fixture({
            map: { $comment: ["fixture"], tools: [{ tool: "do_thing", kind: "query", controller: "apps/admin-api/src/thing.controller.ts", method: "list", dto: "ThingQueryDto", dtoFile: "apps/admin-api/src/thing.dto.ts", localParams: ["directory"], why: "directory 是 MCP 侧路由开关，不进 query" }] },
            tools: toolSrc("{ directory: z.boolean().optional(), page: z.number().int().min(1) }"),
            controller: queryController("@Query() dto: ThingQueryDto"),
            dto: dto("ThingQueryDto", "  @Min(1)\n  page?: number;"),
          }),
        );
        try {
          expectExit(result, { code: 0, contains: "OK", absent: ["QUERY_GHOST_PARAM", "MAP_KIND_INVALID"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "query localParams 缺 why 红（反证）：登记本地参数却不说明 ⇒ exit 1 且点名 MAP_KIND_INVALID",
      fn: () => {
        const { result, repo } = run(
          fixture({
            map: { $comment: ["fixture"], tools: [{ tool: "do_thing", kind: "query", controller: "apps/admin-api/src/thing.controller.ts", method: "list", dto: "ThingQueryDto", dtoFile: "apps/admin-api/src/thing.dto.ts", localParams: ["directory"] }] },
            tools: toolSrc("{ directory: z.boolean().optional(), page: z.number().int().min(1) }"),
            controller: queryController("@Query() dto: ThingQueryDto"),
            dto: dto("ThingQueryDto", "  @Min(1)\n  page?: number;"),
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["MAP_KIND_INVALID", "localParams"] });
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
    /*
     * R23 第三轮复核 P1-B 的四条反证。修前 `kind:"local"` 只判 `why` truthy：
     * 把 `textWithin(4000)` 改 8000 再写 `{"kind":"local","why":"x"}` ⇒ exit 0
     * 「63 个工具全部对齐」。下面每条都必须真的红，且各自证明一条独立判据。
     */
    {
      name: "P1-B 反证①：local why 只有 1 字符 ⇒ exit 1（修前只判 truthy ⇒ exit 0）",
      fn: () => {
        const { result, repo } = run(
          fixture({
            map: { $comment: ["fixture"], tools: [{ tool: "tool_search", kind: "local", why: "x" }] },
            tools: toolSrc("{ content: textWithin(8000) }", "tool_search"),
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["MAP_KIND_INVALID", "why 太短", "24"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "P1-B 反证②：把有后端路由的 send_agent_message 改 local（长 why）⇒ 身份与路由双红",
      fn: () => {
        const { result, repo } = run(
          fixture({
            map: {
              $comment: ["fixture"],
              tools: [{ tool: "send_agent_message", kind: "local", why: LOCAL_WHY }],
            },
            tools: toolSrc(
              "{ sessionId: z.string(), content: textWithin(8000) }",
              "send_agent_message",
            ),
            controller: `import { Controller, Post, Body, Param } from "@nestjs/common";
@Controller("agent")
export class AgentController {
  @Post("sessions/:id/messages")
  postMessage(@Param("id") sessionId: string, @Body() dto: AgentMessageDto) { return dto; }
}
`,
            dto: `import { MaxLength } from "class-validator";
export class AgentMessageDto {
  @MaxLength(4000)
  content: string;
}
`,
          }),
        );
        try {
          expectExit(result, {
            code: 1,
            contains: ["LOCAL_TOOL_NOT_ALLOWLISTED", "LOCAL_HAS_BACKEND_ROUTE", "agent/sessions"],
          });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "P1-B 反证③：local 数量 2 > 冻结上界 1 ⇒ LOCAL_TOOL_CAP（换豁免对象也挡）",
      fn: () => {
        const { result, repo } = run(
          fixture({
            map: {
              $comment: ["fixture"],
              tools: [
                { tool: "tool_search", kind: "local", why: LOCAL_WHY },
                { tool: "tool_search", kind: "local", why: LOCAL_WHY },
              ],
            },
            tools: toolSrc("{ q: z.string() }", "tool_search"),
          }),
        );
        try {
          expectExit(result, { code: 1, contains: ["LOCAL_TOOL_CAP", "冻结上界是 1"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "P1-B 配对数下界控制组：一对可比对正则 + floor regex=1 ⇒ exit 0",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: toolSrc("{ code: z.string().regex(/^[0-9]+$/) }"),
            dto: dto("ThingDto", "  @Matches(/^[0-9]+$/)\n  code: string;"),
          }),
          ["--pair-floor=regex:1"],
        );
        try {
          expectExit(result, { code: 0, contains: "OK", absent: ["PAIR_FLOOR", "REGEX_DRIFT"] });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "P1-B 控制组：allowlisted 的 tool_search + 合规 why + 无对应路由 ⇒ exit 0",
      fn: () => {
        const { result, repo } = run(
          fixture({
            map: { $comment: ["fixture"], tools: [{ tool: "tool_search", kind: "local", why: LOCAL_WHY }] },
            tools: toolSrc("{ q: z.string() }", "tool_search"),
          }),
        );
        try {
          expectExit(result, {
            code: 0,
            contains: "OK",
            absent: ["LOCAL_TOOL_CAP", "LOCAL_TOOL_NOT_ALLOWLISTED", "LOCAL_HAS_BACKEND_ROUTE", "MAP_KIND_INVALID"],
          });
        } finally {
          repo.cleanup();
        }
      },
    },
    {
      name: "P1-B 反证④：schema 侧删掉 `.regex`（DTO @Matches 仍在）⇒ 配对数 0 < 1 红 PAIR_FLOOR",
      fn: () => {
        const { result, repo } = run(
          fixture({
            tools: toolSrc("{ code: z.string() }"),
            dto: dto("ThingDto", "  @Matches(/^[0-9]+$/)\n  code: string;"),
          }),
          ["--pair-floor=regex:1"],
        );
        try {
          expectExit(result, { code: 1, contains: ["PAIR_FLOOR", "regex", "0 < 冻结下界 1"] });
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
  const { findings, stats } = runCheck(args.root, { verbose: args.report, pairFloors: args.pairFloors });
  if (!stats) {
    console.error("\nMCP ↔ admin DTO 对账：**无法开始**");
    for (const f of findings) console.error("  ✘ " + formatFinding(f));
    process.exit(1);
  }
  console.log(
    `扫描：${stats.tools} 个工具（${stats.files} 个源文件）· ${stats.params} 个参数 · ` +
      `${stats.bounded} 个带数值上限 · ${stats.byteBounded} 个带字节上限 · 映射表 ${stats.registered} 条 ` +
      `(${Object.entries(stats.byKind).map(([k, v]) => `${k}=${v}`).join(" ")}) · ` +
      `可比对配对数 min/enum/regex=${stats.pairs.min}/${stats.pairs.enum}/${stats.pairs.regex}`,
  );
  if (findings.length) {
    console.error(`\nMCP ↔ admin DTO 对账 FAILED：${findings.length} 处不一致`);
    for (const f of findings) console.error("  ✘ " + formatFinding(f));
    console.error(
      `\n处置：数值上限/下限必须与后端 DTO 的 @MaxLength/@Max/@ArrayMaxSize/@Min 逐字相等；` +
        `枚举集合（@IsIn/@IsEnum/TS enum）必须与 z.enum 完全相等；` +
        `双方都有正则时 pattern+flags 必须逐字相等；schema 里的参数必须真的被后端接收（noBody 端点不许有非路径参数）。`,
    );
    process.exit(1);
  }
  console.log(
    `MCP ↔ admin DTO 对账 OK：${stats.registered} 个工具的参数存在性、数值上下限、UTF-8 字节上限、嵌套 DTO 一级上限、query 参数、枚举集合与正则全部对齐后端 DTO（计数口径 ${COUNT_UNIT}）。`,
  );
  process.exit(0);
}

if (isMainEntry(import.meta.url)) main();
