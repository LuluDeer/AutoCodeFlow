#!/usr/bin/env node
/**
 * 守卫 selftest 共享 harness（零依赖）。
 *
 * ## 为什么需要它
 *
 * 第 4 轮守卫自检审计（T4）实测：40+ 个 `scripts/check-*.mjs` 的 `--selftest`
 * 质量参差。多数只断言「不抛」——即把守卫的核心函数抽出来、喂一份内存 fixture、
 * `assert(x.length === 2)`，然后打印 OK。这类 selftest 有一个共同的失效模式：
 * **它测的是函数，不是守卫**。真正会坏的东西不在函数里：
 *
 *   · CLI 入口的 `process.exit(1)` 被删掉 / 改错 → 判据算对了但退出码恒 0，
 *     CI 全绿（这是最贵的一种「假绿」：报告在说话，闸不关门）；
 *   · 报错文本改了两个字符 → 依赖文本的接线/文档从此失配，没人发现；
 *   · 参数解析（`--root` 之类）把路径吃掉 → 扫的是空目录，「0 条 = 没问题」；
 *   · selftest 自己抄了一份判据（`check-index-drift` 的 `assertSubset` 就是
 *     先例：手抄副本与被测代码各自演化，副本绿 ≠ 守卫绿）。
 *
 * 所以本 harness 的立场是：**selftest 必须把守卫当黑盒跑子进程**，断言
 * ①退出码 ②关键报错文本 ③这些文本在「该绿」的树上不出现。任何一条断言都必须
 * **有本事失败**——`expectExit` 抛错而不是返回 false，就是为了让「忘了检查返回值」
 * 这种写法无法静默通过。
 *
 * ## API
 *
 *   runGuard(scriptPath, { args, cwd, env, timeoutMs })
 *     → { code, stdout, stderr, signal, timedOut, durationMs, script, argv, cwdName }
 *     用 `spawnSync(process.execPath, [script, ...args])` 跑**真脚本**。
 *     · 默认 cwd = 仓库根（由本文件位置推出，不依赖调用方的 cwd）；
 *     · 脚本不存在时**立即抛错**（而不是让 node 回一句 MODULE_NOT_FOUND，
 *       那种失败信息会被误读成「守卫崩了」）；
 *     · `code` 为 `null` 表示没正常退出（超时被杀 / 被信号打断），
 *       `timedOut` 单独给出布尔，别用 `code === null` 猜。
 *
 *   expectExit(result, { code, contains, absent, withinMs, label })
 *     → result（成功时原样返回，便于链式）；失败时**抛带可读 diff 的 Error**。
 *     · `code`：`0|1` 或数组（必须显式给，缺省即抛——空断言等于没断言）；
 *     · `contains`：string | string[]，stdout+stderr 合并面里必须出现；
 *     · `absent`：string | string[]，出现即失败（用于「该绿的树不许报红」）；
 *     · `withinMs`：该用例耗时上限（默认不设；三条迁移守卫用它钉 `<1s`）；
 *     · `label`：失败信息里的用例名。
 *
 *   makeFixtureRepo(files, { prefix })
 *     → { dir, cleanup() }
 *     在 `mkdtempSync` 里造最小树。`files` 是 `{ "相对路径": 内容 }`（内容非
 *     string 时按 JSON 写，方便造 package.json）。`cleanup()` 幂等。
 *
 *   reportCases([{ name, fn }], { title })
 *     → failed 条数；`fn` 抛错即判该条红。统一 ✔/✘ 输出与汇总行。
 *
 *   REPO_ROOT
 *     → 仓库根绝对路径（本文件位于 `<repo>/scripts/lib/`）。
 *
 * ## 自检
 *
 *   node scripts/lib/guard-selftest.selftest.mjs
 *
 * harness 自己的每条断言都被反证过（见该文件用例名：退出码不符 / contains 缺失 /
 * absent 命中 / 超时 / 脚本不存在 / fixture 清理），且带一条正例控制组——否则
 * 「expectExit 永远抛」也能让全部负例通过。
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 仓库根：`<repo>/scripts/lib/guard-selftest.mjs` 往上两级。 */
export const REPO_ROOT = resolve(HERE, "..", "..");

const DEFAULT_TIMEOUT_MS = 20_000;
const OUTPUT_TAIL = 2_000;

const toArray = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

/**
 * 路径归一：把**已存在的最长祖先**做 `realpath`，再把尚不存在的尾部拼回去。
 *
 * **为什么需要**：macOS 的 `TMPDIR` 是 `/var/folders/…`，而 `/var` 是指向
 * `/private/var` 的符号链接。Node 的 ESM loader 会把 `import.meta.url` 与
 * `process.cwd()` 都解析成 **realpath**（`/private/var/…`），但
 * `process.argv[1]` 保持调用方传入的字面路径（`/var/…`）。于是
 * `fileURLToPath(import.meta.url) === resolve(process.argv[1])` 这类入口判定
 * 在「脚本位于 tmpdir」时**恒为假** ⇒ `main()` 根本不执行 ⇒ 子进程
 * **exit 0 且 stdout/stderr 全空**。这是最贵的假绿形态：闸没关，也没人喊。
 *
 * 该差异在 Node 26 + macOS 上稳定复现；Linux 的 `/tmp` 不是符号链接，故 CI
 * 从未暴露。凡是要把两条不同来源的路径**当同一个文件比较**，都应先过这里。
 *
 * 尾部可能不存在（selftest 会拿 `--root <dir>/sub` 这种还没建的路径比较），
 * 所以不能直接 `realpathSync` 整条路径——逐级回溯到存在的那一层再拼回去。
 *
 * @param {string} p 待归一的路径（相对路径按当前 cwd 解析）
 * @returns {string} 绝对路径；归一失败时退回 `resolve(p)`
 */
export function realpathOrSelf(p) {
  const original = resolve(String(p));
  let abs = original;
  const tail = [];
  for (;;) {
    try {
      return resolve(realpathSync(abs), ...tail);
    } catch {
      const parent = dirname(abs);
      if (parent === abs) return original;
      tail.unshift(basename(abs));
      abs = parent;
    }
  }
}

/** 两条路径是否指向同一个文件/目录（两侧都做 `realpathOrSelf` 归一）。 */
export function samePath(a, b) {
  return realpathOrSelf(a) === realpathOrSelf(b);
}

/**
 * 入口判定：本进程是否**直接运行**了这个模块（而不是 `import` 它）。
 *
 * 用法（保持 `process.argv[1]` 与 `import.meta.url` 同现，`check-script-main-guard`
 * 的 GUARD_PATTERNS 认这个形态）：
 *
 *     if (process.argv[1] && isMainEntry(import.meta.url)) main();
 *
 * **不要**退回 `fileURLToPath(import.meta.url) === resolve(process.argv[1])`：
 * 前者是 ESM loader 的 realpath，后者是调用方给的字面路径，在 macOS 的
 * `TMPDIR`（`/var` → `/private/var`）下永不相等 ⇒ 入口静默不执行 ⇒ 子进程
 * exit 0 且输出全空。`check-openapi-response-schema` / `check-npm-audit-exemptions`
 * 的「把守卫复制进 tmpdir 再跑」自检用例就是被这个差异打红的（9/38 + 1/31）。
 *
 * @param {string} moduleUrl `import.meta.url`
 * @param {string[]} [argv] 缺省 `process.argv`
 */
export function isMainEntry(moduleUrl, argv = process.argv) {
  const entry = argv[1];
  if (!entry) return false;
  try {
    return samePath(fileURLToPath(moduleUrl), entry);
  } catch {
    return false;
  }
}

function tail(text) {
  const s = String(text ?? "");
  if (s.length <= OUTPUT_TAIL) return s.trimEnd();
  return `…（前 ${s.length - OUTPUT_TAIL} 字符已省略）\n` + s.slice(-OUTPUT_TAIL).trimEnd();
}

function indent(text, pad = "    ") {
  return String(text ?? "")
    .split("\n")
    .map((line) => pad + line)
    .join("\n");
}

function firstLineContaining(output, needle) {
  for (const line of String(output ?? "").split("\n")) {
    if (line.includes(needle)) return line;
  }
  return null;
}

function describeTarget(result) {
  const rel = result.script.replace(REPO_ROOT + sep, "").replace(/\\/g, "/");
  return `${rel}${result.argv.length ? " " + result.argv.join(" ") : ""}`;
}

/**
 * 跑一个守卫脚本（真子进程）。
 *
 * @param {string} scriptPath 守卫脚本路径（相对路径按本进程 cwd 解析）
 * @param {{args?: string[], cwd?: string, env?: Record<string,string>, timeoutMs?: number}} [options]
 * @returns {{code: number|null, stdout: string, stderr: string, signal: string|null,
 *            timedOut: boolean, durationMs: number, script: string, argv: string[],
 *            cwdPath: string, timeoutMs: number}}
 */
export function runGuard(scriptPath, options = {}) {
  const { args = [], cwd, env, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  const script = resolve(String(scriptPath));
  if (!existsSync(script)) {
    throw new Error(
      `[guard-selftest] 守卫脚本不存在：${script}\n` +
        `  检查路径拼写；若用例需要「被改坏的守卫」，请先复制到 fixture 目录再跑。`,
    );
  }
  const cwdPath = cwd ? resolve(cwd) : REPO_ROOT;
  if (!existsSync(cwdPath)) {
    throw new Error(`[guard-selftest] cwd 不存在：${cwdPath}`);
  }
  const argv = args.map(String);
  const started = Date.now();
  const child = spawnSync(process.execPath, [script, ...argv], {
    cwd: cwdPath,
    env: env ? { ...process.env, ...env } : process.env,
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 * 1024,
  });
  const durationMs = Date.now() - started;

  const errCode = child.error?.code;
  if (errCode && errCode !== "ETIMEDOUT") {
    throw new Error(
      `[guard-selftest] 子进程启动失败（${errCode}）：${errCode === "ENOBUFS" ? "输出超过 16MB，疑似死循环打印" : child.error.message}`,
    );
  }

  return {
    code: typeof child.status === "number" ? child.status : null,
    stdout: child.stdout ?? "",
    stderr: child.stderr ?? "",
    signal: child.signal ?? null,
    timedOut: errCode === "ETIMEDOUT",
    durationMs,
    script,
    argv,
    cwdPath,
    timeoutMs,
  };
}

/**
 * 断言一次守卫运行的**观测面**（退出码 + 文本）。失败即抛错。
 *
 * 抛出的错误里带上被跑的命令、cwd 和输出尾部——selftest 失败时不需要再去
 * 手跑一遍才知道发生了什么。
 */
export function expectExit(result, expectations = {}) {
  const { code, contains = [], absent = [], withinMs, label } = expectations;

  if (code === undefined) {
    throw new Error(
      "[guard-selftest] expectExit 必须显式传 code（0/1）——不传 code 的断言是空断言。",
    );
  }
  const expectedCodes = toArray(code);
  if (expectedCodes.length === 0 || expectedCodes.some((c) => !Number.isInteger(c))) {
    throw new Error(`[guard-selftest] expectExit.code 必须是非空整数数组，收到 ${JSON.stringify(code)}`);
  }

  const output = `${result.stdout}${result.stderr}`;
  const problems = [];

  if (result.timedOut) {
    problems.push(
      `守卫超时：>${result.timeoutMs}ms 后被 SIGKILL（期望退出码 ${expectedCodes.join(" 或 ")}）`,
    );
  } else if (!expectedCodes.includes(result.code)) {
    problems.push(`退出码 ${result.code}（期望 ${expectedCodes.join(" 或 ")}）`);
  }

  for (const needle of toArray(contains)) {
    if (!output.includes(String(needle))) {
      problems.push(`输出缺少片段 ${JSON.stringify(String(needle))}`);
    }
  }

  for (const needle of toArray(absent)) {
    const hit = firstLineContaining(output, String(needle));
    if (hit !== null) {
      problems.push(`输出不该出现 ${JSON.stringify(String(needle))}，但命中了：${hit.trim()}`);
    }
  }

  if (typeof withinMs === "number" && result.durationMs > withinMs) {
    problems.push(`耗时 ${result.durationMs}ms 超过上限 ${withinMs}ms`);
  }

  if (problems.length === 0) return result;

  const title = label ? `「${label}」` : "";
  throw new Error(
    [
      `守卫断言失败${title}：${describeTarget(result)}`,
      `  cwd: ${result.cwdPath}`,
      ...problems.map((p) => `  ✘ ${p}`),
      "  ——— stdout ———",
      indent(tail(result.stdout) || "(空)"),
      "  ——— stderr ———",
      indent(tail(result.stderr) || "(空)"),
      "  —————————————",
    ].join("\n"),
  );
}

/**
 * 在临时目录里造最小仓库树。
 *
 * @param {Record<string, string|object>} files 相对路径 → 内容（非 string 走 JSON）
 * @param {{prefix?: string}} [options]
 * @returns {{dir: string, cleanup: () => void, pathOf: (rel: string) => string}}
 */
export function makeFixtureRepo(files = {}, options = {}) {
  const { prefix = "guard-fixture-" } = options;
  // `dir` 取 **realpath**：夹具路径会被直接拼进 `--root <dir>` 与
  // `runGuard(script, { cwd })`，而 Node 的 ESM loader 把 `import.meta.url` 与
  // `process.cwd()` 都解析成 realpath（macOS 的 `TMPDIR` 是 `/var/folders/…`，
  // 而 `/var` → `/private/var`）。若这里保留字面 tmpdir，被测守卫从
  // `import.meta.url` 推出的根是 `/private/…`，调用方却拿 `/var/…` 去比
  // ——两边指向同一目录却永不相等（见 `realpathOrSelf` 的注释）。
  // 归一后两侧在比较中自然一致；断言本身一条没放宽。
  const dir = realpathOrSelf(mkdtempSync(resolve(tmpdir(), prefix)));
  let cleaned = false;

  const pathOf = (rel) => {
    const abs = resolve(dir, String(rel));
    if (abs !== dir && !abs.startsWith(dir + sep)) {
      throw new Error(`[guard-selftest] fixture 路径越界：${rel}`);
    }
    return abs;
  };

  for (const [rel, content] of Object.entries(files)) {
    const abs = pathOf(rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  }

  return {
    dir,
    pathOf,
    cleanup() {
      if (cleaned) return;
      cleaned = true;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * 统一跑一批用例并打印 ✔/✘ + 汇总；返回失败条数。
 *
 * @param {{name: string, fn: () => unknown}[]} cases
 * @param {{title?: string}} [options]
 * @returns {number} failed
 */
/**
 * R59：**夹具-必需项一致性**助手 —— 把"加断言必须同步自检夹具"（R49/R58 两次事故）变成机检。
 *
 * 用法（在**守卫自己的 selftest** 里调用）：
 *
 *     const miss = expectRequiredFixtures(REQUIRED_CHECKLIST, fixtureDoc, {
 *       name: (item) => item.label,          // 必需项的显示名
 *       matches: (item, text) => (item.all ?? [item.re]).every((re) => re.test(text)),
 *     });
 *     if (miss.length) push("夹具覆盖全部必需项", () => { throw new Error(miss.join("；")) });
 *
 * 为什么放在 selftest 里而不是主判据里：主判据读的是**真实文档**（那是被测对象）；
 * 这里要保的是"**自检夹具**能覆盖每条必需项" —— 否则加断言时主判据红、自检正例也红，
 * 而人只会看到"链内 selftest 失败"，很难一眼定位（R49/R58 实况）。
 *
 * @returns 缺失项的描述数组（空 = 全覆盖）
 */
export function expectRequiredFixtures(required, fixtureText, opts = {}) {
  const name = opts.name ?? ((item) => item.id ?? item.label ?? String(item));
  const matches =
    opts.matches ??
    ((item, text) => {
      if (Array.isArray(item.all)) return item.all.every((re) => re.test(text));
      if (item.re instanceof RegExp) return item.re.test(text);
      return String(text).includes(String(item.label ?? item));
    });
  const text = String(fixtureText ?? "");
  const missing = [];
  for (const item of required) {
    if (!matches(item, text)) missing.push(`夹具缺必需项「${name(item)}」`);
  }
  return missing;
}

/**
 * R63：`expectRequiredFixtures` 的**兄弟助手** —— 按"夹具形态"分派，不硬塞文本比对。
 *
 * R59 的 `expectRequiredFixtures(required, text)` 适用于**夹具是一段文本**的守卫（如 Markdown 表格）。
 * 但多数守卫的夹具是**结构化对象**或**repo 树**；把对象 `JSON.stringify` 成文本再比对，等于自己证自己
 * ⇒ **恒真**。故并列提供两个兄弟函数（`expectRequiredFixtures` 保持不变）：
 *
 * · `expectRequiredKeys(required, obj)`：必需项是**对象数组**（`{id,file,npmScript,…}`），断言夹具里
 *   **存在覆盖每个必需项的键组合**（默认按 `id` 匹配，可 `opts.match` 覆盖）。
 * · `expectRequiredPaths(required, filesMap)`：必需项是**路径**（repo 树 / `files[...]` 组装），断言每个必需项
 *   对应路径**存在且内容非空**。
 *
 * 两者都返回**缺失项描述数组**（空 = 全覆盖），与 `expectRequiredFixtures` 的返回约定一致。
 */
export function expectRequiredKeys(required, obj, opts = {}) {
  const defaultMatch = (item, candidate) => {
    if (typeof item === "string") return String(candidate?.id ?? candidate?.key ?? "") === item;
    if (item?.id) return String(candidate?.id ?? candidate?.key ?? "") === String(item.id);
    return true;
  };
  const match = opts.match ?? defaultMatch;
  const name = opts.name ?? ((item) => (typeof item === "string" ? item : (item.id ?? item.label ?? String(item))));
  const list = Array.isArray(obj) ? obj : (obj?.entries ?? obj?.items ?? []);
  const missing = [];
  for (const item of required) {
    const hit = list.find((candidate) => match(item, candidate));
    if (!hit) {
      missing.push(`夹具缺必需项「${name(item)}」`);
      continue;
    }
    if (opts.requireNonEmpty !== false) {
      const empty = Object.entries(hit).filter(([, v]) => v === null || v === undefined || v === "");
      if (empty.length > 0) {
        missing.push(`必需项「${name(item)}」的字段为空：${empty.map(([k]) => k).join(",")}`);
      }
    }
  }
  return missing;
}

export function expectRequiredPaths(required, filesMap, opts = {}) {
  const name = opts.name ?? ((item) => (typeof item === "string" ? item : (item.id ?? item.path ?? String(item))));
  const pathOf = opts.pathOf ?? ((item) => (typeof item === "string" ? item : (item.path ?? item.file)));
  const files = filesMap ?? {};
  const missing = [];
  for (const item of required) {
    const rel = pathOf(item);
    if (!rel) {
      missing.push(`必需项「${name(item)}」没有给出路径（pathOf 返回空）`);
      continue;
    }
    const present = Object.keys(files).some((k) => k === rel || k.endsWith(`/${rel}`));
    if (!present) {
      missing.push(`夹具缺路径「${rel}」（必需项「${name(item)}」）`);
      continue;
    }
    const key = Object.keys(files).find((k) => k === rel || k.endsWith(`/${rel}`));
    const content = files[key];
    if (typeof content === "string" && content.trim() === "") {
      missing.push(`路径「${rel}」内容为空（必需项「${name(item)}」）`);
    }
  }
  return missing;
}

/**
 * R64：第三/第四形态助手 —— 继续按"夹具是什么"分派，不硬塞。
 *
 * · `expectContentContains(required, filesMap, pathPattern)`：必需项是**文件内容里的标记**
 *   （如 compose YAML 里的 env 键名）；断言匹配 `pathPattern` 的文件**存在**且**内容包含**每个必需项。
 * · `expectRequiredFieldsInJson(required, filesMap, pathPattern)`：必需项是**JSON 对象的字段名**
 *   （如 `owner` / `review_by`）；把匹配文件解析成 JSON 后，断言每个必需字段**在至少一个条目里出现且非空**。
 *
 * 两者同样返回"缺失项描述数组"（空 = 全覆盖），与已有三个助手约定一致。
 */
export function expectContentContains(required, filesMap, pathPattern, opts = {}) {
  const files = filesMap ?? {};
  const keys = Object.keys(files).filter((k) => pathPattern.test(k));
  if (keys.length === 0) {
    return [`夹具里没有匹配 ${String(pathPattern)} 的文件`];
  }
  const text = keys.map((k) => String(files[k] ?? "")).join("\n");
  const missing = [];
  const name = opts.name ?? ((item) => String(item));
  for (const item of required) {
    const needle = typeof item === "string" ? item : (item.needle ?? item.id);
    const re = typeof item === "string" ? null : item.re;
    const hit = re ? re.test(text) : text.includes(String(needle));
    if (!hit) missing.push(`夹具内容缺「${name(item)}」（匹配 ${String(pathPattern)} 的文件里找不到）`);
  }
  return missing;
}

export function expectRequiredFieldsInJson(required, filesMap, pathPattern, opts = {}) {
  const files = filesMap ?? {};
  const keys = Object.keys(files).filter((k) => pathPattern.test(k));
  if (keys.length === 0) {
    return [`夹具里没有匹配 ${String(pathPattern)} 的文件`];
  }
  const entries = [];
  for (const k of keys) {
    const raw = files[k];
    try {
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      const collect = (node) => {
        if (Array.isArray(node)) node.forEach(collect);
        else if (node && typeof node === "object") {
          entries.push(node);
          Object.values(node).forEach(collect);
        }
      };
      collect(parsed);
    } catch {
      return [`${k} 不是合法 JSON（夹具坏了，判据不可信）`];
    }
  }
  const missing = [];
  const name = opts.name ?? ((item) => String(item));
  for (const item of required) {
    const field = typeof item === "string" ? item : (item.id ?? item.field);
    const ok = entries.some(
      (e) => e[field] !== undefined && e[field] !== null && String(e[field]).trim() !== "",
    );
    if (!ok) missing.push(`夹具里没有任何条目带非空字段「${name(item)}」`);
  }
  return missing;
}

export function reportCases(cases, options = {}) {
  const { title } = options;
  let failed = 0;
  for (const [index, c] of cases.entries()) {
    try {
      c.fn();
      console.log(`  ✔ ${c.name}`);
    } catch (error) {
      failed += 1;
      console.error(`  ✘ ${c.name}`);
      console.error(indent(error?.message ?? String(error), "      "));
    }
    if (index === cases.length - 1) console.log("");
  }
  if (failed > 0) {
    console.error(
      `✖ ${title ?? "selftest"} 失败：${failed}/${cases.length} 条用例未按预期（每条用例都必须能失败，别把判据改宽）`,
    );
  } else {
    console.log(`✔ ${title ?? "selftest"} 通过：${cases.length}/${cases.length} 条用例`);
  }
  return failed;
}
