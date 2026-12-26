import { client } from './client';
import type {
  ScheduleHeatmapQuery,
  ScheduleHeatmapResponse,
} from '../components/tasks/ScheduleHeatmapDrawer';

/**
 * 定时任务 24 小时并发热力图与一键错峰顾问 API 客户端（对接后端 `INNOV-3`）。
 *
 * 后端路由：
 * - `GET /api/tasks/schedule-advisor/heatmap?hours=24&executorId=...`
 *
 * `client` 的 `baseURL` 已包含 `/api`，此处使用相对路径。
 * 遵循 `check-web-type-drift` 守卫：所有类型声明定义在组件模块内，本文件仅做 `export type` 重导出。
 */

export type {
  ScheduleHotspotSeverity,
  ScheduleHeatmapTaskSampleItem,
  ScheduleHeatmapTaskSampleEntry,
  ScheduleHeatmapHourBucket,
  ScheduleHotspotAffectedTask,
  ScheduleConcurrencyHotspot,
  ScheduleHeatmapResponse,
  ScheduleHeatmapQuery,
  ScheduleHeatmapDrawerProps,
} from '../components/tasks/ScheduleHeatmapDrawer';

/** TanStack Query 缓存键工厂（供调用方按需缓存/失效）。 */
export const scheduleAdvisorKeys = {
  all: ['schedule-advisor'] as const,
  heatmap: (query?: ScheduleHeatmapQuery) =>
    [
      'schedule-advisor',
      'heatmap',
      query?.hours ?? 24,
      query?.executorId?.trim() || '',
    ] as const,
};

/** 查询定时任务未来 N 小时并发热力图与拥堵错峰建议。 */
export function getScheduleHeatmap(
  query?: ScheduleHeatmapQuery,
  signal?: AbortSignal,
): Promise<ScheduleHeatmapResponse> {
  const params: Record<string, string | number> = {
    hours: query?.hours ?? 24,
  };
  const trimmedExecutorId = query?.executorId?.trim();
  if (trimmedExecutorId) {
    params.executorId = trimmedExecutorId;
  }
  return client.get<ScheduleHeatmapResponse>('/tasks/schedule-advisor/heatmap', {
    params,
    ...(signal ? { signal } : {}),
  });
}

export const scheduleAdvisorApi = {
  getHeatmap: getScheduleHeatmap,
};
