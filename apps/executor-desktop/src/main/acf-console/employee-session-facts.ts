/**
 * W32（Wave 32）：员工会话的**三条新增只读事实**的主进程薄封装 + IPC 注册。
 *
 * 三条都来自 Wave32 刚补的中台读面：
 *  - `GET /api/agent/sessions/:id/queue`            → 队列成因（pending 到底在等什么）
 *  - `GET /api/agent/sessions/:id/context-folds`    → 上下文折叠账本（模型实际看到的上下文）
 *  - `GET /api/agent/session-deliverables/:id`      → 每轮交付物分组摘要（时间线产出徽标）
 *
 * 纪律与 employee-desk.ts 一致：复用 operations.acfRequest 同一条 Bearer / 401
 * 刷新 / 脱敏通道；入参 UUID 形状校验，非法直接 badParam 且**零请求**；服务端
 * 错误原样透传，不重试、不降级、不伪造空结构（空态由中台明确给出）。
 *
 * 为什么单独一个文件而不是塞进 employee-desk.ts：那个文件已到 size-cap 基线附近，
 * 且这三条是**只读事实面**（无分页、无写），与 desk 的列表/详情读面职责不同。
 */
import type { GuardedIpcMain } from '../ipc-sender-guard';
import type { AcfResult } from './types';
import { acfRequest } from './operations';

const MAX_ID = 120;

/** 字面量 channel（preload 同名方法一一对应；禁通用 call 转发）。 */
export const EMPLOYEE_SESSION_FACTS_CHANNELS = {
  queue: 'acfConsole:employeeSessionQueue',
  contextFolds: 'acfConsole:employeeSessionContextFolds',
  deliverables: 'acfConsole:employeeSessionDeliverables',
} as const;

export interface EmployeeSessionFactsDeps {
  /** selftest 注入假 request；生产走 acfRequest。 */
  request?: (
    path: string,
    options?: { method?: string; body?: unknown },
  ) => Promise<AcfResult<unknown>>;
}

function uuidSegment(value: unknown): string {
  if (typeof value !== 'string') return '';
  const s = value.trim();
  if (!s || s.length > MAX_ID || s.includes('..')) return '';
  return /^[0-9a-fA-F][0-9a-fA-F-]*$/.test(s) ? encodeURIComponent(s) : '';
}

function badParam(what: string): AcfResult<never> {
  return { ok: false, error: `${what} 参数非法` };
}

async function call(
  deps: EmployeeSessionFactsDeps,
  path: string,
): Promise<AcfResult<unknown>> {
  const request = deps.request ?? ((p, o) => acfRequest<unknown>(p, o));
  try {
    return await request(path);
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error && err.message ? err.message.slice(0, 300) : '请求失败',
    };
  }
}

/** 队列成因：`{hasLiveJob, jobState, backlogged, stalledReason, degraded, workersKnown}`。 */
export function getEmployeeSessionQueue(
  sessionId: string,
  deps: EmployeeSessionFactsDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(sessionId);
  if (!id) return Promise.resolve(badParam('sessionId'));
  return call(deps, `/api/agent/sessions/${id}/queue`);
}

/** 上下文折叠账本：`{streak, entries, truncated, converged}`（有界历史）。 */
export function getEmployeeSessionContextFolds(
  sessionId: string,
  deps: EmployeeSessionFactsDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(sessionId);
  if (!id) return Promise.resolve(badParam('sessionId'));
  return call(deps, `/api/agent/sessions/${id}/context-folds`);
}

/** 每轮交付物分组摘要：`{turns:[{turnSeq, declaredCount, changedCount, added, deleted, recordedAt}], truncated}`。 */
export function getEmployeeSessionDeliverables(
  sessionId: string,
  deps: EmployeeSessionFactsDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(sessionId);
  if (!id) return Promise.resolve(badParam('sessionId'));
  return call(deps, `/api/agent/session-deliverables/${id}`);
}

/**
 * 注册三条字面量 channel（复用 ipc.ts 里已包好 sender 闸的 acfIpc）。
 * 入参非法 → 直接 {ok:false,error} 且零请求。
 */
export function registerEmployeeSessionFactsIpcHandlers(
  acfIpc: GuardedIpcMain,
  deps: EmployeeSessionFactsDeps = {},
): void {
  acfIpc.handle(EMPLOYEE_SESSION_FACTS_CHANNELS.queue, async (_event, input: unknown) => {
    const sessionId = (input as { sessionId?: unknown } | null)?.sessionId;
    return getEmployeeSessionQueue(typeof sessionId === 'string' ? sessionId : '', deps);
  });
  acfIpc.handle(EMPLOYEE_SESSION_FACTS_CHANNELS.contextFolds, async (_event, input: unknown) => {
    const sessionId = (input as { sessionId?: unknown } | null)?.sessionId;
    return getEmployeeSessionContextFolds(typeof sessionId === 'string' ? sessionId : '', deps);
  });
  acfIpc.handle(EMPLOYEE_SESSION_FACTS_CHANNELS.deliverables, async (_event, input: unknown) => {
    const sessionId = (input as { sessionId?: unknown } | null)?.sessionId;
    return getEmployeeSessionDeliverables(typeof sessionId === 'string' ? sessionId : '', deps);
  });
}
