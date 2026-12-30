import { QueryFailedError } from "typeorm";
import type { Executor } from "./entities/executor.entity";
import type { ExecutionRetryKind } from "../task/entities/task-execution.entity";

/**
 * 执行器传输/重试分类纯判定（自 executor.service.ts 抽出）。
 * 由 executor.service.ts 重新导出以保持既有 import 面。
 */
/**
 * A-10（执行器域审计 P3）：PG 唯一约束冲突判定（SQLSTATE 23505）。
 * register 的「按地址 findOne → 无行则 insert」是 check-then-act——同地址并发
 * 首注册时败者的 save 会撞 uq_executors_address 抛 QueryFailedError（驱动把
 * SQLSTATE 放在 `code` 属性），此前未捕获直接 500。与 task.service 同名私有
 * 函数同款实现（TypeORM 跨驱动：`code` 在 PG driver 上挂顶层，pg 误差在
 * driverError 上也有副本，两处都查）。
 */
export function isUniqueViolation(err: unknown): boolean {
  const maybe = err as
    | (QueryFailedError & { code?: string; driverError?: { code?: string } })
    | undefined
    | null;
  return (
    maybe instanceof QueryFailedError &&
    (maybe.code === "23505" || maybe.driverError?.code === "23505")
  );
}

/**
 * 控制面调用的传输判定结果（ADR-016 分流 + ADR-017 阶段 3 复查补口）。
 *
 * 三态而非两态：**「解析不到」既不是 pull，也不是「可以安全 push」**。
 * 旧实现把两者合并成 push，于是「部署行指向的执行器已被删除」这条确定性故障
 * 变成了「打一个陈旧快照地址、等 90 秒超时」（生产实证 2026-10-22）。
 */
export type ExecutorTransport =
  | { mode: "pull"; executor: Executor }
  /** pull 行 + 协议支持 → 入队；否则走 HTTP（executor 可能为 null = 纯地址寻址）。 */
  | { mode: "push"; executor: Executor | null }
  /**
   * 行身份无法解析（`executorId` 指向的行已被删除/自动清理，或 address-only
   * 寻路命中同址多行、无法确定目标行）。
   *
   * 调用方**必须**按失败处理，不得再回退 push。
   */
  | {
      mode: "unresolved";
      executor: null;
      /** 稳定原因码：落 statusMessage / 审计用。 */
      reason: "executor-row-missing" | "executor-address-ambiguous";
    };

/**
 * 机器面认证 + 行解析的**一次成型**结果（ADR-017 决策 §3 补全，工单 11）。
 *
 * 为什么把「认证」与「定位行」合成一个入口：两者分开时，同址多行 + 无指纹的
 * 请求会先被 fail-closed（解析不到行）→ 404，即使调用方持有**自己那行**的
 * per-executor 令牌、也自报了行 id。合并后可以按「令牌绑定的行」来定位，
 * 而不是靠地址猜。
 */
export interface MachineAuthResult {
  ok: boolean;
  /** 认证通过时定位到的行；共享令牌 + 同址多行歧义时为 null（维持既有 404 语义）。 */
  executor: Executor | null;
  /** 凭据来源：per-executor = 按行令牌；shared = 共享令牌；none = 未通过。 */
  via: "per-executor" | "shared" | "none";
  /** 行定位口径（排障用）。 */
  resolvedBy: "fingerprint" | "address" | "reported-id" | "none";
}

/**
 * RT-BUDGET-01（迁移 1790000000090）：重试**成因类别**的唯一映射（触发令牌 →
 * 预算桶）。双预算的全部判定都从这里取类别，避免三个调用方各自拍板。
 *
 * 内部类（引擎抖动/恢复）：
 * - `executor_restart`：执行器注册/心跳发现换了 startupId，把在跑的行终态化后重排；
 * - `stale_recovery`：stale sweep 回收僵尸行后重排。
 * 这两类的共同点是**任务代码没有任何变化**——重跑只是给引擎一次重新派发的机会。
 *
 * 用户类（缺省）：`timeout_retry`（任务自身 timeout 策略触发的重排——超时是任务/
 * 配置侧的事实，不是引擎抖动）以及任何**未知令牌**。未知归用户类是刻意的：
 * 只有能指认引擎内部成因的令牌才配得上内部预算，认不出来的重试不能替引擎开脱
 * （内部预算更宽松，误归即静默多给一次重试）。
 */
export function retryKindForTrigger(
  triggerType?: string | null,
): ExecutionRetryKind {
  switch (triggerType) {
    case "executor_restart":
    case "stale_recovery":
      return "internal";
    default:
      return "user";
  }
}
