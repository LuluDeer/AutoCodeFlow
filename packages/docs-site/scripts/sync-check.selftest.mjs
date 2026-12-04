#!/usr/bin/env node
// scripts/sync-check.mjs 自检（DOC-09）：临时目录构造「源头 ↔ 站点」文件对矩阵，
// 断言全部判据的命中/放行/拦截行为。不触碰仓库真实文档（只读真实文件做
// 「当前应绿」冒烟，其余用 tmp 沙箱注入漂移）。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
// DOC-09-GUARD（本轮审计）：本自检在 Windows 上完全跑不起来，两处路径接缝用错：
//   - `new URL(...).pathname` 得到 `/E:/...`，交给 readFileSync 会拼成
//     `E:\E:\...` → ENOENT；
//   - 动态 `import(<裸 Windows 路径>)` → ERR_UNSUPPORTED_ESM_URL_SCHEME
//     （动态 import 只接受 URL 或 file:// 说明符）。
// 沙箱内 16 条断言本身都是对的，坏的只是这两个接缝 —— 用 fileURLToPath /
// pathToFileURL 走正规转换。
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
let failures = 0;
function assert(name, cond) {
  if (cond) console.log(`  ✔ ${name}`);
  else {
    failures++;
    console.error(`  ✘ ${name}`);
  }
}

// ── 沙箱：把 sync-check.mjs 复制进 tmp 仓库骨架，注入受控文件后动态 import ──
// sync-check 以 import.meta.url 定位仓库根（scripts/ 上三级），因此把脚本
// 原文放进 <tmp>/packages/docs-site/scripts/ 即可让 REPO_ROOT 指向 <tmp>。
//
// R14/task-56：sync-check 的入口判定改成 `isMainEntry(import.meta.url)`，静态
// import 仓库共用件 `../../../scripts/lib/script-entry.mjs`。**真仓库里这条 import
// 是解析得到的**，所以沙箱必须按同样的相对位置把那个文件也放进去 —— 少了它就是
// **夹具失真**（ERR_MODULE_NOT_FOUND），不是被测代码有问题。修夹具，不放宽判据。
const scriptSrc = fileURLToPath(new URL("./sync-check.mjs", import.meta.url));
const realSrc = readFileSync(scriptSrc, "utf8");
// 沙箱里 sync-check 从 <tmp>/packages/docs-site/scripts/ 往上三级找它 ⇒ 真实源同口径。
const entrySrcPath = fileURLToPath(
  new URL("../../../scripts/lib/script-entry.mjs", import.meta.url),
);
const entryRel = join("scripts", "lib", "script-entry.mjs");

async function loadSandbox(files) {
  // 结构红（R9 的 STC-034 形态）：共用件被搬走/改名时必须**显式失败并打印查找路径**，
  // 而不是静默生成一个缺文件的沙箱（那会让 24 个用例变成 ERR_MODULE_NOT_FOUND 噪声，
  // 让人以为是判据坏了 —— 「读不到」与「没有问题」必须能分开）。
  if (!existsSync(entrySrcPath)) {
    throw new Error(
      `【沙箱结构红】找不到仓库共用件 scripts/lib/script-entry.mjs —— 沙箱无法复刻真仓库的 import 图。\n` +
        `  查找路径：${entrySrcPath}\n` +
        `  （来源：sync-check.selftest.mjs 相对路径 ../../../scripts/lib/script-entry.mjs）\n` +
        `  处置：确认它仍在 scripts/lib/ 下；若已搬家，同步改这条相对路径，不要删掉这次写入。`,
    );
  }
  const entrySrc = readFileSync(entrySrcPath, "utf8");
  const tmp = mkdtempSync(join(tmpdir(), "acf-sync-check-"));
  const scriptDir = join(tmp, "packages", "docs-site", "scripts");
  mkdirSync(scriptDir, { recursive: true });
  writeFileSync(join(scriptDir, "sync-check.mjs"), realSrc);
  for (const [rel, content] of Object.entries(files)) {
    const p = join(tmp, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, content);
  }
  // 共用件最后写：用例注入的 `scripts/**` 夹具不该能把仓库共用件顶掉（那会变成
  // 一条「用例改判据」的暗路）。
  mkdirSync(join(tmp, "scripts", "lib"), { recursive: true });
  writeFileSync(join(tmp, entryRel), entrySrc);
  const mod = await import(
    pathToFileURL(join(scriptDir, "sync-check.mjs")).href +
      `?t=${Date.now()}-${Math.random()}`
  );
  return { mod, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

// ── 受控基线：一份自洽的最小「源头 + 站点」文件集（应全绿）──────────────
const V = "2.3.4";
const baseline = {
  "packages/autocodeflow-node-sdk/package.json": JSON.stringify({ name: "x", version: V }),
  "packages/mcp-server/package.json": JSON.stringify({ name: "m", version: V }),
  "packages/acf-cli/package.json": JSON.stringify({ name: "c", version: V }),
  "packages/autoflow-sdk/pyproject.toml": `version = "${V}"\n`,
  "packages/autoflow-sdk/autoflow_sdk/__init__.py": `__version__ = "${V}"\n`,
  "packages/autocodeflow-node-sdk/src/context.ts":
    "export const ERROR_MESSAGE_MAX_LENGTH = 4096;\nexport const LOGS_MAX_LENGTH = 512_000;\n",
  "packages/autoflow-sdk/autoflow_sdk/callback.py": `ERROR_MESSAGE_MAX_LENGTH = 4096
LOGS_MAX_LENGTH = 512_000
VALID_FAILURE_REASONS = frozenset({
    "script_error",
    "timeout",
    "killed",
})
`,
  "apps/admin-api/src/modules/task/entities/task-execution.entity.ts": `export enum ExecutionFailureReason {
  SCRIPT_ERROR = "script_error",
  TIMEOUT = "timeout",
  KILLED = "killed",
}
`,
  "apps/admin-api/src/modules/task/dto/execution-callback.dto.ts": `export class CallbackItemDto {
  executionId: string;
  status: "success" | "failed";
  logs?: string;
}
`,
  "docs/sdk-guide.md": `| \`TASK_ID\` | a | b |
| \`AUTOFLOW_CALLBACK_TOKEN\` | a | b |
| **http: 默认超时** | x | y |
| **callback: 截断上限** | x | y |
`,
  "packages/contract-fixtures/README.md":
    '成功响应一律 `{ code, message: "success", data }`；非信封形态的 body 原样返回；200..299 一律按成功处理；`message`(string) 提取。',
  "packages/contract-fixtures/contract.json": JSON.stringify({ $schemaVersion: 3 }),
  // A3：failureReason 的单一事实源（admin 枚举 / py 白名单 / 站点均与之对齐）
  "packages/executor-protocol/protocol.json": JSON.stringify({
    $schemaVersion: 1,
    failureReason: {
      all: ["script_error", "timeout", "killed"],
      adminInternalOnly: [],
      executorReportable: ["script_error", "timeout", "killed"],
    },
  }),
  "packages/docs-site/sdk-node.md": `当前版本 **${V}**（与 py SDK lockstep）`,
  "packages/docs-site/sdk-python.md": `pip install autoflow-sdk # 当前 ${V}`,
  "packages/docs-site/getting-started.md": `npm install @autocodeflow/sdk # 当前 ${V}
| \`TASK_ID\` | a | b |
| \`AUTOFLOW_CALLBACK_TOKEN\` | a | b |
`,
  "packages/docs-site/release.md": `| \`@autocodeflow/sdk\` | npm | **${V}** | src |
| \`@autocodeflow/cli\` | npm（原 acf-cli） | **${V}**<!-- x-release-please-version --> | packages/acf-cli/package.json |`,
  "packages/docs-site/index.md": "查看 2 项逐项对照",
  "packages/docs-site/README.md": "能力矩阵（ECO-01）2 项",
  "packages/docs-site/capability-matrix.md": `| **http: 默认超时** | x | y |
| **callback: 截断上限** | x | y |
`,
  // 判据 ⑧（教程索引条目）：沙箱基线必须同时提供"源头索引"与"站点 sidebar"，
  // 否则该面在基线里恒报"未解析出任何条目"——那是真的缺文件，不是漂移。
  "docs/tutorials/index.md": `| 教程 | 主题 |
|---|---|
| [01 · 第一个定时任务](01-first-scheduled-task.md) | 定时 |
`,
  "packages/docs-site/.vitepress/config.mts": `export default {
  sidebar: [
    { text: '01 · 第一个定时任务', link: '/tutorial-01-first-scheduled-task' },
  ],
};
`,
  "packages/docs-site/contract.md": `## 回调契约（CallbackItemDto）

| 字段 | 说明 |
|------|------|
| \`executionId\` | 必填 |
| \`status\` | success \\| failed |
| \`logs\` | 摘要（截断 4 KB） |

信封：成功响应一律 \`{ code, message: "success", data }\`；非信封形态的 body 原样返回；200..299 一律按成功处理；错误体 \`message\`(string) 提取。契约版本 $schemaVersion=3。
`,
};

// ── 用例 1：基线自洽 → 九面全绿 ─────────────────────────────────────────
{
  const { mod, cleanup } = await loadSandbox(baseline);
  const results = mod.runAllChecks();
  const allErrors = results.flatMap((r) => r.errors);
  assert("基线自洽：九面全绿", allErrors.length === 0);
  assert("基线自洽：九面全部执行", results.length === 9 && results.every((r) => r.errors.length === 0));
  cleanup();
}

// ── 用例 2：版本漂移（站点落后于事实源）→ 版本面红，其余绿 ─────────────
{
  const files = {
    ...baseline,
    "packages/autocodeflow-node-sdk/package.json": JSON.stringify({ name: "x", version: "9.9.9" }),
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const ver = results.find((r) => r.name === "lockstep 版本号");
  assert("版本漂移：事实源不一致被拦截", ver.errors.length > 0 && ver.errors[0].includes("事实源自身不一致"));
  cleanup();
}
{
  const files = {
    ...baseline,
    "packages/docs-site/sdk-node.md": "当前版本 **0.0.1**（与 py SDK lockstep）",
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const ver = results.find((r) => r.name === "lockstep 版本号");
  assert("版本漂移：站点页面旧版本号被拦截", ver.errors.some((e) => e.includes("sdk-node.md") && e.includes("0.0.1")));
  cleanup();
}

// ── 用例 2c：acf-cli manifest 漂移（第四个 lockstep 包）→ 版本面红 ───────
{
  const files = {
    ...baseline,
    "packages/acf-cli/package.json": JSON.stringify({ name: "c", version: "9.9.9" }),
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const ver = results.find((r) => r.name === "lockstep 版本号");
  assert("版本漂移：acf-cli manifest 与其余 lockstep 包不一致被拦截",
    ver.errors.some((e) => e.includes("acf-cli") && e.includes("9.9.9")));
  cleanup();
}
{
  // release.md 的 acf-cli 标记行版本落后于 manifest → 标记行扫描必须拦
  const files = {
    ...baseline,
    "packages/docs-site/release.md": baseline["packages/docs-site/release.md"].replace(
      `**${V}**<!-- x-release-please-version -->`,
      "**0.0.2**<!-- x-release-please-version -->"
    ),
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const ver = results.find((r) => r.name === "lockstep 版本号");
  assert("版本漂移：acf-cli 标记行旧版本号被拦截", ver.errors.some((e) => e.includes("0.0.2")));
  cleanup();
}
{
  // acf-cli 标记行被整个删掉 → 「标记行不得删」检查必须拦（1.5.3 盲区不回潮）
  const files = {
    ...baseline,
    "packages/docs-site/release.md": "| `@autocodeflow/sdk` | npm | **2.3.4** | src |",
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const ver = results.find((r) => r.name === "lockstep 版本号");
  assert("版本漂移：acf-cli 标记行被删被拦截",
    ver.errors.some((e) => e.includes("acf-cli") && e.includes("标记行")));
  cleanup();
}

// ── 用例 3：截断常量漂移（SDK 源码改值，站点表述未跟）→ 截断面红 ────────
{
  const files = {
    ...baseline,
    "packages/autocodeflow-node-sdk/src/context.ts":
      "export const ERROR_MESSAGE_MAX_LENGTH = 8192;\nexport const LOGS_MAX_LENGTH = 512_000;\n",
    "packages/autoflow-sdk/autoflow_sdk/callback.py": `ERROR_MESSAGE_MAX_LENGTH = 8192
LOGS_MAX_LENGTH = 512_000
VALID_FAILURE_REASONS = frozenset({ "script_error" })
`,
    "apps/admin-api/src/modules/task/entities/task-execution.entity.ts": `export enum ExecutionFailureReason {
  SCRIPT_ERROR = "script_error",
}
`,
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const trunc = results.find((r) => r.name === "截断常量");
  assert("截断漂移：站点 4 KB 表述与 8192 常量不符被拦截", trunc.errors.some((e) => e.includes("8192")));
  cleanup();
}

// ── 用例 4b：契约 failureReason.all 的**对象形态**（R2-1/R5 回归）────────────
//
// 背景：真实契约的 `failureReason.all` 元素是**对象**
// （{code, zh, en, remediationKey, owner, reportable}），而本判据此前直接
// `all.includes(v)`（拿字符串去数组里找**对象**）⇒ 恒 false ⇒ 对 admin 枚举的
// 每个值都报「缺枚举值」+ 对每个对象报「含枚举不存在的值 [object Object]」
// ⇒ **33 项 drift，且全部是同一个形状 bug**。
//
// 而既有 selftest 的 fixture 用的是**字符串**形态 ⇒ **测不出来**（假绿）。
// 本用例用**真实对象形态**把判据钉住：契约与 admin 枚举**逐值一致** ⇒ 必须绿。
{
  const files = {
    ...baseline,
    "packages/executor-protocol/protocol.json": JSON.stringify({
      $schemaVersion: 1,
      failureReason: {
        // **对象形态**（与真实契约同形）—— 本用例的核心
        all: [
          { code: "script_error", zh: "脚本错误", en: "Script error", reportable: true },
          { code: "timeout", zh: "执行超时", en: "Execution timeout", reportable: true },
          { code: "killed", zh: "已终止", en: "Killed", reportable: true },
        ],
        adminInternalOnly: [],
        executorReportable: ["script_error", "timeout", "killed"],
      },
    }),
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const en = results.find((r) => r.name === "failureReason 枚举");
  assert(
    "对象形态的 failureReason.all 不误报（契约与 admin 枚举逐值一致 ⇒ 无 drift）",
    en.errors.length === 0,
    en.errors.slice(0, 3).join(" | "),
  );
  cleanup();
}
{
  // 反证：对象形态下**真的**漂移仍被抓（不能因为修了形状就放过真 drift）
  const files = {
    ...baseline,
    "packages/executor-protocol/protocol.json": JSON.stringify({
      $schemaVersion: 1,
      failureReason: {
        all: [
          { code: "script_error", zh: "脚本错误", en: "Script error", reportable: true },
          { code: "timeout", zh: "执行超时", en: "Execution timeout", reportable: true },
          { code: "killed", zh: "已终止", en: "Killed", reportable: true },
          { code: "ghost_reason", zh: "幽灵", en: "Ghost", reportable: true },
        ],
        adminInternalOnly: [],
        executorReportable: ["script_error", "timeout", "killed"],
      },
    }),
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const en = results.find((r) => r.name === "failureReason 枚举");
  assert(
    "对象形态下的真漂移仍被拦截（ghost_reason 不在 admin 枚举里）",
    en.errors.some((e) => e.includes("ghost_reason")),
  );
  cleanup();
}
// ── 用例 4：failureReason 枚举双向漂移 → 枚举面红 ────────────────────────
{
  // admin 加枚举、py 白名单没跟（客户端放行非法值）
  const files = {
    ...baseline,
    "apps/admin-api/src/modules/task/entities/task-execution.entity.ts": `export enum ExecutionFailureReason {
  SCRIPT_ERROR = "script_error",
  TIMEOUT = "timeout",
  KILLED = "killed",
  NEW_REASON = "new_reason",
}
`,
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const en = results.find((r) => r.name === "failureReason 枚举");
  assert("枚举漂移：admin 新增枚举 py 白名单缺项被拦截", en.errors.some((e) => e.includes("new_reason")));
  cleanup();
}
{
  // py 白名单多出 admin 不存在的值
  const files = {
    ...baseline,
    "packages/autoflow-sdk/autoflow_sdk/callback.py": `ERROR_MESSAGE_MAX_LENGTH = 4096
LOGS_MAX_LENGTH = 512_000
VALID_FAILURE_REASONS = frozenset({
    "script_error",
    "timeout",
    "killed",
    "ghost_reason",
})
`,
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const en = results.find((r) => r.name === "failureReason 枚举");
  assert("枚举漂移：py 白名单幽灵值被拦截", en.errors.some((e) => e.includes("ghost_reason")));
  cleanup();
}

// ── 用例 4b（A3）：admin 内部专用语义——白名单必须等于「全集 − 内部专用」──
{
  // 契约声明 stale_recovered 为 admin 内部专用；py 白名单同步移除 → 应全绿
  const files = {
    ...baseline,
    "apps/admin-api/src/modules/task/entities/task-execution.entity.ts": `export enum ExecutionFailureReason {
  SCRIPT_ERROR = "script_error",
  TIMEOUT = "timeout",
  KILLED = "killed",
  STALE_RECOVERED = "stale_recovered",
}
`,
    "packages/executor-protocol/protocol.json": JSON.stringify({
      $schemaVersion: 1,
      failureReason: {
        all: ["script_error", "timeout", "killed", "stale_recovered"],
        adminInternalOnly: ["stale_recovered"],
        executorReportable: ["script_error", "timeout", "killed"],
      },
    }),
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const en = results.find((r) => r.name === "failureReason 枚举");
  assert("A3：白名单 == 全集 − 内部专用 时放行", en.errors.length === 0);
  cleanup();
}
{
  // 反过来：契约已声明内部专用，但 py 白名单仍含它 → 必须红（客户端放行、
  // admin @IsIn 拒，且会拒掉整批回调）
  const files = {
    ...baseline,
    "apps/admin-api/src/modules/task/entities/task-execution.entity.ts": `export enum ExecutionFailureReason {
  SCRIPT_ERROR = "script_error",
  TIMEOUT = "timeout",
  KILLED = "killed",
  STALE_RECOVERED = "stale_recovered",
}
`,
    "packages/executor-protocol/protocol.json": JSON.stringify({
      $schemaVersion: 1,
      failureReason: {
        all: ["script_error", "timeout", "killed", "stale_recovered"],
        adminInternalOnly: ["stale_recovered"],
        executorReportable: ["script_error", "timeout", "killed"],
      },
    }),
    "packages/autoflow-sdk/autoflow_sdk/callback.py": `ERROR_MESSAGE_MAX_LENGTH = 4096
LOGS_MAX_LENGTH = 512_000
VALID_FAILURE_REASONS = frozenset({
    "script_error",
    "timeout",
    "killed",
    "stale_recovered",
})
`,
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const en = results.find((r) => r.name === "failureReason 枚举");
  assert("A3：py 白名单残留 admin 内部专用值被拦截", en.errors.some((e) => e.includes("stale_recovered")));
  cleanup();
}
{
  // 契约自身与 admin 枚举漂移（枚举加了值、契约 all 没跟）→ 必须红
  const files = {
    ...baseline,
    "apps/admin-api/src/modules/task/entities/task-execution.entity.ts": `export enum ExecutionFailureReason {
  SCRIPT_ERROR = "script_error",
  TIMEOUT = "timeout",
  KILLED = "killed",
  NEW_REASON = "new_reason",
}
`,
    "packages/executor-protocol/protocol.json": JSON.stringify({
      $schemaVersion: 1,
      failureReason: {
        all: ["script_error", "timeout", "killed"],
        adminInternalOnly: [],
        executorReportable: ["script_error", "timeout", "killed"],
      },
    }),
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const en = results.find((r) => r.name === "failureReason 枚举");
  assert("A3：契约 all 落后于 admin 枚举被拦截", en.errors.some((e) => e.includes("new_reason")));
  cleanup();
}

// ── 用例 5：CallbackItemDto 字段漂移（DTO 加字段站点没跟）→ 字段面红 ────
{
  const files = {
    ...baseline,
    "apps/admin-api/src/modules/task/dto/execution-callback.dto.ts": `export class CallbackItemDto {
  executionId: string;
  status: "success" | "failed";
  logs?: string;
  artifacts?: ArtifactManifestItemDto[];
}
`,
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const dto = results.find((r) => r.name === "CallbackItemDto 字段");
  assert("DTO 漂移：新增字段站点缺行被拦截", dto.errors.some((e) => e.includes("artifacts")));
  cleanup();
}
{
  // 站点字段表含 DTO 已删字段
  const files = {
    ...baseline,
    "packages/docs-site/contract.md": baseline["packages/docs-site/contract.md"].replace(
      "| `logs` | 摘要（截断 4 KB） |",
      "| `logs` | 摘要（截断 4 KB） |\n| `legacyField` | 已删字段 |"
    ),
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const dto = results.find((r) => r.name === "CallbackItemDto 字段");
  assert("DTO 漂移：站点幽灵字段被拦截", dto.errors.some((e) => e.includes("legacyField")));
  cleanup();
}

// ── 用例 6：env 注入表漂移（源头删变量站点没跟）→ env 面红 ─────────────
{
  const files = {
    ...baseline,
    "docs/sdk-guide.md": `| \`TASK_ID\` | a | b |
| **http: 默认超时** | x | y |
`,
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const env = results.find((r) => r.name === "env 注入表");
  assert("env 漂移：源头删行站点残留被拦截", env.errors.some((e) => e.includes("AUTOFLOW_CALLBACK_TOKEN")));
  cleanup();
}

// ── 用例 7：能力矩阵漂移（行增删 + 「N 项」表述）→ 矩阵面红 ────────────
{
  const files = {
    ...baseline,
    "docs/sdk-guide.md": baseline["docs/sdk-guide.md"] + "\n| **新能力项** | x | y |\n",
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const mx = results.find((r) => r.name === "能力矩阵行数");
  assert("矩阵漂移：源头加行站点缺行被拦截", mx.errors.some((e) => e.includes("新能力项")));
  cleanup();
}
{
  const files = {
    ...baseline,
    "packages/docs-site/index.md": "查看 5 项逐项对照",
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const mx = results.find((r) => r.name === "能力矩阵行数");
  assert("矩阵漂移：「5 项」表述与实际 2 行不符被拦截", mx.errors.some((e) => e.includes("5 项")));
  cleanup();
}

// ── 用例 8：契约面漂移（源头改信封表述站点没跟）→ 契约面红 ─────────────
{
  const files = {
    ...baseline,
    "packages/contract-fixtures/README.md":
      "信封改为 `{ code, message, data, meta }`；非信封形态的 body 原样返回；200..299 一律按成功处理；`message`(string) 提取。",
  };
  const { mod, cleanup } = await loadSandbox(files);
  const results = mod.runAllChecks();
  const ct = results.find((r) => r.name === "契约面");
  assert("契约漂移：envelope 表述单侧变更被拦截", ct.errors.some((e) => e.includes("envelope")));
  cleanup();
}

// ── 用例 10：代码即真值面（判据 ⑨ / SDK-DX-01·02·03）──────────────────
// 方向是「代码为真值」：注入与源码相反的口径，必须被拦；且必须能区分
// 「文档与代码一致」与「文档与代码一起错」——后者是前八面天然抓不到的。
{
  const driftFiles = {
    ...baseline,
    "packages/autoflow-sdk/pyproject.toml": `version = "${V}"\nrequires-python = ">=3.10"\n`,
    "packages/docs-site/sdk-python.md": `pip install autoflow-sdk # 当前 ${V}，要求 Python ≥ 3.9`,
    "packages/autocodeflow-node-sdk/src/http-client.ts": `export const DEFAULT_HTTP_RETRY = {
  maxRetries: 3,
  minWaitMs: 1000,
  maxWaitMs: 30000,
};\n`,
    "packages/autocodeflow-node-sdk/src/context.ts": `VALID_FAILURE_REASONS.has(failureReason);\n`,
    "packages/docs-site/sdk-node.md": `当前版本 **${V}**（与 py SDK lockstep）\n| 重试 | **无自动重试**——重试决策留给任务代码 |\n| failureReason | **本地不校验**，非法值由 admin DTO 拒绝 |`,
    "packages/docs-site/capability-matrix.md": `| **http: 默认超时** | x | y |\n| **callback: 截断上限** | x | y |\n`,
    "docs/sdk-guide.md": `| **http: 默认超时** | x | y |\n| **callback: 截断上限** | x | y |\n`,
  };
  const { mod, cleanup } = await loadSandbox(driftFiles);
  const results = mod.runAllChecks();
  const face = results.find((r) => r.name === "代码即真值");
  assert("代码即真值：requires-python 3.10 ↔ 文档「Python ≥ 3.9」被拦", face.errors.some((e) => e.includes("Python ≥ 3.9")));
  assert("代码即真值：maxRetries=3 ↔ 文档「无自动重试」被拦", face.errors.some((e) => e.includes("无自动重试")));
  assert("代码即真值：VALID_FAILURE_REASONS.has() ↔ 文档「本地不校验」被拦", face.errors.some((e) => e.includes("本地不校验")));
  assert("代码即真值：重试口径未引用 maxRetries 也被拦（防改一处漏一处）", face.errors.some((e) => e.includes("未引用 maxRetries")));
  cleanup();
}

// ── 用例 9：真实仓库冒烟——当前工作区状态应与主脚本实跑结论一致 ─────────
// （不硬编码绿/红：只断言脚本能对真实文件完成九面校验且无异常。）
{
  const realMod = await import(
    pathToFileURL(scriptSrc).href + `?real=${Date.now()}`
  );
  // 真实仓库的 REPO_ROOT 指向本仓库根（scripts/ 上三级），直接跑
  const results = realMod.runAllChecks();
  assert("真实仓库：九面校验全部可执行（无校验器异常）", results.length === 9 && results.every((r) => !r.errors.some((e) => e.includes("校验器异常"))));
}

console.log(failures === 0 ? "\n✔ sync-check.selftest 全部通过" : `\n✘ sync-check.selftest 失败 ${failures} 项`);
process.exit(failures === 0 ? 0 : 1);
