import { Logger } from "@nestjs/common";
import { DataSource } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../common/errors/app-error";
import { AuditService } from "../audit/audit.service";

/** C4-b 前置闸只读的任务快照（避免 task ↔ node 模块循环 import 实体）。 */
export interface PinnedTaskNodeCheck {
  id: string;
  ownerUserId: number | null;
  executorId: string | null;
}

export interface ExecutorCandidate {
  id: string;
}

/**
 * C4-b（D-11）：pinned executor → personal 节点的 owner 前置闸。
 *
 * 只对 `task.executorId` 已钉定的任务生效；无钉定 / 执行器未绑定节点 /
 * 绑定的是 shared 节点时零行为变化（最多一次只读查询）。任务归属人缺失
 * （存量无主任务）与节点 owner 缺失都按越权处理——方向安全。
 *
 * 拒绝前 best-effort 写 `node.dispatch.denied`；审计失败只 warn，403 仍生效。
 */
export async function assertPinnedNodeOwner(
  task: PinnedTaskNodeCheck,
  dataSource: Pick<DataSource, "query">,
  audit: AuditService | null,
  logger: Logger,
): Promise<void> {
  // 非 uuid 的脏 pin 交给既有 dispatch 的 PINNED_EXECUTOR_NOT_FOUND 路径，
  // 不在这里把 400/500 语义提前改写。
  if (!task.executorId || !isUuidShape(task.executorId)) return;
  const rows = (await dataSource.query(
    `SELECT "id", "owner_user_id" AS "ownerUserId", "status"
       FROM "node"
      WHERE "executor_id" = $1 AND "capability_profile" = 'personal'`,
    [task.executorId],
  )) as Array<{ id: string; ownerUserId: number | null; status: string }>;
  const taskOwner =
    task.ownerUserId === null || task.ownerUserId === undefined
      ? null
      : Number(task.ownerUserId);
  const denied = rows.find((row) => {
    const nodeOwner =
      row.ownerUserId === null || row.ownerUserId === undefined
        ? null
        : Number(row.ownerUserId);
    return (
      taskOwner === null ||
      nodeOwner === null ||
      taskOwner !== nodeOwner ||
      row.status === "orphaned" ||
      row.status === "revoked"
    );
  });
  if (!denied) return;
  if (audit) {
    try {
      await audit.log({
        action: "node.dispatch.denied",
        resource: "node",
        resourceId: denied.id,
        detail: {
          taskId: task.id,
          taskOwnerUserId: task.ownerUserId ?? null,
          nodeOwnerUserId: denied.ownerUserId ?? null,
          nodeStatus: denied.status,
          executorId: task.executorId,
          nodeId: denied.id,
        },
      });
    } catch (err: unknown) {
      logger.warn(
        `node.dispatch.denied audit write failed (task=${task.id}, node=${denied.id}): ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
  throw new AppError("PERSONAL_NODE_TASK_FORBIDDEN", { taskId: task.id });
}

/**
 * C4-d：候选执行器的 personal 节点归属过滤。
 *
 * - `pinned`：仅保留 personal 节点 owner === task.ownerUserId 的候选；
 * - `broadcast`：广播不派 personal，凡关联 personal 节点的候选一律剔除。
 *
 * `orphaned` / `revoked` 节点一并剔除（fail-closed）；`offline` 不在这里拦，
 * 由既有 ONLINE 候选过滤负责。未关联 personal 节点的 executor 原样保留。
 */
export async function filterPersonalNodeExecutors<T extends ExecutorCandidate>(
  executors: T[],
  dataSource: Pick<DataSource, "query">,
  taskOwnerUserId: number | null,
  mode: "pinned" | "fleet" | "broadcast",
): Promise<T[]> {
  if (executors.length === 0) return executors;
  const ids = [...new Set(executors.map((executor) => executor.id))];
  const rows = (await dataSource.query(
    `SELECT "executor_id" AS "executorId",
            "owner_user_id" AS "ownerUserId",
            "status"
       FROM "node"
      WHERE "executor_id" = ANY($1::uuid[])
        AND "capability_profile" = 'personal'`,
    [ids],
  )) as Array<{
    executorId: string;
    ownerUserId: number | null;
    status: string;
  }>;
  const byExecutor = new Map(rows.map((row) => [row.executorId, row]));
  const taskOwner =
    taskOwnerUserId === null || taskOwnerUserId === undefined
      ? null
      : Number(taskOwnerUserId);
  return executors.filter((executor) => {
    const node = byExecutor.get(executor.id);
    if (!node) return true;
    if (mode !== "pinned") return false;
    const nodeOwner =
      node.ownerUserId === null || node.ownerUserId === undefined
        ? null
        : Number(node.ownerUserId);
    return (
      taskOwner !== null &&
      nodeOwner !== null &&
      taskOwner === nodeOwner &&
      node.status !== "orphaned" &&
      node.status !== "revoked"
    );
  });
}
