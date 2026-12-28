import { ErrorCode } from "./error-codes";

/**
 * 「这个异常是不是账本说的预算耗尽」的**唯一**判据。
 *
 * ## 为什么必须只有一份
 * 同一个谓词此前在预算账本侧（orchestration/budget）与值守侧（employee/trigger）
 * 各有一份逐字相同的实现。两份的成本不是多几行，而是**漂移无感知**：一侧改了
 * 认码口径（比如开始认某个新码或改成认 reason），另一侧的熔断/上抛判断就会
 * 静默走向反方向——预算耗尽熔断是否触发、409 是否原样上抛，会随调用方不同而不同。
 *
 * ## 口径
 * 只认 `AppError` 挂在 `errorCode` 上的码，不看文案、不看 message：
 * 文案会本地化、会改词，码是契约。
 *
 * 刻意**不**认 `QUOTA_LAYER_EXCEEDED`：配额层（node > employee > user 的
 * 调用次数/条数上限）是「用得太频繁」，预算耗尽（RU 账本）是「没钱」。两者处置
 * 完全不同——配额该等配额窗滚动，预算该充值并停调度。把配额算进预算熔断会让
 * 触发器因为「今天调用次数超了」被停掉，充值也解不开。配额拒绝自己没有
 * `ErrorCode`（它是评估器的 `reasonCode`），所以本判据天然不可能命中它；
 * 这条注释是为了让后人不要"顺手"把两个词表合并。
 */
export function isBudgetExhaustedError(err: unknown): boolean {
  const code = (err as { errorCode?: unknown } | null)?.errorCode;
  return code === ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED;
}
