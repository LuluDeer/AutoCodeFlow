/**
 * C2（Wave 30）：员工待办通知点击的**会话定位载荷**。
 *
 * 通知里早就带着 `sessionId`（`EmployeeAttentionNotice.sessionId`），先前只开
 * 员工 Tab、不定到会话。这里把「拿到的是哪个会话」归一成一条确定性结论，再产出
 * 与渲染层同形的 switch-tab 载荷：
 *
 *   - 有合法 id → `{ tab: 'employee', employeeSessionId: id }`（切页签 + 定位）；
 *   - 缺失 / 坏形状 → `'employee'`（旧形态，只切页签，**不猜**会话）。
 *
 * 为什么复用 `employeeSessionId` 而不新开通道：App 已有消费分支
 * （`{tab:'employee', employeeSessionId}` → `queueEmployeePopoutOpen` →
 * `EmployeeModule.openSession`），Wave29 的员工独立窗口与本切片的**主窗**共用
 * 这一形状；主进程只需把字段填对，渲染层零改动、preload 不新增通道。
 *
 * 为什么单独成模块：`window-manager.ts` 顶层 import electron，裸 Node 加载即崩，
 * 行为面只能落在这种零依赖纯函数上（同 `switch-tab-buffer` / `renderer-crash-recovery`
 * 的分层纪律）。
 */

/** 与 window-manager 的 `pendingDeepLink` 同形的员工定位深链。 */
export interface EmployeeFocusTabPayload {
  tab: 'employee';
  employeeSessionId: string;
}

/**
 * 会话 id 长度上限（UUID 36 字符；余量只用于拒绝明显异常的长串，
 * 与 `employee-window.ts` 的 `EMPLOYEE_SESSION_ID_MAX` 同口径）。
 */
export const EMPLOYEE_FOCUS_ID_MAX = 128;

/**
 * 归一通知里带出来的 sessionId：只认「非空、去首尾空白后仍在长度上限内」的字符串。
 * 其余（undefined / null / 数字 / 布尔 / 空串 / 全空白 / 超长）一律 null ——
 * 调用方必须按「拿不到就不定位」处理，绝不拼占位 id 去猜是哪条会话。
 */
export function normalizeEmployeeFocusSessionId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.length > EMPLOYEE_FOCUS_ID_MAX) return null;
  return trimmed;
}

/**
 * 点击员工待办通知 → switch-tab 载荷。
 *
 * 合法 id 时逐字保留（只去首尾空白，不改大小写、不截断）；拿不到 id 时退回字符串
 * `'employee'`，与 `openEmployeeTab()` 无参调用的旧形态**逐字节一致**——老调用方与
 * 老 preload 都不会因此走岔路。
 */
export function employeeFocusTabPayload(raw: unknown): EmployeeFocusTabPayload | 'employee' {
  const sessionId = normalizeEmployeeFocusSessionId(raw);
  return sessionId === null ? 'employee' : { tab: 'employee', employeeSessionId: sessionId };
}
