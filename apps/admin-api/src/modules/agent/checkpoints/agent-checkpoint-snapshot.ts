import type { AgentStep, AgentStepRole } from "../entities/agent-step.entity";

/**
 * W19 checkpoint slice：检查点快照的构造与有界化。
 *
 * 快照是「创建检查点那一刻的 agent_steps」的自足副本：足够 rewind/fork 的
 * 新会话按原样回放步骤，又不允许无限膨胀（最多 200 步 / 1MB，超限截断并
 * 在顶层显式标注 truncated / truncationReason / omittedSteps）。
 */
export const AGENT_CHECKPOINT_SNAPSHOT_VERSION = 1 as const;
export const AGENT_CHECKPOINT_MAX_STEPS = 200;
export const AGENT_CHECKPOINT_MAX_SNAPSHOT_BYTES = 1024 * 1024;

const TOOL_ARGUMENT_PREVIEW_MAX = 200;
const STEP_TEXT_HARD_CAP = 4096;

export interface AgentCheckpointToolCallSummary {
  id: string | null;
  name: string | null;
  argumentsPreview: string | null;
}

export interface AgentCheckpointStepSnapshot {
  seq: number;
  role: AgentStepRole;
  content: string | null;
  reasoning: string | null;
  /** toolCallsJson 的可读摘要（id / name / argumentsPreview）。 */
  toolCalls: AgentCheckpointToolCallSummary[];
  toolCallCount: number;
  /** 原始 toolCallsJson 的副本，供新会话原样回放。 */
  toolCallsJson: unknown[] | null;
  toolCallId: string | null;
  summary: string | null;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  provider: string | null;
  model: string | null;
}

export type AgentCheckpointTruncationReason = "max_steps" | "max_bytes" | null;

export interface AgentSessionCheckpointSnapshot {
  version: typeof AGENT_CHECKPOINT_SNAPSHOT_VERSION;
  /** 本快照实际携带的消息数（= steps.length；截断后为截断后的数量）。 */
  messageCount: number;
  /** 创建检查点时源会话的步骤总数（截断前）。 */
  totalSteps: number;
  omittedSteps: number;
  truncated: boolean;
  truncationReason: AgentCheckpointTruncationReason;
  firstSeq: number | null;
  lastSeq: number | null;
  steps: AgentCheckpointStepSnapshot[];
}

function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…[truncated]`;
}

function previewValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else {
    try {
      text = JSON.stringify(value);
    } catch {
      return null;
    }
  }
  return clipText(text, TOOL_ARGUMENT_PREVIEW_MAX);
}

function summarizeToolCall(raw: unknown): AgentCheckpointToolCallSummary {
  if (!raw || typeof raw !== "object") {
    return { id: null, name: null, argumentsPreview: previewValue(raw) };
  }
  const item = raw as Record<string, unknown>;
  const fn =
    item.function && typeof item.function === "object"
      ? (item.function as Record<string, unknown>)
      : null;
  const id = typeof item.id === "string" ? item.id : null;
  const name =
    typeof fn?.name === "string"
      ? fn.name
      : typeof item.name === "string"
        ? item.name
        : null;
  const args = fn?.arguments ?? item.arguments ?? item.args ?? null;
  return { id, name, argumentsPreview: previewValue(args) };
}

export function toAgentCheckpointStepSnapshot(
  step: AgentStep,
): AgentCheckpointStepSnapshot {
  const rawToolCalls = Array.isArray(step.toolCallsJson)
    ? step.toolCallsJson
    : null;
  return {
    seq: step.seq,
    role: step.role,
    content: step.content ?? null,
    reasoning: step.reasoning ?? null,
    toolCalls: (rawToolCalls ?? []).map(summarizeToolCall),
    toolCallCount: rawToolCalls?.length ?? 0,
    toolCallsJson: rawToolCalls,
    toolCallId: step.toolCallId ?? null,
    summary: step.summary ?? null,
    tokensIn: step.tokensIn ?? 0,
    tokensOut: step.tokensOut ?? 0,
    latencyMs: step.latencyMs ?? 0,
    provider: step.provider ?? null,
    model: step.model ?? null,
  };
}

function composeSnapshot(
  steps: AgentCheckpointStepSnapshot[],
  totalSteps: number,
  truncationReason: AgentCheckpointTruncationReason,
): AgentSessionCheckpointSnapshot {
  return {
    version: AGENT_CHECKPOINT_SNAPSHOT_VERSION,
    messageCount: steps.length,
    totalSteps,
    omittedSteps: totalSteps - steps.length,
    truncated: truncationReason !== null,
    truncationReason,
    firstSeq: steps.length > 0 ? steps[0].seq : null,
    lastSeq: steps.length > 0 ? steps[steps.length - 1].seq : null,
    steps,
  };
}

export function snapshotByteLength(
  snapshot: AgentSessionCheckpointSnapshot,
): number {
  return Buffer.byteLength(JSON.stringify(snapshot), "utf8");
}

/**
 * 构造当前会话的有界快照。
 *
 * 超步数上限时取**最近**的 200 步（最贴近续跑点的上下文）；仍超 1MB 字节
 * 预算时先裁大文本字段，再从最旧的前端逐条丢弃，并如实标注截断原因。
 */
export function buildAgentSessionCheckpointSnapshot(
  steps: readonly AgentStep[],
): AgentSessionCheckpointSnapshot {
  const ordered = [...steps].sort((a, b) => a.seq - b.seq);
  const totalSteps = ordered.length;
  let included = ordered
    .slice(-AGENT_CHECKPOINT_MAX_STEPS)
    .map(toAgentCheckpointStepSnapshot);
  let truncationReason: AgentCheckpointTruncationReason =
    included.length < totalSteps ? "max_steps" : null;
  let snapshot = composeSnapshot(included, totalSteps, truncationReason);

  if (snapshotByteLength(snapshot) > AGENT_CHECKPOINT_MAX_SNAPSHOT_BYTES) {
    for (const step of included) {
      if (typeof step.content === "string") {
        step.content = clipText(step.content, STEP_TEXT_HARD_CAP);
      }
      if (typeof step.reasoning === "string") {
        step.reasoning = clipText(step.reasoning, STEP_TEXT_HARD_CAP);
      }
      if (typeof step.summary === "string") {
        step.summary = clipText(step.summary, STEP_TEXT_HARD_CAP);
      }
    }
    truncationReason = "max_bytes";
    snapshot = composeSnapshot(included, totalSteps, truncationReason);
    while (
      snapshotByteLength(snapshot) > AGENT_CHECKPOINT_MAX_SNAPSHOT_BYTES &&
      included.length > 1
    ) {
      included = included.slice(1);
      snapshot = composeSnapshot(included, totalSteps, truncationReason);
    }
    if (snapshotByteLength(snapshot) > AGENT_CHECKPOINT_MAX_SNAPSHOT_BYTES) {
      for (const step of included) {
        if (typeof step.content === "string") {
          step.content = clipText(step.content, 512);
        }
        if (typeof step.reasoning === "string") {
          step.reasoning = clipText(step.reasoning, 512);
        }
        if (typeof step.summary === "string") {
          step.summary = clipText(step.summary, 512);
        }
      }
      snapshot = composeSnapshot(included, totalSteps, truncationReason);
    }
  }

  return snapshot;
}
