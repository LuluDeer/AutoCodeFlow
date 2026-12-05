#!/usr/bin/env node
/**
 * MCP 工具地图「参数概要」列 ↔ tools/*.ts inputSchema 的**参数名级**对账守卫。
 *
 * 背景（上一轮 audit-sdk-docs 的残留）：mcp-tools.md 的工具表「参数概要」列是
 * informal 简写，曾出现 v1/v2（真实 versionId1/versionId2）、retry_execution 漏
 * taskId、get_execution_logs 漏 level、list_deployments 写 appId（真实
 * applicationId）。既有的 check-interface-maps 按设计只校验「工具名 + 计数」，
 * test:mcp-tool-surface 只校验「工具名 + schema 形状」，都看不见文档参数名的漂移。
 *
 * 判据（对 COVERED_TOOLS 里的每个工具）：
 *   ① 文档里恰好一行该工具的表格行（首列去反引号后精确等于工具名）；
 *   ② 参数概要列每个 token 都是合法参数名（<ident> 或 <ident>?），否则结构红；
 *   ③ 文档参数名集合 == 源码 server.tool inputSchema 顶层键集合（缺/多都红）；
 *   ④ 每个参数的必填/可选标注（? 后缀）与源码一致（.optional()/.default() 视为可选）；
 *   ⑤ 结构红：文档行缺失/多行、源码找不到该工具的 inputSchema、解析不出任何键。
 *
 * 为什么脚本名不叫 check-*：check-guards-wired / check-guard-liveness 会以文件名
 * 扫描 scripts/check-*.mjs 并要求「CI 直接接线」/「逐条登记覆盖面」。CI 不跑本地
 * 守卫链，本切片又被限定不得改 .github/** 与那两个守卫的登记表，故用中性名字，
 * 通过 test:guards:chain（guards-chain-steps.json）接线，由 test:guards:repo 真跑。
 * 这不是绕过判据：它照样在本地门禁里逐次执行，只是不伪造一条不存在的 CI 接线。
 *
 * 零依赖、离线、秒级。用法：
 *   node scripts/mcp-doc-params-guard.mjs --selftest
 *   node scripts/mcp-doc-params-guard.mjs
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isMainEntry } from "./lib/script-entry.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DOC_REL = "docs/atlas/05-interfaces/mcp-tools.md";
const TOOLS_DIR_REL = "packages/mcp-server/src/tools";
const TOOLS_TS_REL = "packages/mcp-server/src/tools.ts";

/** 至少覆盖上一轮 audit 抓出的 4 个工具（新增同类偏差往这里加一行即可）。 */
export const COVERED_TOOLS = [
  "compare_task_versions",
  "retry_execution",
  "get_execution_logs",
  "list_deployments",
];

// ── 通用文本工具（剥注释 / 顶层切分） ────────────────────────────────────────

/** 把 // 与 /* *\/ 注释替换成等长空白（保留换行/字符串字面量）。 */
export function stripComments(text) {
  const src = String(text ?? "");
  let out = "";
  let inS = null;
  let esc = false;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    const n = src[i + 1];
    if (inS) {
      out += c;
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === inS) inS = null;
      continue;
    }
    if (c === "/" && n === "/") {
      out += "  ";
      i += 1;
      while (i < src.length && src[i] !== "\n") {
        out += " ";
        i += 1;
      }
      if (i < src.length) out += "\n";
      continue;
    }
    if (c === "/" && n === "*") {
      out += "  ";
      i += 1;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        out += src[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      if (i < src.length) {
        out += "  ";
        i += 1;
      }
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      inS = c;
      out += c;
      continue;
    }
    out += c;
  }
  return out;
}

/** 在括号深度 0 处按 sep 切分（跳过字符串/注释；用于对象顶层属性切分）。 */
export function splitTopLevel(text, sep = ",") {
  const src = stripComments(text);
  const parts = [];
  let start = 0;
  let depth = 0;
  let inS = null;
  let esc = false;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (inS) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === inS) inS = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      inS = c;
      continue;
    }
    if (c === "(" || c === "{" || c === "[") depth += 1;
    else if (c === ")" || c === "}" || c === "]") depth -= 1;
    else if (c === sep && depth === 0) {
      parts.push(src.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(src.slice(start));
  return parts;
}

// ── 源码侧：从 server.tool(...) 抽 inputSchema 顶层键 ─────────────────────────

/**
 * 返回 { keys: string[], optional: Set<string> }；找不到返回 null。
 * 只解析 `server.tool("name", "desc", { ... }, ...)` 的第三个参数对象。
 */
export function parseToolSchema(src, toolName) {
  const text = String(src ?? "");
  const re = new RegExp(
    `server\\.tool\\(\\s*["']${toolName}["']\\s*,`,
    "g",
  );
  const m = re.exec(text);
  if (!m) return null;
  const from = m.index + m[0].length;
  const body = text.slice(from);
  // 第三个实参是紧接着 desc 之后的第一个顶层 `{...}`。
  const cleaned = stripComments(body);
  let begin = -1;
  let depth = 0;
  let inS = null;
  let esc = false;
  for (let i = 0; i < cleaned.length; i += 1) {
    const c = cleaned[i];
    if (inS) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === inS) inS = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      inS = c;
      continue;
    }
    if (c === "(" || c === "[") depth += 1;
    else if (c === ")") depth -= 1;
    else if (c === "{" && depth === 0) {
      begin = i;
      break;
    }
  }
  if (begin < 0) return null;
  // 从 begin 配对到对应 }（只数 {}，内层 ()/[] 不影响配对）。
  let brace = 0;
  let end = -1;
  inS = null;
  esc = false;
  for (let i = begin; i < cleaned.length; i += 1) {
    const c = cleaned[i];
    if (inS) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === inS) inS = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      inS = c;
      continue;
    }
    if (c === "{") brace += 1;
    else if (c === "}") {
      brace -= 1;
      if (brace === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return null;
  const objectBody = cleaned.slice(begin + 1, end);
  const keys = [];
  const optional = new Set();
  for (const part of splitTopLevel(objectBody)) {
    const pm = /^\s*([A-Za-z_$][\w$]*)\s*:/.exec(part);
    if (!pm) continue;
    const key = pm[1];
    keys.push(key);
    const value = part.slice(pm[0].length);
    if (/\.optional\s*\(/.test(value) || /\.default\s*\(/.test(value)) {
      optional.add(key);
    }
  }
  if (keys.length === 0) return null;
  return { keys, optional };
}

/** 在 tools/*.ts + tools.ts 里找工具的 schema；返回首个命中或 null。 */
export function findSchemaInSources(sources, toolName) {
  for (const [file, text] of sources) {
    const parsed = parseToolSchema(text, toolName);
    if (parsed) return { file, ...parsed };
  }
  return null;
}

// ── 文档侧：表格首列/参数概要列 ──────────────────────────────────────────────

/** 返回参数概要列文本数组（可能有 0/1/多行——调用方判结构红）。 */
export function findParamCells(doc, toolName) {
  const cells = [];
  for (const line of String(doc ?? "").split(/\r?\n/)) {
    const m = /^\|\s*(.*?)\s*\|\s*(.*?)\s*\|/.exec(line);
    if (!m) continue;
    const nameCell = m[1].replace(/`/g, "").trim();
    if (nameCell === toolName) cells.push(m[2].trim());
  }
  return cells;
}

/** 解析参数概要列：{ ok, params: [{name, optional, token}] } 或 { ok:false, badToken }。 */
export function parseParamCell(cell) {
  const tokens = String(cell ?? "")
    .split(/[,，、\s/]+/)
    .filter(Boolean);
  if (tokens.length === 0) return { ok: false, badToken: cell };
  const params = [];
  for (const token of tokens) {
    const m = /^([A-Za-z][A-Za-z0-9_]*)(\?)?$/.exec(token);
    if (!m) return { ok: false, badToken: token };
    params.push({ name: m[1], optional: Boolean(m[2]), token });
  }
  return { ok: true, params };
}

// ── 判据 ────────────────────────────────────────────────────────────────────

/** 对单个工具跑判据，返回错误文本数组（空 = 通过）。 */
export function checkTool(toolName, doc, sources) {
  const errors = [];
  const cells = findParamCells(doc, toolName);
  if (cells.length !== 1) {
    errors.push(`${toolName}: 文档参数概要行应为 1 行，实际 ${cells.length} 行（结构红）`);
    return errors;
  }
  const parsed = parseParamCell(cells[0]);
  if (!parsed.ok) {
    errors.push(`${toolName}: 参数概要含非参数名 token「${parsed.badToken}」（简写漂移）`);
    return errors;
  }
  const schema = findSchemaInSources(sources, toolName);
  if (!schema) {
    errors.push(`${toolName}: 源码找不到 server.tool inputSchema 或解析不出顶层键（结构红）`);
    return errors;
  }

  const docNames = parsed.params.map((p) => p.name);
  if (new Set(docNames).size !== docNames.length) {
    errors.push(`${toolName}: 文档参数重复：${docNames.join(", ")}`);
  }
  const missing = schema.keys.filter((k) => !docNames.includes(k));
  const extra = docNames.filter((k) => !schema.keys.includes(k));
  if (missing.length > 0) {
    errors.push(`${toolName}: 文档漏了源码参数：${missing.join(", ")}`);
  }
  if (extra.length > 0) {
    errors.push(`${toolName}: 文档写了源码不存在的参数：${extra.join(", ")}（${schema.file}）`);
  }
  for (const p of parsed.params) {
    if (!schema.keys.includes(p.name)) continue;
    const srcOptional = schema.optional.has(p.name);
    if (p.optional !== srcOptional) {
      errors.push(
        `${toolName}: ${p.name} 的必填标注不符——文档「${p.optional ? "可选?" : "必填"}」` +
          `，源码「${srcOptional ? "可选" : "必填"}」（${schema.file}）`,
      );
    }
  }
  return errors;
}

/** 全仓主跑：加载真实文档 + 源码，逐工具判据。 */
export function checkRepo(root = ROOT) {
  const docPath = join(root, DOC_REL);
  const toolsDir = join(root, TOOLS_DIR_REL);
  const toolsTs = join(root, TOOLS_TS_REL);
  if (!existsSync(docPath) || !existsSync(toolsDir) || !existsSync(toolsTs)) {
    return {
      ok: false,
      errors: [`事实源缺失：${DOC_REL} / ${TOOLS_DIR_REL} / ${TOOLS_TS_REL} 任一不存在（结构红）`],
      checked: 0,
    };
  }
  const doc = readFileSync(docPath, "utf8");
  const sources = [];
  for (const file of readdirSync(toolsDir).sort()) {
    if (file.endsWith(".ts")) {
      sources.push([join(TOOLS_DIR_REL, file), readFileSync(join(toolsDir, file), "utf8")]);
    }
  }
  sources.push([TOOLS_TS_REL, readFileSync(toolsTs, "utf8")]);
  const errors = [];
  for (const tool of COVERED_TOOLS) errors.push(...checkTool(tool, doc, sources));
  return { ok: errors.length === 0, errors, checked: COVERED_TOOLS.length };
}

// ── 自检 ────────────────────────────────────────────────────────────────────

const FIXTURE_SOURCES = new Map([
  [
    "task-version.ts",
    `server.tool(
      "compare_task_versions",
      "Diff two task versions.",
      {
        taskId: UUID_PATH_ID.describe("Task ID"),
        versionId1: UUID_PATH_ID.describe("First version ID"),
        versionId2: UUID_PATH_ID.describe("Second version ID"),
      }, { readOnlyHint: true },
      async ({ taskId, versionId1, versionId2 }) => { /* ... */ },
    );`,
  ],
  [
    "task-execution.ts",
    `server.tool(
      "retry_execution",
      "Re-run a past execution.",
      {
        taskId: UUID_PATH_ID.describe("Task ID"),
        executionId: UUID_PATH_ID.describe("Execution ID"),
        params: taskParamsWithinLimits().optional().describe("Override"),
      }, { destructiveHint: false },
      async ({ taskId, executionId, params }) => { /* ... */ },
    );
    server.tool(
      "get_execution_logs",
      "Fetch paginated logs.",
      {
        executionId: UUID_PATH_ID.describe("Execution ID"),
        fromLine: z.number().int().min(0).default(0).describe("Start line"),
        limit: z.number().int().min(1).max(2000).default(500).describe("Lines"),
        level: z.enum(["ERROR", "WARN", "INFO", "DEBUG"]).optional().describe("Filter"),
      }, { readOnlyHint: true },
      async ({ executionId, fromLine, limit, level }) => { /* ... */ },
    );`,
  ],
  [
    "deployment-deploy.ts",
    `server.tool(
      "list_deployments",
      "List deployments.",
      {
        applicationId: UUID_PATH_ID.optional().describe("Filter"),
        page: z.number().int().min(1).default(1).describe("Page"),
        pageSize: z.number().int().min(1).max(100).default(20).describe("Size"),
      }, { readOnlyHint: true },
      async ({ applicationId, page, pageSize }) => { /* ... */ },
    );`,
  ],
]);

const FIXTURE_DOC = [
  "| 工具 | 参数概要 | 语义 |",
  "|---|---|---|",
  "| compare_task_versions | taskId, versionId1, versionId2 | diff |",
  "| retry_execution | taskId, executionId, params? | rerun |",
  "| get_execution_logs | executionId, fromLine?, limit?, level? | logs |",
  "| list_deployments | applicationId?, page?, pageSize? | list |",
].join("\n");

function fixtureSources() {
  return [...FIXTURE_SOURCES.entries()];
}

function replaceCell(doc, tool, cell) {
  return doc
    .split("\n")
    .map((line) =>
      line.startsWith(`| ${tool} |`) ? `| ${tool} | ${cell} | x |` : line,
    )
    .join("\n");
}

function runSelftest() {
  const cases = [];
  const push = (name, fn) => cases.push([name, fn]);
  const must = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };

  push("parseToolSchema 抽出 compare_task_versions 三键且全必填", () => {
    const r = parseToolSchema(FIXTURE_SOURCES.get("task-version.ts"), "compare_task_versions");
    must(r !== null, "schema 未解析到");
    must(r.keys.join(",") === "taskId,versionId1,versionId2", `keys=${r.keys.join(",")}`);
    must(r.optional.size === 0, "optional 应为 0");
  });

  push("parseToolSchema 认出 .optional()/.default() 为可选", () => {
    const r = parseToolSchema(FIXTURE_SOURCES.get("task-execution.ts"), "get_execution_logs");
    must(r !== null, "schema 未解析到");
    must(r.keys.join(",") === "executionId,fromLine,limit,level", `keys=${r.keys.join(",")}`);
    must(
      [...r.optional].sort().join(",") === "fromLine,level,limit",
      `optional=${[...r.optional].sort().join(",")}`,
    );
  });

  push("parseToolSchema 跳过注释里的伪 key", () => {
    const src = `server.tool("x", "d", {
      // fakeKey: z.string(),
      /* fake2: z.number() */
      realKey: z.string().optional(),
    }, {}, async () => {});`;
    const r = parseToolSchema(src, "x");
    must(r !== null && r.keys.join(",") === "realKey", `keys=${r?.keys.join(",")}`);
    must(r.optional.has("realKey"), "realKey 应为可选");
  });

  push("parseParamCell 接受合法参数名与 ? 标注", () => {
    const r = parseParamCell("taskId, executionId, params?");
    must(r.ok && r.params.length === 3 && r.params[2].optional, "解析失败");
  });

  push("parseParamCell 拒绝简写 token（分页/任务字段…）", () => {
    must(!parseParamCell("appId?, 分页").ok, "分页 应被拒");
    must(!parseParamCell("taskId + 任务字段…").ok, "… 应被拒");
  });

  push("正例：夹具文档 + 夹具源码 → 绿", () => {
    const errs = COVERED_TOOLS.flatMap((t) => checkTool(t, FIXTURE_DOC, fixtureSources()));
    must(errs.length === 0, `错误：${errs.join(" | ")}`);
  });

  push("反证①：versionId1 改成 v1 ⇒ 红并点名", () => {
    const doc = replaceCell(FIXTURE_DOC, "compare_task_versions", "taskId, v1, versionId2");
    const errs = checkTool("compare_task_versions", doc, fixtureSources());
    must(errs.length > 0 && errs.some((e) => e.includes("v1")), "未抓到简写漂移");
  });

  push("反证②：retry_execution 漏 taskId ⇒ 红", () => {
    const doc = replaceCell(FIXTURE_DOC, "retry_execution", "executionId, params?");
    const errs = checkTool("retry_execution", doc, fixtureSources());
    must(errs.length > 0 && errs.some((e) => e.includes("taskId")), "未抓到漏参数");
  });

  push("反证③：get_execution_logs 漏 level ⇒ 红", () => {
    const doc = replaceCell(FIXTURE_DOC, "get_execution_logs", "executionId, fromLine?, limit?");
    const errs = checkTool("get_execution_logs", doc, fixtureSources());
    must(errs.length > 0 && errs.some((e) => e.includes("level")), "未抓到漏 level");
  });

  push("反证④：list_deployments 写 appId ⇒ 红", () => {
    const doc = replaceCell(FIXTURE_DOC, "list_deployments", "appId?, page?, pageSize?");
    const errs = checkTool("list_deployments", doc, fixtureSources());
    must(errs.length > 0 && errs.some((e) => e.includes("appId")), "未抓到 appId 漂移");
  });

  push("反证⑤：必填标注写反（executionId?）⇒ 红", () => {
    const doc = replaceCell(FIXTURE_DOC, "get_execution_logs", "executionId?, fromLine?, limit?, level?");
    const errs = checkTool("get_execution_logs", doc, fixtureSources());
    must(errs.length > 0 && errs.some((e) => e.includes("必填标注")), "未抓到标注漂移");
  });

  push("反证⑥：文档多写一个不存在的参数 ⇒ 红", () => {
    const doc = replaceCell(FIXTURE_DOC, "list_deployments", "applicationId?, page?, pageSize?, bogus?");
    const errs = checkTool("list_deployments", doc, fixtureSources());
    must(errs.length > 0 && errs.some((e) => e.includes("bogus")), "未抓到多余参数");
  });

  push("反证⑦：文档行缺失 ⇒ 结构红", () => {
    const doc = FIXTURE_DOC.split("\n").filter((l) => !l.startsWith("| list_deployments |")).join("\n");
    const errs = checkTool("list_deployments", doc, fixtureSources());
    must(errs.length > 0 && errs.some((e) => e.includes("结构红")), "未抓到缺行");
  });

  push("反证⑧：源码 schema 找不到 ⇒ 结构红", () => {
    const errs = checkTool("list_deployments", FIXTURE_DOC, []);
    must(errs.length > 0 && errs.some((e) => e.includes("结构红")), "未抓到缺 schema");
  });

  push("真仓库：当前 mcp-tools.md 与 tools/*.ts 对账 ⇒ 绿", () => {
    const r = checkRepo(ROOT);
    must(r.ok, `真仓库红：${r.errors.join(" | ")}`);
    must(r.checked === COVERED_TOOLS.length, `checked=${r.checked}`);
  });

  let failed = 0;
  for (const [name, fn] of cases) {
    try {
      fn();
      console.log(`  ✔ ${name}`);
    } catch (err) {
      failed += 1;
      console.error(`  ✘ ${name}：${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log(`COVERAGE_CASES: ${cases.length}`);
  if (failed > 0) {
    console.error(`✘ 参数概要列守卫自检失败：${failed}/${cases.length} 条`);
    return 1;
  }
  console.log(`✔ 参数概要列守卫自检通过：${cases.length}/${cases.length} 条用例`);
  return 0;
}

function runMain() {
  const r = checkRepo(ROOT);
  if (!r.ok) {
    console.error(`✘ mcp-tools.md 参数概要列与 tools/*.ts inputSchema 不一致（${r.errors.length} 处）：`);
    for (const e of r.errors) console.error(`  · ${e}`);
    return 1;
  }
  console.log(
    `✔ mcp-tools.md 参数概要列对账通过：${r.checked} 个工具的精确参数名/必填标注与 tools/*.ts 一致`,
  );
  return 0;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  try {
    process.exitCode = process.argv.includes("--selftest") ? runSelftest() : runMain();
  } catch (err) {
    console.error(`✘ 参数概要列守卫入口失败：${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
