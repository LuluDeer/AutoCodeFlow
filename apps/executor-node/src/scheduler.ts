import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { config, EXECUTOR_VERSION, PROTOCOL_VERSION } from './config';
import { logger } from './logger';
import { post } from './admin-client';
import { recordHeartbeat, isRegistrationConflictActive } from './heartbeat-state';
import { executorStartedAt, executorStartupId } from './startup-identity';
// ARCH-36（ADR-017 阶段 2）：设备指纹与 register 同源（同一 memo）。
import { getDeviceFingerprint } from './device-identity';
import { adoptExecutorTokenHash, unwrapAdminResponseData } from './admin-envelope';
// A7（第四轮审计）：磁盘水位随心跳透出（admin 既有 diskUsage 列，免迁移）。
import { diskUsagePercentOrNull } from './file-logger';
import { getOldestLogAtCached } from './oplog';
// R3-B（部署模型评审 2026-10-23 §4.3/§P5）：设备级应用版本事实随心跳上报。
import { collectDeployedAppsForHeartbeat } from './deployed-apps';
// P10（executor 包版本收敛）：已安装执行器包清单随心跳上报（失败语义与
// deployedApps 一致：扫描失败省略整键）。
import { collectInstalledPackages } from './installed-packages';
import { getExecutorInstanceId } from './executor-instance-id';
import { executorCapabilities } from './capabilities';
import {
  getReservedPullSlots,
  isExecutorDraining,
  markDrainedIfZero,
} from './drain-state';

// BUG-03: Use atomic operations to prevent race conditions in concurrent task counting
// SharedArrayBuffer allows atomic operations across threads, but for single-process Node.js
// we use a simple lock-free approach with Atomics for consistency
const sharedBuffer = new SharedArrayBuffer(4);
const runningCountArray = new Int32Array(sharedBuffer);

// R9: the process-life identity moved to startup-identity.ts (so
// middleware/auth.ts can send startupId in the token request without a
// scheduler <-> admin-client <-> auth import cycle). Re-exported here for
// existing importers (main.ts, specs).
export { executorStartedAt, executorStartupId };

export function getRunningCount(): number {
  return Atomics.load(runningCountArray, 0);
}

export function getRunningCountArray(): Int32Array {
  return runningCountArray;
}

export function incrementRunning(): void {
  Atomics.add(runningCountArray, 0, 1);
}

export function decrementRunning(): void {
  const prev = Atomics.sub(runningCountArray, 0, 1);
  const remaining = Math.max(0, prev - 1);
  markDrainedIfZero(Math.max(0, remaining - getReservedPullSlots()));
}

/**
 * NETOPT-9-7: bounded wait for the running-task ledger to reach zero.
 *
 * Used by main.ts after killRunningTaskProcesses() at grace expiry: the killed
 * processes' close → runTask catch → pushCallback chain needs a small window to
 * enqueue their terminal callbacks before stopCallbackThread()'s final
 * "queue empty → break" check, otherwise those callbacks are lost with the
 * process (parity with executor-python's await_background_tasks_after_kill,
 * QA8). Bounded so shutdown can never hang on a task whose ledger slot is
 * leaked.
 *
 * Exported (not private) so the wait itself is unit-testable with fake timers
 * + a mocked getRunningCount.
 */
export async function waitForRunningCountZero(
  maxWaitMs = 5_000,
  pollMs = 100,
): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  while (getRunningCount() > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return getRunningCount() === 0;
}

// For backward compatibility — use getRunningCount() directly for new code
export const runningCount = getRunningCount;  // alias to the function

// STALE-01: heartbeat enrichment providers. The live execution registry lives
// in routes/execute.ts which already imports this module — importing back
// would form a cycle, so the data owners register their getters here.
let runningExecutionIdsProvider: () => string[] = () => [];
let deadLetterCountProvider: () => number = () => 0;

/**
 * E-01-RPT（生产实证：RPA5「当前运行任务 1/10、活性上报 0 条」）：
 * pull 长轮询「已预留但尚未认领」的槽位数。
 *
 * 背景——为什么需要这个字段：E-01 让 pull 循环在发起 25s 长轮询**之前**先
 * 原子预留一个容量槽位（`pull.ts` 的 Atomics.add），预留计入同一个并发账本，
 * 因此 `runningTaskCount` 在长轮询窗口内诚实包含这个预留（这正是关闭
 * admin 超卖竞态窗口的机制本身，见 pull.ts 顶部注释）。
 *
 * 但 `runningExecutionIds` 来自**另一个账本**（`liveExecutions` Map，只有
 * 真正领取到的执行才有 id）。空闲执行器几乎始终处在长轮询窗口内，于是稳态
 * 下就是「runningTaskCount=1 + runningExecutionIds=[]」——两个数字都对，
 * 却度量了不同的东西：前者是**已占槽位**，后者是**在跑执行**。
 *
 * 后果（生产现象）：中台详情页把两者交叉核对，遂恒亮「活性上报 0 条，与运行
 * 计数 1 不一致」，并显示「当前运行任务 1/10」——而该设备上确实没有任何任务
 * 在跑。这不是计数泄漏，也不是卡住的任务，是 E-01 预留窗口的**上报口径缺失**。
 *
 * 修法：预留方（pull 循环）把「预留中」的槽位数单独上报，中台据此把
 * 「已占槽位」换算成「实际运行 = runningTaskCount − reservedSlots」，派发
 * 闸门仍读 runningTaskCount（E-01 的防超卖语义逐字节不变）。
 */
let pullReservedSlotsProvider: () => number = () => 0;

export function registerPullReservedSlotsProvider(fn: () => number): void {
  pullReservedSlotsProvider = fn;
}

/**
 * E-01-RPT: 预留槽位数上报前的防御性归一。
 *
 * 契约：非负整数。provider 异常/返回非法值一律收敛为 0（=「无预留」），
 * 而非让心跳失败——上报口径缺失只会让中台回落到旧的「按已占槽位显示」，
 * 而心跳失败会让 admin 判 OFFLINE，代价完全不成比例。
 *
 * 不在此处按 maxConcurrentTasks 钳制：该值随 /config/reload 热更，且
 * 单飞（pullInFlight）保证真值恒为 0 或 1；钳制只会掩盖 provider 的 bug。
 * admin 侧另有采纳域校验（越界 → 视同未上报，DB 值不动）。
 *
 * ## R59（2026-11-05）：自洽不变量 `0 <= reservedSlots <= runningTaskCount`
 *
 * 这两个上报字段是**同一份快照的两个投影**（预留 ⊆ 账本），中台唯一消费口径
 * 是 `实际运行 = runningTaskCount − reservedSlots`。旧实现只对预留值做了**下界**
 * 归一（非整数/负数/NaN/Infinity → 0），**没有上界**：provider 返回大于账本的
 * 脏值（账本已被消费或归还而 provider 粘住旧值）时原样出网 ⇒ 中台算出的
 * 「实际运行」变负数，与 runningExecutionIds 的交叉核对一并失真。服务端 R16
 * 只给 runningTaskCount 加了 `max(客户端, 在途)` 下限，reservedSlots 没有同样
 * 的兜底（R17 确认），故这条自洽**只能由上报方保证**。
 *
 * 取「夹紧」而非「拒绝上报」：字段必须恒存在（三态纪律——缺席 = 旧执行器未
 * 上报，中台会回落到更不精确的旧口径），丢键的代价大于夹紧；且心跳本体绝不
 * 因上报口径而失败（同 provider 抛错的取舍）。夹紧时 warn 暴露 provider 病态。
 */
function collectReservedSlots(runningTaskCount: number): number {
  let value: unknown;
  try {
    value = pullReservedSlotsProvider();
  } catch (err: unknown) {
    logger.warn(
      `pullReservedSlots provider failed; reporting 0: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return 0;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    logger.warn(
      `pullReservedSlots provider returned a non-integer (${String(value)}); reporting 0`,
    );
    return 0;
  }
  // R59: 上界夹紧——预留是账本的子集，报出比账本更大的预留会让中台算出负数
  // 「实际运行」。夹紧而不是丢弃：丢弃会退化成「未上报」的三态歧义。
  if (value > runningTaskCount) {
    logger.warn(
      `pullReservedSlots provider returned ${value} > runningTaskCount ${runningTaskCount}; ` +
        `clamping to ${runningTaskCount}`,
    );
    return runningTaskCount;
  }
  return value;
}

/** NETOPT-C P2-1: 心跳活性清单上限——与 admin E9 采纳域（maxConcurrentTasks
 *  ≤10000）对齐，保证容量上界内每个在跑执行都能进入 stale-sweep 存活宽限
 *  （旧 200 封顶在并发 >200 时让第 201+ 个 id 从 includes() 判据里消失）。 */
export const MAX_RUNNING_EXECUTION_IDS = 10_000;

export function registerRunningExecutionIdsProvider(fn: () => string[]): void {
  runningExecutionIdsProvider = fn;
}

export function registerDeadLetterCountProvider(fn: () => number): void {
  deadLetterCountProvider = fn;
}

// FR-13/FR-14（python_task_upload_and_multiversion, CONTRACT.md §2.3）：解释器
// 缓存池清单与 `runningExecutionIds`/`deadLetterCount` 同一 provider 模式。
//
// 为什么是 provider 而不是直接 import interpreters.ts：main.ts 需要在
// **首次 register 之前**接好数据源（python 侧 `register_interpreters_provider`
// 同理），这样首个 register 与首个 heartbeat 上报的是同一份快照，不会出现
// "注册说池为空、心跳说有 3.9"的自相矛盾窗口。
//
// 返回 Promise：探测需要 spawn uv（有界、带 TTL 缓存）。心跳是 async 的，
// await 它不会阻塞事件循环。
export interface ReportedInterpreter {
  version: string;
  path: string;
  available: boolean;
  discoveredAt: string;
}

let interpretersProvider: () => Promise<ReportedInterpreter[]> = async () => [];

export function registerInterpretersProvider(fn: () => Promise<ReportedInterpreter[]>): void {
  interpretersProvider = fn;
}

/**
 * provider 输出归一为契约形状的数组（CONTRACT.md §2.2）。
 *
 * 上报的是"能力快照"，**任何异常都不能让心跳失败**——那会让 admin 判执行器
 * OFFLINE，代价远大于少报一次清单。异常/非数组一律收敛为空数组，与 python 侧
 * `_collect_interpreters` 逐条对齐。
 */
async function collectInterpreters(): Promise<ReportedInterpreter[]> {
  let value: unknown;
  try {
    value = await interpretersProvider();
  } catch (err: unknown) {
    logger.warn(
      `interpreters provider failed; reporting an empty inventory: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return [];
  }
  if (!Array.isArray(value)) {
    logger.warn(`interpreters provider returned ${typeof value}, expected array`);
    return [];
  }
  // §2.2 结构校验：项缺 version / version 非 X.Y[.Z] → 整字段拒绝采纳（admin
  // 侧也会拒，但在这里先过滤掉脏项可以避免一个坏项废掉整份清单）。
  return value.filter(
    (item): item is ReportedInterpreter =>
      !!item &&
      typeof item === 'object' &&
      typeof (item as ReportedInterpreter).version === 'string' &&
      /^\d+\.\d+(\.\d+)?$/.test((item as ReportedInterpreter).version),
  );
}

/**
 * Measure actual CPU usage by sampling cpu times over 500ms.
 * os.loadavg() always returns [0,0,0] on Windows, so we use this instead.
 */
async function measureCpuUsage(): Promise<number> {
  return new Promise((resolve) => {
    const cpus1 = os.cpus();
    setTimeout(() => {
      const cpus2 = os.cpus();
      let idle = 0, total = 0;
      for (let i = 0; i < cpus1.length; i++) {
        const t1 = cpus1[i].times;
        const t2 = cpus2[i].times;
        const idleDiff = t2.idle - t1.idle;
        const totalDiff =
          (t2.user - t1.user) +
          (t2.nice - t1.nice) +
          (t2.sys - t1.sys) +
          (t2.idle - t1.idle) +
          (t2.irq - t1.irq);
        idle += idleDiff;
        total += totalDiff;
      }
      const usage = total > 0 ? ((total - idle) / total) * 100 : 0;
      resolve(Math.round(usage * 100) / 100);
    }, 500);
  });
}

// EXE-VER-1: 版本漂移告警节流状态——同一次不合规期最多每 10 分钟 warn 一条。
const VERSION_DRIFT_WARN_INTERVAL_MS = 10 * 60 * 1000;
let lastVersionDriftWarnAt = 0;

function warnVersionDriftThrottled(minVersion: string): void {
  const now = Date.now();
  if (now - lastVersionDriftWarnAt < VERSION_DRIFT_WARN_INTERVAL_MS) return;
  lastVersionDriftWarnAt = now;
  logger.warn(
    `Version drift: executor ${EXECUTOR_VERSION} is below the admin-required minimum ${minVersion} ` +
      `(EXECUTOR_MIN_VERSION). New task dispatch may be refused for this executor — ` +
      `upgrade by re-running the install command or downloading the latest executor artifact.`,
  );
}

export function resetVersionDriftWarnStateForTest(): void {
  lastVersionDriftWarnAt = 0;
}

async function sendHeartbeat() {
  try {
    const cpuUsage = await measureCpuUsage();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const memUsage = ((totalMem - freeMem) / totalMem) * 100;

    // OPS-03: generate trace ID for heartbeat
    const traceId = randomUUID();

    logger.info(`[${traceId}] Sending heartbeat`);
    const runningIds = runningExecutionIdsProvider();
    if (runningIds.length > MAX_RUNNING_EXECUTION_IDS) {
      logger.warn(
        `runningExecutionIds exceeds heartbeat cap ${MAX_RUNNING_EXECUTION_IDS} (${runningIds.length} running) — overflow ids lose stale-sweep grace`,
      );
    }
    // R59（2026-11-05）：心跳里的 `runningTaskCount` 与 `reservedSlots` 必须是
    // **同一份快照**（预留 ⊆ 账本），否则两个字段各自读一次账本就可能发出
    // 自相矛盾的载荷。这里先取一次账本，并做下界归一（账本理论上只会是
    // 非负整数，但一次 double-decrement 的泄漏会让它变负——上报负数任务
    // 毫无意义，且服务端 `max(客户端, 在途)` 会把负数当"有效低值"采纳）。
    const runningTaskCountSnapshot = Math.max(0, getRunningCount());
    const resp = await post('/api/executors/heartbeat', {
      address: config.executorAddressPublic || config.executorAddress,
      cpuUsage,
      memUsage,
      // R59: 与 reservedSlots 同源快照（见下方注释与 collectReservedSlots 头注）。
      runningTaskCount: runningTaskCountSnapshot,
      // STALE-01: admin 的 stale sweep 据此跳过"回调只是迟到"（重试退避、
      // 同任务排队）的执行，避免误判失败+提前释放容量。上限与 E9 对齐（见
      // MAX_RUNNING_EXECUTION_IDS），deadLetterCount 暴露落盘回调积压。
      runningExecutionIds: runningIds.slice(0, MAX_RUNNING_EXECUTION_IDS),
      // E-01-RPT（生产实证：RPA5「当前运行任务 1/10、活性上报 0 条」）：
      // runningTaskCount 含 pull 长轮询「预留中」的槽位（E-01 防超卖机制），
      // 而 runningExecutionIds 只含真正领取到的执行——空闲执行器稳态下
      // 恒为「1 + []」，中台详情页因此恒亮「不一致」告警。此处把预留数单独
      // 上报，中台即可算出「实际运行 = runningTaskCount − reservedSlots」。
      //
      // 语义红线：**始终发送该字段**（含 0），与 runningExecutionIds 同款
      // 三态纪律——`0` = 已上报且无预留，字段缺席 = 旧版执行器未上报（中台
      // 回落到「按已占槽位显示」的旧口径，行为与引入前逐字节一致）。
      // R59: 形参是同源账本快照 ⇒ 载荷恒满足 `0 <= reservedSlots <= runningTaskCount`。
      reservedSlots: collectReservedSlots(runningTaskCountSnapshot),
      deadLetterCount: deadLetterCountProvider(),
      // A7（第四轮审计）：磁盘水位透出（0-100）。admin 侧 diskUsage 列既有
      // 白名单采纳环直接落库，无需新迁移。三态纪律与 reservedSlots 同款：
      // 计量失败返回 null → `?? undefined` → JSON 序列化丢键 =「未上报」
      // （admin 保留 DB 旧值），不会把失败的计量伪装成「0% 无压力」。
      diskUsage: diskUsagePercentOrNull() ?? undefined,
      // FR-13/FR-14（CONTRACT.md §2.3）：解释器缓存池清单。**始终发送该字段**
      // （哪怕为空数组）——`[]` 表示"已上报且池为空"，而字段缺席表示"旧执行器
      // 未上报"（admin 按 ["3.12"] 兜底）。本执行器是能上报的新版本，池为空是
      // 真实事实，不该让 admin 用兜底值去猜，否则一个声明 3.12 的任务会被派到
      // 池里根本没有 3.12 的执行器上。provider 走 WS3 的 TTL 探测缓存，
      // 心跳路径零 uv 进程开销（NFR-10）。
      interpreters: await collectInterpreters(),
      // R3-B（部署模型评审 2026-10-23 §4.3/§P5）：设备级应用版本事实（本机
      // apps/ 的 current/保留版本清单）。纯附加可选键——扫描失败 → undefined
      // （JSON 序列化丢键 =「未上报」，admin 保留旧值），绝不阻塞或弄挂心跳
      // 本体；与 interpreters 的「失败收敛空数组」刻意不同：apps/ 不可读时
      // 我们不知道有没有应用，空数组会把「未知」伪装成「无应用」。
      deployedApps: collectDeployedAppsForHeartbeat(),
      // P10（executor 包版本收敛）：已安装执行器包清单（本机
      // .pkg-updates/manifests/*.json 扫描，事实源是 update-package.ts 在
      // checksum 验证通过后落盘的 manifest）。键省略语义与 deployedApps 一致：
      // 扫描失败 → undefined（JSON 序列化丢键 =「未上报」，admin 保留旧值），
      // 绝不阻塞或弄挂心跳本体；[] 则是「已上报且无安装包」的真事实。
      installedPackages: collectInstalledPackages(),
      // E9: 上报当前并发上限，admin 容量核算不再依赖注册期快照；读 config
      // 对象属性，/config/reload 热更 maxConcurrentTasks 后下个心跳即回传新值。
      maxConcurrentTasks: config.maxConcurrentTasks,
      restartedAt: executorStartedAt,
      startupId: executorStartupId,
      // ARCH-36（ADR-017 阶段 2）：稳定设备指纹随心跳一并回传。register 已
      // 落库过，此处是幂等重传（memo 命中，纯内存读取，零进程开销）；价值在于
      // 「注册时数据目录恰好只读、之后恢复」的场景能自愈，以及 admin 侧可比较
      // 注册期与心跳期是否一致（不一致 = 盐文件被换/工作目录改了）。
      deviceFingerprint: getDeviceFingerprint() ?? undefined,
      // EXE-VER-1: 版本随心跳上报（可选字段），中心端 EXECUTOR_MIN_VERSION
      // 门禁开启时在响应中回显 versionCompliant（见下方消费）。
      version: EXECUTOR_VERSION,
      // PROTOCOL-VER（B-3/U-2）：协议版本随心跳回传（与 register 同源），
      // 中台可据此在心跳路径同样做兼容性分支。
      protocolVersion: PROTOCOL_VERSION,
      // 结构化能力清单 + 运行时代名词（与 register 同源；沙箱按本机配置）。
      capabilities: executorCapabilities(config.taskSandbox),
      // 工单 11 / ADR-017 §3：注册后持久化的行 id，供中台在同址多行 + 指纹
      // 歧义时按行定位；本地无记录时键省略（undefined → JSON 丢键）。
      executorId: getExecutorInstanceId() ?? undefined,
      // 方案 b（协议 v8，接管自愈死锁修复）：/token 409 慢性冲突自报。
      // 语义「自最近一次 409 起持续至成功取回 token」（写方 auth.ts 的
      // recordTokenConflict / clearTokenConflict，读方
      // isRegistrationConflictActive——/health 同源，纯内存读取零开销）。
      // 三态纪律：**恒发送**（含 false——false = 「当前无冲突」的真事实，
      // 与 deployedApps 的 [] 同口径；键缺席 = 未上报，是旧执行器 / python
      // 的合法形态）。中台消费判据：true 且心跳指纹与行已存真实指纹错位
      // → 活性四列不登记（心跳不再把冲突行保持 ONLINE，接管窗得以打开）。
      // 详见 protocol.json compatibilityMatrix v8 条目。
      registrationConflict: isRegistrationConflictActive(),
      // S4-C4（协议 v9，沙箱姿态在控制面可见）：本机的**任务沙箱姿态**。
      //
      // 为什么必须上报：`TASK_SANDBOX` 此前只在本地读一次（config.ts 的
      // taskSandbox），控制面完全不知道某台机器是否在 fail-closed 沙箱里——
      // 「默认关」是运维的**显式取舍**还是**疏忽**，在控制面上不可区分，安全
      // 评审只能 SSH 上机看环境变量。
      //
      // 三态纪律（**恒发送**，含空串——与 registrationConflict 同款口径）：
      //   · `'bwrap'` = 已上报且在沙箱里（bubblewrap 只读 rootfs + user ns）；
      //   · `''`      = 已上报且**直跑**（未沙箱）——空串是**一个真值**，
      //                  不是「没上报」；
      //   · 键缺席   = 未上报，只可能来自旧执行器（升级期新旧并存）或非法上报，
      //                  中台按「未上报」处理。
      // 换句话说：**缺席 ≠ 直跑**——把缺席读成直跑就退回「看不出来」的原状。
      //
      // 归一口径：config.taskSandbox 已 trim + toLowerCase；执行路径只认
      // 'bwrap'（routes/execute.ts 的 buildTaskSandboxArgv），其余取值一律
      // 直跑，故这里报 '' 是**诚实**的（不是「猜」）。协议取值域只有 '' 与
      // 'bwrap'，见 protocol.json compatibilityMatrix v9。
      taskSandbox: config.taskSandbox === 'bwrap' ? 'bwrap' : '',
      // Wave 41 Slice F (F-2): log retention policy & oldest retained log mtime (cached 60s).
      logRetentionDays: config.logRetentionDays,
      oldestLogAt: getOldestLogAtCached(path.resolve(path.join(config.workDir, 'logs'))),
      draining: isExecutorDraining(),
    });
    // R9 (round-8 P1 W3): the heartbeat response echoes admin's current
    // stored tokenHash (same adoption as register/POST /token), so the
    // per-execution callback HMAC secret stays in sync with admin-side
    // rotations without waiting for a re-register.
    adoptExecutorTokenHash(resp?.data);
    // EXE-VER-1: 版本漂移提醒——门禁开启且本执行器版本低于下限时，admin 在
    // 响应里回显 versionCompliant=false。10 分钟节流防 30s 心跳刷屏；升级
    // 执行器（重装 artifact）后响应回到 true，日志自然静默。
    const heartbeatPayload = unwrapAdminResponseData(resp?.data);
    if (heartbeatPayload && heartbeatPayload.versionCompliant === false) {
      warnVersionDriftThrottled(String(heartbeatPayload.minVersion ?? ''));
    }
    logger.info(`[${traceId}] Heartbeat succeeded`);
    recordHeartbeat(true);
  } catch (err: unknown) {
    logger.warn(`Heartbeat failed: ${err instanceof Error ? err.message : String(err)}`);
    recordHeartbeat(false);
  }
}

/**
 * 2026-12-03（第十一轮②）：心跳节拍抖动（**单侧提前**，0..ratio）。
 *
 * 为什么不是双侧：`startHeartbeat` 是 1s ticker + elapsed 判定，判定必须
 * **绝不晚于**基准周期——admin 的 stale 判定是 `heartbeatIntervalSeconds` 的
 * 固定倍数，任何「比基准晚」的抖动都会缩小安全余量（30s 心跳若抖到 33s，
 * admin 的 3× 窗口实际只剩 2.7×）。因此只提前、不推迟：阈值 ∈
 * [base*(1-ratio), base]，默认 10% = 27–30s；ratio 由 config 钳在 0..0.5，
 * 永远不可能变成 1s 心跳或长停；ratio=0 时与旧行为逐字节一致。
 *
 * 随机源可注入：测试用 0/1 可验证上下界；生产 Math.random。
 */
export function jitteredHeartbeatIntervalMs(
  baseMs: number,
  jitterRatio: number,
  random: () => number,
): number {
  const safeBase = Math.max(1, baseMs);
  const ratio = Math.min(Math.max(Number.isFinite(jitterRatio) ? jitterRatio : 0, 0), 0.5);
  const factor = 1 - Math.min(Math.max(random(), 0), 1) * ratio;
  return Math.max(1, Math.round(safeBase * factor));
}

export interface HeartbeatOptions {
  /** [0,1) 均匀随机源；测试注入以钉死抖动（生产默认 Math.random）。 */
  random?: () => number;
}

export function startHeartbeat(options: HeartbeatOptions = {}) {
  // Poll once per second so hot-reloaded intervals take effect without
  // rebuilding the timer; main.ts can still stop it with clearInterval.
  const random = options.random ?? Math.random;
  let lastHeartbeatAt = Date.now();
  let heartbeatInFlight = false;
  let sampledIntervalMs = config.heartbeatIntervalSeconds * 1000;
  let sampledJitterRatio = config.heartbeatJitterRatio ?? 0.1;
  // P2 fix: sample nextHeartbeatDelayMs ONCE per completed heartbeat cycle
  // instead of re-rolling every 1s tick (which skewed firing heavily toward the
  // lower jitter bound). Resample immediately if hot-reload changes interval/ratio.
  let nextHeartbeatDelayMs = jitteredHeartbeatIntervalMs(
    sampledIntervalMs,
    sampledJitterRatio,
    random,
  );
  const resampleNextDelay = (intervalMs: number, jitterRatio: number) => {
    sampledIntervalMs = intervalMs;
    sampledJitterRatio = jitterRatio;
    nextHeartbeatDelayMs = jitteredHeartbeatIntervalMs(intervalMs, jitterRatio, random);
  };
  return setInterval(async () => {
    const intervalMs = config.heartbeatIntervalSeconds * 1000;
    const jitterRatio = config.heartbeatJitterRatio ?? 0.1;
    if (intervalMs !== sampledIntervalMs || jitterRatio !== sampledJitterRatio) {
      resampleNextDelay(intervalMs, jitterRatio);
    }
    if (heartbeatInFlight || Date.now() - lastHeartbeatAt < nextHeartbeatDelayMs) {
      return;
    }

    lastHeartbeatAt = Date.now();
    heartbeatInFlight = true;
    try {
      await sendHeartbeat();
    } finally {
      heartbeatInFlight = false;
      resampleNextDelay(
        config.heartbeatIntervalSeconds * 1000,
        config.heartbeatJitterRatio ?? 0.1,
      );
    }
  }, 1000);
}
