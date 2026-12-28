/**
 * C3 员工主动汇报的渲染层桥封装（3 个 acfConsole 字面量方法）。
 *
 * 与 api.ts 同口径：调用前 typeof 守卫、解包 {ok,data|error} 信封、IPC reject
 * 归一成 Error 交页面原位渲染，绝不炸整棵树；服务端错误脱敏后原样透传。
 *
 * 未改 api.ts / preload（本切片边界）：lead 需在 preload 的 acfConsole 对象里
 * 接出同名三方法（见交付回报的「lead 接线点」）：
 *   employeeProactiveReports / employeeProactiveMuteGet / employeeProactiveMuteSet
 */
import { ipcErrorMessage } from '../ipc-error';
import { tProactive } from './proactive-texts';
import {
  normalizeProactiveMute,
  normalizeProactiveReportPage,
  type ProactiveMuteView,
  type ProactiveReportPage,
  type ProactiveReportStatus,
} from './proactive-view';

type InvokeFn = (...args: unknown[]) => Promise<unknown>;

export interface ProactiveReportsQuery {
  page?: number;
  pageSize?: number;
  status?: Exclude<ProactiveReportStatus, 'unknown'>;
}

function bridge(): Record<string, unknown> | null {
  if (typeof window === 'undefined') return null;
  const host = (
    window as unknown as { electronAPI?: { acfConsole?: Record<string, unknown> } }
  ).electronAPI;
  return host?.acfConsole ?? null;
}

function requireFn(name: string): InvokeFn {
  const fn = bridge()?.[name];
  if (typeof fn !== 'function') throw new Error(tProactive('proactive.error.bridgeMissing'));
  return fn as InvokeFn;
}

const INTERNAL_CODES = new Set(['acf_console_failed', 'local_agent_failed']);

/** 内部兜底码收敛为通用文案；业务错误原样透传。 */
export function proactiveErrorMessage(err: unknown): string {
  const message = ipcErrorMessage(err).trim();
  if (message === '' || INTERNAL_CODES.has(message)) return tProactive('proactive.error.generic');
  return message;
}

async function callData(name: string, args: unknown[]): Promise<unknown> {
  const fn = requireFn(name);
  let raw: unknown;
  try {
    raw = await fn(...args);
  } catch (err) {
    throw new Error(proactiveErrorMessage(err));
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const env = raw as { ok?: unknown; data?: unknown; error?: unknown };
    if (env.ok === true) return env.data;
    if (env.ok === false) {
      throw new Error(
        typeof env.error === 'string' && env.error.trim()
          ? proactiveErrorMessage(new Error(env.error))
          : tProactive('proactive.error.generic'),
      );
    }
  }
  throw new Error(tProactive('proactive.error.badShape'));
}

/** GET 汇报记录（含抑制行）：只透传已定义的 query 字段。 */
export async function fetchEmployeeProactiveReports(
  employeeId: string,
  query: ProactiveReportsQuery = {},
): Promise<ProactiveReportPage> {
  const input: Record<string, unknown> = { employeeId };
  if (typeof query.page === 'number' && Number.isFinite(query.page)) input.page = query.page;
  if (typeof query.pageSize === 'number' && Number.isFinite(query.pageSize)) {
    input.pageSize = query.pageSize;
  }
  if (query.status !== undefined) input.status = query.status;
  const raw = await callData('employeeProactiveReports', [input]);
  const page = normalizeProactiveReportPage(raw);
  if (!page) throw new Error(tProactive('proactive.error.badShape'));
  return page;
}

/** GET 我对该员工的静音开关（默认未表态 = 不静音）。 */
export async function fetchEmployeeProactiveMute(employeeId: string): Promise<ProactiveMuteView> {
  const raw = await callData('employeeProactiveMuteGet', [{ employeeId }]);
  const view = normalizeProactiveMute(raw);
  if (!view) throw new Error(tProactive('proactive.error.badShape'));
  return view;
}

/** PUT 静音开关（幂等）；返回后端回执归一后的视图。 */
export async function saveEmployeeProactiveMute(
  employeeId: string,
  muted: boolean,
): Promise<ProactiveMuteView> {
  const raw = await callData('employeeProactiveMuteSet', [{ employeeId, muted }]);
  const view = normalizeProactiveMute(raw);
  if (!view) throw new Error(tProactive('proactive.error.badShape'));
  return view;
}
