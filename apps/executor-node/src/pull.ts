import { config } from './config';
import { logger } from './logger';
import { post, postLong, request } from './admin-client';
import { unwrapAdminResponseData } from './admin-envelope';
import { getRunningCount, getRunningCountArray, registerPullReservedSlotsProvider } from './scheduler';
import { getExecutorAuthToken } from './routes/logs';
import { type PullOutcome, pullNextDelayMs } from './pull-schedule';
import {
  acceptExecution,
  truncateCallbackErrorMessage,
  ExecuteRequest,
} from './routes/execute';
import { pushCallback } from './callback';
import {
  noteDispatchAttemptSeq,
  forgetDispatchAttemptSeq,
  getDispatchAttemptSeq,
} from './callback-attemptseq';
// W39-4（W38 遗留 A）：领取回执 —— accept 成功后告诉中台「这条 execution 已被本机
// 领取」，让 stale sweep 的两档判据在真实系统里真的能分出档。旁路：失败不影响执行。
import { type PullClaimAckInput, sendPullClaimAck } from './pull-ack';
// R2-1·P1b·A7：gitRepo 出站地址闸（与 HTTP 路由**同一份**实现 —— 两条领取
// 入口（push / pull）的 SSRF 判据必须一致，否则「同一载荷走 push 被拒、走 pull
// 放行」就是新的漂移面）。
import { assertGitRepoNetworkPolicyResolved } from './git-repo-network-policy';
// BUG-PLAT-03：gitRepo 凭据闸（与 routes/execute.ts:920-924 同序：先于 DNS 预闸拒绝 userinfo）。
import { checkGitRepoCredentials } from './git-repo-credentials';
// R72：accept 期 packageUrl 的 DNS 预闸（与 gitRepo 预闸同形，2 s 超时按 deny）。
import { assertSafeDnsResolutionWithTimeout } from './lib/ssrf-guard';
import { rewritePackageUrlToAdminBase } from './admin-api-url';
import {
  isExecutorDraining,
  registerOnDrainStart,
  registerPullReservedSlotsReader,
} from './drain-state';
import { isExecutorShuttingDown } from './shutdown-state';
import { isZipChannelEnabled } from './task-channel';
import { getDeviceFingerprint } from './device-identity';
import { getExecutorInstanceId } from './executor-instance-id';
import {
  type ControlCommandResult,
  executeControlCommand,
  parseControlCommand,
  rejectUnsupportedControlCommand,
} from './commands';
import axios from 'axios';
// RT-02: pull 载荷的 traceparent 先过格式闸；非法视同缺省（不拒绝任务）。
import { isValidTraceparent } from './traceparent';

/**
 * ARCH-32（ADR-015）：pull 模式派发循环——NAT 内执行器的零入站取件通道。
 *
 * push 模式由 admin 主动 POST /api/execute；pull 模式下执行器向 admin 发起
 * 长轮询（POST /executors/pull，服务端阻塞至多 EXECUTOR_PULL_WAIT_MS），从
 * 响应载荷中取任务，随后走与 push 完全相同的 acceptExecution 领取路径与回
 * 调通道。除「谁发起连接」外，两种模式在执行器侧的执行/回调语义逐字节一致。
 *
 * 节奏：1s 心跳节拍检查空闲槽位 + pullInFlight 单飞——空闲时即一轮长轮询
 * （服务端挂 25s），无任务则空转返回；有任务立即领取并继续下一轮。
 *
 * E-01（P1）pull 容量竞态——预留槽位方案：
 * 旧实现「先检查空槽 → 再发长轮询 → 拿到任务后才 accept」，而 admin 端长
 * 轮询阻塞最长 25s；期间一个 push 派发可能占走最后一个槽位，accept 返回
 * 429，旧代码随即补发 failed 回调——把「暂时没槽位」的瞬态固化成 admin 侧
 * 永久失败（评审 audit-r2 E-01 / audit-r3 E-01 复核）。现改为：
 *
 *   1. 发起 pull 之前先在本执行器的并发账本（与 acceptExecution 同一个
 *      SharedArrayBuffer 计数）原子预留一个槽位（add-then-check，与
 *      acceptExecution 同款原子模式）；
 *   2. 预留成功才发 pull 请求。心跳 runningTaskCount 因此诚实包含「预留中
 *      的槽位」——admin 的容量核算在长轮询窗口内看到的执行器就是满的，
 *      不会再把 push 派发塞进这最后一个空槽（诚实语义，非故意虚报）；
 *   3. admin 无任务返回 → finally 立即释放预留，进入下一轮；
 *   4. admin 返回任务 → 以 slotPreReserved 领取，预留即正式占用，容量检
 *      查必然通过（见 acceptExecution 注释）；执行完成路径的 entry.release()
 *      归还的正是这一个预留槽位，账本零漂移。
 */
let pullInFlight = false;

/**
 * E-01-RPT（生产实证：RPA5「当前运行任务 1/10、活性上报 0 条」）：本循环当前
 * 「已预留但尚未认领」的槽位数，随心跳上报给中台。
 *
 * 为什么必须单独上报：预留计入的是 `getRunningCount()` 那个账本（E-01 防超卖
 * 机制），而 `runningExecutionIds` 来自 `liveExecutions` Map——两个账本，
 * 度量不同的东西。空闲执行器几乎恒在长轮询窗口内，稳态上报就是
 * 「runningTaskCount=1 + runningExecutionIds=[]」，中台详情页据此恒亮
 * 「不一致」告警且显示「当前运行任务 1/10」，而设备上并无任务在跑。
 *
 * 不变量：单飞（pullInFlight）保证本值恒为 0 或 1；所有增减都紧贴
 * `slotReserved` 的状态跃迁，与 Atomics 账本同点增减，杜绝双计数/漏减。
 */
let pullReservedSlots = 0;

/**
 * E-07（残差收口）：在飞长轮询的中止句柄。
 *
 * 旧实现只 clearInterval——已发出的那一轮长轮询（服务端阻塞至多 25s）仍在
 * 飞。停机 drain 阶段若它在窗口末端带回一个任务，acceptExecution 照样会领取
 * 并执行，与「停机第一步停止取件」的意图相悖；进程也因该 socket 未关而多挂
 * 至多 25s。现改为：每轮发起前建 AbortController，停机时 abort 之——服务端
 * 连接立即断开，窗口内的任务不再被领取（admin 侧无人认领的 RUNNING 行由既有
 * stale sweep 收敛，与 pull 请求失败路径同一语义）。
 */
let pullAbortController: AbortController | null = null;

/** E-01-RPT: 与 `slotReserved = true` 同点调用（预留成立）。 */
function trackReservation(): void {
  pullReservedSlots += 1;
}

/** E-01-RPT: 与 `slotReserved = false` 同点调用（所有权移交或归还）。
 *  `max(0, …)` 钳制与 python release_running_slot 的钳制口径一致——纯防御，
 *  真值恒 0/1。 */
function untrackReservation(): void {
  pullReservedSlots = Math.max(0, pullReservedSlots - 1);
}

/** P1-6: Read current pull-mode reserved slots so metrics/drain exclude idle long-poll reservations. */
export function getPullReservedSlots(): number {
  return pullReservedSlots;
}

/**
 * P1-6: Abort an in-flight pull long-poll immediately upon entering drain mode
 * so idle 25s polls exit promptly without claiming new jobs.
 */
export function abortInFlightPullForDrain(): boolean {
  if (!pullAbortController) return false;
  const ctrl = pullAbortController;
  pullAbortController = null;
  ctrl.abort();
  return true;
}

// 模块加载即接线（main.ts 顶层 import 本模块，故 push 模式下同样注册成功，
// 此时恒上报 0 = 「已上报且无预留」，语义正确）。
registerPullReservedSlotsProvider(() => pullReservedSlots);
registerPullReservedSlotsReader(getPullReservedSlots);
registerOnDrainStart(() => {
  abortInFlightPullForDrain();
});

/**
 * E-01-STARVE（审计 P1-5）：pull 长轮询上报给服务端的 `freeSlots`。
 *
 * 语义是「**除本次预留之外**还能接多少任务」。预留成立时 `runningCount`
 * 已经含了这 1 个预留（`Atomics.add` 在发起长轮询之前完成），所以必须把这
 * 一个加回去才是真实空闲数。
 *
 * 缺陷现场（修复前为 `max(0, max - running)`）：`maxConcurrentTasks = 1`
 * 且预留成功 → `max(0, 1-1) = 0` → 服务端判定「无空槽」永不出队 → 执行器
 * **永久饥饿**。desktop 默认就是 pull 模式，且 `MAX_CONCURRENT_TASKS=1` 是
 * 受支持的真实配置。
 *
 * **不能**只看账本数字推断预留（`running = max` 既可能是「满载」也可能是
 * 「max-1 个真任务 + 1 个预留」），所以预留状态必须由调用方显式传入——这也
 * 是修复前那条「max-1 ≥ 1」注释出错的根本原因：它假设了一个账本里并不存在
 * 的信息。
 *
 * 纯函数，供 pull.ts 与 spec 共用同一份口径（python 侧
 * `scheduler.pull_free_slots` 是它的镜像实现，两侧必须同时改）。
 */
export function pullFreeSlotsFor(
  maxConcurrentTasks: number,
  runningCount: number,
  slotReserved: boolean,
): number {
  const capacity = Math.max(1, maxConcurrentTasks);
  const available = capacity - runningCount + (slotReserved ? 1 : 0);
  return Math.max(0, Math.min(capacity, available));
}

/**
 * 1-3（audit-r4）：预留槽位停滞看门狗硬期限（毫秒）。postLong 自带 40s 请求
 * 超时，但网络栈病态（半开连接、TCP 停滞）时 axios 内部超时不保证触发——
 * 那本轮 pullOnce 永不 settle，预留的槽位随进程存活期泄漏一个（pullInFlight
 * 单飞封住了并发泄漏面，但这一个仍会长期占位、拖低可用容量）。硬期限取
 * 45s > 请求窗口 40s：到点 abort 在飞请求 → postLong 必然 reject → 走
 * catch/finally 释放预留（与停机 abort 同一语义路径）。定时器在 finally
 * 摘除，不残留句柄。
 */
const PULL_STALL_TIMEOUT_MS = 45_000;

/**
 * E-1（中台↔执行器深度审查）：pull 模式配置热更新。
 *
 * 背景：执行器配置热更新只有 admin 主动 POST /api/config/reload 一条通道；
 * pull 执行器（NAT 内、零入站）无法被推送，配置变更只能等重启生效。方案：
 * admin 的 pull 响应附带 `configVersion` 指纹；本执行器记录**已应用版本**，
 * 检测到指纹变化即主动 GET /api/executors/config 拉取全量配置，并复用本地
 * /api/config/reload 的**同一套校验与应用路径**（自回环 HTTP——apply 逻辑
 * 单一事实源，零漂移；失败不影响本轮任务取件，下一轮 pull 再试）。
 *
 * 节流：指纹未变不拉取；拉取/应用失败保留旧版本号，下一轮重试（不背压任务
 * 通道）。启动早期 admin 尚未就绪时的拉取失败只记 warn，静默恢复。
 */
let appliedConfigVersion: string | null = null;

// NETOPT-9-6: 配置拉取重试节流。指纹持续不一致且本地 reload 持续失败时，
// 1s 一轮的 pull 循环此前每轮都发一次 GET /api/executors/config +
// POST /api/config/reload（无尝试间隔），既是无谓的 admin 压力，也占着
// 这一轮的领取时序。节流到 ≥30s 一次尝试。
//
// R14/task-53：executor-python 的 CONFIG_RETRY_THROTTLE_MS 已从 60s 改为 30s
// 与本值统一（同一对端点、同一触发条件，语义等价）。**不要再单方面改这一侧**：
// 两侧值由 src/cross-runtime-constants.spec.ts 钉住。导出仅为让该断言读真值。
export const CONFIG_RETRY_THROTTLE_MS = 30_000;
let lastConfigAttemptAt = 0;

/** Test hook: the retry throttle is module-level sticky state — jest's module
 *  registry keeps it across tests in one file, which would throttle the first
 *  config pull of every later test. Reset it between tests. */
export function resetConfigPullThrottleForTest(): void {
  lastConfigAttemptAt = 0;
}

/** Test hook: E-01-RPT 预留计数是模块级粘性状态（jest 模块注册表跨用例保留）。
 *  用例若在断言前提前 return（例如在飞长轮询被 mock 抛错），残留值会污染
 *  后续用例。返回当前值供断言读取。 */
export function resetPullReservedSlotsForTest(): number {
  pullReservedSlots = 0;
  return pullReservedSlots;
}

/**
 * EXEC-04（第 3 轮并行审计，P2）：命令通道的计数快照。
 *
 * 日志（warn）是逐条证据，计数是"有没有在堆积"的聚合答案——上报若长期失败，
 * 中台侧表现为"命令没有结果行"，只有计数能在执行器本地证明是**上报**丢了。
 * 字段与 python `commands.py:get_command_stats` 一致（两端同形便于比对）。
 */
export interface ControlCommandStats {
  /** 真正投递到本地路由的命令条数。 */
  executed: number;
  /** 成功入账的结果条数（含未知类型的 ok:false）。 */
  reported: number;
  /** 上报失败条数（best-effort：只 warn，不阻塞主链）。 */
  reportFailed: number;
  /** 因"未知命令类型"被拒并上报的条数。 */
  unsupportedTypeRejected: number;
}

const controlCommandStats: ControlCommandStats = {
  executed: 0,
  reported: 0,
  reportFailed: 0,
  unsupportedTypeRejected: 0,
};

export function getControlCommandStats(): ControlCommandStats {
  return { ...controlCommandStats };
}

/** Test hook：计数是模块级粘性状态（jest 模块注册表跨用例保留）。 */
export function resetControlCommandStatsForTest(): void {
  controlCommandStats.executed = 0;
  controlCommandStats.reported = 0;
  controlCommandStats.reportFailed = 0;
  controlCommandStats.unsupportedTypeRejected = 0;
}

/**
 * 上报一条命令结果（best-effort，绝不抛出）。
 *
 * EXEC-04：失败必须留下**可查**的痕迹（warn + `reportFailed` 计数）——静默吞
 * 掉上报失败与"静默丢弃命令"是同一种故障观感（中台没有结果行）。
 */
async function reportControlCommandResult(result: ControlCommandResult): Promise<void> {
  try {
    await post('/api/executors/command-result', {
      ...result,
      address: config.executorAddressPublic || config.executorAddress,
      // ADR-017 阶段 3：随机器面上报指纹，服务端据此唯一定位本行（pull
      // 模式允许同地址多行并存）。采集失败时为 undefined —— 字段缺省即
      // 服务端 legacy 兜底路径，行为与引入前一致。
      deviceFingerprint: getDeviceFingerprint() ?? undefined,
    });
    controlCommandStats.reported += 1;
  } catch (err: unknown) {
    controlCommandStats.reportFailed += 1;
    logger.warn(
      `[command] Failed to report result for ${result.commandId}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}

/**
 * ARCH-33（ADR-016）：执行本批控制面命令，并把结果上报中台。
 *
 * 逐条**串行**执行——app-uninstall 依赖同一批里先到的 app-stop 已生效，
 * 并发会把「先停后删」的时序打乱。
 *
 * 单条失败不中断整批：一条坏命令不该让同批的其余命令一起丢掉。
 *
 * A-10（P3）：结果**逐条立即**上报（python commands.py run_control_commands
 * 同语义）。旧实现先整批执行完再统一回报——批内靠前的结果要陪跑整批（一条
 * 命令最长 60s），批中途崩溃则已执行结果全部丢失。上报仍是 best-effort：
 * 失败只 warn，不影响后续命令的执行与回报。
 *
 * EXEC-04（第 3 轮并行审计，P2）：**未知命令类型也必须上报**一条 `ok:false`。
 * 旧实现把它当"畸形条目"整个丢掉（只 warn），中台那行命令永远停在"已下发"；
 * python 侧一直回报 `ok:false`，同一件事两端分叉。只有**连 commandId 都没有**
 * 的载荷才继续走「丢弃 + warn」（没有键可入账）。
 */
async function runControlCommands(rawCommands: unknown): Promise<number> {
  if (!Array.isArray(rawCommands) || rawCommands.length === 0) return 0;

  let handled = 0;
  for (const raw of rawCommands) {
    handled += 1;
    const cmd = parseControlCommand(raw);
    if (!cmd) {
      // EXEC-04：未知命令类型 → **上报** ok:false（与 python 同语义）。
      // 只有连 commandId 都拿不到时才退回"丢弃 + warn"（没有键可关联）。
      const rejection = rejectUnsupportedControlCommand(raw);
      if (!rejection) {
        logger.warn('[command] Discarded malformed control command from pull response');
        continue;
      }
      controlCommandStats.unsupportedTypeRejected += 1;
      logger.warn(
        `[command] ${rejection.type} (${rejection.commandId}) rejected: ${rejection.error}`,
      );
      await reportControlCommandResult(rejection);
      continue;
    }
    controlCommandStats.executed += 1;
    const result = await executeControlCommand(cmd);
    // A-10: 执行完一条立即回报一条——不再攒整批。
    await reportControlCommandResult(result);
  }
  return handled;
}

async function maybePullConfig(adminConfigVersion: unknown): Promise<void> {  if (typeof adminConfigVersion !== 'string' || adminConfigVersion.length === 0) {
    return; // 旧版 admin 无指纹字段 → 不拉取（行为不变）
  }
  if (appliedConfigVersion === adminConfigVersion) return;
  const now = Date.now();
  if (now - lastConfigAttemptAt < CONFIG_RETRY_THROTTLE_MS) return;
  lastConfigAttemptAt = now;
  try {
    const address = config.executorAddressPublic || config.executorAddress;
    // ADR-017 阶段 3：带上指纹（缺省即服务端 legacy 兜底路径）。
    const fingerprint = getDeviceFingerprint();
    // GET /api/executors/config 走 request()（自动鉴权 + failover + 401 自愈），
    // 与心跳同一认证通道。
    // 工单 11：配置面同样带上自报行 id（歧义态下用于按行定位）。
    const reportedExecutorId = getExecutorInstanceId();
    const resp = await request(
      'get',
      `/api/executors/config?address=${encodeURIComponent(address)}` +
        (fingerprint
          ? `&deviceFingerprint=${encodeURIComponent(fingerprint)}`
          : '') +
        (reportedExecutorId
          ? `&executorId=${encodeURIComponent(reportedExecutorId)}`
          : ''),
    );
    const body = unwrapAdminResponseData(resp?.data);
    if (!body || typeof body !== 'object') {
      logger.warn(
        'Pull-mode config fetch returned a non-object payload; keeping applied config version',
      );
      return;
    }
    // 复用本地 /api/config/reload 的校验 + 应用路径（schema 闸门 + workDir
    // 校验 + ignored_fields 上报），与 admin 主动推送行为逐字节一致。
    const localUrl = `http://127.0.0.1:${config.port}/api/config/reload`;
    const authToken = getExecutorAuthToken();
    const local = await axios.post(localUrl, body, {
      headers: authToken ? { Authorization: `Bearer ${authToken}` } : {},
      timeout: 10_000,
      // 本地回环，不经代理也不跟随重定向（对齐 commands.ts，防止 HTTP_PROXY 截获 Authorization 凭据）。
      proxy: false,
      maxRedirects: 0,
    });
    if (local.status >= 200 && local.status < 300) {
      appliedConfigVersion = adminConfigVersion;
      logger.info(
        `Pull-mode config hot-reloaded (version ${adminConfigVersion}): ` +
          `${(local.data as { updated_fields?: string[] })?.updated_fields?.join(', ') || 'no changes'}`,
      );
    } else {
      logger.warn(
        `Pull-mode config reload rejected by local /config/reload (HTTP ${local.status})`,
      );
    }
  } catch (err: unknown) {
    logger.warn(
      `Pull-mode config reload failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * 兼容层：对外保持 `pullOnce(): Promise<void>` 的既有契约（单轮、不向上抛、
 * 无返回值——pull.spec 与外部调用方依赖此签名）。第十一轮①的节拍循环改用
 * 内部 `pullOnceWithOutcome()` 获取三态分类，不改变单轮领取/释放语义。
 */
export async function pullOnce(): Promise<void> {
  await pullOnceWithOutcome();
}

/**
 * W39-4（W38 遗留 A）：领取回执的**唯一调用口**（fire-and-forget）。
 *
 * 为什么不在调用点直接 `void sendPullClaimAck(...)`：`sendPullClaimAck` 自己已经
 * 全包 try/catch（契约「永不抛出」），但这条不变式不该只由被调方保证——一次未来
 * 的重构把某个 await 前的同步抛出漏出去，就会顺着 pull 的 try 块把一轮**已经领取
 * 成功**的取件记成 `error`（连带触发指数退避）。这里补一层 .catch 把它彻底挡在
 * 取件语义之外：ack 的任何结局都不改变「这一轮 claimed」。
 */
function ackAcceptedExecution(input: PullClaimAckInput): void {
  void sendPullClaimAck(input).catch((): undefined => undefined);
}

/**
 * accept 期出站策略预闸（gitRepo 凭据闸 → gitRepo DNS/SSRF 闸 → zip packageUrl DNS 闸）。
 *
 * 与 HTTP push 路由（`routes/execute.ts`）保持同一判据与同一顺序：
 * - BUG-PLAT-03：gitRepo 凭据检查必须先于 DNS 解析，命中即脱敏拒绝；
 * - R2-1·P1b·A7 / R72 / R74 / R75：与 push 共用同一份 SSRF 判据与渠道判定；
 * - 拒绝时按既有约定记 warn 并补发 failed 回调，返回 `false` 通知调用方早退。
 */
async function precheckPulledTaskOutboundPolicies(
  executionId: string,
  taskPayload?: Record<string, unknown>,
): Promise<boolean> {
  const pullGitRepo = taskPayload?.gitRepo ?? taskPayload?.git_repo;
  if (typeof pullGitRepo === 'string' && pullGitRepo) {
    // BUG-PLAT-03（与 routes/execute.ts:920-924 对齐）：userinfo 必须先于
    // DNS 解析被拒；拒绝文案不含原 URL，防止凭据泄露进日志与回调。
    const credentialVerdict = checkGitRepoCredentials(pullGitRepo);
    if (credentialVerdict !== null) {
      logger.warn(
        `Pulled execution ${executionId} rejected by credentialPolicy: ${credentialVerdict}`,
      );
      pushCallback({
        executionId,
        status: 'failed',
        failureReason: 'unknown',
        errorMessage: truncateCallbackErrorMessage(
          `执行器拒绝了拉取到的派发任务：${credentialVerdict}`,
        ),
      });
      return false;
    }
    try {
      await assertGitRepoNetworkPolicyResolved(pullGitRepo);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(
        `Pulled execution ${executionId} rejected by networkPolicy: ${message}`,
      );
      pushCallback({
        executionId,
        status: 'failed',
        failureReason: 'unknown',
        errorMessage: truncateCallbackErrorMessage(
          `执行器拒绝了拉取到的派发任务：${message}`,
        ),
      });
      return false;
    }
  }

  // R72（2026-11-06，方案 A）：zip 渠道 packageUrl 的 accept 期 **DNS** 预闸
  // （主机名形态；2 s 超时按 deny）。与上面的 gitRepo 预闸同形同位置：仍在
  // `acceptExecution` 之前 ⇒ 未登记、未占容量、未落盘，满足 `enforcement.stage="accept"`。
  const pullPackageUrl = taskPayload?.packageUrl ?? taskPayload?.package_url;
  // R75：与 HTTP 路由同源——「该不该判」用渠道判定（python `_zip_channel_enabled` 同口径）。
  if (isZipChannelEnabled(taskPayload).enabled
      && typeof pullPackageUrl === 'string' && pullPackageUrl) {
    try {
      // R74：判**实际下载目标**（prepare 阶段会用 rewritePackageUrlToAdminBase
      // 改写后再下载）——与 HTTP 路由同口径，否则同一任务两条入口结论可能不同。
      await assertSafeDnsResolutionWithTimeout(
        rewritePackageUrlToAdminBase(pullPackageUrl, config),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(
        `Pulled execution ${executionId} rejected by networkPolicy (packageUrl): ${message}`,
      );
      pushCallback({
        executionId,
        status: 'failed',
        failureReason: 'unknown',
        errorMessage: truncateCallbackErrorMessage(
          `执行器拒绝了拉取到的派发任务：出站目标被拒：${message}`,
        ),
      });
      return false;
    }
  }
  return true;
}

async function pullOnceWithOutcome(): Promise<PullOutcome> {
  if (pullInFlight) return 'idle';
  pullInFlight = true;
  // E-01: 预留标记——true 期间本函数持有且仅持有一个账本槽位；accept 返回
  // 200（预留转正式占用）或本函数提前占位失败时置 false，finally 里对仍
  // 持有的预留做唯一一次释放（**预留**的唯一释放点，杜绝双释放；预检竞态
  // 分支里对刚占槽位的即时回退不算释放点，见下）。
  let slotReserved = false;
  // E-07: 本轮的中止句柄（finally 负责摘除，避免停机后残留悬空引用）。
  let controller: AbortController | null = null;
  // 1-3: 停滞看门狗句柄（finally 摘除）。
  let stallTimer: NodeJS.Timeout | null = null;
  // 本轮新登记的派发世代：仅当本轮首次写入 dispatchAttemptSeq 时才赋值，
  // accept 未接手时由 finally 回收（避免 409 重复领取抹除正在运行任务的世代号）。
  let notedExecutionId: string | null = null;
  // 第十一轮①（PULL-CADENCE）：本轮结果分类。默认 idle；只有 accept 200 才是
  // claimed（真领到任务），任何抛出才是 error——与 python `_pull_once` 的三态
  // 对齐（SSRF/400/429 等「拒绝领取」属正常往返，仍走 idle 节拍，不进 error 退避）。
  let outcome: PullOutcome = 'idle';
  try {
    // ARCH-33（ADR-016）：先算空闲槽位，再决定是否预留。
    //
    // 旧实现满载时直接 return，连长轮询都不发——若沿用，**执行器满载时控制
    // 命令永远送不到**（部署/停止/热更新全部静默失效）。现在满载时仍然长轮询，
    // 只是不预留槽位、不让服务端出队任务（freeSlots=0 告知服务端）。
    const freeSlots = isExecutorDraining()
      ? 0
      : config.maxConcurrentTasks - getRunningCount();

    if (freeSlots > 0) {
      // 原子预留：add 返回旧值，旧值已 ≥ 上限说明无空闲槽位——回退并跳过
      // 本轮（与 acceptExecution 的 add-then-check 同款原子模式）。
      const previous = Atomics.add(getRunningCountArray(), 0, 1);
      if (previous >= config.maxConcurrentTasks) {
        // 竞态回退：还回**刚才自己 add 上去的那一个**槽位（此刻本函数还没
        // trackReservation()，所以也不撤销上报）。这不是「释放预留」——
        // 预留从未成立，finally 里的释放点不会碰它（slotReserved 仍为 false）。
        Atomics.sub(getRunningCountArray(), 0, 1);
        // 竞态：预检到预留之间被别的派发占满。本轮不预留槽位，但仍继续
        // 长轮询取命令（下面 freeSlots 重新按实际账本计算）。
      } else {
        slotReserved = true;
        // E-01-RPT: 预留成立——与账本 +1 同点上报，使中台能区分
        // 「已占槽位」与「在跑执行」。
        trackReservation();
      }
    }

    // SEC-THROTTLE-BUCKET（pull 切片）：本轮的机器面自报地址——与请求体
    // `address`、以及 admin 侧 ExecutorAwareThrottlerGuard 的桶键同源。
    // 取值口径与 register / heartbeat / callback 完全一致
    // （`executorAddressPublic || executorAddress`），public 为空时回落私有地址。
    const pullAddress = config.executorAddressPublic || config.executorAddress;

    controller = new AbortController();
    pullAbortController = controller;
    // 1-3: 预留成立后才挂看门狗——只保护持有预留的本轮。
    stallTimer = setTimeout(() => {
      controller?.abort();
    }, PULL_STALL_TIMEOUT_MS);

    const resp = await postLong(
      '/api/executors/pull',
      {
        // SEC-THROTTLE-BUCKET（pull 切片）：本轮的**自报地址**只在这里算一次，
        // 同时进「载荷 address」与「x-executor-address 头」（postLong 的第 5 参）。
        // 单一来源是硬要求：桶键取自头、服务端按载荷定位执行器行，两处各自求值
        // 一旦漂移（例如 public 在两次读之间被热更新改掉），就会出现「按 A 计桶、
        // 按 B 定位行」的错配。
        address: pullAddress,
        // ADR-017 阶段 3：指纹随长轮询上报 —— 服务端据此唯一定位本行
        // （pull 模式允许同地址多行并存，否则会拉到别人的队列）。
        deviceFingerprint: getDeviceFingerprint() ?? undefined,
        // 工单 11：自报本机对应的**行 id**（注册响应下发、已持久化）。
        // 中台只在「同址多行 + 无指纹」的歧义态下把它当候选提示，且必须该行的
        // per-executor 令牌校验通过才采纳（共享令牌不采纳）。
        executorId: getExecutorInstanceId() ?? undefined,
        waitMs: 25_000,
        // ARCH-33: 服务端据此决定是否出队任务（`freeSlots > 0` 才出队）。
        //
        // **E-01-STARVE（审计 P1-5，2026-10-17）**：此前的注释假设「预留成功
        // → max-1 ≥ 1」，那个不等式只在 maxConcurrentTasks ≥ 2 时成立。
        // 预留后 getRunningCount() 已含本次预留，于是 max=1 时上报
        // max(0, 1-1)=0 → 服务端永不派任务 → **执行器永久饥饿**（desktop
        // 默认 pull 模式 + MAX_CONCURRENT_TASKS=1 是真实配置）。
        //
        // 现在显式把「本轮是否持有预留」传进去（账本数字本身区分不了
        // 「满载」与「max-1 个任务 + 1 个预留」），见 pullFreeSlotsFor 头注。
        freeSlots: isExecutorDraining()
          ? 0
          : pullFreeSlotsFor(
              config.maxConcurrentTasks,
              getRunningCount(),
              slotReserved,
            ),
      },
      40_000,
      controller.signal,
      // 头 = 载荷同源的 pullAddress（见上方声明）：admin 侧 getTracker 据此
      // 建 `executor:{address}` 桶，多执行器共享出口 IP 时不再互相挤掉。
      pullAddress,
    );
    const payload = unwrapAdminResponseData(resp?.data);

    // ARCH-33（ADR-016）：先执行控制面命令。**在任何 return 之前**——命令
    // 与任务在同一次响应里下发，若先处理任务，下面的早退路径会把这批命令
    // 连同响应一起丢掉（而中台已经认为它们投递成功了）。
    const handledCommands = await runControlCommands(payload?.commands);
    // 第十一轮①：命令也是「取到了东西」——命令可能没有随任务下发（纯命令轮），
    // 立即续轮才能尽快接住控制面后续动作；与任务领取同为 claimed 节拍。
    if (handledCommands > 0) outcome = 'claimed';

    const task = payload?.task as (ExecuteRequest & { traceparent?: string }) | null;
    if (!task || !task.executionId) {
      // 空闲轮：无任务占用领取时序，才同步拉配置（失败不阻塞取件，下一轮
      // 再试；NETOPT-9-6 节流防止指纹不一致时每秒轰炸 config 端点）。
      await maybePullConfig(payload?.configVersion);
      return outcome; // 无任务：finally 释放预留
    }

    // ARCH-33: 满载轮不该带回任务（服务端已按 freeSlots=0 跳过出队）。防御
    // 路径——若仍带回（旧中台不认识 freeSlots），**不领取**并释放预留：没有
    // 槽位就执行会把「暂时没容量」固化成执行失败（E-01 关闭的那类问题）。
    // 载荷留在队列里由 stale sweep 收敛，与既有「执行器长期不拉取」同一路径。
    if (!slotReserved) {
      logger.warn(
        `Pull returned execution ${task.executionId} while at capacity — not claiming it ` +
          '(admin stale sweep converges the orphan RUNNING row)',
      );
      return outcome;
    }

    logger.info(`Pulled execution ${task.executionId} from admin pull queue`);
    const { traceparent: rawTraceparent, ...body } = task;
    const traceparent = isValidTraceparent(rawTraceparent) ? rawTraceparent : undefined;
    // 派发世代：pull 载荷与 push 同形（顶层 attemptSeq）。在 accept 之前先
    // 登记，这样凭据/SSRF/校验失败这类「未登记就补发 failed 回调」的拒绝路径
    // 也能把派发时的世代原样回传；accept 成功路径会重复记同一值（幂等）。
    // BUG-PLAT-04：若该 executionId 已登记（正在运行的任务），既不覆盖既有世代
    // 也不记入 notedExecutionId，避免 409 重复领取在 finally 中抹除在跑任务的世代号。
    if (getDispatchAttemptSeq(task.executionId) === undefined) {
      noteDispatchAttemptSeq(task.executionId, task.attemptSeq);
      if (getDispatchAttemptSeq(task.executionId) !== undefined) {
        notedExecutionId = task.executionId;
      }
    }
    // NETOPT-9-6: 任务先落地再拉配置——原先在 accept 之前 await
    // maybePullConfig（GET 10s + 本地 reload 10s，最坏 ~20s），既延迟了
    // 已到手任务的领取，又按 E-01 语义让 admin 看到该预留槽位长期被占。
    // BUG-PLAT-03 / R2-1·P1b·A7 / R72：accept 期凭据闸 + 异步 DNS/SSRF 预闸。
    const outboundOk = await precheckPulledTaskOutboundPolicies(
      task.executionId,
      (body as { task?: Record<string, unknown> }).task,
    );
    if (!outboundOk) {
      return outcome;
    }

    // W39-4：领取时刻由本机记（回执里的 claimedAt 就是它）。取在 accept **之前**
    // ——口径是「本机开始领取」，而不是「回执发出」。
    const claimStartedAt = Date.now();
    const accepted = acceptExecution(body as ExecuteRequest, traceparent, {
      slotPreReserved: true,
    });
    if (accepted.status === 200) {
      outcome = 'claimed';
      // 所有权移交完成：槽位由执行条目持有至终态，finally 不再释放。
      slotReserved = false;
      // E-01-RPT: 预留已转为正式占用（该 executionId 随之出现在
      // runningExecutionIds 里）——此刻起它不再是「预留」，故撤销预留上报，
      // 避免中台把它从「实际运行」里又减一次（重复扣减会让显示比真值少 1）。
      untrackReservation();
      // W39-4（W38 遗留 A）：所有权已移交 ⇒ 报一次「已领取」回执，让中台
      // `claimedAttemptSeq` 真的落值（stale sweep 的两档判据据此分档）。
      // fire-and-forget：回执的任何结局（网络失败 / 409 / 404）都不影响这次已经
      // 在跑的执行，也不改变本轮的 claimed 结论（见 ackAcceptedExecution）。
      ackAcceptedExecution({
        executionId: task.executionId,
        attemptSeq: task.attemptSeq,
        claimedAt: claimStartedAt,
      });
    } else if (accepted.status === 429) {
      // 防御路径（正常流程不可达——预留模式下 accept 的容量检查必然通过；
      // 仅当账本被异常推高/竞态残余时触发）：释放预留 + warn，但【不回调
      // failed】。429 是「暂时没容量」的瞬态，把它补发成 failed 恰是本修
      // 复要关闭的「固化永久失败」行为；admin 侧对无人认领的 RUNNING 行
      // 有 stale sweep 兜底收敛，这里静默让位。
      logger.warn(
        `Pulled execution ${task.executionId} rejected with 429 despite pre-reserved slot ` +
          '(capacity ledger drift) — releasing reservation, no failed callback ' +
          '(admin stale sweep converges the orphan RUNNING row)',
      );
    } else if (accepted.status === 409 || accepted.status === 503) {
      // BUG-PLAT-04：409（重复领取：同一 executionId 已在本机运行/登记）与
      // 503（停机 drain / 磁盘临界水位等瞬态不可接收）均非载荷校验失败，
      // 不得补发 failed 回调——否则 409 会将 admin 侧在跑任务行误杀为 failed，
      // 503 会将停机窗口内的任务固化为永久失败。与 429 同口径：释放预留、
      // 记 warn、不补发 failed 回调。
      const error =
        typeof (accepted.payload as { error?: string }).error === 'string'
          ? (accepted.payload as { error: string }).error
          : `HTTP ${accepted.status}`;
      logger.warn(
        `Pulled execution ${task.executionId} not claimed (HTTP ${accepted.status}): ${error} ` +
          '— releasing reservation, no failed callback',
      );
    } else {
      // 非 200 且非 429/409/503（400 校验失败等）：真失败——维持既有语义补发
      // failed 回调，admin 侧不留僵尸 RUNNING 行。预留由 finally 释放。
      const error =
        typeof (accepted.payload as { error?: string }).error === 'string'
          ? (accepted.payload as { error: string }).error
          : `HTTP ${accepted.status}`;
      logger.warn(
        `Pulled execution ${task.executionId} rejected (HTTP ${accepted.status}): ${error}`,
      );
      pushCallback({
        executionId: task.executionId,
        status: 'failed',
        // E-42（DEEP_REVIEW 0ef3bbe）parity：这条拒绝发生在 accept 之前的
        // 校验/登记阶段（400 等），既不是拉取失败也不是运行失败——admin 的
        // inferFailureReason 只能从 errorMessage 猜。显式上报 'unknown'
        // （ExecutionFailureReason 枚举成员），与 executor-python
        // reject_pulled_execution 的同一路径口径一致。429 那条瞬态路径已在
        // 上方提前 return，不回调（见 E-01）。
        failureReason: 'unknown',
        errorMessage: truncateCallbackErrorMessage(
          `执行器拒绝了拉取到的派发任务：${error}`,
        ),
      });
    }
    // 领取/拒绝处理完毕后再拉配置：fire-and-forget（maybePullConfig 内部
    // 全 try/catch，绝不 throw），不阻塞下一轮取件；失败保留旧版本号，由
    // 节流窗口后的下一轮再试。
    void maybePullConfig(payload?.configVersion);
  } catch (err: unknown) {
    // E-07: 停机 abort 是预期中止，不是故障——记 info 而非 warn，避免把正常
    // 关机路径污染成告警噪声（运维侧 warn 应保持可行动信号）。
    if (controller?.signal.aborted) {
      logger.info(
        isExecutorShuttingDown() || !isExecutorDraining()
          ? 'Pull long-poll aborted during shutdown'
          : 'Pull long-poll aborted during drain',
      );
    } else {
      logger.warn(
        `Pull failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    outcome = 'error';
  } finally {
    pullInFlight = false;
    if (stallTimer) {
      clearTimeout(stallTimer);
      stallTimer = null;
    }
    if (pullAbortController === controller) {
      pullAbortController = null;
    }
    if (slotReserved) {
      // 释放预留（无任务 / accept 非 200 / pull 请求异常）：**预留**的唯一
      // 释放点（预检竞态分支里的即时回退释放的是从未 track 的槽位，见上）。
      Atomics.sub(getRunningCountArray(), 0, 1);
      // E-01-RPT: 与账本 -1 同点撤销预留上报（含 accept 429/400 路径——
      // 那些路径 slotReserved 仍为 true，由本 finally 统一归还）。
      untrackReservation();
    }
    if (notedExecutionId && slotReserved) {
      // accept 未接手（SSRF 拒绝 / 400 / 429 / 异常）：回调已在 push 时盖章，
      // 登记表不再需要，避免长跑 pull 循环无界累积。
      forgetDispatchAttemptSeq(notedExecutionId);
    }
  }
  return outcome;
}

// E-07: 保存 pull 循环的**挂起轮次**句柄，供优雅停机（main.ts gracefulShutdown
// 首步）清除——避免 drain/关机阶段继续领取新任务。第十一轮①起循环由自调度
// setTimeout 驱动（不再固定 1s setInterval），因此停机必须清的是「下一轮」。
let pullLoopTimer: NodeJS.Timeout | null = null;
/** 循环世代号：停机/重启时自增，使在飞轮次的续轮回调失效（不依赖 clearTimeout 竞态）。 */
let pullLoopGeneration = 0;
let pullLoopStopped = true;

/** 第十一轮①：可注入的时钟/随机源（测试用；生产不传）。 */
export interface PullLoopOptions {
  /** 墙钟（毫秒）；用于量「整轮往返是否快得不像长轮询」。默认 Date.now。 */
  now?: () => number;
  /** [0,1) 均匀随机；用于 idle/error 抖动。默认 Math.random。 */
  random?: () => number;
}

export function startPullLoop(options: PullLoopOptions = {}): NodeJS.Timeout {
  pullLoopGeneration += 1;
  const generation = pullLoopGeneration;
  pullLoopStopped = false;
  const now = options.now ?? (() => Date.now());
  const random = options.random ?? Math.random;
  let consecutiveFailures = 0;

  function scheduleNext(delayMs: number): NodeJS.Timeout | null {
    if (pullLoopStopped || generation !== pullLoopGeneration) return null;
    pullLoopTimer = setTimeout(() => {
      pullLoopTimer = null;
      void runRound();
    }, delayMs);
    return pullLoopTimer;
  }

  async function runRound(): Promise<void> {
    if (pullLoopStopped || generation !== pullLoopGeneration) return;
    const startedAt = now();
    let outcome: PullOutcome = 'idle';
    try {
      // ARCH-33（ADR-016）：**不按满载短路**。满载时 pullOnce 内部按
      // freeSlots=0 上报，服务端只发命令、不派任务——满载执行器仍须轮询才
      // 能收到控制面命令（部署/停止/热更新）。
      outcome = await pullOnceWithOutcome();
    } catch {
      // pullOnce 自身全 catch（正常不会抛）；防御未来改动，抛出一律按 error
      // 退避，绝不因单轮异常把循环打死。
      outcome = 'error';
    }
    const roundElapsedMs = Math.max(0, now() - startedAt);
    if (pullLoopStopped || generation !== pullLoopGeneration) return;

    if (outcome === 'error') consecutiveFailures += 1;
    else consecutiveFailures = 0;

    const delayMs = pullNextDelayMs({
      outcome,
      consecutiveFailures,
      roundElapsedMs,
      random,
      config: {
        errorBackoffBaseMs: config.pullErrorBackoffBaseMs ?? 500,
        errorBackoffMaxMs: config.pullErrorBackoffMaxMs ?? 30_000,
        errorBackoffJitterRatio: config.pullErrorBackoffJitterRatio ?? 0.2,
        idleBackoffMinMs: config.pullIdleBackoffMinMs ?? 200,
        idleBackoffMaxMs: config.pullIdleBackoffMaxMs ?? 1_000,
      },
    });
    // 可观测性：每轮一行 debug（25s 长轮询节奏下可忽略），运维可据此区分
    // 「正常长轮询 0ms 续轮」与「退化快轮小退避 / 故障指数退避」。
    logger.debug?.(
      `[pull] outcome=${outcome} elapsed=${roundElapsedMs}ms ` +
        `failures=${consecutiveFailures} nextDelay=${delayMs}ms`,
    );
    scheduleNext(delayMs);
  }

  const firstTimer = scheduleNext(0);
  return firstTimer as NodeJS.Timeout;
}

/** E-07: 停止 pull 取件循环（main.ts gracefulShutdown 首步调用）。
 *
 *  两步都要做：① 清除已挂起的下一轮定时器；② abort 在飞的那一轮长轮询——
 *  否则服务端 25s 阻塞窗口内仍可能带回任务被领取，且进程要多挂至多 25s。
 *  第十一轮①增加世代号：即使 clearTimeout 与回调入队发生竞态，在飞轮次
 *  settle 后也会因世代不符而不再续轮（「清挂起轮次」的确定性保证）。 */
export function stopPullLoop(): void {
  pullLoopStopped = true;
  pullLoopGeneration += 1;
  if (pullLoopTimer) {
    clearTimeout(pullLoopTimer);
    pullLoopTimer = null;
  }
  if (pullAbortController) {
    pullAbortController.abort();
    pullAbortController = null;
  }
}
