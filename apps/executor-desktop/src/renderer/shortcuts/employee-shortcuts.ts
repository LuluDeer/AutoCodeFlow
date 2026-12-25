/**
 * C10（Wave 26）：员工快捷键动作的纯函数层。
 *
 * App 的 keydown 分发只负责把 action 落到『切到员工页签』，真正要操作的
 * 员工/会话状态在 EmployeeModule 的 useEmployeeDesk 里。两者通过
 * `acf:employee-shortcut` 这个 DOM CustomEvent 解耦，避免 App 反向依赖
 * 员工模块的 hooks。
 *
 * 本文件刻意保持零 React / DOM 依赖（只有 dispatch 会触碰 window），
 * selftest 可用 Node 原生 ESM 直接 import .ts。
 */
import type { GlobalShortcutAction } from './workbench-shortcuts';

export const EMPLOYEE_SHORTCUT_EVENT = 'acf:employee-shortcut';
export const EMPLOYEE_LAST_TARGET_STORAGE_KEY = 'acf:employee:last-target';

const MAX_TARGET_ID_LENGTH = 256;

export type EmployeeShortcutAction =
  | 'employee-inbox'
  | 'employee-last'
  | 'employee-new-session';

export interface EmployeeShortcutDetail {
  action: EmployeeShortcutAction;
}

export function isEmployeeShortcutAction(
  action: unknown,
): action is EmployeeShortcutAction {
  return (
    action === 'employee-inbox'
    || action === 'employee-last'
    || action === 'employee-new-session'
  );
}

/** 从通用 GlobalShortcutAction 里筛出 C10 的员工动作（给 App 的 switch 用）。 */
export function toEmployeeShortcutAction(
  action: GlobalShortcutAction | string | null | undefined,
): EmployeeShortcutAction | null {
  return isEmployeeShortcutAction(action) ? action : null;
}

export interface EmployeeLastTarget {
  employeeId: string;
  sessionId: string | null;
}

/** 只接受非空字符串 id；坏形状一律 null（不猜、不抛出）。 */
export function parseEmployeeLastTarget(value: unknown): EmployeeLastTarget | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const employeeId = typeof raw.employeeId === 'string' ? raw.employeeId.trim() : '';
  if (!employeeId || employeeId.length > MAX_TARGET_ID_LENGTH) return null;
  const rawSession = typeof raw.sessionId === 'string' ? raw.sessionId.trim() : '';
  const sessionId =
    rawSession && rawSession.length <= MAX_TARGET_ID_LENGTH ? rawSession : null;
  return { employeeId, sessionId };
}

export interface EmployeeTargetStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function defaultStorage(): EmployeeTargetStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

/** 读上次员工/会话；storage 省略走 window.localStorage，传 null 表示无存储。 */
export function readEmployeeLastTarget(
  storage?: EmployeeTargetStorage | null,
): EmployeeLastTarget | null {
  const target = storage === undefined ? defaultStorage() : storage;
  if (!target) return null;
  try {
    const raw = target.getItem(EMPLOYEE_LAST_TARGET_STORAGE_KEY);
    if (!raw || raw.length > 4096) return null;
    const parsed: unknown = JSON.parse(raw);
    return parseEmployeeLastTarget(parsed);
  } catch {
    return null;
  }
}

/** 记录上次员工/会话；坏目标不写（返回 false），存储异常静默降级。 */
export function rememberEmployeeLastTarget(
  target: EmployeeLastTarget,
  storage?: EmployeeTargetStorage | null,
): boolean {
  const parsed = parseEmployeeLastTarget(target);
  if (!parsed) return false;
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store) return false;
  try {
    store.setItem(EMPLOYEE_LAST_TARGET_STORAGE_KEY, JSON.stringify(parsed));
    return true;
  } catch {
    return false;
  }
}

export function clearEmployeeLastTarget(
  storage?: EmployeeTargetStorage | null,
): void {
  const store = storage === undefined ? defaultStorage() : storage;
  if (!store || typeof store.removeItem !== 'function') return;
  try {
    store.removeItem(EMPLOYEE_LAST_TARGET_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export interface EmployeeShortcutContext {
  selectedEmployeeId: string | null;
  lastTarget: EmployeeLastTarget | null;
}

/** 一次快捷键在员工模块内需要做的状态变更；inbox 只需 App 切页签，返回 null。 */
export interface EmployeeShortcutEffect {
  /** 需要切换到的员工；与当前一致时也无害（会重置会话草稿）。 */
  selectEmployeeId: string | null;
  /** 需要重新打开的会话（上次会话）。 */
  openSessionId: string | null;
  /** 新建会话 = 清掉当前 openSessionId/草稿。 */
  newSession: boolean;
}

/**
 * 把 action + 当前状态解析成具体 effect（纯函数，EmployeeModule 只执行）。
 *
 * - employee-inbox：不改变员工内部状态（App 负责切到员工页签）；
 * - employee-last：有上次目标才回到那个员工；有 sessionId 时再打开它；
 * - employee-new-session：优先当前员工，没有则回落到上次员工；两者都没有 → null。
 */
export function resolveEmployeeShortcutEffect(
  action: EmployeeShortcutAction,
  context: EmployeeShortcutContext,
): EmployeeShortcutEffect | null {
  if (action === 'employee-inbox') return null;
  if (action === 'employee-last') {
    const last = context.lastTarget;
    if (!last) return null;
    return {
      selectEmployeeId: last.employeeId,
      openSessionId: last.sessionId,
      newSession: false,
    };
  }
  const employeeId = context.selectedEmployeeId || context.lastTarget?.employeeId || null;
  if (!employeeId) return null;
  return { selectEmployeeId: employeeId, openSessionId: null, newSession: true };
}

interface DispatchTarget {
  dispatchEvent(event: Event): boolean;
}

function makeEmployeeShortcutEvent(detail: EmployeeShortcutDetail): Event {
  if (typeof CustomEvent === 'function') {
    return new CustomEvent<EmployeeShortcutDetail>(EMPLOYEE_SHORTCUT_EVENT, { detail });
  }
  if (typeof Event === 'function') {
    const event = new Event(EMPLOYEE_SHORTCUT_EVENT);
    Object.defineProperty(event, 'detail', { value: detail });
    return event;
  }
  return { type: EMPLOYEE_SHORTCUT_EVENT, detail } as unknown as Event;
}

/**
 * App 的 action 分发调用：派发 DOM 事件，EmployeeModule 读取 detail.action。
 * 新事件名常量见 EMPLOYEE_SHORTCUT_EVENT（唯一通道，不改员工组件 props）。
 */
export function dispatchEmployeeShortcut(
  action: EmployeeShortcutAction,
  target?: DispatchTarget | null,
): boolean {
  if (!isEmployeeShortcutAction(action)) return false;
  const host = target === undefined
    ? (typeof window !== 'undefined' ? (window as unknown as DispatchTarget) : null)
    : target;
  if (!host || typeof host.dispatchEvent !== 'function') return false;
  try {
    host.dispatchEvent(makeEmployeeShortcutEvent({ action }));
    return true;
  } catch {
    return false;
  }
}
