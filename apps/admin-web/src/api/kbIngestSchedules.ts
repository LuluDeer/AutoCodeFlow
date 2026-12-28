/**
 * W7-2 知识库采集定时同步 API 客户端（后端前缀 `/api/kb-ingest-schedules`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/kb-ingest-schedules/types`——`src/api` 下的手写类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from './client';
import type {
  CreateKbIngestSchedulePayload,
  KbIngestSchedule,
  KbIngestScheduleListResponse,
  KbIngestScheduleRunListResponse,
  ListKbIngestSchedulesQuery,
  RunKbIngestScheduleResult,
  UpdateKbIngestSchedulePayload,
} from '../pages/kb-ingest-schedules/types';

/** 分页列出定时同步计划（非管理员只返回自己创建的）。 */
export function listKbIngestSchedules(
  params: ListKbIngestSchedulesQuery = {},
  signal?: AbortSignal,
): Promise<KbIngestScheduleListResponse> {
  return client.get<KbIngestScheduleListResponse>('/kb-ingest-schedules', {
    params,
    signal,
  });
}

/** 为网页来源创建定时同步计划；同一来源已有计划返回 409。 */
export function createKbIngestSchedule(
  body: CreateKbIngestSchedulePayload,
): Promise<KbIngestSchedule> {
  return client.post<KbIngestSchedule>('/kb-ingest-schedules', body);
}

/** 更新计划的同步间隔 / 启停 / 下次运行时间。 */
export function updateKbIngestSchedule(
  id: string,
  body: UpdateKbIngestSchedulePayload,
): Promise<KbIngestSchedule> {
  return client.patch<KbIngestSchedule>(
    `/kb-ingest-schedules/${encodeURIComponent(id)}`,
    body,
  );
}

/** 删除计划及其运行记录。 */
export function deleteKbIngestSchedule(id: string): Promise<void> {
  return client.delete<void>(`/kb-ingest-schedules/${encodeURIComponent(id)}`);
}

/** 立即运行一次；抓取失败也返回 failed 运行记录（HTTP 200）。 */
export function runKbIngestScheduleNow(
  id: string,
): Promise<RunKbIngestScheduleResult> {
  return client.post<RunKbIngestScheduleResult>(
    `/kb-ingest-schedules/${encodeURIComponent(id)}/run`,
  );
}

/** 分页列出某计划的运行记录（时间倒序）。 */
export function listKbIngestScheduleRuns(
  id: string,
  params: ListKbIngestSchedulesQuery = {},
  signal?: AbortSignal,
): Promise<KbIngestScheduleRunListResponse> {
  return client.get<KbIngestScheduleRunListResponse>(
    `/kb-ingest-schedules/${encodeURIComponent(id)}/runs`,
    { params, signal },
  );
}
