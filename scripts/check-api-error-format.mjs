#!/usr/bin/env node
/**
 * R178 · `check-api-error-format` —— **文档里的「错误响应字段」必须和代码里的真实字段一致**。
 *
 * ## 为什么需要这条（这不是假想风险，是本轮实测抓到的真事）
 *
 * `docs/api-reference.md` 的「错误响应格式」示例**漏了 `errorCode` 与 `params` 两个字段**，
 * 而这两个字段正是**整套错误本地化的入口**：
 * 客户端按 `errorCode` 查自己的文案表、按 `params` 插值，查不到才回落 `message`（恒为中文）。
 * ⇒ **照旧示例实现的第三方，等于「错误本地化不存在」**：英文界面会直接显示中文。
 * 这个偏差存在了很久没人发现 —— 因为**「错误响应格式」那段是纯散文，没有任何判据守着**
 * （`gen-api-reference-appendix --check` 只管 REST 端点附录，不管这段）。
 *
 * 同一轮里我自己也踩了一次：改文档时把 `code` 误写成 `statusCode`（真实字段是 `code`）
 * ⇒ **靠人眼核对文档与代码，两边都会漂**。所以要有机器判据。
 *
 * ## 判据
 * ①（**正向**）过滤器 `response.status(...).json({ ... })` 里的**每一个键**，
 *    都必须出现在 `docs/api-reference.md` 的「错误响应格式」代码块里；
 * ②（**反向**）文档代码块里的**每一个键**，都必须是过滤器真实产出的键 ——
 *    文档**多写**一个不存在的字段，比少写更糟（客户端会去读一个永远是 `undefined` 的字段）；
 * ③（**结构**）两侧都要能解析出**非空**键集合 —— 解析出空集时判**结构红**
 *    （不是判「一致」：那会让「正则失效」伪装成「零差异全绿」）。
 * ④（**status 对账**）文档里**显式声明**了 status 的错误码
 *    （第 2 列是 3 位状态码的表格行；以及 `### …= 503（…）` 节级声明 + 正文里的
 *    `…（**500**）` 例外），必须与 `apps/admin-api/src/common/errors/catalog/*.ts`
 *    的 `status` 字段相等。文档**没声明**的码不校验：宁可漏报不可误红。
 * ⑤（**登记表全覆盖**）`scripts/error-status-registry.json` 是 440 码 status 的
 *    **棘轮快照**（单一事实源快照）。码表里**每一个**码的 status 都必须与登记表
 *    逐码一致 —— 漏一码 / 多一码 / status 漂移，任一都红。这把 ④ 的 22/440（5%）
 *    覆盖扩到 440/440（100%）。登记表**不是自动跟随**：任何 status 变更都必须人工
 *    同步登记表，并在 `changes` 里记理由，`--gen-registry` 只重生快照、diff 必须人审
 *    （与 size baseline 同款棘轮）。
 *
 * ⚠️ 只锚**字段名**，不锚示例值的具体内容（值本来就可以随便举例）。
 * ⚠️ status **不**用命名前缀推导：实测 `_NOT_FOUND` 有 11 个反例
 *    （`PINNED_EXECUTOR_NOT_FOUND`=500、`EXECUTOR_APP_NAME_NOT_FOUND`=503…），
 *    `_NOT_CONFIGURED` 也有 2 个（`OIDC_NOT_CONFIGURED`=409、
 *    `NOTIFICATION_ALERT_WEBHOOK_NOT_CONFIGURED`=503）—— 前缀规则会**误红**，
 *    故只认文档里写死的 status 声明，不做「语义合理性」推断。
 *
 * ## 用法
 *   node scripts/check-api-error-format.mjs              # 判据（门禁用）
 *   node scripts/check-api-error-format.mjs --selftest   # 验证判据本身有齿
 *   node scripts/check-api-error-format.mjs --root <dir> # 指定仓库根（自检夹具用）
 *   node scripts/check-api-error-format.mjs --gen-registry # 从码表重生登记表快照（保留 changes，diff 需人审）
 */
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { expectExit, makeFixtureRepo, reportCases, runGuard } from "./lib/guard-selftest.mjs";
import { readCatalog, parseCatalog, countDeclaredEntries } from "./lib/error-catalog.mjs";
import { isMainEntry } from "./lib/script-entry.mjs";

/** 本脚本自身的绝对路径 —— 黑盒 selftest 用 runGuard(SELF, ...) 起真子进程。 */
const SELF = fileURLToPath(import.meta.url);
const HERE = dirname(SELF);

export const FILTER_REL = "apps/admin-api/src/common/filters/http-exception.filter.ts";
export const DOC_REL = "docs/api-reference.md";

/** 后端码表分片目录（status 的真值源，与 gen/check-error-i18n 同一路径）。 */
export const CATALOG_DIR = "apps/admin-api/src/common/errors/catalog";

/** 440 码 status 的棘轮登记表快照（单一事实源快照，人工同步 + changes 记理由）。 */
export const REGISTRY_REL = "scripts/error-status-registry.json";
export const REGISTRY_SCHEMA = "error-status-registry/v1";

/** main 打印的覆盖计数；末条 selftest 钉住它 == 用例数，防「改用例不改 banner」。 */
export const COVERAGE_CASES = 17;

/** 文档里「错误响应格式」小节的标题锚点（改标题会让判据结构红——这是有意的）。 */
export const DOC_HEADING = "**错误响应格式：**";

/**
 * 从过滤器源码里抽 `response.status(...).json({ … })` 的**顶层键**。
 *
 * 只取顶层（`{` 深度为 1 的键），因为嵌套对象（`params` 的内容）不属于「响应格式」。
 * 解析不出 ⇒ 返回 `null`（由调用方判结构红）。
 */
export function parseFilterKeys(src) {
  const text = String(src ?? "");
  const m = /response\.status\([^)]*\)\.json\(\s*\{/.exec(text);
  if (!m) return null;
  let i = m.index + m[0].length; // 指向 `{` 之后
  let depth = 1;
  const keys = [];
  let lineStart = i;
  for (; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "{" || ch === "(" || ch === "[") depth += 1;
    else if (ch === "}" || ch === ")" || ch === "]") {
      depth -= 1;
      if (depth === 0) break;
    } else if (ch === "\n") {
      lineStart = i + 1;
    } else if (depth === 1) {
      // 顶层键：行首（允许空白）紧跟 `ident:`，或 `ident,`（简写）
      const rest = text.slice(lineStart);
      const km = /^\s*([A-Za-z_$][\w$]*)\s*[,:]/.exec(rest);
      if (km && lineStart >= m.index && !keys.includes(km[1])) {
        // 同一行只取一次：把 lineStart 推到该行末尾
        keys.push(km[1]);
        const nl = text.indexOf("\n", lineStart);
        lineStart = nl === -1 ? text.length : nl + 1;
      }
    }
  }
  return keys;
}

/**
 * 从文档「错误响应格式」小节的 JSON 代码块里抽**顶层键**。
 * 解析不出 ⇒ 返回 `null`（结构红）。
 */
export function parseDocKeys(md) {
  const text = String(md ?? "");
  const at = text.indexOf(DOC_HEADING);
  if (at < 0) return null;
  const fence = text.indexOf("```json", at);
  if (fence < 0) return null;
  const end = text.indexOf("```", fence + 7);
  if (end < 0) return null;
  const body = text.slice(fence + 7, end);
  const obj = /\/\*[\s\S]*?\*\//.test(body) ? null : body; // 代码块里有注释 ⇒ 不是纯 JSON
  const keys = [];
  // 顶层键 = 缩进恰为 2 空格的 `"key":`
  for (const line of (obj ?? body).split("\n")) {
    const m = /^ {2}"([A-Za-z_$][\w$]*)"\s*:/.exec(line);
    if (m && !keys.includes(m[1])) keys.push(m[1]);
  }
  return keys.length > 0 ? keys : null;
}

/**
 * 从文档里抽**显式写死的** `错误码 → status` 声明，返回 `Map<code, status>`。
 * 解析不出任何声明 ⇒ 返回 `null`（由调用方判结构红，不静默变成「零差异全绿」）。
 *
 * 两种已落地的声明形态（都不靠命名前缀猜）：
 *   ① 表格行 `| \`PROJECT_NOT_FOUND\` | 404 | … |` —— 第 2 列就是 3 位 status；
 *   ② 节级声明 `### 「暂时没有可用执行器」= 503（…）` —— 该节下方 code 表的**全部码**
 *      取该 status，正文里的 `` `CODE`（**500**） `` 是显式例外，覆盖节级值。
 *      （表首列可能一行写两个码，如 `NO_AVAILABLE_EXECUTOR` / `EXECUTOR_OFFLINE`。）
 *
 * ⚠️ 只认这两种**文档明确断言**的形态：全仓 440 个码里只有这些有文档真值，
 * 其余码不校验。宁可漏报，也不能靠前缀规则误红。
 */
export function parseDocStatuses(md) {
  const text = String(md ?? "");
  const out = new Map();

  // ① 结构化表格行：首列回引号包住的大写码，第二列是 3 位数字。
  const rowRe = /^\|\s*`([A-Z][A-Z0-9_]*)`\s*\|\s*(\d{3})\s*\|/gm;
  for (const m of text.matchAll(rowRe)) out.set(m[1], Number(m[2]));

  // ② 节级 `= NNN` 声明 + 紧随的码表 + 正文例外。
  const headingRe = /^#{3,4}[^\n]*?=\s*(\d{3})\b[^\n]*$/gm;
  for (const h of text.matchAll(headingRe)) {
    const tail = text.slice(h.index + h[0].length);
    const nextAt = tail.search(/\n#{2,4}\s|<!--/);
    const section = nextAt < 0 ? tail : tail.slice(0, nextAt);
    const status = Number(h[1]);
    for (const line of section.split("\n")) {
      if (!/^\|/.test(line)) continue;
      const firstCell = line.split("|")[1] ?? "";
      for (const cm of firstCell.matchAll(/`([A-Z][A-Z0-9_]*)`/g)) {
        out.set(cm[1], status);
      }
    }
    // 显式例外：`CODE`（**500**）—— 必须是 bold 数字，避免误吃普通描述。
    for (const em of section.matchAll(/`([A-Z][A-Z0-9_]*)`（\*\*(\d{3})\*\*/g)) {
      out.set(em[1], Number(em[2]));
    }
  }
  return out.size > 0 ? out : null;
}

// ── 登记表（棘轮快照）────────────────────────────────────────────────────────
/**
 * 按分片读取码表，返回 `Map<分片名, Array<{code,status}>>`（码名排序）。
 *
 * 与 `readCatalog` 共用 `parseCatalog` 口径，并做同样的「解析数 == 声明数」交叉校验：
 * 少解析一条即抛错，绝不静默生成一份残缺登记表（残缺快照会让全覆盖判据假绿）。
 */
export function readCatalogByFragment(root) {
  const dir = join(root, CATALOG_DIR);
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"))
    .sort();
  if (files.length === 0) {
    throw new Error(`分片目录 ${CATALOG_DIR} 下没有 .ts 文件——码表分片丢失`);
  }
  const out = new Map();
  const seen = new Set();
  for (const f of files) {
    const src = readFileSync(join(dir, f), "utf8");
    const parsed = parseCatalog(src);
    if (parsed.size !== countDeclaredEntries(src)) {
      throw new Error(`${f} 解析出 ${parsed.size} 条但源码声明 ${countDeclaredEntries(src)} 条——解析口径失配`);
    }
    const codes = [];
    for (const [code, def] of parsed) {
      if (seen.has(code)) throw new Error(`码 ${code} 在多个分片重复定义（${f}）`);
      seen.add(code);
      codes.push({ code, status: def.status });
    }
    codes.sort((a, b) => a.code.localeCompare(b.code));
    out.set(f.replace(/\.ts$/, ""), codes);
  }
  return out;
}

/**
 * 读取并校验登记表，返回扁平 `Map<code, status>`。任何结构问题都**抛错**（由调用方
 * 判结构红），不静默降级成「零差异全绿」——这是 size-baseline 棘轮的命门。
 */
export function loadRegistry(root) {
  const p = join(root, REGISTRY_REL);
  if (!existsSync(p)) {
    throw new Error(`读不到登记表 ${REGISTRY_REL} —— 文件被删/改名；全覆盖判据瞎了`);
  }
  let json;
  try {
    json = JSON.parse(readFileSync(p, "utf8"));
  } catch (e) {
    throw new Error(`登记表 ${REGISTRY_REL} 不是合法 JSON：${e && e.message}`);
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new Error(`登记表 ${REGISTRY_REL} 顶层不是对象`);
  }
  if (json.schema !== REGISTRY_SCHEMA) {
    throw new Error(`登记表 schema=${JSON.stringify(json.schema)}，应为 ${REGISTRY_SCHEMA}——格式已变`);
  }
  if (!json.fragments || typeof json.fragments !== "object" || Array.isArray(json.fragments)) {
    throw new Error(`登记表 ${REGISTRY_REL} 缺 fragments 对象`);
  }
  const map = new Map();
  let fragCount = 0;
  for (const [frag, node] of Object.entries(json.fragments)) {
    if (!node || !Array.isArray(node.codes)) {
      throw new Error(`登记表分片 ${frag} 缺 codes 数组`);
    }
    fragCount += 1;
    for (const item of node.codes) {
      const code = item && item.code;
      const status = item && item.status;
      if (
        typeof code !== "string" ||
        !/^[A-Z][A-Z0-9_]*$/.test(code) ||
        !Number.isInteger(status) ||
        status < 100 ||
        status > 599
      ) {
        throw new Error(`登记表分片 ${frag} 有非法条目：${JSON.stringify(item)}（需 {code, 三位 status}）`);
      }
      if (map.has(code)) throw new Error(`登记表重复码 ${code}（分片 ${frag}）——合并会静默覆盖`);
      map.set(code, status);
    }
  }
  if (map.size === 0) throw new Error(`登记表 ${REGISTRY_REL} 解析出 0 条——结构红`);
  const changes = json.changes ?? [];
  if (!Array.isArray(changes)) throw new Error(`登记表 changes 不是数组`);
  for (const c of changes) {
    if (
      !c ||
      typeof c.code !== "string" ||
      !Number.isInteger(c.from) ||
      !Number.isInteger(c.to) ||
      typeof c.reason !== "string" ||
      c.reason.trim() === ""
    ) {
      throw new Error(
        `登记表 changes 条目缺字段或理由为空（需 {code,from,to,reason}）：${JSON.stringify(c)}`,
      );
    }
  }
  return { map, count: map.size, fragCount, changes };
}

/**
 * 从码表逐码对账登记表（全覆盖 440/440）。漂移即红，并提示「同步登记表 + changes 记理由」。
 */
export function checkRegistry(root, catalog) {
  const problems = [];
  const structure = [];
  let registry;
  try {
    registry = loadRegistry(root);
  } catch (e) {
    structure.push(`登记表 ${REGISTRY_REL} 不可信：${e && e.message}`);
    return { problems, structure };
  }
  for (const [code, def] of catalog) {
    const reg = registry.map.get(code);
    if (reg === undefined) {
      problems.push(
        `${REGISTRY_REL} 登记表缺码 \`${code}\`（码表 status=${def.status}）—— 新增码必须登记：` +
          `同步登记表并在 changes 记理由（node scripts/check-api-error-format.mjs --gen-registry）。`,
      );
    } else if (reg !== def.status) {
      problems.push(
        `${REGISTRY_REL} 与码表 status 漂移：\`${code}\` 登记表=${reg}、码表=${def.status} —— ` +
          `确认真值后同步登记表，并在 changes 记 {code,from,to,reason} 理由` +
          `（--gen-registry 可重生快照，但 diff 必须人审；登记表是棘轮，不自动跟随）。`,
      );
    }
  }
  for (const [code, status] of registry.map) {
    if (!catalog.has(code)) {
      problems.push(
        `${REGISTRY_REL} 登记表多码 \`${code}\`（status=${status}）—— 码表里已无此码，删除登记条目（或恢复码表定义）。`,
      );
    }
  }
  return { problems, structure, registryCount: registry.count, fragCount: registry.fragCount };
}

/** 从码表重生登记表快照（保留已有 changes），供人工棘轮更新。 */
export function generateRegistry(root) {
  const byFrag = readCatalogByFragment(root);
  let changes = [];
  const p = join(root, REGISTRY_REL);
  if (existsSync(p)) {
    try {
      const prev = JSON.parse(readFileSync(p, "utf8"));
      if (Array.isArray(prev?.changes)) changes = prev.changes;
    } catch {
      // 旧文件坏掉就丢弃 changes 重生；守卫随后会要求补齐理由。
    }
  }
  const fragments = {};
  let count = 0;
  for (const [frag, codes] of byFrag) {
    fragments[frag] = { codes: codes.map(({ code, status }) => ({ code, status })) };
    count += codes.length;
  }
  const registry = {
    schema: REGISTRY_SCHEMA,
    title: "后端错误码 status 登记表（棘轮快照）",
    source: `${CATALOG_DIR}/*.ts`,
    notice: [
      "本文件是后端码表 status 的单一事实源快照，由 scripts/check-api-error-format.mjs 判据⑤逐码对账（440/440 全覆盖）。",
      "它是棘轮、不是自动跟随：任何 status 变更都必须人工同步这里并在 changes 记理由，否则 check:api-error-format 红。",
      "重生快照：node scripts/check-api-error-format.mjs --gen-registry（保留 changes）；diff 必须人审。",
    ],
    changes,
    fragments,
  };
  writeFileSync(p, JSON.stringify(registry, null, 2) + "\n", "utf8");
  return { count, fragCount: byFrag.size };
}

export function check({ root }) {
  const problems = [];
  const structure = [];

  const filterPath = join(root, FILTER_REL);
  const docPath = join(root, DOC_REL);
  if (!existsSync(filterPath)) {
    structure.push(`读不到过滤器 ${FILTER_REL} —— 路径变了或文件被移走，判据瞎了。`);
    return { problems, structure };
  }
  if (!existsSync(docPath)) {
    structure.push(`读不到 ${DOC_REL} —— 文档被移走，判据瞎了。`);
    return { problems, structure };
  }

  const docText = readFileSync(docPath, "utf8");
  const codeKeys = parseFilterKeys(readFileSync(filterPath, "utf8"));
  const docKeys = parseDocKeys(docText);

  if (!codeKeys || codeKeys.length === 0) {
    structure.push(
      `从 ${FILTER_REL} 解析出 0 个响应字段 —— 正则失效了（不是响应体变空了）。` +
        `此处必须判**结构红**：否则「文档漏字段」会伪装成「零差异全绿」。`,
    );
    return { problems, structure };
  }
  if (!docKeys || docKeys.length === 0) {
    structure.push(
      `从 ${DOC_REL} 的「错误响应格式」小节解析出 0 个字段 —— ` +
        `标题被改 / 代码块被删 / 缩进变了。判结构红（不是判「一致」）。`,
    );
    return { problems, structure };
  }

  for (const k of codeKeys) {
    if (!docKeys.includes(k)) {
      problems.push(
        `${DOC_REL} 的「错误响应格式」示例**缺字段 \`${k}\`** —— 而过滤器真的会产出它。` +
          `客户端照文档实现就会漏读它；若缺的是 \`errorCode\`/\`params\`，等于**整套错误本地化不存在**。`,
      );
    }
  }
  for (const k of docKeys) {
    if (!codeKeys.includes(k)) {
      problems.push(
        `${DOC_REL} 的「错误响应格式」示例里有 \`${k}\`，但过滤器**不产出这个字段** —— ` +
          `文档多写一个不存在的字段比少写更糟：客户端会去读一个永远是 undefined 的字段。`,
      );
    }
  }

  // ④ status 对账：只核对文档**显式声明**的码，不用命名前缀猜其余 400+ 个码。
  const docStatuses = parseDocStatuses(docText);
  if (!docStatuses) {
    structure.push(
      `从 ${DOC_REL} 解析出 0 条 status 声明 —— ` +
        `结构化表格（\`| \`CODE\` | 404 | …|\`）或节级 \`= NNN\` 声明被删/改形。` +
        `判结构红（不是判「一致」：否则 status 判据会静默失效全绿）。`,
    );
    return { problems, structure, codeKeys, docKeys };
  }
  let catalog;
  try {
    catalog = readCatalog(root, CATALOG_DIR);
  } catch (e) {
    structure.push(
      `读不到后端码表 ${CATALOG_DIR}/*.ts：${e && e.message} —— status 的真值源缺失，判据瞎了。`,
    );
    return { problems, structure, codeKeys, docKeys };
  }
  for (const [code, docStatus] of docStatuses) {
    const def = catalog.get(code);
    if (!def) {
      problems.push(
        `${DOC_REL} 声明 \`${code}\` status=${docStatus}，但 ${CATALOG_DIR} 码表里没有这个码 —— ` +
          `文档在说一个不存在的错误码；改文档声明或补码表定义，不要两边各留一半。`,
      );
      continue;
    }
    if (def.status !== docStatus) {
      problems.push(
        `${DOC_REL} 声明 \`${code}\` status=${docStatus}，但 ${CATALOG_DIR} 码表是 status=${def.status} —— ` +
          `文档与码表 status 漂移：码表是 status 真值源，确认真值后同步文档（配置类错误应是 500 而非 503）。`,
      );
    }
  }

  // ⑤ 登记表逐码全覆盖对账（440/440）：码表每个码的 status 必须与登记表一致。
  const reg = checkRegistry(root, catalog);
  structure.push(...reg.structure);
  problems.push(...reg.problems);

  return {
    problems,
    structure,
    codeKeys,
    docKeys,
    statusCount: docStatuses.size,
    registryCount: reg.registryCount,
    catalogCount: catalog.size,
  };
}

// ── selftest ────────────────────────────────────────────────────────────────
/**
 * R-黑盒化：本守卫的 selftest 此前**全部进程内直调** `check()` / `parse*Keys()`，
 * main 的退出码、`--root` 解析、以及结构红 / problems 红两条 `process.exit(1)`
 * 分支一条都没覆盖 —— 把任一 `process.exit(1)` 改成 `process.exit(0)`，CLI 照样
 * 打印 ✘ 却 EXIT 0、CI 转绿，而旧 selftest 仍 6/6 全绿（与
 * `check-categories-single-source` 同款假绿缺口）。现在每条用例都起**真子进程**
 * 跑本脚本 CLI：`runGuard(SELF, { args: ["--root", dir] })` + `expectExit`，
 * 「退出码 0/1 + stdout/stderr 文本」本身成为断言面。
 *
 * ⚠️ 本守卫 main 的 `--root` 是**空格分离形态**（`argv.indexOf("--root")` +
 * `argv[rootIdx+1]`），不是 `--root=<dir>`，夹具一律用 `args: ["--root", dir]`。
 *
 * 六个旧场景仍逐条对应（一致 / 文档缺字段 / 文档多字段 / 标题漂移结构红 /
 * 过滤器正则失效结构红 / 嵌套对象不算顶层键），另加五条 status 对账反证：
 * ⑦ 码表 status 改坏 500→503（前轮真事故的复发形态）⇒ 红；
 * ⑧ 文档 status 声明改坏 ⇒ 红；⑨ 文档声明了码表里不存在的码 ⇒ 红；
 * ⑩ 码表分片丢失 ⇒ 结构红（判据瞎了不能绿）；⑪ 覆盖计数钉住用例数。
 * 登记表全覆盖（判据⑤）另加五条：⑫ 文档未声明的码 status 改坏 ⇒ 红（证明 440
 * 全覆盖不靠文档声明）；⑬ 同步登记表 + changes 理由 ⇒ 绿；⑭ 登记表缺码 ⇒ 红；
 * ⑮ 登记表多码 ⇒ 红；⑯ changes 理由为空 ⇒ 结构红；⑰ 登记表文件被删 ⇒ 结构红
 * （不能靠删快照绕过棘轮）。
 */
function selftest() {
  const cases = [];
  const push = (name, fn) => cases.push({ name, fn });

  /** 起一个真子进程跑本脚本 CLI，断言退出码 + stdout/stderr 观测文本。 */
  const subprocess = (name, files, expectations) => {
    push(name, () => {
      const all = { ...BASE_FILES, ...files };
      for (const [rel, content] of Object.entries(all)) {
        if (content === null || content === undefined) delete all[rel]; // 显式删夹具文件
      }
      const repo = makeFixtureRepo(all, { prefix: "api-error-format-selftest-" });
      try {
        expectExit(runGuard(SELF, { args: ["--root", repo.dir] }), {
          ...expectations,
          label: name,
        });
      } finally {
        repo.cleanup();
      }
    });
  };

  const FILTER_OK = `response.status(status).json({
      code: status,
      errorCode,
      message,
      params,
      data: errors,
      timestamp: new Date().toISOString(),
      path: request.url,
    });`;
  const FIELD_DOC = `${DOC_HEADING}

\`\`\`json
{
  "code": 400,
  "errorCode": "X",
  "message": "m",
  "params": null,
  "data": [],
  "timestamp": "t",
  "path": "/p"
}
\`\`\`
`;

  // 文档 status 声明：覆盖「表格行」与「节级 = NNN + 正文例外」两种已落地形态。
  const STATUS_DOC = `
## 常见错误码

| \`errorCode\` | HTTP 状态 | 说明 |
|---|---|---|
| \`PROJECT_NOT_FOUND\` | 404 | 项目 id 不存在 |
| \`EXECUTOR_PACKAGE_PUSH_URL_NOT_CONFIGURED\` | 500 | 执行器包推送 URL 未配置 |
| \`EXECUTOR_PACKAGE_PUSH_URL_INVALID\` | 500 | 执行器包推送 URL 非法 |

### 「暂时没有可用执行器」= 503（R178 口径统一）

| \`errorCode\` | 语义 | 产生点 |
|---|---|---|
| \`NO_DISPATCHABLE_EXECUTOR\` | 所有候选执行器都离线或达到容量上限 | \`executor.service.ts\` |

**唯一的例外**：\`PINNED_EXECUTOR_NOT_FOUND\`（**500**）—— 永久性的。
`;
  const DOC_OK = FIELD_DOC + STATUS_DOC;

  /** 与真码表同形的最小分片（parseCatalog 认这个缩进/引号/字段顺序）。 */
  const catalogFixture = (entries) =>
    `import type { ErrorCodeDef } from "../error-code-def";\n\nexport const CODES = {\n` +
    entries
      .map(
        ({ code, status }) =>
          `  ${code}: {\n    status: ${status},\n    zh: "文案 ${code}",\n    en: 'Text ${code}',\n  },`,
      )
      .join("\n") +
    `\n};\n`;
  const CATALOG_PATH = `${CATALOG_DIR}/common.ts`;
  const STATUS_CODES = [
    { code: "PROJECT_NOT_FOUND", status: 404 },
    { code: "EXECUTOR_PACKAGE_PUSH_URL_NOT_CONFIGURED", status: 500 },
    { code: "EXECUTOR_PACKAGE_PUSH_URL_INVALID", status: 500 },
    { code: "NO_DISPATCHABLE_EXECUTOR", status: 503 },
    { code: "PINNED_EXECUTOR_NOT_FOUND", status: 500 },
    // 文档未声明的码：证明判据⑤的全覆盖不依赖文档 status 声明（22/440 的盲区）。
    { code: "UNDECLARED_BOOKKEEPING_CODE", status: 418 },
  ];
  /** 登记表夹具：codes 与当前码表逐码一致；makeFixtureRepo 会把对象写成 JSON。 */
  const registryFixture = (codes) => ({
    schema: REGISTRY_SCHEMA,
    title: "selftest fixture",
    source: `${CATALOG_DIR}/*.ts`,
    changes: [],
    fragments: { common: { codes } },
  });
  const REGISTRY_CODES = STATUS_CODES.map(({ code, status }) => ({ code, status }));
  const BASE_FILES = {
    [FILTER_REL]: FILTER_OK,
    [DOC_REL]: DOC_OK,
    [CATALOG_PATH]: catalogFixture(STATUS_CODES),
    [REGISTRY_REL]: registryFixture(REGISTRY_CODES),
  };

  // 与旧版逐条对应的四个变异夹具（判据语义不变，只改成写进临时仓库树）。
  const docMissing = DOC_OK.replace('  "errorCode": "X",\n', "");
  const docExtra = DOC_OK.replace('  "path": "/p"', '  "path": "/p",\n  "traceId": "bogus"');
  const docRenamed = DOC_OK.replace(DOC_HEADING, "**错误响应：**");
  const filterNoJson = "export const x = 1;";
  const filterNested = FILTER_OK.replace("params,", "params: { inner: 1 },");

  // status 反证夹具：改坏码表（前轮 PUSH_URL 配置错误 500→503 的复发形态）、
  // 改坏文档声明、文档声明码表里没有的码、以及码表分片整目录丢失。
  const catalogConfigWrong = catalogFixture(
    STATUS_CODES.map((e) =>
      e.code === "EXECUTOR_PACKAGE_PUSH_URL_NOT_CONFIGURED" ? { ...e, status: 503 } : e,
    ),
  );
  const docStatusFlipped = DOC_OK.replace(
    "| `PROJECT_NOT_FOUND` | 404 |",
    "| `PROJECT_NOT_FOUND` | 400 |",
  );
  const docCodeUnknown = DOC_OK.replace(
    "| `EXECUTOR_PACKAGE_PUSH_URL_INVALID` | 500 |",
    "| `EXECUTOR_PACKAGE_PUSH_URL_INVALID_TYPO` | 500 |",
  );

  // 登记表反证夹具：改坏「文档未声明」码的 status（证明 440 全覆盖不靠文档声明）、
  // 同步登记表 + changes 理由（应转绿）、登记表缺码 / 多码、changes 理由为空（结构红）。
  const catalogUndeclaredWrong = catalogFixture(
    STATUS_CODES.map((e) =>
      e.code === "UNDECLARED_BOOKKEEPING_CODE" ? { ...e, status: 409 } : e,
    ),
  );
  const syncedCodes = REGISTRY_CODES.map((e) =>
    e.code === "UNDECLARED_BOOKKEEPING_CODE" ? { ...e, status: 409 } : e,
  );
  const registrySynced = registryFixture(syncedCodes);
  registrySynced.changes = [
    {
      code: "UNDECLARED_BOOKKEEPING_CODE",
      from: 418,
      to: 409,
      reason: "selftest 反证：演示同步登记表 + 记理由后转绿",
    },
  ];
  const registryMissingCode = registryFixture(
    REGISTRY_CODES.filter((e) => e.code !== "UNDECLARED_BOOKKEEPING_CODE"),
  );
  const registryExtraCode = registryFixture([
    ...REGISTRY_CODES,
    { code: "GHOST_REMOVED_CODE", status: 200 },
  ]);
  const registryNoReason = registryFixture(REGISTRY_CODES);
  registryNoReason.changes = [
    { code: "UNDECLARED_BOOKKEEPING_CODE", from: 418, to: 409, reason: "   " },
  ];

  subprocess(
    "① 两侧一致（字段 + status）⇒ CLI exit 0 + ✔（正例控制组，无假红）",
    {},
    {
      code: 0,
      contains: ["✔ API 错误响应格式", `COVERAGE_CASES: ${COVERAGE_CASES}`],
      absent: ["✖ API 错误响应格式"],
    },
  );
  subprocess(
    "② 文档缺 errorCode ⇒ CLI exit 1 + 报「缺字段 errorCode」（problems 红分支）",
    { [DOC_REL]: docMissing },
    {
      code: 1,
      contains: ["✖ API 错误响应格式与文档不一致", '缺字段 `errorCode`'],
      absent: ["✔ API 错误响应格式"],
    },
  );
  subprocess(
    "③ 文档多写 traceId ⇒ CLI exit 1 + 报「不产出这个字段」（problems 红分支）",
    { [DOC_REL]: docExtra },
    {
      code: 1,
      contains: ["✖ API 错误响应格式与文档不一致", "traceId", "不产出这个字段"],
      absent: ["✔ API 错误响应格式"],
    },
  );
  subprocess(
    "④ 标题被改 ⇒ CLI exit 1 + 报解析出 0 个字段（结构红分支）",
    { [DOC_REL]: docRenamed },
    {
      code: 1,
      contains: ["✖ API 错误响应格式守卫结构错误", "解析出 0 个字段"],
      absent: ["✔ API 错误响应格式"],
    },
  );
  subprocess(
    "⑤ 过滤器无 response.status(...).json ⇒ CLI exit 1 + 报解析出 0 个响应字段（结构红分支）",
    { [FILTER_REL]: filterNoJson },
    {
      code: 1,
      contains: ["✖ API 错误响应格式守卫结构错误", "解析出 0 个响应字段"],
      absent: ["✔ API 错误响应格式"],
    },
  );
  subprocess(
    "⑥ 嵌套对象不算顶层键 ⇒ CLI exit 0 + ✔（inner 未混入字段表）",
    { [FILTER_REL]: filterNested },
    {
      code: 0,
      contains: ["✔ API 错误响应格式"],
      absent: ["✖ API 错误响应格式", "inner"],
    },
  );
  subprocess(
    "⑦ 码表把 PUSH_URL 配置错误改回 503 ⇒ CLI exit 1 + 报 status 漂移（反证：当前 500 是绿的）",
    { [CATALOG_PATH]: catalogConfigWrong },
    {
      code: 1,
      contains: [
        "✖ API 错误响应格式与文档不一致",
        "EXECUTOR_PACKAGE_PUSH_URL_NOT_CONFIGURED",
        "status=500",
        "status=503",
      ],
      absent: ["✔ API 错误响应格式"],
    },
  );
  subprocess(
    "⑧ 文档 status 声明 404→400 ⇒ CLI exit 1 + 报 status 漂移（反证：当前 404 是绿的）",
    { [DOC_REL]: docStatusFlipped },
    {
      code: 1,
      contains: ["✖ API 错误响应格式与文档不一致", "PROJECT_NOT_FOUND", "status=400", "status=404"],
      absent: ["✔ API 错误响应格式"],
    },
  );
  subprocess(
    "⑨ 文档声明码表里不存在的码 ⇒ CLI exit 1 + 报「码表里没有这个码」",
    { [DOC_REL]: docCodeUnknown },
    {
      code: 1,
      contains: ["✖ API 错误响应格式与文档不一致", "INVALID_TYPO", "码表里没有这个码"],
      absent: ["✔ API 错误响应格式"],
    },
  );
  subprocess(
    "⑩ 码表分片丢失 ⇒ CLI exit 1 + 报结构红（真值源瞎了不能绿）",
    { [CATALOG_PATH]: null },
    {
      code: 1,
      contains: ["✖ API 错误响应格式守卫结构错误", "读不到后端码表"],
      absent: ["✔ API 错误响应格式"],
    },
  );
  push("⑪ 覆盖计数钉住用例数 ⇒ 改用例必须同步 banner（防假覆盖）", () => {
    if (COVERAGE_CASES !== cases.length) {
      throw new Error(
        `COVERAGE_CASES=${COVERAGE_CASES} 但 selftest 用例数=${cases.length} —— 改用例必须同步 banner`,
      );
    }
  });
  subprocess(
    "⑫ 文档未声明的码 status 改坏 ⇒ CLI exit 1 + 报登记表漂移（证明全覆盖不靠文档 22 条）",
    { [CATALOG_PATH]: catalogUndeclaredWrong },
    {
      code: 1,
      contains: [
        "✖ API 错误响应格式与文档不一致",
        "UNDECLARED_BOOKKEEPING_CODE",
        "status 漂移",
        "登记表",
      ],
      absent: ["✔ API 错误响应格式"],
    },
  );
  subprocess(
    "⑬ 同步登记表 + changes 理由 ⇒ CLI exit 0 + ✔（棘轮更新后转绿，且覆盖计数可见）",
    { [CATALOG_PATH]: catalogUndeclaredWrong, [REGISTRY_REL]: registrySynced },
    {
      code: 0,
      contains: ["✔ API 错误响应格式", "6/6 码全覆盖"],
      absent: ["✖ API 错误响应格式"],
    },
  );
  subprocess(
    "⑭ 登记表缺码（新增码未登记）⇒ CLI exit 1 + 报「登记表缺码」",
    { [REGISTRY_REL]: registryMissingCode },
    {
      code: 1,
      contains: ["✖ API 错误响应格式与文档不一致", "UNDECLARED_BOOKKEEPING_CODE", "登记表缺码"],
      absent: ["✔ API 错误响应格式"],
    },
  );
  subprocess(
    "⑮ 登记表多码（码表已删码）⇒ CLI exit 1 + 报「登记表多码」",
    { [REGISTRY_REL]: registryExtraCode },
    {
      code: 1,
      contains: ["✖ API 错误响应格式与文档不一致", "GHOST_REMOVED_CODE", "登记表多码"],
      absent: ["✔ API 错误响应格式"],
    },
  );
  subprocess(
    "⑯ changes 理由为空 ⇒ CLI exit 1 + 结构红（status 变更必须带理由）",
    { [REGISTRY_REL]: registryNoReason },
    {
      code: 1,
      contains: ["✖ API 错误响应格式守卫结构错误", "理由为空"],
      absent: ["✔ API 错误响应格式"],
    },
  );
  subprocess(
    "⑰ 登记表文件被删 ⇒ CLI exit 1 + 结构红（不能靠删快照绕过棘轮）",
    { [REGISTRY_REL]: null },
    {
      code: 1,
      contains: ["✖ API 错误响应格式守卫结构错误", "读不到登记表"],
      absent: ["✔ API 错误响应格式"],
    },
  );

  const failed = reportCases(cases, { title: "check-api-error-format selftest" });
  return failed === 0 ? 0 : 1;
}

// ── main ───────────────────────────────────────────────────────────────────
const isMain = process.argv[1] && isMainEntry(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes("--selftest")) {
    process.exit(selftest());
  }
  const rootIdx = argv.indexOf("--root");
  const root = rootIdx >= 0 ? argv[rootIdx + 1] : join(HERE, "..");
  if (rootIdx >= 0 && !root) {
    console.error("--root 需要一个目录参数");
    process.exit(2);
  }
  if (argv.includes("--gen-registry")) {
    try {
      const info = generateRegistry(root);
      console.log(
        `✔ 已重生登记表 ${REGISTRY_REL}：${info.fragCount} 分片 / ${info.count} 码（changes 已保留；diff 必须人审）。`,
      );
      process.exit(0);
    } catch (e) {
      console.error(`✖ 生成登记表失败：${e && e.message}`);
      process.exit(2);
    }
  }
  let res;
  try {
    res = check({ root });
  } catch (e) {
    console.error(`✖ check-api-error-format 运行失败：${e && e.message}`);
    process.exit(2);
  }
  console.log(`COVERAGE_CASES: ${COVERAGE_CASES}`);
  if (res.structure.length > 0) {
    console.error("✖ API 错误响应格式守卫结构错误（判据本身不可信）：");
    for (const s of res.structure) console.error(`  · ${s}`);
    process.exit(1);
  }
  if (res.problems.length > 0) {
    console.error(`✖ API 错误响应格式与文档不一致：${res.problems.length} 项`);
    for (const p of res.problems) console.error(`  · ${p}`);
    process.exit(1);
  }
  console.log(
    `✔ API 错误响应格式：文档与过滤器一致（${res.codeKeys.length} 个字段：${res.codeKeys.join(" / ")}；` +
      `${res.statusCount} 条文档 status 声明一致；登记表覆盖 ${res.registryCount}/${res.catalogCount} 码全覆盖）。`,
  );
  process.exit(0);
}
