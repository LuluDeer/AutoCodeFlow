/**
 * A4：conversation 实宽 → 自动收起纯状态机（无 DOM / 无 React / 无 Electron）。
 *
 * 口径：
 * - 实宽 < 480：自动收起右侧 Inspector；实宽 < 360：自动收起工作台会话栏。
 * - 只缩不自动恢复：因实宽自动收起后 collapsed + latched 保持，拉宽窗口不会把面板弹回来；
 *   latch 只在 noteManualRestore()（用户手动点击开关）时解除。
 * - 回差：折叠后必须先回到 阈值 + HYSTERESIS 以上才重新武装（armed），随后再跌破阈值
 *   才会再次触发。手动恢复后同样要重新跨过回差带才能再次触发，阈值附近抖动不会反复收。
 * - 坏宽（非 number / NaN / Infinity / 负数）原样返回 state 引用，不触发任何变化。
 */

export type AutoCollapseTarget = 'inspector' | 'sidebar';

export const CONVERSATION_AUTO_COLLAPSE_INSPECTOR_PX = 480;
export const CONVERSATION_AUTO_COLLAPSE_SIDEBAR_PX = 360;

/** 回差带宽：重新武装要回到 阈值 + HYSTERESIS 及以上。 */
export const HYSTERESIS = 24;
export const CONVERSATION_AUTO_COLLAPSE_HYSTERESIS = HYSTERESIS;

export interface AutoCollapseTargetState {
  /** 是否已因实宽自动收起（latch 期间一直为 true）。 */
  collapsed: boolean;
  /** 锁存：只有 noteManualRestore 才能解除；加宽不自动恢复。 */
  latched: boolean;
  /** 已跨过回差带重新武装，下一次跌破阈值可再次触发。 */
  armed: boolean;
}

export interface AutoCollapseState {
  /** 最近一次有效实宽；尚未测量为 null。 */
  width: number | null;
  inspector: AutoCollapseTargetState;
  sidebar: AutoCollapseTargetState;
}

const AUTO_COLLAPSE_TARGETS: readonly AutoCollapseTarget[] = ['inspector', 'sidebar'];

export function autoCollapseThresholdOf(target: AutoCollapseTarget): number {
  return target === 'inspector'
    ? CONVERSATION_AUTO_COLLAPSE_INSPECTOR_PX
    : CONVERSATION_AUTO_COLLAPSE_SIDEBAR_PX;
}

export function autoCollapseRearmAtOf(target: AutoCollapseTarget): number {
  return autoCollapseThresholdOf(target) + HYSTERESIS;
}

export function initialAutoCollapseState(): AutoCollapseState {
  return {
    width: null,
    inspector: { collapsed: false, latched: false, armed: true },
    sidebar: { collapsed: false, latched: false, armed: true },
  };
}

export function isAutoCollapsed(state: AutoCollapseState, target: AutoCollapseTarget): boolean {
  return state[target].collapsed;
}

export function isAutoCollapseLatched(state: AutoCollapseState, target: AutoCollapseTarget): boolean {
  return state[target].latched;
}

export function isAutoCollapseArmed(state: AutoCollapseState, target: AutoCollapseTarget): boolean {
  return state[target].armed;
}

function nextTargetState(
  current: AutoCollapseTargetState,
  width: number,
  threshold: number,
): AutoCollapseTargetState {
  let next = current;
  if (!current.armed && width >= threshold + HYSTERESIS) {
    next = { ...next, armed: true };
  }
  if (width < threshold && !next.latched && next.armed) {
    next = { ...next, collapsed: true, latched: true, armed: false };
  }
  return next;
}

/**
 * 喂入一次 conversation 实宽读数。纯函数：不改入参、无副作用；
 * 无状态变化时返回原 state 引用（组件可据此跳过 setState）。
 */
export function applyConversationWidth(state: AutoCollapseState, width: number): AutoCollapseState {
  if (typeof width !== 'number' || !Number.isFinite(width) || width < 0) return state;

  let changed = state.width !== width;
  const next: AutoCollapseState = { ...state, width };
  for (const target of AUTO_COLLAPSE_TARGETS) {
    const current = state[target];
    const targetNext = nextTargetState(current, width, autoCollapseThresholdOf(target));
    if (targetNext !== current) {
      next[target] = targetNext;
      changed = true;
    }
  }
  return changed ? next : state;
}

/**
 * 用户手动恢复某个已被自动收起的目标：只解除该目标的 latch 与 collapsed。
 * 恢复后先置为未武装：用户既然把它手动捞回来，就不能让下一次同宽测量立刻又收回去；
 * 必须等实宽重新越过 阈值 + HYSTERESIS 的回差带后才可再次触发。
 */
export function noteManualRestore(state: AutoCollapseState, target: AutoCollapseTarget): AutoCollapseState {
  const current = state[target];
  if (!current.collapsed && !current.latched) return state;
  return {
    ...state,
    [target]: { collapsed: false, latched: false, armed: false },
  };
}
