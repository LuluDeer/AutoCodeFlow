import { deriveExecutionTaskId, normalizePathKeyForWin32 } from '../path-safety';

/**
 * RT-03: reject two live executions whose executionId or task.id collide after
 * Windows path normalization (case folding + trailing dot/space stripping).
 * `liveExecutions` keeps the original strings as keys (kill/heartbeat/logs), so
 * collisions must be detected by comparing normalized keys instead.
 *
 * task.id collisions are rejected only when the raw values differ: the same
 * raw task.id keeps the existing "same task runs serially" semantics (one
 * worker queue / one per-task lock). An invalid task.id is ignored here so the
 * existing async failure channel (failStart callback) stays authoritative.
 */
export function findExecutionKeyCollision(
  liveExecutions: ReadonlyMap<string, { taskId: string }>,
  executionId: string,
  rawTask: unknown,
): string | null {
  const normalizedExecutionId = normalizePathKeyForWin32(executionId);
  for (const activeId of liveExecutions.keys()) {
    if (normalizePathKeyForWin32(activeId) !== normalizedExecutionId) continue;
    return activeId === executionId
      ? `执行 ${executionId} 已在本执行器上活跃`
      : `执行 ${executionId} 已在本执行器上活跃（与 ${activeId} 归一化后同名）`;
  }

  let requestedTaskKey: string | null = null;
  try {
    const rawTaskId =
      typeof rawTask === 'object' && rawTask !== null
        ? (rawTask as Record<string, unknown>).id
        : undefined;
    requestedTaskKey = deriveExecutionTaskId(executionId, rawTaskId);
  } catch {
    // 非法 task.id 保持既有异步失败语义：dispatch 时抛错 → failStart failed 回调。
  }
  if (requestedTaskKey === null) return null;

  const normalizedTaskKey = normalizePathKeyForWin32(requestedTaskKey);
  for (const active of liveExecutions.values()) {
    if (active.taskId === requestedTaskKey) continue;
    if (normalizePathKeyForWin32(active.taskId) === normalizedTaskKey) {
      return `任务 ${requestedTaskKey} 与活跃执行的任务 ${active.taskId} 归一化后同名（大小写不敏感文件系统会共享 .venvs/.node_modules 目录）`;
    }
  }
  return null;
}
