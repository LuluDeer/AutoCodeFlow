import { Router, Request, Response } from 'express';
import * as path from 'path';
import * as fs from 'fs';
import { spawn, ChildProcess } from 'child_process';
import { config } from '../config';
import { logger } from '../logger';
import { post } from '../admin-client';
import { runCommand, killProcessTree } from '../run-command';
import { buildChildEnv } from '../env-whitelist';
import {
  ensurePythonVenv,
  prewarmPythonInterpreterCache,
  resolveDeployInterpreter,
  resolveStartPython,
} from '../python-venv';
import { cachedToolchain, describeToolchain, isDesktopHost, probeToolchain } from '../toolchain';
import type { ResolvedTool } from '../toolchain';
import { downloadFile } from '../lib/download';
import { assertSafeHttpUrl } from '../lib/ssrf-guard';
import {
  assertGitRepoNetworkPolicyResolved,
} from '../git-repo-network-policy';
import { checkGitRepoCredentials } from '../git-repo-credentials';
import { gitRepoDnsResolver } from '../git-repo-dns-resolver';
// 2026-10-31：包下载同源改写（与 execute.ts 同一条规则、同一个实现）。
// 见下方 packageUrl 分支的说明——deploy 此前**漏接**了这个改写。
import { rewritePackageUrlToAdminBase } from '../admin-api-url';
import { isSafePathSegment } from '../safe-path';
import { invalidateDeployedAppsCache } from '../deployed-apps';
import { ZipSafetyError, safeExtractZip } from '../zip-safety';
import { isExecutorShuttingDown } from '../shutdown-state';
import { isExecutorDraining } from '../drain-state';
import {
  buildFailedExitMessage,
  pipeChildOutputToAppLog,
  readAppLogTail,
  truncateStatusMessage,
} from './deploy-app-log';
import { pruneOldReleases, readCurrentTarget } from './deploy-retention';
import {
  appStartErrorBody,
  appStartFailureResult,
  launchAppProcess,
  registerAppProcess,
} from './deploy-app-launch';

export const deployRouter = Router();

interface DeployPayload {
  deploymentId: string;
  applicationId: string;
  appId?: string; // alias for applicationId (backward compat)
  appName: string;
  gitRepo?: string | null;
  gitBranch: string;
  gitCommit?: string | null;
  packageUrl?: string | null;
  version?: string | null;
  runtime: string;
  entrypoint?: string;
  /**
   * 可选的 python 解释器版本声明（`X.Y`）。
   *
   * **纯附加、纯可选**：中台侧 `Application` 实体目前只有 `runtime: string`，
   * 本轮刻意**不**加字段/迁移/接口（见任务边界），因此该字段现在没人会发。
   * 声明出来是为了让 deploy 与 execute 的语义有唯一落点：一旦中台开始发送，
   * deploy 无需再改——有声明就走池内该版本（拿不到即明确失败），无声明才用
   * 池内现成的最高版本 / 验真过的宿主解释器。
   */
  runtimeVersion?: string | null;
  runMode: 'once' | 'daemon' | 'scheduled';
  env?: Record<string, string>;
  upgrade?: boolean;
}

/** Map of deploymentId -> running child process (daemon mode) */
const runningApps = new Map<string, ChildProcess>();

/**
 * NETOPT-E P2-2: 部署 provisioning 的中止信号。deploy 的 setImmediate 后台任务
 * 在 res.json 后继续跑（git clone/npm/pip/unzip 等 detached 长耗时命令），停机
 * 时若不中止会成孤儿进程（Windows 下持锁可让新实例同 app 部署 EBUSY）。执行器
 * gracefulShutdown 调 abortDeployInFlight() 中止全部 in-flight provisioning；
 * 已启动的 daemon（runningApps）不在本集合内——应用进程的生命周期独立于执行器
 * （执行器升级/维护不应杀掉用户部署的生产服务），停机日志会提示存活 daemon 数。
 */
// R5（task-25）：`let` 而非 `const`——`resetDeployAbortForTest()` 需要换新实例
// （模块级单例在一次进程生命周期内只会 abort 一次，生产语义不变）。
let deployAbort = new AbortController();

/** NETOPT-E P2-2: 停机入口调用——中止全部 in-flight 部署 provisioning。 */
export function abortDeployInFlight(): void {
  if (!deployAbort.signal.aborted) deployAbort.abort();
}

/**
 * R5（task-25）：测试专用——把模块级 AbortController 复位成"未中止"。
 *
 * `deployAbort` 是**模块级单例**（一次进程生命周期内只会 abort 一次，语义正确），
 * 但 jest 在同一进程内复用模块实例，于是第一个 abort 用例会让后续所有用例都
 * 看到"执行器已停机"。没有这个复位口，中断路径根本没法写成**可重复**的用例
 * （旧 `deploy.spec.ts` 因此完全没覆盖 abort 分支）。
 *
 * 只换 controller 对象、不碰任何业务状态：与 `toolchain.invalidateToolchain()`
 * 的既有测试口同风格（名字带 ForTest，生产代码一眼可见）。
 */
export function resetDeployAbortForTest(): void {
  deployAbort = new AbortController();
}

/**
 * NETOPT-8③: deploymentId -> appRoot（apps/<appId> 绝对路径）登记表，在
 * startApp 时登记、进程退出/停止时摘除。runningApps 以 deploymentId 为键，
 * 从 appId 反查「该应用还有哪些 daemon 活着」没有现成路径——/app-uninstall
 * 借本表定位并停掉目标应用的全部 daemon 后再删目录。
 */
const runningAppRoots = new Map<string, string>();

/** Deployments whose next process exit is part of an intentional in-place restart. */
const restartExitReportsToSuppress = new Set<string>();

export function suppressNextRestartExitReport(deploymentId: string): void {
  restartExitReportsToSuppress.add(deploymentId);
}

export function shouldReportProcessExit(deploymentId: string): boolean {
  return !restartExitReportsToSuppress.delete(deploymentId);
}

/**
 * daemon 自动重启（生产反馈：`常驻` 模式名不副实）。
 *
 * 背景：用户反馈「应用部署为什么要管模式？单次/常驻/定时 三个选项里，单次与
 * 常驻行为完全一样」。核对属实——`startApp` 的 runMode 形参此前**零引用**，
 * 调用点只有 `runMode === 'daemon' || runMode === 'once'` 一个分支（两者同路），
 * 且进程退出后只上报 stopped/failed，没有任何重启逻辑。于是"常驻"应用崩一次
 * 就永久躺平，与"单次"无差别——这不是配置问题，是功能没实现。
 *
 * 现在让三个模式真正有区别：
 *   · once      → 跑完即止，退出后上报 stopped/failed（原行为，不变）；
 *   · daemon    → **异常退出自动重启**（带指数退避），干净退出（code 0）不重启
 *                 ——"常驻服务自己正常结束了"应尊重其意图，而不是把它拉起来；
 *   · scheduled → 只落盘不启动（原行为，不变），由任务调度触发。
 *
 * 退避策略：1s 起、每次翻倍、上限 60s；连续失败 **10** 次后放弃并上报 failed
 * （避免"启动即崩"的应用把执行器变成忙等循环）。计数在**成功运行满 60s** 后
 * 清零——即"稳定跑过一分钟"才算一次健康启动，否则慢速崩溃循环也会被当成健康。
 *
 * 与既有语义的交互：
 *   · upgrade/stop/uninstall 都会先 `runningApps.delete()`，而重启定时器在回调
 *     里重新检查 `runningApps.has()`——被显式停掉的 app 不会自我复活；
 *   · 执行器自身 gracefulShutdown 时不重启（`deployAbort.signal.aborted` 判定），
 *     因为停机后本进程即将退出，拉起子进程只会成孤儿。
 */
const RESTART_BASE_DELAY_MS = 1_000;
const RESTART_MAX_DELAY_MS = 60_000;
const RESTART_MAX_ATTEMPTS = 10;
/** 连续运行满该时长即视为"一次健康启动"，重启计数清零。 */
const RESTART_HEALTHY_AFTER_MS = 60_000;

export interface DaemonSpec {
  appRoot: string;
  deployDir: string;
  runtime: string;
  entrypoint: string;
  envVars: Record<string, string>;
  /** 部署时声明的 python 版本（可选）；重启时必须沿用，否则会换一个解释器。 */
  runtimeVersion?: string | null;
}
const daemonSpecs = new Map<string, DaemonSpec>();
const restartAttempts = new Map<string, number>();
const restartTimers = new Map<string, NodeJS.Timeout>();

/**
 * EN-01：**已启动应用描述**表（deploymentId → 上次成功启动的完整参数）。
 *
 * 为什么需要它（升级失败 → 旧版本永久停摆）：
 * 升级路径先 `unregisterDaemon` + SIGTERM/SIGKILL 停掉旧进程，**然后**才下载/
 * 解压/装依赖。任何一步失败（包 URL 5xx、sha 不符、registry 不可达、解压拒绝、
 * npm install 超时）都走 catch：只把 current 软链指回旧 release，**不重启旧
 * 进程**——旧版本文件完好、daemon 登记却已摘除，客户应用从此停服，只能人工
 * 重新部署。回滚软链而不回滚进程，等于「回滚了一个没人运行的东西」。
 *
 * 与 `daemonSpecs` 的分工：
 *   · `daemonSpecs` 是**自动重启**的授权（stop/uninstall/upgrade 必须能摘除它，
 *     否则被显式停掉的 app 会自我复活）；
 *   · 本表是「这个 deploymentId 上次是怎么跑起来的」的**事实**，停机时**不清**
 *     —— 回滚重启要用的正是被停掉那一次的参数（尤其旧 deployDir 旧 release，
 *     绝不能用本次请求的路径）。once 模式同样登记（它也有进程要恢复）。
 *
 * 内存 only，**不落盘**：envVars 可能含密钥（.env 已按 E-40 单独写盘，但这里
 * 的是进程启动用的合并 env），持久化等于在磁盘上多留一份密钥副本。
 */
export interface StartedAppSpec {
  appRoot: string;
  deployDir: string;
  runtime: string;
  entrypoint: string;
  runMode: string;
  envVars: Record<string, string>;
  runtimeVersion?: string | null;
}
const startedAppSpecs = new Map<string, StartedAppSpec>();

/* ── Round2 B-BACKEND: POST /api/app-start ────────────────────────────────
 * 同一套逻辑供 HTTP route 与 selftest 注入驱动；不另起 daemon 重启体系。
 */
export interface AppStartState {
  runningApps: Map<string, ChildProcess>;
  startedAppSpecs: Map<string, StartedAppSpec>;
  daemonSpecs: Map<string, DaemonSpec>;
}
export type StartAppForControl = (
  deploymentId: string,
  appRoot: string,
  deployDir: string,
  runtime: string,
  entrypoint: string,
  runMode: string,
  envVars: Record<string, string>,
  runtimeVersion?: string | null,
) => void;
export interface AppStartOptions {
  workDir?: string;
  state?: AppStartState;
  startApp?: StartAppForControl;
}
export type AppStartResult =
  | {
      ok: true;
      deploymentId: string;
      source: 'running' | 'memory' | 'disk';
      alreadyRunning?: boolean;
      pid?: number;
      appId?: string;
      releaseKey?: string;
    }
  | { ok: false; status: number; error: string; retryable?: true };
export type AppStartSpecResolution =
  | {
      ok: true;
      source: 'memory' | 'disk';
      spec: StartedAppSpec;
      appId?: string;
      releaseKey?: string;
    }
  | { ok: false; status: number; error: string };
interface DiskRelease {
  appId: string;
  appRoot: string;
  releaseDir: string;
  releaseKey: string;
}

const APP_START_RUNTIME_ALIASES: Record<string, string> = {
  node: 'node',
  nodejs: 'node',
  python: 'python',
  python3: 'python',
};
const APP_START_RUN_MODES = new Set(['once', 'daemon', 'scheduled']);
/** app.json 允许回填到子进程 env 的字段；其余（含 .env 全量）一律不读。 */
const APP_START_ALLOWED_ENV_KEYS = new Set([
  'PORT', 'NODE_ENV', 'TZ', 'PYTHONUNBUFFERED', 'PYTHONIOENCODING', 'PYTHONFAULTHANDLER',
]);
const APP_START_DEFAULT_ENTRYPOINTS: Record<string, string[]> = {
  node: ['main.js', 'index.js'],
  python: ['main.py'],
};
const APP_START_RELEASE_SUFFIX_RE = /^[0-9a-z]{4,}-[0-9a-z]{1,8}-[0-9a-z]{1,8}$/i;
const APP_START_JSON_MAX_BYTES = 1024 * 1024;

function defaultAppStartState(): AppStartState {
  return { runningApps, startedAppSpecs, daemonSpecs };
}

function isInside(target: string, root: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  return resolvedTarget !== resolvedRoot && resolvedTarget.startsWith(resolvedRoot + path.sep);
}

function isRealInside(target: string, root: string): boolean {
  try {
    const realRoot = fs.realpathSync(root);
    const realTarget = fs.realpathSync(target);
    return realTarget !== realRoot && realTarget.startsWith(realRoot + path.sep);
  } catch {
    return false;
  }
}

function isRealDir(target: string): boolean {
  try {
    return fs.lstatSync(target).isDirectory();
  } catch {
    return false;
  }
}

function readStartJson(file: string): Record<string, unknown> | null {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > APP_START_JSON_MAX_BYTES) return null;
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function startString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normalizeStartRuntime(
  value: unknown,
  rawVersion: unknown,
): { runtime: string; runtimeVersion: string | null } | null {
  const alias = startString(value)?.toLowerCase();
  const runtime = alias ? APP_START_RUNTIME_ALIASES[alias] : undefined;
  if (!runtime) return null;
  const version = startString(rawVersion);
  return {
    runtime,
    runtimeVersion: version && /^\d+(?:\.\d+){1,2}$/.test(version) ? version : null,
  };
}

function normalizeStartEntrypoint(value: unknown, runtime: string): string | null {
  const requested = startString(value);
  const candidates = requested ? [requested] : (APP_START_DEFAULT_ENTRYPOINTS[runtime] ?? []);
  for (const candidate of candidates) {
    if (!isSafePathSegment(candidate)) continue;
    if (runtime === 'node' && !/\.(?:js|mjs|cjs)$/.test(candidate)) continue;
    if (runtime === 'python' && !/\.py$/.test(candidate)) continue;
    return candidate;
  }
  // 默认入口即使文件暂未落盘也给出确定值：startApp 会在 spawn 时明确报 ENOENT。
  return APP_START_DEFAULT_ENTRYPOINTS[runtime]?.[0] ?? null;
}

/**
 * P2-A（executor-node 审计 2026-12）：node/python 启动入口的**路径闸**。
 *
 * `normalizeStartEntrypoint` 只服务 `/app-start` 的磁盘重建，判据是
 * `isSafePathSegment`（单段文件名）。它**不能直接复用到 startApp**：合法的
 * `dist/main.js` 会被它拒掉；而 `/api/deploy` 的 entrypoint 此前完全不经过它，
 * 原样进 `args=[entrypoint]`——`../../../etc/foo.js` 会以 deployDir 为 cwd
 * 指到目录外可读的 JS/Python 文件（路径面扩大）。
 *
 * 这里按「相对 deployDir 解析 + 双分隔符 `..` 段拒绝 + realpath containment」
 * 三件事独立判定，既保住 `dist/main.js` 与 Windows `dist\\main.js`，也挡住
 * 绝对路径越界与符号链接/junction 逃逸。文件不存在时放行（默认入口或损坏的
 * release 由 spawn 给出明确 ENOENT；没有可执行目标）。
 */
function resolveStartEntrypointForSpawn(
  entrypoint: unknown,
  deployDir: string,
  runtime: string,
): string {
  const requested = typeof entrypoint === 'string' ? entrypoint.trim() : '';
  const defaultValue = APP_START_DEFAULT_ENTRYPOINTS[runtime]?.[0] ?? '';
  const effective = requested || defaultValue;
  const received = JSON.stringify(entrypoint);
  if (!effective) {
    throw new Error(`拒绝启动应用：${runtime} 没有可用的 entrypoint（收到的值：${received}）`);
  }
  if (/[\u0000-\u001f\u007f]/.test(effective)) {
    throw new Error(`拒绝启动应用：entrypoint 不得包含控制字符（收到的值：${received}）`);
  }
  // 同时按 `/` 与 `\` 切段：Windows 分隔符在 POSIX 上也是文件名的一部分，但
  // `..\\..\\evil` 无论跑在哪个平台都必须按穿越拒绝（与 findUnsafeZipEntries 同口径）。
  if (effective.split(/[\\/]+/).includes('..')) {
    throw new Error(`拒绝启动应用：entrypoint 不得包含 ".." 路径片段（收到的值：${received}）`);
  }
  const root = path.resolve(deployDir);
  const target = path.resolve(root, effective);
  if (!isInside(target, root)) {
    throw new Error(`拒绝启动应用：entrypoint 必须位于部署目录内（deployDir=${root}，收到的值：${received}）`);
  }
  if (!fs.existsSync(target)) {
    return effective;
  }
  let realTarget: string;
  let realRoot: string;
  try {
    realTarget = fs.realpathSync(target);
    realRoot = fs.realpathSync(root);
  } catch {
    throw new Error(`拒绝启动应用：无法解析 entrypoint 的真实路径（收到的值：${received}）`);
  }
  if (!isInside(realTarget, realRoot)) {
    throw new Error(
      `拒绝启动应用：entrypoint 经真实路径解析后落在部署目录之外` +
        `（deployDir=${realRoot}，收到的值：${received}）`,
    );
  }
  return effective;
}

function whitelistStartEnv(...metas: Array<Record<string, unknown> | null>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const meta of metas) {
    if (!meta) continue;
    for (const key of APP_START_ALLOWED_ENV_KEYS) {
      const direct = meta[key];
      if (typeof direct === 'string' && direct.length <= 1024) out[key] = direct;
    }
    for (const containerKey of ['envVars', 'env'] as const) {
      const container = meta[containerKey];
      if (!container || typeof container !== 'object' || Array.isArray(container)) continue;
      for (const [key, value] of Object.entries(container as Record<string, unknown>)) {
        if (APP_START_ALLOWED_ENV_KEYS.has(key) && typeof value === 'string' && value.length <= 1024) {
          out[key] = value;
        }
      }
    }
  }
  return out;
}

function matchesDeploymentLeaf(name: string, deploymentId: string): boolean {
  if (!isSafePathSegment(name)) return false;
  if (name === deploymentId) return true;
  // resolveReleasePaths 的唯一后缀：releases/<version>/<deploymentId>-<ts>-<pid>-<seq>
  if (name.startsWith(`${deploymentId}-`)) {
    return APP_START_RELEASE_SUFFIX_RE.test(name.slice(deploymentId.length + 1));
  }
  // 旧单段布局：<version>-<deploymentId>[-suffix]
  const tail = `-${deploymentId}-`;
  const suffixAt = name.lastIndexOf(tail);
  return suffixAt >= 0 && APP_START_RELEASE_SUFFIX_RE.test(name.slice(suffixAt + tail.length))
    || name.endsWith(`-${deploymentId}`);
}

function findReleaseForDeployment(workDir: string, deploymentId: string): DiskRelease | null {
  const appsRoot = path.resolve(workDir, 'apps');
  let appEntries: fs.Dirent[];
  try {
    appEntries = fs.readdirSync(appsRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const appEntry of appEntries) {
    if (!appEntry.isDirectory() || !isSafePathSegment(appEntry.name)) continue;
    const appRoot = path.resolve(appsRoot, appEntry.name);
    if (!isInside(appRoot, appsRoot) || !isRealInside(appRoot, appsRoot)) continue;
    const releasesDir = path.join(appRoot, 'releases');
    const appMeta = readStartJson(path.join(appRoot, 'app.json'));

    // 首选复用部署侧 release 解析函数（5c 两段键），避免自造路径规则。
    if (appMeta && appMeta.lastDeploymentId === deploymentId) {
      const lastVersion = startString(appMeta.lastVersion);
      if (lastVersion && isSafePathSegment(lastVersion)) {
        try {
          const paths = buildDeploymentPaths(workDir, appEntry.name, deploymentId, lastVersion);
          if (isRealDir(paths.finalReleaseDir) && isInside(paths.finalReleaseDir, releasesDir)
            && isRealInside(paths.finalReleaseDir, appRoot)) {
            return {
              appId: appEntry.name,
              appRoot,
              releaseDir: paths.finalReleaseDir,
              releaseKey: paths.releaseKey,
            };
          }
        } catch { /* 落到磁盘扫描兜底（旧布局/唯一后缀） */ }
      }
    }

    const consider = (releaseDir: string): DiskRelease | null => {
      if (!isRealDir(releaseDir) || !isInside(releaseDir, releasesDir)
        || !isRealInside(releaseDir, appRoot)) return null;
      const rel = path.relative(releasesDir, releaseDir);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
      const segments = rel.split(path.sep);
      if (segments.length < 1 || segments.length > 2 || segments.some((s) => !isSafePathSegment(s))) return null;
      if (!matchesDeploymentLeaf(path.basename(releaseDir), deploymentId)) return null;
      return {
        appId: appEntry.name,
        appRoot,
        releaseDir,
        releaseKey: segments.join('/'),
      };
    };

    let groups: fs.Dirent[];
    try {
      groups = fs.readdirSync(releasesDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const group of groups) {
      if (!group.isDirectory() || !isSafePathSegment(group.name)) continue;
      const groupDir = path.resolve(releasesDir, group.name);
      if (!isInside(groupDir, releasesDir)) continue;
      const direct = consider(groupDir);
      if (direct) return direct;
      let children: fs.Dirent[];
      try {
        children = fs.readdirSync(groupDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const child of children) {
        if (!child.isDirectory() || !isSafePathSegment(child.name)) continue;
        const nested = consider(path.resolve(groupDir, child.name));
        if (nested) return nested;
      }
    }
  }
  return null;
}

function specFromDiskRelease(found: DiskRelease, deploymentId: string): AppStartSpecResolution {
  const appMeta = readStartJson(path.join(found.appRoot, 'app.json')) ?? {};
  const releaseMeta = readStartJson(path.join(found.releaseDir, 'app.json')) ?? {};
  if (appMeta.lastDeploymentId && appMeta.lastDeploymentId !== deploymentId) {
    return { ok: false, status: 404, error: `找不到 deploymentId ${deploymentId} 的已部署应用描述` };
  }
  const runtimeInfo = normalizeStartRuntime(
    appMeta.runtime ?? releaseMeta.runtime,
    releaseMeta.runtimeVersion ?? appMeta.runtimeVersion,
  );
  if (!runtimeInfo) {
    return { ok: false, status: 400, error: 'app.json 的 runtime 不在启动白名单（node/nodejs/python/python3）内' };
  }
  const entrypoint = normalizeStartEntrypoint(
    releaseMeta.entrypoint ?? appMeta.entrypoint,
    runtimeInfo.runtime,
  );
  if (!entrypoint) {
    return { ok: false, status: 400, error: 'app.json 的 entrypoint 不是安全的单段文件名' };
  }
  const requestedMode = startString(releaseMeta.runMode ?? appMeta.runMode)?.toLowerCase();
  const runMode = requestedMode && APP_START_RUN_MODES.has(requestedMode) ? requestedMode : 'daemon';
  return {
    ok: true,
    source: 'disk',
    appId: found.appId,
    releaseKey: found.releaseKey,
    spec: {
      appRoot: found.appRoot,
      deployDir: found.releaseDir,
      runtime: runtimeInfo.runtime,
      entrypoint,
      runMode,
      envVars: whitelistStartEnv(appMeta, releaseMeta),
      runtimeVersion: runtimeInfo.runtimeVersion,
    },
  };
}

/** 解析启动 spec：内存事实优先；无内存记录才按磁盘 release 重建最小 spec。 */
export function resolveAppStartSpec(
  deploymentId: unknown,
  options: AppStartOptions = {},
): AppStartSpecResolution {
  if (typeof deploymentId !== 'string' || !isSafePathSegment(deploymentId)) {
    return { ok: false, status: 400, error: 'deploymentId 含不受支持的字符' };
  }
  const state = options.state ?? defaultAppStartState();
  const started = state.startedAppSpecs.get(deploymentId);
  if (started) {
    return { ok: true, source: 'memory', spec: { ...started, envVars: { ...started.envVars } } };
  }
  const daemon = state.daemonSpecs.get(deploymentId);
  if (daemon) {
    return {
      ok: true,
      source: 'memory',
      spec: {
        appRoot: daemon.appRoot,
        deployDir: daemon.deployDir,
        runtime: daemon.runtime,
        entrypoint: daemon.entrypoint,
        runMode: 'daemon',
        envVars: { ...daemon.envVars },
        runtimeVersion: daemon.runtimeVersion,
      },
    };
  }
  const found = findReleaseForDeployment(options.workDir ?? config.workDir, deploymentId);
  if (!found) {
    return { ok: false, status: 404, error: `找不到 deploymentId ${deploymentId} 的已部署应用描述` };
  }
  return specFromDiskRelease(found, deploymentId);
}

/** /api/app-start 的核心逻辑；注入 state/startApp 即为 selftest 替身。 */
export function startDeployedApp(
  deploymentId: unknown,
  options: AppStartOptions = {},
): AppStartResult {
  const state = options.state ?? defaultAppStartState();
  const running = state.runningApps.get(String(deploymentId));
  if (running) {
    return {
      ok: true,
      deploymentId: String(deploymentId),
      source: 'running',
      alreadyRunning: true,
      pid: running.pid,
    };
  }
  const resolved = resolveAppStartSpec(deploymentId, options);
  if (!resolved.ok) return resolved;
  const id = typeof deploymentId === 'string' ? deploymentId : '';
  try {
    const launch = options.startApp ?? startApp;
    launch(
      id,
      resolved.spec.appRoot,
      resolved.spec.deployDir,
      resolved.spec.runtime,
      resolved.spec.entrypoint,
      resolved.spec.runMode,
      resolved.spec.envVars,
      resolved.spec.runtimeVersion,
    );
  } catch (err: unknown) {
    // R7 · task-30：停机拒绝 503（可重试）与真启动失败 500 分开归类；
    // 判定/文案统一在 deploy-app-launch.ts（与 spawn 前闸同一事实源）。
    return appStartFailureResult(err);
  }
  const child = state.runningApps.get(id);
  return {
    ok: true,
    deploymentId: id,
    source: resolved.source,
    ...(resolved.appId ? { appId: resolved.appId } : {}),
    ...(resolved.releaseKey ? { releaseKey: resolved.releaseKey } : {}),
    ...(child?.pid !== undefined ? { pid: child.pid } : {}),
  };
}

/** 测试用：清空重启状态（避免用例间串扰）。 */
export function resetDaemonRestartState(): void {
  for (const t of restartTimers.values()) clearTimeout(t);
  restartTimers.clear();
  restartAttempts.clear();
  daemonSpecs.clear();
  startedAppSpecs.clear();
}

/**
 * 进程退出后的 daemon 重启决策。返回 true 表示已安排重启。
 *
 * "是否该继续运行"的唯一权威是 `daemonSpecs` 登记（而非 runningApps——退出
 * 处理器里 runningApps 已被 delete，用它判定会让重启永不发生）：
 *   · 登记在  → 这是应常驻的 daemon，异常退出即重启；
 *   · 登记不在 → 非 daemon，或已被 stop/uninstall/upgrade 显式摘除 → 不重启。
 * 摘除动作统一收敛到 unregisterDaemon()，故"停机意图"只有一个表达点。
 */
export function scheduleDaemonRestart(
  deploymentId: string,
  exitCode: number | null,
): boolean {
  const spec = daemonSpecs.get(deploymentId);
  if (!spec) return false;
  // 执行器自身正在停机 → 不重启（拉起即孤儿）。
  if (deployAbort.signal.aborted) return false;
  // 干净退出（code 0）= 应用主动结束，不重启。
  if (exitCode === 0) return false;

  const attempts = (restartAttempts.get(deploymentId) ?? 0) + 1;
  restartAttempts.set(deploymentId, attempts);
  if (attempts > RESTART_MAX_ATTEMPTS) {
    logger.error(
      `[deploy] App ${deploymentId} crashed ${attempts - 1} times; giving up auto-restart`,
    );
    // P1-8：放弃重启时同样把 app.log 尾部带上——反复崩溃的根因在日志里，
    // 旧实现只报 "Exited with code N and exceeded 10 auto-restart attempts"。
    const logTail = spec
      ? readAppLogTail(path.join(spec.deployDir, 'app.log'))
      : '';
    const reason = truncateStatusMessage(
      `进程以退出码 ${exitCode} 结束；自动重启已连续 ${RESTART_MAX_ATTEMPTS} 次失败` +
        `${logTail ? `；最近的 app.log：\n${logTail}` : ''}`,
    );
    unregisterDaemon(deploymentId);
    void reportStatus(deploymentId, 'failed', undefined, reason);
    return false;
  }

  const delay = Math.min(
    RESTART_BASE_DELAY_MS * 2 ** (attempts - 1),
    RESTART_MAX_DELAY_MS,
  );
  logger.warn(
    `[deploy] App ${deploymentId} exited with code ${exitCode}; ` +
      `auto-restart #${attempts} in ${delay}ms (daemon mode)`,
  );
  // unref：重启定时器不应阻止执行器进程退出。
  const timer = setTimeout(() => {
    restartTimers.delete(deploymentId);
    // 定时器触发时再次确认：期间可能已被 stop/uninstall/新部署接管。
    if (deployAbort.signal.aborted) return;
    const current = daemonSpecs.get(deploymentId);
    if (!current) return;
    try {
      startApp(
        deploymentId,
        current.appRoot,
        current.deployDir,
        current.runtime,
        current.entrypoint,
        'daemon',
        current.envVars,
        current.runtimeVersion,
      );
    } catch (err: any) {
      logger.error(
        `[deploy] Auto-restart of ${deploymentId} failed to spawn: ${err.message}`,
      );
      void reportStatus(deploymentId, 'failed', undefined, err.message);
    }
  }, delay);
  timer.unref?.();
  restartTimers.set(deploymentId, timer);
  return true;
}

/** 登记 daemon 重启所需的启动参数（startApp 内调用）。 */
function registerDaemonSpec(deploymentId: string, spec: DaemonSpec): void {
  daemonSpecs.set(deploymentId, spec);
}

/** 摘除 daemon 登记（stop/uninstall/upgrade 接管时调用），使重启不再发生。 */
function unregisterDaemon(deploymentId: string): void {
  daemonSpecs.delete(deploymentId);
  restartAttempts.delete(deploymentId);
  const t = restartTimers.get(deploymentId);
  if (t) {
    clearTimeout(t);
    restartTimers.delete(deploymentId);
  }
}

/**
 * EN-01：升级失败回滚时把**旧版本进程**重新拉起来，返回一段并入 statusMessage
 * 的说明（没有停过旧进程时返回空串）。
 *
 * 为什么必须做：升级是「先停旧进程，再下载/解压/装依赖」，任何一步失败都只
 * 回滚 current 软链。旧实现因此留下「旧 release 文件完好、进程已死、daemon
 * 登记已摘」的停服状态——客户应用一直停到有人重新部署为止。
 *
 * 刻意只用**旧描述**（`spec.deployDir` 指向旧 release，`spec.entrypoint`/
 * `envVars` 都是旧进程实际用的那份），绝不用本次请求的 paths：本次请求的
 * release 目录恰好是失败的那一个。描述缺失时不静默——明确报「未自动恢复」。
 */
function restartPreviousAppAfterRollback(
  deploymentId: string,
  stoppedExistingApp: boolean,
  spec: StartedAppSpec | undefined,
): string {
  if (!stoppedExistingApp) return '';
  if (!spec) {
    logger.error(
      `[deploy] Rollback for ${deploymentId}: no started-app description recorded; ` +
        'the previous process was NOT restarted',
    );
    return '；旧版本进程未自动恢复（缺少已启动应用描述），请人工重新部署';
  }
  try {
    startApp(
      deploymentId,
      spec.appRoot,
      spec.deployDir,
      spec.runtime,
      spec.entrypoint,
      spec.runMode,
      spec.envVars,
      spec.runtimeVersion,
    );
    logger.warn(
      `[deploy] Rolled ${deploymentId} back to ${spec.deployDir} and restarted the previous app`,
    );
    return `；已回滚并重启旧版本进程（${spec.deployDir}）`;
  } catch (restartErr: any) {
    const reason = restartErr?.message ?? String(restartErr);
    logger.error(`[deploy] Rollback restart of ${deploymentId} failed: ${reason}`);
    return `；已回滚但旧版本进程重启失败：${reason}`;
  }
}

/** Report app status back to admin-api */
async function reportStatus(
  deploymentId: string,
  status: 'running' | 'stopped' | 'failed',
  pid?: number,
  message?: string,
): Promise<void> {
  try {
    await post('/api/app-deployments/heartbeat', { deploymentId, status, pid, message });
  } catch (err: any) {
    logger.warn(`Failed to report deployment status: ${err.message}`);
  }
}

/** E-40（DEEP_REVIEW 0ef3bbe）：.env 行构造——dotenv 解析模型是「一行一个
 *  KEY=VALUE」，旧实现 `${k}=${v}` 裸拼接时，值里一个内嵌 `\nEVIL=1` 就会
 *  给被部署应用凭空注入一个额外环境变量（.env 是该应用唯一的配置入口），
 *  值里的引号/反斜杠同样会被 dotenv 解析成另一种值。
 *  加固方式（键值两层）：
 *   - 键名白名单 `[A-Za-z_][A-Za-z0-9_]*`——不匹配的键直接不写入 .env 并
 *     warn（不抛错：env 另经 buildChildEnv 注入子进程，.env 只是重启后的
 *     持久化副本，因此拒绝写一行坏行比让整次部署失败更小代价）；
 *   - 值统一双引号包裹并转义 `\` `"` CR LF——dotenv 对双引号值的转义语义
 *     是通行子集，`\n` 还原为换行而非分隔新行，换行注入被彻底关闭。 */
const DOTENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function formatDotenvValue(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
  return `"${escaped}"`;
}

export function buildDotenvContent(envVars: Record<string, string>): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(envVars)) {
    if (!DOTENV_KEY_RE.test(key)) {
      logger.warn(`[deploy] Skipping invalid .env key name: ${JSON.stringify(key)}`);
      continue;
    }
    lines.push(`${key}=${formatDotenvValue(String(value))}`);
  }
  return lines.join('\n');
}

/** Install dependencies for the given deployment directory. Async — the
 *  previous spawnSync calls froze the event loop for up to 5 minutes
 *  (npm/pip installs), stopping heartbeats, /health and every API. */
async function installDeps(
  deployDir: string,
  runtime: string,
  envVars: Record<string, string>,
  runtimeVersion?: string | null,
): Promise<void> {
  // SEC: whitelist env only — the previous `{ ...process.env, ...envVars }`
  // leaked EXECUTOR_SHARED_TOKEN/EXECUTOR_SECRET into user-controlled app
  // install processes, letting deployed code impersonate this executor
  // against admin-api (heartbeats, execution callbacks).
  const env = buildChildEnv(envVars);
  const isWin = process.platform === 'win32';

  if (runtime === 'node' || runtime === 'nodejs') {
    const pkgJson = path.join(deployDir, 'package.json');
    if (fs.existsSync(pkgJson)) {
      logger.info(`[deploy] Installing Node.js dependencies in ${deployDir}`);
      // On Windows, npm is a .cmd file and needs shell:true to resolve
      const npmCmd = isWin ? 'npm.cmd' : 'npm';
      const npmArgs = ['install', '--production'];
      if (config.npmRegistryUrl) npmArgs.push(`--registry=${config.npmRegistryUrl}`);
      const r = await runCommand(npmCmd, npmArgs, { cwd: deployDir, env, timeout: 300_000, shell: isWin, signal: deployAbort.signal });
      if (r.status !== 0) throw new Error(r.stderr?.toString() || 'npm install 执行失败');
    }
  } else if (runtime === 'python') {
    const reqFile = path.join(deployDir, 'requirements.txt');
    if (fs.existsSync(reqFile)) {
      logger.info(`[deploy] Creating Python venv and installing deps in ${deployDir}`);
      // 生产事故修复点：原实现 `const pythonCmd = isWin ? 'python' : 'python3'`
      // 直接 `python -m venv`。全新 Windows 机器上那个 `python.exe` 往往是
      // Microsoft Store 的 App Execution Alias 占位 stub：文件存在（spawn 命中、
      // 不报 ENOENT），实跑必失败（exit 9009）并打印一句与平台无关的英文，
      // 而安装包只自带 uv、不含 Python 本体 —— 于是"新机器部署第一个 python
      // 应用"必然失败。这里改为交给共享的 `ensurePythonVenv`：它先按
      // 「池内声明版本 → 池内现成解释器 → 实跑验真过的宿主解释器」解析出**真**
      // 解释器，解析不出就**明确失败**（绝不回落到裸 `python`）。
      // 依赖安装同样复用共享实现（uv 建的 venv 没有 pip，必须走 `uv pip`）。
      const venvDir = path.join(deployDir, '.venv');
      await ensurePythonVenv({
        venvDir,
        requirementsFile: reqFile,
        registryUrl: config.pythonRegistryUrl,
        runtimeVersion,
        envVars,
        cwd: deployDir,
        signal: deployAbort.signal,
      });
    }
  }
}

/**
 * SEC-DEPLOY-01: validate a shell-runtime entrypoint.
 *
 * Threat: the shell runtime runs `sh -c <entrypoint>` / `cmd.exe /c <entrypoint>`.
 * The string is a *command line*. The original charset `[A-Za-z0-9._/ :\-]`
 * allowed a literal space, so `/usr/bin/env sh -c id` passed validation and
 * executed `id` (verified: returned the real uid/gid list including
 * sudo/docker groups). It correctly blocked `;`, `&`, `|`, `$()`, backticks —
 * i.e. it closed shell *metacharacters* but not *command selection*.
 *
 * The first remediation rejected ALL whitespace. That closed the hole but broke
 * legitimate, already-supported multi-word entrypoints — `sh app.sh`,
 * `node dist/main.js`, `echo hello` all appear in this repo's own specs and
 * selftests, and every such deployment then failed (CI `selftests` /
 * arch31 rollout went red). So the rule must separate "interpreter + script +
 * fixed args" (legitimate) from "shell metacharacter chaining" (attack).
 *
 * Policy: one or more whitespace-separated tokens, each a path-like word
 * matching ^[A-Za-z0-9._][A-Za-z0-9._/-]*$. That excludes quoting and every
 * expansion/separator character (`$`, backtick, `;`, `|`, `&`, `<`, `>`, `(`,
 * `)`, `*`, `?`, `#`, `=`, `~`), and no token may start with `-` (option
 * injection). Without those characters a second command cannot be introduced;
 * the `..` segment check keeps the path inside the deployment directory.
 * Control characters (incl. newline, which would start a second command) are
 * rejected outright.
 *
 * Pure and exported so it is directly unit-testable — the original inline regex
 * had ZERO coverage, which is how the whitespace bypass survived.
 */
export function validateShellEntrypoint(
  entrypoint: unknown,
): { ok: true } | { ok: false; reason: string } {
  if (typeof entrypoint !== 'string' || entrypoint.trim() === '') {
    return { ok: false, reason: 'entrypoint 必须是非空字符串' };
  }
  if (/[\u0000-\u001f\u007f]/.test(entrypoint)) {
    return { ok: false, reason: '不得包含控制字符' };
  }
  const tokens = entrypoint.trim().split(/\s+/);
  const TOKEN_RE = /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/;
  for (const token of tokens) {
    if (!TOKEN_RE.test(token)) {
      return {
        ok: false,
        reason:
          `token ${JSON.stringify(token)} 必须匹配 ^[A-Za-z0-9._][A-Za-z0-9._/-]*$ `
          + '（不得含 shell 元字符、不得加引号、不得以短横线开头、不得含变量展开）',
      };
    }
    if (token.split(/[\\/]/).includes('..')) {
      return {
        ok: false,
        reason: `token ${JSON.stringify(token)} 不得包含 ".." 路径片段`,
      };
    }
  }
  return { ok: true };
}

/**
 * 同步解析应用启动用的 **node**（只读工具链缓存，绝不 spawn）。
 *
 * 为什么不能继续硬编码裸 `'node'`（本轮评审缺陷 1）：桌面客户端用
 * `process.execPath` + `ELECTRON_RUN_AS_NODE=1` 启动 executor-node
 * （`executor-process.ts`），那个 exe 是 **Electron、不是系统 node**；安装包内
 * 也没有 node.exe，且无人把 Electron 目录塞进子进程 PATH。于是"没装 Node.js 的
 * 干净机器"上 `spawn('node')` 必 ENOENT —— 与 `execute.ts` 已修复的 node 分支
 * 是同一个缺陷，只是**应用部署这条链被漏掉了**。而中台派发
 * （`app-deployment.service.ts` 的 `selectLeastLoaded()`）**不按 runtime 过滤**，
 * 所以这台机器会一直被派到 node 应用。
 *
 * 与 `execute.ts` 的语义逐条对齐：宿主 node 实跑验真优先，Electron 自复用兜底
 * （`source === 'self'` → 必须注入 `ELECTRON_RUN_AS_NODE=1`），都没有则**明确
 * 失败**而不是静默回落裸命令名。
 *
 * 为什么读缓存而不实跑探测：`startApp` 是同步函数（`setImmediate` 后台任务 +
 * daemon 重启定时器调用），等一次 5s 探测会拖住部署回调与重启决策。缓存由
 * 部署阶段的 `prewarmRuntimeResolution()` 预热；`cachedToolchain()` 不检查 TTL，
 * 故一次预热在本进程生命周期内持续有效，daemon 重启定时器也能看到。
 */
function resolveStartNode(): ResolvedTool {
  const tc = cachedToolchain();
  if (tc) {
    const nodeTool = tc.node;
    if (nodeTool.verified && nodeTool.path) return nodeTool;
    // 缓存里**有结论**且结论是"不可用" → 唯一正确的动作是明确失败。静默回落到
    // 裸 `node` 正是本缺陷的形态：干净机器上 spawn 时 ENOENT，归因信息只剩一句
    // ENOENT，没人知道"这台机器根本没有 node，也不会复用 Electron"。
    throw new Error(
      '本次部署没有可用的 Node.js 运行时：'
        + `${nodeTool.detail ?? '工具链报告没有可用的 node'} `
        + `（工具链：${describeToolchain(tc)}）。`
        + '在桌面客户端上执行器跑在 Electron 里，可复用自身二进制作为 node'
        + '（以 ELECTRON_RUN_AS_NODE=1 启动）；若该路径不可用，'
        + '请在本机安装 Node.js 18+ 后重新部署。本次部署被拒绝，'
        + '而不是 spawn 一个已知在本机无法工作的裸 "node"。',
    );
  }

  // 缓存**从未探测过**（`cachedToolchain()` 为 null）。此时信息是"未知"，不是
  // "不可用"，同步路径也没有任何办法在不下一次实跑探测的前提下得到真值。
  //
  // 生产路径**不会**走到这里：部署的异步段 `prewarmRuntimeResolution()` 已经
  // `await probeToolchain()`，而 `cachedToolchain()` 不做 TTL 判定（只判"探过没"），
  // 故同一次部署的 `startApp` 与随后的 daemon 重启定时器都能读到结论。
  //
  // 兜底分两种，都保持"不静默"：
  //   · Electron 宿主（桌面客户端 = 本次事故的机器形态）→ 不需要任何探测即可
  //     确定：本进程就跑在 Electron 里，直接复用 `process.execPath` +
  //     `ELECTRON_RUN_AS_NODE=1`（与工具链 `source:'self'` 同义，见
  //     `resolveNode()` 注释）。绝不 spawn 裸 `node`。
  //   · 裸 node 宿主 → 只能回落裸 `node`。理由：`startApp` 也被既有调用方/测试
  //     直接驱动（不经路由、因而没有预热机会），在那里把"未知"当成"不可用"会
  //     退化成一次与根因无关的失败。为保证不静默，打**响亮告警**——一旦生产
  //     日志出现它，就说明预热链断了，应当去查 prewarm。
  //
  // ⚠️ 绝不要把这条兜底扩大成"缓存里有结论但不可用"也走它：那会让缺陷 1 原样
  // 复发（有结论却不可用时必须抛错，见上方分支）。
  if (isDesktopHost()) {
    return {
      name: 'node',
      path: process.execPath,
      source: 'self',
      verified: true,
      version: process.versions.node ?? null,
      requiresElectronRunAsNode: true,
      detail: '工具链缓存为空；复用 Electron 二进制作为 node',
    };
  }
  logger.warn(
    '[deploy] toolchain cache has never been probed; falling back to the legacy bare ' +
      '"node" command for this app start (the async deploy path prewarms the cache, so ' +
      'this indicates the prewarm was skipped or failed)',
  );
  return { name: 'node', path: 'node', source: 'host', verified: true, version: null };
}

/**
 * 预热本次部署将要消费的**同步**运行时解析缓存。
 *
 * `startApp` 只能读缓存（它是同步函数），若不预热，"不需要装依赖"的应用此前
 * 不会有任何探测动作，于是 `startApp` 会在缓存为空时误判"本机没有运行时"。
 * 预热把判定提前到部署阶段——失败可归因（上报 failed），成功则 `startApp`
 * 必然命中同一份结论。
 *
 * python 走共享解释器模块的预热（池清单 + 工具链一起）；node 只需工具链。
 * 其余 runtime（shell）零开销：它们不消费这两处缓存。
 * best-effort，绝不抛：预热失败只该让候选变少（`startApp` 会给出明确失败），
 * 不该让部署死在一个与根因无关的异常上。
 */
async function prewarmRuntimeResolution(
  runtime: string,
  runtimeVersion?: string | null,
): Promise<void> {
  if (runtime === 'python') {
    // R5（task-25）：预热同样受停机信号约束——`discoverInstalled` 的
    // `uv python list` 有 30s 预算，`probeToolchain` 有 4×5s，不受约束就会把
    // 停机 drain 拖过 main.ts 的硬杀窗口（与 `resolveDeployInterpreter` 的
    // 既有 signal 透传同一条纪律）。
    await prewarmPythonInterpreterCache({}, deployAbort.signal);
    // 光"探测池 + 探测工具链"还不够：一个**没有 requirements.txt** 的 python 应用
    // 不会走 `ensurePythonVenv`，于是此前**没有任何一步去获取解释器**——干净机器上
    // 池是空的，`startApp` 的同步解析只能看到空池并失败（而它其实只要一个 3.12）。
    //
    // 这里显式解析一次：`resolveDeployInterpreter` 内含
    // 「池(任意) → 验真宿主 → **无版本则经 uv 取 DEFAULT_PYTHON_VERSION**」链，
    // 于是下载/落池会真的发生，且 `ensureVersion` 成功后会 `invalidateCache()` +
    // 重新探测，`startApp` 随后即可命中同一份结论（同步读缓存）。
    //
    // **刻意 best-effort**（失败只告警、不让部署失败）：`scheduled` 模式的应用只
    // 部署、不启动（由任务调度触发），当下取不到解释器不该让"落盘成功"变成"部署
    // 失败"——保持既有语义。真正需要常驻的 daemon/once 应用会在 `startApp` 处得到
    // 一条可读的明确失败（含 Store stub 指引 + 默认版本获取失败的归因）。
    try {
      await resolveDeployInterpreter(runtimeVersion ?? null, {}, deployAbort.signal);
    } catch (err) {
      logger.warn(
        '[deploy] python interpreter prewarm/resolve failed; a python app that must ' +
          'start will surface a precise error at start time: ' +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return;
  }
  if (runtime === 'node' || runtime === 'nodejs') {
    try {
      // R5（task-25）：把 deploy 的中止信号带进探测——否则停机时这 4 个
      // detached 探测子进程无人回收（实测：abort 后它们仍存活到自身 5s 超时，
      // 卡死时则永久成孤儿）。
      await probeToolchain({ signal: deployAbort.signal });
    } catch (err: any) {
      logger.warn(`[deploy] toolchain prewarm failed: ${err?.message ?? err}`);
    }
  }
}

/** Start the application process */
function startApp(
  deploymentId: string,
  appRoot: string,
  deployDir: string,
  runtime: string,
  entrypoint: string,
  runMode: string,
  envVars: Record<string, string>,
  runtimeVersion?: string | null,
): void {
  // P2-A：node/python 的 entrypoint 是**文件路径**（不是 shell 命令串），在 spawn
  // 之前必须过 deployDir containment；shell 分支由 validateShellEntrypoint 负责。
  if (['python', 'node', 'nodejs'].includes(runtime)) {
    entrypoint = resolveStartEntrypointForSpawn(entrypoint, deployDir, runtime);
  }
  // SEC: whitelist env only — same trust boundary as task execution. The app
  // and its children get the task/env whitelist plus its own envVars, never
  // the executor's secrets (EXECUTOR_SHARED_TOKEN / EXECUTOR_SECRET).
  const env = buildChildEnv(envVars);

  let cmd: string;
  let args: string[];

  const isWin = process.platform === 'win32';

  if (runtime === 'python') {
    // 生产事故修复点：原实现 `const fallback = isWin ? 'python' : 'python3'`
    // 在 venv 不存在时**静默回落宿主命令名**。全新 Windows 机器上那个
    // `python.exe` 通常就是 Microsoft Store 的 App Execution Alias 占位 stub
    // ——spawn 能命中（文件真实存在），实跑 exit 9009 并打印一句与平台无关的
    // 英文提示，排障者无从归因。现在 venv 仍然优先（venv 里的解释器是建 venv
    // 阶段用验真过的解释器造出来的真解释器，这条既有行为是对的），但兜底改成
    // 「池内解释器 → 实跑验真过的宿主解释器 → 明确抛错」。
    //
    // 抛出是**刻意**的：宁可让部署/重启上报一条可读的失败原因，也不要 spawn
    // 一个必然失败的 stub。调用方都已妥善兜住这个异常（部署路径的 catch 上报
    // failed；daemon 重启定时器自带 try/catch 并上报 failed），不会让执行器进程
    // 崩掉，也不会有子进程被留下（异常发生在 spawn 之前）。
    //
    // 同步约束：本函数由 `setImmediate` 后台任务与重启定时器调用，只能读缓存，
    // 绝不在这里 spawn 探测进程（部署阶段已由 prewarm/resolve 预热缓存）。
    const resolved = resolveStartPython({
      venvDir: path.join(deployDir, '.venv'),
      runtimeVersion,
    });
    cmd = resolved.cmd;
    args = [entrypoint];
    logger.info(
      `[deploy] python interpreter for ${deploymentId}: ${resolved.source} ` +
        `(${resolved.version ?? 'venv'}) ${cmd}`,
    );
  } else if (runtime === 'node' || runtime === 'nodejs') {
    // 缺陷 1 修复点：node 曾硬编码 `cmd = 'node'`（`grep -c toolchain
    // routes/deploy.ts` = 0），与 execute.ts 已修复的 node 分支是同一个坑，
    // 只是部署链被漏掉了。干净机器上没有 node.exe → spawn ENOENT；这里改为
    // 经工具链解析（宿主验真 node 优先，Electron 自复用兜底），解析不出就
    // 明确抛错。抛出发生在 spawn 之前 → 不会有子进程/僵尸；调用方（部署 catch、
    // daemon 重启定时器的 try/catch）都已兜住并上报 failed。
    const nodeTool = resolveStartNode();
    cmd = nodeTool.path!;
    args = [entrypoint];
    // source === 'self' 时 Electron 就是 node：不置该变量会以 GUI 模式启动并
    // 尝试开窗口，应用无声挂死且没有任何错误输出（与 execute.ts:2054 同款）。
    // 该变量不在 ENV_WHITELIST 里，这里是 buildChildEnv 已建好的对象上的**显式
    // 注入**（同 PYTHONIOENCODING 的既有形态）；绝不能加进 env-whitelist.ts
    // ——那等于给每个子进程都发"把 Electron 当 node 用"的开关。
    if (nodeTool.requiresElectronRunAsNode === true) {
      env['ELECTRON_RUN_AS_NODE'] = '1';
    }
    logger.info(
      `[deploy] node runtime for ${deploymentId}: ${nodeTool.source} ` +
        `(${nodeTool.version ?? '?'}) ${cmd}`,
    );
  } else if (runtime === 'shell' || runtime === 'bash' || runtime === 'sh') {
    // Critical (executor-node audit 2026-09) + SEC-DEPLOY-01: shell runtime
    // runs `sh -c <entrypoint>` / `cmd.exe /c <entrypoint>`, a direct
    // arbitrary-command surface. Validation is extracted to
    // validateShellEntrypoint() so it is unit-tested (the previous inline
    // regex allowed a literal space, letting `/usr/bin/env sh -c id` execute).
    // With whitespace rejected the string is a single token, so the shell
    // selects exactly the intended script — no metacharacter expansion and no
    // command selection. Arguments belong on the node/python argv path.
    const verdict = validateShellEntrypoint(entrypoint);
    if (!verdict.ok) {
      throw new Error(
        `拒绝执行 shell entrypoint（${verdict.reason}）。收到的值：${JSON.stringify(entrypoint)}`,
      );
    }
    if (isWin) {
      cmd = 'cmd.exe';
      args = ['/c', entrypoint];
    } else {
      cmd = 'sh';
      args = ['-c', entrypoint];
    }
  } else {
    throw new Error(
      `不支持的 runtime "${runtime}"；期望 python | node | shell`,
    );
  }

  logger.info(`[deploy] Starting app ${deploymentId}: ${cmd} ${args.join(' ')}`);

  // R6（task-27）：spawn 边界闸——发布已发生、进程未起时若执行器已在停机，
  // 这里**拒绝启动**并抛可归因的错（调用方回滚 current + 上报 failed，分类器
  // 命中 executor_restart）。语义与代价见 deploy-app-launch.ts 头注；紧邻的
  // 两次 isAborted() 保证「进程起了但没登记」不存在：spawn 返回后立刻登记，
  // 中间没有任何 await。生产上该窗口因同步段而关闭，钩子仅用于测试构造。
  const child = launchAppProcess(
    deploymentId,
    () => deployAbort.signal.aborted,
    () => spawn(cmd, args, {
      cwd: deployDir,
      env,
      // Detached on POSIX so the app leads its own process group — app-stop /
      // upgrade can then kill the whole tree (the app may spawn its own
      // children; a parent-only kill would orphan them).
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    }),
  );
  // W-24: stdio socket 'error' guards — .pipe() does not swallow source
  // errors, so a failed spawn (ENOENT: missing startCommand, long deploy
  // path without LongPathsEnabled…) would otherwise crash the executor.
  child.stdout?.on('error', () => { /* surfaced via child 'error' handler */ });
  child.stderr?.on('error', () => { /* surfaced via child 'error' handler */ });

  // NETOPT-8③: 登记 daemon 的 appRoot，供 /app-uninstall 按 appId 定位停机。
  // pid 缺失（spawn 失败）⇒ 不登记：否则 /app-status 会报「登记表有、进程没起」。
  registerAppProcess(runningApps, runningAppRoots, deploymentId, appRoot, child);

  // Stream logs to file
  const logFile = path.join(deployDir, 'app.log');
  // app.log 轮转 + 双流接管（含 end:false 与 write-after-end 防护）见
  // deploy-app-log.ts::pipeChildOutputToAppLog。
  pipeChildOutputToAppLog(child, logFile, deploymentId);

  // Report started
  reportStatus(deploymentId, 'running', child.pid);

  // daemon 重启登记：仅在 daemon 模式下登记（once/scheduled 不重启）。
  // 登记必须在 exit 处理之前完成——启动即崩的应用会立刻触发 exit。
  // EN-01：无论哪种模式，都记下「本次成功启动的完整参数」——升级失败回滚时
  // 靠它把**旧 release** 的进程原样拉起来（不能用本次请求的路径/入口）。
  startedAppSpecs.set(deploymentId, {
    appRoot,
    deployDir,
    runtime,
    entrypoint,
    runMode,
    envVars,
    runtimeVersion,
  });
  if (runMode === 'daemon') {
    registerDaemonSpec(deploymentId, {
      appRoot,
      deployDir,
      runtime,
      entrypoint,
      envVars,
      runtimeVersion,
    });
    // 稳定运行满 RESTART_HEALTHY_AFTER_MS 视为一次健康启动 → 重启计数清零。
    // unref：不阻止执行器进程退出。
    const healthTimer = setTimeout(() => {
      if (runningApps.get(deploymentId) === child) {
        restartAttempts.delete(deploymentId);
      }
    }, RESTART_HEALTHY_AFTER_MS);
    healthTimer.unref?.();
    child.once('exit', () => clearTimeout(healthTimer));
  } else {
    // 非 daemon：确保不会残留上一轮（同一 deploymentId 先 daemon 后改 once）的登记。
    unregisterDaemon(deploymentId);
  }

  child.on('exit', (code) => {
    runningApps.delete(deploymentId);
    runningAppRoots.delete(deploymentId);
    if (!shouldReportProcessExit(deploymentId)) {
      logger.info(`[deploy] Suppressed exit report for restarted app ${deploymentId}`);
      // 就地重启（upgrade 路径）：本次退出是刻意为之，不触发自动重启逻辑——
      // 调用方会立即用新 release 重新 startApp。但仍需安排后续重启能力，
      // 故此处直接 return（新 startApp 会重新登记 spec）。
      return;
    }
    // daemon 异常退出 → 安排自动重启。返回 true 表示已接管，不再上报终态
    // （重启成功会重新上报 running；放弃重启时由 scheduleDaemonRestart 上报 failed）。
    if (scheduleDaemonRestart(deploymentId, code)) {
      return;
    }
    if (code === 0) {
      logger.info(`[deploy] App ${deploymentId} exited cleanly`);
      reportStatus(deploymentId, 'stopped', undefined, `进程以退出码 ${code} 结束`);
    } else {
      logger.warn(`[deploy] App ${deploymentId} exited with code ${code}`);
      // P1-8：旧实现只上报字面量 "Exited with code N"，entrypoint 错误/缺依赖
      // 的真正堆栈写在 app.log 里而控制台没有任何入口指向。现在把日志尾部
      // 一并上报（尾部 seek ~8KB，超长截断保留退出码头 + 错误堆栈尾）。
      void reportStatus(
        deploymentId,
        'failed',
        undefined,
        buildFailedExitMessage(code, logFile),
      );
    }
  });

  child.on('error', (err) => {
    runningApps.delete(deploymentId);
    runningAppRoots.delete(deploymentId);
    logger.error(`[deploy] App ${deploymentId} error: ${err.message}`);
    // spawn 失败（ENOENT 等）同样走重启决策：daemon 下可能是瞬时故障
    // （例如解释器被临时占用）。scheduleDaemonRestart 内部有次数上限兜底。
    if (scheduleDaemonRestart(deploymentId, null)) {
      return;
    }
    reportStatus(deploymentId, 'failed', undefined, err.message);
  });
}

// redactUrl 已收敛到 src/redact-url.ts（单一事实源；update-package.ts 同批接入）。
import { redactUrl } from '../redact-url';

/** Download a package over HTTP/HTTPS to a local path. Delegates to the
 *  shared downloader (Bearer token + cross-host redirect stripping + absolute
 *  download deadline + size cap) so deploy and update-package behave
 *  identically — update-package previously had a second, token-less copy. */
export function downloadPackage(
  url: string,
  dest: string,
  maxRedirects = 5,
  sendAuth = true,
  signal?: AbortSignal,
): Promise<void> {
  return downloadFile(url, dest, { maxRedirects, sendAuth, signal }).then(() => undefined);
}

function validatePackageUrl(packageUrl: string): string | null {
  try {
    const parsed = new URL(packageUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return `不允许的 packageUrl 协议：${parsed.protocol}。仅允许 http 与 https。`;
    }
    // E-04（DEEP_REVIEW 0ef3bbe）：SSRF 闸——fail-closed 拒绝 loopback/私网/
    // link-local（含 169.254.169.254 云元数据）。与 execute.ts 的 gitRepo 闸对齐。
    assertSafeHttpUrl(packageUrl);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : 'packageUrl 不是合法的 URL';
  }
}

/**
 * P2-B（executor-node 审计 2026-12）：对 git 的 stderr 文本做 URL userinfo 打码。
 *
 * `redactUrl`（src/redact-url.ts）只替换**第一个** `//userinfo@` 且是单次
 * `replace`；git 的失败输出可能同时回显多个 URL，故这里用全局版本。只打码
 * userinfo，scheme/host/port/path 原样保留——错误仍可诊断（知道连的是哪台机、
 * 哪个仓库），但 `user:token@` 不再落日志/心跳/审计。
 *
 * 正则与 packages/mcp-server/src/redact.ts 的 `redactUrlUserInfo` 同源；
 * 打码值用 `***`，与 executor 侧 `redactUrl` 的既有形态一致。
 */
function redactUrlUserInfoInText(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)([^\s/?#\[\],;]+)@/gi, '$1***@');
}

function normalizeReleasePart(value: string | null | undefined, fallback: string): string {
  const normalized = (value || fallback)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80);
  return normalized || fallback;
}

/**
 * 5c（部署模型评审 2026-10-23 §9.7）：releaseKey 的**相对目录形态**。
 *
 * 新布局（2026-10-24 起）：releases/<version>/<deploymentId>/ 两段——目录名
 * 即版本，deployed-apps/桌面端的版本归一直接取目录名，不再依赖
 * `${version}-${deploymentId}` 后缀反解的脆弱性。
 *
 * releaseKey 字符串形态统一为 `<version>/<deploymentId>`（POSIX 分隔符）：
 * · 落盘路径 = path.join(releasesDir, ...releaseKey.split('/'))；
 * · resolveReleasePaths 的唯一后缀追加在**尾段**（deploymentId 之后）；
 * · 日志/上报（currentReleaseKey）原样携带该字符串——admin 侧只做等值比对
 *   （R3：resolveVersionFollowPackage 读 currentVersion，不解析 releaseKey），
 *   历史值混两种形态不破坏判定。
 */
export function buildReleaseKey(version: string, deploymentId: string): string {
  return `${version}/${deploymentId}`;
}

interface DeploymentPaths {
  appRoot: string;
  releasesDir: string;
  tmpDir: string;
  currentLink: string;
  releaseKey: string;
  finalReleaseDir: string;
  extractDir: string;
}

export function buildDeploymentPaths(
  workDir: string,
  appId: string,
  deploymentId: string,
  version?: string | null,
): DeploymentPaths {
  if (!isSafePathSegment(appId)) {
    throw new Error('applicationId 含不受支持的字符');
  }
  if (!isSafePathSegment(deploymentId)) {
    throw new Error('deploymentId 含不受支持的字符');
  }

  const versionPart = normalizeReleasePart(version, 'version');
  const releaseKey = buildReleaseKey(versionPart, deploymentId);
  const appRoot = path.join(workDir, 'apps', appId);
  const releasesDir = path.join(appRoot, 'releases');
  const tmpDir = path.join(appRoot, 'tmp');

  return {
    appRoot,
    releasesDir,
    tmpDir,
    currentLink: path.join(appRoot, 'current'),
    releaseKey,
    finalReleaseDir: path.join(releasesDir, ...releaseKey.split('/')),
    extractDir: path.join(tmpDir, `${releaseKey.split('/').join('-')}-extracting`),
  };
}

/**
 * R35 / Q4（P2）：`/api/deploy` 的落盘路径必须做 realpath containment。
 *
 * `buildDeploymentPaths` 只做路径段白名单、刻意不碰文件系统；若
 * `<workDir>/apps/<appId>`、`releases/`、`tmp/`（或 `releases/<version>/`）被同
 * UID 任务预置成指向 WORK_DIR 之外的符号链接，后续
 * `mkdirSync(..., { recursive: true })` 对"已存在的目录"是 no-op，于是 zip
 * 解压、npm/pip install、`.env` 写入、rename 成 release 全都会落到 workDir
 * 之外。既有的 `isRealInside`/`isRealDir` 只服务于 app-start 的磁盘扫描，
 * 不在这条写面上。
 *
 * 判据：取目标**最近的存在祖先**的 realpath，再拼回尚未创建的后缀，解析
 * 结果必须仍在 WORK_DIR 的真实路径之内。首部署时 apps/<appId>/{releases,tmp}
 * 尚不存在，不能直接 realpath 目标本身（会把合法首部署误拒）；但**悬空
 * 符号链接**不能当成"尚未创建"——lstat 看得见、realpath 解析不了，一律
 * fail-closed。
 *
 * 残余：检查与随后写入之间仍有父目录被替换的 TOCTOU 窗口（同 UID 的本地
 * 攻击者本就能直接改执行器文件）。调用点在写前、建目录后、发布前各查一次，
 * 把窗口压到单次同步调用内；这不是 openat2 级别的内核隔离。
 */
function realpathForContainment(target: string): string {
  let probe = path.resolve(target);
  const notYetCreated: string[] = [];
  for (;;) {
    if (fs.existsSync(probe)) {
      const real: unknown = fs.realpathSync(probe);
      // 真实 fs 恒为 string；非 string 只可能来自测试替身（deploy.spec 的
      // automock），此时按字面路径处理，避免把 mock 形态误判成越界。
      const base = typeof real === 'string' ? real : path.resolve(probe);
      return path.resolve(base, ...notYetCreated);
    }
    let existingButUnresolvable: fs.Stats | undefined;
    try {
      existingButUnresolvable = fs.lstatSync(probe, { throwIfNoEntry: false });
    } catch {
      existingButUnresolvable = undefined;
    }
    // 只认完整的 Stats 形对象（真实 lstat 恒有 isFile）。deploy.spec 的 fs
    // automock/早期用例残留可能返回残缺对象；把它当成"真实存在"会把 mock
    // 形态误判成悬空链接，进而让无关用例全部失败。
    if (existingButUnresolvable && typeof existingButUnresolvable.isFile === 'function') {
      // 路径"存在"却 realpath 不了：典型是悬空符号链接或链接环。写入会
      // 不可预测，按越界处理。
      throw new Error(`部署路径无法安全解析（疑似悬空符号链接）：${probe}`);
    }
    const parent = path.dirname(probe);
    if (parent === probe) return path.resolve(probe, ...notYetCreated);
    notYetCreated.unshift(path.basename(probe));
    probe = parent;
  }
}

function isRealPathInside(realTarget: string, realRoot: string): boolean {
  // 用 path.relative 而不是 startsWith：Windows 上是大小写不敏感比较，
  // 且 root === '/' 时不会因为拼接出 '//' 而误判。
  const rel = path.relative(realRoot, realTarget);
  return (
    rel !== '' &&
    rel !== '..' &&
    !rel.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(rel)
  );
}

/**
 * 写盘前的 containment 闸：apps/<appId> 这一层到 extract/finalRelease 的每条
 * 路径都必须真实落在 WORK_DIR 内。失败抛错 → 既有的 catch/reportStatus failed。
 */
function assertDeployWritePathsContained(
  paths: DeploymentPaths,
  workDir: string,
  stage: string,
): void {
  const root = path.resolve(workDir);
  const realRoot = realpathForContainment(root);
  const targets: Array<[string, string]> = [
    ['appRoot', paths.appRoot],
    ['releasesDir', paths.releasesDir],
    ['tmpDir', paths.tmpDir],
    ['extractDir', paths.extractDir],
    ['finalReleaseDir', paths.finalReleaseDir],
  ];
  for (const [label, target] of targets) {
    if (!isRealPathInside(realpathForContainment(target), realRoot)) {
      throw new Error(
        `部署路径越界（${stage}）：${label} 的真实路径不在 WORK_DIR 内，拒绝写盘：${target}`,
      );
    }
  }
}

/**
 * 同一 `(version, deploymentId)` **重复部署**时，`releaseKey` 与上一次逐字节
 * 相同，于是 `finalReleaseDir` 指向**上一次发布的那个目录**——也就是 `current`
 * 正在指向的、可能仍有进程在跑的活目录。后果有三，第三个是数据完整性损伤：
 *
 *   1. `removePathIfExists(finalReleaseDir)` 会删掉活 release，retention 想保留
 *      的"历史版本"实际从未保留（每次覆盖同一个目录名）；
 *   2. Windows 上若该目录内还有被占用的文件（进程未及退出、或 scheduled 模式下
 *      有任务正在跑），删除直接 `EPERM`/`EBUSY`，部署失败；
 *   3. **最严重**：失败路径的 `restoreCurrentRelease(currentLink,
 *      previousCurrentTarget)` 要把 `current` 指回上一个 release，而那个目录
 *      恰好就是本次被删掉的 `finalReleaseDir` —— 于是回滚把 `current` 指向一个
 *      **已不存在的目录**，应用彻底不可用，且日志只说"恢复失败"。
 *
 * 修复：目标目录已存在时改用带唯一后缀的新目录，让每次部署都真正拿到一个新
 * release。首次部署（目录不存在）保持原命名不变，故既有单测与磁盘布局不受影响。
 *
 * **唯一性来源**：进程内单调递增计数器 + 时间戳 + pid，且循环直到目录确实不
 * 存在。不能只用 `Date.now()`+pid —— 同一毫秒内的两次调用会得到同一个后缀
 * （本机测试跑不出来，CI 的 Windows runner 更快，直接把这个缺陷暴露成红：
 * "连续两次重复部署 → 两次都拿到互不相同的新目录"）。计数器是进程内的，而
 * 同一台机器上多执行器实例共用 workDir 的情形由最终的存在性循环兜住。
 *
 * 注意 `buildDeploymentPaths` 仍是**纯函数**（不碰文件系统）——它被单测按精确
 * 路径断言，且"要不要让路"是运行时判定，不属于路径推导。
 */

/** 进程内单调计数器：保证同毫秒内的多次调用也拿到不同后缀。 */
let releasePathSeq = 0;

export function resolveReleasePaths(paths: DeploymentPaths): DeploymentPaths {
  if (!fs.existsSync(paths.finalReleaseDir)) return paths;

  // 循环直到找到一个不存在的目录：计数器已能保证同进程内唯一，这一层是为了
  // 兜住"同机多实例共用 workDir"的跨进程碰撞。
  //
  // ⚠️ 必须有**硬上限**：本函数也被 deploy.spec.ts 以 `fs.existsSync` 恒真的
  // mock 驱动，无上限的 `while (fs.existsSync(...))` 会死循环并 OOM（实测
  // "JavaScript heap out of memory"，4GB 堆打满）。计数器已保证同进程唯一，
  // 故真实环境下这个循环最多走一轮；上限纯粹是防御 mock/异常的 fs 实现。
  let releaseKey = paths.releaseKey;
  let finalReleaseDir = paths.finalReleaseDir;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    releasePathSeq += 1;
    const suffix = `${Date.now().toString(36)}-${process.pid.toString(36)}-${releasePathSeq.toString(36)}`;
    // 5c：后缀追加在尾段（deploymentId 之后），版本段保持干净——
    // releases/<version>/<deploymentId>-<suffix>。
    releaseKey = `${paths.releaseKey}-${suffix}`;
    finalReleaseDir = path.join(paths.releasesDir, ...releaseKey.split('/'));
    if (!fs.existsSync(finalReleaseDir)) break;
  }

  logger.info(
    `[deploy] Release dir ${paths.releaseKey} already exists; ` +
      `publishing to ${releaseKey} instead (keeps the live release intact)`,
  );
  return {
    ...paths,
    releaseKey,
    finalReleaseDir,
    extractDir: path.join(paths.tmpDir, `${releaseKey.split('/').join('-')}-extracting`),
  };
}

function removePathIfExists(target: string): void {
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true });
  }
}

/**
 * R5（task-25）：provisioning 的临时产物清理——**必须只 warn、绝不抛**。
 *
 * 为什么单独抽成导出函数：旧实现把清理内联在 catch 里（`removePathIfExists(
 * paths.extractDir)`），而 `removePathIfExists` 直接 `fs.rmSync`。Windows 上
 * 刚被 kill 的子进程仍持有句柄，`rmSync` 抛 `EBUSY`/`EPERM` ⇒ 这个异常在
 * catch 块里**再抛出一次**，于是：
 *   ① 原始失败原因（git/pip 的真实 stderr）被清理异常**替换掉**，`reportStatus`
 *      根本不会被调用（它在清理之后）——admin 永远等不到终态，执行器槽位卡死；
 *   ② 异常逃出 `setImmediate` 回调，变成 unhandledRejection，被 main.ts 的
 *      `fatalShutdown` 接住后**整个执行器退出**（一次部署失败 → 全机任务中断）。
 *
 * 语义：按产物**逐个** best-effort 清理（解压目录 + 压缩包），单个失败只 warn，
 * 不影响其它产物，也绝不向调用方抛。`tmpDir` 只在清理后为空时删除——有并发
 * 部署共享同一 `apps/<appId>/tmp` 时，别人的压缩包不能被我们连目录一起删掉。
 */
export function cleanupDeployTmpArtifacts(
  paths: Pick<DeploymentPaths, 'tmpDir' | 'extractDir'>,
  zipPath?: string | null,
): void {
  const targets: string[] = [paths.extractDir];
  if (zipPath) targets.push(zipPath);
  for (const target of targets) {
    try {
      removePathIfExists(target);
    } catch (err: any) {
      logger.warn(
        `[deploy] Failed to clean temporary artifact ${target}: ${err?.message ?? err}`,
      );
    }
  }
  // 目录本身只在**空了**才删：同 app 的并发部署共用 tmp/，非空说明还有别人的
  // 在飞产物（或上面某一条清理失败），此时保留目录比误删更安全。
  try {
    if (fs.existsSync(paths.tmpDir) && fs.readdirSync(paths.tmpDir).length === 0) {
      fs.rmdirSync(paths.tmpDir);
    }
  } catch (err: any) {
    logger.warn(`[deploy] Failed to remove empty tmp dir ${paths.tmpDir}: ${err?.message ?? err}`);
  }
}

/**
 * R5（task-25）：把「执行器停机导致的中止」与**原始失败原因**拼成一条可归因的
 * 上报文案。
 *
 * 为什么不能只报 `The operation was aborted`：那是 Node 内建 AbortError 的
 * 文案（`signal.reason`），完全没有信息量——运维看到它无法区分"执行器在停机"
 * 与"部署逻辑自己取消了"。而**替换**成一句"执行器正在停机"又会丢掉真正的根因
 * （例如 abort 恰好发生在 `pip install` 已经报了 ENOENT 之后）。
 *
 * 故语义是**叠加**：原始原因在前，中止说明在后；若原始原因本身已经是中止说明
 * （重入/二次包装），则不重复叠加。
 */
export function describeDeployFailure(err: unknown, aborted: boolean): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (!aborted) return raw;
  const note = '部署已中止：执行器正在停机';
  // 已经带中止说明（二次包装 / 上层已加过）→ 不重复。
  if (raw.includes(note)) return raw;
  return raw ? `${raw}；${note}（阶段：provisioning）` : `${note}（阶段：provisioning）`;
}

/**
 * R5（task-25）：**中止检查点**——provisioning 的每个长等待之后都要问一句
 * "执行器是不是已经在停机了"。
 *
 * 为什么必须有：`abortDeployInFlight()` 只负责把 in-flight 子进程杀掉，它
 * **不会**让部署流程停下。旧实现的 abort 只体现为"某条命令被信号杀掉"，
 * 于是只要 abort 恰好落在两条命令之间（git clone 刚成功、installDeps 还没
 * spawn 的窗口；或 runtime 是 shell/无依赖、根本没有下一条命令），流程就会
 * 一路走完：发布 release、切 current、启动 daemon——**在一个正在退出的执行器上
 * 完成部署**，且对外报 `running` 而不是 `failed`。实测（本机）abort 后
 * `Current release ... now points to ...` 照常打印。
 *
 * 语义：中止是**失败**，不是成功；抛出的错误带上阶段名，交给 catch 的
 * `describeDeployFailure` 叠加停机归因（原始原因不被替换）。
 */
export function throwIfDeployAborted(stage: string): void {
  if (!deployAbort.signal.aborted) return;
  throw new Error(`部署已中止：执行器正在停机（阶段：${stage}）`);
}

// E-12 retention（releases 版本组裁剪 + EXECUTOR_KEEP_VERSIONS 解析）与
// readCurrentTarget 已迁到 `deploy-retention.ts`（R6·task-27：本文件顶在体量
// 棘轮上限，把这段只依赖 fs/path 的目录扫描逻辑搬出去；判据逐字未改）。
// re-export 保持既有导入路径（deploy.spec.ts / deploy-fs.spec.ts 从这里取）。
export {
  pruneOldReleases,
  readCurrentTarget,
} from './deploy-retention';

// app.log 的读写面（P1-8 尾部读取/截断/组装 + E-12 轮转 + 双流接管）已整体
// 迁到 `deploy-app-log.ts`（R6·task-27：本文件顶在体量棘轮上限）。re-export
// 保持既有导入路径（startApp、deploy.spec.ts、deploy-log-tail.spec.ts 都从这里取）。
export {
  buildFailedExitMessage,
  readAppLogTail,
  rotateAppLogIfNeeded,
  truncateStatusMessage,
} from './deploy-app-log';

/**
 * Atomically repoint `<appRoot>/current` at `targetDir`.
 *
 * 生产故障（Windows 升级必失败）：`EPERM: operation not permitted, rename
 * '...\current.next-<pid>-<ts>' -> '...\current'`。
 *
 * 根因是**平台差异**，不是权限问题：Windows 上 `current` 是 **junction**
 * （下方 symlinkSync 的 'junction' 分支），而"把 junction 改名覆盖到已存在
 * 的 junction 上"不被允许 —— 抛 `EPERM`。POSIX 上同样的 rename 覆盖目录符号
 * 链接是合法操作，故 Linux/macOS 从不复现。
 *
 * 原实现只 catch 了 `EEXIST`（POSIX 风格的"目标已存在"），于是 Windows 的
 * `EPERM` 直接冒泡：**首次部署永远成功**（current 尚不存在，rename 无冲突），
 * **第二次起必失败**。这个"装了 1.0.0 成功、升级就炸"的形状正是本缺陷。
 *
 * 修法：Windows 分支先删旧链接再 rename。删除与重建之间有一个极短窗口
 * `current` 不存在，但这在本函数内是可接受的 —— 该窗口内没有任何读方
 * （部署是串行的：同一 deploymentId 的并发由 admin-api 的在途守卫拦下），
 * 且 `restoreCurrentRelease` 会在失败路径上复原。反过来若不做删除，
 * Windows 上根本没有可用的成功路径。
 *
 * `unlinkSync` 对 junction 是安全且正确的：它只删链接本身，**不触碰目标
 * 目录内容**（已实测：删链接后 release 目录与其内部文件完好）。这里刻意
 * 不用 `removePathIfExists`（它走 `rmSync(recursive)`）——递归删除作用在
 * junction 上虽也不会穿透，但语义上"删一棵树"远不如"删一个链接"精确，
 * 一旦将来 Node 行为变化，递归删除误穿透会直接毁掉 release 内容。
 */
function switchCurrentRelease(currentLink: string, targetDir: string): void {
  const tmpLink = `${currentLink}.next-${process.pid}-${Date.now()}`;
  removePathIfExists(tmpLink);
  fs.symlinkSync(targetDir, tmpLink, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    fs.renameSync(tmpLink, currentLink);
  } catch (err: any) {
    // EEXIST: POSIX 风格的"目标已存在"。
    // EPERM:  Windows 上 rename 覆盖已存在的 junction（本缺陷）。两者都走
    //         "先删旧链接再重命名"，语义等价。
    if (err?.code !== 'EEXIST' && err?.code !== 'EPERM') throw err;
    // 删除链接本身；目标目录内容不受影响（见函数头注释）。
    try {
      fs.unlinkSync(currentLink);
    } catch (unlinkErr: any) {
      // ENOENT: 并发/重入导致链接已不在 —— 继续 rename 即可，不算失败。
      if (unlinkErr?.code !== 'ENOENT') throw unlinkErr;
    }
    fs.renameSync(tmpLink, currentLink);
  }
}

function restoreCurrentRelease(currentLink: string, previousTarget: string | null): void {
  try {
    if (previousTarget) {
      // 5c：previousTarget 现在是相对 releases/ 的 releaseKey（readCurrentTarget
      // 的归一形态）。switchCurrentRelease 的软链目标需要能被后续 readlink/realpath
      // 消费——解析成绝对路径写入，保持与正向切换（finalReleaseDir）同一形态。
      const base = path.dirname(currentLink); // appRoot
      const target = path.isAbsolute(previousTarget)
        ? previousTarget
        : path.resolve(base, 'releases', ...previousTarget.split('/'));
      switchCurrentRelease(currentLink, target);
    } else if (fs.existsSync(currentLink)) {
      fs.unlinkSync(currentLink);
    }
  } catch (err: any) {
    logger.warn(`[deploy] Failed to restore previous current release: ${err.message}`);
  }
}

/** S6: Pure zip-entry validator. Given the list of entry names read from an
 *  archive, return the ones that would escape the extraction directory. It
 *  rejects POSIX (`/x`), Windows drive (`C:\x`, `C:/x`) and UNC (`\\x`)
 *  absolute paths, and any entry carrying a `..` path segment — splitting on
 *  BOTH separators so a backslash-smuggled traversal (`..\\x`) is caught
 *  identically to `../x`. Kept free of any platform/process/`path.isAbsolute`
 *  dependency so the Linux (`unzip -Z1`) and Windows (PowerShell .NET) listing
 *  branches enforce the exact same rule, and so it is unit-testable on any
 *  host. (The old inline check used `path.isAbsolute`, which on Linux silently
 *  let a Windows-absolute `C:\x` entry through; the explicit patterns here
 *  close that gap.) */
export function findUnsafeZipEntries(entries: string[]): string[] {
  const unsafe: string[] = [];
  for (const entry of entries) {
    const parts = entry.split(/[\\/]+/).filter(Boolean);
    const isAbsolute =
      entry.startsWith('/') ||
      entry.startsWith('\\') ||
      /^[A-Za-z]:[\\/]/.test(entry);
    if (isAbsolute || parts.includes('..')) {
      unsafe.push(entry);
    }
  }
  return unsafe;
}

/**
 * ⚠️ 已删除：`assertSafeZipEntries()`。
 *
 * 它曾在 `/api/deploy` 的 packageUrl 分支里承担 zip-slip 路径闸门，但**从未
 * 真正生效**——Windows 分支用 `powershell.exe -Command '<脚本>' <arg>` 加
 * PowerShell 自动变量取参，而该形态根本不填充那个变量（`-Command` 已消费掉
 * 脚本字符串，后续 token 成为脚本的独立输出而非参数）。空路径让
 * `ZipFile::OpenRead` 抛异常，但 PowerShell 把异常记为 **non-terminating
 * error、退出码仍为 0**，于是 `status !== 0` 不触发、条目列表成空数组、
 * `findUnsafeZipEntries([])` 返回空 —— 检查静默通过。
 *
 * 现在解压走 `zip-safety.ts` 的 `safeExtractZip`，它**在进程内**逐条目断言
 * 路径（不经过任何外部工具的路径决策），额外覆盖符号链接条目、NUL 截断、
 * 盘符路径与 TOCTOU 复查。本函数没有存在价值，删除以免被再次复用。
 *
 * `findUnsafeZipEntries`（上方）保留：它是纯函数、有单测，且仍是
 * `zip-safety.ts` 之外唯一把"双分隔符 + 盘符 + 绝对路径"规则文档化的地方。
 *
 * 注：本注释刻意不写出那个 PowerShell 变量的字面量——`zip-safety.spec.ts`
 * 有一条源码守卫禁止它在 `deploy.ts` 里出现，写出来会把自己扫红。
 */


/** Main deploy handler */
deployRouter.post('/deploy', async (req: Request, res: Response) => {
  // NETOPT-E P2-2: drain 守卫——停机宽限窗口内不再接受新部署（provisioning 是
  // detached 长耗时命令，停机中接受会在宽限到期后留孤儿子进程）。
  if (isExecutorShuttingDown()) {
    return res.status(503).json({ error: '执行器正在停机' });
  }
  if (isExecutorDraining()) {
    return res.status(503).json({ error: '执行器正在排空，拒绝接收新部署' });
  }
  const payload = req.body as DeployPayload;
  const { deploymentId, appName, gitRepo, gitBranch, gitCommit, packageUrl, version, runtime, entrypoint, runMode, env: envVars = {}, upgrade = false, runtimeVersion = null } = payload;

  if (!deploymentId) {
    return res.status(400).json({ error: 'deploymentId 为必填项' });
  }
  if (!isSafePathSegment(deploymentId)) {
    return res.status(400).json({ error: 'deploymentId 含不受支持的字符' });
  }
  if (!gitRepo && !packageUrl) {
    return res.status(400).json({ error: 'gitRepo 与 packageUrl 必须至少提供一个' });
  }
  // P0: git argument injection guard — option-like or malformed values would
  // be parsed as flags by git (e.g. --upload-pack=…) instead of ref/URL.
  if (gitRepo) {
    if (/^-/.test(gitRepo) || !/^(https?:\/\/|git@|ssh:\/\/)/i.test(gitRepo)) {
      return res.status(400).json({ error: `无效的 gitRepo URL：${gitRepo}` });
    }
    // P2-B（executor-node 审计 2026-12）：与 execute.ts 同一顺序的凭据闸。
    // 必须先于网络策略闸：后者的拒绝文案会带原始 gitRepo，若 URL 内嵌
    // `user:token@` 就会在 400 文案里原样回显（R234/R235 的实测教训）。
    // http(s) 的 userinfo 与 ssh 的 password 一律拒绝；scp-like 结构上无密码。
    const credentialError = checkGitRepoCredentials(gitRepo);
    if (credentialError) {
      return res.status(400).json({ error: credentialError });
    }
    const branch = gitBranch || 'main';
    if (
      /^-/.test(branch) ||
      /[\s^~:?*[\]\\]/.test(branch) ||
      branch.includes('..') ||
      branch.startsWith('/')
    ) {
      return res.status(400).json({ error: `无效的 gitBranch：${branch}` });
    }
    if (gitCommit && !/^[0-9a-fA-F]{7,40}$/.test(gitCommit)) {
      return res.status(400).json({ error: `无效的 gitCommit：${gitCommit}` });
    }
  }
  if (packageUrl) {
    const packageUrlError = validatePackageUrl(packageUrl);
    if (packageUrlError) {
      return res.status(400).json({ error: packageUrlError });
    }
  }

  // Work directory for this deployment (accept appId as alias for applicationId)
  const appId = payload.applicationId || payload.appId;
  if (!appId) {
    return res.status(400).json({ error: 'applicationId 为必填项' });
  }
  if (!isSafePathSegment(appId)) {
    return res.status(400).json({ error: 'applicationId 含不受支持的字符' });
  }
  // R35 / Q4：与 buildDeploymentPaths 用同一个 workDir 取值，后续 containment
  // 闸拿它当根（config.workDir 是 getter，避免请求中途被热更后根路径漂移）。
  const deployWorkDir = config.workDir;
  // let（非 const）：下方 resolveReleasePaths 可能因目标目录已存在而换用带唯一
  // 后缀的新 release 目录，catch 块与后续步骤都要用换过之后的路径。
  let paths = buildDeploymentPaths(deployWorkDir, appId, deploymentId, version);

  // P2-B（executor-node 审计 2026-12）：gitRepo 的 DNS 级 SSRF 闸——与 execute.ts
  // 路由入口同位置、同判据（`assertGitRepoNetworkPolicyResolved`：内部先跑
  // `assertGitRepoNetworkPolicy` 的同步 IP/localhost 判定，再对主机名做 DNS 解析
  // 并逐地址过契约分类）。放在应答之前 = accept 期：私网/loopback/link-local/
  // 元数据目标不会先拿 200、再在 clone 阶段才失败。可注入解析器只用于测试，
  // 生产恒为真实 DNS。
  if (gitRepo) {
    try {
      await assertGitRepoNetworkPolicyResolved(gitRepo, {}, gitRepoDnsResolver);
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }

  // Acknowledge immediately; deploy runs async
  res.json({ ok: true, deploymentId });

  setImmediate(async () => {
    // 先让路：目标 release 目录已存在（同 version+deploymentId 重复部署）时改用
    // 新目录，避免删掉 current 正在指向的活 release —— 否则失败回滚会把 current
    // 指向已删除的目录。详见 resolveReleasePaths 注释。
    paths = resolveReleasePaths(paths);
    // 5c：归一到相对 releases/ 的 releaseKey（两段/单段都成立）——回滚时
    // switchCurrentRelease 直接把它作为软链目标。
    const previousCurrentTarget = readCurrentTarget(paths.currentLink, paths.releasesDir);
    let switchedCurrent = false;
    // EN-01：本次是否**真的停掉**了旧进程，以及被停掉那一次的启动描述。
    // 只有「确实停过旧进程」才允许 catch 里回滚重启——否则会把一个本来就没在
    // 运行（或已被 stop 显式停机）的 app 重新拉起来。
    let stoppedExistingApp = false;
    let previousAppSpec: StartedAppSpec | undefined;
    // R5（task-25）：本次 provisioning 在 tmp/ 下产生的压缩包路径。必须在 try
    // **之外**声明——catch 块要用它清理（旧实现只清 extractDir，下载成功的
    // zip 永久留在 apps/<appId>/tmp 里，解压失败/abort 时尤其明显）。
    let zipPath: string | null = null;
    try {
      // R35 / Q4：写面前先做一次 realpath containment。预置的目录符号链接
      // 在这里就被拒绝，且发生在停止旧进程/建任何目录之前（catch 会按既有
      // 语义 reportStatus failed）。
      assertDeployWritePathsContained(paths, deployWorkDir, '准备临时目录');
      // Stop existing process if upgrading — wait for actual exit instead of fixed sleep
      if (upgrade && runningApps.has(deploymentId)) {
        const existing = runningApps.get(deploymentId)!;
        // 停之前先取描述：unregisterDaemon 会摘掉 daemonSpecs，而回滚重启必须
        // 用**旧** deployDir（旧 release），绝不能用本次请求的路径。
        previousAppSpec = startedAppSpecs.get(deploymentId);
        stoppedExistingApp = true;
        suppressNextRestartExitReport(deploymentId);
        // 摘除 daemon 登记：这次退出是升级刻意为之，绝不能被自动重启逻辑
        // 当成崩溃而把旧 release 的进程再拉起来（下方会用新 release 重新
        // startApp，届时重新登记）。suppressNextRestartExitReport 只压制
        // "上报终态"，不阻止重启，两者职责不同、必须都做。
        unregisterDaemon(deploymentId);
        await new Promise<void>((resolve) => {
          const gracefulTimeout = setTimeout(() => {
            logger.warn(`[deploy] Graceful stop timed out for ${deploymentId}, sending SIGKILL`);
            killProcessTree(existing, 'SIGKILL');
            resolve();
          }, 10_000);
          existing.once('exit', () => {
            clearTimeout(gracefulTimeout);
            resolve();
          });
          killProcessTree(existing, 'SIGTERM');
        });
        runningApps.delete(deploymentId);
        logger.info(`[deploy] Stopped existing process for ${deploymentId}`);
      }

      // R5（task-25）：进入 provisioning 的第一处中止检查点——停机已经开始时
      // 连目录都不该建（旧实现会留下 tmp/ 与空的 extracting 目录）。
      throwIfDeployAborted('准备临时目录');
      fs.mkdirSync(paths.releasesDir, { recursive: true });
      fs.mkdirSync(paths.tmpDir, { recursive: true });
      removePathIfExists(paths.extractDir);
      fs.mkdirSync(paths.extractDir, { recursive: true });
      // 建目录后复核：检查与 mkdir 之间被换入的链接仍会在这里收住（mkdir 对
      // 已存在的链接目标是 no-op，不会自行暴露）。
      assertDeployWritePathsContained(paths, deployWorkDir, '创建临时目录');

      if (packageUrl) {
        // Package-based deployment: download zip and extract into a temporary release dir.
        //
        // 2026-10-31：把 admin 下发的 packageUrl **同源改写**成执行器自己配置
        // 的 admin 地址（与 execute.ts:1890 同一条规则、同一个实现）。
        //
        // ## 为什么必须补（deploy 此前漏接）
        //
        // `packageUrl` 由 admin-api 用**全局单一** `API_BASE_URL` 拼出
        // （application.controller.ts: `${apiBase}/uploads/packages/...`）。
        // 一个中台同时服务两类执行器时这个值只能二选一：
        //   · 填公网域名 → 局域网执行器每次下包都要绕公网 VPS 再经 frp 隧道
        //     回来，TLS 握手 RTT 被放大到 180ms+，跨境/隧道链路上单次握手中断
        //     概率约 4.5%，「偶发下载失败」被记成部署失败；
        //   · 填内网地址 → 跨网执行器不可达。
        // 执行器自己知道「我怎么访问中台」（`ADMIN_API_URL*`，也是它心跳/回调
        // 实际在用的地址），所以下载也该走同一条路。
        //
        // 为什么 execute 修了而 deploy 没修：a505f39d 只改了 execute.ts（任务
        // 执行链）与 python 的 execute.py——**部署链路被漏在同一轮之外**。
        // 后果是「任务执行走内网、应用部署走公网」这种不一致：同一个包，任务
        // 跑起来时是内网直连，部署装的时候却要绕隧道。
        //
        // 改写规则保守（见 admin-api-url.ts 头注）：仅当 packageUrl 是 http(s)
        // 绝对 URL、路径在 `/uploads/` 下、且与本执行器 admin 基址**不同源**时
        // 才替换 scheme+host+port，路径与查询串逐字节保留；其余一律原样返回。
        // 跨网执行器（ADMIN_API_URL 本就是公网域名）改写是恒等操作，零行为变化。
        //
        // SSRF 面不变：改写目标来自本执行器自己的配置（不是 packageUrl 里攻击者
        // 可控的部分），且改写后的 URL 仍要过 validatePackageUrl 的 ssrf 闸——
        // 与 execute 侧「改写后仍过 ssrf-guard」同策。
        const effectivePackageUrl = rewritePackageUrlToAdminBase(packageUrl, config);
        if (effectivePackageUrl !== packageUrl) {
          logger.info(
            `[deploy] Package URL rewritten to local admin base: ` +
              `${redactUrl(packageUrl)} -> ${redactUrl(effectivePackageUrl)}`,
          );
        }
        logger.info(`[deploy] Downloading package from ${redactUrl(effectivePackageUrl)}`);
        // 5c：releaseKey 含 '/'（两段形态），zip 临时文件名必须平铺拍扁——
        // path.join(tmpDir, "1.0.0/<id>.zip") 是两段路径，tmp/<version>/ 目录
        // 从未创建，downloadFile 的 open 直接 ENOENT（E2E selftest 实测第三处
        // 漏改；extractDir 同款拍扁见 buildDeploymentPaths/resolveReleasePaths）。
        // R5（task-25）：赋值给**外层** zipPath（见 try 之前的声明）——catch
        // 块要靠它清掉压缩包。下载中途 abort 时文件可能只写了一半，同样要清。
        zipPath = path.join(
          paths.tmpDir,
          `${paths.releaseKey.split('/').join('-')}.zip`,
        );
        await downloadPackage(effectivePackageUrl, zipPath, 5, true, deployAbort.signal);
        logger.info(`[deploy] Extracting package for ${deploymentId}`);
        // 解压走 `safeExtractZip`（与 execute.ts 的包任务同一条路径）。
        //
        // ## 为什么不再用 Expand-Archive / unzip（生产故障复盘）
        //
        // 原实现是「`guardZipOrThrow` → `assertSafeZipEntries` → 平台分支
        // （Windows 走 `Expand-Archive`，其余走 `unzip`）」，三步。前两步的
        // **Windows 分支**都把路径经 `powershell.exe -Command '<脚本>' <arg>`
        // 传参，脚本里用 `$args[0]` 取——**这个形态根本不填充 `$args`**：
        // `-Command` 已消费掉脚本字符串，后续 token 成为脚本的独立输出而非
        // 参数（实测 `powershell -Command 'Write-Output $($args.Count)' a b`
        // 输出 `0`，`a b` 被原样打印）。于是：
        //
        //   1. `Expand-Archive -LiteralPath $args[0]` 拿到空串 →
        //      `ParameterArgumentValidationError` → 部署**必然失败**（生产实证）；
        //   2. 更严重的是 `assertSafeZipEntries` 的
        //      `ZipFile::OpenRead($args[0])` 同样拿到空串 → 抛
        //      "Empty path name is not legal."，但 PowerShell 把该异常记为
        //      **non-terminating error，退出码仍为 0** → `status !== 0` 检查
        //      不触发 → `entries` 变成空数组 → `findUnsafeZipEntries([])` 返回
        //      空 → **zip-slip 路径遍历闸门被静默跳过**。即 Windows 上这道
        //      SEC 闸门从未真正生效，且因为退出码是 0 而毫无迹象。
        //
        // 换成 `safeExtractZip` 后两个问题一起消失，且**严格更强**：
        //   - 它内部先跑 `assertZipFileSafe`（zip-guard 炸弹审查），
        //     再逐条目断言路径（zip-slip / 绝对路径 / `..` 段），
        //     再按 stored/deflate 自行解压（不把路径决策权交给外部工具）；
        //   - 额外拒绝**符号链接条目**（Expand-Archive 会照建，落盘即逃逸通道）；
        //   - 落盘前用 `realpathSync` 复查父目录仍在 destDir 内（防 TOCTOU 替换）；
        //   - 按**实际**解压字节二次卡上限（中央目录声明可以撒谎）。
        //   这也是 `zip-safety.ts` 模块头注明的存在理由，execute.ts 早已采用。
        try {
          safeExtractZip(zipPath, paths.extractDir, { removeArchive: true });
        } catch (err) {
          if (err instanceof ZipSafetyError) {
            throw new Error(`压缩包不安全或不合法：${err.message}`);
          }
          throw err;
        }
        logger.info(`[deploy] Package extracted for ${deploymentId}`);
      } else if (gitRepo) {
        // SEC: all git commands use array args via async spawn — no shell, no injection
        // S12: the branch was validated above against `gitBranch || 'main'`, but
        // the clone used the RAW gitBranch — an empty/undefined value reached git
        // as a bad `--branch` argument (empty string, or a spawn TypeError on
        // undefined). Pass `--branch` only when a branch was actually specified;
        // otherwise let git clone the remote's default HEAD (forcing 'main' would
        // break repos whose default is 'master'/other). When gitBranch IS set it
        // is exactly the value the validator checked.
        const cloneArgs = ['clone', '--depth', '1'];
        if (gitBranch) cloneArgs.push('--branch', gitBranch);
        cloneArgs.push(gitRepo, '.');
        // execute.ts 的 git checkout 路径（logPrepare）早已对 gitRepo 脱敏；
        // https 形态的 gitRepo 同样可携带 user:token@ 内嵌凭据，这里对齐同一纪律。
        logger.info(`[deploy] Cloning ${redactUrl(gitRepo)}@${gitBranch || '<default>'}`);
        const cloneR = await runCommand(
          'git', cloneArgs,
          { cwd: paths.extractDir, timeout: 120_000, signal: deployAbort.signal },
        );
        if (cloneR.status !== 0) {
          // P2-B（executor-node 审计 2026-12）：stderr 可能回显完整 URL（含
          // `user:token@`）。只打码 userinfo，host/path 保留，错误仍可诊断。
          const stderr = cloneR.stderr?.toString().trim();
          throw new Error(
            stderr ? `git clone 执行失败：${redactUrlUserInfoInText(stderr)}` : 'git clone 执行失败',
          );
        }

        if (gitCommit) {
          let coR = await runCommand('git', ['checkout', gitCommit], {
            cwd: paths.extractDir,
            timeout: 30_000,
            signal: deployAbort.signal,
          });
          if (coR.status !== 0) {
            throwIfDeployAborted('git 检出');
            // 浅克隆（--depth 1）只含分支最新提交；检出历史/回滚提交时先尝试按需单提交拉取，
            // 若远端不允许直接按 SHA fetch 再退回 --unshallow 补齐历史后重试检出。
            const fetchCommitR = await runCommand(
              'git',
              ['fetch', '--depth', '1', 'origin', gitCommit],
              { cwd: paths.extractDir, timeout: 120_000, signal: deployAbort.signal },
            );
            if (fetchCommitR.status !== 0) {
              throwIfDeployAborted('git 拉取指定提交');
              const unshallowR = await runCommand(
                'git',
                ['fetch', '--unshallow'],
                { cwd: paths.extractDir, timeout: 120_000, signal: deployAbort.signal },
              );
              if (unshallowR.status !== 0) {
                throwIfDeployAborted('git 完整拉取');
                const fetchStderr =
                  unshallowR.stderr?.toString().trim() || fetchCommitR.stderr?.toString().trim();
                logger.warn(
                  `[deploy] Failed to fetch commit ${gitCommit}: ${
                    fetchStderr ? redactUrlUserInfoInText(fetchStderr) : 'unknown error'
                  }`,
                );
              }
            }
            throwIfDeployAborted('git 检出');
            coR = await runCommand('git', ['checkout', gitCommit], {
              cwd: paths.extractDir,
              timeout: 30_000,
              signal: deployAbort.signal,
            });
          }
          if (coR.status !== 0) {
            const coStderr = coR.stderr?.toString().trim();
            throw new Error(
              coStderr ? redactUrlUserInfoInText(coStderr) : 'git checkout 执行失败',
            );
          }
        }
        // R5（task-25）：clone 刚成功、installDeps 还没 spawn 的窗口——abort 落在
        // 这里时旧实现会一路发布 release 并报 running（实测）。
        throwIfDeployAborted('git 检出');
      }

      // Install dependencies before publishing the release.
      //
      // 预热**同步**运行时解析缓存（python 的解释器池清单 + 工具链；node 的工具链）：
      // `startApp` 是同步函数、只能读缓存，若不预热，"不需要装依赖"的应用此前不会
      // 有任何探测动作，`startApp` 会在缓存为空时误判"本机没有运行时"。预热把判定
      // 提前到部署阶段——失败可归因（上报 failed），成功则 startApp 必然命中同一
      // 份结论。node 分支由缺陷 1 引入工具链解析后同样依赖这份缓存（尤其是
      // "新机器没有 node、只能复用 Electron"这条路径）。
      await prewarmRuntimeResolution(runtime, runtimeVersion);
      await installDeps(paths.extractDir, runtime, envVars, runtimeVersion);

      // R5（task-25）：**发布前最后一道闸**。这是最关键的一处——越过它就会
      // rename 成 release、切 current、启动 daemon。abort 落在此前任何位置时
      // 都必须在这里收住，否则"执行器正在退出"会变成"部署成功"。
      throwIfDeployAborted('依赖安装');

      // Write .env file for the app before publishing the release.
      if (Object.keys(envVars).length > 0) {
        // E-40: escaped/quoted k=v lines — see buildDotenvContent.
        const envContent = buildDotenvContent(envVars);
        fs.writeFileSync(path.join(paths.extractDir, '.env'), envContent, { encoding: 'utf-8', mode: 0o600 });
      }

      // R35 / Q4：release 发布是另一组写（删除旧目标 + mkdir 版本组 + rename），
      // 发布前与版本组目录建好后各复核一次，避免 provisioning 期间被换链。
      assertDeployWritePathsContained(paths, deployWorkDir, '发布 release');
      removePathIfExists(paths.finalReleaseDir);
      // 5c：finalReleaseDir 是两段路径（releases/<version>/<deploymentId>），
      // rename 的目标父目录必须先建——fs.renameSync 不会自动创建中间目录，
      // 版本组目录（releases/<version>/）缺席时直接 ENOENT（E2E selftest 实测
      // 首次部署必炸：单测 mock 了 fs/路径存在性检查，掩盖了这一层）。
      // recursive: true 对已存在目录是 no-op，旧单段布局同批兼容。
      fs.mkdirSync(path.dirname(paths.finalReleaseDir), { recursive: true });
      assertDeployWritePathsContained(paths, deployWorkDir, '发布 release');
      fs.renameSync(paths.extractDir, paths.finalReleaseDir);
      switchCurrentRelease(paths.currentLink, paths.finalReleaseDir);
      switchedCurrent = true;
      logger.info(`[deploy] Current release for ${appName} now points to ${paths.releaseKey}`);

      // 用户报障（执行器「应用显示」看不出是哪个应用）：此前执行器只把
      // appName 用于日志，从不落盘——桌面端只能拿到 appId（UUID），列表里
      // 全是不可读的 ID。这里在 **appRoot**（跨 release 稳定的位置）落一份
      // app.json 元数据，供本地 UI 展示真实应用名/运行时/仓库。
      // best-effort：写失败只 WARN，绝不影响部署主链（对齐 .env 写入姿态）。
      try {
        fs.writeFileSync(
          path.join(paths.appRoot, 'app.json'),
          JSON.stringify(
            {
              appId,
              appName,
              runtime,
              gitRepo: gitRepo ?? null,
              gitBranch: gitBranch ?? null,
              gitCommit: gitCommit ?? null,
              // 用户报障（「明明有日志，应用 tab 却显示没日志」）：app.log 只有
              // startApp 才会创建，而 startApp 仅对 daemon/once 调用（下方
              // runMode 分支）——scheduled 模式**只部署不启动**，因此没有
              // app.log 是**正常**的，不是故障。桌面端必须能区分这两种情形：
              //   scheduled + 无 app.log → 正常（本就不常驻）
              //   daemon    + 无 app.log → 异常（启动失败/从未成功拉起）
              // 不落盘 runMode 的话，UI 只能对两种情况都说"可能没常驻运行"，
              // 真正失败的 daemon 就被这句模糊话术掩盖了。
              runMode,
              // 最近一次部署（含非 current 的历史 release 也能对上版本）。
              lastVersion: version ?? null,
              lastDeploymentId: deploymentId,
              lastDeployedAt: new Date().toISOString(),
            },
            null,
            2,
          ),
          { encoding: 'utf-8', mode: 0o600 },
        );
      } catch (metaErr: any) {
        logger.warn(
          `[deploy] Failed to write app.json for ${appId}: ${metaErr?.message ?? metaErr}`,
        );
      }

      // E-12: 发布成功后回收旧 releases 历史（保留 current + 最近 N 个），
      // 避免磁盘随每次升级无界增长。best-effort，失败不影响本次发布。
      const pruned = pruneOldReleases(paths.releasesDir, paths.currentLink);
      if (pruned.length > 0) {
        logger.info(`[deploy] retention: pruned ${pruned.length} old release(s) for ${appName}`);
      }

      // R3-B（部署模型评审 §4.3）：current/retained 事实已变——失效心跳清单
      // 缓存，下一次心跳即上报新版本（不受扫描 TTL 拖延）。只清缓存，不影响
      // 部署主链（对齐上方 app.json 的 best-effort 姿态）。
      invalidateDeployedAppsCache();

      // R5（task-25）：**这里刻意不再加检查点**。从上面的 `throwIfDeployAborted
      // ('依赖安装')` 到 `startApp` 之间全是同步代码（.env 写、mkdir、rename、
      // switchCurrentRelease、spawn），JS 单线程下 abort 无法在同步段里插进来——
      // 一旦越过那道闸，本次部署就是**原子完成**的：要么整体发布并启动，要么
      // 整体失败回滚。若在这里再加一道检查，反而会制造"release 已切、进程没起、
      // 却报 failed"的不一致状态。

      // Start app if runMode is daemon or once
      // Pick a sensible default entrypoint based on runtime when none was specified
      const defaultEntry = (runtime === 'python') ? 'main.py'
        : (runtime === 'node' || runtime === 'nodejs') ? 'index.js'
        : 'main.sh';
      const entry = entrypoint || defaultEntry;
      if (runMode === 'daemon' || runMode === 'once') {
        // R6（task-27）：startApp 内部有 spawn 前的停机闸（deploy-app-launch.ts）。
        // 它抛出的错误走本 catch：回滚 current + 上报 failed（文案含「正在停机」
        // ⇒ 分类器命中 executor_restart），不会留下「已发布但进程没起」的静默态。
        startApp(deploymentId, paths.appRoot, paths.finalReleaseDir, runtime, entry, runMode, envVars, runtimeVersion);
      } else {
        // scheduled mode: just deploy, tasks are triggered via normal task dispatch
        await reportStatus(deploymentId, 'running', undefined, '已按定时（scheduled）模式完成部署');
      }
    } catch (err: any) {
      if (switchedCurrent) {
        restoreCurrentRelease(paths.currentLink, previousCurrentTarget);
      }
      // R5（task-25）：清理必须是**不抛**的，且要覆盖压缩包（旧实现只清
      // extractDir ⇒ 下载成功的 zip 永久留在 tmp/）。清理抛错会把原始失败原因
      // 替换掉、让 reportStatus 永不执行、并冒泡成 unhandledRejection 触发
      // main.ts 的 fatalShutdown（一次部署失败 → 整个执行器退出）。
      cleanupDeployTmpArtifacts(paths, zipPath);
      // EN-01：**软链回滚不等于回滚**。上方升级路径已经把旧进程停掉、daemon
      // 登记也摘了；只把 current 指回旧 release 会留下「文件完好 + 进程已死」
      // 的停服状态，客户只能人工重新部署。用停之前记下的旧描述（旧 deployDir）
      // 把旧版本重新拉起来，并把结果并进 statusMessage（绝不静默）。
      const rollbackNote = restartPreviousAppAfterRollback(
        deploymentId,
        stoppedExistingApp,
        previousAppSpec,
      );
      // R5：abort 时把「执行器正在停机」**叠加**在原始原因上（不替换）——
      // 只有 AbortError 的 "The operation was aborted" 无法归因。
      const failureReason = describeDeployFailure(err, deployAbort.signal.aborted);
      logger.error(`[deploy] Deployment ${deploymentId} failed: ${failureReason}${rollbackNote}`);
      await reportStatus(
        deploymentId,
        'failed',
        undefined,
        truncateStatusMessage(`${failureReason}${rollbackNote}`),
      );
    }
  });
});

/**
 * NETOPT-8③: /app-stop 的核心逻辑抽出（/app-uninstall 复用同一停机语义）。
 * 杀整个进程树（daemon 是 detached 组长，杀父进程会孤儿化其子进程），SIGTERM
 * 不退 10s 后升级 SIGKILL。返回是否确有 daemon 被停。
 */
function stopRunningApp(deploymentId: string): boolean {
  // 先摘除 daemon 登记：这是"停机意图"的唯一表达点——若不摘，exit 处理器会
  // 把这次刻意停机当成崩溃并自动重启，stop/uninstall 直接失效。
  unregisterDaemon(deploymentId);
  const child = runningApps.get(deploymentId);
  if (!child) return false;
  killProcessTree(child, 'SIGTERM');
  // Escalate to SIGKILL when the process ignores SIGTERM (mirroring the
  // upgrade path) — otherwise daemons keep running unmanaged.
  const killTimer = setTimeout(() => {
    killProcessTree(child, 'SIGKILL');
  }, 10_000);
  child.once('exit', () => clearTimeout(killTimer));
  runningApps.delete(deploymentId);
  runningAppRoots.delete(deploymentId);
  logger.info(`[deploy] Stopped app ${deploymentId}`);
  return true;
}

/** Start a deployed app (Round2 B-BACKEND). 与 app-stop 同挂 /api + verifyToken。 */
deployRouter.post('/app-start', (req: Request, res: Response) => {
  const result = startDeployedApp(req.body?.deploymentId);
  if (!result.ok) {
    return res.status(result.status).json(appStartErrorBody(result));
  }
  return res.json(result);
});

/** Stop a running app */
deployRouter.post('/app-stop', (req: Request, res: Response) => {
  const { deploymentId } = req.body;
  stopRunningApp(deploymentId);
  res.json({ ok: true });
});

/**
 * NETOPT-8③: Uninstall an application — stop every daemon recorded under
 * apps/<appId> (reusing the /app-stop kill semantics) and then remove the
 * app directory. Idempotent: a missing directory is still success (the admin
 * side is best-effort; old executors 404 on this route and are ignored).
 *
 * Path safety mirrors the deploy route's appId guard: a strict segment
 * whitelist (isSafePathSegment — no separators, no traversal, no absolute
 * forms) PLUS a resolved-containment check inside the apps root as defense
 * in depth: the rm -rf target must stay inside <workDir>/apps even if the
 * whitelist ever loosens.
 */
deployRouter.post('/app-uninstall', (req: Request, res: Response) => {
  const appId = req.body?.appId ?? req.body?.applicationId;
  if (!appId) {
    return res.status(400).json({ error: 'appId 为必填项' });
  }
  if (typeof appId !== 'string' || !isSafePathSegment(appId)) {
    return res.status(400).json({ error: 'appId 含不受支持的字符' });
  }
  const appsRoot = path.resolve(config.workDir, 'apps');
  const appRoot = path.resolve(appsRoot, appId);
  if (appRoot !== appsRoot && !appRoot.startsWith(appsRoot + path.sep)) {
    return res.status(400).json({ error: 'appId 解析后落在 apps 根目录之外' });
  }

  // 先停 daemon：本应用名下（appRoot 在目标 apps/<appId> 内）的全部进程，
  // rm -rf 不会杀死已启动进程（POSIX unlink 后 inode 存活），必须显式停。
  //
  // 两个登记表都要扫：runningAppRoots 只覆盖"当前活着"的进程，而正在退避等待
  // 重启的 daemon 已从 runningApps/runningAppRoots 摘除、只剩 daemonSpecs 里的
  // 登记——只扫前者会让它在 rm -rf 之后被定时器重新拉起，指向已删除的目录。
  const stopped: string[] = [];
  const targets = new Set<string>();
  for (const [deploymentId, root] of runningAppRoots) {
    const resolvedRoot = path.resolve(root);
    if (resolvedRoot === appRoot || resolvedRoot.startsWith(appRoot + path.sep)) {
      targets.add(deploymentId);
    }
  }
  for (const [deploymentId, spec] of daemonSpecs) {
    const resolvedRoot = path.resolve(spec.appRoot);
    if (resolvedRoot === appRoot || resolvedRoot.startsWith(appRoot + path.sep)) {
      targets.add(deploymentId);
    }
  }
  for (const deploymentId of targets) {
    stopRunningApp(deploymentId);
    stopped.push(deploymentId);
  }

  let removed = false;
  let error: string | undefined;
  try {
    if (fs.existsSync(appRoot)) {
      fs.rmSync(appRoot, { recursive: true, force: true });
      removed = true;
    }
  } catch (err: any) {
    error = err?.message ?? String(err);
    logger.warn(`[deploy] Failed to remove app dir ${appRoot}: ${error}`);
  }
  logger.info(
    `[deploy] Uninstalled app ${appId} (stopped ${stopped.length} daemon(s), removed=${removed})`,
  );
  return res.json({ ok: true, appId, stopped, removed, ...(error ? { error } : {}) });
});

/** List running apps */
deployRouter.get('/app-status', (_req: Request, res: Response) => {
  const status: Record<string, { pid: number | undefined; running: boolean }> = {};
  for (const [id, child] of runningApps) {
    status[id] = { pid: child.pid, running: !child.killed };
  }
  res.json(status);
});

// startApp 一并导出供测试直接驱动（deploy-restart.spec.ts 需要"以 daemon 模式
// 启动后触发退出"这条链路；走 HTTP 路由会绕进 mock 过的 fs/child_process 分支，
// 反而测不到重启决策本身）。
//
// switchCurrentRelease / restoreCurrentRelease 同样导出：它们是 Windows EPERM
// 缺陷的**修复点本身**。仅测试"裸 rename 会抛 EPERM"只能证明平台语义，无法证明
// 本函数处理了它——实测把 EPERM 从 catch 条件里删掉，只测平台语义的用例全绿
// （变异存活）。导出后可直接断言"junction 覆盖场景下本函数不抛且 current 指向
// 新 release"，让该缺陷真正被回归测试覆盖。
export {
  runningApps,
  runningAppRoots,
  daemonSpecs,
  startedAppSpecs,
  startApp,
  switchCurrentRelease,
  restoreCurrentRelease,
};
