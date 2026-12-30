/**
 * R100-N3 · 离线/恢复通知成对替换纯函数模型（按 R1 OfflineAlerts 范式）。
 *
 * 纯模块（不 import React / DOM）：所有判定可直接单测。
 *   - 90s 宽限：离线持续不足 graceMs 不弹通知，避免瞬时抖动打扰
 *   - 成对替换：恢复时先取消离线通知再显示恢复通知（单一 key，不堆叠）
 *   - token 竞态：晚到的 showSettled 若 token 已过期，返回 cancel 命令取消陈旧通知
 *   - 重复离线不重复堆叠：已有 offlineToken / postingToken 时不再发 show
 */

export const OFFLINE_GRACE_MS = 90_000;

export type OfflineAlertKind = 'offline' | 'recovery';

export type OfflineAlertCommand =
  | { type: 'show'; kind: OfflineAlertKind; token: number; replacesToken: number | null }
  | { type: 'cancel'; token: number };

export interface OfflineAlertsState {
  /** 当前是否处于离线/中断期 */
  outage: boolean;
  /** 本次中断首次观测时刻；null = 尚未开始宽限 */
  unreachableAt: number | null;
  /** 已发出的离线通知 token；null = 尚未弹出或已替换 */
  offlineToken: number | null;
  /** show 异步在途的 token；null = 无在途投递 */
  postingToken: number | null;
  /** 恢复通知 token；null = 无恢复通知 */
  recoveryToken: number | null;
  /** 单调递增 token 计数器 */
  nextToken: number;
}

export type OfflineAlertsEvent =
  | { type: 'disconnected'; at?: number }
  | { type: 'connected'; at?: number }
  | { type: 'check'; at?: number }
  | { type: 'showSettled'; token: number; shown: boolean; at?: number };

export function createOfflineAlertsState(): OfflineAlertsState {
  return {
    outage: false,
    unreachableAt: null,
    offlineToken: null,
    postingToken: null,
    recoveryToken: null,
    nextToken: 1,
  };
}

/** 距可弹出离线通知的剩余毫秒；null = 当前不该弹（未离线 / 已弹 / 在途）。 */
export function nextOfflineCheckIn(state: OfflineAlertsState, at: number, graceMs = OFFLINE_GRACE_MS): number | null {
  if (!state.outage || state.unreachableAt === null) return null;
  if (state.offlineToken !== null || state.postingToken !== null) return null;
  const remaining = state.unreachableAt + graceMs - at;
  return Number.isFinite(remaining) ? Math.max(0, remaining) : null;
}

/** 纯状态推进：返回新状态与需要执行的 show / cancel 命令。 */
export function stepOfflineAlerts(
  prev: OfflineAlertsState,
  event: OfflineAlertsEvent,
  at: number,
  graceMs: number = OFFLINE_GRACE_MS,
): { state: OfflineAlertsState; commands: OfflineAlertCommand[] } {
  const commands: OfflineAlertCommand[] = [];
  const now = Number.isFinite(event.at) ? (event.at as number) : at;

  if (event.type === 'disconnected') {
    if (prev.outage) {
      // 重复离线不重复堆叠：已有宽限/通知/在途投递时保持原状态
      return { state: prev, commands: [] };
    }
    return {
      state: {
        ...prev,
        outage: true,
        unreachableAt: now,
        offlineToken: null,
        postingToken: null,
        recoveryToken: null,
      },
      commands: [],
    };
  }

  if (event.type === 'check') {
    if (nextOfflineCheckIn(prev, now, graceMs) !== 0) return { state: prev, commands: [] };
    const token = prev.nextToken;
    return {
      state: {
        ...prev,
        postingToken: token,
        nextToken: token + 1,
      },
      commands: [{ type: 'show', kind: 'offline', token, replacesToken: null }],
    };
  }

  if (event.type === 'connected') {
    const replaced = prev.offlineToken ?? prev.postingToken;
    if (prev.offlineToken !== null) commands.push({ type: 'cancel', token: prev.offlineToken });
    if (prev.postingToken !== null) commands.push({ type: 'cancel', token: prev.postingToken });
    if (prev.recoveryToken !== null) commands.push({ type: 'cancel', token: prev.recoveryToken });
    const hadNotice = commands.length > 0;
    const token = prev.nextToken;
    if (hadNotice) {
      commands.push({ type: 'show', kind: 'recovery', token, replacesToken: replaced });
    }
    return {
      state: {
        ...prev,
        outage: false,
        unreachableAt: null,
        offlineToken: null,
        postingToken: null,
        recoveryToken: hadNotice ? token : null,
        nextToken: hadNotice ? token + 1 : prev.nextToken,
      },
      commands,
    };
  }

  // showSettled：按 token 判定是否仍为当前投递；过期 token 一律 cancel
  const token = event.token;
  // constant-time-exempt: 本地通知投递计数器 token（序号），非凭据
  if (token === prev.postingToken) {
    if (event.shown) {
      return {
        state: { ...prev, postingToken: null, offlineToken: token },
        commands: [],
      };
    }
    // 投递失败：重置宽限起点，等待下一次 check
    return {
      state: { ...prev, postingToken: null, unreachableAt: null },
      commands: [],
    };
  }
  // constant-time-exempt: 本地通知投递计数器 token（序号），非凭据
  if (token === prev.recoveryToken) {
    return { state: { ...prev, recoveryToken: null }, commands: [] };
  }
  // 旧 token（例如恢复前在途的离线投递晚到）⇒ 取消，防止堆叠
  return {
    state: prev,
    commands: event.shown ? [{ type: 'cancel', token }] : [],
  };
}
