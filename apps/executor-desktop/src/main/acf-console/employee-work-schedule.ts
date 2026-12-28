/**
 * C8（Wave 25）员工在岗时段只读 —— main 侧 IPC。
 *
 * 字面量 channel：`acfConsole:employeeWorkScheduleGet`
 *   入参 { employeeId: uuid } → GET /api/employees/:id/work-schedule
 *   → { ok:true, data: null | {id, employeeId, enabled, startHour, endHour,
 *                              timezone, workDays, createdAt, updatedAt} }
 *     | { ok:false, error }
 *
 * 只读：后端 GET 是 @Roles(ADMIN, USER)，PUT 是 @Roles(ADMIN)。客户端**只发
 * GET**，不提供任何写通道/编辑入口。
 *
 * 语义（后端 work-schedule.service / entity 注释）：
 *   - null = 未配置 → 默认全时允许；
 *   - enabled=false → 按「无排班」处理，同样是全时允许（**不是停用员工**）；
 *   - workDays 0=周日 … 6=周六；跨零点时凌晨段归前一天（开班日）；
 *   - startHour >= endHour 是跨零点窗（startHour === endHour 为 24 小时整圈）。
 */
import type { GuardedIpcMain } from '../ipc-sender-guard';
import { acfRequest } from './operations';
import type { AcfResult } from './types';

/** channel 名保持字面量；preload 同名方法一一对应。 */
export const EMPLOYEE_WORK_SCHEDULE_CHANNEL =
  'acfConsole:employeeWorkScheduleGet' as const;

/** 通用 UUID 形状（8-4-4-4-12，大小写均可）。 */
const UUID_SHAPE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export type EmployeeWorkScheduleIpcResult =
  | { ok: true; data: unknown }
  | { ok: false; error: string };

export interface EmployeeWorkScheduleDeps {
  /** selftest 注入；生产走 acfRequest（同一条 Bearer / 401 刷新通道）。 */
  request?: (
    path: string,
    options?: { method?: string; body?: unknown },
  ) => Promise<AcfResult<unknown>>;
}

export type EmployeeWorkSchedulePathResult =
  | { ok: true; path: string }
  | { ok: false; error: string };

export function isEmployeeWorkScheduleUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_SHAPE.test(value.trim());
}

/**
 * 入参校验 + URL 构造。只接受 {employeeId}；非法 → {ok:false,error}，零请求。
 * 路径段严格 UUID 形状后再 encodeURIComponent（双保险，杜绝路径注入）。
 */
export function buildEmployeeWorkSchedulePath(input: unknown): EmployeeWorkSchedulePathResult {
  const value =
    input !== null && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : null;
  if (!value) return { ok: false, error: 'employeeId 参数非法' };
  const employeeId = typeof value.employeeId === 'string' ? value.employeeId.trim() : '';
  if (!isEmployeeWorkScheduleUuid(employeeId)) {
    return { ok: false, error: 'employeeId 参数非法' };
  }
  return {
    ok: true,
    path: `/api/employees/${encodeURIComponent(employeeId)}/work-schedule`,
  };
}

/** 注册 1 个字面量 channel（只读 GET）。 */
export function registerEmployeeWorkScheduleIpcHandlers(
  acfIpc: GuardedIpcMain,
  deps: EmployeeWorkScheduleDeps = {},
): void {
  const request = deps.request ?? ((path: string) => acfRequest<unknown>(path));

  acfIpc.handle(EMPLOYEE_WORK_SCHEDULE_CHANNEL, async (_event, input: unknown) => {
    const built = buildEmployeeWorkSchedulePath(input);
    if (!built.ok) return { ok: false, error: built.error };

    try {
      const result = await request(built.path);
      if (result.ok) return { ok: true, data: result.data };
      const rawError = typeof result.error === 'string' ? result.error.trim() : '';
      return { ok: false, error: (rawError || '工作时段请求失败').slice(0, 300) };
    } catch (err: unknown) {
      const message =
        err instanceof Error && err.message.trim() !== ''
          ? err.message.slice(0, 300)
          : '工作时段请求失败';
      return { ok: false, error: message };
    }
  });
}
