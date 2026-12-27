/**
 * Wave 57 (BE-10, inspired by R6) — Conditional Deep-Recall Active Memory Sidecar types & constants.
 *
 * Pure shared contract used by the zero-LLM intent detector, bounded RBAC recall service,
 * REST preview controller, and optional runtime turn-hook wiring.
 */

export const ACTIVE_RECALL_DEFAULT_OVERLAP_THRESHOLD = 0.35;
export const ACTIVE_RECALL_MIN_OVERLAP_THRESHOLD = 0.05;
export const ACTIVE_RECALL_MAX_OVERLAP_THRESHOLD = 0.95;

export const ACTIVE_RECALL_MAX_CAPSULE_TOKENS = 500;
export const ACTIVE_RECALL_MIN_CAPSULE_TOKENS = 64;

export const ACTIVE_RECALL_DEFAULT_MAX_CITATIONS = 6;
export const ACTIVE_RECALL_MAX_CITATIONS = 12;

export const ACTIVE_RECALL_INTERACTIVE_TURN_KINDS = [
  "chat",
  "employee_chat",
] as const;

export type ActiveRecallInteractiveTurnKind =
  (typeof ACTIVE_RECALL_INTERACTIVE_TURN_KINDS)[number];

export const ACTIVE_RECALL_SOURCES = [
  "memory",
  "agent_sessions",
  "kb_docs",
] as const;

export type ActiveRecallSource = (typeof ACTIVE_RECALL_SOURCES)[number];

export type ActiveRecallDecision = "skip" | "escalate";

export type ActiveRecallReason =
  | "deep_recall_triggered"
  | "non_interactive_turn"
  | "no_recall_intent_signals"
  | "flat_overlap_sufficient"
  | "empty_message";

export interface DetectRecallIntentOptions {
  /**
   * Session/turn kind. Only interactive kinds (`chat`, `employee_chat`) may trigger
   * deep recall; unattended/background kinds (`cron`, `duty`, `ops_watch`, `employee_run`,
   * `task_trigger`, `headless`, `subagent`, etc.) always skip.
   * Defaults to `"chat"` when omitted in standalone 2-arg calls.
   */
  turnKind?: string | null;
  /**
   * Flat memory lexical overlap threshold below which deep recall escalates.
   * Defaults to `0.35`.
   */
  overlapThreshold?: number;
}

export interface RecallIntentResult {
  decision: ActiveRecallDecision;
  reason: ActiveRecallReason;
  intentSignals: string[];
  overlapThreshold: number;
  flatOverlapScore: number;
  turnKind: string;
}

export interface ActiveRecallCitation {
  source: ActiveRecallSource;
  id: string;
  title: string;
  snippet: string;
  updatedAt: string | null;
  score: number;
  redacted: boolean;
  sensitivity?: string;
}

export interface ActiveRecallPreviewResult {
  decision: ActiveRecallDecision;
  reason: ActiveRecallReason;
  intentSignals: string[];
  latencyMs: number;
  capsuleTokens: number;
  capsuleText: string;
  citations: ActiveRecallCitation[];
  overlapThreshold: number;
  flatOverlapScore: number;
  turnKind: string;
  maxCapsuleTokens: number;
  degradedSources: ActiveRecallSource[];
}

export interface RenderedActiveMemoryCapsule {
  capsuleText: string;
  capsuleTokens: number;
  includedCitations: ActiveRecallCitation[];
}

export const CONFIDENTIAL_DOC_REDACTION_NOTICE =
  "[REDACTED: confidential knowledge-base document — content withheld from deep-recall capsule]";

export const SENSITIVE_MEMORY_REDACTION_NOTICE =
  "[REDACTED: sensitive memory entry — content withheld from deep-recall capsule]";
