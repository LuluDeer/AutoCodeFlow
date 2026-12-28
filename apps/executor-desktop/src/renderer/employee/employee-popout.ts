/**
 * C12（Wave 29）：员工会话独立窗口（pop-out）的渲染层纯逻辑。
 *
 * 零 React / 零 DOM 副作用，两条通路都在这里收口：
 *
 *  1. **请求开窗**（主窗侧）：会话面头部按钮调 `requestEmployeePopout`，只把
 *     `{sessionId, employeeId?}` 投给主进程的 `acfConsole:employeeSessionPopout`。
 *     会话 id **不进 URL**（不拼 query/hash），也没有第二套路由。
 *  2. **消费深链**（独立窗口侧）：主进程在 did-finish-load 后发 switch-tab
 *     `{tab:'employee', employeeSessionId, employeeId?}`，App 收到后
 *     `queueEmployeePopoutOpen` 入队、下一帧 `drainPendingEmployeePopoutOpen`
 *     派发 `acf:employee-popout-open`，由 EmployeeModule 交给 useEmployeeDesk。
 *     这是 R24 的 workbench-focus-pending 同款「单次消费缓冲」：冷启动时 React
 *     还没挂载，直接 dispatch 会丢；缓冲保证「迟到也不丢、重复只留最后一次」。
 *
 * 为什么不在 useEmployeeDesk 里直接读 hash：hash 只承载页签（#employee），带不了
 * 对象；会话定位一律走深链（与 window-manager 的 pendingDeepLink 同口径）。
 */

export const EMPLOYEE_POPOUT_OPEN_EVENT = 'acf:employee-popout-open';

/** 会话定位载荷：只这两枚（与主进程员工独立窗口的入参同形）。 */
export interface EmployeePopoutOpenDetail {
  sessionId: string;
  employeeId?: string;
}

/** 与主进程 employee-window.ts / deeplink.ts 同口径的 UUID 形状（主进程仍会再校验一次）。 */
export const EMPLOYEE_POPOUT_ID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MAX_ID_LENGTH = 64;

/** 桥面最小形状：只取本切片用到的这一枚（正式类型由 electron-api.d.ts 收口）。 */
interface EmployeePopoutBridge {
  employeeSessionPopout?: (target: EmployeePopoutOpenDetail) => unknown;
}

function readBridge(source?: unknown): EmployeePopoutBridge | null {
  const api = source === undefined
    ? (typeof window === 'undefined' ? undefined : (window as { electronAPI?: unknown }).electronAPI)
    : source;
  if (!api || typeof api !== 'object') return null;
  return api as EmployeePopoutBridge;
}

function asId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.length > MAX_ID_LENGTH) return null;
  return EMPLOYEE_POPOUT_ID_RE.test(trimmed) ? trimmed : null;
}

/**
 * 归一深链/按钮入参：只认 `{ sessionId: uuid, employeeId?: uuid }`。
 *
 * 给了 employeeId 就必须合法（与主进程一致：不把「类型不对」静默当缺省）；
 * 其它键（token / path / url）一律不读、不进 detail。
 */
export function normalizeEmployeePopoutTarget(raw: unknown): EmployeePopoutOpenDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const sessionId = asId(value.sessionId);
  if (sessionId === null) return null;
  if (value.employeeId === undefined) return { sessionId };
  const employeeId = asId(value.employeeId);
  if (employeeId === null) return null;
  return { sessionId, employeeId };
}

/** 桥是否可用（缺桥时 UI 不显示「在独立窗口打开」，而不是点了没反应）。 */
export function isEmployeePopoutSupported(source?: unknown): boolean {
  const bridge = readBridge(source);
  return bridge !== null && typeof bridge.employeeSessionPopout === 'function';
}

/**
 * 请求主进程把该会话开到独立窗口。返回 true = 已投递（**不代表窗口已建好**：
 * 主进程的 created/focused/rejected 结果不回灌 UI）。非法入参/缺桥/桥抛错 → false，
 * 且不产生任何副作用。
 */
export function requestEmployeePopout(raw: unknown, source?: unknown): boolean {
  const target = normalizeEmployeePopoutTarget(raw);
  if (target === null) return false;
  const bridge = readBridge(source);
  if (!bridge || typeof bridge.employeeSessionPopout !== 'function') return false;
  try {
    bridge.employeeSessionPopout(target);
    return true;
  } catch {
    return false;
  }
}

/** 待消费的会话定位：单次消费，重复请求只留最近一次（不把用户带回旧会话）。 */
let pending: EmployeePopoutOpenDetail | null = null;

/** 入队一次「打开该员工会话」；非法入参不入队（返回 false）。 */
export function queueEmployeePopoutOpen(raw: unknown): boolean {
  const target = normalizeEmployeePopoutTarget(raw);
  if (target === null) return false;
  pending = target;
  return true;
}

function dispatchOpen(detail: EmployeePopoutOpenDetail): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.dispatchEvent(new CustomEvent<EmployeePopoutOpenDetail>(EMPLOYEE_POPOUT_OPEN_EVENT, { detail }));
    return true;
  } catch {
    return false;
  }
}

/**
 * 冷启动/热路径共用的补发：由 App 在 switch-tab 之后、下一帧调用（React 已提交
 * 员工面板，EmployeeModule 的监听已注册）。队列按单次消费清空——即便此刻监听者
 * 仍未就绪，也不无限重投（用户可在面板里自己点）。
 */
export function drainPendingEmployeePopoutOpen(): boolean {
  const target = pending;
  if (!target) return false;
  pending = null;
  return dispatchOpen(target);
}

/** 仅供 selftest 隔离用例：清空模块级 pending 状态。 */
export function resetEmployeePopoutStateForTest(): void {
  pending = null;
}
