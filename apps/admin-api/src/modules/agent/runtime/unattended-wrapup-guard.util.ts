/**
 * Wave 57 (BE-10, inspired by R11 + R5) — Unattended Soft-Budget Wrap-Up & Substance Verification Gate.
 *
 * Pure deterministic evaluator governing unattended autonomous agent sessions
 * (`ops_watch`, `employee_run`, `task_trigger`, `cron`):
 *  1. Soft-budget wrap-up nudge (once) at `currentStep >= Math.floor(maxSteps * 0.78)`:
 *     steers the agent to execute final verification and deliver a concise report
 *     before hitting the hard step cutoff (`budget_exceeded`).
 *  2. Substance verification gate (once) on attempted plain-text completion with
 *     `0` successful verification/action tool calls AND `0` artifacts AND no explicit
 *     `NO_ACTION_REQUIRED` marker: prevents hallucinated hollow completions!
 */

export const UNATTENDED_WRAPUP_SESSION_KINDS = [
  "ops_watch",
  "employee_run",
  "task_trigger",
  "cron",
] as const;

export type UnattendedWrapUpSessionKind =
  (typeof UNATTENDED_WRAPUP_SESSION_KINDS)[number];

export const UNATTENDED_SOFT_WRAPUP_RATIO = 0.78;
export const UNATTENDED_NO_ACTION_MARKER = "NO_ACTION_REQUIRED";

const UNATTENDED_KIND_SET: ReadonlySet<string> = new Set(
  UNATTENDED_WRAPUP_SESSION_KINDS,
);

const NO_ACTION_MARKER_RE = /\bNO_ACTION_REQUIRED\b/;

export interface UnattendedWrapUpInput {
  sessionKind: string;
  currentStep: number;
  maxSteps: number;
  softNudgeAlreadySent: boolean;
  toolCallCount: number;
  successfulToolCallCount: number;
  artifactCount: number;
  /**
   * Non-empty string when the model attempted a plain-text completion (no tool_calls).
   * Omit / pass `null` or `""` when evaluating at a mid-loop step boundary before LLM call.
   */
  candidateFinalReply?: string | null;
  substanceRetryAlreadyUsed: boolean;
}

export type UnattendedWrapUpAction =
  "allow" | "soft_wrapup_nudge" | "substance_gate_retry";

export type UnattendedWrapUpReason =
  | "non_unattended_session_kind"
  | "soft_budget_threshold_reached"
  | "soft_nudge_already_sent"
  | "within_step_budget"
  | "hollow_completion_blocked"
  | "substance_retry_already_used"
  | "completion_substantiated"
  | "explicit_no_action_required";

export interface UnattendedWrapUpDecision {
  action: UnattendedWrapUpAction;
  reason: UnattendedWrapUpReason;
  nudgeMessage: string | null;
  softBudgetThresholdStep: number | null;
  remainingSteps: number;
  isUnattended: boolean;
}

/** Returns true strictly for unattended autonomous session kinds. */
export function isUnattendedWrapUpSessionKind(
  sessionKind: string | null | undefined,
): boolean {
  if (typeof sessionKind !== "string") return false;
  return UNATTENDED_KIND_SET.has(sessionKind.trim().toLowerCase());
}

/** Returns true when the reply explicitly contains the `NO_ACTION_REQUIRED` marker. */
export function hasExplicitNoActionRequiredMarker(
  reply: string | null | undefined,
): boolean {
  if (typeof reply !== "string" || !reply.trim()) return false;
  return NO_ACTION_MARKER_RE.test(reply);
}

/** Computes the soft-budget wrap-up step threshold: `Math.floor(maxSteps * 0.78)`. */
export function computeSoftWrapUpStep(maxSteps: number): number | null {
  if (
    typeof maxSteps !== "number" ||
    !Number.isFinite(maxSteps) ||
    maxSteps <= 0
  ) {
    return null;
  }
  return Math.floor(Math.floor(maxSteps) * UNATTENDED_SOFT_WRAPUP_RATIO);
}

function toNonNegativeInt(raw: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return 0;
  return Math.floor(raw);
}

/**
 * Evaluates unattended soft-budget wrap-up and substance verification gates.
 *
 * Call sites in `AgentRuntimeService`:
 *  - Pre-step (mid-loop, `candidateFinalReply: null`): checks `soft_wrapup_nudge` at
 *    `currentStep >= Math.floor(maxSteps * 0.78)` (once per session).
 *  - Completion gate (no tool_calls, `candidateFinalReply: replyContent`): checks
 *    `substance_gate_retry` when `successfulToolCallCount === 0 && artifactCount === 0`
 *    and no explicit `NO_ACTION_REQUIRED` marker is present (once per session).
 */
export function evaluateUnattendedWrapUp(
  input: UnattendedWrapUpInput,
): UnattendedWrapUpDecision {
  const safeMaxSteps = toNonNegativeInt(input.maxSteps);
  const safeCurrentStep = toNonNegativeInt(input.currentStep);
  const remainingSteps = Math.max(0, safeMaxSteps - safeCurrentStep);
  const softBudgetThresholdStep = computeSoftWrapUpStep(safeMaxSteps);
  const isUnattended = isUnattendedWrapUpSessionKind(input.sessionKind);

  if (!isUnattended) {
    return {
      action: "allow",
      reason: "non_unattended_session_kind",
      nudgeMessage: null,
      softBudgetThresholdStep,
      remainingSteps,
      isUnattended: false,
    };
  }

  const candidateReply =
    typeof input.candidateFinalReply === "string"
      ? input.candidateFinalReply.trim()
      : "";
  const isAttemptingPlainTextCompletion = candidateReply.length > 0;

  // ── Gate 1: Completion-time Substance Verification Gate ───────────────────
  if (isAttemptingPlainTextCompletion) {
    const toolCallCount = toNonNegativeInt(input.toolCallCount);
    const successfulToolCallCount = toNonNegativeInt(
      input.successfulToolCallCount,
    );
    const artifactCount = toNonNegativeInt(input.artifactCount);

    if (hasExplicitNoActionRequiredMarker(candidateReply)) {
      return {
        action: "allow",
        reason: "explicit_no_action_required",
        nudgeMessage: null,
        softBudgetThresholdStep,
        remainingSteps,
        isUnattended: true,
      };
    }

    if (successfulToolCallCount > 0 || artifactCount > 0) {
      return {
        action: "allow",
        reason: "completion_substantiated",
        nudgeMessage: null,
        softBudgetThresholdStep,
        remainingSteps,
        isUnattended: true,
      };
    }

    if (input.substanceRetryAlreadyUsed) {
      return {
        action: "allow",
        reason: "substance_retry_already_used",
        nudgeMessage: null,
        softBudgetThresholdStep,
        remainingSteps,
        isUnattended: true,
      };
    }

    const failedToolsHint =
      toolCallCount > 0
        ? `Previous ${toolCallCount} tool call(s) did not succeed (0 successful). `
        : "No verification/action tool calls have succeeded and no artifacts were produced. ";

    return {
      action: "substance_gate_retry",
      reason: "hollow_completion_blocked",
      nudgeMessage:
        `[SUBSTANCE_GATE_RETRY] Unattended ${input.sessionKind.trim()} session attempted plain-text completion without verifiable evidence. ` +
        failedToolsHint +
        `Before concluding, execute at least one concrete verification/action tool call or produce an artifact. ` +
        `Only if you have verified no intervention is needed, include the explicit marker ${UNATTENDED_NO_ACTION_MARKER} with a concise justification.`,
      softBudgetThresholdStep,
      remainingSteps,
      isUnattended: true,
    };
  }

  // ── Gate 2: Mid-loop Soft-Budget Wrap-Up Nudge ────────────────────────────
  if (
    softBudgetThresholdStep !== null &&
    safeCurrentStep >= softBudgetThresholdStep
  ) {
    if (input.softNudgeAlreadySent) {
      return {
        action: "allow",
        reason: "soft_nudge_already_sent",
        nudgeMessage: null,
        softBudgetThresholdStep,
        remainingSteps,
        isUnattended: true,
      };
    }

    return {
      action: "soft_wrapup_nudge",
      reason: "soft_budget_threshold_reached",
      nudgeMessage:
        `[SOFT_BUDGET_WRAPUP] Step budget warning: at step ${safeCurrentStep}/${safeMaxSteps} ` +
        `(${remainingSteps} step(s) remaining before hard cutoff). ` +
        `Stop broad exploration, run your final verification check if needed, and deliver a concise, evidence-backed summary report now.`,
      softBudgetThresholdStep,
      remainingSteps,
      isUnattended: true,
    };
  }

  return {
    action: "allow",
    reason: "within_step_budget",
    nudgeMessage: null,
    softBudgetThresholdStep,
    remainingSteps,
    isUnattended: true,
  };
}
