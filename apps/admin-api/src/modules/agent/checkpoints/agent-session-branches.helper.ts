import type { AgentSession } from "../entities/agent-session.entity";

export const AGENT_CHECKPOINT_MAX_FOLLOWUP_PROMPT_LENGTH = 4000;
export const BRANCH_SUMMARY_PREVIEW_MAX_CHARS = 200;
export const BRANCH_MAX_ANCESTOR_HOPS = 16;
export const BRANCH_MAX_NODES = 50;

export type AgentSessionBranchKind = "root" | "fork" | "rewind";

export interface AgentSessionBranchMeta {
  forkedFromSessionId: string;
  forkedAtStepSeq: number;
  label?: string;
}

export interface AgentSessionBranchSummary {
  id: string;
  title: string | null;
  status: string;
  parentSessionId: string | null;
  forkedAtStepSeq: number | null;
  stepCount: number;
  createdAt: Date;
  updatedAt: Date;
  summaryPreview: string | null;
  branchKind: AgentSessionBranchKind;
  label: string | null;
  followUpPrompt: string | null;
  toolCallCount: number;
  isCurrent: boolean;
}

export interface AgentSessionBranchesResponse {
  currentSessionId: string;
  rootSessionId: string;
  currentIndex: number;
  total: number;
  branches: AgentSessionBranchSummary[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function toNonNegativeIntOrNull(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.floor(value);
}

function clipPreview(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars)}…`;
}

/**
 * 子代理会话（`spawn_subagent` 派生）不混入用户对话分支列表。
 */
export function isSubagentSession(
  session: Pick<AgentSession, "triggerSource" | "contextJson">,
): boolean {
  const ctx = asRecord(session.contextJson);
  if (ctx?.subagent === true) return true;
  return (
    typeof session.triggerSource === "string" &&
    session.triggerSource.startsWith("agent:")
  );
}

export function extractForkedAtStepSeq(
  session: Pick<AgentSession, "contextJson">,
): number | null {
  const ctx = asRecord(session.contextJson);
  if (!ctx) return null;
  const branchMeta = asRecord(ctx.branchMeta);
  const fromMeta = toNonNegativeIntOrNull(branchMeta?.forkedAtStepSeq);
  if (fromMeta !== null) return fromMeta;
  const checkpointBranch = asRecord(ctx.checkpointBranch);
  const fromCheckpoint = toNonNegativeIntOrNull(
    checkpointBranch?.checkpointSeq,
  );
  if (fromCheckpoint !== null) return fromCheckpoint;
  return null;
}

export function extractBranchKind(
  session: Pick<
    AgentSession,
    "id" | "parentSessionId" | "triggerSource" | "contextJson"
  >,
  rootSessionId: string,
): AgentSessionBranchKind {
  if (session.id === rootSessionId && !session.parentSessionId) {
    return "root";
  }
  if (session.triggerSource === "checkpoint:rewind") return "rewind";
  if (session.triggerSource === "checkpoint:fork") return "fork";
  const ctx = asRecord(session.contextJson);
  const checkpointBranch = asRecord(ctx?.checkpointBranch);
  if (checkpointBranch?.kind === "rewind") return "rewind";
  if (checkpointBranch?.kind === "fork") return "fork";
  return session.id === rootSessionId ? "root" : "fork";
}

export function extractBranchLabel(
  session: Pick<AgentSession, "contextJson">,
): string | null {
  const ctx = asRecord(session.contextJson);
  if (!ctx) return null;
  const branchMeta = asRecord(ctx.branchMeta);
  if (typeof branchMeta?.label === "string" && branchMeta.label.trim()) {
    return branchMeta.label.trim();
  }
  const checkpointBranch = asRecord(ctx.checkpointBranch);
  if (
    typeof checkpointBranch?.label === "string" &&
    checkpointBranch.label.trim()
  ) {
    return checkpointBranch.label.trim();
  }
  return null;
}

export function extractFollowUpPrompt(
  session: Pick<AgentSession, "contextJson">,
): string | null {
  const ctx = asRecord(session.contextJson);
  if (!ctx) return null;
  const raw = ctx.forkFollowUpPrompt;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

export function extractSummaryPreview(
  session: Pick<AgentSession, "summary" | "resultJson" | "errorMessage">,
): string | null {
  if (typeof session.summary === "string" && session.summary.trim()) {
    return clipPreview(session.summary, BRANCH_SUMMARY_PREVIEW_MAX_CHARS);
  }
  const result = asRecord(session.resultJson);
  if (result) {
    for (const key of ["summary", "conclusion", "answer", "message", "text"]) {
      const value = result[key];
      if (typeof value === "string" && value.trim()) {
        return clipPreview(value, BRANCH_SUMMARY_PREVIEW_MAX_CHARS);
      }
    }
  }
  if (typeof session.errorMessage === "string" && session.errorMessage.trim()) {
    return clipPreview(session.errorMessage, BRANCH_SUMMARY_PREVIEW_MAX_CHARS);
  }
  return null;
}

function toTimestampMs(value: Date | string | null | undefined): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function toSafeDate(value: Date | string | null | undefined): Date {
  if (value instanceof Date) return value;
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date(0);
}

export function sortBranchSessions(
  sessions: readonly AgentSession[],
  rootSessionId: string,
): AgentSession[] {
  return [...sessions].sort((a, b) => {
    if (a.id === rootSessionId && b.id !== rootSessionId) return -1;
    if (b.id === rootSessionId && a.id !== rootSessionId) return 1;
    const diff = toTimestampMs(a.createdAt) - toTimestampMs(b.createdAt);
    if (diff !== 0) return diff;
    return a.id.localeCompare(b.id);
  });
}

export function toBranchSummary(
  session: AgentSession,
  currentSessionId: string,
  rootSessionId: string,
): AgentSessionBranchSummary {
  const stepCount = toNonNegativeIntOrNull(session.totalSteps) ?? 0;
  const toolCallCount = toNonNegativeIntOrNull(session.totalToolCalls) ?? 0;
  return {
    id: session.id,
    title: session.title ?? null,
    status: session.status,
    parentSessionId: session.parentSessionId ?? null,
    forkedAtStepSeq: extractForkedAtStepSeq(session),
    stepCount,
    createdAt: toSafeDate(session.createdAt),
    updatedAt: toSafeDate(session.updatedAt ?? session.createdAt),
    summaryPreview: extractSummaryPreview(session),
    branchKind: extractBranchKind(session, rootSessionId),
    label: extractBranchLabel(session),
    followUpPrompt: extractFollowUpPrompt(session),
    toolCallCount,
    isCurrent: session.id === currentSessionId,
  };
}
