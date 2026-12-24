/**
 * W4-3：运行预设前端 API 契约（对齐后端 `/run-presets`）。
 *
 * baseURL 由 `client.ts` axios 实例统一注入（`/api`），这里路径不带 `/api` 前缀。
 */
import { client } from '../../api/client';
import type {
  CreateRunPresetPayload,
  CreateSchedulePayload,
  RunPreset,
  RunPresetListQuery,
  RunPresetRunPayload,
  RunPresetRunResult,
  RunPresetSchedule,
  SchemaTemplateResult,
  UpdateRunPresetPayload,
  UpdateSchedulePayload,
} from './types';

interface RunPresetPage {
  items: RunPreset[];
  total: number;
  page: number;
  pageSize: number;
}

export const runPresetsApi = {
  /** 列出当前用户可见的预设（团队共享 + 本人私有）。 */
  list: (query: RunPresetListQuery = {}) =>
    client.get<RunPresetPage>('/run-presets', { params: query }),

  /** 按目标扫描占位符生成初始参数模式（一键带出表单）。 */
  schemaTemplate: (targetKind: string, targetId: string) =>
    client.get<SchemaTemplateResult>('/run-presets/schema-template', {
      params: { targetKind, targetId },
    }),

  /** 保存预设。 */
  create: (payload: CreateRunPresetPayload) =>
    client.post<RunPreset>('/run-presets', payload),

  /** 读取预设详情。 */
  get: (id: string) => client.get<RunPreset>(`/run-presets/${id}`),

  /** 更新预设（仅属主或管理员）。 */
  update: (id: string, payload: UpdateRunPresetPayload) =>
    client.patch<RunPreset>(`/run-presets/${id}`, payload),

  /** 删除预设（仅属主或管理员）。 */
  remove: (id: string) => client.delete<void>(`/run-presets/${id}`),

  /** 用已保存预设触发一次真实工单 / 任务。 */
  runById: (id: string, payload: RunPresetRunPayload) =>
    client.post<RunPresetRunResult>(`/run-presets/${id}/run`, payload),

  /** 临时参数模式一次性触发（不落库预设）。 */
  runAdhoc: (payload: RunPresetRunPayload & {
    targetKind: string;
    targetId: string;
    paramsSchema: CreateRunPresetPayload['paramsSchema'];
    values?: Record<string, unknown>;
  }) => client.post<RunPresetRunResult>('/run-presets/run', payload),

  /** 某条预设下的定时计划列表（对齐 `GET /run-presets/schedules`）。 */
  listSchedules: (presetId?: string) =>
    client.get<{ items: RunPresetSchedule[]; total: number }>(
      '/run-presets/schedules',
      { params: presetId ? { presetId } : {} },
    ),

  /** 为某条预设新建定时计划。 */
  createSchedule: (payload: CreateSchedulePayload) =>
    client.post<RunPresetSchedule>('/run-presets/schedules', payload),

  /** 更新定时计划的 cron / 启停状态。 */
  updateSchedule: (id: string, payload: UpdateSchedulePayload) =>
    client.patch<RunPresetSchedule>(`/run-presets/schedules/${id}`, payload),

  /** 翻转定时计划启停状态。 */
  toggleSchedule: (id: string) =>
    client.post<RunPresetSchedule>(`/run-presets/schedules/${id}/toggle`),

  /** 删除定时计划。 */
  removeSchedule: (id: string) =>
    client.delete<void>(`/run-presets/schedules/${id}`),
};
