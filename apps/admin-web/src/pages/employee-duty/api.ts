/**
 * W4-7：值守职责前端 API 契约（对齐后端 `/employee-duty`）。
 *
 * baseURL 由 `client.ts` axios 实例统一注入（`/api`），这里路径不带 `/api` 前缀。
 */
import { client } from '../../api/client';
import type {
  CheckDutyOverlapPayload,
  CheckDutyOverlapResponse,
  CreateDutyCharterPayload,
  DutyEffectivenessQuery,
  DutyEffectivenessSummary,
  DutyListQuery,
  DutyPage,
  DutyRunOutcome,
  DutyRunsQuery,
  EmployeeDutyCharter,
  EmployeeDutyRun,
  ToggleDutyCharterPayload,
  UpdateDutyCharterPayload,
} from './types';

/** 检测值守职责草稿/编辑态重叠预警（POST /employee-duty/check-overlap）。 */
export function checkDutyOverlap(
  payload: CheckDutyOverlapPayload,
): Promise<CheckDutyOverlapResponse> {
  return client.post<CheckDutyOverlapResponse>('/employee-duty/check-overlap', payload);
}

/** 获取值守职责巡检效能与重复风险汇总（GET /employee-duty/effectiveness）。 */
export function getDutyEffectiveness(
  params: DutyEffectivenessQuery = {},
): Promise<DutyEffectivenessSummary> {
  return client.get<DutyEffectivenessSummary>('/employee-duty/effectiveness', { params });
}

export const employeeDutyApi = {
  /** 分页列出值守职责配置。 */
  list: (query: DutyListQuery = {}) =>
    client.get<DutyPage<EmployeeDutyCharter>>('/employee-duty', { params: query }),

  /** 查看配置详情（含最近账本摘要）。 */
  get: (id: string) =>
    client.get<EmployeeDutyCharter>(`/employee-duty/${encodeURIComponent(id)}`),

  /** 创建值守职责配置。 */
  create: (payload: CreateDutyCharterPayload) =>
    client.post<EmployeeDutyCharter>('/employee-duty', payload),

  /** 乐观锁更新配置。 */
  update: (id: string, payload: UpdateDutyCharterPayload) =>
    client.patch<EmployeeDutyCharter>(`/employee-duty/${encodeURIComponent(id)}`, payload),

  /** 乐观锁启停切换。 */
  toggle: (id: string, payload: ToggleDutyCharterPayload) =>
    client.post<EmployeeDutyCharter>(`/employee-duty/${encodeURIComponent(id)}/toggle`, payload),

  /** 删除配置及其账本行。 */
  remove: (id: string) =>
    client.delete<void>(`/employee-duty/${encodeURIComponent(id)}`),

  /** 手动触发一次巡检。 */
  run: (id: string) =>
    client.post<DutyRunOutcome>(`/employee-duty/${encodeURIComponent(id)}/run`),

  /** 分页查看巡检账本。 */
  runs: (id: string, query: DutyRunsQuery = {}) =>
    client.get<DutyPage<EmployeeDutyRun>>(`/employee-duty/${encodeURIComponent(id)}/runs`, {
      params: query,
    }),

  /** 检测职责重叠预警。 */
  checkOverlap: checkDutyOverlap,

  /** 获取值守巡检效能与重复风险汇总。 */
  effectiveness: getDutyEffectiveness,
};
