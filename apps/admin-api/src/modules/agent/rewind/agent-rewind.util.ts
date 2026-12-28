import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import type { AgentStep } from "../entities/agent-step.entity";
import type {
  AgentToolCall,
  AgentToolCallStatus,
} from "../entities/agent-tool-call.entity";
import { AGENT_REWIND_MAX_ARTIFACTS } from "./dto/agent-rewind.dto";

const MAX_ARTIFACT_STR_LENGTH = 260;
const MAX_EXTRACT_DEPTH = 3;
const MAX_METADATA_KEYS = 32;
const MAX_METADATA_DEPTH = 3;
const MAX_METADATA_STRING_LENGTH = 512;
const SUMMARY_SNIPPET_MAX_CHARS = 180;

const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const SINGLE_LINE_UNSAFE_RE = /[\u0000-\u001F\u007F]/;

const FORBIDDEN_RECORD_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** 工具调用未真正执行副作用的阻断态。 */
const NON_EXECUTED_TOOL_STATUSES: ReadonlySet<AgentToolCallStatus | string> =
  new Set(["denied", "awaiting_approval", "circuit_open"]);

/** 缺失 tier 字段时的名称启发式（保守按有副作用判警）。 */
const MUTATING_TOOL_NAME_RE =
  /(?:^|_)(?:write|edit|patch|create|update|upsert|delete|remove|drop|rm|deploy|rollback|trigger|execute|exec|run|bash|shell|command|send|notify|publish|promote|kill|stop|restart|cancel|revoke|grant|apply|commit|push|upload|mkdir|mv|cp)(?:$|_)/i;

/** 单值产物/文件路径字段名。 */
const SINGLE_ARTIFACT_KEYS = new Set([
  "path",
  "filepath",
  "file_path",
  "targetpath",
  "target_path",
  "outputpath",
  "output_path",
  "artifact",
  "artifactpath",
  "artifact_path",
  "artifactname",
  "artifact_name",
  "filename",
  "file_name",
  "destination",
  "dest",
]);

/** 数组型产物/文件路径字段名。 */
const ARRAY_ARTIFACT_KEYS = new Set([
  "files",
  "writtenfiles",
  "written_files",
  "modifiedfiles",
  "modified_files",
  "createdfiles",
  "created_files",
  "changedfiles",
  "changed_files",
  "artifacts",
  "paths",
  "outputs",
]);

/** 常见嵌套结果包裹容器键。 */
const CONTAINER_KEYS = new Set([
  "full",
  "preview",
  "data",
  "output",
  "result",
  "payload",
  "response",
]);

export interface AgentRewindMarkerPayload {
  kind: "rewind_marker";
  sessionId: string;
  targetStepSeq: number;
  previousMaxSeq: number;
  stepsToUndoCount: number;
  reversible: boolean;
  reason: string | null;
  rewoundByUserId: number | null;
  rewoundAt: string;
}

export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasUnsafeControlChars(text: string): boolean {
  return CONTROL_CHAR_RE.test(text);
}

export function hasSingleLineUnsafeChars(text: string): boolean {
  return SINGLE_LINE_UNSAFE_RE.test(text);
}

export function toEpochMs(value: Date | string | null | undefined): number {
  if (!value) return 0;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms) ? 0 : ms;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * 为会话内步骤构建 `stepId -> seq` 与 `toolCallId -> seq` 查找表，
 * 用于将 `agent_tool_calls` 精准关联到发起该调用的步骤序号。
 */
export function buildStepLookupMaps(orderedSteps: readonly AgentStep[]): {
  stepSeqByStepId: Map<string, number>;
  stepSeqByToolCallId: Map<string, number>;
} {
  const stepSeqByStepId = new Map<string, number>();
  const stepSeqByToolCallId = new Map<string, number>();

  for (const step of orderedSteps) {
    if (step.id) {
      stepSeqByStepId.set(step.id, step.seq);
    }
    if (typeof step.toolCallId === "string" && step.toolCallId.trim()) {
      stepSeqByToolCallId.set(step.toolCallId.trim(), step.seq);
    }
    if (Array.isArray(step.toolCallsJson)) {
      for (const raw of step.toolCallsJson) {
        if (!isPlainRecord(raw)) continue;
        const callId = typeof raw.id === "string" ? raw.id.trim() : "";
        if (callId && !stepSeqByToolCallId.has(callId)) {
          stepSeqByToolCallId.set(callId, step.seq);
        }
      }
    }
  }

  return { stepSeqByStepId, stepSeqByToolCallId };
}

/**
 * 解析一条工具调用归属的步骤序号（`stepId` 优先，其次 `toolCallId`，最后按时间顺序兜底）。
 */
export function resolveToolCallStepSeq(
  toolCall: Pick<AgentToolCall, "stepId" | "toolCallId" | "createdAt">,
  stepSeqByStepId: ReadonlyMap<string, number>,
  stepSeqByToolCallId: ReadonlyMap<string, number>,
  orderedSteps: readonly AgentStep[],
): number | null {
  if (toolCall.stepId && stepSeqByStepId.has(toolCall.stepId)) {
    return stepSeqByStepId.get(toolCall.stepId) ?? null;
  }
  const tcId =
    typeof toolCall.toolCallId === "string" ? toolCall.toolCallId.trim() : "";
  if (tcId && stepSeqByToolCallId.has(tcId)) {
    return stepSeqByToolCallId.get(tcId) ?? null;
  }
  if (orderedSteps.length === 0) return null;

  const tcMs = toEpochMs(toolCall.createdAt);
  if (tcMs <= 0) {
    return orderedSteps[orderedSteps.length - 1].seq;
  }

  let resolvedSeq: number | null = null;
  for (const step of orderedSteps) {
    const stepMs = toEpochMs(step.createdAt);
    if (stepMs > 0 && stepMs <= tcMs) {
      resolvedSeq = step.seq;
    }
  }
  if (resolvedSeq !== null) return resolvedSeq;
  return orderedSteps[0].seq;
}

/**
 * 判定目标步之后的一条工具调用是否带有「外部副作用不可自动撤销」警告。
 *
 * 规则：
 *  - `denied` / `awaiting_approval` / `circuit_open` 在执行前已被阻断，无副作用；
 *  - `tier` 为 `write` / `dangerous` 且实际进入执行态（`ok` / `in_flight` / `timeout` / `error`）
 *    ⇒ 标 `sideEffectWarning = true`；
 *  - `tier === "read"` ⇒ 无副作用；
 *  - 缺 tier 的兜底按工具名动词保守判定。
 */
export function hasToolCallSideEffectWarning(
  toolCall: Pick<AgentToolCall, "toolName" | "tier" | "status">,
): boolean {
  if (NON_EXECUTED_TOOL_STATUSES.has(toolCall.status)) {
    return false;
  }
  if (toolCall.tier === "write" || toolCall.tier === "dangerous") {
    return true;
  }
  if (toolCall.tier === "read") {
    return false;
  }
  return MUTATING_TOOL_NAME_RE.test(toolCall.toolName ?? "");
}

function tryAddArtifactCandidate(raw: unknown, out: Set<string>): void {
  if (out.size >= AGENT_REWIND_MAX_ARTIFACTS) return;
  if (typeof raw !== "string") return;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_ARTIFACT_STR_LENGTH) return;
  if (hasSingleLineUnsafeChars(trimmed)) return;
  const safe = sanitizeSecrets(trimmed);
  if (safe) {
    out.add(safe);
  }
}

function extractArtifactArray(
  list: unknown[],
  out: Set<string>,
  depth: number,
): void {
  for (const item of list) {
    if (out.size >= AGENT_REWIND_MAX_ARTIFACTS) return;
    if (typeof item === "string") {
      tryAddArtifactCandidate(item, out);
    } else if (isPlainRecord(item)) {
      const direct =
        item.path ??
        item.filePath ??
        item.file_path ??
        item.artifactPath ??
        item.artifact_path ??
        item.name ??
        item.filename ??
        item.fileName;
      if (typeof direct === "string") {
        tryAddArtifactCandidate(direct, out);
      } else if (depth < MAX_EXTRACT_DEPTH) {
        extractArtifactsFromValue(item, out, depth + 1);
      }
    }
  }
}

/**
 * 从工具调用参数或结果对象中有界提取产物/文件路径列表（去重、脱敏、限深）。
 */
export function extractArtifactsFromValue(
  raw: unknown,
  out: Set<string>,
  depth = 0,
): void {
  if (depth > MAX_EXTRACT_DEPTH || out.size >= AGENT_REWIND_MAX_ARTIFACTS) {
    return;
  }
  if (!raw) return;

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        extractArtifactsFromValue(parsed, out, depth + 1);
      } catch {
        // 非 JSON 普通文本，不误提取
      }
    }
    return;
  }

  if (Array.isArray(raw)) {
    extractArtifactArray(raw, out, depth + 1);
    return;
  }

  if (!isPlainRecord(raw)) return;

  for (const [key, val] of Object.entries(raw)) {
    if (out.size >= AGENT_REWIND_MAX_ARTIFACTS) return;
    const normalizedKey = key.toLowerCase();
    if (SINGLE_ARTIFACT_KEYS.has(normalizedKey)) {
      tryAddArtifactCandidate(val, out);
    } else if (ARRAY_ARTIFACT_KEYS.has(normalizedKey) && Array.isArray(val)) {
      extractArtifactArray(val, out, depth + 1);
    } else if (CONTAINER_KEYS.has(normalizedKey)) {
      extractArtifactsFromValue(val, out, depth + 1);
    }
  }
}

/**
 * 收集指定步骤与工具调用集合内产出的文件/产物路径列表（保持发现顺序并去重）。
 */
export function collectArtifactsForRange(
  steps: readonly AgentStep[],
  toolCalls: readonly AgentToolCall[],
): string[] {
  const out = new Set<string>();

  for (const tc of toolCalls) {
    if (NON_EXECUTED_TOOL_STATUSES.has(tc.status)) continue;
    extractArtifactsFromValue(tc.argsJson, out, 0);
    extractArtifactsFromValue(tc.resultJson, out, 0);
  }

  for (const step of steps) {
    if (!Array.isArray(step.toolCallsJson)) continue;
    for (const raw of step.toolCallsJson) {
      if (!isPlainRecord(raw)) continue;
      const fn = isPlainRecord(raw.function) ? raw.function : null;
      const args = fn?.arguments ?? raw.arguments ?? raw.args;
      extractArtifactsFromValue(args, out, 0);
    }
  }

  return [...out];
}

function clipOneLine(text: string, maxChars: number): string {
  const normalized = sanitizeSecrets(text).replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 1)}…`;
}

/**
 * 未提供人工摘要时，基于截至 `stepSeq` 的步骤与产物自动生成简明检查点摘要。
 */
export function synthesizeCheckpointSummary(
  stepsUpToTarget: readonly AgentStep[],
  stepSeq: number,
  artifacts: readonly string[],
): string {
  if (stepsUpToTarget.length === 0 || stepSeq === 0) {
    return "初始检查点（step #0，尚未产生对话步骤）";
  }
  const latest = stepsUpToTarget[stepsUpToTarget.length - 1];
  const rawPreview = latest.summary ?? latest.content ?? "";
  const preview = rawPreview
    ? clipOneLine(rawPreview, SUMMARY_SNIPPET_MAX_CHARS)
    : `role=${latest.role}`;
  const artifactNote =
    artifacts.length > 0 ? `；涉及产物 ${artifacts.length} 项` : "";
  return `截至 step #${stepSeq}（共 ${stepsUpToTarget.length} 步${artifactNote}）：[${latest.role}] ${preview}`;
}

/**
 * 构造影响预览告警文案：
 *  - 目标步之后存在带副作用工具调用 ⇒ 明确列出工具名与产物数并建议 `fork_clean`；
 *  - 仅有后续产物（无写/危险工具副作用）⇒ 给出非阻断提示；
 *  - 两者皆无 ⇒ `null`。
 */
export function buildRewindWarning(
  targetStepSeq: number,
  sideEffectTools: readonly string[],
  artifactsAfterTarget: readonly string[],
): string | null {
  if (sideEffectTools.length > 0) {
    const uniqueTools = [...new Set(sideEffectTools)].slice(0, 6);
    const more =
      new Set(sideEffectTools).size > uniqueTools.length
        ? ` 等共 ${new Set(sideEffectTools).size} 类工具`
        : "";
    const artifactClause =
      artifactsAfterTarget.length > 0
        ? `，并涉及 ${artifactsAfterTarget.length} 项后续产物`
        : "";
    return (
      `步骤 #${targetStepSeq} 之后存在 ${sideEffectTools.length} 次写/危险工具副作用调用` +
      `（${uniqueTools.join(", ")}${more}）${artifactClause}，` +
      `已发生的外部副作用无法自动撤销，建议使用 fork_clean 模式保留完整审计记录。`
    );
  }
  if (artifactsAfterTarget.length > 0) {
    return (
      `步骤 #${targetStepSeq} 之后产生了 ${artifactsAfterTarget.length} 项产物引用，` +
      `回溯将排除这些后续产出，建议使用 fork_clean 模式保留原分支历史。`
    );
  }
  return null;
}

export function buildRewindMarkerPayload(input: {
  sessionId: string;
  targetStepSeq: number;
  previousMaxSeq: number;
  stepsToUndoCount: number;
  reversible: boolean;
  reason: string | null;
  rewoundByUserId: number | null;
  rewoundAt: Date;
}): AgentRewindMarkerPayload {
  return {
    kind: "rewind_marker",
    sessionId: input.sessionId,
    targetStepSeq: input.targetStepSeq,
    previousMaxSeq: input.previousMaxSeq,
    stepsToUndoCount: input.stepsToUndoCount,
    reversible: input.reversible,
    reason: input.reason,
    rewoundByUserId: input.rewoundByUserId,
    rewoundAt: input.rewoundAt.toISOString(),
  };
}

export function buildRewindMarkerSummary(
  targetStepSeq: number,
  previousMaxSeq: number,
  reason: string | null,
): string {
  const base = `[rewind_marker] 上下文游标回溯至 step #${targetStepSeq}（原最大步 #${previousMaxSeq}，历史审计行完整保留）`;
  return reason ? `${base}：${reason}` : base;
}

function sanitizeMetadataValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const cleaned = sanitizeSecrets(value);
    return cleaned.length > MAX_METADATA_STRING_LENGTH
      ? `${cleaned.slice(0, MAX_METADATA_STRING_LENGTH)}…`
      : cleaned;
  }
  if (depth >= MAX_METADATA_DEPTH) return "[truncated]";
  if (Array.isArray(value)) {
    return value
      .slice(0, 20)
      .map((item) => sanitizeMetadataValue(item, depth + 1));
  }
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_RECORD_KEYS.has(k)) continue;
      if (count >= MAX_METADATA_KEYS) break;
      out[k] = sanitizeMetadataValue(v, depth + 1);
      count += 1;
    }
    return out;
  }
  return String(value);
}

/**
 * 归一化并脱敏检查点自定义元数据，剔除原型污染键并限制深度/键值规模。
 */
export function sanitizeMetadataRecord(raw: unknown): Record<string, unknown> {
  if (!isPlainRecord(raw)) return {};
  return sanitizeMetadataValue(raw, 0) as Record<string, unknown>;
}
