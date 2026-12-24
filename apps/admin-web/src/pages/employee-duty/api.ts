/**
 * W4-7：值守职责前端 API 契约（对齐后端 `/employee-duty`）。
 *
 * baseURL 由 `client.ts` axios 实例统一注入（`/api`），这里路径不带 `/api` 前缀。
 */
import { client } from '../../api/client';
import type {
  CreateDutyCharterPayload,
  DutyListQuery,
  DutyPage,
  DutyRunOutcome,
  DutyRunsQuery,
  EmployeeDutyCharter,
  EmployeeDutyRun,
  ToggleDutyCharterPayload,
  UpdateDutyCharterPayload,
} from './types';

export const employeeDutyApi = {
  /** 分页列出值守职责配置。 */
  list: (query: DutyListQuery = {}) =>
    client.get<DutyPage<EmployeeDutyCharter>>('/employee-duty', { params: query }),

  /** 查看配置详情（含最近账本摘要）。 */
  get: (id: string) => client.get<EmployeeDutyCharter>(`/employee-duty/${id}`),

  /** 创建值守职责配置。 */
  create: (payload: CreateDutyCharterPayload) =>
    client.post<EmployeeDutyCharter>('/employee-duty', payload),

  /** 乐观锁更新配置。 */
  update: (id: string, payload: UpdateDutyCharterPayload) =>
    client.patch<EmployeeDutyCharter>(`/employee-duty/${id}`, payload),

  /** 乐观锁启停切换。 */
  toggle: (id: string, payload: ToggleDutyCharterPayload) =>
    client.post<EmployeeDutyCharter>(`/employee-duty/${id}/toggle`, payload),

  /** 删除配置及其账本行。 */
  remove: (id: string) => client.delete<void>(`/employee-duty/${id}`),

  /** 手动触发一次巡检。 */
  run: (id: string) =>
    client.post<DutyRunOutcome>(`/employee-duty/${id}/run`),

  /** 分页查看巡检账本。 */
  runs: (id: string, query: DutyRunsQuery = {}) =>
    client.get<DutyPage<EmployeeDutyRun>>(`/employee-duty/${id}/runs`, { params: query }),
};
