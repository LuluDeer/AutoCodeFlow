/**
 * UX-OPT-6 · 审批与待办紧急度三档指示器。
 *
 * 按等待时长（`waitingSince`）与截止时间（`dueAt`）分为三档：
 *  - `normal`：等待 < 10 分钟且未临期（不渲染标签，避免视觉噪音）；
 *  - `elevated`：等待 10–30 分钟或 2 小时内到期（琥珀色标签 + 行/卡左侧 3px 竖条）；
 *  - `urgent`：等待 ≥ 30 分钟或已逾期（危险色标签 + 左侧 3px 竖条 + 柔和呼吸圆点；
 *    `prefers-reduced-motion: reduce` 下退化为静态高对比实点）。
 *
 * 文案由调用方按所属路由的 i18n 单元传入（`inbox.*` / `myTodo.*`），避免跨路由
 * 单元静态耦合。
 */
import '../../styles/ux-approval-urgency.css';
import { formatApprovalTimeLeft } from '../agent/approval-answer';

export const URGENCY_WAIT_ELEVATED_MS = 10 * 60 * 1000;
export const URGENCY_WAIT_URGENT_MS = 30 * 60 * 1000;
export const URGENCY_DUE_SOON_MS = 2 * 60 * 60 * 1000;

export type ApprovalUrgencyLevel = 'normal' | 'elevated' | 'urgent';

export type ApprovalUrgencyReason =
  | 'none'
  | 'wait_elevated'
  | 'due_soon'
  | 'wait_urgent'
  | 'overdue';

export interface ApprovalUrgencyInfo {
  level: ApprovalUrgencyLevel;
  reason: ApprovalUrgencyReason;
  waitedMs: number | null;
  dueInMs: number | null;
}

export interface ApprovalUrgencyLabels {
  elevated: string;
  urgent: string;
  dueSoon?: string;
  overdue?: string;
}

export interface ApprovalUrgencyBadgeProps {
  /** 等待起始时间（ISO 字符串）。 */
  waitingSince?: string | null;
  /** 截止时间（ISO 字符串）。 */
  dueAt?: string | null;
  /** 可选当前时间戳（毫秒），供测试注入确定性时钟。 */
  now?: number;
  /** 可选显式档位覆盖（例如只读参考行传 `normal` 静默隐藏）。 */
  level?: ApprovalUrgencyLevel;
  /** 本地化标签（由调用方从本路由 i18n 单元提供）。 */
  labels: ApprovalUrgencyLabels;
  className?: string;
}

function parseTimestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const ts = Date.parse(value);
  return Number.isNaN(ts) ? null : ts;
}

/**
 * 计算紧急度三档：优先判定 `urgent`（已逾期或等待 ≥ 30m），其次 `elevated`
 * （2h 内到期或等待 10–30m），其余为 `normal`。
 */
export function computeApprovalUrgency(input: {
  waitingSince?: string | null;
  dueAt?: string | null;
  now?: number;
}): ApprovalUrgencyInfo {
  const nowMs = input.now ?? Date.now();
  const waitTs = parseTimestamp(input.waitingSince);
  const dueTs = parseTimestamp(input.dueAt);

  const waitedMs = waitTs === null ? null : Math.max(0, nowMs - waitTs);
  const dueInMs = dueTs === null ? null : dueTs - nowMs;

  if (dueInMs !== null && dueInMs <= 0) {
    return { level: 'urgent', reason: 'overdue', waitedMs, dueInMs };
  }
  if (waitedMs !== null && waitedMs >= URGENCY_WAIT_URGENT_MS) {
    return { level: 'urgent', reason: 'wait_urgent', waitedMs, dueInMs };
  }
  if (dueInMs !== null && dueInMs <= URGENCY_DUE_SOON_MS) {
    return { level: 'elevated', reason: 'due_soon', waitedMs, dueInMs };
  }
  if (waitedMs !== null && waitedMs >= URGENCY_WAIT_ELEVATED_MS) {
    return { level: 'elevated', reason: 'wait_elevated', waitedMs, dueInMs };
  }
  return { level: 'normal', reason: 'none', waitedMs, dueInMs };
}

/** 返回行 / 卡片容器对应的左侧 3px 紧急度竖条类名。 */
export function urgencyRowClassName(level: ApprovalUrgencyLevel): string {
  if (level === 'urgent') return 'acf-urgency-row--urgent';
  if (level === 'elevated') return 'acf-urgency-row--elevated';
  return '';
}

function resolveBadgeText(
  effectiveLevel: Exclude<ApprovalUrgencyLevel, 'normal'>,
  reason: ApprovalUrgencyReason,
  hasOverride: boolean,
  labels: ApprovalUrgencyLabels,
): string {
  if (effectiveLevel === 'urgent') {
    if (!hasOverride && reason === 'overdue' && labels.overdue) return labels.overdue;
    return labels.urgent;
  }
  if (!hasOverride && reason === 'due_soon' && labels.dueSoon) return labels.dueSoon;
  return labels.elevated;
}

export default function ApprovalUrgencyBadge({
  waitingSince,
  dueAt,
  now,
  level,
  labels,
  className,
}: ApprovalUrgencyBadgeProps) {
  const nowMs = now ?? Date.now();
  const info = computeApprovalUrgency({ waitingSince, dueAt, now: nowMs });
  const effectiveLevel = level ?? info.level;
  // R92-F2（R15 范式）：剩余时间 m:ss；过期/未知返回 null（不显示 0:00 假倒计时）。
  const timeLeft = dueAt ? formatApprovalTimeLeft(nowMs, dueAt) : null;

  if (effectiveLevel === 'normal') return null;

  const text = resolveBadgeText(effectiveLevel, info.reason, level !== undefined, labels);
  const badgeClass = [
    'acf-urgency-badge',
    `acf-urgency-badge--${effectiveLevel}`,
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span
      className={badgeClass}
      data-testid="approval-urgency-badge"
      data-urgency-level={effectiveLevel}
      data-urgency-reason={level !== undefined ? effectiveLevel : info.reason}
      aria-label={text}
    >
      {effectiveLevel === 'urgent' ? (
        <span
          className="acf-urgency-dot"
          data-testid="approval-urgency-dot"
          aria-hidden="true"
        />
      ) : null}
      <span className="acf-urgency-label">{text}</span>
      {timeLeft ? (
        <span className="acf-urgency-countdown" data-testid="approval-urgency-countdown">
          {timeLeft}
        </span>
      ) : null}
    </span>
  );
}
