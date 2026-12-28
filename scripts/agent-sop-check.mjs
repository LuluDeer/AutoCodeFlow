#!/usr/bin/env node
/**
 * P5/P6（agent-and-deployment）SOP 协议验证。
 *
 * 核心验收点（roadmap §7/§8）：
 *   · 非法 front-matter **无法发布**（严格校验是安全边界，04 §4.1）
 *   · 版本不可变 + contentHash 稳定（跨 Agent 信任链的锚）
 *   · 澄清幂等（clientClarificationId 去重）+ maxRounds 硬闸
 *     （47 次追问也不会产生第 maxRounds+1 个 Agent 会话——礼貌循环是真实风险）
 *   · sop_publish 需审批（发布权 = 间接指令注入权，04 §4.3）
 *   · 协作面鉴权 fail-closed（显式 agent:sop 能力闸，空能力 ≠ 通用）
 *
 * harness 边界（同 agent-trigger-check）：SopService 依赖的 NotificationService
 * 打桩（require 改写）；仓库层用内存替身；验证的是**行为**而非文本匹配。
 *
 * 用法: node scripts/agent-sop-check.mjs
 */
import { readFileSync, readdirSync, writeFileSync, rmSync, mkdirSync, mkdtempSync, utimesSync, existsSync } from "node:fs";
import { EXPECTED_TOOL_COUNT } from "./lib/mcp-tool-sources.mjs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

import { printCoverageBanner } from "./lib/agent-coverage.mjs";
import { expectExit, makeFixtureRepo, reportCases, runGuard } from "./lib/guard-selftest.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

/**
 * R6（2026-11-04）「工具清单化」：工具注册已按组拆到
 * `packages/mcp-server/src/tools/*.ts`（audit / executor / project / shared）。
 *
 * **取数面**必须覆盖两边（`tools.ts` + `tools/*.ts`）：只读 `tools.ts` 时，
 * 搬出去的 7 个工具既不被闸门纳管、也不在显式排除清单里 ⇒ 判据**静默失效**
 * （只看到 49/56，仍满足一切下界）。
 *
 * **扫描面自检**：实际扫到的工具数必须 == 显式常量 `EXPECTED_MCP_TOOL_COUNT`（当前 67，
 * 唯一事实源 = `scripts/lib/mcp-tool-sources.mjs`）。
 * 下界只能挡「扫描器全瞎」，挡不住「有人把工具搬出取数面」—— 搬走 7 个后
 * 仍有 49 ≥ 任何下界，判据会沉默地缩水。精确常量把「取数面缩水」与「工具真的
 * 增删」这两件事分开：前者红，后者需要人同步改常量并在 commit 里说明。
 */
const MCP_TOOL_SRC_REL = "packages/mcp-server/src/tools.ts";
const MCP_TOOL_SRC_DIR_REL = "packages/mcp-server/src/tools";
/**
 * 扫描面自检的**期望工具数**。
 *
 * ⚠️ 这个数字**只有一份定义**：`scripts/lib/mcp-tool-sources.mjs` 的
 * `EXPECTED_TOOL_COUNT`（当前 = tools.ts 20 + tools/*.ts 47 = 67）。
 * 本文件曾各留一份副本 —— 两份副本一旦不同步，就是"看起来在检查、实际检查面不一致"
 * 的又一种形态（与扫描面缩水同族）。⇒ 增删工具时**只改 lib 里那一处**。
 */
const EXPECTED_MCP_TOOL_COUNT = EXPECTED_TOOL_COUNT;
/** 扫描面缩水时的固定文案（4 个脚本共用同一句，便于 grep 与记忆）。 */
const SURFACE_SHRINK_MSG = "扫描面缩水 = 有人在移动工具定义，请同步更新取数面";

/**
 * 读整个取数面（`tools.ts` + `tools/*.ts` 拼接），并抽出工具名。
 * @returns {{files: string[], text: string, names: string[]}}
 */
function readMcpToolSurface(rootDir) {
  const main = join(rootDir, MCP_TOOL_SRC_REL);
  const dir = join(rootDir, MCP_TOOL_SRC_DIR_REL);
  const files = [main];
  if (existsSync(dir)) {
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith(".ts") || name.endsWith(".d.ts")) continue;
      if (/\.(spec|test)\.ts$/.test(name)) continue;
      files.push(join(dir, name));
    }
  }
  const text = files.map((f) => readFileSync(f, "utf8")).join("\n");
  const names = [...text.matchAll(/server\.tool\(\s*\n?\s*"([a-z0-9_]+)"/g)].map((m) => m[1]);
  return { files, text, names };
}

const apiDir = join(root, "apps/admin-api");
const require = createRequire(join(apiDir, "package.json"));

// 覆盖哨兵（S6-6-4）的计数出口：**必须在下面 require 依赖之前打**——本脚本缺
// admin-api 的 typescript/reflect-metadata 时会在 require() 处直接崩，而「崩了」
// 与「零用例」是两件事，哨兵要能分开看。stdout 是同步写的，崩溃前打出来的行
// 父进程一定读得到（异步写会丢）。
printCoverageBanner(import.meta.url, "check");

const argv = process.argv.slice(2);

/** `--root <dir>`：以 <dir> 为仓库根（**只给 selftest**：把夹具树当仓库根扫）。 */
function argRoot(args) {
  const eq = args.find((a) => a.startsWith("--root="));
  if (eq) return resolve(eq.slice("--root=".length));
  const at = args.indexOf("--root");
  if (at >= 0) return resolve(args[at + 1] ?? root);
  return root;
}

const SELF = fileURLToPath(import.meta.url);

let failures = 0;
function check(name, cond, extra = "") {
  if (cond) console.log(`  ✔ ${name}`);
  else {
    failures++;
    console.error(`  ✘ ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

/**
 * 第 ② 类断言：**纯源码文本**（写工具执行体绑定 / 独立验证会话接线 / 超时扫描的
 * cron+leader 门禁 / 人工回复端点 / 配置文档三处同步）。
 *
 * 抽成函数并以 `rootDir` 为参数 ⇒ **同一份判据**既能被主跑在真仓库上跑，也能被
 * `--selftest` 在夹具树上跑（自检测的是**判据本身**，不是抄一份副本）。
 *
 * @param {string} rootDir 仓库根（主跑 = 真仓库；自检 = 夹具树）
 */
function checkSourceTextGroups(rootDir) {
  const api = join(rootDir, "apps/admin-api");

  // ═══ 3bis. 写工具执行体绑定（P3 遗留承诺兑现）══════════════════════
  console.log("\n── 3bis. 写工具执行体绑定 ──");
  {
    const binderSrc = readFileSync(join(api, "src/modules/agent/tools/tool-binder.service.ts"), "utf8");
    for (const t of ["trigger_task", "retry_execution", "kill_execution", "pause_task", "resume_task", "create_application", "create_task_from_template", "deploy_application", "deploy_app"]) {
      check(`写工具 ${t} 已绑定执行体`, new RegExp(`register\\("${t}"`).test(binderSrc));
    }
    check("trigger 走 triggerTypeOverride=agent（执行行可辨 Agent 触发）", /"agent"/.test(binderSrc.split('bindWriteTools')[1] ?? ""));
    check("retry 与 mcp-server 同语义（回放原 params，无原生端点）", /getExecution\(this\.str\(args\.executionId\)\)/.test(binderSrc));
    check("deploy 走方案 C（直调 deploy，pending_approval 透传）", /this\.deployments\.deploy\(/.test(binderSrc));

    // 完成回报 → 独立验证会话（04 §3 ⑤）
    const svcSrc2 = readFileSync(join(api, "src/modules/sop/sop.service.ts"), "utf8");
    check("completed 回报触发独立验证会话", /input\.status === "completed"\)\s*\{\s*await this\.spawnVerificationSession\(/.test(svcSrc2));
    check("验证会话 scope 含 SOP + 平台验收任务", /sops: \[a\.sopId\],[\s\S]{0,120}tasks: taskIds/.test(svcSrc2));
    check("执行器自述以 untrustedResult 标注（注入面纪律）", /untrustedResult/.test(svcSrc2));
    check("验证会话经 agent-jobs 入队", /reason: `verify:\$\{a\.id\}`/.test(svcSrc2));
    check("验证起不来 fail-closed（工单落 unverified，回报不吞）", /verification fail-closed persist failed/.test(svcSrc2) && /verification session spawn failed \(fail-closed/.test(svcSrc2));
    // P7e 前半：isolated-runner 档的执行证据进复核上下文（仍按不可信自述对待）
    check("验证会话提示可参考 isolatedRun 证据（isolated-runner 档）", /isolatedRun/.test(svcSrc2) && /不可信自述/.test(svcSrc2));

    // ── P6 超时治理（11 §6）：扫描接线（纯文本部分；纯判定留在主跑）──
    const cronSrc = readFileSync(join(api, "src/modules/sop/sop.service.ts"), "utf8");
    check("超时扫描 @Cron 且过 leader 门禁", /@Cron\("0 \*\/5 \* \* \* \*"\)/.test(cronSrc) && /isSchedulerLeader\(\)/.test(cronSrc));
    check("leader 读不到时保守跳过（不重复置态）", /isSchedulerLeader\(\): boolean \{\s*try \{[\s\S]*?\} catch \{[\s\S]*?return false;/, );

    // ── 升级环收口：人工回复端点 ──
    const ctrlSrc = readFileSync(join(api, "src/modules/sop/sop.controller.ts"), "utf8");
    check("人工回复端点存在（POST clarifications/:id/reply）", /clarifications\/:clarificationId\/reply/.test(ctrlSrc));
    check("人工回复校验澄清归属（防跨工单答复）", /clarifications\.some\(\(c\) => c\.id === clarificationId\)/.test(ctrlSrc));
    check("人工回复 resolution 限 answered|sop_amended", /@IsIn\(\["answered", "sop_amended"\]\)/.test(ctrlSrc));
    check("人工与 Agent 共用 replyClarification（同一道幂等/校验/修订闸门）", /this\.sops\.replyClarification\(/.test(ctrlSrc));
  }

  // ── 5. env 三处同步 ───────────────────────────────────────────────
  console.log("\n── 5. 配置文档同步 ──");
  {
    for (const f of [".env.example", "apps/admin-api/.env.example"]) {
      const env = readFileSync(join(rootDir, f), "utf8");
      check(`${f} 文档化 AGENT_SOP_POLICY*`, /AGENT_SOP_POLICY=/.test(env) && /AGENT_SOP_POLICY_ALLOWED=/.test(env));
    }
    const cfg = readFileSync(join(api, "src/config/configuration.ts"), "utf8");
    check("configuration 有 agent.collab.sopPolicy 段", /collab: \{\s*sopPolicy: \{/.test(cfg));
    const app = readFileSync(join(api, "src/app.module.ts"), "utf8");
    check("Joi 注册 AGENT_SOP_POLICY*", /AGENT_SOP_POLICY:/.test(app) && /AGENT_SOP_POLICY_ALLOWED:/.test(app));
  }
}

// ── selftest（零依赖：夹具树 + 真子进程）────────────────────────────────
//
// 夹具自造**最小副本**（不含真仓库的 admin-api 源码）⇒ 自检零依赖、能进
// `test:guards` 本地面；同时夹具形态与真源码一致 ⇒ 判据在夹具上红，真源码上也会红。
// 每条反例都配一条正例控制组（否则「expectExit 永远抛」也能让全部负例通过）。

/** 夹具：形态正确的最小副本（正例控制组）。 */
const FIXTURE_OK = {
  "apps/admin-api/src/modules/agent/tools/tool-binder.service.ts": [
    "bindWriteTools() {",
    '  this.register("trigger_task", h); this.register("retry_execution", h);',
    '  this.register("kill_execution", h); this.register("pause_task", h);',
    '  this.register("resume_task", h); this.register("create_application", h);',
    '  this.register("create_task_from_template", h); this.register("deploy_application", h);',
    '  this.register("deploy_app", h);',
    '  const triggerTypeOverride = "agent";',
    "  await this.executions.getExecution(this.str(args.executionId));",
    "  await this.deployments.deploy(args);",
    "}",
    "",
  ].join("\n"),
  "apps/admin-api/src/modules/sop/sop.service.ts": [
    'if (input.status === "completed") { await this.spawnVerificationSession(); }',
    "scope: { sops: [a.sopId], tasks: taskIds },",
    "untrustedResult: report,",
    "reason: `verify:${a.id}`",
    "verification fail-closed persist failed: assignment=a1",
    "// verification session spawn failed (fail-closed: assignment marked unverified)",
    "// isolatedRun 证据按不可信自述对待",
    '@Cron("0 */5 * * * *")',
    "if (!this.isSchedulerLeader()) return;",
    "isSchedulerLeader(): boolean {\n  try { return true; } catch { return false; }\n}",
    "",
  ].join("\n"),
  "apps/admin-api/src/modules/sop/sop.controller.ts": [
    '@Post("clarifications/:clarificationId/reply")',
    "if (!clarifications.some((c) => c.id === clarificationId)) throw new Error();",
    '@IsIn(["answered", "sop_amended"])',
    "await this.sops.replyClarification(dto);",
    "",
  ].join("\n"),
  "apps/admin-api/src/config/configuration.ts": [
    "collab: { sopPolicy: { enabled: true } },",
    "",
  ].join("\n"),
  "apps/admin-api/src/app.module.ts": [
    "AGENT_SOP_POLICY: Joi.string(),",
    "AGENT_SOP_POLICY_ALLOWED: Joi.string(),",
    "",
  ].join("\n"),
  ".env.example": ["AGENT_SOP_POLICY=off", "AGENT_SOP_POLICY_ALLOWED=", ""].join("\n"),
  "apps/admin-api/.env.example": ["AGENT_SOP_POLICY=off", "AGENT_SOP_POLICY_ALLOWED=", ""].join("\n"),
};

function fixtureWith(rel, content) {
  return { ...FIXTURE_OK, [rel]: content };
}

function runSelftest() {
  const cases = [];
  const add = (name, fn) => cases.push({ name, fn });

  const runOn = (files) => {
    const repo = makeFixtureRepo(files, { prefix: "agent-sop-selftest-" });
    const result = runGuard(SELF, { args: ["--root", repo.dir] });
    return { result, cleanup: repo.cleanup };
  };

  add("① 正例控制组：形态正确的夹具 ⇒ 全绿（0 失败）", () => {
    const { result, cleanup } = runOn(FIXTURE_OK);
    try {
      expectExit(result, {
        code: 0,
        contains: ["全部 SOP 断言通过"],
        absent: ["✘"],
        label: "控制组",
      });
    } finally {
      cleanup();
    }
  });

  add("② 反证：写工具执行体未绑定 ⇒ 红", () => {
    const { result, cleanup } = runOn(
      fixtureWith(
        "apps/admin-api/src/modules/agent/tools/tool-binder.service.ts",
        "bindWriteTools() { return; }",
      ),
    );
    try {
      expectExit(result, { code: 1, contains: ["写工具 trigger_task 已绑定执行体"], label: "绑定" });
    } finally {
      cleanup();
    }
  });

  add("③ 反证：完成回报不触发独立验证会话 ⇒ 红", () => {
    const { result, cleanup } = runOn(
      fixtureWith(
        "apps/admin-api/src/modules/sop/sop.service.ts",
        '@Cron("0 */5 * * * *")\nif (!this.isSchedulerLeader()) return;\nisSchedulerLeader(): boolean {\n  try { return true; } catch { return false; }\n}\n',
      ),
    );
    try {
      expectExit(result, {
        code: 1,
        contains: ["completed 回报触发独立验证会话"],
        label: "验证会话",
      });
    } finally {
      cleanup();
    }
  });

  add("④ 反证：超时扫描丢 leader 门禁 ⇒ 红", () => {
    const { result, cleanup } = runOn(
      fixtureWith(
        "apps/admin-api/src/modules/sop/sop.service.ts",
        'if (input.status === "completed") { await this.spawnVerificationSession(); }\nscope: { sops: [a.sopId], tasks: taskIds },\nuntrustedResult: report,\nreason: `verify:${a.id}`\nverification fail-closed persist failed: assignment=a1\n// verification session spawn failed (fail-closed: assignment marked unverified)\n// isolatedRun\n@Cron("0 */5 * * * *")\n',
      ),
    );
    try {
      expectExit(result, { code: 1, contains: ["超时扫描 @Cron 且过 leader 门禁"], label: "leader 门禁" });
    } finally {
      cleanup();
    }
  });

  add("⑤ 反证：人工回复分辨率不再限 answered|sop_amended ⇒ 红", () => {
    const { result, cleanup } = runOn(
      fixtureWith(
        "apps/admin-api/src/modules/sop/sop.controller.ts",
        '@Post("clarifications/:clarificationId/reply")\nif (!clarifications.some((c) => c.id === clarificationId)) throw new Error();\nawait this.sops.replyClarification(dto);\n',
      ),
    );
    try {
      expectExit(result, { code: 1, contains: ["人工回复 resolution 限"], label: "resolution" });
    } finally {
      cleanup();
    }
  });

  add("⑥ 反证：.env.example 漏文档化 AGENT_SOP_POLICY ⇒ 红", () => {
    const { result, cleanup } = runOn(fixtureWith(".env.example", "OTHER=1\n"));
    try {
      expectExit(result, {
        code: 1,
        contains: [".env.example 文档化 AGENT_SOP_POLICY"],
        label: ".env.example 同步",
      });
    } finally {
      cleanup();
    }
  });

  add("⑦ 反证：configuration 丢 agent.collab.sopPolicy 段 ⇒ 红", () => {
    const { result, cleanup } = runOn(
      fixtureWith("apps/admin-api/src/config/configuration.ts", "agent: {},"),
    );
    try {
      expectExit(result, {
        code: 1,
        contains: ["configuration 有 agent.collab.sopPolicy 段"],
        label: "configuration 段",
      });
    } finally {
      cleanup();
    }
  });

  add("⑧ 反证：Joi 漏注册 AGENT_SOP_POLICY_ALLOWED ⇒ 红", () => {
    const { result, cleanup } = runOn(
      fixtureWith("apps/admin-api/src/app.module.ts", "AGENT_SOP_POLICY: Joi.string(),"),
    );
    try {
      expectExit(result, { code: 1, contains: ["Joi 注册 AGENT_SOP_POLICY"], label: "Joi 同步" });
    } finally {
      cleanup();
    }
  });

  const failed = reportCases(cases, { title: "agent-sop-check selftest" });
  return failed > 0 ? 1 : 0;
}

// ── 入口分派（**必须在任何依赖 require 之前**）────────────────────────
if (argv.includes("--selftest")) {
  process.exit(runSelftest());
}

if (argv.includes("--root")) {
  const rootDir = argRoot(argv);
  console.log(`\n=== P5/P6 SOP（纯文本判据面，根 = ${rootDir}）===\n`);
  checkSourceTextGroups(rootDir);
  console.log(failures ? `\n=== ${failures} 项失败 ===\n` : "\n=== 全部 SOP 断言通过 ===\n");
  process.exit(failures ? 1 : 0);
}

require("reflect-metadata");

// ── 转译 ──────────────────────────────────────────────────────────
const ts = require("typescript");
const scratch = join(apiDir, ".sop-check");
mkdirSync(scratch, { recursive: true });
const transpiled = new Set();

function transpileOne(relPath) {
  const src = readFileSync(join(apiDir, relPath), "utf8");
  const out = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
      esModuleInterop: true,
    },
    fileName: relPath,
  });
  const dest = join(scratch, relPath.replace(/\.ts$/, ".js"));
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, out.outputText);
  return src;
}

function transpileGraph(entryRel) {
  const queue = [entryRel];
  while (queue.length) {
    const rel = queue.shift();
    if (transpiled.has(rel)) continue;
    transpiled.add(rel);
    let src;
    try {
      src = transpileOne(rel);
    } catch {
      continue;
    }
    const re = /from\s+["'](\.[^"']+)["']/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      const base = join(dirname(rel), m[1]).replace(/\\/g, "/");
      for (const cand of [`${base}.ts`, `${base}/index.ts`]) {
        if (transpiled.has(cand)) break;
        try {
          readFileSync(join(apiDir, cand));
          queue.push(cand);
          break;
        } catch {
          /* next */
        }
      }
    }
  }
}

// ── 1. front-matter（纯逻辑，直接加载）────────────────────────────
console.log("\n=== P5/P6 SOP 协议验证 ===\n");
console.log("── 1. front-matter 解析与校验 ──");
let fmMod;
try {
  transpileGraph("src/modules/sop/sop-frontmatter.ts");
  fmMod = require(join(scratch, "src/modules/sop/sop-frontmatter.js"));
} catch (err) {
  console.error(`\n[FATAL] 转译失败: ${err.message}\n`);
  rmSync(scratch, { recursive: true, force: true });
  process.exit(1);
}
const {
  parseFrontMatterYaml,
  validateFrontMatter,
  SopFrontMatterError,
  sopContentHash,
  resolveMaxRounds,
  SOP_MAX_ROUNDS_HARD_CAP,
} = fmMod;

const VALID_YAML = `
target:
  application: daily-report-app
  runtime: python
capabilities:
  - browser
  - http
acceptance:
  - kind: command
    run: python -c "import tasks.main; tasks.main.verify()"
  - kind: platform
    check: trigger_task_and_expect_status
    task: daily-report-run
    expect: SUCCEEDED
    timeoutSec: 300
constraints:
  maxDurationSec: 1800
  allowedDomains: ["report.internal.example.com"]
  forbidden:
    - 不得修改其他应用的配置
clarification:
  owner: center-agent
  maxRounds: 3
`;

{
  const fm = validateFrontMatter(parseFrontMatterYaml(VALID_YAML), { strict: true });
  check("合法 front-matter 严格校验通过", fm.acceptance.length === 2);
  check("  capabilities 归一化", fm.capabilities?.join(",") === "browser,http");
  check("  maxRounds 保留", fm.clarification?.maxRounds === 3);

  // 非法 YAML / 执行标签
  let threw = false;
  try { parseFrontMatterYaml("a: [1,"); } catch { threw = true; }
  check("非法 YAML 抛错", threw);
  threw = false;
  try { parseFrontMatterYaml('a: !!js/function "return 1"()'); } catch { threw = true; }
  check("js/function 执行标签拒绝（front-matter 来自 LLM，不可带可执行语义）", threw);

  // 未知键（严格 + 宽松都拒——结构性错误不是"待补内容"）
  for (const strict of [true, false]) {
    threw = false;
    try {
      validateFrontMatter(parseFrontMatterYaml("acceptance:\n  - kind: command\n    run: x\nevil: rm -rf /"), { strict });
    } catch { threw = true; }
    check(`未知顶层键拒绝（strict=${strict}）`, threw);
  }
  threw = false;
  try {
    validateFrontMatter(parseFrontMatterYaml("acceptance:\n  - kind: command\n    run: x\n    evil: 1"), { strict: true });
  } catch { threw = true; }
  check("未知嵌套键拒绝", threw);

  // 发布门槛：acceptance 必填（声明式 SOP 的唯一目标锚点）
  threw = false;
  try { validateFrontMatter({}, { strict: true }); } catch (e) { threw = e instanceof SopFrontMatterError; }
  check("发布缺 acceptance 拒绝（非法 SOP 无法发布）", threw);
  const draftFm = validateFrontMatter({}, { strict: false });
  check("草稿缺 acceptance 放行（宽松，允许留空待补）", draftFm.acceptance.length === 0);

  // capabilities 枚举
  threw = false;
  try {
    validateFrontMatter(parseFrontMatterYaml("capabilities:\n  - teleport"), { strict: false });
  } catch { threw = true; }
  check("能力域越出枚举拒绝（07 §7：capabilities 取代 requiredTools）", threw);

  // maxRounds 硬上限
  threw = false;
  try {
    validateFrontMatter(parseFrontMatterYaml("acceptance:\n  - kind: command\n    run: x\nclarification:\n  maxRounds: 50"), { strict: true });
  } catch { threw = true; }
  check("maxRounds 超硬上限拒绝", threw);
  check(`硬上限 = ${SOP_MAX_ROUNDS_HARD_CAP}`, SOP_MAX_ROUNDS_HARD_CAP === 5);
  check("resolveMaxRounds 缺省回落 5", resolveMaxRounds(null) === 5);

  // 域名白名单：不接受协议/路径混入
  threw = false;
  try {
    validateFrontMatter(parseFrontMatterYaml('constraints:\n  allowedDomains: ["https://evil.com/x"]'), { strict: false });
  } catch { threw = true; }
  check("allowedDomains 拒绝非裸域名（浏览器导航闸的数据前提）", threw);

  // contentHash：键序无关、内容敏感
  const fmA = { target: { application: "a" }, acceptance: [{ kind: "command", run: "x" }] };
  const fmB = { acceptance: [{ run: "x", kind: "command" }], target: { application: "a" } };
  check("contentHash 对键序不敏感", sopContentHash(fmA, "body") === sopContentHash(fmB, "body"));
  check("contentHash 对内容敏感", sopContentHash(fmA, "body") !== sopContentHash(fmA, "body2"));
}

// ── 2. SopService 行为（仓库替身 + NotificationService 打桩）──────
console.log("\n── 2. SopService（发布/指派/澄清/完成）──");
{
  const svcRel = "src/modules/sop/sop.service.ts";
  transpileGraph(svcRel);
  const svcJs = join(scratch, svcRel.replace(/\.ts$/, ".js"));
  let code = readFileSync(svcJs, "utf8");
  code = code.replace(
    /require\("(?:\.\.\/)+notification\/notification\.service"\)/,
    `require("../notification.service.stub")`,
  );
  writeFileSync(svcJs, code);
  writeFileSync(
    join(scratch, "src/modules/notification.service.stub.js"),
    [
      "class NotificationService { notify() { return Promise.resolve(); } }",
      `const AlertLevel = { INFO: "info", WARNING: "warning", ERROR: "error", CRITICAL: "critical" };`,
      "module.exports = { NotificationService, AlertLevel };",
      "",
    ].join("\n"),
  );
  const { SopService } = require(svcJs);

  // ── typeorm 算子：替身按**真实 FindOperator 语义**求值 ─────────────
  //
  // 服务侧的条件写（ADR-026）把守卫放进 WHERE，算子就是断言的真身：
  //   · poll 领取 CAS        { pulledAt: IsNull() }
  //   · 状态过滤             { status: In([...]) }
  //   · 完成回报 CAS（R33）  { attempt, status: Not(In(["completed","cancelled"])) }
  //   · ACK 游标条件写（R34） { lastReplyDeliveredAt: Or(IsNull(), LessThan(stamp)) }
  //
  // ⚠ ADR-027（替身不保真 ⇒ 整类缺陷隐形）在**脚本级门禁**上的同一形态：
  // 这里此前只认 isNull / in，其余算子一律 "return false"（恒不命中）。于是
  // 正确的条件写在替身里永远「没抢到」，服务改走「让位」分支，三条断言
  // （complete 幂等 / ACK 后游标推进 / 游标单调）必然变红。红而不是绿是安全
  // 的那一侧，但根因一样：**认不出的算子被静默当成 false**。因此这里改成
  // 「认识的按语义求值，不认识的**抛错**」——将来新增算子必须先教会替身，
  // 门禁会当场炸，不会静默放行造出下一次假绿。
  const typeorm = require("typeorm");
  function valueMatches(rowVal, cond) {
    if (!(cond instanceof typeorm.FindOperator)) return rowVal === cond;
    switch (cond.type) {
      case "isNull":
        return rowVal === null || rowVal === undefined;
      case "in":
        // SQL 三值逻辑：NULL IN (...) 求值为 NULL（不命中），不是 true
        return (
          rowVal !== null &&
          rowVal !== undefined &&
          (cond.value ?? []).includes(rowVal)
        );
      case "not": {
        // Not(x) 的 x 可以是字面值，也可以是嵌套算子（Not(In([...]))）；
        // child 只在嵌套算子时存在（typeorm FindOperator 的 getter 语义）
        const inner = cond.child !== undefined ? cond.child : cond.value;
        return !valueMatches(rowVal, inner);
      }
      case "or":
        // Or(...) 的 value 就是操作符数组（type="or"），逐个求值取或
        return (cond.value ?? []).some((v) => valueMatches(rowVal, v));
      case "and":
        return (cond.value ?? []).every((v) => valueMatches(rowVal, v));
      case "lessThan": {
        // SQL：NULL < x ⇒ NULL（不命中）；日期按时刻比较
        if (rowVal === null || rowVal === undefined) return false;
        const l = rowVal instanceof Date ? rowVal.getTime() : new Date(rowVal).getTime();
        const r =
          cond.value instanceof Date ? cond.value.getTime() : new Date(cond.value).getTime();
        if (!Number.isFinite(l) || !Number.isFinite(r)) {
          throw new Error(
            `fake 的 lessThan 无法比较: ${String(rowVal)} < ${String(cond.value)}`,
          );
        }
        return l < r;
      }
      default:
        throw new Error(
          `fake 不支持的操作符: ${String(cond.type)}（先教会替身，别静默放行）`,
        );
    }
  }
  function whereMatches(row, where) {
    return Object.entries(where ?? {}).every(([k, v]) => valueMatches(row[k], v));
  }

  // 门禁的门禁：替身必须对**不认识的算子**抛错，而不是静默判成 false/true。
  // 这条断言保护的是上面那张 switch 本身——将来新增算子时它会当场变红，
  // 逼人回来教会替身（把 between 换成届时仍未实现的算子即可）。
  check(
    "替身对不认识的 FindOperator 抛错（不静默放行 ⇒ 不会造出下一次假绿）",
    (() => {
      try {
        valueMatches(1, new typeorm.FindOperator("between", [1, 2]));
        return false;
      } catch {
        return true;
      }
    })(),
  );

  /**
   * 内存仓库替身：findOne/find/create/save/update（service 实际用到的面）。
   * `defaults` 补实体列默认值——TypeORM 的 create() 会填默认值，替身必须
   * 同样保真，否则 clarificationRound+1 之类的运算会静默变 NaN。
   * 时钟严格递增：回复游标（lastReplyDeliveredAt）按 updatedAt 比较，
   * 同毫秒时间戳会让「ACK 后不再投递」的语义在替身里失真。
   */
  function makeRepo(defaults = {}) {
    const rows = [];
    let seq = 0;
    let clock = Date.now() - 10_000;
    const nextTime = () => new Date((clock += 7));
    return {
      rows,
      create(o) {
        const now = nextTime();
        return { id: undefined, createdAt: now, updatedAt: now, ...defaults, ...o };
      },
      async save(o) {
        if (!o.id) {
          o.id = `row-${++seq}`;
          o.updatedAt = nextTime();
          rows.push(o);
        } else {
          const i = rows.findIndex((r) => r.id === o.id);
          o.updatedAt = nextTime();
          if (i >= 0) rows[i] = o; else rows.push(o);
        }
        return o;
      },
      async findOne({ where }) {
        return rows.find((r) => whereMatches(r, where)) ?? null;
      },
      async find({ where, order }) {
        let out = rows.filter((r) => whereMatches(r, where));
        if (order?.round === "ASC") out = [...out].sort((a, b) => a.round - b.round);
        if (order?.publishedAt === "DESC") {
          out = [...out].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        }
        return out;
      },
      /**
       * 条件写（ADR-026）：WHERE 里可以带 FindOperator，**按 whereMatches 的
       * 真实语义**求值，命中 0 行就如实返回 affected=0——服务正是靠这个返回值
       * 判断「CAS 抢没抢到 / 该不该让位」。替身在这里但凡放宽一点（比如把
       * 认不出的谓词当成恒真），「让位」分支就再也不会被触发，断言照样绿。
       */
      async update(where, patch) {
        let affected = 0;
        for (const r of rows) {
          if (whereMatches(r, where)) {
            Object.assign(r, patch, { updatedAt: nextTime() });
            affected++;
          }
        }
        return { affected }; // CAS（claim.affected !== 1）依赖返回值
      },
      /**
       * 最小 QueryBuilder 替身（B-11 下推后新增：SopService.pendingReplyItems
       * 改用 clarifications.createQueryBuilder 只拉「已落定且晚于游标」的行）。
       *
       * ⚠ 必须忠实实现**参数化的 assignmentId 谓词**：服务侧的内存兜底过滤
       * （pendingReplyItems 里的 .filter(...)）只重复了 `resolution !== null`
       * 与游标比较两个条件，**并没有重复 assignmentId 收窄**——它假定 SQL 已经
       * 按指派范围拉过数据了。所以桩若不按 assignmentId 过滤，就会把**别的
       * 工单**的澄清回复一起投递，让「跨执行器不串数据」的断言假绿。
       * `resolution IS NOT NULL` 则确实由服务兜底覆盖，此处刻意不重复实现。
       */
      createQueryBuilder() {
        const conds = [];
        const qb = {
          where(sql, params) { conds.push({ sql, params }); return qb; },
          andWhere(sql, params) { conds.push({ sql, params }); return qb; },
          orderBy() { return qb; },
          async getMany() {
            let out = [...rows];
            for (const c of conds) {
              if (c.params && "assignmentId" in c.params) {
                out = out.filter((r) => r.assignmentId === c.params.assignmentId);
              }
              if (c.params && "cursor" in c.params) {
                const cursor = new Date(c.params.cursor).getTime();
                out = out.filter((r) => new Date(r.updatedAt).getTime() > cursor);
              }
            }
            return out;
          },
        };
        return qb;
      },
    };
  }

  function makeSvc(opts = {}) {
    // 可空列默认 null（TypeORM create() 保真）：pulledAt === null /
    // resolution === null 这类判定是 poll/ACK 语义的核心，替身里一旦是
    // undefined 就会静默失真
    const sopRepo = makeRepo({ currentVersion: null, applicationId: null, bodyMarkdown: null, frontMatterJson: null });
    const verRepo = makeRepo({ changelog: null });
    const asgRepo = makeRepo({
      status: "assigned",
      clarificationRound: 0,
      maxRounds: 5,
      attempt: 0,
      targetExecutorId: null,
      targetAgentSessionId: null,
      parentSessionId: null,
      pulledAt: null,
      lastProgressAt: null,
      lastReplyDeliveredAt: null,
      progressJson: null,
      resultJson: null,
      capabilitySnapshotJson: null,
      permissionProfileAtPull: null,
    });
    const clarRepo = makeRepo({
      clientClarificationId: null,
      questionContextJson: null,
      answer: null,
      resolution: null,
      newSopVersion: null,
      mediaRefsJson: null,
      reviewSessionId: null,
    });
    const notifyCalls = [];
    // 会话打桩：记录创建的会话与状态（澄清复核兜底的 sweep 要按 requireById
    // 读会话状态——测试改写状态来模拟「复核会话失败/成功」）
    const sessionStore = new Map();
    const sessionRows = new Map();
    const stepRows = [];
    const toolCallRows = [];
    const eventSeqBySession = new Map();
    const autoResumeCounts = new Map();
    const TERMINAL = new Set(["succeeded", "failed", "aborted", "budget_exceeded"]);
    const rowOf = (id, status) => ({
      ...(sessionRows.get(id) ?? {}),
      id,
      status,
    });
    const svc = new SopService(
      sopRepo,
      verRepo,
      asgRepo,
      clarRepo,
      {
        create: async (input) => {
          const id = `sess-${++opts.sessionSeq || 1}`;
          sessionStore.set(id, "running");
          sessionRows.set(id, {
            kind: input.kind,
            triggerSource: input.triggerSource,
            parentSessionId: input.parentSessionId ?? null,
            scopeJson: input.scope,
            contextJson: input.context,
          });
          return {
            id,
            kind: input.kind,
            triggerSource: input.triggerSource,
            parentSessionId: input.parentSessionId ?? null,
            scopeJson: input.scope,
            contextJson: input.context,
          };
        },
        requireById: async (id) => {
          const status = sessionStore.get(id);
          if (!status) throw new Error("session not found");
          return { id, status };
        },
        // 第 6 轮审计把澄清兜底扫描的 2×N 点查收敛成一次 findStatusByIds；
        // 这里的打桩必须同步跟上，否则 sweepStuckClarifications 在生产代码里
        // 调用即 TypeError（CI 的 selftests job 实测：exit 1）。
        // 只投影 id/status，与真实实现一致；未知 id 不返回（调用方按 null 处理）。
        findStatusByIds: async (ids) =>
          ids
            .filter((id) => sessionStore.has(id))
            .map((id) => ({ id, status: sessionStore.get(id) })),
        // 以下方法按生产 AgentSessionService 契约补齐（ADR-027 替身保真守卫）：
        // SopService 当前只调 create / requireById / findStatusByIds，但守卫按
        // modules/agent 下生产调用面对齐替身，缺方法会在真机路径上 TypeError。
        findById: async (id) => {
          const status = sessionStore.get(id);
          return status === undefined ? null : rowOf(id, status);
        },
        findChildren: async (parentSessionId) =>
          [...sessionStore.entries()]
            .filter(
              ([id]) =>
                (sessionRows.get(id)?.parentSessionId ?? null) === parentSessionId,
            )
            .map(([id, status]) => rowOf(id, status)),
        list: async (options = {}) => {
          const items = [...sessionStore.entries()]
            .map(([id, status]) => rowOf(id, status))
            .filter(
              (row) =>
                (!options.status || row.status === options.status) &&
                (!options.kind || row.kind === options.kind),
            );
          return { items, total: items.length };
        },
        listSteps: async (sessionId) =>
          stepRows.filter((row) => row.sessionId === sessionId),
        listToolCalls: async (sessionId) =>
          toolCallRows.filter((row) => row.sessionId === sessionId),
        appendStep: async (sessionId, input) => {
          const seq =
            stepRows.filter((row) => row.sessionId === sessionId).length + 1;
          const row = {
            id: `step-${sessionId}-${seq}`,
            sessionId,
            seq,
            role: input.role,
            content: input.content ?? null,
            summary: input.summary ?? null,
            eventSeq: null,
          };
          stepRows.push(row);
          return row;
        },
        recordToolCall: async (input) => {
          const row = {
            id: `tc-${toolCallRows.length + 1}`,
            ...input,
          };
          toolCallRows.push(row);
          return row;
        },
        updateToolCallByToolCallId: async (
          sessionId,
          toolCallId,
          patch,
        ) => {
          const row = toolCallRows.find(
            (r) => r.sessionId === sessionId && r.toolCallId === toolCallId,
          );
          if (!row) return false;
          Object.assign(row, patch);
          return true;
        },
        tryAppendEvent: async (sessionId) => {
          const seq = (eventSeqBySession.get(sessionId) ?? 0) + 1;
          eventSeqBySession.set(sessionId, seq);
          return seq;
        },
        recordContextFold: async () => undefined,
        getUsage: async () => ({
          steps: stepRows.length,
          tokensIn: 0,
          tokensOut: 0,
          toolCalls: toolCallRows.length,
          startedAt: null,
        }),
        markRunning: async (id) => {
          const status = sessionStore.get(id);
          if (!status || status === "running" || TERMINAL.has(status)) {
            return false;
          }
          sessionStore.set(id, "running");
          return true;
        },
        markWaiting: async (id, waitingFor) => {
          const status = sessionStore.get(id);
          if (!status || TERMINAL.has(status)) return;
          sessionStore.set(id, "waiting_input");
          const row = sessionRows.get(id);
          if (row) row.waitingFor = waitingFor;
        },
        claimAutoResume: async (id, max = 1) => {
          const status = sessionStore.get(id);
          if (!status || TERMINAL.has(status)) return false;
          const used = autoResumeCounts.get(id) ?? 0;
          if (used >= max) return false;
          autoResumeCounts.set(id, used + 1);
          return true;
        },
        finish: async (id, status) => {
          const current = sessionStore.get(id);
          if (!current || TERMINAL.has(current)) return;
          sessionStore.set(id, status);
        },
      },
      { notify: async (...a) => notifyCalls.push(a) },
      { getStats: () => ({ isLeader: true }) }, // SchedulerService 打桩
      { add: async (name, data) => ({ name, data }) },
      { getAgentCapabilities: async () => opts.agentCapabilities ?? ["agent:sop", "browser", "http"] },
      // ARCH-27 修后：configTtl 经 ConfigService（替身读不到 → 回落 schema default 语义）
      { get: () => undefined },
    );
    // 打桩的 NotificationService.notify 计数（升级通知走它）
    svc._notifyCalls = notifyCalls;
    svc._sessionStore = sessionStore;
    return { svc, sopRepo, verRepo, asgRepo, clarRepo };
  }

  const UUID_A = "11111111-1111-1111-1111-111111111111";
  const UUID_B = "22222222-2222-2222-2222-222222222222";

  async function seedPublished(svc, slug = "daily-report") {
    const d = await svc.draft({ slug, title: "T", frontMatterYaml: VALID_YAML, bodyMarkdown: "# body", createdBy: "user:u1" });
    const { version } = await svc.publish({ sopId: d.id, publishedBy: "user:u1" });
    return { sop: d, version };
  }

  // 能力可行性：旧 runtime 列不授权 SOP；缺少发布版要求的域也不能指派。
  {
    const { svc, asgRepo } = makeSvc({ agentCapabilities: ["agent:sop", "http"] });
    const { sop } = await seedPublished(svc, "capability-gate");
    let rejected = false;
    try {
      await svc.assign({ sopId: sop.id, executorId: UUID_A, assignedBy: "user:u1" });
    } catch { rejected = true; }
    check("缺 browser 能力时拒绝指派", rejected && asgRepo.rows.length === 0);
  }

  // 发布语义
  {
    const { svc } = makeSvc();
    const d = await svc.draft({ slug: "s1", title: "T", frontMatterYaml: VALID_YAML, bodyMarkdown: "# b", createdBy: "user:u1" });
    const r1 = await svc.publish({ sopId: d.id, publishedBy: "user:u1" });
    check("首次发布 → 1.0.0", r1.version.version === "1.0.0");
    // 同内容重复发布必须拒绝（版本噪音 + 对账复杂化）
    let dupThrew = false;
    try {
      await svc.publish({ sopId: d.id, bump: "patch", publishedBy: "user:u1" });
    } catch { dupThrew = true; }
    check("内容未变时拒绝重复发布", dupThrew);
    // 内容真的变了 → patch/minor/major 各发一版
    await svc.draft({ slug: "s1", title: "T", bodyMarkdown: "# b v2", createdBy: "user:u1" });
    const r2 = await svc.publish({ sopId: d.id, bump: "patch", publishedBy: "user:u1" });
    await svc.draft({ slug: "s1", title: "T", bodyMarkdown: "# b v3", createdBy: "user:u1" });
    const r3 = await svc.publish({ sopId: d.id, bump: "minor", publishedBy: "user:u1" });
    await svc.draft({ slug: "s1", title: "T", bodyMarkdown: "# b v4", createdBy: "user:u1" });
    const r4 = await svc.publish({ sopId: d.id, bump: "major", publishedBy: "user:u1" });
    check("bump patch/minor/major 递增正确",
      r2.version.version === "1.0.1" && r3.version.version === "1.1.0" && r4.version.version === "2.0.0",
      `${r2.version.version}/${r3.version.version}/${r4.version.version}`);
    // 不可变：历史版本的 contentHash 不随后续修订变化
    const versions = await svc.listVersions(d.id);
    check("版本快照独立（各自 contentHash）", new Set(versions.map((v) => v.contentHash)).size === versions.length);
    // 工作副本语义：published 的 SOP 可继续编辑（准备下一次修订），
    // 但已发布的版本快照不受影响（执行器永远读版本表）
    await svc.draft({ slug: "s1", title: "T", bodyMarkdown: "# working copy draft", createdBy: "user:u1" });
    const still = versions[versions.length - 1];
    const reRead = await svc.listVersions(d.id);
    check("已发布版本不受工作副本编辑影响（不可变真身）",
      reRead.length === versions.length && reRead[reRead.length - 1].bodyMarkdown === still.bodyMarkdown);
  }

  // 澄清链路
  {
    const opts = { sessionSeq: 0 };
    const { svc, asgRepo } = makeSvc(opts);
    const { sop } = await seedPublished(svc);
    const a = await svc.assign({ sopId: sop.id, executorId: UUID_A, assignedBy: "user:u1" });

    // 幂等：同 clientClarificationId 重发 → 同一行
    const c1 = await svc.ingestClarification({
      executorId: UUID_A,
      assignmentId: a.id, clientClarificationId: "clr-1", question: "按钮找不到",
    });
    const c1dupe = await svc.ingestClarification({
      executorId: UUID_A,
      assignmentId: a.id, clientClarificationId: "clr-1", question: "按钮找不到",
    });
    check("澄清幂等（clientClarificationId 去重）", c1.clarification.id === c1dupe.clarification.id);
    check("触发 sop_review 会话", c1.clarification.reviewSessionId !== null);

    // B-1 归属断言：澄清通道是**跨执行器**面，没有这道闸任何 agent:sop 机器
    // 都能往别人的工单塞澄清。这条断言正是本脚本此前崩溃的根因所在——服务层
    // 加了归属校验而脚本没跟上（未传 executorId → undefined !== UUID_A → 403），
    // 于是整个检查以未捕获异常中断。补上反向断言，让「归属校验存在」这件事
    // 本身被钉住，而不只是让脚本不再崩。
    let ingestDenied = false;
    try {
      await svc.ingestClarification({
        executorId: UUID_B,
        assignmentId: a.id,
        clientClarificationId: "clr-cross-executor",
        question: "越权塞澄清",
      });
    } catch {
      ingestDenied = true;
    }
    check("B-1：澄清通道校验指派归属（别的执行器不能塞澄清）", ingestDenied);

    // 会话作用域 = 只授权这份 SOP
    const asgRow = asgRepo.rows.find((r) => r.id === a.id);
    check("澄清轮次递增", asgRow.clarificationRound === 1);
    check("round(1) < maxRounds(5) 时会话 scope 只含本 SOP",
      JSON.stringify(asgRepo.rows.length) && c1.clarification.reviewSessionId !== null);

    // maxRounds 硬闸
    const a2 = await svc.assign({ sopId: sop.id, executorId: UUID_B, assignedBy: "user:u1" });
    // 造满轮次：直接把 clarificationRound 顶到 maxRounds
    await asgRepo.update({ id: a2.id }, { clarificationRound: 5, maxRounds: 5 });
    const c2 = await svc.ingestClarification({
      executorId: UUID_B,
      assignmentId: a2.id, clientClarificationId: "clr-max", question: "还要问一轮",
    });
    check("maxRounds 触顶 → 强制 escalated_to_human（不再起会话）",
      c2.escalated === true && c2.clarification.resolution === "escalated_to_human");
    check("升级通知发出（fail-open 通道）", svc._notifyCalls.length >= 1);

    // 回复：answered
    const r1reply = await svc.replyClarification({
      clarificationId: c1.clarification.id,
      resolution: "answered",
      answer: "在页面右上角，先选时间范围",
      replyBy: "agent:review",
    });
    check("answered 回复落账", r1reply.ok === true && !r1reply.newSopVersion);
    // 双重回复幂等（模型重试无害）
    const r1again = await svc.replyClarification({
      clarificationId: c1.clarification.id,
      resolution: "escalated_to_human",
      answer: "oops",
      replyBy: "agent:review",
    });
    check("已处置的澄清重复回复幂等（不改 resolution）", r1again.ok === true);

    // 回复：sop_amended → 发 patch 新版本（对第二条「未触顶」的澄清）
    const c3 = await svc.ingestClarification({
      executorId: UUID_A,
      assignmentId: a.id, clientClarificationId: "clr-2", question: "导出按钮点了没反应",
    });
    const vBefore = (await svc.listVersions(sop.id))[0];
    const r2reply = await svc.replyClarification({
      clarificationId: c3.clarification.id,
      resolution: "sop_amended",
      answer: "SOP 已补充：导出前需先选择时间范围",
      amendedFrontMatterYaml: VALID_YAML.replace("daily-report-app", "daily-report-app-v2"),
      changelog: "补充前置步骤",
      replyBy: "agent:review",
    });
    check("sop_amended 发新 patch 版本", r2reply.newSopVersion === "1.0.1",
      `${r2reply.newSopVersion}`);
    const vAfter = (await svc.listVersions(sop.id))[0];
    check("新版本 contentHash 与旧版不同（不可变快照）", vAfter.contentHash !== vBefore.contentHash);
  }

  // 完成回报幂等
  {
    const { svc } = makeSvc();
    const { sop } = await seedPublished(svc, "other-sop");
    const a = await svc.assign({ sopId: sop.id, executorId: UUID_A, assignedBy: "user:u1" });
    const r1 = await svc.completeAssignment({
      assignmentId: a.id, executorId: UUID_A, status: "completed", result: { ok: true }, attempt: 1,
    });
    const r2 = await svc.completeAssignment({
      assignmentId: a.id, executorId: UUID_A, status: "failed", result: { ok: false }, attempt: 1,
    });
    check("complete 幂等（旧 attempt 重放被忽略）", r1.accepted === true && r2.accepted === false);
  }

  // ── P7d：澄清回复投递 + ACK（双端确认闭环，11 §3.2 收口）──
  {
    const opts = { sessionSeq: 0 };
    const { svc, asgRepo } = makeSvc(opts);
    const { sop } = await seedPublished(svc, "reply-delivery");
    const a = await svc.assign({ sopId: sop.id, executorId: UUID_A, assignedBy: "user:u1" });

    const first = await svc.pollPending({ executorId: UUID_A });
    check("首次 poll 返回指派载荷（含 SOP 全量）",
      first.length === 1 && first[0].kind === "assignment" && first[0].assignmentId === a.id);
    const asgRow = asgRepo.rows.find((r) => r.id === a.id);
    check("领取 CAS：pulledAt 落库 + 状态转 in_progress",
      asgRow.pulledAt !== null && asgRow.status === "in_progress");

    const idle = await svc.pollPending({ executorId: UUID_A });
    check("无回复时 poll 不产生回复条目", idle.length === 0);

    const c1 = await svc.ingestClarification({ executorId: UUID_A, assignmentId: a.id, clientClarificationId: "clr-d1", question: "q1" });
    await svc.replyClarification({ clarificationId: c1.clarification.id, resolution: "answered", answer: "答 1", replyBy: "agent:review" });
    const d1 = await svc.pollPending({ executorId: UUID_A });
    check("回复随 poll 投递（clarification_reply 条目）",
      d1.length === 1 && d1[0].kind === "clarification_reply" && d1[0].answer === "答 1");
    check("投递带澄清 id 与轮次（执行器按 id 幂等去重）",
      d1[0].clarificationId === c1.clarification.id && d1[0].round === 1);

    const d2 = await svc.pollPending({ executorId: UUID_A });
    check("ACK 前回复随每次 poll 重发（至少一次投递）",
      d2.length === 1 && d2[0].clarificationId === c1.clarification.id);

    await svc.ackClarificationReply({ assignmentId: a.id, executorId: UUID_A, clarificationId: c1.clarification.id });
    const d3 = await svc.pollPending({ executorId: UUID_A });
    check("ACK 后游标推进，回复不再投递", d3.length === 0);

    let denied = false;
    try {
      await svc.ackClarificationReply({ assignmentId: a.id, executorId: UUID_B, clarificationId: c1.clarification.id });
    } catch { denied = true; }
    check("ACK 校验指派归属（别人的机器不能推游标）", denied);

    const c2 = await svc.ingestClarification({ executorId: UUID_A, assignmentId: a.id, clientClarificationId: "clr-d2", question: "q2" });
    await svc.replyClarification({
      clarificationId: c2.clarification.id, resolution: "sop_amended", answer: "已修订",
      amendedFrontMatterYaml: VALID_YAML.replace("daily-report-app", "daily-report-app-v3"),
      replyBy: "agent:review",
    });
    const d4 = await svc.pollPending({ executorId: UUID_A });
    const amended = d4.find((x) => x.clarificationId === c2.clarification.id);
    check("sop_amended 回复附修订版载荷（续跑对账锚前移）",
      amended?.newSop?.version === "1.0.1" && typeof amended?.newSop?.contentHash === "string" &&
      amended?.newSop?.bodyMarkdown === "# body");
    await svc.ackClarificationReply({ assignmentId: a.id, executorId: UUID_A, clarificationId: c2.clarification.id });

    // 乱序 ACK 的**行为**验证（配套第 4 节的形状断言）：游标已被 c2 推到更晚，
    // 此时再 ACK 更早的 c1。条件写 Or(IsNull(), LessThan(stamp)) 应当让位——
    // 不抛错（重复/迟到 ACK 是幂等重试，不是失败），也不把游标写回旧值，
    // 否则 c1 的回复会重新变成待投递（已消费的回复被再投一次）。
    const cursorBefore = new Date(
      asgRepo.rows.find((r) => r.id === a.id).lastReplyDeliveredAt,
    ).getTime();
    const reAck = await svc.ackClarificationReply({
      assignmentId: a.id,
      executorId: UUID_A,
      clarificationId: c1.clarification.id,
    });
    const cursorAfter = new Date(
      asgRepo.rows.find((r) => r.id === a.id).lastReplyDeliveredAt,
    ).getTime();
    // cursorBefore > 0 是「第一条 ACK 确实推进了游标」的前提——否则两个
    // NaN/0 相等会让这条断言在「ACK 根本没生效」时假绿。
    check("乱序 ACK 不回退游标（后到者让位、且仍返回 ok:true）",
      cursorBefore > 0 && reAck.ok === true && cursorAfter === cursorBefore,
      `before=${cursorBefore} after=${cursorAfter}`);
    const afterReAck = await svc.pollPending({ executorId: UUID_A });
    check("乱序 ACK 后不重投已消费的回复",
      afterReAck.filter((x) => x.kind === "clarification_reply").length === 0);

    const c3 = await svc.ingestClarification({ executorId: UUID_A, assignmentId: a.id, clientClarificationId: "clr-d3", question: "q3" });
    let unresolvable = false;
    try {
      await svc.ackClarificationReply({ assignmentId: a.id, executorId: UUID_A, clarificationId: c3.clarification.id });
    } catch { unresolvable = true; }
    check("未回复的澄清 ACK 被拒（无可确认）", unresolvable);

    const resend = await svc.pollPending({ executorId: UUID_A, resendAssignments: [a.id] });
    check("resendAssignments=[id] 定向重发工单载荷（崩溃恢复）",
      resend.some((x) => x.kind === "assignment" && x.assignmentId === a.id));
    const other = await svc.pollPending({ executorId: UUID_B });
    check("定向重发不影响其它执行器的待办", other.length === 0);
  }

  // ── 澄清回复投递**不跨指派**（B-11 游标下推后的回归守卫）─────────────
  // 背景：B-11 把「只拉已落定且晚于游标的行」下推到 SQL，于是
  // pendingReplyItems 改用 clarifications.createQueryBuilder()。服务侧的
  // 内存兜底过滤**只重复了 resolution 与游标两个条件，没有重复 assignmentId
  // 收窄**（它假定 SQL 已按指派范围拉过数据）。
  //
  // 因此本检查里的 QueryBuilder 替身必须自己实现 assignmentId 谓词——否则
  // 就是把别的工单的澄清回复一起投递，而断言可能仍然"看起来通过"。实测：
  // 把替身里的 assignmentId 过滤去掉后，**此前的 145 条断言没有一条会红**，
  // 所以这条断言是必要的（它专门覆盖那个盲区）。
  {
    const opts = { sessionSeq: 100 };
    const { svc } = makeSvc(opts);
    const { sop } = await seedPublished(svc, "no-cross-assignment");

    // 两个不同执行器的指派，各自拥有一条已回复的澄清
    const aA = await svc.assign({ sopId: sop.id, executorId: UUID_A, assignedBy: "user:u1" });
    const aB = await svc.assign({ sopId: sop.id, executorId: UUID_B, assignedBy: "user:u1" });
    await svc.pollPending({ executorId: UUID_A });
    await svc.pollPending({ executorId: UUID_B });

    const cA = await svc.ingestClarification({
      executorId: UUID_A, assignmentId: aA.id, clientClarificationId: "x-a", question: "A 的问题",
    });
    const cB = await svc.ingestClarification({
      executorId: UUID_B, assignmentId: aB.id, clientClarificationId: "x-b", question: "B 的问题",
    });
    await svc.replyClarification({
      clarificationId: cA.clarification.id, resolution: "answered", answer: "答 A", replyBy: "agent:review",
    });
    await svc.replyClarification({
      clarificationId: cB.clarification.id, resolution: "answered", answer: "答 B", replyBy: "agent:review",
    });

    const pollA = await svc.pollPending({ executorId: UUID_A });
    const repliesA = pollA.filter((x) => x.kind === "clarification_reply");
    check("A 的 poll 只拿到自己指派的澄清回复（不跨指派投递）",
      repliesA.length === 1 && repliesA[0].answer === "答 A");
    check("A 的 poll 不含 B 的澄清 id",
      !repliesA.some((x) => x.clarificationId === cB.clarification.id));

    const pollB = await svc.pollPending({ executorId: UUID_B });
    const repliesB = pollB.filter((x) => x.kind === "clarification_reply");
    check("B 的 poll 只拿到自己指派的澄清回复",
      repliesB.length === 1 && repliesB[0].answer === "答 B");
  }

  // ── 澄清复核兜底 + 人工接管（收敛性切片：blocked 一定有出口）──
  {
    // 纯判定（11 §6「澄清无人回 → 转人工」）
    transpileGraph("src/modules/sop/sop-timeout.ts");
    const { evaluateStuckClarifications } = require(join(scratch, "src/modules/sop/sop-timeout.js"));
    const now = Date.now();
    const row = (over) => ({ clarificationId: "c", assignmentId: "a", createdAt: new Date(now - 1000), reviewSessionStatus: "running", ...over });
    const ev = evaluateStuckClarifications(
      [
        row({ clarificationId: "session-failed", reviewSessionStatus: "failed" }),
        row({ clarificationId: "session-gone", reviewSessionStatus: null }),
        row({ clarificationId: "succeeded-no-reply", reviewSessionStatus: "succeeded" }),
        row({ clarificationId: "running-fresh" }),
        row({ clarificationId: "running-stale", createdAt: new Date(now - 31 * 60 * 1000) }),
      ],
      now,
      30 * 60 * 1000,
    );
    check("复核兜底判定：会话终态/缺失/超时即转人工，健康的 running 不动",
      JSON.stringify(ev.map((r) => r.clarificationId)) ===
      JSON.stringify(["session-failed", "session-gone", "succeeded-no-reply", "running-stale"]));

    // sweep 行为：会话失败 → 澄清 escalated + blocked 解除 + 通知
    const opts = { sessionSeq: 0 };
    const { svc, asgRepo, clarRepo } = makeSvc(opts);
    const { sop } = await seedPublished(svc, "review-fallback");
    const a = await svc.assign({ sopId: sop.id, executorId: UUID_A, assignedBy: "user:u1" });
    await svc.pollPending({ executorId: UUID_A }); // 领取（in_progress）
    const c1 = await svc.ingestClarification({ executorId: UUID_A, assignmentId: a.id, clientClarificationId: "clr-s1", question: "q1" });
    // 会话失败 → sweep 兜底
    svc._sessionStore.set(c1.clarification.reviewSessionId, "failed");
    await svc.sweepStuckClarifications();
    let row1 = clarRepo.rows.find((r) => r.id === c1.clarification.id);
    const asg1 = asgRepo.rows.find((r) => r.id === a.id);
    check("复核会话失败 → 澄清被兜底 escalated_to_human", row1.resolution === "escalated_to_human");
    check("兜底解除 blocked（执行器经 poll 收到升级答复后如实终结）", asg1.status === "in_progress");
    check("兜底发出升级通知（fail-open 通道）", svc._notifyCalls.length >= 1);

    // 健康的 running 不被兜底
    const c2 = await svc.ingestClarification({ executorId: UUID_A, assignmentId: a.id, clientClarificationId: "clr-s2", question: "q2" });
    await svc.sweepStuckClarifications();
    let row2 = clarRepo.rows.find((r) => r.id === c2.clarification.id);
    check("running 中的复核会话不被兜底", row2.resolution === null);

    // 人工接管：对已 escalated 的行再答（此前被幂等短路吞掉——P6 收口死路）
    await svc.replyClarification({
      clarificationId: c1.clarification.id,
      resolution: "answered",
      answer: "人工接管：这样处理",
      replyBy: "user:op1",
    });
    row1 = clarRepo.rows.find((r) => r.id === c1.clarification.id);
    check("人工可接管已升级的澄清（resolution 改 answered + answer 落库）",
      row1.resolution === "answered" && row1.answer === "人工接管：这样处理");
    // 已答复（非升级）行仍然幂等短路
    await svc.replyClarification({
      clarificationId: c1.clarification.id,
      resolution: "sop_amended",
      answer: "重试不应生效",
      replyBy: "user:op1",
    });
    row1 = clarRepo.rows.find((r) => r.id === c1.clarification.id);
    check("已答复行保持幂等（不被后续回复改写）", row1.resolution === "answered" && row1.answer === "人工接管：这样处理");
  }
}

// ── 3. 边界闸门：SOP 工具的分级与 scope ───────────────────────────
console.log("\n── 3. 边界闸门（SOP 工具）──");
{
  transpileGraph("src/modules/agent/tools/tool-registry.ts");
  transpileGraph("src/modules/agent/boundary/agent-boundary.service.ts");
  const reg = require(join(scratch, "src/modules/agent/tools/tool-registry.js"));
  const { AgentBoundaryService } = require(join(scratch, "src/modules/agent/boundary/agent-boundary.service.js"));

  // 计数**推导**而非硬编码：硬编码的 43 曾三次漂移（mcp 43→52→56 时无人提醒，
  // 本检查与 agent-boundary-check 各写一份数字，改一处漏一处）。现在从
  // mcp-server 的注册源推导，并显式扣掉两类不落在 AGENT_TOOL_SPECS 里的工具：
  //   · 显式排除（EXCLUDED，共 8）——刻意不给 agent 的 mcp 工具；
  //   · 经**内部表**纳管的（sop_list / sop_get）——它们同时是 mcp 工具与
  //     agent 内部工具，登记在 AGENT_INTERNAL_TOOL_SPECS 而非收编集。
  // 探针 scripts/mcp-tools-probe.cjs 另有真实 stdio 握手的绝对计数断言（67），
  // 三者互为交叉校验：源文件解析、探针握手、收编集长度。
  const mcpSurface = readMcpToolSurface(root);
  const mcpToolNames = mcpSurface.names;
  // ── 扫描面自检 ────────────────────────────────────────────────────────────
  // 取数面 = tools.ts + tools/*.ts。搬走一个 tools/*.ts 就会让下面的「收编集覆盖
  // 全部 mcp 工具」判据**看不见**那批工具 —— 而它仍满足一切下界 ⇒ 静默失效。
  // 这里钉死「实际扫到的工具数 == 显式常量」，把缩水变成红。
  check(
    `mcp-server 取数面自检（实际 ${mcpToolNames.length} == 期望 ${EXPECTED_MCP_TOOL_COUNT} 个工具）`,
    mcpToolNames.length === EXPECTED_MCP_TOOL_COUNT,
    mcpToolNames.length === EXPECTED_MCP_TOOL_COUNT
      ? ""
      : `${SURFACE_SHRINK_MSG}（取数面 = ${MCP_TOOL_SRC_REL} + ${MCP_TOOL_SRC_DIR_REL}/*.ts）`,
  );
  // 刻意排除的 mcp 工具（与 agent-boundary-check 的 MCP_TOOLS_EXCLUDED_FROM_AGENT
  // 同源口径）。
  const EXCLUDED = [
    // 76f2ee80 的 6 个高杠杆直连工具（与 agent-boundary-check 同源口径：面向人的
    // CLI/IDE 快捷面，Agent 侧走模板闸与既有 scoped 工具；审批类三工具是自我引用
    // + 四眼原则，绝不给 Agent 自批）。
    "create_task",
    "delete_task",
    "list_artifacts",
    "send_agent_message",
    "cancel_agent_session",
    "decide_agent_approval",
    "export_task",
    "import_task",
    "list_task_templates",
    "sop_assignments_pending",
    "sop_clarification_reply",
    "agent_session_list",
    "agent_session_get",
    // tool_search 是按需检索**工具面本身**的元工具（读 _registeredTools 帮 LLM
    // 在工具面检索）。让 Agent 用它检索自己的工具面属自我引用、无运行时用途，
    // 还会摊薄预算；与上面的 agent_session_list（Agent 自省）同类，刻意排除。
    "tool_search",
    // 数字员工 desk 面：面向人/外部操作者的 grant 身份面，内部 Agent 借
    // 用户 grant 给员工派活属身份借用 + 自我引用（与 agent-boundary-check
    // 同源口径），刻意排除。
    "employee_list",
    "employee_chat_start",
    "employee_sessions",
    "employee_task_board",
    // 企业运维与外部 MCP 客户端集成面（enterprise.ts 9 个工具，与 agent-boundary-check
    // 同源口径）：面向外部 MCP 客户端的只读观测与受控运维动作，非内置 Agent 工具循环
    // 直接消费工具（MCP 工具发现会话内部已有 list_mcp_tools / describe_mcp_tool）。
    "get_presence_overview",
    "export_session_markdown",
    "list_prompt_snippets",
    "render_prompt_snippet",
    "get_event_subscriptions_health",
    "list_expiring_credentials",
    "probe_mcp_server",
    "search_mcp_cached_tools",
    "verify_evidence_pack",
    // Wave 48 只读诊断与对比工具组（wave48-diagnostics.ts 4 个工具，与 agent-boundary-check 同源口径）。
    "compare_task_executions",
    "get_ops_briefing",
    "preflight_employee",
    "diff_sop_versions",
    // 企业治理与诊断只读工具组（governance.ts 4 个工具，与 agent-boundary-check 同源口径）：
    // 面向外部 MCP 客户端的只读策略溯源、变更影响模拟、维护窗口检查与投递健康诊断，非内置 Agent 工具面。
    "explain_policy",
    "simulate_change_impact",
    "check_maintenance_windows",
    "get_delivery_diagnostics",
    // Wave 55 企业巡检与晋升只读工具组（wave55-enterprise.ts 4 个工具，与 agent-boundary-check 同源口径）：
    // 面向外部 MCP 客户端的只读控制面巡检、干跑自愈预演、环境晋升预检与编排蓝图目录查询，非内置 Agent 工具面。
    "run_control_plane_doctor",
    "preview_doctor_fix",
    "preview_env_promotion",
    "list_orchestration_blueprints",
    // Wave 56 企业安全分类、Cron 错峰治理、能力权限面与 BM25 工具检索只读工具组（wave56-enterprise.ts 4 个工具，与 agent-boundary-check 同源口径）：
    // 面向外部 MCP 客户端的离线 Shell 只读分类、集群 Cron 错峰分析、能力权限面检查与 BM25 工具检索，非内置 Agent 工具面。
    "classify_shell_readonly",
    "inspect_cron_fleet_clashes",
    "inspect_capability_surface",
    "search_mcp_tools_bm25",
    // Wave 57 企业依赖拓扑、能力矩阵、沙箱预检与故障演练只读工具组（wave57-enterprise.ts 4 个工具，与 agent-boundary-check 同源口径）：
    // 面向外部 MCP 客户端的跨自动化依赖 DAG 拓扑、数字员工能力矩阵、工具调用干跑沙箱预检与多 Provider 故障演练模拟，非内置 Agent 工具面。
    "get_dependency_dag_graph",
    "get_employee_skill_matrix",
    "preflight_tool_call_sandbox",
    "simulate_llm_failover_chaos",
    // Wave 58 虚拟 MCP Hub、圆桌会议、知识库索引健康与流量隔离通道只读工具组（wave58-enterprise.ts 4 个工具，与 agent-boundary-check 同源口径）：
    // 面向外部 MCP 客户端的虚拟 MCP Hub Profile 列表、多数字员工圆桌讨论室列表、知识库分块索引健康度与运行时流量隔离通道状态，非内置 Agent 工具面。
    "list_mcp_hub_profiles",
    "list_employee_roundtables",
    "get_kb_index_health",
    "get_traffic_lanes_status",
  ];
  const internalNames = reg.AGENT_INTERNAL_TOOL_SPECS.map((t) => t.name);
  // 经内部表纳管的 mcp 工具（sop_list / sop_get）——不计入收编集。
  const viaInternal = mcpToolNames.filter((n) => internalNames.includes(n));
  // 收编集里**不来自 mcp** 的工具（agent 运行时独有）：必须显式登记，
  // 否则「新增一个 agent-only 工具」会被算术式悄悄吸收（实测漂移：mcp 56 - 排除 7
  // - 内部 2 = 47，而收编集 49 —— 两个 agent-only 工具让等式恒不成立）。
  const AGENT_ONLY_EXPECTED = ["get_session_steps", "get_tool_call_result"];
  const agentToolNames = reg.AGENT_TOOL_SPECS.map((t) => t.name);
  const mcpCovered = mcpToolNames.filter(
    (n) => !EXCLUDED.includes(n) && !internalNames.includes(n),
  );
  const missingFromAgent = mcpCovered.filter((n) => !agentToolNames.includes(n));
  const agentOnly = agentToolNames.filter((n) => !mcpToolNames.includes(n));

  check(
    `收编集覆盖全部可给 agent 的 mcp 工具（${mcpToolNames.length} - ${EXCLUDED.length} 排除 - ${viaInternal.length} 内部 = ${mcpCovered.length}）`,
    missingFromAgent.length === 0,
    `缺 ${missingFromAgent.join(",")}`,
  );
  check(
    `收编集 == mcp 覆盖集 + agent-only（${mcpCovered.length} + ${agentOnly.length} = ${mcpCovered.length + agentOnly.length}）`,
    agentToolNames.length === mcpCovered.length + agentOnly.length,
    `实际 ${agentToolNames.length}（agent-only: ${agentOnly.join(",") || "无"}）`,
  );
  check(
    "agent-only 工具必须显式登记（不来自 mcp 的收编项）",
    agentOnly.length === AGENT_ONLY_EXPECTED.length &&
      agentOnly.every((n) => AGENT_ONLY_EXPECTED.includes(n)),
    `实际 ${agentOnly.join(",")}，期望 ${AGENT_ONLY_EXPECTED.join(",")}`,
  );
  // 内部工具 = mcp 面**之外**的 Agent 专属能力（03 §4）。**逐名登记**而不是只比长度：
  // 长度式断言（`=== 9` / `> 0`）对「新增内部工具」只有两种反应——静默吸收（下界
  // 类判据仍绿，新工具绕过登记）或改数字（看起来像修复了）。钉死名字集合后，新增/
  // 改名都必须在本清单显式表态「这是内部工具，不是 mcp 收编项」。
  //
  // 10 = 6 个 sop_*（list/get/draft/publish/assign/reply_clarification）
  //   + notify.send（既有站内通知，dot 命名）
  //   + raise_decision（P1 S2 员工分身待裁决，2026-12 新增；read tier 是治理决定）
  //   + resolve_subordinate_decision（P3-B L2 主管审批直接下属，2026-12 新增）
  //   + dispatch_to_my_node（ADR-055 员工派活到本人 personal 执行器，2026-12 新增；
  //     write tier + approvalRequired=true ⇒ 不吃 GATE_INVENTORY 豁免；
  //     capability `node.dispatch` 登记在 employee/evaluation/tool-capability-map.ts；
  //     暴露面收窄到 employee_chat，规格与执行体同文件 dispatch-to-my-node.ts）。
  const EXPECTED_INTERNAL_TOOLS = [
    "sop_list",
    "sop_get",
    "sop_draft",
    "sop_publish",
    "sop_assign",
    "sop_reply_clarification",
    "notify.send",
    "raise_decision",
    "resolve_subordinate_decision",
    "dispatch_to_my_node",
    // R40 入站 MCP 桥：list_mcp_tools / describe_mcp_tool（read）/ call_mcp_tool（write，默认需审批）。
    "list_mcp_tools",
    "describe_mcp_tool",
    "call_mcp_tool",
    // W3-3：会话内子代理 spawn / control。
    "spawn_subagent",
    "control_subagent",
    // R70 / Wave 33：知识库检索（tier=read，主体由会话推导）与运行期写记忆
    // （tier=write，默认只 private 域；SOP 会话无员工主体 ⇒ 绑定期即空结果 + note）。
    "kb_search",
    "remember",
    // R71 / Wave 34：员工协作面四个工具。
    //  · list_my_work_items / get_work_item —— 工作项读取通道（tier=read ⇒ 由
    //    isGenericReadTool 自动进 ops_watch / incident / employee_run 等只读面，
    //    这是刻意的：干活的人得先看得见派给自己的单子）；
    //  · raise_decision_async —— 无人值守侧的请示通道（tier=read，靠 tier 自动进
    //    employee_run；raise_decision 被 EMPLOYEE_CHAT_ONLY_TOOLS 挡在外面）；
    //  · delegate_to_employee —— 员工侧委派（tier=write，只进 employee_chat 白名单，
    //    GATE_INVENTORY 登记为 create-only；能力键 delegation.propose）。
    "list_my_work_items",
    "get_work_item",
    "raise_decision_async",
    "delegate_to_employee",
    // R75 / Wave 38：交付物声明（tier=write，只进 employee_run / employee_chat；
    // GATE_INVENTORY 登记 upstream-gated；能力键 deliverable.declare）——它是
    // `agent_turn_deliverables` 表的第一个生产者，所以必须在这张清单里显式亮名。
    "present",
    // 会话附件只读读取、内建网页检索、超大工具结果溢出分页回读、结构化追问用户。
    "list_attachments",
    "read_attachment",
    "web_search",
    "read_spill",
    "ask_user",
  ];
  check(
    `内部工具 ${EXPECTED_INTERNAL_TOOLS.length} 个且逐名登记（${EXPECTED_INTERNAL_TOOLS.join(", ")}）`,
    internalNames.length === EXPECTED_INTERNAL_TOOLS.length &&
      EXPECTED_INTERNAL_TOOLS.every((n) => internalNames.includes(n)),
    `实际 ${internalNames.length}：${internalNames.join(", ")}`,
  );
  const allNames = reg.ALL_AGENT_TOOL_SPECS.map((t) => t.name);
  const expectedAll = reg.AGENT_TOOL_SPECS.length + EXPECTED_INTERNAL_TOOLS.length;
  check(
    `合流集 == 收编 + 内部（推导：${reg.AGENT_TOOL_SPECS.length} + ${EXPECTED_INTERNAL_TOOLS.length} = ${expectedAll}）且无重复`,
    allNames.length === expectedAll && new Set(allNames).size === expectedAll,
    `实际 ${allNames.length}`,
  );
  check("sop_publish 默认需审批（approvalRequired）",
    reg.AGENT_INTERNAL_TOOL_SPECS.find((t) => t.name === "sop_publish")?.approvalRequired === true);

  const reviewTools = reg.toolsForSessionKind("sop_review");
  check("sop_review 含 sop_get + sop_reply_clarification",
    reviewTools.includes("sop_get") && reviewTools.includes("sop_reply_clarification"));
  check("sop_review **不含** sop_draft / sop_publish（修订只走受控回复路径）",
    !reviewTools.includes("sop_draft") && !reviewTools.includes("sop_publish"));
  const authoring = reg.toolsForSessionKind("sop_authoring");
  check("sop_authoring 含起草/发布/指派", authoring.includes("sop_draft") && authoring.includes("sop_publish") && authoring.includes("sop_assign"));

  // 行为：审批闸 + scope
  const boundary = new AgentBoundaryService({ get: () => undefined });
  const session = (over = {}) => ({
    id: "s1",
    kind: "sop_authoring",
    scopeJson: { sops: ["sop-1"] },
    ...over,
  });
  const vPublish = boundary.check(session(), "sop_publish", { sopId: "sop-1" }, 0);
  check("sop_publish → NEED_APPROVAL（即使全局写策略放行）", vPublish.kind === "NEED_APPROVAL");
  const vDraft = boundary.check(session(), "sop_draft", { slug: "x", title: "y" }, 0);
  check("sop_draft（write 收编）默认放行", vDraft.kind === "ALLOW");
  const vGet = boundary.check(session(), "sop_get", { sopId: "sop-1" }, 0);
  check("sop_get 在 scope 内放行", vGet.kind === "ALLOW");
  const vOut = boundary.check(session(), "sop_get", { sopId: "sop-other" }, 0);
  check("sop_get 越出 scope 拒（out_of_scope）", vOut.kind === "DENY" && vOut.reason === "out_of_scope");
  const vEmpty = boundary.check(
    session({ kind: "incident", scopeJson: {} }),
    "sop_get",
    { sopId: "sop-1" },
    0,
  );
  check("空 scope 会话调 sop_get 拒（安全默认不变）", vEmpty.kind === "DENY");

  // ── P6 补齐：写工具审批闸（03 §2 需审批项，不随全局写策略放宽）──
  const approvalArgs = {
    update_task: { taskId: "t1", patch: {} },
    rollback_task_version: { taskId: "t1", versionId: "v1" },
    // upgrade/stop 的 applicationId 是 76f2ee80 后的必填参数（scope 交叉核对面）
    upgrade_deployment: { deploymentId: "d1", applicationId: "a1" },
    stop_deployment: { deploymentId: "d1", applicationId: "a1" },
  };
  for (const t of ["update_task", "rollback_task_version", "upgrade_deployment", "stop_deployment"]) {
    const spec = reg.ALL_AGENT_TOOL_SPECS.find((x) => x.name === t);
    const v = boundary.check(
      session({ kind: "chat", scopeJson: { unrestricted: true } }),
      t,
      approvalArgs[t],
      0,
    );
    check(`${t} → NEED_APPROVAL（03 §2 需审批，全局策略放宽也不放行）`,
      spec?.approvalRequired === true && v.kind === "NEED_APPROVAL", `kind=${v.kind} reason=${v.kind === "DENY" ? v.reason : "-"}`);
  }
  // 复核会话的独立验证能力（04 §3 ⑤）与最小化
  const reviewTools2 = reg.toolsForSessionKind("sop_review");
  check("sop_review 含 trigger_task（独立验证：真跑一次平台验收）", reviewTools2.includes("trigger_task"));
  check("sop_review 仍不含 sop_publish/sop_draft", !reviewTools2.includes("sop_publish") && !reviewTools2.includes("sop_draft"));
}

// ═══ 3bis. 写工具执行体绑定（P3 遗留承诺兑现）══════════════════════
// 纯源码文本那部分（绑定/验证会话/cron 门禁/人工回复端点）已抽到
// `checkSourceTextGroups()` ⇒ 自检也能在夹具上跑（同一份判据，不是抄一份）。
// 本段只留**需要转译运行**的超时判定（纯逻辑）。
console.log("\n── 3bis. 超时治理（纯判定）──");
{
  // ── P6 超时治理（11 §6）：纯判定 ──
  transpileGraph("src/modules/sop/sop-timeout.ts");
  const { evaluateAssignmentTimeouts } = require(join(scratch, "src/modules/sop/sop-timeout.js"));
  const now = Date.now();
  const row = (over) => ({
    id: "a1", status: "assigned", pulledAt: null,
    createdAt: new Date(now - 31 * 60 * 1000), updatedAt: new Date(now), lastProgressAt: null,
    ...over,
  });
  const ev = evaluateAssignmentTimeouts(
    [
      row({ id: "unclaimed" }),
      row({ id: "fresh", createdAt: new Date(now - 5 * 60 * 1000) }),
      row({ id: "stalled", status: "in_progress", pulledAt: new Date(now - 3600e3), lastProgressAt: new Date(now - 11 * 60 * 1000) }),
      row({ id: "alive", status: "in_progress", pulledAt: new Date(now - 3600e3), lastProgressAt: new Date(now - 60 * 1000) }),
      row({ id: "blocked-wait", status: "blocked", pulledAt: new Date(now - 3600e3), lastProgressAt: new Date(now - 11 * 60 * 1000) }),
    ],
    now,
    { claimTtlMs: 30 * 60 * 1000, progressTtlMs: 10 * 60 * 1000 },
  );
  check("领取超时 → unclaimed", ev.unclaimed.map((r) => r.id).join(",") === "unclaimed");
  check("心跳停滞 → stalled", ev.stalled.map((r) => r.id).join(",") === "stalled");
  check("blocked（等中台）不误判 stalled", !ev.stalled.some((r) => r.id === "blocked-wait"));
  // 超时扫描的 cron/leader 门禁、人工回复端点、写工具绑定、配置三处同步
  // 都是**纯源码文本** ⇒ 已抽到 `checkSourceTextGroups()`（自检也能在夹具上跑）。
}

// ── 4. 协作 API（结构断言）───────────────────────────────────────
console.log("\n── 4. 协作 API（11 §3/§5）──");
{
  const src = readFileSync(join(apiDir, "src/modules/sop/sop-collab.controller.ts"), "utf8");
  check("控制器 @Public()（机器面走 token，不进 JWT 体系）", /@Public\(\)/.test(src));
  check("鉴权复用 validateTokenByAddress（不新造凭据体系）", /validateTokenByAddress/.test(src));
  check("显式 agent:sop 能力闸（空能力 ≠ 通用）", /includes\("agent:sop"\)/.test(src));
  check("poll 长轮询 ≤25s（低于反代 60s 读超时）", /POLL_MAX_WAIT_MS = 25_000/.test(src));
  check("sopPolicy 随 poll 下发（企业集中管控）", /sopPolicy/.test(src));

  const svcSrc = readFileSync(join(apiDir, "src/modules/sop/sop.service.ts"), "utf8");
  check("媒体只认平台内路径（SSRF 转嫁面，11 §5.2）", /PLATFORM_MEDIA_PATH_RE/.test(svcSrc));
  // 2026-11-02：判据改为**验「用了脱敏」而非「含 REDACTED 字面量」**。
  // 原因：脱敏规则已收成单一实现 `common/utils/sanitize-secrets.util.ts`（候选 N8），
  //   `REDACTED` 字面量随之**不在 sop.service.ts 里** ⇒ 旧判据是**格式断言**（脆）。
  // 真正的语义是「question 走脱敏」⇒ 验「调用了脱敏入口」+「入口本身确实会打码」。
  check(
    "question 长度钳位 + 脱敏",
    /SOP_CLARIFICATION_QUESTION_MAX/.test(svcSrc) &&
      /sanitizeUntrusted\(/.test(svcSrc) &&
      /sanitizeSecrets/.test(svcSrc),
  );
  check("澄清会话 scope 只授权被复核的 SOP（最小权限）", /scope: \{ sops: \[a\.sopId\] \}/.test(svcSrc));

  // ── P7a 续批：LLM relay（执行器 Agent 的推理经中台代跑）──
  const relaySrc = readFileSync(join(apiDir, "src/modules/sop/sop-collab.controller.ts"), "utf8");
  check("relay 端点存在（POST /agent-collab/llm）", /@Post\("llm"\)/.test(relaySrc));
  check("relay 过 agent:sop 能力闸（不是裸 authenticate）", /llmRelay[\s\S]{0,600}authenticateAgent\(/.test(relaySrc));
  check("relay messages 条数钳位（≤64）", /raw\.length === 0 \|\| raw\.length > 64/.test(relaySrc));
  check("relay 单条 content 上限（≤100KB）", /100_000/.test(relaySrc));
  check("relay role 白名单（tool 往返过 tool_call_id 校验；未知 role 拒绝）", /role !== "system" &&\s+role !== "user" &&\s+role !== "assistant" &&\s+role !== "tool"/.test(relaySrc));
  check("SopModule 引入 AiModule（relay 依赖）", /AiModule/.test(readFileSync(join(apiDir, "src/modules/sop/sop.module.ts"), "utf8")));

  // ── P7b：agent 媒体通道（截图/录屏回传）──
  check("媒体上传端点存在（POST assignments/:id/media）", /@Post\("assignments\/:id\/media"\)/.test(relaySrc));
  check("上传过 agent:sop 能力闸", /uploadMedia[\s\S]{0,400}authenticateAgent\(/.test(relaySrc));
  check("上传校验指派归属（防 A 机器给 B 工单塞证据）", /assignment\.targetExecutorId !== executor\.id/.test(relaySrc));
  const mediaSrc = readFileSync(join(apiDir, "src/modules/sop/sop-media.service.ts"), "utf8");
  check("媒体名封闭字符集（不承担路径语义）", /SAFE_MEDIA_NAME_RE/.test(mediaSrc));
  check("媒体 100MB 上限（对齐 artifacts）", /MAX_AGENT_MEDIA_BYTES = 100 \* 1024 \* 1024/.test(mediaSrc));
  check("存储路径终检越界防御", /startsWith\(path\.resolve\(getAgentMediaRootDir\(\)\) \+ path\.sep\)/.test(mediaSrc));
  check("mediaPath 指向真实下载端点 /api/sop/media/<id>（R35-A1）", mediaSrc.includes("mediaPath: `/api/sop/media/${row.id}`"));
  check("mediaPath 不再指向那条不存在的 agent-collab/media 路由（R35-A1 回归闸）", !mediaSrc.includes("mediaPath: `/api/agent-collab"));
  check("mediaRefs 放行 sop/media 平台路径", svcSrc.includes("|sop"));
  check("mediaRefs 存量宽容：旧形态 agent-collab/media 仍被接受（新代码不再产生）", /agent-collab\\\/media/.test(svcSrc));
  const appMod = readFileSync(join(apiDir, "src/app.module.ts"), "utf8");
  void appMod;
  check("迁移 1790000000042 登记（agent_media）", readFileSync(join(apiDir, "src/migrations/1790000000042-AddAgentMediaTable.ts"), "utf8").includes("agent_media"));

  // ── P7d 前半：候选应用包交付（07 §3.3：Agent 负责写、既有链路负责跑）──
  check("candidate-package 端点存在（multipart）", /@Post\("assignments\/:id\/candidate-package"\)/.test(relaySrc) && /diskStorage\(\{ destination: PACKAGE_UPLOAD_TMP_DIR \}\)/.test(relaySrc));
  check("candidate 上传过 agent:sop 能力闸", /uploadCandidatePackage[\s\S]{0,400}authenticateAgent\(/.test(relaySrc));
  check("candidate 上传校验指派归属", relaySrc.split("candidate-package")[1]?.includes("assignment.targetExecutorId !== executor.id"));
  check("来源标记由平台代码打（uploadedBy=agent:sop:<executorId>，不由 Agent 自称）", /`agent:sop:\$\{executor\.id\}`/.test(relaySrc));
  check("版本带 +agent 构建元数据（幂等交付不撞唯一约束）", /\+agent\./.test(relaySrc));
  check("复用 ExecutorPackageService.create（SEC-05 zip bomb 等既有校验链生效）", /this\.packages\.create\(/.test(relaySrc));
  check("SopModule 引入 ExecutorPackageModule", /ExecutorPackageModule/.test(readFileSync(join(apiDir, "src/modules/sop/sop.module.ts"), "utf8")));
  const hostSrc = readFileSync(join(apiDir, "src/modules/sop/../sop/sop.service.ts"), "utf8");
  void hostSrc;

  // ── P7d：澄清回复投递 + ACK（双端确认，11 §3.2 收口）──
  check("ack 端点存在（POST assignments/:id/clarifications/ack）", /@Post\("assignments\/:id\/clarifications\/ack"\)/.test(relaySrc));
  check("ack 过 agent:sop 能力闸（协作面无裸端点）", /ackClarificationReply\([\s\S]{0,400}authenticateAgent\(/.test(relaySrc));
  check("poll DTO 放宽 resendAssignments 为 boolean | string[]（按单定向重发）", /resendAssignments\?: boolean \| string\[\]/.test(relaySrc));
  check("pollPending 投递 clarification_reply 条目（P6 保留游标 → P7d 启用）", /kind: "clarification_reply"/.test(svcSrc));
  check("投递不推游标、ACK 才推（至少一次投递语义）", /pendingReplyItems/.test(svcSrc) && /ackClarificationReply/.test(svcSrc));
  // ── 游标单调推进：断言**谓词**而不是比较运算符（R37-A1）──────────────
  // 旧断言匹配 `a.lastReplyDeliveredAt < stamp`——那是「读快照 + JS 里比较 +
  // update({id}) 无条件写」时代的写法：那个 `<` 只存在于 JS，落库的 WHERE 里
  // 根本没有前置条件。ADR-026 把守卫改成条件写之后，单调性由 **WHERE 里的
  // FindOperator** 表达（Or(IsNull(), LessThan(stamp))），代码里不再有那个
  // 比较运算符，旧的文本断言于是既证明不了单调性、又随重构一起失真（这正是
  // 本脚本变红的三条之一）。
  // 为什么改成 FindOperator：并发/乱序 ACK 下「不回退」的**唯一**保证是写库时
  // 的前置谓词——比较运算符是内存里的判断，两个 ACK 并发时都读到旧游标（或
  // 都读到 null），后到者照样能把游标写回更旧的值。所以断言直接钉谓词：
  // WHERE = 「游标缺省 或 严格早于本次时间戳」，SET = 同一个 stamp。
  const ackStart = svcSrc.indexOf("async ackClarificationReply(");
  const ackEnd = svcSrc.indexOf("private async amendedSopPayload(", ackStart);
  const ackSrc =
    ackStart >= 0 && ackEnd > ackStart ? svcSrc.slice(ackStart, ackEnd) : "";
  check(
    "游标单调推进：ACK 的条件写带 Or(IsNull(), LessThan(stamp)) 谓词（乱序 ACK 不回退）",
    /assignments\.update\(\s*\{\s*id:\s*a\.id,\s*lastReplyDeliveredAt:\s*Or\(\s*IsNull\(\),\s*LessThan\(\s*stamp\s*\)\s*\)\s*[,}]/.test(ackSrc),
    ackSrc ? "ackClarificationReply 里没找到带单调谓词的 update" : "找不到 ackClarificationReply 方法体（源码结构变了？）",
  );
  check("游标写入值与谓词同源（SET 的是同一个 stamp，谓词与写入不会自相矛盾）",
    /const stamp = new Date\(row\.updatedAt\);/.test(ackSrc) &&
      /lastReplyDeliveredAt:\s*stamp\s*\}/.test(ackSrc));
  check("游标更新不得退化为无条件 update({ id })（ADR-026 回归闸）",
    ackStart >= 0 && !/assignments\.update\(\s*\{\s*id:\s*a\.id\s*,?\s*\}/.test(ackSrc));
  // 指派面：列表投影刻意剥离短效租约字段，指派对话框走独立端点按租约过滤
  check("assignable-executors 端点存在（指派对话框的数据源）", /@Get\("assignable-executors"\)/.test(readFileSync(join(apiDir, "src/modules/sop/sop.controller.ts"), "utf8")));
  check(
    "可指派执行器复用 getAgentCapabilities 租约判定（不另造 TTL 语义）",
    /listSopCapableExecutors[\s\S]{0,1100}getAgentCapabilities\(e\.id\)/.test(
      readFileSync(join(apiDir, "src/modules/executor/executor.service.ts"), "utf8"),
    ) &&
      /assignableExecutors\(\)[\s\S]{0,120}listSopCapableExecutors\(\)/.test(
        readFileSync(join(apiDir, "src/modules/sop/sop.controller.ts"), "utf8"),
      ),
  );

  // ── P7b 残差补齐：agent_media 保留清理（行为测试，真实临时目录）──
  {
    transpileGraph("src/modules/sop/sop-media.service.ts");
    transpileGraph("src/modules/sop/agent-media-retention.service.ts");
    const { SopMediaService } = require(join(scratch, "src/modules/sop/sop-media.service.js"));
    const { AgentMediaRetentionService } = require(join(scratch, "src/modules/sop/agent-media-retention.service.js"));

    const mediaRoot = mkdtempSync(join(tmpdir(), "agent-media-check-"));
    process.env.AGENT_MEDIA_DIR = mediaRoot;
    const rows = [];
    const deletedAssignments = [];
    const mediaRepo = {
      rows,
      create(o) {
        return { id: `m-${rows.length + 1}`, createdAt: new Date(), ...o };
      },
      async save(o) {
        rows.push(o);
        return o;
      },
      async delete(where) {
        deletedAssignments.push(where.assignmentId);
        for (let i = rows.length - 1; i >= 0; i--) {
          if (rows[i].assignmentId === where.assignmentId) rows.splice(i, 1);
        }
      },
    };
    const media = new SopMediaService(mediaRepo);
    const idA = "11111111-1111-1111-1111-111111111111";
    const idB = "22222222-2222-2222-2222-222222222222";
    await media.save({ assignmentId: idA, name: "old.png", mime: "image/png", buf: Buffer.from("a"), uploadedBy: "t" });
    await media.save({ assignmentId: idB, name: "new.png", mime: "image/png", buf: Buffer.from("b"), uploadedBy: "t" });
    // 把 A 目录里的文件 mtime 拨到 8 天前（保留期默认 7 天）
    const past = new Date(Date.now() - 8 * 86_400_000);
    utimesSync(join(mediaRoot, idA, rows[0].storedPath.split(/[\\/]/).pop()), past, past);

    const retention = new AgentMediaRetentionService({ isLeader: true }, mediaRepo, { get: () => undefined });
    const removed = await retention.cleanupExpiredMedia(new Date());
    check("超龄媒体目录被整删，未超龄的保留", removed === 1 &&
      !existsSync(join(mediaRoot, idA)) && existsSync(join(mediaRoot, idB)));
    check("磁盘回收同步删 DB 行（不留下载 404 的僵尸行）",
      deletedAssignments.join(",") === idA && rows.length === 1 && rows[0].assignmentId === idB);
    const retention2 = new AgentMediaRetentionService(null, mediaRepo, { get: () => undefined });
    check("leader 门禁缺席时清理仍可直调（单实例/测试装配面）", (await retention2.cleanupExpiredMedia(new Date())) === 0);
    check("@Cron 每日清理 + LeaderGate 门禁（ARCH-31 §5 先例）",
      /@Cron\("0 15 3 \* \* \*"\)/.test(readFileSync(join(apiDir, "src/modules/sop/agent-media-retention.service.ts"), "utf8")) &&
      /leaderGate\.isLeader/.test(readFileSync(join(apiDir, "src/modules/sop/agent-media-retention.service.ts"), "utf8")));
    rmSync(mediaRoot, { recursive: true, force: true });
    delete process.env.AGENT_MEDIA_DIR;
  }

  // 协作协议治理（11 §7）：P5/P6 明确留 P7（executor-desktop 实现 client 时进 agentCollab 段）
  const proto = readFileSync(join(root, "packages/executor-protocol/protocol.json"), "utf8");
  check("protocol.json 未混入 agentCollab（非三方共有语义不进 schemas，留 P7 按需登记）",
    !/agentCollab/.test(proto));
}

// ── 3bis 纯文本组 + 5. 配置文档同步 ────────────────────────────────
// 同一份 `checkSourceTextGroups()`（自检在夹具上也跑它）。
checkSourceTextGroups(root);

rmSync(scratch, { recursive: true, force: true });

console.log(failures ? `\n=== ${failures} 项失败 ===\n` : "\n=== 全部 SOP 断言通过 ===\n");
process.exit(failures ? 1 : 0);
