import { ConflictException } from "@nestjs/common";
import { Task } from "./entities/task.entity";
import type { ExecutionTriggerContext } from "./entities/task-execution.entity";

/**
 * R7 · task-31①：依赖扇出的**逐下游执行段**（触发 + 失败回滚 + 审计）——
 * **逐字节搬迁**自 `task.service.ts` 的 `triggerDependentTasks` 内联段。
 *
 * ## 为什么只搬这一段（payload 组装留在 service 里）
 *
 * payload 组装要用 FEAT-21 的哨兵注入纯函数（`injectUpstreamContext` 等），
 * 而那些函数住在 `task.service.ts`。把它们也搬出来会**净减少** service 的非注释
 * 行、却让 `branchDensity`（比值）反向上穿基线——已实测：搬走 183 行/39 个判定点
 * 后密度 21.1 → 22.7，超基线 21.5。所以这里只搬**不依赖任何 service 内部符号**
 * 的那一段，依赖方向保持单向：`task.service` → 本文件，无循环。
 *
 * ## 依赖注入面（为什么是回调而不是拿 Facade）
 *
 * `trigger` / `rollbackClaim` / `auditLog` / `logger` 全部由调用方传入：本文件
 * 不 import TaskService（那是它自己），因此**零模块环**——与
 * `block-strategy-gate` / `execution-terminal` 同款纪律。行为零变化：每个回调
 * 都直接指向搬迁前调用的同一个方法（`this.trigger` / `this.rollbackDependencyClaim`
 * / `this.audit?.log` / `this.logger`）。
 */

/**
 * R7 · task-31①：触发一个**已 claim** 的下游（**逐字节搬迁**自
 * `triggerDependentTasks`，含 N-14 / NETOPT-3② / R-28 的原注释与日志文案）。
 *
 * 返回：
 * · `"triggered"` —— 正常触发（审计 best-effort，失败只 warn）；
 * · `"discarded"` —— blockStrategy=discard 闸门命中（**有意的抑制**）：claim 已
 *   回滚供重放，但**不计扇出失败**（扇出主链没有故障，N-14 既有口径）；
 * · `"failed"` —— 触发失败：claim 已回滚（缩小不可重试窗口），调用方据此让本批
 *   **不落** depsFiredAt，留给重复回调重放；其余下游照常扇出（逐任务隔离）。
 */
export async function triggerClaimedDependent(input: {
  task: Task;
  triggerPayload: { params?: Record<string, unknown> };
  claimedAt: Date;
  prevLastTriggerTime: Date | null;
  completedTaskId: string;
  /** ADR-048：依赖来源上下文（parentExecutionId + 继承的 correlationId）。 */
  triggerContext: ExecutionTriggerContext;
  /** Facade 的 trigger（保持既有语义：blockStrategy 闸门 + 审计都在它后面）。 */
  trigger: (
    taskId: string,
    payload: { params?: Record<string, unknown> },
    user: null,
    triggerType: "dependency",
    triggerContext: ExecutionTriggerContext,
  ) => Promise<unknown>;
  rollbackClaim: (
    taskId: string,
    claimedAt: Date,
    prev: Date | null,
  ) => Promise<void>;
  auditLog?: (entry: {
    username: string;
    action: string;
    resource: string;
    resourceId: string;
    detail: Record<string, unknown>;
  }) => Promise<void>;
  logger: {
    warn(message: string): void;
    error(message: string): void;
  };
}): Promise<"triggered" | "discarded" | "failed"> {
  const { task, triggerPayload, claimedAt, prevLastTriggerTime } = input;
  try {
    await input.trigger(
      task.id,
      triggerPayload,
      null,
      "dependency",
      input.triggerContext,
    );
  } catch (triggerErr) {
    // N-14：discard 闸门命中（同参在跑）= 有意的抑制而非链路故障——
    // 与一般失败同走 claim 回滚（depsFiredAt 留 NULL 供重放，活跃执行
    // 完成前的下一次完成会再扇出），但降级为 warn 且不计 fanoutFailed
    // （扇出主链没有故障）。
    if (triggerErr instanceof ConflictException) {
      await input.rollbackClaim(task.id, claimedAt, prevLastTriggerTime);
      input.logger.warn(
        `Dependency trigger for task ${task.id} rejected by blockStrategy=discard (same-params active run) — claim rolled back for replay`,
      );
      return "discarded";
    }
    // NETOPT-3②: trigger 失败 → 回滚 claim（缩小不可重试窗口）+ 部分
    // 失败标记（不落 depsFiredAt），并继续扇出其余下游（不改变回调
    // item 的 success 语义——终态已落定，扇出是旁路 best-effort）。
    await input.rollbackClaim(task.id, claimedAt, prevLastTriggerTime);
    input.logger.error(
      `NETOPT-3②: dependency trigger failed for task ${task.id}; claim rolled back, depsFiredAt left NULL for replay: ${
        triggerErr instanceof Error ? triggerErr.message : String(triggerErr)
      }`,
    );
    return "failed";
  }
  try {
    await input.auditLog?.({
      username: "system:dependency",
      action: "task.trigger_dependency",
      resource: "task",
      resourceId: task.id,
      detail: {
        triggerType: "dependency",
        upstreamTaskId: input.completedTaskId,
        dependencyTaskIds: Object.values(task.dependencies ?? {}),
      },
    });
  } catch (auditErr) {
    input.logger.warn(
      `R-28: dependency-trigger audit write failed for task ${task.id} (best-effort, ignored): ${
        auditErr instanceof Error ? auditErr.message : String(auditErr)
      }`,
    );
  }
  return "triggered";
}
