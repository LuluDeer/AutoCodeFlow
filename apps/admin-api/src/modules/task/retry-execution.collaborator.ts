/**
 * W40-8（r76 X-8）：执行级「本次改派」协作者。
 *
 * ## 为什么单独成文件（体量红线，不是审美）
 *
 * 这段逻辑最初写在 `TaskService.retryExecution` 里，一次性把该方法所在文件推过
 * `check-size-caps` 的基线（task.service.ts 的余量只有 2 行）。按本仓既有做法
 * （T2-B4 的 ExecutionRead / ExecutionCallback 同款）把它整体搬进协作者，
 * Facade 只留一行委托——判据、注释、失败语义**逐字搬迁**，不是重写。
 *
 * ## 语义（一句话）
 *
 * 把**这一条执行**重新入队，可指定「本次」派往哪台执行器；`tasks.executorId`
 * （持久 pin）**一个字都不动**。覆写只落在执行行的 `dispatch_override`
 * （迁移 1790000000374），消费侧见 `execution-dispatch-override.ts`。
 *
 * ## 授权：两条都必须走（缺一条就是线上 500）
 *
 * 控制器声明 `@WriteGuard("task", { scope: "ownership" })`，而
 * `WriteGuardEnforcementInterceptor` 的 `REQUIRED_ASSERTION_KIND` 把 ownership
 * 映射到 **'write'** 证据，端点成功返回前查不到就**故意 500**
 * （`WRITE_GUARD_ASSERTION_MISSING`）。
 *
 * `assertCanOperate` 落的是 **'operate'**（ADR-013：只拒 viewer，不是属主校验），
 * 单靠它 ⇒ 成功改派先写库/入队、再被拦截器判 500：**假失败 + 真副作用**。
 * 故顺序与 rollback 一致：先 `assertCanWriteProjectAware`（落 'write' 证），
 * 再 `assertCanOperate`（保留 viewer 拒绝与 TASK_OPERATE_SCOPE 口径）。
 *
 * ## 幂等：一次原子的条件 UPDATE，重复提交 = 409（不是「幂等返回上次结果」）
 *
 * 「回 PENDING」与「写覆写」在同一条 `UPDATE ... WHERE status IS NOT DISTINCT FROM
 * $4` 里完成（ADR-026：**读取时刻的状态必须进 WHERE**）。并发两次提交时 DB 行锁
 * 让恰好一个命中，另一个 affected=0 ⇒ 409。为什么选 409：两次提交可能是**不同的
 * 目标执行器**（双击 / 两人同点），静默成功会让「到底改到了哪台」不可知；
 * 命中 0 行时重读一行就能给出准确原因（已在跑 / 已在队列）。
 *
 * ## 失败补偿
 *
 * 入队失败时把状态还原成读到的原值（同样是条件写，只在「仍是我刚写成的 PENDING」
 * 时还原），覆写保留为「谁曾要求改到哪」的痕迹，再抛 `TASK_ENQUEUE_FAILED`。
 * 还原让位只 warn：PENDING 行有 stale sweep 的 `never_dispatched` 兜底收敛。
 */
import { Logger } from "@nestjs/common";
import type { Queue } from "bullmq";
import type { DataSource } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { UserRole } from "../users/entities/user.entity";
import type { ExecutorService } from "../executor/executor.service";
import { ExecutorStatus } from "../executor/entities/executor.entity";
import { ExecuteMode, type Task } from "./entities/task.entity";
import {
  ExecutionStatus,
  type TaskExecution,
} from "./entities/task-execution.entity";
import {
  buildRetryDispatchOverride,
  isRetryOverrideAllowedStatus,
} from "./execution-dispatch-override";
// 与 trigger 同源的入队参数（退避抖动 / 优先级方向换算）。
import { jitteredRetryDelayMs } from "./retry-backoff.util";
import { toBullPriority } from "../../common/utils/task-priority.util";
import { unwrapPgReturningRows } from "../../common/utils/pg-returning.util";
import { normalizeTaskPriority } from "./entities/task.entity";

/** 调用方主体（JWT）。刻意带 `id`+`role`：'write' 证据需要它们判 ADMIN / 属主。 */
export interface RetryExecutionUser {
  id: number;
  role: UserRole;
  username?: string | null;
}

/** 端点入参（`executorId` 可选 = 沿用任务当前 pin）。 */
export interface RetryExecutionCall {
  taskId: string;
  executionId: string;
  dto?: { executorId?: string | null } | null;
  user?: RetryExecutionUser | null;
}

/**
 * Facade 的**公开能力面**（只声明本协作者真正调用的四个成员，全部是 public，故
 * 传 `TaskService` 实例即可结构化满足——没有模块环，这里不 import 它）。
 *
 * 为什么 `dataSource`/`taskQueue`/`executorService` 不在这里：它们在 Facade 上是
 * `private`，结构化类型**无法**从外部满足（TS 私有成员是标称判据）。故由构造器
 * 单独以句柄传入——本文件不因类型便利去改 Facade 的封装边界。
 */
export interface RetryExecutionFacade {
  findOne(taskId: string): Promise<Task>;
  getExecution(id: string, taskId?: string): Promise<TaskExecution>;
  assertCanWriteProjectAware(
    row: { ownerUserId: number | null; projectId?: string | null },
    user: RetryExecutionUser | null | undefined,
  ): Promise<void>;
  assertCanOperate(
    row: { ownerUserId: number | null; projectId?: string | null },
    user: RetryExecutionUser | null | undefined,
  ): Promise<void>;
}

export class RetryExecution {
  constructor(
    private readonly io: {
      dataSource: DataSource;
      taskQueue: Queue;
      executorService: ExecutorService;
      // 沿用 Facade 的 logger：改派的「让位 warn」必须与派发主链同一上下文，
      // 否则同一次执行的两类日志在排查时会落在两个 logger 名下互相对不上。
      logger: Logger;
    },
    private readonly facade: RetryExecutionFacade,
  ) {}

  async run(call: RetryExecutionCall): Promise<TaskExecution> {
    const { taskId, executionId, dto, user } = call;
    const { dataSource, taskQueue, executorService, logger } = this.io;
    // ① 任务存在性（404 TASK_NOT_FOUND；行谓词 Not(DELETED) 由 findOne 承担）
    const task = await this.facade.findOne(taskId);
    // ② 执行行必须**属于该任务**：getExecution(execId, taskId) 带 taskId 谓词，
    //    不属于时与「不存在」同一个 404（不泄露别的任务下有哪些执行 id）。
    const execution = await this.facade.getExecution(executionId, taskId);
    // ③ 授权：两条都走（顺序与理由见文件头「授权」段）
    await this.facade.assertCanWriteProjectAware(task, user);
    await this.facade.assertCanOperate(task, user);
    // ④ 广播任务不能改派：dispatchBroadcast() 根本不读 executorId，覆写会被**静默**
    //    忽略（用户以为换了台、实际扇出到全体）。用既有的互斥码明确拒绝。
    if (task.executeMode === ExecuteMode.BROADCAST) {
      throw new AppError("TASK_PIN_BROADCAST_EXCLUSIVE");
    }
    // ⑤ 状态快判：只接受 FAILED / WAITING（RUNNING 就是「已在跑」，PENDING 就是
    //    「已在队列」，TIMEOUT 那台可能仍在跑）。真正的裁决在 ⑦ 的条件 UPDATE。
    if (!isRetryOverrideAllowedStatus(execution.status)) {
      throw new AppError("TASK_EXECUTION_RETRY_CONFLICT", {
        executionId,
        status: execution.status,
      });
    }
    // ⑥ 目标执行器：body 点名优先；缺省沿用任务当前 pin（= 单纯重派）；两者都没有
    //    ⇒ 走机队正常派发（不写覆写）。存在性与在线都必须在这里判掉——离线目标若放
    //    过去，用户要等到 dispatch 抛 PINNED_EXECUTOR_OFFLINE（503）才知道白点了。
    const requestedExecutorId = dto?.executorId ?? task.executorId ?? null;
    let targetExecutorId: string | null = null;
    if (requestedExecutorId) {
      const target = await executorService
        .findOne(requestedExecutorId)
        .catch((): null => null);
      if (!target || target.status !== ExecutorStatus.ONLINE) {
        throw new AppError("TASK_EXECUTION_RETRY_TARGET_UNAVAILABLE", {
          executorId: requestedExecutorId,
        });
      }
      targetExecutorId = target.id;
    }
    const override = targetExecutorId
      ? buildRetryDispatchOverride({
          targetExecutorId,
          // 审计对照：任务此刻的 pin（本协作者**不**写它，这里只给证词留坐标）。
          originalExecutorId: task.executorId ?? null,
          operator: {
            userId: user?.id ?? null,
            username: user?.username ?? null,
          },
          requestedAt: new Date(),
        })
      : null;
    // 读时快照：补偿要还原的目标状态。刻意**先取下来**而不是在 catch 里再读
    // `execution.status`——还原必须只依赖本次调用自己看到的事实。
    const previousStatus = execution.status;
    // ⑦ 原子「回队列 + 写覆写」（ADR-026：**读取时刻的状态必须进 WHERE**）。
    //    判据不是「这个执行曾经可改派」，而是「它**此刻**仍停在我读到的那一格」：
    //    并发下别人刚把它推进 RUNNING、或另一次 retry 抢先把它写回 PENDING，这一条
    //    就命中 0 行 ⇒ 让位（重读后 409），绝不按旧快照盖回去。
    //    状态值走 $N 占位（不拼字符串）；无覆写的路径显式写 NULL：一次「按机队重派」
    //    不得继承上一次改派的目标。
    const rawUpdated: unknown = await dataSource.query(
      `UPDATE task_executions
          SET status = 'pending', dispatch_override = $2::jsonb
        WHERE id = $1 AND "taskId" = $3
          AND status IS NOT DISTINCT FROM $4::execution_status_enum
        RETURNING id`,
      [
        executionId,
        override ? JSON.stringify(override) : null,
        taskId,
        previousStatus,
      ],
    );
    const updated = unwrapPgReturningRows<{ id: string }>(rawUpdated);
    if (updated.length === 0) {
      // 命中 0 行 = 抢输（已被别人 claim / 已被另一次 retry 写回 / 已终态化）：
      // warn 让位，重读一次如实报当前状态——不猜，也不把「抢输了」说成「已改派」。
      const fresh = await this.facade.getExecution(executionId, taskId);
      logger.warn(
        "Skipped reassignment of execution " +
          executionId +
          ": row left status " +
          String(previousStatus) +
          " before the conditional update (now " +
          String(fresh.status) +
          ") — yielding to the concurrent writer",
      );
      throw new AppError("TASK_EXECUTION_RETRY_CONFLICT", {
        executionId,
        status: fresh.status,
      });
    }
    // ⑧ 重新入调度：job 载荷与 trigger 同形（{ executionId }，不带 pinnedVersionId
    //    ——本次改派重放**任务当前配置**，不是某条版本快照）。attempts/backoff/
    //    priority 与 trigger 同源，否则同一任务的两次派发在 BullMQ 里行为不一致。
    try {
      await taskQueue.add(
        "execute",
        { executionId },
        {
          attempts: Math.max(1, task.maxRetry ?? 1),
          backoff:
            task.retryDelay > 0
              ? {
                  type: "exponential",
                  delay: jitteredRetryDelayMs(task.retryDelay, 1),
                }
              : undefined,
          priority: toBullPriority(normalizeTaskPriority(task.priority)),
        },
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      try {
        // 补偿同样是**条件写**（ADR-026）：只在「这一行仍是我刚写成的 PENDING」时
        // 还原。别人已经推进过它（claim 了 / 又终态化了）就命中 0 行 ⇒ warn 让位。
        const rawRestored: unknown = await dataSource.query(
          `UPDATE task_executions
              SET status = $2::execution_status_enum
            WHERE id = $1
              AND status IS NOT DISTINCT FROM $3::execution_status_enum
            RETURNING id`,
          [executionId, previousStatus, ExecutionStatus.PENDING],
        );
        const restored = unwrapPgReturningRows<{ id: string }>(rawRestored);
        if (restored.length === 0) {
          logger.warn(
            "Skipped status restore for execution " +
              executionId +
              " after enqueue failure: row is no longer PENDING (another writer " +
              "moved it) — left to the stale PENDING sweep",
          );
        }
      } catch (restoreErr: unknown) {
        logger.warn(
          "Failed to restore status of execution " +
            executionId +
            " after enqueue failure (stale PENDING sweep will converge it): " +
            (restoreErr instanceof Error
              ? restoreErr.message
              : String(restoreErr)),
        );
      }
      logger.error(
        "Failed to enqueue reassignment for execution " +
          executionId +
          ": " +
          message,
      );
      throw new AppError("TASK_ENQUEUE_FAILED", { message });
    }
    logger.log(
      "Execution " +
        executionId +
        " re-queued for retry (reassigned to " +
        (targetExecutorId ?? "(task default dispatch)") +
        ", task pin " +
        (task.executorId ?? "-") +
        " untouched)",
    );
    // 返回落库后的行（status=pending；覆写是内部调度事实，刻意不进公开执行 DTO）。
    return this.facade.getExecution(executionId, taskId);
  }
}
