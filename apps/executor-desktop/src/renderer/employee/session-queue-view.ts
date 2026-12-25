/**
 * C10（Wave 32）：员工会话面「为什么还没开始跑」的**成因行**（纯判定 + 桥读取）。
 *
 * ## 数据源
 *
 * 中台 `GET /agent/sessions/:id/queue`（归属校验与 detail 同口径，非本人同形 404），
 * 经主进程桥 `window.electronAPI.acfConsole.employeeSessionQueue({ sessionId })` 取回。
 * 六个字段（`hasLiveJob` / `jobState` / `backlogged` / `stalledReason` / `degraded` /
 * `workersKnown`）在服务端已经算完 —— 本模块**不重新判定**，只把事实翻成一行话。
 *
 * ## 三态纪律（本模块唯一的实质工作）
 *
 * · **桥缺失 / IPC 失败 / 形状不认识** ⇒ `failed` ⇒ 显示「队列状态未知」，
 *   绝不退化成「正在排队」或「队列里没有它的任务」——两者都是假事实；
 * · **degraded 或 workers 未知** ⇒ 同样「未知」（服务端说了这次读数不完整）；
 * · **缺字段** ⇒ 形状不认识（`sessionQueueFactsOf` 返回 null），**不**用 false 顶替。
 *
 * ## 为什么只有 `pending` / `waiting_input` 出海
 *
 * `running` 正在跑、终态已经结束，都不需要「为什么还没开始」。而 `waiting_input`
 * 会话在队列里**本来就不该有** job（等的是审批），所以「没有活 job」不出线——
 * 只在「它其实还在队列里」「队列拉闸了」「读不到」三种**有信息量**的情况下说话。
 *
 * ## 不出现任何全局数字
 *
 * 普通用户拿到的 `/queue` 里没有「全局在排队多少」这类量，本模块也不显示位置/名次；
 * 单位永远是「这个会话」。
 */
import type { SessionQueueTextKey } from './session-queue-texts';

/** 成因闭集（与服务端 `stalledReason` 的枚举逐字一致）。 */
export type SessionQueueStallReason = 'paused' | 'no-worker' | 'idle-stuck';

const STALL_REASONS: readonly SessionQueueStallReason[] = ['paused', 'no-worker', 'idle-stuck'];

/** 中台 `/queue` 的六个事实（已归一）。 */
export interface EmployeeSessionQueueFacts {
  /** 可能仍会被 worker 消费。⚠️ 服务端读不到时按 fail-safe 返回 true ⇒ 必须结合 degraded 读。 */
  hasLiveJob: boolean;
  /** 初始 job 的原始状态（诊断用；不能单独拿来判积压）。 */
  jobState: string | null;
  /** `pending` 且没有活 job ⇒ 没有任务会再消费它。 */
  backlogged: boolean;
  /** 全局结构性成因（`degraded` 时服务端一律给 null）。 */
  stalledReason: SessionQueueStallReason | null;
  /** 本次读数不完整 ⇒ 一律显示「未知」。 */
  degraded: boolean;
  /** workers 是否读到了；false ⇒ 「没有 worker」不是事实。 */
  workersKnown: boolean;
}

/** 允许出成因行的会话状态（终态/运行中不需要）。 */
export const SESSION_QUEUE_STATUSES: readonly string[] = ['pending', 'waiting_input'];

/**
 * 成因行的重读间隔（比 detail 的 3s 轮询慢一档）。
 *
 * 这条是**诊断**信息：队列状态变化的时间尺度是「分钟」，不是「秒」；而一次 `/queue`
 * 在服务端要问 6 个队列观测量 + 一次租约扫描 ⇒ 跟着 3s 轮询会把诊断面变成负载。
 */
export const QUEUE_FACTS_POLL_MS = 15_000;

/** `{ok,data}` / `{ok:false,error}` 包络拆开；非包络按原值（兼容主进程直接回视图）。 */
function envelopeData(raw: unknown): unknown {
  if (raw !== null && typeof raw === 'object' && 'ok' in raw) {
    const env = raw as { ok?: unknown; data?: unknown };
    return env.ok === true ? env.data : null;
  }
  return raw;
}

/**
 * 任意入参 → 事实；形状不认识 ⇒ `null`（未知）。
 *
 * 四个布尔位**全部必填**：少一个就没法区分「没有」与「读不到」，此时唯一诚实的
 * 输出是「未知」。成因码给了不认识的字符串也按形状不认识处理（**不**当成 null，
 * 那会读成「没停摆」）。
 */
export function sessionQueueFactsOf(raw: unknown): EmployeeSessionQueueFacts | null {
  const value = envelopeData(raw);
  if (value === null || typeof value !== 'object') return null;
  const rec = value as Record<string, unknown>;
  if (
    typeof rec.hasLiveJob !== 'boolean' ||
    typeof rec.backlogged !== 'boolean' ||
    typeof rec.degraded !== 'boolean' ||
    typeof rec.workersKnown !== 'boolean'
  ) {
    return null;
  }
  const stalled = rec.stalledReason;
  let stalledReason: SessionQueueStallReason | null = null;
  if (stalled !== null && stalled !== undefined) {
    if (typeof stalled !== 'string' || !STALL_REASONS.includes(stalled as SessionQueueStallReason)) {
      return null;
    }
    stalledReason = stalled as SessionQueueStallReason;
  }
  return {
    hasLiveJob: rec.hasLiveJob,
    jobState: typeof rec.jobState === 'string' ? rec.jobState : null,
    backlogged: rec.backlogged,
    stalledReason,
    degraded: rec.degraded,
    workersKnown: rec.workersKnown,
  };
}

/** preload 的 `acfConsole.employeeSessionQueue` 桥（可缺省）。 */
export interface EmployeeSessionQueueBridge {
  employeeSessionQueue?: (input: { sessionId: string }) => Promise<unknown>;
}

function bridge(): EmployeeSessionQueueBridge | null {
  if (typeof window === 'undefined') return null;
  const host = (window as unknown as { electronAPI?: { acfConsole?: Record<string, unknown> } })
    .electronAPI;
  const candidate = host?.acfConsole;
  if (candidate === null || typeof candidate !== 'object') return null;
  return candidate as EmployeeSessionQueueBridge;
}

/** 一次读取的结果：`failed` 与「还没读」必须分开（前者才显示「未知」）。 */
export interface EmployeeSessionQueueProbe {
  facts: EmployeeSessionQueueFacts | null;
  failed: boolean;
}

/** 读一次 `/queue`；任何失败都归一成 `failed: true` + `facts: null`（不抛、不伪造）。 */
export async function readEmployeeSessionQueue(sessionId: string): Promise<EmployeeSessionQueueProbe> {
  const fn = bridge()?.employeeSessionQueue;
  if (typeof fn !== 'function') return { facts: null, failed: true };
  try {
    const facts = sessionQueueFactsOf(await fn({ sessionId }));
    return facts ? { facts, failed: false } : { facts: null, failed: true };
  } catch {
    return { facts: null, failed: true };
  }
}

/** 成因行的六种状态（前四种是「有信息量」的结论，后两种是「说不出来」）。 */
export type SessionQueueLineState =
  | 'queued'
  | 'lost'
  | 'paused'
  | 'no-worker'
  | 'idle'
  | 'unknown';

export interface SessionQueueLine {
  state: SessionQueueLineState;
  textKey: SessionQueueTextKey;
  tone: 'info' | 'warning' | 'neutral';
}

export interface SessionQueueLineInput {
  status: string | null;
  facts: EmployeeSessionQueueFacts | null;
  /** 本次读取失败（桥缺失/IPC 失败/形状不认识）。 */
  failed: boolean;
}

/**
 * 事实 → 成因行（`null` = 不占位）。
 *
 * 判定顺序（**结构成因优先于单会话成因**）：读不到 ⇒ 结构性拉闸 ⇒ 积压 ⇒ 排队。
 * 理由：队列被暂停/没人消费时，即便这个会话的 job 丢了，先修结构才有意义
 * （重新入队也只会继续躺在那里）。
 */
export function deriveSessionQueueLine(input: SessionQueueLineInput): SessionQueueLine | null {
  const { status, facts, failed } = input;
  if (!status || !SESSION_QUEUE_STATUSES.includes(status)) return null;
  if (failed || facts === null || facts === undefined) {
    return failed
      ? { state: 'unknown', textKey: 'employee.queue.unknown', tone: 'neutral' }
      : null;
  }
  // 服务端说这次读数不完整，或 workers 没读到 ⇒ 一律「未知」：
  // 既不敢报成因，也不敢说「正在排队」。
  if (facts.degraded || !facts.workersKnown) {
    return { state: 'unknown', textKey: 'employee.queue.unknown', tone: 'neutral' };
  }
  if (facts.stalledReason === 'paused') {
    return { state: 'paused', textKey: 'employee.queue.paused', tone: 'warning' };
  }
  if (facts.stalledReason === 'no-worker') {
    return { state: 'no-worker', textKey: 'employee.queue.noWorker', tone: 'warning' };
  }
  if (facts.stalledReason === 'idle-stuck') {
    return { state: 'idle', textKey: 'employee.queue.idle', tone: 'warning' };
  }
  if (facts.backlogged) {
    return { state: 'lost', textKey: 'employee.queue.lost', tone: 'warning' };
  }
  if (facts.hasLiveJob) {
    return { state: 'queued', textKey: 'employee.queue.queued', tone: 'info' };
  }
  // 没有活 job 也不积压：`waiting_input` 等审批本来就如此 ⇒ 不说话（不制造假警报）。
  return null;
}
