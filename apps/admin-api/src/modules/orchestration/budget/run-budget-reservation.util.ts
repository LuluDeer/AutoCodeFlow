/**
 * P0 · 预算闸落到「额度真正被申请」的那一步（fork 逐子预留）。
 *
 * ## 为什么落在这里
 * run 级闸（`run-budget-gate.util.ts`）挂在 `startRun`，但那里 `runId` 才刚
 * 生成：`scope='run' AND scope_id=runId` 的分配行在那一刻不可能存在（全仓也
 * 没有代码会在这一刻建 run 级分配行——行由 employee 预算 API 预先配置），
 * 所以那里恒 fail-open，不具备否决力。额度真正被申请的写点全仓只有一个：
 * `fork()` 里对父节点 allocation 逐子 `reserve`
 * （`join/orchestration-join.service.ts`）。本文件就是那一步之前的判定：
 * 读「即将被扣的那一行」+ `judgeRunBudget`，deny 在写之前抛出。
 *
 * ## 与账本的分工（谁是权威）
 * 本判定**不写任何行**：预留仍由既有 `OrchBudgetPort.reserve` 做，它逐层
 * 条件 UPDATE 才是权威——它能看见祖先层与「子分配之和」，本判定只看这一行。
 * 所以：
 *  - 本判定 deny ⇒ 一定不留（调用方在事务里抛出即回滚：既不预留也不建事实行）；
 *  - 本判定 allow ≠ 账本一定放行：祖先层不足时账本抛既有
 *    `EMPLOYEE_BUDGET_EXHAUSTED`，调用方必须**原样上抛**——改写成「快照非法」
 *    正是「额度不够看起来像系统出错」的根因（见 `isBudgetExhaustedError`）。
 *
 * ## 口径
 *  - `requested` = 这次真正要预留的金额（fork 的 `child.budgetRu`），不是估算；
 *  - `runLimit` = 即将被扣那行的 `amount_ru`（正常是 `scope='run'` 的 run 级
 *    分配，读不到行 ⇒ 该键为 null ⇒ 沿用 util 的刻意 fail-open）；
 *  - 本层已占用按 `reserved + settled` 计，与账本条件 UPDATE
 *    （`amount_ru - reserved - settled - Σchildren >= 请求`）同口径（本判定
 *    不看 Σchildren，故可能比账本宽一格；账本是兜底）。
 */

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  RUN_BUDGET_REASONS,
  formatRuUnits,
  judgeRunBudget,
  toRuUnits,
  type RunBudgetReason,
  type RunBudgetVerdict,
} from "./run-budget-gate.util";

/**
 * 预留前只读：即将被扣的那一行（纯 SELECT，无 FOR UPDATE）。
 *
 * 不加锁的理由：紧随其后的 `reserve` 会 `SELECT … FOR UPDATE` 并做条件 UPDATE，
 * 行的最终一致性由账本保证；本判定只负责「写之前先否决」，抢锁只会把两个
 * 并发 fork 串起来却不改变结论。
 */
export const SELECT_RESERVATION_TARGET_SQL = `
  SELECT "scope",
         "scope_id"::text AS "scopeId",
         "amount_ru"::text AS "amountRu",
         "reserved"::text AS "reserved",
         "settled"::text AS "settled"
    FROM "budget_allocation"
   WHERE "id" = $1::uuid
`;

/** 上面 SELECT 的行形状（numeric 以 ::text 取出，避免 driver 精度损失）。 */
export interface ReservationTargetRow {
  scope?: string | null;
  scopeId?: string | null;
  amountRu?: string | number | null;
  reserved?: string | number | null;
  settled?: string | number | null;
}

/** 一次预留判定的完整证据（deny 时用于错误参数，allow/degrade 时落 span）。 */
export interface NodeReservationCheck {
  allocationId: string;
  /** 账本行上的 scope（正常是 'run'）；读不到行时为 null。 */
  scope: string | null;
  /** 账本行上的 scope_id（正常是 runId）；读不到行时为 null。 */
  scopeId: string | null;
  /** 本次真正要预留的金额（numeric(18,4) 文本）。 */
  requestedRu: string;
  /** 判定前的可用额度 `amount - reserved - settled`（clamp 0）；读不到行时为 null。 */
  availableRu: string | null;
  verdict: RunBudgetVerdict;
  reason: RunBudgetReason;
}

/** 判定依赖的最小面：一个 query。单测可传内存替身，不拖 Nest / TypeORM。 */
export interface ReservationGateDeps {
  query: (sql: string, params: unknown[]) => Promise<unknown>;
}

function firstRow(result: unknown): ReservationTargetRow | null {
  if (Array.isArray(result) && Array.isArray(result[0])) {
    return (result[0] as ReservationTargetRow[])[0] ?? null;
  }
  const rows = Array.isArray(result) ? (result as ReservationTargetRow[]) : [];
  return rows[0] ?? null;
}

function textOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * 判定一次节点预留：读「即将被扣的那一行」+ 判定。
 *
 * 读不到行不 deny：limit 缺失 ⇒ util 的刻意 fail-open（不凭缺证据收紧），
 * 随后 `reserve` 会以 allocation 不存在报错，归类由调用方负责。
 */
export async function judgeNodeReservation(
  deps: ReservationGateDeps,
  args: { allocationId: string; requestedRu: string },
): Promise<NodeReservationCheck> {
  const row = firstRow(
    await deps.query(SELECT_RESERVATION_TARGET_SQL, [args.allocationId]),
  );
  const limit = toRuUnits(row?.amountRu);
  const reserved = toRuUnits(row?.reserved) ?? 0n;
  const settled = toRuUnits(row?.settled) ?? 0n;
  const used = reserved + settled;
  const decision = judgeRunBudget({
    runReserved: formatRuUnits(used),
    runSettled: row?.settled ?? null,
    runLimit: row?.amountRu ?? null,
    requested: args.requestedRu,
  });
  return {
    allocationId: args.allocationId,
    scope: textOf(row?.scope),
    scopeId: textOf(row?.scopeId),
    requestedRu: args.requestedRu,
    availableRu:
      limit === null ? null : formatRuUnits(limit > used ? limit - used : 0n),
    verdict: decision.verdict,
    reason: decision.reason,
  };
}

/**
 * deny 的拒绝形状：复用既有 `EMPLOYEE_BUDGET_EXHAUSTED`(409)，不新增码表条目。
 *
 * `reason` 是稳定 code（不随文案变化），既有 zh 模板不渲染该键——它只用于
 * 对账 / 日志 / 测试断言。
 */
export function nodeReservationDeniedError(
  check: NodeReservationCheck,
): AppError {
  return new AppError(ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED, {
    layer: check.scope ?? "run",
    scopeId: check.scopeId ?? check.allocationId,
    availableRu: check.availableRu ?? "0.0000",
    requestedRu: check.requestedRu,
    reason: check.reason,
  });
}

/** 判断一个异常是否是账本给出的预算耗尽码（409 原样上抛，不改写）。 */
export function isBudgetExhaustedError(err: unknown): boolean {
  const code = (err as { errorCode?: unknown } | null)?.errorCode;
  return code === ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED;
}

/** fork span payload 上的保留键：`budgetGate`（不造新表 / 新列）。 */
export const FORK_BUDGET_GATE_PAYLOAD_KEY = "budgetGate";

/** degrade 的可观测投影（deny 不会走到写出：事务已回滚）。 */
export interface NodeReservationSummary {
  allocationId: string | null;
  verdict: "allow" | "degrade";
  reason: RunBudgetReason;
  /** 本次判定的子分支数。 */
  checked: number;
  /** 其中判成 degrade 的数量（>0 即 `verdict='degrade'`）。 */
  degraded: number;
  /** 逐子真正要预留的金额，用于与账本对账。 */
  requestedRu: string[];
}

/** 把一轮 fork 的逐子判定压成一条可观测记录。 */
export function summarizeNodeReservationChecks(
  allocationId: string | null,
  checks: readonly NodeReservationCheck[],
): NodeReservationSummary {
  const degradedChecks = checks.filter((check) => check.verdict === "degrade");
  return {
    allocationId,
    verdict: degradedChecks.length > 0 ? "degrade" : "allow",
    reason:
      degradedChecks[0]?.reason ??
      checks[0]?.reason ??
      RUN_BUDGET_REASONS.withinLimit,
    checked: checks.length,
    degraded: degradedChecks.length,
    requestedRu: checks.map((check) => check.requestedRu),
  };
}
