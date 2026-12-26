import type { Task } from "../task/entities/task.entity";
import type { TaskExecution } from "../task/entities/task-execution.entity";

/**
 * W38-3（r73 P0-1 中台半边）：stale sweep 的「已领取回执」两档判据。
 *
 * 抽成纯函数而不是塞进 `recoverStaleExecutionsBody`：那个函数已顶在体量基线
 * （576/576 行、文件 2341/2341）——这里用同一行的条件调用替换旧条件，
 * 不增加 sweep 的非注释行；判据本身可被单测直接钉住。
 *
 * ## 两档语义（lead 裁决）
 *
 * - **未 ack**：年龄超过 `staleMs` ⇒ 照旧恢复 + 重投（现有行为逐字节不变）。
 * - **已 ack**：年龄未超过 `staleMs × 2` ⇒ 不是 stale 候选（保持 RUNNING，
 *   等执行器自己的终态回调）；
 *   年龄超过 `staleMs × 2` ⇒ 只收敛、不重投（孤儿回执）。该行落 FAILED
 *   （`stale_recovered`），但**不进 retryables**，`errorMessage` 带
 *   `claimed_but_never_completed` 以便与普通 stale 恢复区分。
 *
 * 为什么不是「已 ack 就永不收敛」：执行器 ack 后自己崩了，行会永远停在 RUNNING
 * ——「静默消失」变成「静默永远在跑」，同样不可收口。给一个更长的宽限（2×）
 * 让正常长任务有机会自己回调，过期才收敛。
 */

/**
 * 已 ack 行的孤儿宽限倍数：`staleMs × 2`。
 *
 * 必须单独命名（不是字面量 2）：它表达的是「回执给了执行器额外一倍的耐心」，
 * 与 `staleThresholdMs` 的 `max(2×timeout,60s)` 是两个不同来源的因子。
 */
export const CLAIMED_ORPHAN_GRACE_MULTIPLIER = 2;

/** 判据只读这三列：回执时刻、回执世代、当前世代。 */
type ClaimFields = Pick<
  TaskExecution,
  "claimedAt" | "claimedAttemptSeq" | "attemptSeq"
>;

/**
 * 「本次尝试已收到 pull 领取回执」= 有回执时刻 **且** 回执世代等于当前
 * `attemptSeq`。只比 `claimedAt` 不够：claim 自增 `attemptSeq` 后旧回执必须
 * 自动失效（否则重投的新回合会被误判成已 ack、永远不进 stale 候选）。
 */
export function isPullClaimedExecution(exec: ClaimFields): boolean {
  return exec.claimedAt != null && exec.claimedAttemptSeq === exec.attemptSeq;
}

/** 该行在 stale 扫描里的年龄阈值：已 ack 用孤儿宽限，未 ack 原阈值。 */
export function staleThresholdForExecution(
  exec: ClaimFields,
  staleMs: number,
): number {
  return isPullClaimedExecution(exec)
    ? staleMs * CLAIMED_ORPHAN_GRACE_MULTIPLIER
    : staleMs;
}

/**
 * 是否进「超时桶」（按 task.timeout 判 TIMEOUT + timeoutAction 分流）。
 * 已 ack 的孤儿行**一律进 stale 桶**（FAILED / 不重投），不得进超时桶——
 * 超时桶会按 timeoutAction 决定 kill/retry，语义不适用。
 */
export function isTimeoutBucketCandidate<
  T extends { exec: ClaimFields; taskTimeoutSec?: number },
>(candidate: T): candidate is T & { taskTimeoutSec: number } {
  return (
    !isPullClaimedExecution(candidate.exec) &&
    !!candidate.taskTimeoutSec &&
    candidate.taskTimeoutSec > 0
  );
}

/**
 * 重试门的唯一入口：已 ack（孤儿）⇒ 不重试；未 ack ⇒ 沿用既有预算判据。
 *
 * sweep 的 retryables 循环用它替换原来那句 `hasRetryBudget(...)` 判断——
 * 同一行内完成「已 ack 不进 retry 候选」，且未 ack 行的预算调用逐字不变。
 */
export function claimedRetryGate(
  exec: TaskExecution,
  executorService: {
    hasRetryBudget(task: Task, execution: TaskExecution): boolean;
  },
  task: Task,
): boolean {
  return (
    !isPullClaimedExecution(exec) && executorService.hasRetryBudget(task, exec)
  );
}

/**
 * stale 桶的 `errorMessage` 取值（传给 TypeORM `.set()` 的 SQL 表达式）。
 *
 * 同一批 UPDATE 里既有未 ack 的过期行、也有已 ack 的孤儿行；patch 只能有一份，
 * 故用 CASE 按**库内当下的**回执世代选文案：
 *  - 已 ack ⇒ `claimed_but_never_completed: …`（可区分、可检索）；
 *  - 未 ack ⇒ 保持原本文案逐字不变。
 *
 * 为什么复用 `failureReason=stale_recovered` 而不新增枚举值：该枚举受
 * `check-failure-reasons.mjs` 的跨端四方一致性约束（protocol.json / admin /
 * SDK python / executor-node），新增值要动执行器侧契约，不在本切片写域。
 */
export function claimedOrphanErrorMessageSql(): string {
  return (
    `CASE WHEN "claimedAttemptSeq" IS NOT NULL AND "claimedAttemptSeq" = "attemptSeq" ` +
    `THEN 'claimed_but_never_completed: executor acknowledged the pull claim but never sent a terminal callback; not retried' ` +
    `ELSE 'Execution did not complete (recovered by stale sweep)' END`
  );
}
