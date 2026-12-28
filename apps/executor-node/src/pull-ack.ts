/**
 * W39-4（W38 遗留 A）：pull 领取回执 `POST /api/executors/pull/ack` 的**执行器半边**。
 *
 * ## 补的是什么缺口
 *
 * 中台 W38-3 已就位端点 + 迁移 367 的两列（`task_executions."claimedAt"` /
 * `"claimedAttemptSeq"`）+ stale sweep 的两档判据（未 ack 过期 ⇒ 照旧重投；
 * 已 ack 超 2× 宽限 ⇒ **只收敛 FAILED、不重投**）。但**执行器侧没有任何调用方**
 * ——于是真实系统里 `claimedAttemptSeq` 永远是 NULL，「已 ack」这一档只有单测证据。
 *
 * 本模块就是那个调用方：`acceptExecution` 返回 200（该次执行**已被本机接受**）
 * 之后报一次。
 *
 * ## 三条硬约束（任务书给的语义，写死在这里便于回归）
 *
 * 1. **不影响执行**。回执是旁路：网络失败、404/409、载荷不合法、实现自身抛错，
 *    一律只 warn + 计数，**绝不向调用方抛**、不阻塞取件循环。调用点用
 *    fire-and-forget（`void`），迟到的回执没有补偿价值。
 * 2. **只发一次**。同一 `(executionId, attemptSeq)` 在一个进程生命周期内最多
 *    发一次（键含 attemptSeq：中台重新 claim 会自增它，那是**新一代**领取，应当
 *    再报；同代重投则不重复轰炸）。去重集合是**进程内**有界 FIFO——进程重启后
 *    可能再报一次，但端点本身幂等（同代重放 200 + changed=false），重复安全。
 * 3. **不猜服务端结论**。200 之外的 404（行不存在）/409（非 RUNNING、世代不符、
 *    不属于本执行器）各自计数并留日志，本地不做补偿：`task_executions` 的唯一
 *    权威在中台，执行器无权替它改判。
 *
 * ## 载荷 / 鉴权 / 身份（与 pull、heartbeat、callback 逐项同源）
 *
 *   · `address` = `executorAddressPublic || executorAddress`（同一取值口径）；
 *   · `deviceFingerprint` / `executorId` 缺省即省略（采集失败 ⇒ 服务端 legacy
 *     兜底，行为与引入前一致）；
 *   · 令牌由 `admin-client.post` 自动带（`Authorization: Bearer` +
 *     `X-Executor-Token`，含 401 自愈），与其余机器面调用同一认证通道。
 *
 * 走 `post` 而非 `request(... address)`：`x-executor-address` 头只对
 * `EXECUTOR_MACHINE_PATH_PATTERNS` 白名单里的路径生效，而 `/executors/pull/ack`
 * 目前**不在**白名单（`/executors/pull$` 是锚定的，不覆盖 `pull/ack`）——发头也
 * 会被忽略、退回 IP 桶。白名单补齐后应改成带头的调用（见本轮报告的装配点）。
 *
 * ## 刻意不做
 *
 *   · **push 模式不报**：push 派发走同一条 `acceptExecution`，但入口在 HTTP 路由
 *     （`routes/execute.ts`）。把回执挂在那里会让所有 push 行也带 ack，超出本切片
 *     的语义（本切片是「pull 领取回执」）；且 `execute.ts` 是全仓最大的文件之一，
 *     其 spec 面用局部 `admin-client` 替身，多一条出站调用会扩大假绿风险。
 *   · **不做本地重试/落盘重放**：回执丢了最坏退回「未 ack ⇒ 照旧重投」这一档，
 *     与引入本模块前的行为等价（不倒退）。为一条旁路回执引入持久队列不划算。
 */
import { post } from './admin-client';
import { unwrapAdminResponseData } from './admin-envelope';
import { config } from './config';
import { getDeviceFingerprint } from './device-identity';
import { getExecutorInstanceId } from './executor-instance-id';
import { logger } from './logger';

/** 回执端点（与 pull / heartbeat 同一台 admin、同一 per-executor 令牌）。 */
const PULL_ACK_PATH = '/api/executors/pull/ack';

/**
 * 出站超时。比 `DEFAULT_TIMEOUT_MS`(20s) 短：回执是旁路请求，一个挂死的
 * socket 不该占着出站池到 20s，而迟到的回执没有补偿价值。
 */
const PULL_ACK_TIMEOUT_MS = 10_000;

/**
 * 去重集合上限（有界 FIFO）。一次领取一条，1024 条覆盖长驻进程的在飞领取，
 * 又不给进程留无界内存（key 是 `executionId#attemptSeq`，单条几十字节）。
 */
const MAX_TRACKED_CLAIMS = 1024;

/** 回执入参：来自 pull 载荷 + 本地领取时刻。 */
export interface PullClaimAckInput {
  /** pull 载荷的 `task.executionId`。 */
  executionId: string;
  /** 中台派发世代（`ExecuteRequest.attemptSeq`）；缺席即无法上报（见 skipped）。 */
  attemptSeq: number | undefined;
  /** 本地领取时刻（epoch ms）；缺省取调用瞬间。 */
  claimedAt?: number;
}

/**
 * 单次回执的结论。
 *   · `sent`      中台 200（changed 与否看 PullAckStats.changed/idempotent）；
 *   · `duplicate` 同一 (executionId, attemptSeq) 本进程已报过，本次未发；
 *   · `skipped`   载荷不满足上报条件（无 executionId / 无合法 attemptSeq），本次未发；
 *   · `failed`    发出但没拿到 200（传输失败、404、409、其他状态码）。
 */
export type PullAckOutcome = 'sent' | 'duplicate' | 'skipped' | 'failed';

/** 计数快照。字段与"哪一档在堆积"一一对应，便于本地排障时区分成因。 */
export interface PullAckStats {
  /** 拿到 200 的次数（含幂等重放）。 */
  sent: number;
  /** 200 且 changed=true：真的写下了 claimedAt/claimedAttemptSeq。 */
  changed: number;
  /** 200 且 changed=false：同世代已 ack（幂等重放）。 */
  idempotent: number;
  /** 409（非 RUNNING / attemptSeq 不符 / 行不属于本执行器）。 */
  conflict: number;
  /** 404（执行行不存在）。 */
  notFound: number;
  /** 传输失败或未归类的状态码。 */
  failed: number;
  /** 载荷不满足上报条件，未发。 */
  skipped: number;
  /** 同一 claim 已报过，本次未发。 */
  duplicate: number;
}

const stats: PullAckStats = {
  sent: 0,
  changed: 0,
  idempotent: 0,
  conflict: 0,
  notFound: 0,
  failed: 0,
  skipped: 0,
  duplicate: 0,
};

/** 已报过的 claim 键（`executionId#attemptSeq`）。Set 的插入序即 FIFO 淘汰序。 */
const ackedClaims = new Set<string>();

/** attemptSeq 缺席只在进程内 warn 一次（否则旧中台下每秒一条噪声）。 */
let warnedMissingAttemptSeq = false;

export function getPullAckStats(): PullAckStats {
  return { ...stats };
}

/** Test hook：去重集合与计数都是模块级粘性状态（jest 模块注册表跨用例保留）。 */
export function resetPullAckStateForTest(): void {
  stats.sent = 0;
  stats.changed = 0;
  stats.idempotent = 0;
  stats.conflict = 0;
  stats.notFound = 0;
  stats.failed = 0;
  stats.skipped = 0;
  stats.duplicate = 0;
  ackedClaims.clear();
  warnedMissingAttemptSeq = false;
}

/** claim 键：世代进键 ⇒ 中台自增 attemptSeq 后是一次新的领取，应当再报。 */
function claimKey(executionId: string, attemptSeq: number): string {
  return `${executionId}#${attemptSeq}`;
}

/**
 * 记下这条 claim。返回 true = 本次第一次见（可以发）；false = 已报过（不再发）。
 * 先记账再发：即便发送中途失败，同一 claim 也不会被重复轰炸（"只发一次"是
 * 对回执这件事的上界，失败重试是运维/下一世代的事，不是本模块的事）。
 */
function markClaim(key: string): boolean {
  if (ackedClaims.has(key)) return false;
  ackedClaims.add(key);
  if (ackedClaims.size > MAX_TRACKED_CLAIMS) {
    const oldest = ackedClaims.values().next().value;
    if (typeof oldest === 'string') ackedClaims.delete(oldest);
  }
  return true;
}

/** 从 axios 错误里取 HTTP 状态码（`admin-client.request` 对确定性 4xx 原样上抛）。 */
function httpStatusOf(err: unknown): number | undefined {
  const status = (err as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof status === 'number' ? status : undefined;
}

/**
 * 上报一次「已领取」回执。**永不抛出、永不让调用方等待**（调用点 fire-and-forget）。
 *
 * 失败语义：只 warn + 计数。执行器的判断是"该次执行已被本机接受"，回执只是把
 * 这个事实告诉中台；告诉失败不改变事实，也不该影响执行。
 */
export async function sendPullClaimAck(input: PullClaimAckInput): Promise<PullAckOutcome> {
  try {
    const executionId =
      typeof input?.executionId === 'string' ? input.executionId.trim() : '';
    if (!executionId) {
      stats.skipped += 1;
      return 'skipped';
    }
    const attemptSeq = input.attemptSeq;
    if (
      typeof attemptSeq !== 'number' ||
      !Number.isInteger(attemptSeq) ||
      attemptSeq < 0
    ) {
      // 服务端 ackPullClaim 要求非负整数；本地先不浪费一跳。旧中台可能压根不发
      // 这个字段（协议里 attemptSeq 是可选的），那种部署下回执天然不可用。
      stats.skipped += 1;
      if (!warnedMissingAttemptSeq) {
        warnedMissingAttemptSeq = true;
        logger.warn(
          `[pull-ack] Execution ${executionId} carries no attemptSeq — pull claim ack stays off ` +
            '(admin predates the attemptSeq field; stale sweep falls back to the single-tier judgement)',
        );
      }
      return 'skipped';
    }
    const key = claimKey(executionId, attemptSeq);
    if (!markClaim(key)) {
      stats.duplicate += 1;
      return 'duplicate';
    }

    const address = config.executorAddressPublic || config.executorAddress;
    const fingerprint = getDeviceFingerprint();
    const reportedExecutorId = getExecutorInstanceId();
    const claimedAt =
      typeof input.claimedAt === 'number' && Number.isFinite(input.claimedAt) && input.claimedAt >= 0
        ? input.claimedAt
        : Date.now();

    const resp = await post(
      PULL_ACK_PATH,
      {
        address,
        executionId,
        attemptSeq,
        claimedAt,
        // 缺省即省略：采集失败时走服务端 legacy 兜底（与 pull / heartbeat 同口径）。
        deviceFingerprint: fingerprint ?? undefined,
        executorId: reportedExecutorId ?? undefined,
      },
      undefined,
      PULL_ACK_TIMEOUT_MS,
    );

    stats.sent += 1;
    const payload = unwrapAdminResponseData(resp?.data);
    if (payload?.changed === true) {
      stats.changed += 1;
    } else if (payload?.changed === false) {
      stats.idempotent += 1;
    }
    return 'sent';
  } catch (err: unknown) {
    const status = httpStatusOf(err);
    const message = err instanceof Error ? err.message : String(err);
    if (status === 409) {
      // 期到即散：任务已终态 / 中台已改判 / 换了世代 / 行不属于本执行器。
      stats.conflict += 1;
      logger.warn(
        `[pull-ack] Claim ack rejected (409) for execution ${input?.executionId} ` +
          `attemptSeq=${input?.attemptSeq}: ${message}`,
      );
    } else if (status === 404) {
      stats.notFound += 1;
      logger.warn(
        `[pull-ack] Claim ack rejected (404, execution row missing) for ${input?.executionId}: ${message}`,
      );
    } else {
      stats.failed += 1;
      logger.warn(
        `[pull-ack] Claim ack failed for execution ${input?.executionId} ` +
          `attemptSeq=${input?.attemptSeq}${status ? ` (HTTP ${status})` : ''}: ${message}`,
      );
    }
    return 'failed';
  }
}
