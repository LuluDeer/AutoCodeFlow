/**
 * P1-3 · run 级预算闸（纯函数，零 IO / 无 Nest 依赖）。
 *
 * ## 为什么需要它
 * 节点侧只有「存在性检查」：`node_run.budget_allocation_id` 指向的
 * `budget_allocation` 行存在且本层 `reserved > 0`（`node-runtime.service.ts`
 * 的 start 闸）；会话侧的硬上限是会话快照里的 steps / tokens / wallClock /
 * toolCalls（`AgentBudgetService.check`）。两者都没有约束「一次 run 累计花了
 * 多少」——一次 run 的总花销没有任何上限。
 *
 * 真正的额度载体是既有表 `budget_allocation`（`scope='run'`、`scope_id=<runId>`，
 * `amount_ru` 是额度，`reserved` / `settled` 是累计占用）。`orchestration_run`
 * 本身**没有任何预算列**，故本闸只读既有账本，不新增表 / 列 / 迁移。
 *
 * ## 判定口径
 *  - **runLimit 缺失 ⇒ 刻意 fail-open（不收紧）**：读不到该 run 当前生效的
 *    run-scope allocation（或 amount_ru 不可解析）时返回 allow，不造默认额度、
 *    不默认更严。这与既有「读不到策略时不回落到更严」的取舍一致。这里可以
 *    fail-open，是因为预算闸**不是授权证据**：它只回答「还能花多少」，不回答
 *    「能不能做」——权限仍由 JWT / Roles、租约 fencing、能力闸、权限快照等
 *    fail-closed 的判据把守。反过来，那些闸门侧的授权证据一旦缺失必须
 *    fail-closed（缺证据 = 拒绝）；预算只是额度限流，不是授权。
 *  - `runReserved + requested > runLimit` ⇒ deny（reason 是稳定 code）。
 *  - **已 settle 逼近上限**（settled ≥ limit 的 80%，见
 *    `RUN_BUDGET_SETTLED_DEGRADE_PERCENT`）⇒ degrade：允许收尾类动作
 *    （settle / release / cancel / 收束），拒绝新派生；避免把正在跑的一批
 *    全部判死。本函数只给 verdict，动作分类由调用方按「是否派生」决定。
 *  - 其余 ⇒ allow。
 *
 * 本函数**不做预留**（不写 reserved）：`budget_allocation` 有
 * `chk_budget_not_over CHECK (reserved + settled <= amount_ru)`，预留语义仍
 * 属于既有预算账本；本闸只做「判定 + 可观测」。
 *
 * 金额一律换算成 1e-4 RU 的 bigint 整数（与 employee/budget/budget.util.ts
 * 同精度），全程不经过浮点。
 */

/** run 级预算闸三态。 */
export type RunBudgetVerdict = "allow" | "deny" | "degrade";

/** 稳定 reason code（落库 / 对账 / 测试断言用，不随文案变化）。 */
export const RUN_BUDGET_REASONS = {
  /** runLimit 缺失或不可解析：刻意 fail-open，不收紧。 */
  limitMissing: "run_budget_limit_missing_fail_open",
  /**
   * 可选配置键存在但值不是合法金额（非数字 / 负值 / 科学计数法 / 超位数）：
   * 同样刻意 fail-open——配置写错不该把正常 run 全判死，但必须留痕并可被日志点名。
   */
  limitInvalid: "run_budget_limit_invalid_fail_open",
  /** reserved + requested 未超限，且 settle 未逼近上限。 */
  withinLimit: "run_budget_within_limit",
  /** reserved + requested 超过 limit：拒绝新占用。 */
  exceeded: "run_budget_reserved_plus_requested_exceeds_limit",
  /** 已 settle 达到 limit 的降级阈值：只许收尾，拒绝新派生。 */
  settledNearLimit: "run_budget_settled_near_limit",
} as const;

export type RunBudgetReason =
  (typeof RUN_BUDGET_REASONS)[keyof typeof RUN_BUDGET_REASONS];

/**
 * 「已 settle 逼近上限」的阈值（百分比）：settled ≥ limit × 80% ⇒ degrade。
 * 取 80% 而不是 100%：等到 settle 真顶满时在途批量已被判死，降级要提前一档。
 */
export const RUN_BUDGET_SETTLED_DEGRADE_PERCENT = 80;

export interface RunBudgetGateInput {
  /** 该 run 当前生效的 run-scope allocation 的本层 reserved。 */
  runReserved?: string | number | null;
  /** 同行的 settled（已花掉的额度）。 */
  runSettled?: string | number | null;
  /** 同行的 amount_ru；缺失 / 不可解析 ⇒ fail-open。 */
  runLimit?: string | number | null;
  /** 本次要新增占用的额度；startRun 阶段没有派生金额时传 0。 */
  requested?: string | number | null;
}

export interface RunBudgetGateDecision {
  verdict: RunBudgetVerdict;
  reason: RunBudgetReason;
}

const RU_SCALE = 10_000n;
/** numeric(18,4) 的合法文本：最多 14 位整数 + 最多 4 位小数。 */
const RU_DECIMAL = /^(\d{1,14})(?:\.(\d{1,4}))?$/;

/**
 * RU 金额 → 1e-4 RU 的 bigint 单位。接受 number / 十进制字符串；
 * 负数、NaN、科学计数法、超位数等非法形态返回 null（不抛）。
 */
function ruUnits(raw: unknown): bigint | null {
  let text: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return null;
    // number 走四舍五入到 1e-4 RU（调用方用浮点算出来的 0.1 + 0.2 不该被当成
    // 超过 4 位小数的垃圾）；字符串（PG numeric 的 ::text）仍走下面的精确正则。
    const rounded = Math.round(raw * 10_000);
    return Number.isSafeInteger(rounded) ? BigInt(rounded) : null;
  } else if (typeof raw === "string") {
    text = raw.trim();
  } else {
    return null;
  }
  const matched = RU_DECIMAL.exec(text);
  if (!matched) return null;
  const intPart = BigInt(matched[1]);
  const fracPart = (matched[2] ?? "").padEnd(4, "0");
  return intPart * RU_SCALE + (fracPart ? BigInt(fracPart) : 0n);
}

/**
 * 把 numeric(18,4) 文本 / number 换成 1e-4 RU 的 bigint 整数（导出给「预留点」
 * 判定复用）。只包一层 `ruUnits`：金额解析全仓只有这一份实现，第二份必然漂移。
 */
export function toRuUnits(raw: unknown): bigint | null {
  return ruUnits(raw);
}

/**
 * 归一 driver 的两种返回形状（[rows, affected] 元组 / 裸 rows）后取首行。
 *
 * 账本读面（`reserve` 的 SELECT … FOR UPDATE、本模块的只读判定）都只关心首行；
 * 这一份实现是唯一的一份——判定侧与上限解析侧各写一遍必然漂移。
 */
export function firstRowOf<T>(result: unknown): T | null {
  if (Array.isArray(result) && Array.isArray(result[0])) {
    return ((result[0] as T[] | undefined) ?? [])[0] ?? null;
  }
  const rows = Array.isArray(result) ? (result as T[]) : [];
  return rows[0] ?? null;
}

/** 1e-4 RU 整数 → numeric(18,4) 文本（定点换算，全程不经过浮点）。 */
export function formatRuUnits(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const fraction = String(abs % RU_SCALE).padStart(4, "0");
  return `${negative ? "-" : ""}${abs / RU_SCALE}.${fraction}`;
}

/**
 * 判定一次 run 级预算请求。
 *
 * 优先级：limit 缺失（allow / fail-open）→ 超限（deny）→ settle 逼近上限
 * （degrade）→ allow。deny 优先于 degrade：已超限时更严的结论胜出。
 *
 * 只有 runLimit 的缺失/非法走 fail-open；reserved / settled / requested 的
 * 缺失或非法按 0 计（它们来自 numeric(18,4) 列，正常读取不会坏；不凭坏值
 * 凭空造出更严的拒绝）。
 */
export function judgeRunBudget(
  input: RunBudgetGateInput,
): RunBudgetGateDecision {
  const limit = ruUnits(input.runLimit);
  if (limit === null) {
    return { verdict: "allow", reason: RUN_BUDGET_REASONS.limitMissing };
  }
  const reserved = ruUnits(input.runReserved) ?? 0n;
  const settled = ruUnits(input.runSettled) ?? 0n;
  const requested = ruUnits(input.requested) ?? 0n;

  if (reserved + requested > limit) {
    return { verdict: "deny", reason: RUN_BUDGET_REASONS.exceeded };
  }
  if (
    limit > 0n &&
    settled * 100n >= limit * BigInt(RUN_BUDGET_SETTLED_DEGRADE_PERCENT)
  ) {
    return { verdict: "degrade", reason: RUN_BUDGET_REASONS.settledNearLimit };
  }
  return { verdict: "allow", reason: RUN_BUDGET_REASONS.withinLimit };
}

/**
 * `startRun` 事务前只读：该 run 当前生效的 run-scope 预算分配（至多一行）。
 *
 *  · `scope='run' AND scope_id=$1`（可走既有 `idx_budget_scope (scope, scope_id)`）；
 *  · `period @> now()`：只认覆盖当前时刻的周期，历史 / 未来周期不算；
 *  · 多条生效行（服务层无 DB 唯一约束兜底）按 created_at DESC, id DESC 取一条，
 *    保证同一时刻判定确定；
 *  · 纯 SELECT，无 FOR UPDATE、不写任何行——本切片只判定，不预留。
 */
export const SELECT_ACTIVE_RUN_BUDGET_SQL = `
  SELECT "amount_ru"::text AS "amountRu",
         "reserved"::text AS "reserved",
         "settled"::text AS "settled"
    FROM "budget_allocation"
   WHERE "scope" = 'run'
     AND "scope_id" = $1::uuid
     AND "period" @> now()
   ORDER BY "created_at" DESC, "id" DESC
   LIMIT 1
`;

/** 上面 SELECT 的行形状（numeric 以 ::text 取出，避免 driver 精度损失）。 */
export interface RunBudgetAllocationRow {
  amountRu?: string | number | null;
  reserved?: string | number | null;
  settled?: string | number | null;
}

/**
 * run 可观测字段的保留键：`orchestration_run.context_snapshot.runBudgetGate`
 * = `{ verdict, reason }`。不造新表 / 新列，不改 DTO。
 */
export const RUN_BUDGET_GATE_SNAPSHOT_KEY = "runBudgetGate";
