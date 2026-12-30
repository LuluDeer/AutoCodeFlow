import type { AuthUser } from "../../common/interfaces/auth-user.interface";

/**
 * 批量任务操作共用（自 task.controller.ts 抽出）：逐项执行 + 收集失败 + 落一条审计。
 * 行为与原内联实现一致（失败项形状 `{ id, error }`，审计 detail 为 `{ taskIds }`）。
 */
export interface BatchTaskAuditLogger {
  log(payload: {
    userId?: number;
    username?: string;
    action: string;
    resource?: string;
    detail?: Record<string, unknown>;
    ip?: string;
  }): Promise<unknown>;
}

export async function runBatchTaskAction<T>(opts: {
  taskIds: string[];
  action: string;
  user: AuthUser;
  ip: string | undefined;
  audit: BatchTaskAuditLogger;
  run: (id: string) => Promise<T>;
}): Promise<Array<T | { id: string; error: string }>> {
  const results = await Promise.all(
    opts.taskIds.map((id) =>
      opts.run(id).catch((err: Error) => ({ id, error: err.message })),
    ),
  );
  await opts.audit.log({
    userId: opts.user?.id,
    username: opts.user?.username,
    action: opts.action,
    resource: "task",
    detail: { taskIds: opts.taskIds },
    ip: opts.ip,
  });
  return results;
}
