/**
 * C5（Wave 30）SSE 降级**可见性** —— 纯函数状态机（无 React / 无 DOM / 无 IPC）。
 *
 * 缺口（r66 C5）：渲染层只有 `{ live, failures }`，主进程 `connection/reconnecting`
 * 帧里本就带着的 `attempt` / `delayMs`（指数退避 + 抖动，500ms → 5s）被直接丢掉；
 * 界面上没有任何「重连中 / 已降级为轮询」的表达——断网时同一个卡顿对应三种完全
 * 不同的处置（等 / 刷新 / 不管），用户一个线索都没有。
 *
 * **本模块只补可见性，绝不重写退避算法**：真正的退避在
 * `main/acf-console/employee-stream.ts` 的 `scheduleReconnect`（阈值/抖动/心跳判死都在
 * 主进程），这里只是把已经送达的 `attempt`/`delayMs` 记下来并按句读出。
 *
 * ## 状态语义（`StreamConnectionState`）
 *
 *   - `live`     已收到过 `synced`（重放边界已到）——与 `employee-stream-merge.ts`
 *                的 `EmployeeStreamHealth.live` **同一含义**，轮询兜底判据不变；
 *   - `failures` 连续失败次数——同上，语义不变（`connection.reconnecting` 帧 +1、
 *                订阅启动失败 +1、`synced` 归零）；
 *   - `phase`    最近一次 `connection` 帧的状态（`idle` = 还没收到过）；
 *   - `attempt`  主进程给的重连序号（缺省时退回自己的 `failures`）；
 *   - `delayMs`  主进程本次退避的等待时长（渲染层不用来计算退避，只用来显示「约 X 秒」）。
 *
 * ## 一行状态（`streamConnectionStatus`）的判据
 *
 *   1. `failures >= EMPLOYEE_STREAM_FALLBACK_FAILURES(3)` ⇒ **已降级**：
 *      「实时更新已暂停，正在定时刷新」。这正是 `shouldPollAfterStreamFailure` 为真
 *      且轮询兜底真的接管的那一刻；注意它单独取 `live === false` 时（首帧 synced 之前）
 *      也返回 true，**但那是正常的首次连接，不是降级**，所以这里额外要求 failures 阈值。
 *   2. `live === true && failures === 0` ⇒ **健康** ⇒ 返回 `null`（不占位）。
 *   3. 其余有失败（`failures > 0`）⇒ **重连中**：有 `delayMs` 说「约 X 秒」，没有就只说次数。
 *   4. 首连中（`failures === 0`、从未 synced）⇒ `null`（正常流程，不给噪声）。
 *
 * 恢复（`synced` 到达 → `markStreamSynced`）后 `live=true / failures=0 / phase='open'`，
 * 第 2 条命中，整行消失——不留「曾经断线」的历史噪声。
 */
import {
  EMPLOYEE_STREAM_FALLBACK_FAILURES,
  shouldPollAfterStreamFailure,
  type EmployeeStreamConnectionFrame,
} from './employee-stream-merge';
import { tStreamConnection } from './employee-stream-connection-texts';

/** 连接阶段（`idle` = 本会话还没收到过 `connection` 帧）。 */
export type StreamConnectionPhase = 'idle' | 'connecting' | 'open' | 'reconnecting';

/** 会话面持有的连接健康态（`live`/`failures` 供轮询判据，其余供显示）。 */
export interface StreamConnectionState {
  live: boolean;
  failures: number;
  phase: StreamConnectionPhase;
  attempt: number | null;
  delayMs: number | null;
}

/** 状态行的种类（`hidden` 不进 UI）。 */
export type StreamConnectionKind = 'reconnecting' | 'degraded';

/** 一行状态的渲染输入：受控 props（组件不自己取数）。 */
export interface StreamConnectionStatus {
  kind: StreamConnectionKind;
  tone: 'info' | 'warning';
  /** 已经本地化的一句话（组件直接渲染，不再拼串）。 */
  text: string;
  /** 说明性徽标文案（`重连中` / `定时刷新`）。 */
  badge: string;
  /** 重连序号（degraded 时为连续失败次数）；至少 1。 */
  attempt: number;
  /** 「约 X 秒」；未知（没有 delayMs）⇒ null（文案也随之省略秒数）。 */
  delaySeconds: number | null;
}

/** 状态行的测试锚（组件与 selftest 共用，改名即断言红）。 */
export const EMPLOYEE_STREAM_STATUS_TESTID = 'employee-session-stream-status';

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 失败次数归一：非数/负数 ⇒ 0，小数截断。 */
function failureCount(value: unknown): number {
  const parsed = finiteOr(value, 0);
  return parsed > 0 ? Math.trunc(parsed) : 0;
}

function normalizePhase(value: unknown): StreamConnectionPhase {
  return value === 'connecting' || value === 'open' || value === 'reconnecting' ? value : 'idle';
}

/** 重连序号：优先用主进程给的 attempt，否则退回自己的失败计数（至少 1）。 */
function attemptOf(attempt: unknown, failures: number): number {
  const parsed = finiteOr(attempt, 0);
  if (parsed > 0) return Math.max(1, Math.trunc(parsed));
  return Math.max(1, failures);
}

/**
 * `delayMs` → 「约 X 秒」：向上取整到整秒（500ms 说「约 1 秒」比说「约 0.5 秒」诚实：
 * 显示的是等待量级，不是精确倒计时）；非法/非正 ⇒ null。
 */
export function formatRetrySeconds(delayMs: unknown): number | null {
  if (typeof delayMs !== 'number' || !Number.isFinite(delayMs) || delayMs <= 0) return null;
  return Math.max(1, Math.ceil(delayMs / 1000));
}

/** 初始态：没连上、没失败、没有任何连接帧。 */
export function initialStreamConnectionState(): StreamConnectionState {
  return { live: false, failures: 0, phase: 'idle', attempt: null, delayMs: null };
}

/**
 * `synced` 到达 ⇒ 重放边界已到：`live = true`、连续失败归零、阶段记 `open`。
 * 这是「恢复后提示消失」的唯一入口。
 */
export function markStreamSynced(_state?: StreamConnectionState | null): StreamConnectionState {
  // 入参只为签名一致（调用点常写成 `setSse(markStreamSynced)`）；synced 之后一切归零。
  return {
    live: true,
    failures: 0,
    phase: 'open',
    attempt: null,
    delayMs: null,
  };
}

/** 订阅启动失败（桥缺失 / invoke 拒绝）：计一次失败，保留已有连接信息。 */
export function markStreamStartFailure(
  state: StreamConnectionState | null,
): StreamConnectionState {
  const current = state ?? initialStreamConnectionState();
  return { ...current, failures: failureCount(current.failures) + 1 };
}
/**
 * R79：服务端宣告流已失去上游（lost 帧）⇒ 立即按降级处理：live=false 且
 * failures 拉到轮询阈值，让 3s 轮询兜底接管（数据至少还能更新）；
 * 恢复由重连后的 synced（markStreamSynced）复位。
 */
export function markStreamInterrupted(
  state: StreamConnectionState | null,
): StreamConnectionState {
  const current = state ?? initialStreamConnectionState();
  return {
    ...current,
    live: false,
    failures: Math.max(failureCount(current.failures), EMPLOYEE_STREAM_FALLBACK_FAILURES),
  };
}

/**
 * 把 `connection` 帧记进状态。**只记不判**（不碰退避算法）。
 *
 *   - `reconnecting`：failures +1（轮询判据依赖它），记 attempt/delayMs；
 *   - `connecting`  ：记 attempt，保留上一次 delayMs（「第 N 次重连，约 X 秒」在
 *                     真正发请求的那几秒仍然成立）；`live` 不变（synced 才置真）；
 *   - `open`        ：清掉 attempt/delayMs（这轮退避结束了）。
 */
export function applyStreamConnectionFrame(
  state: StreamConnectionState | null,
  frame: EmployeeStreamConnectionFrame | null | undefined,
): StreamConnectionState {
  const current = state ?? initialStreamConnectionState();
  const phase = normalizePhase(frame?.state);
  if (phase === 'idle') return current;

  if (phase === 'reconnecting') {
    const failures = failureCount(current.failures) + 1;
    return {
      ...current,
      phase,
      failures,
      attempt: attemptOf(frame?.attempt, failures),
      delayMs: formatRetrySeconds(frame?.delayMs) === null
        ? null
        : finiteOr(frame?.delayMs, 0),
    };
  }
  if (phase === 'connecting') {
    return {
      ...current,
      phase,
      attempt: frame?.attempt === undefined
        ? current.attempt
        : attemptOf(frame.attempt, failureCount(current.failures)),
    };
  }
  // open
  return { ...current, phase, attempt: null, delayMs: null };
}

/**
 * 状态 → 一行文案；`null` 表示**不占位**（健康 / 正常首连）。
 * 纯函数：同样的状态恒得同样的结果，便于 selftest 逐值断言。
 */
export function streamConnectionStatus(
  state: StreamConnectionState | null | undefined,
): StreamConnectionStatus | null {
  const current = state ?? initialStreamConnectionState();
  const failures = failureCount(current.failures);
  const live = current.live === true;
  const phase = normalizePhase(current.phase);

  // 1. 轮询兜底已接管（shouldPollAfterStreamFailure && 连续失败到阈值）。
  //    阈值这一条不能省：`shouldPollAfterStreamFailure` 在「从未 synced」时也返回 true，
  //    那是首连的正常状态，报「已降级」就是假警报。
  if (
    failures >= EMPLOYEE_STREAM_FALLBACK_FAILURES &&
    shouldPollAfterStreamFailure({ live, failures })
  ) {
    return {
      kind: 'degraded',
      tone: 'warning',
      text: tStreamConnection('employee.stream.degraded'),
      badge: tStreamConnection('employee.stream.badge.degraded'),
      attempt: attemptOf(current.attempt, failures),
      delaySeconds: null,
    };
  }

  // 2. 恢复（synced 到达且没有再失败）→ 一行都不占。
  if (live && failures === 0) return null;

  // 3. 有失败 → 重连中。`open` 之后的瞬时窗口不显示秒数（那轮等待已经结束）。
  if (failures > 0) {
    const attempt = attemptOf(current.attempt, failures);
    const delaySeconds = phase === 'open' ? null : formatRetrySeconds(current.delayMs);
    return {
      kind: 'reconnecting',
      tone: 'info',
      text:
        delaySeconds === null
          ? tStreamConnection('employee.stream.reconnectingNoDelay', attempt)
          : tStreamConnection('employee.stream.reconnecting', attempt, delaySeconds),
      badge: tStreamConnection('employee.stream.badge.reconnecting'),
      attempt,
      delaySeconds,
    };
  }

  // 4. 首连中（没有任何失败）：不占位。
  return null;
}
