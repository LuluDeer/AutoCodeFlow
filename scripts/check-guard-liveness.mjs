#!/usr/bin/env node
/**
 * R73（2026-11-06）：**死判据守卫（V8 运行期覆盖率版）**。
 *
 * ## 为什么不用静态分析
 * R72 试过"剥字符串 + 统计引用"：在含大量正则字面量的脚本上**行号/引用对齐全坏**（83 项误报）。
 * 「从未执行」才是"死判据"的定义 ⇒ **用运行期事实判定**：
 * 对若干 `check-*.mjs` 跑 `NODE_V8_COVERAGE=<tmp> node <script> --selftest`，读 V8 coverage JSON，
 * 找出**顶层函数里 `count === 0`** 的那些（模板字符串/正则统统无关）。
 *
 * ## 覆盖面（2026-11-27 大刀阔斧扩面，不再靠 20 个脚本撑门面）
 * 事实源 = 仓库里**实际存在**的 `scripts/check-*.mjs`（动态列目录），不是手写白名单。
 * 门槛：被 V8 真跑过的脚本数 / 事实源总数 ≥ `MIN_COVERAGE_RATIO`（60%）。
 * 未覆盖的每一个都必须在 `UNCOVERED_REGISTRY` 里逐条给出 `reason + owner + review_by`；
 * 缺一条 / 登记过期 / 已覆盖却还赖在登记表里 ⇒ 红。
 * `LIVENESS_COVERED` 仍可缩小面做探路，但缩到 60% 以下立刻红（自检不再拿 2 个当正例）。
 *
 * ## 判定与豁免
 * · 只看 `functionName` 匹配 `/assert|[Jj]udg|check|verify/i` 的顶层函数（收窄面试探，见 R73 回执）：
 *   这些正是"判据函数"；`main`/钩子等基础设施**不在面内**，不需要豁免条；
 * · 额外豁免：函数体首行含 `// liveness-exempt: <≥12 字理由>`（极少用）。
 *
 * ## 内容哈希缓存（2026-12-01，P3）
 * 本段是全链最慢的一段（实测 158 s，占 check:* 44%），而它的结论只由**输入**决定：
 * 99 个 `check-*.mjs` 的源码 + 它们 import 的本地模块 + 仓库数据文件。所以把
 * 「绿」的结论按输入哈希缓存，输入未变则**不重复跑 198 次 V8 覆盖率子进程**。
 *
 * · **输入键 = 整个工作树的状态**：`git rev-parse HEAD` + `git status --porcelain -z`
 *   里每个改动/新增/删除项的**内容 sha256**，再叠加本守卫自身源码哈希、判据库哈希、
 *   `CACHE_SCHEMA`/`CACHE_VERSION`、node 版本与平台、覆盖清单（`LIVENESS_COVERED` 也在内）、
 *   **被覆盖脚本实际读到的环境变量取值**、UTC 日期。任何文件的**内容或存在性**变化、
 *   任何会改变判据路径的旋钮变化（`CI`/`NODE_ENV`/`HEALTH_TZ`/…）都换键 ⇒ 不可能
 *   「代码/环境改了还吃旧结论」。刻意选这个粗粒度键：守卫的判据函数是否被执行，取决于
 *   它们读的全部输入（含 docs/ 与 apps/ 的数据文件），而逐脚本依赖清单并不存在，
 *   细粒度键会开出「输入变了但键没变」的假绿口子。环境变量这一面是**动态**抽的
 *   （`envSurface`：从被覆盖脚本源码里抓 `process.env.X`），不是手写清单。
 * · **只缓存绿**：`errors.length > 0` 一律不写盘（缓存里永远只有「当时确实全绿」的记录）。
 * · **结构/覆盖面盘点永远现算**：`inventoryProblems()` 在查缓存**之前**跑，登记腐烂、
 *   review_by 过期、覆盖面跌破 60% 一律即时红，缓存管不着这些判据。
 * · **缺字段/版本不符/键不符/JSON 损坏 ⇒ miss**（不是「读不出来就当绿」）；
 *   git 不可用/非仓库 ⇒ 不缓存（按 miss 跑，绝不假装命中）。
 * · **可关闭**：`--no-cache` 或 `ACF_GUARDS_LIVENESS_CACHE=0`；`--selftest` 路径
 *   **既不读也不写**缓存。缓存目录默认 `node_modules/.cache/acf-guards/`（可被
 *   `ACF_GUARDS_CACHE_DIR` 覆盖，node_modules 不存在时回落 `artifacts/.cache/acf-guards/`）。
 * · **扩面前置条件**：键只看得见 git 里的东西（含未跟踪文件），**看不见 gitignored 产物**。
 *   所以若将来把"读 gitignored 产物字节"的守卫（如 `check-desktop-bundle-drift`）纳入覆盖清单，
 *   必须先把那些产物路径并入键材料 —— 否则就是「产物变了、结论复用了」的假绿。
 *   同理，新增的判据若通过**动态名**读环境变量（`process.env[name]`），`envSurface` 抓不到，
 *   必须显式 `CACHE_VERSION + 1` 并把它加进底线集合。
 *
 *   ⚠️ 并发执行（2026-12-31）：旧实现逐脚本 `spawnSync`（~120 个脚本 × 2 入口 = ~240 个子进程**串行**，
 *   CI 实测 435s / schedule 528s，是 check 段最长单项）。子进程彼此独立、判据只读各自的 coverage 目录 ⇒
 *   改成有界并发池（`checkParallel` / `deadJudgesInParallel`，默认 `min(8, max(2, 可用核数))`，可被
 *   `ACF_LIVENESS_CONCURRENCY` 覆盖）；每个脚本内部仍按原顺序跑 `--selftest` → 主跑，聚合口径
 *   （`collectDeadJudges`）与 errors 文案与串行版**共用同一份**（`summarizeLiveness`），结果逐字等价。
 *   同步的 `check()` / `deadJudgesIn()` 原样保留（selftest 用例是同步 `reportCases`，依赖它们）。
 *
 * ## 用法
 *   node scripts/check-guard-liveness.mjs [--selftest] [--no-cache] [--cache-status]
 *   ACF_LIVENESS_CONCURRENCY=8 node scripts/check-guard-liveness.mjs   # 覆盖并发度（只影响墙钟）
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, resolve, dirname } from "node:path";
import { availableParallelism, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { expectExit, makeFixtureRepo, reportCases, runGuard } from "./lib/guard-selftest.mjs";
import { printCoverageBanner } from "./lib/agent-coverage.mjs";
import { isMainEntry } from "./lib/script-entry.mjs";

printCoverageBanner(import.meta.url, "push");

const HERE = fileURLToPath(import.meta.url);
export const REPO_ROOT = resolve(dirname(HERE), "..");
/**
 * 本仓能在这台机器上**快速跑完 selftest 且零误报**的 `check-*` 子集（20 个，实测 ~23s）。
 *
 * ## 未覆盖的 65 个为什么跳过（R84 实测分类，**不许静默**）
 * · **需要 docker / 本地 PG / 外部服务**：`check-compose-*`、`check-race-*`、`check-env-drift` 等；
 * · **需要完整构建产物 / 30s+ 长跑**：`check-desktop-*`、`check-failure-classifiers*`、`check-protocol-*`、`check-cross-end-*`（要跑三端）、`check-guards-wired`；
 * · **本身是本守卫或与之同源**：`check-guard-liveness.mjs` 自身递归跑会翻倍，未纳入。
 * 扩面原则（你定的）：**每加一个必须先验证真仓库零误报**，宁可慢扩。
 */
/** 可用 `LIVENESS_COVERED=a.mjs,b.mjs` 覆盖（扩面探路用；CI 不设置该变量）。 */
export const MIN_COVERAGE_RATIO = 0.6;
export const SELF_SCRIPT = "check-guard-liveness.mjs";

/** 缓存记录的结构版本：字段语义变了必须 +1（旧记录随即被判 miss，不是被 reinterpret）。 */
export const CACHE_SCHEMA = 1;
/** 判据口径版本：改判据函数、改覆盖面口径、改子进程入口（如"两种入口都要跑"）必须 +1。 */
export const CACHE_VERSION = 1;
export const CACHE_FILE = "check-guard-liveness.json";
export const CACHE_DIR_REL = "node_modules/.cache/acf-guards";
export const CACHE_DIR_ENV = "ACF_GUARDS_CACHE_DIR";
export const CACHE_DISABLE_ENV = "ACF_GUARDS_LIVENESS_CACHE";

/**
 * 本仓能零依赖、离线、秒级跑完 `--selftest` + 主跑的脚本（2026-11-27 实测候选面）。
 * 这是**覆盖清单**，不是事实源：事实源由 `listGuardScripts()` 动态列目录得到；
 * 清单里的脚本若不再存在会被过滤，并从分母里消失（登记同步回收）。
 */
export const COVERED_DEFAULT = [
  "check-admin-api-lock-consistency.mjs",
  "check-agent-event-causation.mjs",
  "check-agent-event-limits.mjs",
  "check-agent-index-names.mjs",
  "check-agent-stub-fidelity.mjs",
  "check-agent-write-sanitize.mjs",
  "check-alerts-rules.mjs",
  "check-api-e2e-collected.mjs",
  "check-api-error-format.mjs",
  "check-atlas-counts.mjs",
  "check-audit-actions-doc.mjs",
  "check-brand-drift.mjs",
  "check-brand-drift.selftest.mjs",
  "check-categories-single-source.mjs",
  "check-cli-doc-flags.mjs",
  "check-cli-doc.mjs",
  "check-collaborator-self-call.mjs",
  "check-compose-sandbox.mjs",
  "check-compose-service-env.mjs",
  "check-conditional-writes.mjs",
  "check-config-reload-parity.mjs",
  "check-constant-time-compare.mjs",
  "check-consumer-routes.mjs",
  "check-coverage-floor.mjs",
  "check-credential-columns.mjs",
  "check-cron-guard.mjs",
  "check-cron-leader-gate.mjs",
  "check-cross-end-consistency.mjs",
  "check-dependency-review.mjs",
  "check-desktop-agent-packaging.mjs",
  "check-desktop-bundle-drift.mjs",
  "check-desktop-rollback-path.mjs",
  "check-desktop-selftests-wired.mjs",
  "check-desktop-update-chain.mjs",
  "check-destructive-global-commands.mjs",
  "check-e2e-skip-headers.mjs",
  "check-enum-consumers.mjs",
  "check-enum-drift.mjs",
  "check-env-drift.mjs",
  "check-env-entry-sweep.mjs",
  "check-env-switch-default-policy.mjs",
  "check-error-i18n.mjs",
  "check-error-migration.mjs",
  "check-examples-code.mjs",
  "check-executor-node-env-hermetic.mjs",
  "check-executor-shell-runtime.mjs",
  "check-fact-source-freshness.mjs",
  "check-failure-classifiers.mjs",
  "check-failure-reasons.mjs",
  "check-handwritten-copies.mjs",
  "check-i18n-placeholders.mjs",
  "check-i18n-zh-translation.mjs",
  "check-image-pinned.mjs",
  "check-index-drift.mjs",
  "check-infra-doc-counts.mjs",
  "check-interface-maps.mjs",
  "check-jest-cli-flags.mjs",
  "check-lint-gates.mjs",
  "check-live-probes-intact.mjs",
  "check-live-probes-intact.selftest.mjs",
  "check-live-specs-wired.mjs",
  "check-mcp-admin-dto-reconcile.mjs",
  "check-mcp-error-hints.mjs",
  "check-mcp-path-safety.mjs",
  "check-metric-docs.mjs",
  "check-migration-symmetry.mjs",
  "check-migrations.mjs",
  "check-module-cycles.mjs",
  "check-mutation-residue.mjs",
  "check-no-hoisting.mjs",
  "check-openapi-response-schema.mjs",
  "check-ops-runbook.mjs",
  "check-optional-dep-silent-noop.mjs",
  "check-overrides-single-source.mjs",
  "check-package-adoption.mjs",
  "check-password-policy-sync.mjs",
  "check-posture-matrix-tables.mjs",
  "check-protocol-breaking.mjs",
  "check-protocol-three-way.mjs",
  "check-publishable-wiring.mjs",
  "check-query-param-required.mjs",
  "check-race-selftests-wired.mjs",
  "check-reserved-slots-consumer.mjs",
  "check-runner-labels.mjs",
  "check-sandbox-limit-order.mjs",
  "check-sanitize-parity.mjs",
  "check-script-main-guard.mjs",
  "check-sdk-docs-truthfulness.mjs",
  "check-selftests-wired.mjs",
  "check-shared-cache-lock.mjs",
  "check-shared-lib-declarations.mjs",
  "check-shell-multibyte-var.mjs",
  "check-size-caps.mjs",
  "check-source-text-contracts.mjs",
  "check-spec-coupling-surfaces.mjs",
  "check-ssrf-deny-parity.mjs",
  "check-ssrf-three-way-matrix.mjs",
  "check-strictness.mjs",
  "check-supply-chain.mjs",
  "check-template-manifest.mjs",
  "check-throttler-whitelist.mjs",
  "check-typecheck-covers-specs.mjs",
  "check-updatedapp-parity.mjs",
  "check-upgrade-notes.mjs",
  "check-user-facing-language.mjs",
  "check-version-line.mjs",
  "check-web-type-drift.mjs",
  "check-web-type-field-drift.mjs",
  "check-windows-gui-script.mjs",
  "check-workflow-actions-pinned.mjs",
  "check-workflow-yaml.mjs",
];

/** 未覆盖清单：逐条 `reason + owner + review_by`，过期红、腐烂红、已覆盖还赖着红。 */
export const UNCOVERED_REGISTRY = {
  "check-event-catalog-parity.mjs": {
    reason:
      "14 条判据全部在 --selftest 的真子进程夹具里执行（父进程只派发 selftest/main），" +
      "V8 覆盖统计只看主进程 ⇒ collect/evaluate 判据函数被误判为死判据。" +
      "主跑已双面接线：test:guards:repo 本地 caller + ci.yml Event catalog parity step。",
    owner: "owner-event-catalog-guard",
    review_by: "2027-06-30",
  },
  [SELF_SCRIPT]: {
    reason: "自指递归：本守卫若覆盖自己，V8 子进程会再拉起本守卫形成翻倍/死循环",
    owner: "guard-smith",
    review_by: "2099-12-31",
  },
  "check-admin-web-e2e-wired.mjs": {
    reason:
      "主跑要读真实仓库的全部 admin-web e2e spec 与 ci.yml；自检是 12 条真子进程夹具" +
      "（父进程只执行 selftest()，V8 顶层判据函数统计会把 check() 误判为死判据）。" +
      "主跑已双面接线：test:guards:chain + ci.yml 的 admin-web-browser-e2e。",
    owner: "owner-platform-10",
    review_by: "2027-06-30",
  },
  "check-guards-wired.mjs": {
    reason:
      "互指递归（2026-11-28 事故根因）：wired 的 coverage-registry 也登记了本守卫" +
      "（runGuard 探针），本守卫若再覆盖 wired 就形成 wired→liveness→wired→… 递归对——" +
      "wired main() 176s > wired 对子进程的 120s SIGKILL ⇒ 每次全量跑必杀掉一层" +
      "liveness（SIGKILL 下 finally rmSync 不执行 ⇒ 泄漏一个 acf-live-* 目录 + " +
      "一批孤儿探针进程）。掐断方向：registry 里 liveness 条目已改 args:[--selftest]，" +
      "本侧不再覆盖 wired。",
    owner: "guard-smith",
    review_by: "2027-05-31",
  },
  "check-desktop-installer-size.mjs": {
    reason:
      "P1 安装包体积闸（2026-12-15 实测）：主跑要量**真产物** apps/executor-desktop/dist-electron 的 dmg/exe 字节数，" +
      "而本机与 test:guards 的容器里都没有出包产物，实测裸跑 exit 1（✖ 安装产物目录不存在）——" +
      "这个红是刻意的（「空产物目录 = 红」写在脚本头注，防止 0 个越界冒充绿），把主跑塞进 liveness 只会稳定红。" +
      "判据本体 15 条用例全在 --selftest 的真子进程夹具里跑，父进程 V8 统计看不到；" +
      "自检已双面接线：本地 test:guards:repo 的 check:desktop-installer-size:selftest 段 + ci.yml 的同一 npm script。" +
      "产物字节数的真闸由 release-desktop.yml 在出包后跑主跑。",
    owner: "owner-platform-1",
    review_by: "2027-06-30",
  },
  "check-npm-audit-exemptions.mjs": {
    reason: "主跑需要 npm registry 网络（离线门禁只跑 --selftest，真实审计在 CI npm-audit job）",
    owner: "guard-smith",
    review_by: "2099-12-31",
  },
  "check-release-hygiene.mjs": {
    reason: "主跑需要 GITHUB_TOKEN 与网络，由 release-hygiene.yml 周跑；本地只跑离线 selftest",
    owner: "guard-smith",
    review_by: "2099-12-31",
  },
  "check-callback-contract-drift.mjs": {
    reason: "没有 --selftest 入口且主跑依赖三端生成产物，由 check:callback-contract-drift 单独执行",
    owner: "guard-smith",
    review_by: "2099-12-31",
  },
  "check-failure-classifiers-reverse-proof.mjs": {
    reason: "反向探针脚本（故意构造反例），由 check:failure-classifiers:reverse-proof 单独执行",
    owner: "guard-smith",
    review_by: "2099-12-31",
  },
  "check-release-config.mjs": {
    reason: "V8 实测 checkRepo 判据 count=0（死判据），需业务 owner 接线；不得靠 liveness-exempt 掩盖",
    owner: "guard-smith",
    review_by: "2026-12-31",
  },
  "check-log-sanitization.mjs": {
    reason:
      "只读报告型守卫：主跑默认只打印 C0 净化覆盖报告（2 处观察点、0 残留），" +
      "--strict 才对残留转红；核心判据在 --selftest 的 10 条用例（含 6 条反证），" +
      "已双面接线 test:guards:selftests + ci.yml guards job。V8 子进程统计不到主跑的判据函数，" +
      "故登记为未覆盖而非伪造覆盖计数。",
    owner: "owner-security-logging",
    review_by: "2027-06-30",
  },
};

/** 事实源：实际存在的 `scripts/check-*.mjs`（动态列，不用手写分母）。 */
export function listGuardScripts(root = REPO_ROOT) {
  try {
    return readdirSync(join(root, "scripts"))
      .filter((f) => /^check-.*\.mjs$/.test(f))
      .sort();
  } catch {
    return null;
  }
}

/** 调用时求值：`LIVENESS_COVERED` 可缩小面（自检用），默认 = COVERED_DEFAULT。 */
export function coveredList(root = REPO_ROOT) {
  const envList = (process.env.LIVENESS_COVERED ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const list = envList.length > 0 ? envList : COVERED_DEFAULT;
  return list.filter((f) => existsSync(join(root, "scripts", f)));
}

/** 覆盖面/登记表自洽判据（不跑子进程，供 selftest 与 main 共用）。 */
export function inventoryProblems(root = REPO_ROOT, {
  registry = UNCOVERED_REGISTRY,
  minRatio = MIN_COVERAGE_RATIO,
  minUniverse = 50,
  covered = coveredList(root),
  universe = listGuardScripts(root),
} = {}) {
  const errors = [];
  if (universe === null || universe.length < minUniverse) {
    return [`事实源塌方：scripts/check-*.mjs 只列出 ${universe?.length ?? 0} 个（下界 ${minUniverse}）—— 分母不可信`];
  }
  const universeSet = new Set(universe);
  const coveredSet = new Set(covered);
  const ratio = coveredSet.size / universe.length;
  if (ratio < minRatio) {
    errors.push(
      `覆盖面只有 ${coveredSet.size}/${universe.length}（${(ratio * 100).toFixed(1)}%）< 门槛 ${(minRatio * 100).toFixed(0)}%` +
        `—— 判据面被缩小（LIVENESS_COVERED 或 COVERED_DEFAULT 塌方），不许静默绿`,
    );
  }
  for (const script of universe) {
    if (coveredSet.has(script)) continue;
    const entry = registry?.[script];
    if (!entry) {
      errors.push(`未覆盖且未登记：scripts/${script} —— 逐条补 reason + owner + review_by，或纳入覆盖清单`);
      continue;
    }
    for (const field of ["reason", "owner", "review_by"]) {
      if (typeof entry[field] !== "string" || entry[field].trim().length < (field === "review_by" ? 10 : 6)) {
        errors.push(`未覆盖登记 scripts/${script} 的 ${field} 缺失/过短 —— 无理由的后门不许放行`);
      }
    }
    if (typeof entry.review_by === "string" && /^\d{4}-\d{2}-\d{2}$/.test(entry.review_by)) {
      if (entry.review_by < new Date().toISOString().slice(0, 10)) {
        errors.push(`未覆盖登记 scripts/${script} 的 review_by=${entry.review_by} 已过期 —— 复核期限已过`);
      }
    }
  }
  for (const [script, entry] of Object.entries(registry ?? {})) {
    if (!universeSet.has(script)) {
      errors.push(`未覆盖登记 ${script} 已无对应脚本（登记腐烂）—— 请回收；entry=${JSON.stringify(entry)}`);
    } else if (coveredSet.has(script)) {
      errors.push(`scripts/${script} 已被覆盖却仍留在未覆盖登记表 —— 登记该回收了`);
    }
  }
  errors.meta = { universe: universe.length, covered: coveredSet.size, ratio };
  return errors;
}

export const JUDGE_NAME_RE = /assert|[Jj]udg|check|verify/i;

function lineOf(src, offset) {
  return src.slice(0, offset).split("\n").length;
}

/** coverage 临时目录的落点：可配置（ACF_COVERAGE_TMPDIR），默认 /dev/shm。
 *  为什么不直接用 tmpdir()：2026-11-28 事故——/tmp 是带 usrquota 的 tmpfs（6.5G），
 *  guard-liveness 全量跑会产生 ~99 个 acf-live-* 目录（每个 60-100M coverage
 *  JSON）。正常 finally 能清；但链 runner 被强杀（SIGKILL/SIGTERM 时 npm→sh→node
 *  子树里 detached 的 liveness 存活成孤儿）或 90s timeout 杀掉子进程时，残留
 *  无人回收，累积到 5.2G 触发 EDQUOT，dsh 的 bash/write 工具全体失效。
 *  /dev/shm 同为 tmpfs 但默认无 usrquota，且同机还有 DSH 工具链写 /tmp——
 *  把 coverage 挪走是单一最有效隔离。脚本不受影响：V8 只要求目录可写。 */
export function coverageTmpRoot() {
  return process.env.ACF_COVERAGE_TMPDIR || "/dev/shm";
}

/** 兜底清扫：把本族残留（超过 maxAgeMs 或全局超预算）按代际删掉。
 *  只删 `acf-live-` 前缀 + 本用户的目录，绝不越界。 */
function sweepStaleLiveDirs(maxAgeMs = 30 * 60_000) {
  const base = coverageTmpRoot();
  try {
    const now = Date.now();
    for (const name of readdirSync(base)) {
      if (!name.startsWith("acf-live-")) continue;
      const abs = join(base, name);
      try {
        if (now - statSync(abs).mtimeMs < maxAgeMs) continue;
        rmSync(abs, { recursive: true, force: true });
      } catch { /* ignore：他人目录/竞态删除 */ }
    }
  } catch { /* base 不可读：结构红会由后续 mkdtemp 失败兜住 */ }
}

/** coverage 临时目录：优先 coverageTmpRoot()（CI 上是 /dev/shm），不可写时回落 tmpdir() 并先扫一次陈年残留。 */
function makeCoverageDir() {
  try {
    return mkdtempSync(join(coverageTmpRoot(), "acf-live-"));
  } catch {
    sweepStaleLiveDirs();
    return mkdtempSync(join(tmpdir(), "acf-live-"));
  }
}

/** 并发度旋钮：默认 `min(8, max(2, 可用核数))`；env 覆盖只影响墙钟，不改任何判据。 */
export const LIVENESS_CONCURRENCY_ENV = "ACF_LIVENESS_CONCURRENCY";
export function livenessConcurrency(env = process.env) {
  const raw = Number.parseInt(env[LIVENESS_CONCURRENCY_ENV] ?? "", 10);
  if (Number.isInteger(raw) && raw >= 1) return Math.min(raw, 16);
  return Math.max(2, Math.min(8, availableParallelism()));
}

/** 把目录里两次入口产出的 coverage JSON 聚合成「零执行判据函数」（同步/并发两条入口共用同一份口径）。 */
function collectDeadJudges(dir, script, abs) {
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  if (files.length === 0) return { skipped: `没有产出 coverage（可能无 --selftest 或崩溃）` };
  const src = readFileSync(abs, "utf8");
  // **跨多次运行聚合**：`--selftest` 与 `main()` 各产出一份 coverage，
  // 某函数可能只在前者或后者里被执行 ⇒ 必须取**最大值**再判死（R73 实测：只看单次会误报 `check`）。
  const counts = new Map();
  for (const f of files) {
    const cov = JSON.parse(readFileSync(join(dir, f), "utf8"));
    for (const entry of cov.result ?? []) {
      if (!String(entry.url ?? "").endsWith(`/scripts/${script}`)) continue;
      for (const fn of entry.functions ?? []) {
        const name = String(fn.functionName ?? "");
        if (!name || name === "anonymous") continue;
        if (!JUDGE_NAME_RE.test(name)) continue;
        const count = (fn.ranges ?? []).reduce((a, r) => a + (r.count ?? 0), 0);
        const line = lineOf(src, fn.ranges?.[0]?.startOffset ?? 0);
        const prev = counts.get(name);
        counts.set(name, {
          count: Math.max(count, prev?.count ?? 0),
          line: prev?.line ?? line,
        });
      }
    }
  }
  const dead = [...counts.entries()]
    .filter(([, v]) => v.count === 0)
    .map(([name, v]) => ({ name, line: v.line }));
  return { dead };
}

/** 跑一个脚本的 selftest 并返回其 coverage 里的"零执行判据函数"。 */
export function deadJudgesIn(root, script) {
  const dir = makeCoverageDir();
  try {
    const abs = join(root, "scripts", script);
    if (!existsSync(abs)) return { skipped: `脚本不存在：${script}` };
    // **两种入口都要跑**：`--selftest` 覆盖自检路径，**不带参数**覆盖 `main()` 路径；
    // 只跑 `--selftest` 会把 `check()` 本身算成 0 执行（R73 实测的假阳），因为它由 `main()` 调用。
    for (const args of [["--selftest"], []]) {
      spawnSync("node", [abs, ...args], {
        cwd: root,
        env: { ...process.env, NODE_V8_COVERAGE: dir },
        encoding: "utf8",
        timeout: 90_000,
      });
    }
    return collectDeadJudges(dir, script, abs);
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/** Promise 版单次子进程：与 `spawnSync(..., { timeout: 90_000 })` 同语义（超时 SIGKILL；stdout/stderr 丢弃）。 */
function spawnCoverageRun(abs, args, root, dir) {
  return new Promise((done) => {
    const child = spawn("node", [abs, ...args], {
      cwd: root,
      env: { ...process.env, NODE_V8_COVERAGE: dir },
      stdio: "ignore",
    });
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
    }, 90_000);
    const finish = () => {
      clearTimeout(timer);
      done();
    };
    child.on("error", finish);
    child.on("close", finish);
  });
}

/** `deadJudgesIn` 的并发版（同一份 `collectDeadJudges` 判据，只把两次 spawn 换成 Promise）。 */
export async function deadJudgesInParallel(root, script) {
  const dir = makeCoverageDir();
  try {
    const abs = join(root, "scripts", script);
    if (!existsSync(abs)) return { skipped: `脚本不存在：${script}` };
    for (const args of [["--selftest"], []]) {
      await spawnCoverageRun(abs, args, root, dir);
    }
    return collectDeadJudges(dir, script, abs);
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

/** 由逐脚本结果汇总 errors（`check` 与 `checkParallel` 共用；meta 口径逐字一致）。 */
function summarizeLiveness(results, meta) {
  const errors = [];
  let covered = 0;
  const skipped = [];
  for (const { script, res } of results) {
    if (res.skipped) {
      // 旧实现把它当软跳过 —— 正是「覆盖面 20/104 却报绿」的成因之一。
      errors.push(
        `scripts/${script} 列入覆盖清单却${res.skipped} —— 要么修好入口，要么移入未覆盖登记（带理由）`,
      );
      skipped.push(`${script}：${res.skipped}`);
      continue;
    }
    covered += 1;
    for (const d of res.dead) {
      errors.push(
        `scripts/${script}:${d.line} 判据函数 \`${d.name}\` **在执行期间从未被调用** —— ` +
          `死判据（V8 覆盖率 count=0）。请接线，或在函数体首行写 \`// liveness-exempt: <≥12 字理由>\``,
      );
    }
  }
  if (covered === 0) errors.push(`没有任何脚本产出可用覆盖率 —— 判据面为空（不许静默跳过）`);
  errors.meta = { covered, skipped, ...meta };
  return errors;
}

/** 盘点即红时的统一返回（check / checkParallel 共用）。 */
function inventoryFailure(inventory, options) {
  inventory.meta = inventory.meta ?? {};
  inventory.meta.registered = Object.keys(options.registry ?? UNCOVERED_REGISTRY).length;
  return inventory;
}

export function check(root = REPO_ROOT, options = {}) {
  const inventory = inventoryProblems(root, options);
  if (inventory.length > 0) return inventoryFailure(inventory, options);
  const registry = options.registry ?? UNCOVERED_REGISTRY;
  const COVERED = options.covered ?? coveredList(root);
  const results = COVERED.map((script) => ({ script, res: deadJudgesIn(root, script) }));
  return summarizeLiveness(results, {
    universe: inventory.meta.universe,
    ratio: inventory.meta.ratio,
    registered: Object.keys(registry).length,
  });
}

/** `check` 的并发版（CLI 主跑用）：有界并发池跑逐脚本子进程，errors/meta 与串行版逐字一致。 */
export async function checkParallel(root = REPO_ROOT, options = {}, { concurrency = livenessConcurrency() } = {}) {
  const inventory = inventoryProblems(root, options);
  if (inventory.length > 0) return inventoryFailure(inventory, options);
  const registry = options.registry ?? UNCOVERED_REGISTRY;
  const COVERED = options.covered ?? coveredList(root);
  const results = new Array(COVERED.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= COVERED.length) return;
      results[i] = { script: COVERED[i], res: await deadJudgesInParallel(root, COVERED[i]) };
    }
  };
  const pool = Math.max(1, Math.min(concurrency, COVERED.length));
  await Promise.all(Array.from({ length: pool }, worker));
  return summarizeLiveness(results, {
    universe: inventory.meta.universe,
    ratio: inventory.meta.ratio,
    registered: Object.keys(registry).length,
  });
}

/* ─────────────────────────── 内容哈希缓存（P3） ─────────────────────────── */

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

/** 文件内容哈希；读不到 ⇒ null（调用方按"输入不可知"处理，不猜）。 */
function fileDigest(abs) {
  try {
    return sha256(readFileSync(abs));
  } catch {
    return null;
  }
}

function gitOut(args, root) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  if (r.error || r.status !== 0 || typeof r.stdout !== "string") return null;
  return r.stdout;
}

/** `git status --porcelain=v1 -z` 的解析（rename 多带一个原始路径字段）。 */
export function parsePorcelainZ(text) {
  const fields = String(text ?? "").split("\0");
  const out = [];
  for (let i = 0; i < fields.length; i += 1) {
    const rec = fields[i];
    if (!rec) continue;
    const code = rec.slice(0, 2);
    const path = rec.slice(3);
    if (!path) continue;
    const entry = { code, path };
    if (/[RC]/.test(code)) {
      const orig = fields[i + 1];
      i += 1;
      if (orig) entry.origPath = orig;
    }
    out.push(entry);
  }
  return out;
}

/**
 * 行为面环境变量：**数据驱动**地从被覆盖脚本源码里抽出它们实际读到的 `process.env.X`，
 * 再加上几条底线（CI/NODE_ENV/NODE_OPTIONS/TZ/本守卫自己的两个口子）。
 *
 * 为什么必须进键：被覆盖守卫里有 `HEALTH_TZ` / `STC_TODAY` / `TASK_MEMORY_LIMIT_MB` /
 * `EXECUTOR_ALLOW_PRIVATE_NETWORK` 这类**会改变判据执行路径**的旋钮 —— 同一棵树、换一个
 * 环境变量就可能让某个判据函数不再被执行。只哈希文件内容会漏掉这一面。
 */
export function envSurface(root = REPO_ROOT, covered = coveredList(root)) {
  const names = new Set([
    "CI",
    "NODE_ENV",
    "NODE_OPTIONS",
    "TZ",
    "LIVENESS_COVERED",
    CACHE_DISABLE_ENV,
    CACHE_DIR_ENV,
  ]);
  for (const script of covered) {
    let body;
    try {
      body = readFileSync(join(root, "scripts", script), "utf8");
    } catch {
      continue;
    }
    for (const m of body.matchAll(/process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g)) names.add(m[1]);
    for (const m of body.matchAll(/process\.env\[["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]\]/g)) names.add(m[1]);
  }
  return [...names].sort().map((name) => [name, process.env[name] ?? null]);
}

/**
 * 输入键：工作树状态的全量指纹。返回 `{ key, head, manifest }`；不可得 ⇒ `null`。
 *
 * 为什么不是"被覆盖脚本的哈希"就够：判据函数是否被执行，取决于它们运行期**读到的一切**
 * （`docs/` 与 `apps/` 的数据、`scripts/*.json` 契约、目录里有哪些文件）。逐脚本的依赖清单
 * 在这套守卫里不存在 ⇒ 只哈希脚本本身会漏掉"数据改了、判据不再执行"。整树状态是这套
 * 判据可证的**充分**输入面，代价是任何改动都换键（粗粒度、但不会假绿）。
 *
 * 键材料（缺一项就是一个假绿口子，改这个列表必须想清楚）：
 *   ① `HEAD` + 每个改动/新增/删除项的**内容 sha256**（整树状态）；
 *   ② 本守卫自身源码 + selftest 判据库（判据本体变了，旧结论就不算数）；
 *   ③ `CACHE_SCHEMA` / `CACHE_VERSION`（口径版本，人工 +1 的显式动作）；
 *   ④ node 版本 + 平台（V8 覆盖率语义随引擎变）；
 *   ⑤ 覆盖清单（`LIVENESS_COVERED` / `COVERED_DEFAULT`）；
 *   ⑥ 被覆盖脚本实际读到的环境变量取值（见 `envSurface`）；
 *   ⑦ UTC 日期（判据里有按 `new Date()` 比较的 review_by 期限，跨日必须失效）。
 */
export function computeInputKey(root = REPO_ROOT, env = process.env) {
  const head = String(gitOut(["rev-parse", "HEAD"], root) ?? "").trim();
  if (!head) return null; // 非 git 仓库 / 无提交 / git 不可用 ⇒ 不缓存（绝不假装命中）
  const status = gitOut(["status", "--porcelain=v1", "-z", "--untracked-files=all"], root);
  if (status === null) return null;
  const covered = coveredList(root);
  const manifest = parsePorcelainZ(status)
    .map((e) => ({ code: e.code, path: e.path, sha256: fileDigest(join(root, e.path)) ?? "absent" }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const material = {
    schema: CACHE_SCHEMA,
    version: CACHE_VERSION,
    guardSha256: fileDigest(HERE) ?? "absent",
    selftestLibSha256: fileDigest(join(REPO_ROOT, "scripts", "lib", "guard-selftest.mjs")) ?? "absent",
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    today: new Date().toISOString().slice(0, 10),
    head,
    covered,
    env: envSurface(root, covered),
    manifest,
  };
  return { key: sha256(JSON.stringify(material)), head, manifest };
}

/** 缓存目录：默认 node_modules/.cache/acf-guards（git 忽略），可 env 覆盖。 */
export function cacheDir(root = REPO_ROOT, env = process.env) {
  const override = String(env[CACHE_DIR_ENV] ?? "").trim();
  if (override) return resolve(root, override);
  if (existsSync(join(root, "node_modules"))) return join(root, CACHE_DIR_REL);
  if (existsSync(join(root, "artifacts"))) return join(root, "artifacts", ".cache", "acf-guards");
  return null; // 无处安放 ⇒ 不缓存（按 miss 跑）
}

export function cacheDisabledByEnv(env = process.env) {
  const raw = String(env[CACHE_DISABLE_ENV] ?? "").trim();
  if (raw === "") return false;
  return /^(0|false|off|no)$/i.test(raw);
}

/** 缓存开关决策（纯函数）：`--selftest` 一律不读写缓存。 */
export function cacheDecision(argv = [], env = process.env) {
  const args = Array.isArray(argv) ? argv : [];
  if (args.includes("--selftest")) return { enabled: false, reason: "--selftest 路径既不读也不写缓存" };
  if (args.includes("--no-cache")) return { enabled: false, reason: "--no-cache" };
  if (cacheDisabledByEnv(env)) return { enabled: false, reason: `${CACHE_DISABLE_ENV}=${env[CACHE_DISABLE_ENV]}` };
  return { enabled: true, reason: "" };
}

/** 记录结构校验：任何一项不合 ⇒ 视为 miss（"读不懂"绝不当绿）。 */
export function validCacheRecord(rec, key) {
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) return false;
  if (rec.schema !== CACHE_SCHEMA) return false;
  if (rec.version !== CACHE_VERSION) return false;
  if (typeof rec.key !== "string" || rec.key.length === 0 || rec.key !== key) return false;
  if (typeof rec.node !== "string" || rec.node.length === 0) return false;
  if (typeof rec.platform !== "string" || rec.platform.length === 0) return false;
  if (rec.head !== null && (typeof rec.head !== "string" || rec.head.length !== 40)) return false;
  if (typeof rec.createdAt !== "string" || Number.isNaN(Date.parse(rec.createdAt))) return false;
  if (!Number.isFinite(rec.elapsedMs) || rec.elapsedMs < 0) return false;
  if (!Array.isArray(rec.manifest)) return false;
  const meta = rec.meta;
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return false;
  if (!Number.isFinite(meta.covered) || meta.covered < 1) return false; // 绿 = 至少真跑过一个脚本
  if (!Number.isFinite(meta.universe) || meta.universe < meta.covered) return false;
  if (typeof meta.ratio !== "number" || meta.ratio < MIN_COVERAGE_RATIO) return false;
  if (!Number.isFinite(meta.registered) || meta.registered < 0) return false;
  return true;
}

/** 原样读记录（不校验；`--cache-status` 用它做键差异对照）。 */
export function readCacheRecord(dir) {
  if (!dir) return null;
  let raw;
  try {
    raw = readFileSync(join(dir, CACHE_FILE), "utf8");
  } catch {
    return null;
  }
  try {
    const rec = JSON.parse(raw);
    return rec && typeof rec === "object" && !Array.isArray(rec) ? rec : null;
  } catch {
    return null;
  }
}

/** 命中判定：文件缺失/JSON 损坏/结构不合/键不符 ⇒ null（miss）。 */
export function readCache(dir, key) {
  const rec = readCacheRecord(dir);
  return validCacheRecord(rec, key) ? rec : null;
}

function pickMeta(meta = {}) {
  return {
    covered: Number(meta.covered ?? 0),
    universe: Number(meta.universe ?? 0),
    ratio: Number(meta.ratio ?? 0),
    registered: Number(meta.registered ?? 0),
  };
}

/** 原子写（tmp + rename）：并发写入不会留半截 JSON。失败只是少一次复用，不是红。 */
export function writeCache(dir, record) {
  if (!dir) return false;
  try {
    mkdirSync(dir, { recursive: true });
    const target = join(dir, CACHE_FILE);
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n", "utf8");
    renameSync(tmp, target);
    return true;
  } catch {
    return false;
  }
}

/**
 * 判据 + 缓存：盘点现算（缓存不参与结构判据）→ 命中复用 → 否则真跑。
 * `cache` = `{ dir, key, head?, manifest? }` 或 `null`（禁用/不可用）。
 */
export function runCheck(root = REPO_ROOT, options = {}, cache = null) {
  const inventory = inventoryProblems(root, options);
  if (inventory.length > 0) {
    inventory.meta = inventory.meta ?? {};
    inventory.meta.registered = Object.keys(options.registry ?? UNCOVERED_REGISTRY).length;
    return { errors: inventory, meta: inventory.meta, cache: { state: "skipped-red", reason: "盘点即红：缓存不参与结构/覆盖面判据" } };
  }
  if (cache) {
    const hit = readCache(cache.dir, cache.key);
    if (hit) return { errors: [], meta: pickMeta(hit.meta), cache: { state: "hit", record: hit } };
  }
  const t0 = Date.now();
  const errors = check(root, options);
  return { errors, meta: errors.meta ?? {}, cache: { state: cache ? "miss" : "off", elapsedMs: Date.now() - t0 } };
}

/** runCheck + 只在**全绿**时落盘（失败结果绝不进缓存）。 */
export function runCheckAndCache(root = REPO_ROOT, options = {}, cache = null) {
  return persistGreenCache(cache, runCheck(root, options, cache));
}

/** 全绿且真跑（miss）时把结论写盘；其余原样返回。同步/并发两条入口共用。 */
function persistGreenCache(cache, res) {
  if (cache && res.errors.length === 0 && res.cache.state === "miss") {
    const record = {
      schema: CACHE_SCHEMA,
      version: CACHE_VERSION,
      key: cache.key,
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      head: cache.head ?? null,
      createdAt: new Date().toISOString(),
      elapsedMs: res.cache.elapsedMs,
      manifest: Array.isArray(cache.manifest) ? cache.manifest : [],
      meta: pickMeta(res.meta),
    };
    res.cache = { ...res.cache, written: writeCache(cache.dir, record), record };
  }
  return res;
}

/** `runCheck` 的并发版（CLI 主跑用）：盘点/缓存路径同 `runCheck`，判据换成 `checkParallel`。 */
export async function runCheckParallel(root = REPO_ROOT, options = {}, cache = null) {
  const inventory = inventoryProblems(root, options);
  if (inventory.length > 0) {
    return { errors: inventoryFailure(inventory, options), meta: inventory.meta, cache: { state: "skipped-red", reason: "盘点即红：缓存不参与结构/覆盖面判据" } };
  }
  if (cache) {
    const hit = readCache(cache.dir, cache.key);
    if (hit) return { errors: [], meta: pickMeta(hit.meta), cache: { state: "hit", record: hit } };
  }
  const t0 = Date.now();
  const errors = await checkParallel(root, options);
  return { errors, meta: errors.meta ?? {}, cache: { state: cache ? "miss" : "off", elapsedMs: Date.now() - t0 } };
}

/** `runCheckAndCache` 的并发版：同样只在全绿时落盘。 */
export async function runCheckAndCacheParallel(root = REPO_ROOT, options = {}, cache = null) {
  return persistGreenCache(cache, await runCheckParallel(root, options, cache));
}

const fmtS = (ms) => `${(Number(ms) / 1000).toFixed(1)}s`;

/** `--cache-status`：打印目录/输入键/命中状态与"键为何变"（差异输入逐条列出）。 */
export function cacheStatusReport(root = REPO_ROOT, env = process.env) {
  const lines = [];
  const decision = cacheDecision([], env);
  const dir = cacheDir(root, env);
  lines.push(`缓存开关：${decision.enabled ? "开" : `关（${decision.reason}）`}`);
  lines.push(`缓存目录：${dir ?? "（不可用：node_modules/ 与 artifacts/ 都不存在）"}`);
  lines.push(`${CACHE_DISABLE_ENV}=${env[CACHE_DISABLE_ENV] ?? "（未设置）"}`);
  const info = dir ? computeInputKey(root, env) : null;
  if (!info) {
    lines.push("输入键：不可用（git 不可用 / 非仓库 / 无提交）⇒ 永不命中");
    return lines;
  }
  lines.push(`输入键：${info.key}`);
  lines.push(`基线提交：${info.head}；改动输入 ${info.manifest.length} 个`);
  const strict = readCache(dir, info.key);
  if (strict) {
    lines.push(`状态：HIT（${strict.createdAt} 生成，上次耗时 ${fmtS(strict.elapsedMs)}，记录版本 schema/${strict.schema} v${strict.version}）`);
    return lines;
  }
  const prev = readCacheRecord(dir);
  lines.push("状态：MISS");
  if (!prev) {
    lines.push("  · 没有可复用的记录（首次/已删除/JSON 损坏）");
    return lines;
  }
  if (prev.schema !== CACHE_SCHEMA || prev.version !== CACHE_VERSION) {
    lines.push(`  · 记录版本不符：记录 schema/${prev.schema} v${prev.version} ≠ 当前 schema/${CACHE_SCHEMA} v${CACHE_VERSION}`);
  }
  if (prev.key !== info.key) {
    const before = new Map((Array.isArray(prev.manifest) ? prev.manifest : []).map((e) => [e?.path, e?.sha256]));
    const after = new Map(info.manifest.map((e) => [e.path, e.sha256]));
    const changed = [];
    for (const [path, sha] of after) {
      if (!before.has(path)) changed.push(`新增 ${path}`);
      else if (before.get(path) !== sha) changed.push(`改动 ${path}`);
    }
    for (const path of before.keys()) if (!after.has(path)) changed.push(`回退/消失 ${path}`);
    // 被覆盖脚本优先展示：守卫的判据函数就在 scripts/ 下，诊断先看这一批
    const rank = (line) => (/\sscripts\//.test(line) ? 0 : 1);
    changed.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    lines.push(`  · 输入键变了：${changed.length} 个；基线提交 ${prev.head ?? "?"} → ${info.head}`);
    for (const line of changed.slice(0, 20)) lines.push(`      ${line}`);
    if (changed.length > 20) lines.push(`      …共 ${changed.length} 个`);
  }
  if (!validCacheRecord({ ...prev, key: info.key }, info.key)) {
    lines.push("  · 记录结构不合（缺字段/越界）⇒ 按 miss 处理（读不懂绝不当绿）");
  }
  return lines;
}

function withEnv(name, value, fn) {
  const prev = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try { fn(); } finally {
    if (prev === undefined) delete process.env[name];
    else process.env[name] = prev;
  }
}

/** 造一棵 N 个假 check 脚本的夹具树；covered 之外的进登记表。 */
function livenessFixture({ count = 10, covered = 7, deadAt = -1, expiry = "2099-12-31" } = {}) {
  const names = Array.from({ length: count }, (_, i) => `check-fixture-${i}.mjs`);
  const files = { "package.json": { scripts: {} } };
  names.forEach((name, i) => {
    const body = i === deadAt
      ? `function checkDeadFixture() { return 1; }\nconsole.log("COVERAGE_CASES: 1");\n`
      : `function checkProbeFixture() { return ${i}; }\ncheckProbeFixture();\nconsole.log("COVERAGE_CASES: 1");\n`;
    files[`scripts/${name}`] = body;
  });
  const registry = Object.fromEntries(
    names.slice(covered).map((name) => [name, {
      reason: "fixture 脚本需要外部服务，未纳入 V8 覆盖面",
      owner: "fixture-owner",
      review_by: expiry,
    }]),
  );
  return { names, files, registry };
}

function runSelftest() {
  const cases = [];
  const push = (name, fn) => cases.push({ name, fn });
  const must = (cond, msg) => { if (!cond) throw new Error(msg); };

  push("正例控制组：10 个脚本覆盖 7 个（70%）⇒ 零误报（不再缩到 2 个）", () => {
    const fx = livenessFixture();
    const repo = makeFixtureRepo(fx.files, { prefix: "liveness-fixture-" });
    try {
      withEnv("LIVENESS_COVERED", fx.names.slice(0, 7).join(","), () => {
        const errs = check(repo.dir, { registry: fx.registry, minUniverse: 10 });
        must(errs.length === 0, `期望零误报，实得 ${errs.length} 项：${errs.slice(0, 2).join("；")}`);
      });
    } finally { repo.cleanup(); }
  });

  push("反例①：覆盖面 5/10 = 50% < 60% ⇒ 红", () => {
    const fx = livenessFixture({ covered: 5 });
    const repo = makeFixtureRepo(fx.files, { prefix: "liveness-ratio-" });
    try {
      withEnv("LIVENESS_COVERED", fx.names.slice(0, 5).join(","), () => {
        const errs = check(repo.dir, { registry: fx.registry, minUniverse: 10 });
        must(errs.some((e) => e.includes("覆盖面只有")), `errs=${errs.join("；")}`);
      });
    } finally { repo.cleanup(); }
  });

  push("反例②：未覆盖脚本没写 reason/owner/review_by ⇒ 红", () => {
    const fx = livenessFixture();
    const repo = makeFixtureRepo(fx.files, { prefix: "liveness-signoff-" });
    try {
      withEnv("LIVENESS_COVERED", fx.names.slice(0, 7).join(","), () => {
        const errs = check(repo.dir, { registry: Object.fromEntries(Object.entries(fx.registry).slice(1)), minUniverse: 10 });
        must(errs.some((e) => e.includes("未覆盖且未登记")), `errs=${errs.join("；")}`);
      });
    } finally { repo.cleanup(); }
  });

  push("反例③：登记的 review_by 过期 ⇒ 红（后门不许常青）", () => {
    const fx = livenessFixture({ expiry: "2000-01-01" });
    const repo = makeFixtureRepo(fx.files, { prefix: "liveness-expired-" });
    try {
      withEnv("LIVENESS_COVERED", fx.names.slice(0, 7).join(","), () => {
        const errs = check(repo.dir, { registry: fx.registry, minUniverse: 10 });
        must(errs.some((e) => e.includes("review_by") && e.includes("已过期")), `errs=${errs.join("；")}`);
      });
    } finally { repo.cleanup(); }
  });

  push("反例④：覆盖清单里的判据函数 V8 count=0 ⇒ 红（死判据有牙）", () => {
    const fx = livenessFixture({ deadAt: 0 });
    const repo = makeFixtureRepo(fx.files, { prefix: "liveness-dead-" });
    try {
      withEnv("LIVENESS_COVERED", fx.names.slice(0, 7).join(","), () => {
        const errs = check(repo.dir, { registry: fx.registry, minUniverse: 10 });
        must(errs.some((e) => e.includes("从未被调用")), `errs=${errs.join("；")}`);
      });
    } finally { repo.cleanup(); }
  });

  push("真仓库：默认覆盖面 ≥60%，且未覆盖逐条登记（静态盘点，不缩面）", () => {
    const errs = inventoryProblems(REPO_ROOT);
    must(errs.length === 0, `真仓库盘点红：${errs.slice(0, 3).join("；")}`);
    must(errs.meta.ratio >= MIN_COVERAGE_RATIO, `ratio=${errs.meta.ratio}`);
  });

  push("反例⑤：LIVENESS_COVERED 置空 ⇒ 回落默认清单（空 ≠ 关闭检查）", () => {
    withEnv("LIVENESS_COVERED", "", () => {
      const list = coveredList(REPO_ROOT);
      must(list.length >= 60, `回落清单只有 ${list.length} 个脚本`);
    });
  });

  push("CLI：把覆盖面缩到 2 个 → main exit 1（钉住 process.exit 接线）", () => {
    withEnv("LIVENESS_COVERED", "check-script-main-guard.mjs,check-posture-matrix-tables.mjs", () => {
      expectExit(runGuard(HERE), {
        code: 1,
        contains: ["覆盖面只有"],
        absent: ["死判据守卫通过"],
        withinMs: 5000,
        label: "CLI 覆盖面缩到 2 个",
      });
    });
  });

  // ── P3（2026-12-01）：内容哈希缓存 ──────────────────────────────────────
  /** 缓存夹具：两个覆盖脚本，每次执行都往 runs.log 追加一行（用来数"到底起了几次子进程"）。 */
  const cacheFixture = (deadAt = -1) => {
    const names = ["check-cache-probe-0.mjs", "check-cache-probe-1.mjs"];
    const body = (i) =>
      i === deadAt
        ? `import { appendFileSync } from "node:fs";\nfunction checkDeadCacheProbe() { return 1; }\nappendFileSync(new URL("./runs.log", import.meta.url), "x\\n");\nconsole.log("COVERAGE_CASES: 1");\n`
        : `import { appendFileSync } from "node:fs";\nfunction checkCacheProbe() { return ${i}; }\ncheckCacheProbe();\nappendFileSync(new URL("./runs.log", import.meta.url), "x\\n");\nconsole.log("COVERAGE_CASES: 1");\n`;
    return {
      names,
      files: {
        "package.json": { scripts: {} },
        ...Object.fromEntries(names.map((n, i) => [`scripts/${n}`, body(i)])),
      },
      options: { registry: {}, minUniverse: 2, covered: names },
    };
  };
  const runCount = (dir) => {
    try {
      return readFileSync(join(dir, "scripts", "runs.log"), "utf8").split("\n").filter(Boolean).length;
    } catch {
      return 0;
    }
  };
  const goodRecord = (key) => ({
    schema: CACHE_SCHEMA,
    version: CACHE_VERSION,
    key,
    node: process.version,
    platform: "linux-x64",
    head: null,
    createdAt: new Date().toISOString(),
    elapsedMs: 1234,
    manifest: [],
    meta: { covered: 90, universe: 100, ratio: 0.9, registered: 8 },
  });

  push("缓存：绿跑写盘 ⇒ 第二次命中，且覆盖率子进程一次都不再起", () => {
    const fx = cacheFixture();
    const repo = makeFixtureRepo(fx.files, { prefix: "liveness-cache-" });
    const cacheTmp = mkdtempSync(join(tmpdir(), "acf-guards-cache-"));
    try {
      const cache = { dir: cacheTmp, key: "fixture-key", head: null, manifest: [] };
      const first = runCheckAndCache(repo.dir, fx.options, cache);
      must(first.errors.length === 0, `首次跑应绿，实得：${first.errors.slice(0, 2).join("；")}`);
      must(first.cache.state === "miss" && first.cache.written === true, `首次应 miss 且写盘：${first.cache.state}/written=${first.cache.written}`);
      const afterFirst = runCount(repo.dir);
      must(afterFirst === 4, `2 个脚本 × 2 个入口 ⇒ 期望 4 次执行，实得 ${afterFirst}`);
      const second = runCheckAndCache(repo.dir, fx.options, cache);
      must(second.errors.length === 0, "命中路径也应绿");
      must(second.cache.state === "hit", `第二次应命中，实得 ${second.cache.state}`);
      must(runCount(repo.dir) === afterFirst, `命中后不许再起子进程：执行计数 ${afterFirst} → ${runCount(repo.dir)}`);
      must(second.meta.covered === 2, `命中记录必须带回真数字：${JSON.stringify(second.meta)}`);
    } finally {
      rmSync(cacheTmp, { recursive: true, force: true });
      repo.cleanup();
    }
  });

  push("缓存：红跑不写盘 —— 死判据仍点名，旧绿记录原样保留（不被红覆盖）", () => {
    const green = cacheFixture();
    const repo = makeFixtureRepo(green.files, { prefix: "liveness-cache-red-" });
    const cacheTmp = mkdtempSync(join(tmpdir(), "acf-guards-cache-"));
    try {
      const ok = runCheckAndCache(repo.dir, green.options, { dir: cacheTmp, key: "key-green", head: null, manifest: [] });
      must(ok.cache.written === true, "预置绿记录应写盘");
      const before = readFileSync(join(cacheTmp, CACHE_FILE), "utf8");
      // 输入变了（= 真实场景里键本来就换了）⇒ 必须重新执行，且红结果绝不落盘
      writeFileSync(
        join(repo.dir, "scripts", green.names[0]),
        `import { appendFileSync } from "node:fs";\nfunction checkNowDeadProbe() { return 1; }\nappendFileSync(new URL("./runs.log", import.meta.url), "x\\n");\nconsole.log("COVERAGE_CASES: 1");\n`,
        "utf8",
      );
      const red = runCheckAndCache(repo.dir, green.options, { dir: cacheTmp, key: "key-red", head: null, manifest: [] });
      must(red.errors.some((e) => e.includes("从未被调用")), `应点名死判据，实得：${red.errors.slice(0, 2).join("；")}`);
      must(!red.cache.written, "红结果不许写缓存");
      must(readFileSync(join(cacheTmp, CACHE_FILE), "utf8") === before, "旧绿记录必须原样保留");
    } finally {
      rmSync(cacheTmp, { recursive: true, force: true });
      repo.cleanup();
    }
  });

  push("缓存校验：缺字段/版本不符/键不符/JSON 损坏/结构异常 ⇒ 一律 miss", () => {
    const dir = mkdtempSync(join(tmpdir(), "acf-guards-cache-"));
    try {
      const good = goodRecord("k1");
      must(validCacheRecord(good, "k1") === true, "合法记录应通过校验");
      must(readCache(dir, "k1") === null, "文件不存在 ⇒ miss");
      const mutants = [
        [{ ...good, schema: CACHE_SCHEMA + 1 }, "schema 版本不符"],
        [{ ...good, version: CACHE_VERSION + 1 }, "判据版本不符"],
        [{ ...good, key: "other" }, "输入键不符"],
        [{ ...good, createdAt: "不是时间" }, "createdAt 非法"],
        [{ ...good, elapsedMs: -1 }, "耗时非法"],
        [{ ...good, meta: { covered: 0, universe: 100, ratio: 0.9, registered: 8 } }, "覆盖数 0（等于没跑）"],
        [{ ...good, meta: { covered: 10, universe: 100, ratio: 0.1, registered: 8 } }, "ratio 跌破门槛"],
        [{ ...good, meta: undefined }, "meta 缺失"],
        [{ ...good, manifest: "oops" }, "manifest 结构异常"],
        [{ ...good, head: "short" }, "head 结构异常"],
        [[], "数组不是记录"],
        [null, "null 不是记录"],
      ];
      for (const [mutant, why] of mutants) must(validCacheRecord(mutant, "k1") === false, `${why} ⇒ 必须判 miss`);
      writeCache(dir, good);
      must(readCache(dir, "k1")?.key === "k1", "合法记录应命中");
      writeFileSync(join(dir, CACHE_FILE), '{"schema":1,"version":1,', "utf8");
      must(readCache(dir, "k1") === null, "半截 JSON ⇒ miss");
      writeFileSync(join(dir, CACHE_FILE), JSON.stringify({ ...good, meta: { covered: 1 } }), "utf8");
      must(readCache(dir, "k1") === null, "缺字段 ⇒ miss");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  push("输入键：工作树内容/新增变化都换键；非 git 目录 ⇒ null（不缓存）", () => {
    const dir = mkdtempSync(join(tmpdir(), "liveness-key-"));
    try {
      writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: {} }), "utf8");
      mkdirSync(join(dir, "scripts"), { recursive: true });
      writeFileSync(join(dir, "scripts", "a.mjs"), "console.log('a');\n", "utf8");
      must(computeInputKey(dir) === null, "非 git 目录必须返回 null（按 miss 跑，绝不假装命中）");
      const git = (...args) => spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      if (git("--version").status !== 0) {
        console.log("      （本机无 git：只断言了 null 回落，未断言换键）");
        return;
      }
      must(git("init", "-q").status === 0, "git init 失败");
      git("add", "-A");
      git("-c", "user.email=a@b.c", "-c", "user.name=acf", "commit", "-q", "-m", "init");
      const k1 = computeInputKey(dir);
      must(k1 && typeof k1.key === "string" && k1.key.length === 64, `键应是 64 位 sha256：${JSON.stringify(k1?.key)}`);
      must(computeInputKey(dir).key === k1.key, "同一棵树两次求键必须相同");
      writeFileSync(join(dir, "scripts", "a.mjs"), "console.log('a');\n// changed\n", "utf8");
      const k2 = computeInputKey(dir);
      must(k2.key !== k1.key, "改了被跟踪文件内容 ⇒ 键必须变（否则就是假绿口子）");
      writeFileSync(join(dir, "scripts", "b.mjs"), "console.log('b');\n", "utf8");
      const k3 = computeInputKey(dir);
      must(k3.key !== k2.key, "新增未跟踪文件（输入面变了）⇒ 键必须变");
      must(k3.manifest.some((e) => e.path === "scripts/b.mjs"), `未跟踪新增必须进 manifest：${JSON.stringify(k3.manifest)}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  push("缓存开关：--no-cache / env / --selftest 三条关闭路径；目录可 env 覆盖", () => {
    must(cacheDecision([]).enabled === true, "默认应启用");
    must(cacheDecision(["--no-cache"]).enabled === false, "--no-cache 必须关闭");
    must(cacheDecision(["--selftest"]).enabled === false, "--selftest 不许碰缓存");
    must(cacheDecision([], { [CACHE_DISABLE_ENV]: "0" }).enabled === false, "env=0 必须关闭");
    must(cacheDecision([], { [CACHE_DISABLE_ENV]: "0" }).reason.includes(CACHE_DISABLE_ENV), "关闭原因必须可读");
    must(cacheDecision([], { [CACHE_DISABLE_ENV]: "1" }).enabled === true, "env=1 不应关闭");
    must(cacheDecision(["--no-cache", "--selftest"]).enabled === false, "组合也必须关闭");
    const overridden = cacheDir(REPO_ROOT, { [CACHE_DIR_ENV]: "artifacts/.cache/probe" });
    must(overridden === resolve(REPO_ROOT, "artifacts/.cache/probe"), `env 覆盖未生效：${overridden}`);
    const bare = mkdtempSync(join(tmpdir(), "acf-no-dirs-"));
    try {
      must(cacheDir(bare, {}) === null, "既无 node_modules 又无 artifacts ⇒ null（不缓存）");
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  push("CLI：--cache-status 只读诊断（exit 0，打印目录/输入键，不跑判据）", () => {
    const r = runGuard(HERE, { args: ["--cache-status"], env: { [CACHE_DISABLE_ENV]: "" }, timeoutMs: 30_000 });
    expectExit(r, {
      code: 0,
      contains: ["缓存目录", "输入键", CACHE_DISABLE_ENV],
      absent: ["死判据守卫通过"],
      withinMs: 30_000,
      label: "CLI --cache-status",
    });
  });

  const failed = reportCases(cases, { title: "check-guard-liveness selftest" });
  process.exit(failed === 0 ? 0 : 1);
}

async function main(argv = process.argv.slice(2)) {
  if (argv.includes("--cache-status")) {
    for (const line of cacheStatusReport(REPO_ROOT)) console.log(line);
    return 0;
  }
  const decision = cacheDecision(argv);
  let cache = null;
  let skipReason = decision.reason;
  if (decision.enabled) {
    const dir = cacheDir(REPO_ROOT);
    if (!dir) {
      skipReason = "没有可写的缓存目录（node_modules/ 与 artifacts/ 都不存在）";
    } else {
      const info = computeInputKey(REPO_ROOT);
      if (!info) skipReason = "取不到输入键（git 不可用 / 非仓库 / 无提交）";
      else cache = { dir, key: info.key, head: info.head, manifest: info.manifest };
    }
  }
  const res = await runCheckAndCacheParallel(REPO_ROOT, {}, cache);
  const meta = res.meta ?? {};
  if (res.errors.length === 0) {
    console.log(
      `✔ 死判据守卫通过：${meta.covered}/${meta.universe} 个脚本（${((meta.ratio ?? 0) * 100).toFixed(1)}% ≥ 60%）` +
        `的判据函数在执行期间全部被调用（V8 覆盖率 count>0）；未覆盖登记 ${meta.registered ?? 0} 条。`,
    );
    if (res.cache.state === "hit") {
      const rec = res.cache.record;
      console.log(
        `   ↩ 内容哈希缓存命中（输入键 ${cache.key.slice(0, 12)}，复用 ${rec.createdAt} 的结论，省 ~${fmtS(rec.elapsedMs)}；` +
          `--no-cache 或 ${CACHE_DISABLE_ENV}=0 可强制重跑）`,
      );
    } else if (res.cache.state === "miss" && res.cache.written) {
      console.log(`   ⤓ 内容哈希缓存已写入（输入键 ${cache.key.slice(0, 12)}；${cache.manifest.length} 个改动输入；本段 ${fmtS(res.cache.elapsedMs)}）`);
    } else if (res.cache.state === "miss") {
      console.log(`   ℹ 结果未能写入缓存（目录不可写：${cache.dir}）—— 不影响判据`);
    } else {
      console.log(`   ⊘ 内容哈希缓存未启用（${skipReason || "未启用"}）`);
    }
    return 0;
  }
  console.error(`✘ 死判据守卫：${res.errors.length} 项（覆盖 ${meta.covered ?? 0}/${meta.universe ?? "?"}）`);
  for (const e of res.errors) console.error(`   · ${e}`);
  if (cache && res.cache.state !== "skipped-red") {
    console.error(`   ✘ 本次红结果不写缓存（缓存里只保存"全绿"的结论），旧记录原样保留`);
  }
  return 1;
}

if (process.argv[1] && isMainEntry(import.meta.url)) {
  if (process.argv.includes("--selftest")) process.exit(runSelftest());
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(`✘ 死判据守卫并发执行失败：${err?.stack ?? err}`);
      process.exit(1);
    },
  );
}
