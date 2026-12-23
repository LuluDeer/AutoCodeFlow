/**
 * H8/I7：Inspector 文件树 / Git 视图的自动刷新判定。
 *
 * 纯函数模块（无 React/DOM 依赖），便于 selftest 直跑：
 *  - 只有可见窗口 + tree/git 子视图参与自动刷新，diff 是步骤对比，不轮询；
 *  - 最小间隔 + 单飞闸，防止 focus / visibilitychange / 可见轮询多路事件叠成请求风暴；
 *  - 手动刷新可 force 绕过最小间隔，但仍受单飞闸约束。
 */

export const REFRESH_ON_FOCUS_MIN_GAP_MS = 8_000;
export const REFRESH_VISIBLE_POLL_INTERVAL_MS = 30_000;

export interface RefreshGate {
  /** 最近一次允许/手动刷新的起点（ms 时间戳）；0 表示尚未刷新。 */
  lastAt: number;
  /** 是否有刷新在途。 */
  inFlight: boolean;
}

export function createRefreshGate(initialLastAt = 0): RefreshGate {
  return {
    lastAt: Number.isFinite(initialLastAt) && initialLastAt > 0 ? initialLastAt : 0,
    inFlight: false,
  };
}

/** 距上次刷新达到最小间隔才允许；首次（lastAt<=0）允许；时间倒流一律拒绝。 */
export function shouldRefreshOnFocus(
  now: number,
  lastAt: number,
  minGapMs: number = REFRESH_ON_FOCUS_MIN_GAP_MS,
): boolean {
  if (!Number.isFinite(now) || !Number.isFinite(lastAt) || !Number.isFinite(minGapMs)) return false;
  if (now < 0) return false;
  if (lastAt <= 0) return true;
  if (now < lastAt) return false;
  return now - lastAt >= Math.max(0, minGapMs);
}

export function isRefreshableView(visibility: string | null | undefined): boolean {
  return visibility === 'visible';
}

/** tree/git 才自动刷新；隐藏 / 离屏 / diff 一律不刷新。 */
export function isRefreshableSubview(
  subView: string | null | undefined,
  visibility: string | null | undefined,
): boolean {
  if (!isRefreshableView(visibility)) return false;
  return subView === 'tree' || subView === 'git';
}

/**
 * 申请一次刷新：在途跳过；未到最小间隔跳过；force 供手动刷新绕过间隔。
 * 申请成功立即写 lastAt，调用方在请求结束后调用 finishRefresh 释放单飞闸。
 */
export function tryBeginRefresh(
  gate: RefreshGate | null | undefined,
  now: number,
  minGapMs: number = REFRESH_ON_FOCUS_MIN_GAP_MS,
  force = false,
): boolean {
  if (!gate || gate.inFlight || !Number.isFinite(now)) return false;
  if (!force && !shouldRefreshOnFocus(now, gate.lastAt, minGapMs)) return false;
  gate.inFlight = true;
  gate.lastAt = now;
  return true;
}

export function finishRefresh(gate: RefreshGate | null | undefined): void {
  if (gate) gate.inFlight = false;
}

/** 手动刷新也推进防抖窗口，避免 focus/visible 事件紧接着再发一次。 */
export function markRefresh(gate: RefreshGate | null | undefined, now: number): void {
  if (!gate || !Number.isFinite(now)) return;
  gate.lastAt = now;
}
