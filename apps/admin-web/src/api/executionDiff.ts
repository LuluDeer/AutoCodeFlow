import { client } from './client';
import type { ExecutionDiffResult } from '../components/executions/ExecutionDiffDrawer';

/**
 * 自动化任务执行智能对比 API 封装（对接后端 `FEAT-EXECUTION-DIFF`）。
 *
 * 后端路由：
 * - `GET /api/tasks/executions/compare?baseId=<uuid>&targetId=<uuid>`
 * - `GET /api/tasks/:taskId/executions/:executionId/compare-last-success`
 *
 * `client` 的 `baseURL` 已含 `/api`，此处使用相对路径。
 * 遵循 `check-web-type-drift` 守卫：所有类型声明定义在组件模块内，本文件仅做 `export type` 重导出。
 */

export type {
  ExecutionSummary,
  ExecutionDiffDeltas,
  ExecutionParamDiffKind,
  ExecutionParamDiffItem,
  ExecutionLogDiffFirstDivergence,
  ExecutionLogDiffLineType,
  ExecutionLogDiffLine,
  ExecutionLogDiffHunk,
  ExecutionLogDiff,
  ExecutionSummaryBulletSeverity,
  ExecutionSummaryBullet,
  ExecutionDiffResult,
  ExecutionDiffMode,
  ExecutionDiffViewMode,
  ExecutionDiffDrawerProps,
} from '../components/executions/ExecutionDiffDrawer';

/** TanStack Query 缓存键工厂（供调用方按需缓存/失效）。 */
export const executionDiffKeys = {
  all: ['execution-diff'] as const,
  pair: (baseId: string, targetId: string) =>
    ['execution-diff', 'pair', baseId, targetId] as const,
  lastSuccess: (taskId: string, executionId: string) =>
    ['execution-diff', 'last-success', taskId, executionId] as const,
};

/** 对比任意两次执行记录（基线 baseId vs 目标 targetId）。 */
export function compareExecutions(
  baseId: string,
  targetId: string,
  signal?: AbortSignal,
): Promise<ExecutionDiffResult> {
  return client.get<ExecutionDiffResult>('/tasks/executions/compare', {
    params: { baseId, targetId },
    ...(signal ? { signal } : {}),
  });
}

/** 将指定执行自动与同任务最近一次历史成功执行进行对比。 */
export function compareExecutionLastSuccess(
  taskId: string,
  executionId: string,
  signal?: AbortSignal,
): Promise<ExecutionDiffResult> {
  return client.get<ExecutionDiffResult>(
    `/tasks/${encodeURIComponent(taskId)}/executions/${encodeURIComponent(executionId)}/compare-last-success`,
    signal ? { signal } : undefined,
  );
}

export const executionDiffApi = {
  compare: compareExecutions,
  compareLastSuccess: compareExecutionLastSuccess,
};
