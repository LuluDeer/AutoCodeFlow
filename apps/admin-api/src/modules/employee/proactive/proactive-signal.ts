/**
 * 员工主动汇报（Phase 3 最小主动闭环）：**信号值域与频率判定**的唯一实现。
 *
 * ## 为什么单独一个文件
 *
 * 「哪些事件值得主动打扰人」「多久最多打扰一次」是**纯判据**，与 TypeORM、
 * Nest、通知渠道都无关。把它们抽成纯函数后，反证用例（第二次被抑制、上限改了
 * 行为跟着变、未登记事件不触发）可以逐条直接断言，不必起容器。
 *
 * ## 不新建第二套事件引擎
 *
 * 本文件只定义**信号词表**：信号由既有事实（工作项状态、会话终态、决策单）
 * 推导出来，走既有 `EmployeeTriggerService` 的「cron + leader 门禁」底座
 * （`guardedCron` + `SchedulerService.getStats().isLeader`），不引入新总线。
 */

/** 可触发主动汇报的信号（**显式白名单**，不开放式订阅）。 */
export const PROACTIVE_SIGNALS = {
  /** 工作项进入 `failed` 终态。 */
  WORK_ITEM_FAILED: "work_item_failed",
  /** 员工无人值守会话因预算触顶收敛（`budget_exceeded`）。 */
  BUDGET_EXCEEDED: "budget_exceeded",
  /** 工作项超过 `sla_at` 仍未到终态。 */
  SLA_TIMEOUT: "sla_timeout",
  /** 待人工决策单超过 `sla_at` 仍挂着。 */
  APPROVAL_OVERDUE: "approval_overdue",
} as const;

export type ProactiveSignal =
  (typeof PROACTIVE_SIGNALS)[keyof typeof PROACTIVE_SIGNALS];

/** 信号 → 中文短名（汇报标题只用这一处口径，避免各处自己拼）。 */
export const PROACTIVE_SIGNAL_LABELS: Record<ProactiveSignal, string> = {
  work_item_failed: "工作项失败",
  budget_exceeded: "预算超限",
  sla_timeout: "服务时限超时",
  approval_overdue: "审批逾期",
};

/**
 * 异常即时类信号：`employee.proactive.urgentBypass=true` 时可绕过窗口上限。
 *
 * 默认**不绕过**——「异常即时」是运营可调的加速档，不是默认行为；默认口径是
 * 「同一用户同一员工 24 小时内最多一次」。
 */
export const URGENT_SIGNALS = [
  PROACTIVE_SIGNALS.WORK_ITEM_FAILED,
  PROACTIVE_SIGNALS.BUDGET_EXCEEDED,
  PROACTIVE_SIGNALS.SLA_TIMEOUT,
  PROACTIVE_SIGNALS.APPROVAL_OVERDUE,
] as const;

/** 汇报类别：`urgent` 异常即时 / `routine` 普通进展。 */
export type ProactiveReportClass = "urgent" | "routine";

/**
 * 汇报落库状态。
 *
 * `suppressed_*` 是**一等状态**，不是异常：被抑制的汇报照样落一行，
 * 「为什么这个人没收到」可查（用户静音 / 频率超限）。
 */
export type ProactiveReportStatus =
  "sent" | "suppressed_rate_limited" | "suppressed_muted";

/** 本文件关心的配置（从 `employee.proactive.*` 解析后的形状）。 */
export interface ProactiveLimits {
  /** 总开关：关掉后 ingest 直接返回 disabled，不落任何行。 */
  enabled: boolean;
  /** 窗口长度（小时）。 */
  windowHours: number;
  /** 窗口内最多对外发送几条。 */
  maxPerWindow: number;
  /** 异常即时类是否绕过窗口上限。 */
  urgentBypass: boolean;
}

/** 默认值（与 `docs/atlas/01-apps/admin-api/modules/employee.md` 的表格同源）。 */
export const PROACTIVE_DEFAULT_LIMITS: ProactiveLimits = {
  enabled: true,
  windowHours: 24,
  maxPerWindow: 1,
  urgentBypass: false,
};

/** 信号是否在词表内（未登记的事件**不触发**，不做兜底放行）。 */
export function isProactiveSignal(value: unknown): value is ProactiveSignal {
  return (
    typeof value === "string" &&
    Object.values(PROACTIVE_SIGNALS).includes(value as ProactiveSignal)
  );
}

export function isUrgentSignal(signal: ProactiveSignal): boolean {
  return (URGENT_SIGNALS as readonly ProactiveSignal[]).includes(signal);
}

/** 信号 → 类别（白名单外的值调用方已拦；这里按「未登记即普通」保守归类）。 */
export function classifySignal(signal: ProactiveSignal): ProactiveReportClass {
  return isUrgentSignal(signal) ? "urgent" : "routine";
}

/** 频率判定入参。 */
export interface DispatchDecisionInput {
  /** 窗口内已对外发送的条数（`status="sent"`）。 */
  sentInWindow: number;
  /** 窗口内上限。 */
  maxPerWindow: number;
  /** 本次信号是否属于异常即时类。 */
  urgent: boolean;
  /** 异常即时类是否绕过上限。 */
  urgentBypass: boolean;
}

/** 被抑制的那一支（频率超限）。 */
export interface SuppressedDecision {
  allowed: false;
  reason: string;
  code: "rate_limited";
}

/** 频率判定结果。 */
export type DispatchDecision = { allowed: true } | SuppressedDecision;

/**
 * 是否被抑制（**显式判据**，不依赖判别式窄化）。
 *
 * 为什么不用 `if (!verdict.allowed)` 直接读 `verdict.reason`：本仓
 * `strictNullChecks: false`（BUILD-01 棘轮，`scripts/check-strictness.mjs` 钉住），
 * 字面量布尔判别式在该设置下**不做窄化**，读 `reason` 会得到 TS2339。
 * 把这个依赖收成一次显式判定，读面就与编译设置无关。
 */
export function isSuppressed(
  decision: DispatchDecision,
): decision is SuppressedDecision {
  return decision.allowed === false;
}

/**
 * 频率判定（纯函数，唯一口径）。
 *
 * 顺序刻意是「先判绕过、再判计数」：`urgentBypass=true` 时窗口计数**不参与**
 * 判定，于是「上限改了行为跟着变」在普通信号上仍然成立（反证用例钉这条）。
 */
export function decideDispatch(input: DispatchDecisionInput): DispatchDecision {
  if (input.urgent && input.urgentBypass) return { allowed: true };

  const cap =
    Number.isFinite(input.maxPerWindow) && input.maxPerWindow > 0
      ? Math.trunc(input.maxPerWindow)
      : 1;
  if (input.sentInWindow < cap) return { allowed: true };

  return {
    allowed: false,
    code: "rate_limited",
    reason: `同一员工在 ${cap} 条上限内已汇报 ${input.sentInWindow} 条，本次抑制`,
  };
}

/** 窗口起点（`now - windowHours`）；非法窗口按 24 小时。 */
export function windowStart(now: Date, windowHours: number): Date {
  const hours =
    Number.isFinite(windowHours) && windowHours > 0 ? windowHours : 24;
  return new Date(now.getTime() - hours * 3600 * 1000);
}

/**
 * 汇报标题 / 正文拼装（纯函数）。
 *
 * 只拼业务事实（信号中文名 + 主体标识 + 一句摘要），**不拼错误原文**——
 * 原文可能带凭据/路径；调用方传入的摘要本身会再过一道出站脱敏闸。
 */
export function buildReportTitle(
  signal: ProactiveSignal,
  employeeName: string,
): string {
  const label = PROACTIVE_SIGNAL_LABELS[signal] ?? "异常";
  const who = employeeName.trim() || "数字员工";
  return `${who} · ${label}`;
}

/** 汇报正文：主体 + 摘要 + 一句「去哪里看」。 */
export function buildReportBody(input: {
  signal: ProactiveSignal;
  subjectId: string | null;
  summary: string;
}): string {
  const label = PROACTIVE_SIGNAL_LABELS[input.signal] ?? "异常";
  const subject = input.subjectId ? `（对象 ${input.subjectId}）` : "";
  const summary = input.summary.trim() || "无更多细节";
  return `${label}${subject}：${summary}。详情请看该员工的主动汇报记录。`;
}
