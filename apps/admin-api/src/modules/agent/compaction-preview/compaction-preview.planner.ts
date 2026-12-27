/**
 * 上下文压缩干跑预览与选择性置顶保留（纯函数规划器）。
 *
 * 设计原则：
 *  - 零 DB / 零外部依赖：相同输入必得相同输出，便于预览与执行共用同一口径；
 *  - Token 估算复用运行期 `agent-context.ts` 的 `estimateTextTokens`（CJK 1 字/token，
 *    Latin/ASCII 约 4 字符/token，单条消息 4 token 协议开销），保证与上下文窗口同口径；
 *  - 所有摘要与单步预览文本必须**先脱敏、再截断**（复用全仓唯一的 `sanitizeSecrets`），
 *    避免截断切碎凭据样式串导致明文残留；
 *  - 工具调用成组保护：尾部保留边界永远落在「assistant(tool_calls) + 紧随 tool 应答」
 *    的组边界上，不拆分工具调用对；
 *  - 置顶优先：`keep_pinned` 始终保留，绝不因 `keepRecentSteps` 或 `targetRatio` 被降级。
 */

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { estimateTextTokens } from "../runtime/agent-context";
import {
  type CompactionDisposition,
  type CompactionPreviewResponseDto,
  type CompactionPreviewStepDto,
  DEFAULT_KEEP_RECENT_STEPS,
  MAX_COMPACTION_PINNED_STEPS,
} from "./dto/compaction-preview.dto";

/** `agent_sessions."contextJson"` 中保存置顶步骤 ID 列表的命名空间键。 */
export const CONTEXT_JSON_PINNED_STEPS_KEY = "compactionPinnedStepIds";

/** `agent_sessions."contextJson"` 中记录最近一次手动压缩元数据的命名空间键。 */
export const CONTEXT_JSON_LAST_COMPACTION_KEY = "lastManualCompaction";

/** 手动压缩检查点步骤的正文前缀标识。 */
export const COMPACTION_CHECKPOINT_PREFIX = "【上下文压缩检查点】";

/** 与 `agent-context.ts` 一致的单条消息协议开销 token。 */
const MESSAGE_OVERHEAD_TOKENS = 4;

/** 预览单行截断上限（在脱敏之后截断）。 */
const STEP_PREVIEW_MAX_CHARS = 160;

/** 确定性结构化摘要检查点的单行摘录与总字符上限。 */
const SUMMARY_LINE_MAX_CHARS = 72;
const SUMMARY_TOTAL_MAX_CHARS = 3_200;
const SUMMARY_MIN_BUDGET_CHARS = 240;

/** 低信息量工具确认回执（仅在旧历史非置顶段且成对压缩时标记为冗余可丢弃）。 */
const TRIVIAL_TOOL_ACK_SET = new Set([
  "ok",
  "true",
  "done",
  "success",
  "{}",
  "[]",
  "null",
]);

/** 规划器所需的最小步骤投影（`AgentStep` 实体结构上可直接传入）。 */
export interface CompactionPreviewStepInput {
  id: string;
  seq: number;
  role: string;
  content?: string | null;
  reasoning?: string | null;
  toolCallsJson?: unknown[] | null;
  toolCallId?: string | null;
  summary?: string | null;
}

export interface CompactionPreviewPlanOptions {
  targetRatio?: number;
  keepRecentSteps?: number;
}

export interface CompactionPreviewPlanResult {
  preview: CompactionPreviewResponseDto;
  summarizedSteps: CompactionPreviewStepInput[];
  droppedSteps: CompactionPreviewStepInput[];
  keptSteps: CompactionPreviewStepInput[];
  summaryText: string | null;
}

interface StepGroup {
  start: number;
  end: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 从 `agent_sessions.contextJson` 中安全提取去重且合法的置顶步骤 UUID 列表（上限 50）。 */
export function extractPinnedStepIds(contextJson: unknown): string[] {
  if (!isPlainObject(contextJson)) return [];
  const raw = contextJson[CONTEXT_JSON_PINNED_STEPS_KEY];
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!isUuidShape(trimmed)) continue;
    const canonical = trimmed.toLowerCase();
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(trimmed);
    if (out.length >= MAX_COMPACTION_PINNED_STEPS) break;
  }
  return out;
}

function extractToolCallNames(step: CompactionPreviewStepInput): string[] {
  if (!Array.isArray(step.toolCallsJson) || step.toolCallsJson.length === 0) {
    return [];
  }
  const names: string[] = [];
  for (const raw of step.toolCallsJson) {
    if (!isPlainObject(raw)) continue;
    const fn = raw.function;
    if (isPlainObject(fn) && typeof fn.name === "string" && fn.name.trim()) {
      names.push(fn.name.trim());
    } else if (typeof raw.name === "string" && raw.name.trim()) {
      names.push(raw.name.trim());
    }
  }
  return names;
}

function extractToolCallIds(step: CompactionPreviewStepInput): string[] {
  if (step.role !== "assistant" || !Array.isArray(step.toolCallsJson)) {
    return [];
  }
  const ids: string[] = [];
  for (const raw of step.toolCallsJson) {
    if (!isPlainObject(raw)) continue;
    if (typeof raw.id === "string" && raw.id.trim()) {
      ids.push(raw.id.trim());
    }
  }
  return ids;
}

function hasToolCalls(step: CompactionPreviewStepInput): boolean {
  return (
    step.role === "assistant" &&
    Array.isArray(step.toolCallsJson) &&
    step.toolCallsJson.length > 0
  );
}

/** 推导单步的语义类型标识（用于前端展示与结构化摘要）。 */
export function deriveStepKind(step: CompactionPreviewStepInput): string {
  const summary = typeof step.summary === "string" ? step.summary.trim() : "";
  const content = typeof step.content === "string" ? step.content.trim() : "";
  if (
    summary.length > 0 ||
    content.startsWith(COMPACTION_CHECKPOINT_PREFIX) ||
    content.startsWith("[阶段小结]")
  ) {
    return "compaction_summary";
  }
  if (step.role === "system") return "system";
  if (step.role === "user") return "user_message";
  if (step.role === "assistant") {
    return hasToolCalls(step) ? "tool_call" : "assistant_message";
  }
  if (step.role === "tool") return "tool_result";
  return step.role || "unknown";
}

/**
 * 估算单条步骤的上下文 token 数（CJK + Latin 启发式 + 消息协议开销）。
 * 若已折叠（存在 `summary` 且非 system 步），按摘要口径估算。
 */
export function estimatePreviewStepTokens(
  step: CompactionPreviewStepInput,
): number {
  let total = MESSAGE_OVERHEAD_TOKENS;
  const summary = typeof step.summary === "string" ? step.summary.trim() : "";
  if (summary && step.role !== "system") {
    total += estimateTextTokens(`[阶段小结] ${summary}`);
    return total;
  }

  if (typeof step.content === "string" && step.content.length > 0) {
    total += estimateTextTokens(step.content);
  }

  if (Array.isArray(step.toolCallsJson) && step.toolCallsJson.length > 0) {
    for (const raw of step.toolCallsJson) {
      if (!isPlainObject(raw)) {
        total += estimateTextTokens(String(raw ?? ""));
        continue;
      }
      const fn = raw.function;
      if (isPlainObject(fn)) {
        const fnName = typeof fn.name === "string" ? fn.name : "";
        const fnArgs =
          typeof fn.arguments === "string"
            ? fn.arguments
            : fn.arguments !== undefined
              ? JSON.stringify(fn.arguments)
              : "";
        total += estimateTextTokens(`${fnName}${fnArgs}`);
      } else {
        total += estimateTextTokens(JSON.stringify(raw));
      }
    }
  }

  return total;
}

/** 先全量脱敏、再压缩空白并截断单行文本（防止截断切碎凭据）。 */
export function scrubAndClipSingleLine(raw: string, maxChars: number): string {
  if (!raw) return "";
  const scrubbed = sanitizeSecrets(raw);
  const collapsed = scrubbed.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  if (maxChars <= 1) return collapsed.slice(0, Math.max(0, maxChars));
  return `${collapsed.slice(0, maxChars - 1)}…`;
}

/** 为单步构造脱敏后的可读预览文本。 */
export function buildScrubbedStepPreview(
  step: CompactionPreviewStepInput,
  maxChars: number = STEP_PREVIEW_MAX_CHARS,
): string {
  const summary = typeof step.summary === "string" ? step.summary.trim() : "";
  if (summary) {
    return scrubAndClipSingleLine(`[摘要] ${summary}`, maxChars);
  }

  const content = typeof step.content === "string" ? step.content.trim() : "";
  const toolNames = extractToolCallNames(step);

  if (content && toolNames.length > 0) {
    return scrubAndClipSingleLine(
      `[工具调用: ${toolNames.join("、")}] ${content}`,
      maxChars,
    );
  }
  if (content) {
    return scrubAndClipSingleLine(content, maxChars);
  }
  if (toolNames.length > 0) {
    return scrubAndClipSingleLine(
      `[工具调用: ${toolNames.join("、")}]`,
      maxChars,
    );
  }
  if (step.role === "tool" && step.toolCallId) {
    return scrubAndClipSingleLine(`[工具返回 #${step.toolCallId}]`, maxChars);
  }
  return "";
}

/** 按「assistant(tool_calls) + 紧随全部 tool 应答」构造不可拆组。 */
function groupSteps(steps: readonly CompactionPreviewStepInput[]): StepGroup[] {
  const groups: StepGroup[] = [];
  let i = 0;
  while (i < steps.length) {
    const step = steps[i];
    if (
      step.role === "assistant" &&
      (extractToolCallIds(step).length > 0 || hasToolCalls(step))
    ) {
      let j = i + 1;
      while (j < steps.length && steps[j].role === "tool") {
        j += 1;
      }
      groups.push({ start: i, end: j });
      i = j;
      continue;
    }
    groups.push({ start: i, end: i + 1 });
    i += 1;
  }
  return groups;
}

/** 生成用于识别重复旧步骤的内容指纹（区分 role、正文与工具调用载荷）。 */
function redundancyFingerprint(
  step: CompactionPreviewStepInput,
): string | null {
  const summary = typeof step.summary === "string" ? step.summary.trim() : "";
  if (summary) return null;
  const normalizedContent = (step.content ?? "").replace(/\s+/g, " ").trim();
  const toolSig =
    Array.isArray(step.toolCallsJson) && step.toolCallsJson.length > 0
      ? JSON.stringify(step.toolCallsJson)
      : "";
  if (!normalizedContent && !toolSig) return null;
  return `${step.role}\u0000${normalizedContent}\u0000${toolSig}`;
}

function isEmptyStep(step: CompactionPreviewStepInput): boolean {
  const content = typeof step.content === "string" ? step.content.trim() : "";
  const summary = typeof step.summary === "string" ? step.summary.trim() : "";
  const hasTools =
    Array.isArray(step.toolCallsJson) && step.toolCallsJson.length > 0;
  return !content && !summary && !hasTools;
}

function isTrivialToolAck(step: CompactionPreviewStepInput): boolean {
  if (step.role !== "tool") return false;
  const content = typeof step.content === "string" ? step.content.trim() : "";
  return TRIVIAL_TOOL_ACK_SET.has(content.toLowerCase());
}

/** 生成确定性、已脱敏的结构化上下文压缩摘要检查点。 */
export function buildDeterministicCompactionSummary(params: {
  summarizedSteps: readonly CompactionPreviewStepInput[];
  droppedCount: number;
  pinnedSeqs: readonly number[];
  recentCount: number;
  maxChars?: number;
}): string {
  const {
    summarizedSteps,
    droppedCount,
    pinnedSeqs,
    recentCount,
    maxChars = SUMMARY_TOTAL_MAX_CHARS,
  } = params;

  const sorted = [...summarizedSteps].sort((a, b) => a.seq - b.seq);
  const firstSeq = sorted[0]?.seq ?? "-";
  const lastSeq = sorted[sorted.length - 1]?.seq ?? "-";
  const pinnedLine =
    pinnedSeqs.length > 0
      ? pinnedSeqs.map((seq) => `#${seq}`).join(", ")
      : "无";

  const lines: string[] = [
    COMPACTION_CHECKPOINT_PREFIX,
    `- 压缩区间: seq ${firstSeq}–${lastSeq}（摘要 ${sorted.length} 步，去重丢弃 ${droppedCount} 步，保留置顶 ${pinnedSeqs.length} 步 / 近期 ${recentCount} 步）`,
    `- 置顶保留步骤: ${pinnedLine}`,
    `- 关键步骤摘录:`,
  ];

  for (const step of sorted) {
    const kind = deriveStepKind(step);
    const excerpt = buildScrubbedStepPreview(step, SUMMARY_LINE_MAX_CHARS);
    lines.push(
      `  · seq ${step.seq} [${step.role}/${kind}]${excerpt ? `: ${excerpt}` : ""}`,
    );
  }

  // 二次整段脱敏 + 有界截断（防御跨行/跨段凭据拼接）。
  const scrubbedFull = sanitizeSecrets(lines.join("\n"));
  if (scrubbedFull.length <= maxChars) return scrubbedFull;
  if (maxChars <= 1) return scrubbedFull.slice(0, Math.max(0, maxChars));
  return `${scrubbedFull.slice(0, maxChars - 1)}…`;
}

/**
 * 计算会话上下文压缩干跑预览计划。
 *
 * 规则：
 *  1. 过滤 `pinnedStepIdsFromContext` 中仍存在于当前会话的有效步骤，置为 `keep_pinned`；
 *     `role === "system"` 的锚定步骤同样归入 `keep_pinned`（但 `pinned` 仅反映用户显式置顶）；
 *  2. 从尾部按不可拆工具调用组累计，至少保留 `keepRecentSteps` 条（默认 8）为 `keep_recent`；
 *  3. 若指定了 `targetRatio`（0.1–0.9），在不超过 `estimatedTokensBefore * targetRatio`
 *     的前提下，可从紧邻近期窗口的前序组继续保留为 `keep_recent`；
 *  4. 其余更早且未置顶的步骤中：空步、低信息量工具确认回执（非关联到保留工具调用时）、
 *     以及后续已有完全相同副本的重复步骤标记为 `drop_redundant`；其余标记为 `summarize`；
 *  5. 用真实确定性摘要文本估算 `summaryTokens`，得出精确的 `estimatedTokensAfter` 与节省率。
 */
export function buildCompactionPreviewPlan(
  sessionId: string,
  steps: readonly CompactionPreviewStepInput[],
  pinnedStepIdsFromContext: readonly string[],
  options: CompactionPreviewPlanOptions = {},
): CompactionPreviewPlanResult {
  const keepRecentSteps = options.keepRecentSteps ?? DEFAULT_KEEP_RECENT_STEPS;
  const ordered = [...steps].sort((a, b) => a.seq - b.seq);

  // 只承认属于本会话的置顶步骤 ID（按 session.contextJson 顺序保留规范 ID）。
  const stepIdByLower = new Map<string, string>();
  for (const step of ordered) {
    stepIdByLower.set(step.id.toLowerCase(), step.id);
  }
  const effectivePinnedIds: string[] = [];
  const pinnedIdSet = new Set<string>();
  for (const rawId of pinnedStepIdsFromContext) {
    const canonical = stepIdByLower.get(rawId.toLowerCase());
    if (!canonical || pinnedIdSet.has(canonical)) continue;
    pinnedIdSet.add(canonical);
    effectivePinnedIds.push(canonical);
    if (effectivePinnedIds.length >= MAX_COMPACTION_PINNED_STEPS) break;
  }

  const tokenList = ordered.map((step) => estimatePreviewStepTokens(step));
  const estimatedTokensBefore = tokenList.reduce((acc, n) => acc + n, 0);

  if (ordered.length === 0) {
    return {
      preview: {
        sessionId,
        totalSteps: 0,
        estimatedTokensBefore: 0,
        estimatedTokensAfter: 0,
        estimatedSavedTokens: 0,
        estimatedSavingsPct: 0,
        pinnedStepIds: [],
        steps: [],
      },
      summarizedSteps: [],
      droppedSteps: [],
      keptSteps: [],
      summaryText: null,
    };
  }

  // 1) 从尾部按不可拆组确定基础 `keep_recent` 边界。
  const groups = groupSteps(ordered);
  let recentStartGroupIdx = groups.length;
  let recentCount = 0;
  for (let g = groups.length - 1; g >= 0; g -= 1) {
    recentStartGroupIdx = g;
    recentCount += groups[g].end - groups[g].start;
    if (recentCount >= keepRecentSteps) break;
  }

  // 2) 若指定 targetRatio，且当前必保集合 token 仍低于目标预算，则尽量向前回溯多保留整组。
  if (
    typeof options.targetRatio === "number" &&
    Number.isFinite(options.targetRatio) &&
    recentStartGroupIdx > 0
  ) {
    const targetBudgetTokens = Math.max(
      1,
      Math.floor(estimatedTokensBefore * options.targetRatio),
    );
    const recentStartIndex = groups[recentStartGroupIdx].start;
    let currentKeptTokens = 0;
    for (let i = 0; i < ordered.length; i += 1) {
      const isMandatoryKeep =
        i >= recentStartIndex ||
        pinnedIdSet.has(ordered[i].id) ||
        ordered[i].role === "system";
      if (isMandatoryKeep) {
        currentKeptTokens += tokenList[i];
      }
    }

    for (let g = recentStartGroupIdx - 1; g >= 0; g -= 1) {
      let groupAdditionalTokens = 0;
      for (let i = groups[g].start; i < groups[g].end; i += 1) {
        const alreadyKept =
          pinnedIdSet.has(ordered[i].id) || ordered[i].role === "system";
        if (!alreadyKept) {
          groupAdditionalTokens += tokenList[i];
        }
      }
      if (currentKeptTokens + groupAdditionalTokens <= targetBudgetTokens) {
        currentKeptTokens += groupAdditionalTokens;
        recentStartGroupIdx = g;
      } else {
        break;
      }
    }
  }

  const recentStartIndex =
    recentStartGroupIdx < groups.length
      ? groups[recentStartGroupIdx].start
      : ordered.length;

  // 统计每个内容指纹最后一次出现的下标，用于识别被后续完全相同步骤覆盖的冗余旧步。
  const lastSeenFingerprintIndex = new Map<string, number>();
  for (let i = 0; i < ordered.length; i += 1) {
    const fp = redundancyFingerprint(ordered[i]);
    if (fp !== null) {
      lastSeenFingerprintIndex.set(fp, i);
    }
  }

  // 记录被保留的 assistant 步骤发起的 toolCallId，避免误判其关联 tool 回复为冗余可丢弃。
  const keptToolCallIds = new Set<string>();
  for (let i = 0; i < ordered.length; i += 1) {
    const step = ordered[i];
    const willKeep =
      pinnedIdSet.has(step.id) ||
      step.role === "system" ||
      i >= recentStartIndex;
    if (willKeep) {
      for (const callId of extractToolCallIds(step)) {
        keptToolCallIds.add(callId);
      }
    }
  }

  const previewSteps: CompactionPreviewStepDto[] = [];
  const summarizedSteps: CompactionPreviewStepInput[] = [];
  const droppedSteps: CompactionPreviewStepInput[] = [];
  const keptSteps: CompactionPreviewStepInput[] = [];
  const pinnedSeqs: number[] = [];
  let keepRecentCount = 0;
  let keptTokens = 0;

  for (let i = 0; i < ordered.length; i += 1) {
    const step = ordered[i];
    const isPinned = pinnedIdSet.has(step.id);
    const estTokens = tokenList[i];
    let disposition: CompactionDisposition;

    if (isPinned || step.role === "system") {
      disposition = "keep_pinned";
      keptSteps.push(step);
      keptTokens += estTokens;
      if (isPinned) pinnedSeqs.push(step.seq);
    } else if (i >= recentStartIndex) {
      disposition = "keep_recent";
      keptSteps.push(step);
      keptTokens += estTokens;
      keepRecentCount += 1;
    } else {
      const fp = redundancyFingerprint(step);
      const hasLaterDuplicate =
        fp !== null && (lastSeenFingerprintIndex.get(fp) ?? -1) > i;
      const linkedToKeptCall =
        step.role === "tool" &&
        typeof step.toolCallId === "string" &&
        keptToolCallIds.has(step.toolCallId);

      if (
        isEmptyStep(step) ||
        (!linkedToKeptCall && isTrivialToolAck(step)) ||
        (!linkedToKeptCall && hasLaterDuplicate)
      ) {
        disposition = "drop_redundant";
        droppedSteps.push(step);
      } else {
        disposition = "summarize";
        summarizedSteps.push(step);
      }
    }

    previewSteps.push({
      stepId: step.id,
      seq: step.seq,
      role: step.role,
      kind: deriveStepKind(step),
      preview: buildScrubbedStepPreview(step),
      estimatedTokens: estTokens,
      pinned: isPinned,
      disposition,
    });
  }

  let summaryText: string | null = null;
  let summaryTokens = 0;
  if (summarizedSteps.length > 0) {
    const summarizedTokens = summarizedSteps.reduce(
      (acc, step) => acc + estimatePreviewStepTokens(step),
      0,
    );
    const adaptiveMaxChars = Math.min(
      SUMMARY_TOTAL_MAX_CHARS,
      Math.max(SUMMARY_MIN_BUDGET_CHARS, Math.floor(summarizedTokens * 0.4)),
    );
    summaryText = buildDeterministicCompactionSummary({
      summarizedSteps,
      droppedCount: droppedSteps.length,
      pinnedSeqs,
      recentCount: keepRecentCount,
      maxChars: adaptiveMaxChars,
    });
    summaryTokens = MESSAGE_OVERHEAD_TOKENS + estimateTextTokens(summaryText);
  }

  const estimatedTokensAfter = keptTokens + summaryTokens;
  const estimatedSavedTokens = Math.max(
    0,
    estimatedTokensBefore - estimatedTokensAfter,
  );
  const estimatedSavingsPct =
    estimatedTokensBefore > 0
      ? Number(
          ((estimatedSavedTokens / estimatedTokensBefore) * 100).toFixed(1),
        )
      : 0;

  return {
    preview: {
      sessionId,
      totalSteps: ordered.length,
      estimatedTokensBefore,
      estimatedTokensAfter,
      estimatedSavedTokens,
      estimatedSavingsPct,
      pinnedStepIds: effectivePinnedIds,
      steps: previewSteps,
    },
    summarizedSteps,
    droppedSteps,
    keptSteps,
    summaryText,
  };
}

/**
 * 检查会话末尾是否存在未配对的 `assistant(tool_calls)`（尚未收到对应 `tool` 步应答）。
 * 若存在，直接插入摘要检查点会破坏 `assistant(tool_calls) -> tool` 协议序列，须拒绝写入。
 */
export function hasUnresolvedTrailingToolCalls(
  steps: readonly CompactionPreviewStepInput[],
): boolean {
  if (steps.length === 0) return false;
  const ordered = [...steps].sort((a, b) => a.seq - b.seq);
  const answeredToolCallIds = new Set<string>();
  let idx = ordered.length - 1;
  while (idx >= 0 && ordered[idx].role === "tool") {
    const cid = ordered[idx].toolCallId;
    if (typeof cid === "string" && cid.trim()) {
      answeredToolCallIds.add(cid.trim());
    }
    idx -= 1;
  }
  if (idx < 0) return false;
  const candidate = ordered[idx];
  if (
    candidate.role !== "assistant" ||
    (typeof candidate.summary === "string" &&
      candidate.summary.trim().length > 0)
  ) {
    return false;
  }
  if (
    !Array.isArray(candidate.toolCallsJson) ||
    candidate.toolCallsJson.length === 0
  ) {
    return false;
  }
  const callIds = extractToolCallIds(candidate);
  if (callIds.length === 0) {
    return answeredToolCallIds.size < candidate.toolCallsJson.length;
  }
  return callIds.some((id) => !answeredToolCallIds.has(id));
}

/**
 * 运行期 `rebuildMessages` 读钩子：当 `session.contextJson.lastManualCompaction`
 * 含有效 `compactedUpToSeq` 与 `checkpointSeq`（且对应检查点步存在于 `steps` 中）时，
 * 按不可拆工具调用组跳过 `seq <= compactedUpToSeq` 且未被置顶（且非 system / 检查点本身）
 * 的旧历史步骤，在不破坏 `assistant(tool_calls) -> tool` 配对的前提下真实缩减 prompt token。
 */
export function applyManualCompactionToSteps<
  T extends CompactionPreviewStepInput,
>(
  session: { contextJson?: unknown } | null | undefined,
  steps: readonly T[],
): T[] {
  if (steps.length === 0) return [...steps];
  const ctx = session?.contextJson;
  if (!isPlainObject(ctx)) return [...steps];
  const raw = ctx[CONTEXT_JSON_LAST_COMPACTION_KEY];
  if (!isPlainObject(raw)) return [...steps];

  const compactedUpToSeq = raw.compactedUpToSeq;
  const checkpointSeq = raw.checkpointSeq;
  if (
    typeof compactedUpToSeq !== "number" ||
    !Number.isInteger(compactedUpToSeq) ||
    compactedUpToSeq < 1 ||
    typeof checkpointSeq !== "number" ||
    !Number.isInteger(checkpointSeq) ||
    checkpointSeq < 1
  ) {
    return [...steps];
  }

  // 检查点步必须确实存在于当前 steps 中（避免分支/截断会话误跳过历史）
  if (!steps.some((step) => step.seq === checkpointSeq)) {
    return [...steps];
  }

  const pinnedIdSet = new Set<string>();
  if (Array.isArray(raw.pinnedStepIds)) {
    for (const id of raw.pinnedStepIds) {
      if (typeof id === "string" && id.trim()) {
        pinnedIdSet.add(id.trim().toLowerCase());
      }
    }
  }

  const groups = groupSteps(steps);
  const kept: T[] = [];
  for (const group of groups) {
    let keepGroup = false;
    for (let i = group.start; i < group.end; i += 1) {
      const step = steps[i];
      if (
        step.seq > compactedUpToSeq ||
        step.seq === checkpointSeq ||
        step.role === "system" ||
        pinnedIdSet.has(step.id.toLowerCase())
      ) {
        keepGroup = true;
        break;
      }
    }
    if (keepGroup) {
      for (let i = group.start; i < group.end; i += 1) {
        kept.push(steps[i]);
      }
    }
  }
  return kept;
}
