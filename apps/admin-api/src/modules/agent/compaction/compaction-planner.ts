/**
 * W19-compaction：模型摘要式上下文压缩的纯函数 planner。
 *
 * 输入是 `AgentSessionService.listSteps` 返回的 agent_steps 行（只取
 * seq / role / content / toolCallsJson / toolCallId / summary）。不触 DB、
 * 不调模型：同输入必同输出，便于单测与重放。
 *
 * 口径：
 *  - `tokenBefore` 用既有 `estimateTokens`（与运行期 `agent-context.ts`
 *    同一个估算器）对「按 stepToMessages 同口径重建的消息序列」求值；
 *  - 只有 `tokenBefore > contextWindow * thresholdRatio`（严格大于）才
 *    `needed`；
 *  - 保留尾部 `retainTail` 条消息（按不可拆组向上取整），其余前缀为
 *    shadow；
 *  - 切割点永远落在「组」边界：一个组 = 带 tool_calls 的 assistant + 紧随
 *    的全部 tool 应答。绝不出现「只留 assistant 不留 tool 应答（或相反）」；
 *  - system 步永不 shadow（它承载角色与纪律）。
 */

import type { MultimodalMessage, ToolCall } from "../../ai/ai.service";
import {
  DEFAULT_CONTEXT_WINDOW,
  estimateContentTokens,
  estimateTokens,
} from "../runtime/agent-context";

/** 触发压缩的默认阈值比例（tokenBefore > contextWindow * thresholdRatio）。 */
export const DEFAULT_THRESHOLD_RATIO = 0.8;
/** 按余量触发压缩时的默认最大余量上限（避免大窗口下按比例扣掉过多空间、过早压缩）。 */
export const DEFAULT_COMPACTION_HEADROOM_MAX_TOKENS = 16_000;
/** 未指定 headroomTokens 时按窗口比例计算的默认余量系数（小窗口如 24k → 4.8k，与 0.8 同口径）。 */
export const DEFAULT_COMPACTION_HEADROOM_RATIO = 0.2;
/** 默认保留的最近消息条数（按不可拆组向上取整）。 */
export const DEFAULT_RETAIN_TAIL = 8;
/** 与 agent-context.ts 的 PER_MESSAGE_OVERHEAD_TOKENS 同口径（未导出）。 */
const MESSAGE_OVERHEAD_TOKENS = 4;

/** planner 只需要 agent_steps 的这几个字段（AgentStep 结构上可直接传入）。 */
export interface CompactionPlannerStep {
  seq: number;
  role: string;
  content?: string | null;
  toolCallsJson?: unknown[] | null;
  toolCallId?: string | null;
  summary?: string | null;
}

export interface CompactionPlanOptions {
  /** 上下文窗口估算上限（token），默认 DEFAULT_CONTEXT_WINDOW.maxTokens。 */
  contextWindow?: number;
  /** contextWindow 的别名（与 ContextWindowOptions.maxTokens 同名）。 */
  maxTokens?: number;
  /** 阈值比例 (0, 1]，默认 0.8。 */
  thresholdRatio?: number;
  /**
   * 按窗口余量触发压缩的预留 token（不盲扣模型最大输出上限）。
   * 显式传入且未同时传 `thresholdRatio` 时，触发线为 `contextWindow - headroomTokens`。
   */
  headroomTokens?: number;
  /** 至少保留的尾部消息条数，默认 8。 */
  retainTail?: number;
  /** 摘要文本（用于估算 tokenAfter）；缺省按空摘要计。 */
  summaryText?: string;
}

export type CompactionSkipReason = "below-threshold" | "no-safe-cut";

/** planner 的输出（纯数据，便于日志与断言）。 */
export interface CompactionPlan {
  needed: boolean;
  /** 被摘要替换的区间首 seq（needed=false 时为 null）。 */
  startSeq: number | null;
  /** 被摘要替换的区间尾 seq（needed=false 时为 null）。 */
  endSeq: number | null;
  /** 将被 shadow 的 seq 列表（升序；不含 system 步）。 */
  shadowedSeqs: number[];
  /** 压缩前总估算 token。 */
  tokenBefore: number;
  /** 压缩后总估算 token（tokenBefore - shadowed 的 token + 摘要 token）。 */
  tokenAfter: number;
  /** 触发阈值 = contextWindow * thresholdRatio。 */
  thresholdTokens: number;
  /** 未被 shadow 的 seq 列表（保留段，含 system）。 */
  retainedSeqs: number[];
  /** needed=false 的原因；needed=true 时为 null。 */
  reason: CompactionSkipReason | null;
}

interface CompactionGroup {
  start: number;
  end: number;
}

function toolCallIdsOf(step: CompactionPlannerStep): string[] {
  if (step.role !== "assistant" || !Array.isArray(step.toolCallsJson)) {
    return [];
  }
  const ids: string[] = [];
  for (const raw of step.toolCallsJson) {
    if (raw === null || typeof raw !== "object") continue;
    const id = (raw as { id?: unknown }).id;
    if (typeof id === "string" && id.length > 0) ids.push(id);
  }
  return ids;
}

/**
 * 把 agent_steps 行按 `stepToMessages` 的同口径转成 MultimodalMessage，
 * 以便复用 agent-context.ts 的 `estimateTokens`。
 */
export function compactionStepToMessage(
  step: CompactionPlannerStep,
): MultimodalMessage {
  if (step.summary && step.role !== "system") {
    return {
      role: step.role === "tool" ? "user" : (step.role as "assistant"),
      content: `[阶段小结] ${step.summary}`,
    };
  }
  if (step.role === "tool") {
    return {
      role: "tool",
      content: step.content ?? "",
      tool_call_id: step.toolCallId ?? undefined,
    };
  }
  if (step.role === "assistant") {
    return {
      role: "assistant",
      content: step.content ?? "",
      tool_calls: Array.isArray(step.toolCallsJson)
        ? (step.toolCallsJson as ToolCall[])
        : undefined,
    };
  }
  return {
    role: step.role === "system" ? "system" : "user",
    content: step.content ?? "",
  };
}

/** 一组步骤的估算 token 和（与运行期同一估算器）。 */
export function estimateCompactionTokens(
  steps: readonly CompactionPlannerStep[],
): number {
  return estimateTokens(steps.map(compactionStepToMessage));
}

/** 摘要消息的估算 token（按一条 user 消息计，含消息开销）。 */
export function estimateCompactionSummaryTokens(summaryText: string): number {
  return MESSAGE_OVERHEAD_TOKENS + estimateContentTokens(summaryText);
}

/**
 * 按「assistant(tool_calls) + 紧随的全部 tool 应答」切不可拆组。
 * 其余角色各自成组。与 agent-context.ts 的 groupMessages 同口径。
 */
export function groupCompactionSteps(
  steps: readonly CompactionPlannerStep[],
): CompactionGroup[] {
  const groups: CompactionGroup[] = [];
  let i = 0;
  while (i < steps.length) {
    const step = steps[i];
    if (step.role === "assistant" && toolCallIdsOf(step).length > 0) {
      let j = i + 1;
      while (j < steps.length && steps[j].role === "tool") j += 1;
      groups.push({ start: i, end: j });
      i = j;
      continue;
    }
    groups.push({ start: i, end: i + 1 });
    i += 1;
  }
  return groups;
}

/**
 * 该切点是否会把某个 tool_call id 与其 tool 结果分到两侧。
 * 仅用于 planner 的防御性断言：正常切割点永远来自组边界，恒为 false。
 */
export function splitsToolCallPair(
  steps: readonly CompactionPlannerStep[],
  cut: number,
): boolean {
  const shadowCallIds = new Set<string>();
  const keptCallIds = new Set<string>();
  for (let i = 0; i < steps.length; i += 1) {
    for (const id of toolCallIdsOf(steps[i])) {
      (i < cut ? shadowCallIds : keptCallIds).add(id);
    }
  }
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step.role !== "tool" || !step.toolCallId) continue;
    if (i < cut && keptCallIds.has(step.toolCallId)) return true;
    if (i >= cut && shadowCallIds.has(step.toolCallId)) return true;
  }
  return false;
}

function skippedPlan(
  tokenBefore: number,
  thresholdTokens: number,
  reason: CompactionSkipReason,
): CompactionPlan {
  return {
    needed: false,
    startSeq: null,
    endSeq: null,
    shadowedSeqs: [],
    tokenBefore,
    tokenAfter: tokenBefore,
    thresholdTokens,
    retainedSeqs: [],
    reason,
  };
}

/**
 * 解析压缩触发所需的窗口余量（headroom tokens）。
 *
 * - 显式传入合法非负 `headroomTokens` 时直接使用（钳位到 `contextWindow`）；
 * - 缺省时取 `min(16_000, floor(contextWindow * 0.2))`：
 *   24k 窗口预留 4.8k（80% 触发），128k 窗口预留 16k（87.5% 触发），
 *   不盲目扣除模型最大输出上限，避免大窗口下过早触发压缩。
 */
export function resolveCompactionHeadroomTokens(
  contextWindow: number,
  headroomTokens?: number,
): number {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return 0;
  if (
    typeof headroomTokens === "number" &&
    Number.isFinite(headroomTokens) &&
    headroomTokens >= 0
  ) {
    return Math.min(Math.floor(headroomTokens), contextWindow);
  }
  return Math.min(
    DEFAULT_COMPACTION_HEADROOM_MAX_TOKENS,
    Math.floor(contextWindow * DEFAULT_COMPACTION_HEADROOM_RATIO),
  );
}

/**
 * 按窗口余量判断是否应触发持久化压缩（不盲扣输出上限，避免过早压缩）。
 *
 * 边界：剩余可用余量严格小于 `headroomTokens`（等价于 `estimatedTokens > contextWindow - headroom`）
 * 时返回 `true`；恰好等于阈值线不触发。非法或非正输入恒返回 `false`。
 */
export function shouldTriggerCompaction(
  estimatedTokens: number,
  contextWindow: number,
  headroomTokens?: number,
): boolean {
  if (!Number.isFinite(estimatedTokens) || estimatedTokens <= 0) return false;
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return false;
  const headroom = resolveCompactionHeadroomTokens(
    contextWindow,
    headroomTokens,
  );
  const triggerThreshold = Math.max(0, contextWindow - headroom);
  return estimatedTokens > triggerThreshold;
}

/**
 * 计算一次压缩计划。
 *
 * 边界语义：`tokenBefore <= contextWindow * thresholdRatio` 时 needed=false
 * （thresholdRatio 默认 0.8，contextWindow 默认 24_000）。超过阈值时从尾部
 * 保留至少 `retainTail` 条消息（按不可拆组向上取整），把更早的前缀选中
 * 作为 shadow 区间。
 */
export function planCompaction(
  steps: readonly CompactionPlannerStep[],
  options: CompactionPlanOptions = {},
): CompactionPlan {
  const thresholdRatio = options.thresholdRatio ?? DEFAULT_THRESHOLD_RATIO;
  const retainTail = options.retainTail ?? DEFAULT_RETAIN_TAIL;
  const contextWindow =
    options.contextWindow ??
    options.maxTokens ??
    DEFAULT_CONTEXT_WINDOW.maxTokens;

  if (
    !Number.isFinite(thresholdRatio) ||
    thresholdRatio <= 0 ||
    thresholdRatio > 1
  ) {
    throw new RangeError("thresholdRatio 必须在 (0, 1] 区间内");
  }
  if (!Number.isInteger(retainTail) || retainTail < 0) {
    throw new RangeError("retainTail 必须是非负整数");
  }
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) {
    throw new RangeError("contextWindow 必须是正数");
  }
  if (
    options.headroomTokens !== undefined &&
    (!Number.isFinite(options.headroomTokens) || options.headroomTokens < 0)
  ) {
    throw new RangeError("headroomTokens 必须是非负数");
  }

  const ordered = [...steps].sort((a, b) => a.seq - b.seq);
  const tokenBefore = estimateCompactionTokens(ordered);
  const thresholdTokens =
    options.headroomTokens !== undefined && options.thresholdRatio === undefined
      ? Math.max(
          0,
          contextWindow -
            resolveCompactionHeadroomTokens(
              contextWindow,
              options.headroomTokens,
            ),
        )
      : contextWindow * thresholdRatio;

  if (tokenBefore <= thresholdTokens) {
    return skippedPlan(tokenBefore, thresholdTokens, "below-threshold");
  }
  if (ordered.length === 0) {
    return skippedPlan(tokenBefore, thresholdTokens, "no-safe-cut");
  }

  // 从尾部按不可拆组累计，至少保留 retainTail 条消息。
  const groups = groupCompactionSteps(ordered);
  let cut = 0;
  let keptCount = 0;
  let reached = false;
  for (let g = groups.length - 1; g >= 0; g -= 1) {
    cut = groups[g].start;
    keptCount += groups[g].end - groups[g].start;
    if (keptCount >= retainTail) {
      reached = true;
      break;
    }
  }
  if (!reached) {
    return skippedPlan(tokenBefore, thresholdTokens, "no-safe-cut");
  }

  // system 步永不 shadow（哪怕它落在前缀里）。
  const shadowIndexes: number[] = [];
  for (let i = 0; i < cut; i += 1) {
    if (ordered[i].role !== "system") shadowIndexes.push(i);
  }
  if (shadowIndexes.length === 0 || splitsToolCallPair(ordered, cut)) {
    return skippedPlan(tokenBefore, thresholdTokens, "no-safe-cut");
  }

  const shadowedSeqs = shadowIndexes
    .map((i) => ordered[i].seq)
    .sort((a, b) => a - b);
  const shadowedTokens = estimateTokens(
    shadowIndexes.map((i) => compactionStepToMessage(ordered[i])),
  );
  const summaryTokens =
    options.summaryText === undefined
      ? 0
      : estimateCompactionSummaryTokens(options.summaryText);
  const tokenAfter = Math.max(0, tokenBefore - shadowedTokens + summaryTokens);
  const shadowedSet = new Set(shadowedSeqs);
  const retainedSeqs = ordered
    .filter((step) => !shadowedSet.has(step.seq))
    .map((step) => step.seq);

  return {
    needed: true,
    startSeq: shadowedSeqs[0],
    endSeq: shadowedSeqs[shadowedSeqs.length - 1],
    shadowedSeqs,
    tokenBefore,
    tokenAfter,
    thresholdTokens,
    retainedSeqs,
    reason: null,
  };
}
