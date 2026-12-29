/**
 * R82-X3：工作台 @ 提及检索单源降级的结构化事实（reason / severity / repair）。
 *
 * 与 R80-U1 的 search 分面降级同型：既有 `degradedKinds: string[]` 只回答「哪些源降级了」，
 * UI 只能说「某某不可用」，给不出原因与可执行的恢复动作。本模块把一次源查询失败归一为稳定短码：
 *  - reason   `timeout` | `source_query_failed`（稳定短码，前端可据此选文案/策略）
 *  - severity `warning`（瞬时超时，可重试）/ `degraded`（源查询失败，结果不完整）
 *  - repair   `retry`（可执行的恢复动作：重跑同一检索）
 * `degradedKinds` 原样保留（向后兼容），degradations 为新增可选字段。
 */

import type { WorkbenchMentionKind } from "./dto/workbench-mentions.dto";

export const WORKBENCH_MENTION_DEGRADATION_REASONS = [
  "timeout",
  "source_query_failed",
] as const;
export type WorkbenchMentionDegradationReason =
  (typeof WORKBENCH_MENTION_DEGRADATION_REASONS)[number];

export const WORKBENCH_MENTION_DEGRADATION_SEVERITIES = [
  "warning",
  "degraded",
] as const;
export type WorkbenchMentionDegradationSeverity =
  (typeof WORKBENCH_MENTION_DEGRADATION_SEVERITIES)[number];

export const WORKBENCH_MENTION_DEGRADATION_REPAIRS = ["retry"] as const;
export type WorkbenchMentionDegradationRepair =
  (typeof WORKBENCH_MENTION_DEGRADATION_REPAIRS)[number];

/** 单个提及检索源的降级事实。 */
export interface WorkbenchMentionDegradation {
  kind: WorkbenchMentionKind;
  reason: WorkbenchMentionDegradationReason;
  severity: WorkbenchMentionDegradationSeverity;
  repair: WorkbenchMentionDegradationRepair;
}

const TIMEOUT_CODE_RE =
  /ETIMEDOUT|ESOCKETTIMEDOUT|57014|statement[_ ]?timeout/i;
const TIMEOUT_TEXT_RE = /timeout|timed out/i;

function errorCode(err: unknown): string {
  if (typeof err !== "object" || err === null) return "";
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : "";
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === "string" ? err : "";
}

/** 把一次源查询失败归一为稳定短码（纯函数，可单测）。 */
export function classifyWorkbenchMentionDegradation(err: unknown): {
  reason: WorkbenchMentionDegradationReason;
  severity: WorkbenchMentionDegradationSeverity;
  repair: WorkbenchMentionDegradationRepair;
} {
  const timedOut =
    TIMEOUT_CODE_RE.test(errorCode(err)) ||
    TIMEOUT_TEXT_RE.test(errorText(err));
  if (timedOut) {
    return { reason: "timeout", severity: "warning", repair: "retry" };
  }
  return {
    reason: "source_query_failed",
    severity: "degraded",
    repair: "retry",
  };
}

export function buildWorkbenchMentionDegradation(
  kind: WorkbenchMentionKind,
  err: unknown,
): WorkbenchMentionDegradation {
  return { kind, ...classifyWorkbenchMentionDegradation(err) };
}
