/**
 * W40-7 · X-17：员工预算耗尽熔断的**纯决策层**。
 *
 * ## 为什么需要它
 * 预算耗尽（`EMPLOYEE_BUDGET_EXHAUSTED`，409）此前只是一次拒绝：5 分钟一次的值守
 * 员工照跑，钱包空了就每 5 分钟失败一次（一天 288 条失败通知）。运营唯一能做的
 * 是关掉通知通道——真告警跟着一起被关。本文件只做判定与文案（纯函数），
 * 写库（条件停用）/ 审计 / 站内信留在 `EmployeeTriggerRunService`。
 *
 * ## 计数口径：看事件，不加列
 * 本仓没有预算专用的连续失败列，也没有可复用的 Redis 业务计数键（现有 `acf:*`
 * 键都是冷却 / 摘要窗，不是连续计数）；本轮**不加迁移**，判据改为「该员工最近
 * N 条触发运行记录」：
 *   · 全部是 `failed` 且摘要带预算标记 ⇒ 熔断；
 *   · 其中任意一条 `succeeded` / `skipped` ⇒ 不熔断（成功即清零；跳过是
 *     「没发起」，不等于没钱）；
 *   · 不足 N 条 / 最新一条仍是 `running`（崩在收口前）⇒ 不熔断（保守：
 *     没有证据就不动别人的调度）。
 * 标记写在既有 `employee_trigger_runs.errorSummary` 的前缀里，同一模块写、同一
 * 模块读，不改 DDL。
 */

import type { NotificationSeverity } from "../../notification-prefs/entities/notification-deferred-item.entity";

/**
 * 熔断阈值：同员工连续 3 次预算耗尽即停。
 *
 * 为什么不取 1：单次 409 可能是并发预留抢跑、或别的入口刚好占满本层，一次就停
 * 会把「偶发」当「没钱」。为什么不取更大：值守按 5 分钟一拍，3 次 = 15 分钟，
 * 已足够把「抖一下」和「钱包空了」分开；再大就变成继续刷失败通知。
 */
export const BUDGET_BREAKER_THRESHOLD = 3;

/** 摘要前缀里的稳定标记（= 错误码本身，便于人和 grep 同时读懂）。 */
export const BUDGET_FAILURE_MARKER = "EMPLOYEE_BUDGET_EXHAUSTED";

/** `employee_trigger_runs.errorSummary` 是 varchar(500)：标记 + 摘要必须同口径截断。 */
export const BUDGET_FAILURE_SUMMARY_MAX = 500;

/** `employee_trigger.autoPausedReason` 是 varchar(200)。 */
export const AUTO_PAUSED_REASON_MAX = 200;

/** 站内信 kind（`user_notification.kind` 无 CHECK 词表，点号分段沿用既有约定）。 */
export const BUDGET_BREAKER_NOTIFICATION_KIND =
  "employee.trigger.budget_breaker";

/**
 * 站内信级别：站内信闭集是 `info | warning | critical`（迁移 1790000000280 的
 * CHECK），没有 `high`。取 `critical` 承载需求里的「high」：它是闭集里的最高级，
 * 且是 DND 生效时唯一能穿透的级别——「员工已经停摆、要人充值」正属于这类。
 */
export const BUDGET_BREAKER_NOTIFICATION_SEVERITY: NotificationSeverity =
  "critical";

/**
 * 这条异常是不是预算耗尽（`AppError` 把码挂在 `errorCode` 上，不看文案）。
 *
 * 实现已收敛到 `common/errors/error-code-guards`：本文件此前与预算账本侧各有一份
 * 逐字相同的实现，两边一旦改口径，熔断与 409 上抛会各自漂移。
 */
export { isBudgetExhaustedError } from "../../../common/errors/error-code-guards";

/** 给摘要打上预算标记（熔断计数靠它区分「没钱」与「别的错」）。 */
export function markBudgetFailureSummary(summary: string): string {
  const marked = `${BUDGET_FAILURE_MARKER}: ${summary}`;
  return marked.length > BUDGET_FAILURE_SUMMARY_MAX
    ? `${marked.slice(0, BUDGET_FAILURE_SUMMARY_MAX - 1)}…`
    : marked;
}

/** 摘要是否带预算标记（只认本模块写进去的前缀，不做全文模糊匹配）。 */
export function isBudgetFailureSummary(
  text: string | null | undefined,
): boolean {
  return (
    typeof text === "string" && text.startsWith(`${BUDGET_FAILURE_MARKER}:`)
  );
}

/** 判定只需要两列（实体 / raw SQL 行都满足）。 */
export interface BudgetBreakerRunRow {
  status: string;
  errorSummary: string | null;
}

export interface BudgetBreakerVerdict {
  /** 是否达到熔断阈值。 */
  tripped: boolean;
  /** 最新一条往前的连续预算失败条数（未熔断时也返回，供日志/审计）。 */
  consecutive: number;
  /** 本次实际看到的记录条数（< 阈值即证据不足）。 */
  observed: number;
  /** 生效阈值（便于审计里一次说清「按几条判的」）。 */
  threshold: number;
}

/**
 * 按「最近 N 条记录」判定熔断（行必须按 newest-first 传入）。
 *
 * 连续段只数最新那一段：中间成功过一次就重新开始，历史失败不压制恢复后的调度。
 */
export function judgeBudgetBreakerStreak(
  rows: readonly BudgetBreakerRunRow[],
  threshold: number = BUDGET_BREAKER_THRESHOLD,
): BudgetBreakerVerdict {
  let consecutive = 0;
  for (const row of rows) {
    if (row.status !== "failed" || !isBudgetFailureSummary(row.errorSummary)) {
      break;
    }
    consecutive += 1;
  }
  return {
    tripped: consecutive >= threshold,
    consecutive,
    observed: rows.length,
    threshold,
  };
}

/**
 * 值守侧预算闸的判定结果。
 *
 * `no_allocation` 与 `available` 都放行，但分开是为了让日志/审计能说清「这闸今天
 * 为什么没拦」——与 run 级闸记 `limitMissing` 同一个理由。
 */
export type BudgetGateVerdict = "no_allocation" | "available" | "exhausted";

/**
 * 什么算「没钱」：**员工层生效分配存在且可用额度为 0**。
 *
 * 为什么「没有分配行」不算没钱：预算功能晚于值守功能出现，仓里大量员工根本没有
 * 分配行。把「没配置」当成「没钱」会让这些员工的值守在一次发布后集体停摆——那是
 * 行为回归，不是修熔断。没分配 ⇒ 沿用今天的行为（照跑）。
 *
 * `availableRu` 由账本算好（额度 - 已预留 - 已结算 - 已下放子女额度，且已夹到
 * ≥0，见 `EmployeeBudgetService.list`）。本判据不自己算这个式子：熔断要是一份
 * 与账本不同的算法，就会出现「账本说有钱、闸说没钱」的双口径。
 */
export function judgeBudgetGate(availableRu: number | null): BudgetGateVerdict {
  if (availableRu === null || !Number.isFinite(availableRu)) {
    return "no_allocation";
  }
  return availableRu > 0 ? "available" : "exhausted";
}

/** 闸拒绝时挂在 409 params.reason 上的稳定 code（不随文案变化）。 */
export const BUDGET_GATE_DENY_REASON = "employee_trigger_preflight";

/** 闸拒绝时写进 `employee_trigger_runs.errorSummary` 的正文（标记由 markBudgetFailureSummary 加）。 */
export function budgetGateDenialSummary(availableRu: number | null): string {
  const available = availableRu === null ? "0" : String(availableRu);
  return "员工层预算可用额度 " + available + " RU，本次值守运行未发起";
}

/**
 * 人工重新启用时写入一条 `skipped` 运行记录的 skipReason。
 *
 * 为什么需要它：streak 由「该员工最近 N 条记录」判定，而记录是既成事实——充值后
 * 人工启用触发器，若不作证，下一拍只要再失败一次，判据眼里仍是「连续 3 次」
 * （2 条旧失败 + 1 条新失败）⇒ 启用即再停。不加列的前提下，唯一能落地的「人工
 * 干预时刻」就是一条记录本身：`skipped` 在既有口径里是「没有发起运行」，与
 * 「人工重新启用」语义一致，且判据遇到非 failed 行即断开连续段。
 */
export const BUDGET_STREAK_RESET_SKIP_REASON = "manual_reenable_budget_reset";

/** 自动暂停原因（写 `employee_trigger.autoPausedReason`，≤200 字符）。 */
export function budgetPausedReason(
  consecutive: number,
  threshold: number,
): string {
  const reason =
    `连续 ${consecutive} 次预算耗尽（${BUDGET_FAILURE_MARKER}，阈值 ${threshold}）` +
    "，已自动停用；充值后请人工重新启用";
  return reason.length > AUTO_PAUSED_REASON_MAX
    ? reason.slice(0, AUTO_PAUSED_REASON_MAX)
    : reason;
}

export interface BudgetBreakerNoticeInput {
  employeeId: string;
  employeeName?: string | null;
  consecutive: number;
  threshold: number;
  /** 本次被停用的触发器条数。 */
  disabledTriggers: number;
}

export interface BudgetBreakerNotice {
  title: string;
  body: string;
  payload: Record<string, unknown>;
}

/**
 * 站内信文案：必须说清「谁、为什么停、怎么恢复」。
 *
 * 三条硬要求（来自任务书）：含员工 id；写明充值后**手动**开启；不用「系统会自动
 * 恢复」这类会让人不动的措辞——本切片刻意不做自愈。
 */
export function buildBudgetBreakerNotice(
  input: BudgetBreakerNoticeInput,
): BudgetBreakerNotice {
  const name = input.employeeName?.trim();
  const who = name ? `${name}（${input.employeeId}）` : input.employeeId;
  const title = `员工 ${input.employeeId} 预算耗尽，定时触发已自动停用`;
  const body =
    `员工 ${who} 连续 ${input.consecutive} 次因预算耗尽（${BUDGET_FAILURE_MARKER}）` +
    `失败，达到阈值 ${input.threshold}，其 ${input.disabledTriggers} 条定时触发已自动停用，` +
    "避免继续刷失败通知。请调整预算分配，充值后手动开启定时计划" +
    "（系统不会自动恢复）。";
  return {
    title,
    body,
    payload: {
      employeeId: input.employeeId,
      employeeName: name ?? null,
      errorCode: BUDGET_FAILURE_MARKER,
      consecutiveFailures: input.consecutive,
      threshold: input.threshold,
      disabledTriggers: input.disabledTriggers,
      manualReenableRequired: true,
    },
  };
}
