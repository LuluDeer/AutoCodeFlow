// Load .env file before anything else so process.env is populated
import * as dotenv from 'dotenv';
import { shouldLoadEnvFile } from './config/env-file';
import * as path from 'path';
// R23（2026-11-05）：与 admin-api 的 R04 同语义 —— 自检（`SELFTEST_SKIP_ENV_FILE=1`）不读 `.env`，
// 否则开发机仓库根的 `.env` 会把夹具没显式给的键注进来，把判据绑到本机环境。
// 未设置 ⇒ 行为与引入开关前**逐字节一致**（生产 / compose / CI 都不受影响）。
if (shouldLoadEnvFile()) {
  dotenv.config({ path: path.resolve(__dirname, '..', '.env') });
}

// Polyfill globalThis.crypto for Node.js < 19 (defensive: task scripts and
// third-party dependencies may use the Web Crypto global; executor code
// itself uses node:crypto randomUUID directly)
if (!globalThis.crypto) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- crypto polyfill, CJS require needed
  const nodeCrypto = require('crypto');
  (globalThis as any).crypto = nodeCrypto.webcrypto ?? nodeCrypto;
}

import express from 'express';
import { config, EXECUTOR_VERSION, PROTOCOL_VERSION, JSON_BODY_LIMIT } from './config';
import { logger } from './logger';
import {
  executorStartedAt,
  executorStartupId,
  getRunningCount,
  startHeartbeat,
  registerInterpretersProvider,
  waitForRunningCountZero,
  ReportedInterpreter,
} from './scheduler';
import { interpretersForReport, resolveUvBin, hardenPoolPermissions } from './interpreters';
import {
  detectRuntimesOnHost,
  reportedExecutorType,
  type ReportedRuntime,
} from './runtime-detection';
import { startCallbackThread, stopCallbackThread } from './callback';
import {
  startLogCleanup,
  stopLogCleanup,
  startWorkDirCleanup,
  stopWorkDirCleanup,
  flushLogsWithTimeout,
} from './file-logger';
import { checkAdminApiConnectivity, initAdminClients, post, postWithStaticToken } from './admin-client';
import { adoptExecutorTokenHash, unwrapAdminResponseData } from './admin-envelope';
import { persistExecutorInstanceId } from './executor-instance-id';
import { executorCapabilities, registerRuntimeProvider } from './capabilities';
import { recordRegistration } from './heartbeat-state';
// ARCH-36（ADR-017 阶段 2）：稳定设备指纹（register/heartbeat 同源，memo 一次）。
import { getDeviceFingerprint } from './device-identity';
import { setExecutorShuttingDown, isExecutorShuttingDown } from './shutdown-state';
// W37-3：领取账本的启动期恢复（见下方 listen 之前的调用点与模块头）。
import { reconcileClaimsOnStartup } from './claim-ledger';
import { taskWorkerManager } from './task-worker';
import { startPullLoop, stopPullLoop } from './pull';
import { killRunningTaskProcesses, abortAllLiveExecutions } from './routes/execute';
import { abortDeployInFlight, runningApps } from './routes/deploy';
import { healthRouter } from './routes/health';
import { metricsRouter, diagnosticsRouter } from './routes/diagnostics-metrics';
import { maintenanceOpsRouter } from './routes/maintenance-ops';
import { egressSandboxProbeRouter } from './routes/egress-sandbox-probe';
import { runtimeTelemetryRouter } from './routes/runtime-telemetry';
import { executeRouter } from './routes/execute';
import { configRouter } from './routes/config';
import { logsRouter } from './routes/logs';
import { oplogRouter } from './routes/oplog';
import { deployRouter } from './routes/deploy';
import { updatePackageRouter } from './routes/update-package';
import { verifyToken, setOnTokenAcquired, matchesExecutorCredential } from './middleware/auth';

const app = express();
// A-6（P2）：默认 100KB 会把超长 glueSource 的派发在 node 执行器上必然 413
// （python 无此限）——对齐放宽到 2MB（常量与语义见 config.ts JSON_BODY_LIMIT）。
app.use(express.json({ limit: JSON_BODY_LIMIT }));

app.use('/', healthRouter);
app.use('/', metricsRouter);
app.use('/api', verifyToken, executeRouter);
app.use('/api', verifyToken, logsRouter);
app.use('/api', verifyToken, oplogRouter);
app.use('/api', verifyToken, deployRouter);
app.use('/api', verifyToken, updatePackageRouter);
app.use('/api', configRouter);
app.use('/api', diagnosticsRouter);
app.use('/api', maintenanceOpsRouter);
app.use('/api', egressSandboxProbeRouter);
app.use('/api', runtimeTelemetryRouter);

/**
 * POST /api/shutdown —— 仅本机可达的优雅关停端点（executor-desktop 的
 * ExecutorProcess.stop 调用）。
 *
 * 为什么需要：桌面客户端的子进程经 ELECTRON_RUN_AS_NODE 启动，Windows 下收不到
 * 可用的 SIGTERM（proc.kill 等价 TerminateProcess，taskkill /T /F 更是直接整树
 * 强杀）——本文件的 gracefulShutdown（停止 pull → 30s 排空任务 → 停回调线程
 * 排空内存态回调 → flushLogs → notifyOffline）在此之前在 Windows 停机时**从不
 * 运行**，内存态回调队列里的任务终态随之丢失，中台任务永久卡 running。
 *
 * 鉴权：与 /api/* 同源凭据（共享令牌 / 当前动态令牌，constant-time 比较）；
 * 未配置任何凭据时 fail-closed——本机其他进程不能随意关停执行器。
 * 刻意不走 verifyToken：后者会先做 token 刷新（依赖 admin 可达），关停恰恰
 * 常发生于中台链路异常时，见 matchesExecutorCredential 注释。
 *
 * 响应 202 = 已受理；随后延迟 50ms 再进入 gracefulShutdown，让应答先完整落盘
 * （server.close() 会拒绝新连接，不能在同一 tick 内 tear down）。重入安全由
 * gracefulShutdown 的 isExecutorShuttingDown 门禁保证（与 SIGTERM/SIGINT/
 * SIGBREAK 并发到达时只跑一次）。
 */
app.post('/api/shutdown', (req, res) => {
  const header = req.headers.authorization || '';
  const parts = header.split(' ');
  const bearer =
    parts.length === 2 && parts[0].toLowerCase() === 'bearer' ? parts[1] : null;
  if (!matchesExecutorCredential(bearer)) {
    res.status(401).json({ error: '执行器令牌无效或缺失' });
    return;
  }
  logger.info(
    'Authorized HTTP shutdown request received — initiating graceful shutdown',
  );
  res.status(202).json({ ok: true, message: '已开始优雅停机' });
  setTimeout(() => {
    void gracefulShutdown('HTTP_SHUTDOWN');
  }, 50).unref();
});

/**
 * 探测并上报本机运行能力（shell/node/python）。
 *
 * 原实现内联在这里用 `spawnSync('which', ...)` 判定 python，但 **Windows 上
 * 没有 `which`**（实测 ENOENT，`status === null`），于是 Windows 客户端恒定
 * 上报 `['shell','node']`——哪怕机器上装了 Python。而 admin 侧派发**只按
 * capabilities 过滤**，任务 runtime 缺省又是 `python`，结果新设备会被所有
 * 默认任务过滤掉。现改为实跑探测，并把"自带 uv 可用"也算作 Python 能力，
 * 判定逻辑见 `runtime-detection.ts`（纯函数，已有单测覆盖）。
 *
 * 探测失败一律降级（绝不让注册失败）：能力少报只会让任务不派过来，
 * 而抛异常会让整台执行器注册不上，后者严重得多。
 */
async function detectAvailableRuntimes(): Promise<ReportedRuntime[]> {
  let hasUv = false;
  try {
    const uv = await resolveUvBin();
    hasUv = uv.path !== null;
    if (uv.source === 'missing') {
      logger.warn(
        'no uv available (UV_BIN / PATH / bundled all absent) — python tasks ' +
          'declaring runtimeVersion will not be runnable on this executor',
      );
    }
  } catch (err: any) {
    logger.warn(`uv resolution failed during runtime detection: ${err?.message ?? err}`);
  }
  try {
    return await detectRuntimesOnHost({ hasUv });
  } catch (err: any) {
    // 探测整体失败时只如实上报 `shell`（系统 cmd/bash 必然存在），**不再**
    // 顺手带上 `node`。
    //
    // 为什么这是必须的（历史教训）：旧实现在这里返回 `['shell','node']`，依据是
    // "本进程就跑在 Node 里，node 是自证的"。该推理在桌面端**不成立**——那里
    // executor-node 由 Electron 以 `ELECTRON_RUN_AS_NODE=1` 启动，而任务执行要
    // 另起一个可执行的 node；"我跑在 node 里"推不出"我能给任务 spawn 一个 node"。
    // 一旦这个兜底被走到，就会把一个**未经核实**的 node 能力报给中台，而中台
    // 只信 capabilities → 持续派发 node 任务到一台可能跑不了它们的机器。这正是
    // 本模块这轮改造要消灭的那类"静默虚报"，所以兜底也必须 fail-closed。
    //
    // `detectRuntimesOnHost` 契约上不抛（probeToolchain 内部已收敛），故本分支
    // 目前不可达；但"不可达"正是最容易被后续重构破坏的地方（本仓库已多次吃过
    // 这个亏），故仍然如实收敛。
    //
    // 已知展示层残留：`type` 枚举只有 node|python|universal，没有"仅 shell"档，
    // 故后台会把一台 shell-only 执行器显示成「Node.js」。`type` 只影响展示、
    // 不参与派发（派发只看 capabilities），此处优先保证**派发依据**的诚实。
    logger.warn(
      `runtime detection failed, degrading to shell-only capabilities ` +
        `(node capability NOT reported: unverified — the admin must not dispatch ` +
        `node tasks to a machine we could not verify): ${err?.message ?? err}`,
    );
    return ['shell'];
  }
}

// N41: register 失败不再永久依赖进程重启恢复。token 链恢复（fetchToken 成功，
// 经 setOnTokenAcquired 钩子）后触发一次带富元数据的重注册——admin 侧对同
// (address, startupId) 的 register 幂等（不轮换 token、按白名单更新元数据），
// 所以这次补注册只会修复 /token side effect 重建行时丢失的
// type/capabilities/maxConcurrent/version，不会引发旋转风暴。
let registerSucceeded = false;
let reRegisterInFlight = false;

/**
 * FR-13/FR-14：解释器缓存池清单快照（注册与心跳共用的数据源）。
 *
 * 与 python 侧 `get_interpreters_snapshot()` 同语义：懒探测 + 复用探测缓存，
 * 绝不每次调用都 spawn uv（NFR-10）。`interpretersForReport` 内部已把探测
 * 失败收敛为 `[]` 并 warn（AC-14b：上报失败绝不阻断注册/启动）。
 */
function getInterpretersSnapshot(): Promise<ReportedInterpreter[]> {
  return interpretersForReport();
}

async function registerExecutor(): Promise<boolean> {
  const runtimes = await detectAvailableRuntimes();
  // 心跳与注册共用同一份探测结果；后续 /config/reload 不改运行时能力。
  registerRuntimeProvider(() => runtimes);
  try {
    const resp = await postWithStaticToken('/api/executors/register', {
      appName: config.appName,
      groupName: config.groupName || undefined,
      address: config.executorAddressPublic || config.executorAddress,
      // 桌面客户端兼具 shell/node/python 执行面 → 自报 universal（此前硬编码
      // 'node'，后台把通用执行器显示成 node-only）。注意：type 只影响展示，
      // **派发只看 capabilities**，故两者由同一份 runtimes 同源推导。
      type: reportedExecutorType(runtimes),
      // EXE-VER-1: 版本上报单源 EXECUTOR_VERSION（心跳同源）；
      // 中心端 EXECUTOR_MIN_VERSION 门禁按此判定，低于下限 403。
      version: EXECUTOR_VERSION,
      // PROTOCOL-VER（B-3/U-2）：协议版本上报——中台据此做兼容性分支，
      // 与实现版本门禁解耦（见 config.ts PROTOCOL_VERSION 注释）。
      protocolVersion: PROTOCOL_VERSION,
      // ARCH-32: 派发模式自报（pull = NAT 内零入站，经长轮询取件）
      dispatchMode: config.pullMode ? 'pull' : 'push',
      // Legacy runtime tokens + 结构化 capability keys（control:*/telemetry:*）。
      // runtime tokens 必须保留：admin findFleetCandidates 按 task.runtime
      // 在 capabilities 列里精确匹配（去掉会让对应任务永远派不到本机）。
      capabilities: executorCapabilities(config.taskSandbox),
      // Structured capability fields
      runtime: runtimes,
      // 并发上限规范键名 `maxConcurrentTasks`（与心跳 scheduler.ts、executor-python
      // 注册载荷一致）；legacy 别名 `maxConcurrent` 仅存量兼容，中台按
      // `maxConcurrentTasks ?? maxConcurrent` 采纳。契约见 protocol.json schemas.RegisterPayload。
      maxConcurrentTasks: config.maxConcurrentTasks,
      restartedAt: executorStartedAt,
      startupId: executorStartupId,
      // ARCH-36（ADR-017 阶段 2）：稳定设备指纹（sha256(deviceId:installSalt)）。
      // 采集失败/不可用 → null，字段按 undefined 送出（admin 列保持 NULL =
      // 未上报，行为与引入前一致）；绝不因采集失败阻断注册。
      deviceFingerprint: getDeviceFingerprint() ?? undefined,
      // FR-13/AC-13a（python_task_upload_and_multiversion, CONTRACT.md §2.3）：
      // 解释器缓存池清单随注册上报。**始终发送该字段**（哪怕为 []）——见
      // scheduler.ts 的字段缺省语义说明。探测有界（≤5s）+ 容错（失败退化 []，
      // AC-14b：绝不阻断注册/启动），且走 TTL 缓存，重注册不会重复 spawn uv。
      interpreters: await getInterpretersSnapshot(),
    });
    // N26 (round-8): adopt the per-executor tokenHash returned at register
    // time. It becomes the HMAC source secret for per-execution callback
    // tokens (execution-callback-token.ts resolveCallbackSecret), so
    // per-node `--secret` deployments verify on the admin side against the
    // exact value stored there. The response may or may not be wrapped by
    // the admin ResponseInterceptor ({code,message,data}) — unwrapAdminResponseData
    // reads both shapes (R9: shared with middleware/auth.ts fetchToken).
    adoptExecutorTokenHash(resp?.data);
    // 工单 11（ADR-017 决策 §3 补全）：把注册响应里的**行 id** 持久化下来。
    // 执行器从此知道自己对应哪一行——中台在「同址多行 + 无指纹」的歧义态下
    // 可以按「该行的 per-executor 令牌 + 自报 id」定位，而不是 fail-closed
    // 把合法机器拒成 404（生产实证 2026-10-22 §4.6）。best-effort：写失败只
    // 退回指纹/地址定位，绝不阻断注册。
    persistExecutorInstanceId(unwrapAdminResponseData(resp?.data)?.id);
    registerSucceeded = true;
    // F-2: 结构化注册判定（desktop /health/admin-status 据此显示「在线」，
    // 不再依赖 'Registered to admin-api' 日志文案匹配）。
    recordRegistration(true);
    logger.info(`Registered to admin-api (runtimes: ${runtimes.join(', ')}, maxConcurrent: ${config.maxConcurrentTasks})`);
    return true;
  } catch (err: any) {
    registerSucceeded = false;
    recordRegistration(false);
    // EXE-VER-1: 门禁 403 时把服务端报文（含 minVersion 与升级指引）透传到
    // 执行器日志——只看 axios 的 "status code 403" 无法定位版本问题。
    const serverMessage =
      err?.response?.data?.message ?? err?.response?.data?.error;
    logger.warn(
      `Register failed (will re-register with rich metadata on next token acquisition): ${
        serverMessage ? `${err.message} — ${serverMessage}` : err.message
      }`,
    );
    return false;
  }
}

/** N41: token 恢复后的补注册——已注册短路 + in-flight 去重，防重复风暴。 */
function maybeReRegister(): void {
  if (registerSucceeded || reRegisterInFlight) return;
  reRegisterInFlight = true;
  void registerExecutor().finally(() => {
    reRegisterInFlight = false;
  });
}

async function notifyOffline(): Promise<void> {
  try {
    await post('/api/executors/offline', {
      address: config.executorAddressPublic || config.executorAddress,
      // ADR-017 阶段 3：带上指纹，服务端据此**只下线自己那一行**（pull 同地址
      // 多行并存时按地址无界下线会把别人也置离线）。采集失败 → undefined，
      // 服务端 legacy 路径，行为与引入前一致。
      deviceFingerprint: getDeviceFingerprint() ?? undefined,
    });
    logger.info('Sent offline notification to admin-api');
  } catch (err: any) {
    logger.warn(`Failed to send offline notification: ${err.message}`);
  }
}

// Graceful shutdown
let heartbeatInterval: NodeJS.Timeout | null = null;
let server: ReturnType<typeof app.listen> | null = null;

export const SHUTDOWN_GRACE_MS = 30_000;
export const SHUTDOWN_HARD_EXIT_SLACK_MS = 15_000;

export interface ShutdownCoordinatorDeps {
  graceMs?: number;
  hardExitSlackMs?: number;
  isShuttingDown: () => boolean;
  setShuttingDown: (shuttingDown: boolean) => void;
  runDrain: (signal: string, graceMs: number) => Promise<void>;
  exit: (code: number) => void;
  onLogError?: (message: string) => void;
}

/**
 * Shared shutdown coordinator used by SIGTERM/SIGINT/SIGBREAK, HTTP `/api/shutdown`,
 * and `fatalShutdown` (unhandledRejection / uncaughtException).
 *
 * Re-entrancy invariant (P1 fix):
 *  - A single `shutdownPromise` serializes drain execution across all triggers.
 *  - `pendingExitCode` monotonically escalates via `Math.max(pendingExitCode, exitCode)`
 *    so a fatal error arriving mid-SIGTERM drain escalates the final exit code to 1
 *    while STILL awaiting the in-flight drain instead of calling `process.exit(1)`
 *    prematurely.
 *  - An outer hard-exit watchdog (`graceMs + 15_000`) guards EVERY shutdown path
 *    (not only fatal errors) so a stalled drain can never hang the process forever.
 */
export function createShutdownCoordinator(deps: ShutdownCoordinatorDeps) {
  const graceMs = deps.graceMs ?? SHUTDOWN_GRACE_MS;
  const hardExitSlackMs = deps.hardExitSlackMs ?? SHUTDOWN_HARD_EXIT_SLACK_MS;
  let shutdownPromise: Promise<void> | null = null;
  let pendingExitCode = 0;

  async function gracefulShutdown(signal: string, exitCode = 0): Promise<void> {
    pendingExitCode = Math.max(pendingExitCode, exitCode);
    if (shutdownPromise) {
      return shutdownPromise;
    }
    if (deps.isShuttingDown()) {
      return;
    }
    deps.setShuttingDown(true);

    let done = false;
    const hardExitMs = graceMs + hardExitSlackMs;
    const hardExit = setTimeout(() => {
      if (!done) {
        deps.onLogError?.(
          `Graceful shutdown stalled after ${hardExitMs}ms (${signal}) — hard exiting with code ${pendingExitCode}`,
        );
        deps.exit(pendingExitCode);
      }
    }, hardExitMs);
    hardExit.unref?.();

    shutdownPromise = (async () => {
      try {
        await deps.runDrain(signal, graceMs);
      } catch (err) {
        pendingExitCode = Math.max(pendingExitCode, 1);
        deps.onLogError?.(
          `Error during graceful shutdown (${signal}): ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        done = true;
        clearTimeout(hardExit);
        deps.exit(pendingExitCode);
      }
    })();

    return shutdownPromise;
  }

  function fatalShutdown(reason: string): Promise<void> {
    deps.onLogError?.(`FATAL (unhandled): ${reason} — graceful shutdown with exit(1)`);
    return gracefulShutdown(reason, 1).catch(() => undefined);
  }

  return {
    gracefulShutdown,
    fatalShutdown,
    getPendingExitCode: () => pendingExitCode,
  };
}

async function performGracefulDrain(signal: string, graceMs: number): Promise<void> {
  logger.info(`Received ${signal}, initiating graceful shutdown...`);

  // E-07: 优雅停机第一步停止 pull 取件循环——drain/关机阶段不再领取新任务
  // （与 python main.py 取消 _pull_task 对等）。pull 循环每秒一次，若不停机会
  // 与后续停机步骤竞争领取任务。
  stopPullLoop();

  // NETOPT-E P2-2: 中止全部 in-flight 部署 provisioning（git clone/npm/pip/
  // unzip/download——detached 长耗时命令，不中止会在执行器退出后成孤儿，Windows
  // 下持锁让新实例同 app 部署 EBUSY）。已启动的 daemon（runningApps）不受影响：
  // 应用进程生命周期独立于执行器，停机日志下方提示存活数量。
  abortDeployInFlight();

  // Stop heartbeat
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }

  // Stop accepting new requests before task shutdown can enqueue final callbacks
  server?.close();
  // NETOPT-9-1: server.close() only refuses NEW connections — keep-alive
  // connections established before the drain window keep serving requests
  // (push dispatch would still claim tasks during the 30s grace). closeIdle
  // Connections() tears down the idle half of those so an in-flight /execute
  // on a live connection hits the acceptExecution 503 guard instead of being
  // accepted and SIGKILLed at grace expiry.
  server?.closeIdleConnections?.();

  // Stop log cleanup thread + buffered log writer
  stopLogCleanup();
  stopWorkDirCleanup();

  // Stop all task workers
  taskWorkerManager.stopAll();

  // Wait for running tasks (max graceMs, default 30 seconds)
  const startTime = Date.now();
  while (getRunningCount() > 0) {
    if (Date.now() - startTime > graceMs) {
      // Grace expired: kill the detached task process groups, otherwise they
      // outlive the executor as unmanaged orphans (callbacks from tasks killed below may not be reported; queued callbacks are drained normally).
      // NETOPT-C P3: 先 abort 全部活跃执行——prepare 阶段的 runCommand 子进程
      // （git clone/npm/uv，detached 不登记）由 abort signal 树杀，检查点随
      // 即静默退出释放槽位；killRunningTaskProcesses 只管 runProcess 登记的
      // 任务进程组。两者缺一都会让槽位卡到进程退出。
      const aborted = abortAllLiveExecutions();
      const killed = killRunningTaskProcesses();
      logger.warn(
        `Grace period expired, ${getRunningCount()} task(s) still running, forcing shutdown` +
          (aborted > 0 ? ` — aborted ${aborted} prepare/active execution(s)` : '') +
          (killed > 0 ? ` — killed ${killed} task process group(s)` : ''),
      );
      // NETOPT-9-7: give the killed tasks' close → runTask catch → pushCallback
      // chain a bounded window to enqueue their terminal callbacks before the
      // callback thread's final "queue empty → break" check (parity with
      // executor-python's await_background_tasks_after_kill, QA8). Without
      // this, killed tasks' callbacks race the thread shutdown and are lost
      // with the process.
      await waitForRunningCountZero(5_000, 100);
      break;
    }
    logger.info(`Waiting for ${getRunningCount()} task(s) to complete...`);
    await new Promise(resolve => setTimeout(resolve, 2000));
  }

  // Drain callbacks produced by stopped and completed workers before exiting
  await stopCallbackThread();

  // Flush any buffered task logs to disk before exiting.
  // 第十一轮④：flushLogs 已改为「轮次/时间预算」有界版；停机路径改用
  // flushLogsWithTimeout（内部不设轮次上限地尽力排空 + 总超时兜底）——病态
  // 磁盘/持续生产者不能把 SIGTERM 永久拖住；超时已由 helper warn。
  try {
    await flushLogsWithTimeout(config.logFlushShutdownTimeoutMs);
  } catch (_) { /* best effort — we are shutting down */ }

  // Send offline notification
  await notifyOffline();

  // NETOPT-E P2-2: 提示存活 daemon（不随执行器停机——独立生命周期）。
  logger.info(
    `Executor shutdown complete` +
      (runningApps.size > 0 ? ` (${runningApps.size} app daemon(s) left running)` : ''),
  );
}

const shutdownCoordinator = createShutdownCoordinator({
  graceMs: SHUTDOWN_GRACE_MS,
  hardExitSlackMs: SHUTDOWN_HARD_EXIT_SLACK_MS,
  isShuttingDown: isExecutorShuttingDown,
  setShuttingDown: setExecutorShuttingDown,
  runDrain: performGracefulDrain,
  exit: (code) => process.exit(code),
  onLogError: (msg) => logger.error(msg),
});

function gracefulShutdown(signal: string, exitCode = 0): Promise<void> {
  return shutdownCoordinator.gracefulShutdown(signal, exitCode);
}

function fatalShutdown(reason: string): void {
  void shutdownCoordinator.fatalShutdown(reason);
}

// Register signal handlers
process.on('SIGTERM', () => { void gracefulShutdown('SIGTERM'); });
process.on('SIGINT', () => { void gracefulShutdown('SIGINT'); });
// R-08 (windows-findings 2.9): Node maps the Windows CTRL_BREAK_EVENT console
// signal to SIGBREAK. Without this handler, Ctrl+Break (the only signal a
// detached/background executor can receive, since taskkill cannot deliver
// SIGTERM to console apps) killed the process immediately (exit 0xC000013A)
// — running task processes were orphaned instead of being reaped by
// gracefulShutdown's killRunningTaskProcesses. No-op on POSIX.
process.on('SIGBREAK', () => { void gracefulShutdown('SIGBREAK'); });

// W-25 (windows-findings): last-line-of-defence parity with admin-api's
// OPS-06/ARCH-008. Route both through the shared shutdown coordinator so
// fatalShutdown awaits any in-flight drain and escalates exit code to 1
// without hard-killing mid-drain.
process.on('unhandledRejection', (reason) => {
  fatalShutdown(`unhandledRejection: ${reason instanceof Error ? reason.stack : String(reason)}`);
});
process.on('uncaughtException', (err) => {
  fatalShutdown(`uncaughtException: ${err.stack ?? String(err)}`);
});

// E-25（DEEP_REVIEW 0ef3bbe）：默认绑定 127.0.0.1（BIND_ADDRESS 可覆盖为
// 0.0.0.0），避免裸机部署在 token 缺失时暴露公开 RCE 面。容器场景由
// compose 显式设 BIND_ADDRESS=0.0.0.0。
//
// W37-3（r73 P0-1/P0-3）：**先恢复上一世代的领取账本，再开门接单**。
// 上一进程崩溃时留下的「已领取未完成」记录在这里被收敛成一次 failed 回调 +
// 终态记录（不重跑，理由见 claim-ledger.ts 模块头）。位置刻意选在 listen 之前：
// 放在 listen 回调里会有一段"已经在接单、账本还没恢复"的窗口。
// pushCallback 在回调线程尚未启动时走落盘路径（callbacks/），由随后的
// startCallbackThread 重放，故此处即使 admin 不可达也不会丢回执。
reconcileClaimsOnStartup();
server = app.listen(config.port, config.bindAddress, async () => {
  try {
    logger.info(`Executor started: ${config.appName} @ ${config.executorAddress}`);

    // Initialize admin clients for HA support.
    // config.adminApiUrls already applies the URL priority:
    // ADMIN_API_URLS > ADMIN_API_URL_INTERNAL > ADMIN_API_URL.
    initAdminClients(config.adminApiUrls);
    await checkAdminApiConnectivity();

    // N41: token 恢复钩子先于首次注册挂载——启动期 admin 不可达时，register
    // 失败后由后续成功的 fetchToken 自动补注册（maybeReRegister 自带去重）。
    setOnTokenAcquired(maybeReRegister);
    // A-8（P3）python parity：解释器缓存池权限加固（0o755 + owner 校验，
    // 幂等；win32 只确保目录存在）——启动期显式执行一次，早于任何注册/心跳。
    try {
      hardenPoolPermissions();
    } catch (err) {
      logger.warn(`interpreter pool permission hardening failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    // FR-13/FR-14：解释器清单的心跳 provider 在**首次注册之前**接好——这样首个
    // register 与首个 heartbeat 上报的是同一份快照，不会出现"注册说池为空、
    // 心跳说有 3.9"的自相矛盾窗口（对照 python main.py 的同序接线）。
    registerInterpretersProvider(getInterpretersSnapshot);
    await registerExecutor();
    heartbeatInterval = startHeartbeat();
    // ARCH-32: pull 模式取件循环（与 push 模式互斥不冲突——push 由 admin
    // 入站 POST 驱动，pull 循环只拉取队列；两种来源共用 acceptExecution）。
    if (config.pullMode) {
      startPullLoop();
      logger.info('Pull dispatch mode enabled (EXECUTOR_PULL_MODE=true) — no inbound reachability required');
    }
    startCallbackThread();
    startLogCleanup(config.logRetentionDays || 7);
    // Disk reclamation for task workdirs / git caches / downloaded packages /
    // dead-letter callbacks — same retention policy as the logs (7 days).
    startWorkDirCleanup(config.logRetentionDays || 7);

    // Fail loudly on a misconfiguration that would silently open an
    // unauthenticated /api/execute endpoint (dev mode passthrough).
    // E-25（DEEP_REVIEW 0ef3bbe）：默认绑定 127.0.0.1 降低暴露面；
    // 若显式绑定 0.0.0.0 且无 token，警告升级。
    if (!config.token) {
      const bindWarning = config.bindAddress === '0.0.0.0'
        ? 'WARNING: binding on 0.0.0.0 with no token configured — /api/* is PUBLICLY accessible! '
        : '';
      logger.warn(
        `${bindWarning}No EXECUTOR_SHARED_TOKEN / EXECUTOR_SECRET configured — /api/* accepts UNAUTHENTICATED requests. ` +
          'Set REQUIRE_TOKEN=true to refuse unauthenticated task submissions instead.',
      );
    }
  } catch (err: unknown) {
    // An async callback rejection here would be unhandled — exit loudly
    // instead so the supervisor restarts the executor.
    logger.error(`Startup failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
});
