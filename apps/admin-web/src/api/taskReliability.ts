import { client } from './client';
import type {
  TaskFlakinessQuery,
  TaskFlakinessReport,
} from '../components/tasks/TaskFlakinessDrawer';

/**
 * 定时任务抖动雷达与弹性调优建议 API 客户端（对接后端 `INNOV-15`）。
 *
 * 后端路由：
 * - `GET /api/tasks/reliability/flakiness?days=14&limit=20`
 *
 * `client` 的 `baseURL` 已包含 `/api`，响应拦截器已解包统一信封，此处仅传相对路径。
 * 遵循 `check-web-type-drift` 守卫：所有类型声明定义在组件模块内，本文件仅做 `export type` 重导出。
 */

export const TASK_FLAKINESS_WINDOW_PRESETS = [7, 14, 30] as const;
export const DEFAULT_TASK_FLAKINESS_DAYS = 14;
export const DEFAULT_TASK_FLAKINESS_LIMIT = 20;

export type {
  TaskFlakinessWindowDays,
  FlakinessGrade,
  ExecutorSkewSeverity,
  TuningSuggestionType,
  TuningSuggestionPriority,
  TaskDiagnosisCode,
  TerminalOutcome,
  TaskFlakinessQuery,
  ExecutorReliabilityBreakdown,
  ExecutorSkewDiagnostic,
  TaskTuningPatch,
  TaskTuningSuggestion,
  TaskCurrentConfigSnapshot,
  TaskReliabilityItem,
  TaskReliabilitySummary,
  TaskFlakinessReport,
  TaskFlakinessDrawerProps,
} from '../components/tasks/TaskFlakinessDrawer';

/** TanStack Query 缓存键工厂（供调用方按需缓存/失效）。 */
export const taskReliabilityKeys = {
  all: ['task-reliability'] as const,
  flakiness: (query?: TaskFlakinessQuery) =>
    [
      'task-reliability',
      'flakiness',
      query?.days ?? DEFAULT_TASK_FLAKINESS_DAYS,
      query?.limit ?? DEFAULT_TASK_FLAKINESS_LIMIT,
    ] as const,
};

/** 查询回看窗口内的定时任务抖动排行、执行器偏斜诊断与推荐重试/退避/超时配置。 */
export function getTaskFlakinessReport(
  query?: TaskFlakinessQuery,
  signal?: AbortSignal,
): Promise<TaskFlakinessReport> {
  const params: Record<string, number> = {
    days: query?.days ?? DEFAULT_TASK_FLAKINESS_DAYS,
    limit: query?.limit ?? DEFAULT_TASK_FLAKINESS_LIMIT,
  };
  return client.get<TaskFlakinessReport>('/tasks/reliability/flakiness', {
    params,
    ...(signal ? { signal } : {}),
  });
}

export const taskReliabilityApi = {
  getFlakiness: getTaskFlakinessReport,
};
