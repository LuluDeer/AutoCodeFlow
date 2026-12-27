// ALLOW: Wave 44–58 功能与测试集中本文件（buildSessionTraceWaterfall@L427 函数体 562 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { isSubagentSession } from "../checkpoints/agent-session-branches.helper";
import type { AgentApproval } from "../entities/agent-approval.entity";
import {
  AGENT_TERMINAL_STATUSES,
  type AgentSession,
} from "../entities/agent-session.entity";
import type { AgentStep } from "../entities/agent-step.entity";
import type { AgentToolCall } from "../entities/agent-tool-call.entity";
import {
  roundTo,
  sanitizePreview,
  toNonNegativeInt,
} from "./agent-diagnostics.metrics.util";
import type {
  LlmTraceCallItemDto,
  SessionLlmTraceResponseDto,
} from "./dto/agent-diagnostics.dto";
import type {
  SessionTraceWaterfallResponseDto,
  TraceWaterfallApprovalDetailDto,
  TraceWaterfallBreakdownDto,
  TraceWaterfallLlmDetailDto,
  TraceWaterfallSegmentDto,
  TraceWaterfallSpanDto,
  TraceWaterfallSpanKind,
  TraceWaterfallSpanStatus,
  TraceWaterfallSubagentDetailDto,
  TraceWaterfallToolDetailDto,
} from "./dto/trace-waterfall.dto";

/** LLM 单次调用慢判定阈值（ms）。 */
export const WATERFALL_SLOW_LLM_MS = 3_000;
/** LLM 首 Token 延迟慢判定阈值（ms）。 */
export const WATERFALL_SLOW_TTFT_MS = 1_500;
/** 单 Span 占整场会话墙钟时长达到该比例即视为显著慢段。 */
export const WATERFALL_SLOW_SHARE_THRESHOLD = 0.3;

const WATERFALL_MAX_DEPTH = 3;
const WATERFALL_TEXT_CLIP_CHARS = 240;
const CRITICAL_PATH_MAX_SPANS = 600;
const TERMINAL_SESSION_STATUS_SET = new Set<string>([
  ...AGENT_TERMINAL_STATUSES,
  "completed",
]);
const ACTIVE_SESSION_STATUS_SET = new Set<string>(["running", "waiting_input"]);
const MCP_META_TOOLS = new Set<string>([
  "call_mcp_tool",
  "list_mcp_tools",
  "describe_mcp_tool",
]);
const KIND_SORT_ORDER: Record<TraceWaterfallSpanKind, number> = {
  llm: 0,
  approval: 1,
  tool: 2,
  subagent: 3,
};

export interface BuildSessionTraceWaterfallInput {
  session: AgentSession;
  llmTrace: SessionLlmTraceResponseDto;
  steps: readonly AgentStep[];
  toolCalls: readonly AgentToolCall[];
  approvals: readonly AgentApproval[];
  childSessions: readonly AgentSession[];
  now?: Date;
}

interface InternalSpan {
  id: string;
  parentSpanId: string | null;
  kind: TraceWaterfallSpanKind;
  label: string;
  status: TraceWaterfallSpanStatus;
  rawStatus: string;
  stepSeq: number | null;
  startMs: number;
  endMs: number;
  durationMs: number;
  costMicroUsd: number | null;
  activeIntervals: Array<readonly [number, number]>;
  ttftSegmentMs: number;
  generationSegmentMs: number;
  llm: TraceWaterfallLlmDetailDto | null;
  tool: TraceWaterfallToolDetailDto | null;
  approval: TraceWaterfallApprovalDetailDto | null;
  subagent: TraceWaterfallSubagentDetailDto | null;
}

function toTimestampMs(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const ms =
    value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  const ms = toTimestampMs(value);
  return ms === null ? null : new Date(ms).toISOString();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** 判断工具名是否属于 MCP 桥接调用。 */
export function isMcpToolName(toolName: string): boolean {
  const normalized = toolName.trim();
  if (!normalized) return false;
  if (MCP_META_TOOLS.has(normalized)) return true;
  return /^(?:mcp__|mcp:|mcp_)/i.test(normalized);
}

/** 当工具为 `call_mcp_tool` 时提取脱敏截断后的远端 MCP 工具名。 */
export function extractMcpRemoteToolName(
  toolName: string,
  argsJson: Record<string, unknown> | null,
): string | null {
  if (toolName !== "call_mcp_tool") return null;
  const raw = argsJson?.toolName;
  if (typeof raw !== "string") return null;
  const cleaned = sanitizePreview(raw, 80);
  return cleaned || null;
}

/**
 * 将单次 LLM 调用的总延迟拆解为 TTFT 与流式生成两段（纯函数，无臆造拆比）。
 *
 * - 双指标均存在时按实测值钳制在 `[0, latencyMs]` 内；
 * - 仅存在其一时，另一段补齐剩余延迟；
 * - 两者皆缺失（非流式/历史行）时：成功且有输出归入生成段，否则归入 TTFT 等待段。
 */
export function resolveLlmPhaseSplit(call: LlmTraceCallItemDto): {
  ttftSegmentMs: number;
  generationSegmentMs: number;
} {
  const latencyMs = toNonNegativeInt(call.latencyMs);
  if (latencyMs === 0) {
    return { ttftSegmentMs: 0, generationSegmentMs: 0 };
  }

  const hasTtft =
    typeof call.ttftMs === "number" &&
    Number.isFinite(call.ttftMs) &&
    call.ttftMs >= 0;
  const hasGen =
    typeof call.generationDurationMs === "number" &&
    Number.isFinite(call.generationDurationMs) &&
    call.generationDurationMs >= 0;

  if (hasTtft && hasGen) {
    const ttftSegmentMs = Math.min(latencyMs, Math.trunc(call.ttftMs!));
    const remaining = Math.max(0, latencyMs - ttftSegmentMs);
    const generationSegmentMs = Math.min(
      remaining,
      Math.trunc(call.generationDurationMs!),
    );
    return { ttftSegmentMs, generationSegmentMs };
  }

  if (hasTtft) {
    const ttftSegmentMs = Math.min(latencyMs, Math.trunc(call.ttftMs!));
    return {
      ttftSegmentMs,
      generationSegmentMs: Math.max(0, latencyMs - ttftSegmentMs),
    };
  }

  if (hasGen) {
    const generationSegmentMs = Math.min(
      latencyMs,
      Math.trunc(call.generationDurationMs!),
    );
    return {
      ttftSegmentMs: Math.max(0, latencyMs - generationSegmentMs),
      generationSegmentMs,
    };
  }

  if (call.status === "succeeded" && toNonNegativeInt(call.tokensOut) > 0) {
    return { ttftSegmentMs: 0, generationSegmentMs: latencyMs };
  }
  return { ttftSegmentMs: latencyMs, generationSegmentMs: 0 };
}

/** 合并区间集合并返回去重后的墙钟覆盖总时长（ms）。 */
export function mergeCoveredIntervalsMs(
  intervals: ReadonlyArray<readonly [number, number]>,
  clampStartMs: number,
  clampEndMs: number,
): number {
  if (intervals.length === 0 || clampEndMs <= clampStartMs) return 0;

  const normalized: Array<[number, number]> = [];
  for (const [rawStart, rawEnd] of intervals) {
    const start = Math.max(clampStartMs, rawStart);
    const end = Math.min(clampEndMs, rawEnd);
    if (end > start) {
      normalized.push([start, end]);
    }
  }
  if (normalized.length === 0) return 0;

  normalized.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  let total = 0;
  let curStart = normalized[0][0];
  let curEnd = normalized[0][1];

  for (let i = 1; i < normalized.length; i++) {
    const [nextStart, nextEnd] = normalized[i];
    if (nextStart <= curEnd) {
      if (nextEnd > curEnd) curEnd = nextEnd;
    } else {
      total += curEnd - curStart;
      curStart = nextStart;
      curEnd = nextEnd;
    }
  }
  total += curEnd - curStart;
  return total;
}

function mapLlmStatus(status: string): TraceWaterfallSpanStatus {
  if (status === "succeeded") return "ok";
  if (status === "quota_rejected") return "denied";
  return "error";
}

function mapToolStatus(status: string): TraceWaterfallSpanStatus {
  switch (status) {
    case "ok":
      return "ok";
    case "denied":
    case "circuit_open":
      return "denied";
    case "timeout":
      return "timeout";
    case "awaiting_approval":
      return "waiting";
    case "in_flight":
      return "running";
    default:
      return "error";
  }
}

function mapApprovalStatus(status: string): TraceWaterfallSpanStatus {
  switch (status) {
    case "consumed":
    case "granted":
      return "ok";
    case "denied":
    case "revoked":
      return "denied";
    case "expired":
      return "timeout";
    default:
      return "waiting";
  }
}

function mapSubagentStatus(status: string): TraceWaterfallSpanStatus {
  switch (status) {
    case "succeeded":
    case "completed":
      return "ok";
    case "running":
      return "running";
    case "pending":
    case "waiting_input":
      return "waiting";
    default:
      return "error";
  }
}

function formatLlmLabel(providerId: string, model: string): string {
  const p = providerId.trim();
  const m = model.trim();
  if (p && m) return `${p}/${m}`;
  return p || m || "LLM";
}

function extractSpawnedSessionIdFromResult(
  resultJson: Record<string, unknown> | null,
): string | null {
  if (!resultJson) return null;
  const direct =
    resultJson.sessionId ??
    resultJson.childSessionId ??
    resultJson.subagentSessionId;
  if (typeof direct === "string" && direct.trim()) {
    return direct.trim();
  }
  const full = asRecord(resultJson.full);
  if (full) {
    const nested =
      full.sessionId ?? full.childSessionId ?? full.subagentSessionId;
    if (typeof nested === "string" && nested.trim()) {
      return nested.trim();
    }
  }
  return null;
}

/**
 * 计算最长顺序关键路径（non-overlapping interval DAG longest-path DP）
 * 并从关键路径中选出耗时最大的头号瓶颈 Span。
 */
export function computeCriticalPathAndBottleneck(
  spans: ReadonlyArray<
    Pick<InternalSpan, "id" | "startMs" | "endMs" | "durationMs">
  >,
): { criticalIds: Set<string>; bottleneckSpanId: string | null } {
  const positive = spans.filter((s) => s.durationMs > 0);
  if (positive.length === 0) {
    return { criticalIds: new Set(), bottleneckSpanId: null };
  }

  if (positive.length > CRITICAL_PATH_MAX_SPANS) {
    let longest = positive[0];
    for (let i = 1; i < positive.length; i++) {
      const cur = positive[i];
      if (
        cur.durationMs > longest.durationMs ||
        (cur.durationMs === longest.durationMs && cur.startMs < longest.startMs)
      ) {
        longest = cur;
      }
    }
    return {
      criticalIds: new Set([longest.id]),
      bottleneckSpanId: longest.id,
    };
  }

  const ordered = [...positive].sort(
    (a, b) =>
      a.startMs - b.startMs ||
      a.endMs - b.endMs ||
      b.durationMs - a.durationMs ||
      a.id.localeCompare(b.id),
  );

  const n = ordered.length;
  const dp = new Array<number>(n);
  const prev = new Array<number>(n).fill(-1);

  for (let i = 0; i < n; i++) {
    const cur = ordered[i];
    let bestWeight = cur.durationMs;
    let bestPrev = -1;

    for (let j = 0; j < i; j++) {
      if (ordered[j].endMs <= cur.startMs) {
        const candidate = dp[j] + cur.durationMs;
        if (candidate > bestWeight) {
          bestWeight = candidate;
          bestPrev = j;
        }
      }
    }
    dp[i] = bestWeight;
    prev[i] = bestPrev;
  }

  let bestEndIdx = 0;
  for (let i = 1; i < n; i++) {
    if (
      dp[i] > dp[bestEndIdx] ||
      (dp[i] === dp[bestEndIdx] && ordered[i].endMs > ordered[bestEndIdx].endMs)
    ) {
      bestEndIdx = i;
    }
  }

  const criticalIds = new Set<string>();
  const criticalChain: Array<(typeof ordered)[number]> = [];
  for (let cursor = bestEndIdx; cursor !== -1; cursor = prev[cursor]) {
    criticalIds.add(ordered[cursor].id);
    criticalChain.push(ordered[cursor]);
  }

  let bottleneck = criticalChain[0];
  for (let i = 1; i < criticalChain.length; i++) {
    const candidate = criticalChain[i];
    if (
      candidate.durationMs > bottleneck.durationMs ||
      (candidate.durationMs === bottleneck.durationMs &&
        candidate.startMs < bottleneck.startMs) ||
      (candidate.durationMs === bottleneck.durationMs &&
        candidate.startMs === bottleneck.startMs &&
        candidate.id < bottleneck.id)
    ) {
      bottleneck = candidate;
    }
  }

  return {
    criticalIds,
    bottleneckSpanId: bottleneck ? bottleneck.id : null,
  };
}

function resolveDepth(
  spanId: string,
  parentById: ReadonlyMap<string, string | null>,
): number {
  let depth = 0;
  let current = parentById.get(spanId) ?? null;
  const visited = new Set<string>([spanId]);
  while (current && depth < WATERFALL_MAX_DEPTH) {
    if (visited.has(current) || !parentById.has(current)) break;
    visited.add(current);
    depth += 1;
    current = parentById.get(current) ?? null;
  }
  return depth;
}

/**
 * 纯函数：将单次会话的 LLM 台账、工具调用、审批等待与子代理委派合成为统一时间轴瀑布图数据。
 */
export function buildSessionTraceWaterfall(
  input: BuildSessionTraceWaterfallInput,
): SessionTraceWaterfallResponseDto {
  const { session, llmTrace, steps, toolCalls, approvals, childSessions } =
    input;
  const nowMs = (input.now ?? new Date()).getTime();

  const sessionStartCandidate =
    toTimestampMs(session.startedAt) ?? toTimestampMs(session.createdAt);
  const sessionFinishedMs = toTimestampMs(session.finishedAt);
  const sessionUpdatedMs = toTimestampMs(session.updatedAt);
  const isSessionActive =
    sessionFinishedMs === null && ACTIVE_SESSION_STATUS_SET.has(session.status);
  const fallbackNowEndMs =
    sessionFinishedMs ??
    (isSessionActive
      ? nowMs
      : (sessionUpdatedMs ?? sessionStartCandidate ?? nowMs));
  const fallbackAnchorMs = sessionStartCandidate ?? fallbackNowEndMs;

  // 建立 stepId -> stepSeq 索引，供工具调用回溯所属步骤
  const stepSeqByStepId = new Map<string, number>();
  for (const step of steps) {
    stepSeqByStepId.set(step.id, step.seq);
  }

  // 建立 approvalKey / approval.id -> AgentApproval 索引
  const approvalByKey = new Map<string, AgentApproval>();
  for (const apr of approvals) {
    approvalByKey.set(apr.approvalKey, apr);
    approvalByKey.set(apr.id, apr);
  }

  const rawSpans: InternalSpan[] = [];
  const llmSpanIdByStepSeq = new Map<number, string>();

  // ── 1. LLM Calls (TTFT + 流式生成两段) ─────────────────────────────────────
  for (const call of llmTrace.calls) {
    const spanId = `llm:${call.id}`;
    const latencyMs = toNonNegativeInt(call.latencyMs);
    const endMs = toTimestampMs(call.createdAt) ?? fallbackAnchorMs + latencyMs;
    const startMs = endMs - latencyMs;
    const { ttftSegmentMs, generationSegmentMs } = resolveLlmPhaseSplit(call);
    const status = mapLlmStatus(call.status);

    const activeIntervals: Array<readonly [number, number]> = [];
    if (ttftSegmentMs > 0) {
      activeIntervals.push([startMs, startMs + ttftSegmentMs]);
    }
    if (generationSegmentMs > 0) {
      activeIntervals.push([
        startMs + ttftSegmentMs,
        startMs + ttftSegmentMs + generationSegmentMs,
      ]);
    }

    if (call.stepSeq !== null && !llmSpanIdByStepSeq.has(call.stepSeq)) {
      llmSpanIdByStepSeq.set(call.stepSeq, spanId);
    }

    rawSpans.push({
      id: spanId,
      parentSpanId: null,
      kind: "llm",
      label: formatLlmLabel(call.providerId, call.model),
      status,
      rawStatus: call.status,
      stepSeq: call.stepSeq,
      startMs,
      endMs,
      durationMs: latencyMs,
      costMicroUsd: call.estimatedCostMicroUsd,
      activeIntervals,
      ttftSegmentMs,
      generationSegmentMs,
      llm: {
        ledgerId: call.id,
        purpose: call.purpose,
        providerId: call.providerId,
        model: call.model,
        tokensIn: toNonNegativeInt(call.tokensIn),
        tokensOut: toNonNegativeInt(call.tokensOut),
        cachedTokens: toNonNegativeInt(call.cachedTokens),
        cacheHitRate: call.cacheHitRate,
        ttftMs: call.ttftMs,
        generationDurationMs: call.generationDurationMs,
        ttftSegmentMs,
        generationSegmentMs,
        outputTps: call.outputTps,
        attemptCount: Math.max(1, toNonNegativeInt(call.attemptCount, 1)),
        retries: toNonNegativeInt(call.retries),
        fallbackHops: toNonNegativeInt(call.fallbackHops),
        keyFingerprint: call.keyFingerprint,
        errorKind: call.errorKind,
        isSlowOrFailed: false,
      },
      tool: null,
      approval: null,
      subagent: null,
    });
  }

  // 建立 approvalKey -> { stepSeq, parentSpanId }，便于审批 Span 挂回发起该调用的 LLM Span
  const approvalLinkMeta = new Map<
    string,
    { stepSeq: number | null; parentSpanId: string | null }
  >();
  // 记录 spawn_subagent 工具调用，供子代理 Span 建立父子关系
  const spawnToolSpans: Array<{
    spanId: string;
    childSessionId: string | null;
    startMs: number;
    stepSeq: number | null;
  }> = [];

  // ── 2. Tool / MCP Calls (agent_tool_calls) ────────────────────────────────
  for (const tc of toolCalls) {
    const spanId = `tool:${tc.id}`;
    const stepSeq = tc.stepId ? (stepSeqByStepId.get(tc.stepId) ?? null) : null;
    const parentSpanId =
      stepSeq !== null ? (llmSpanIdByStepSeq.get(stepSeq) ?? null) : null;

    if (tc.approvalId) {
      approvalLinkMeta.set(tc.approvalId, { stepSeq, parentSpanId });
    }

    const createdMs = toTimestampMs(tc.createdAt) ?? fallbackAnchorMs;
    const stateChangedMs = toTimestampMs(tc.stateChangedAt);
    const linkedApproval = tc.approvalId
      ? (approvalByKey.get(tc.approvalId) ?? null)
      : null;
    const consumedMs = toTimestampMs(linkedApproval?.consumedAt);
    const rawDurationMs = toNonNegativeInt(tc.durationMs);

    let startMs: number;
    let endMs: number;
    let durationMs: number;

    if (tc.status === "awaiting_approval") {
      // 审批等待耗时由 approval Span 独立承载，避免工具执行与审批等待重复计数
      startMs = createdMs;
      endMs = createdMs;
      durationMs = 0;
    } else if (tc.status === "in_flight") {
      startMs = stateChangedMs ?? createdMs;
      endMs = Math.max(startMs, fallbackNowEndMs);
      durationMs = endMs - startMs;
    } else if (
      stateChangedMs !== null &&
      stateChangedMs >= createdMs &&
      (linkedApproval !== null || stateChangedMs - createdMs > rawDurationMs)
    ) {
      endMs = stateChangedMs;
      startMs = Math.max(createdMs, endMs - rawDurationMs);
      durationMs = Math.max(0, endMs - startMs);
    } else if (consumedMs !== null && consumedMs >= createdMs) {
      startMs = consumedMs;
      endMs = startMs + rawDurationMs;
      durationMs = rawDurationMs;
    } else {
      startMs = createdMs;
      endMs = createdMs + rawDurationMs;
      durationMs = rawDurationMs;
    }

    const isMcp = isMcpToolName(tc.toolName);
    const mcpRemoteToolName = extractMcpRemoteToolName(
      tc.toolName,
      tc.argsJson,
    );
    const label = mcpRemoteToolName
      ? `MCP · ${mcpRemoteToolName}`
      : tc.toolName;
    const errorMessage = tc.errorMessage
      ? sanitizePreview(tc.errorMessage, WATERFALL_TEXT_CLIP_CHARS) || null
      : null;

    if (tc.toolName === "spawn_subagent") {
      spawnToolSpans.push({
        spanId,
        childSessionId: extractSpawnedSessionIdFromResult(tc.resultJson),
        startMs,
        stepSeq,
      });
    }

    rawSpans.push({
      id: spanId,
      parentSpanId,
      kind: "tool",
      label,
      status: mapToolStatus(tc.status),
      rawStatus: tc.status,
      stepSeq,
      startMs,
      endMs,
      durationMs,
      costMicroUsd: null,
      activeIntervals: durationMs > 0 ? [[startMs, endMs]] : [],
      ttftSegmentMs: 0,
      generationSegmentMs: 0,
      llm: null,
      tool: {
        toolCallRowId: tc.id,
        toolCallId: tc.toolCallId,
        toolName: tc.toolName,
        tier: tc.tier,
        isMcp,
        mcpRemoteToolName,
        approvalId: tc.approvalId,
        resultTruncated: Boolean(tc.resultTruncated),
        errorMessage,
      },
      approval: null,
      subagent: null,
    });
  }

  // ── 3. Approval Waits (agent_approvals) ───────────────────────────────────
  for (const apr of approvals) {
    const spanId = `approval:${apr.id}`;
    const startMs = toTimestampMs(apr.createdAt) ?? fallbackAnchorMs;
    const decidedMs = toTimestampMs(apr.decidedAt);
    const consumedMs = toTimestampMs(apr.consumedAt);

    let endMs: number;
    if (consumedMs !== null) {
      endMs = Math.max(startMs, consumedMs);
    } else if (decidedMs !== null) {
      endMs = Math.max(startMs, decidedMs);
    } else {
      endMs = Math.max(startMs, fallbackNowEndMs);
    }
    const durationMs = Math.max(0, endMs - startMs);

    const decisionWaitMs =
      decidedMs !== null ? Math.max(0, decidedMs - startMs) : null;
    const resumeWaitMs =
      decidedMs !== null && consumedMs !== null
        ? Math.max(0, consumedMs - decidedMs)
        : null;

    const link =
      approvalLinkMeta.get(apr.approvalKey) ??
      approvalLinkMeta.get(apr.id) ??
      null;

    rawSpans.push({
      id: spanId,
      parentSpanId: link?.parentSpanId ?? null,
      kind: "approval",
      label: apr.toolName,
      status: mapApprovalStatus(apr.status),
      rawStatus: apr.status,
      stepSeq: link?.stepSeq ?? null,
      startMs,
      endMs,
      durationMs,
      costMicroUsd: null,
      activeIntervals: durationMs > 0 ? [[startMs, endMs]] : [],
      ttftSegmentMs: 0,
      generationSegmentMs: 0,
      llm: null,
      tool: null,
      approval: {
        approvalRowId: apr.id,
        approvalKey: apr.approvalKey,
        toolName: apr.toolName,
        reason: sanitizePreview(apr.reason, WATERFALL_TEXT_CLIP_CHARS),
        decidedBy: apr.decidedBy ?? null,
        decidedAt: toIsoOrNull(apr.decidedAt),
        consumedAt: toIsoOrNull(apr.consumedAt),
        decisionWaitMs,
        resumeWaitMs,
        requiredApprovers: Math.max(
          1,
          toNonNegativeInt(apr.requiredApprovers, 1),
        ),
        cosignStatus: apr.cosignStatus ?? "none",
      },
      subagent: null,
    });
  }

  // ── 4. Subagent Delegations (child agent_sessions) ────────────────────────
  const subagentSessions = childSessions.filter((child) =>
    isSubagentSession(child),
  );
  const usedSpawnToolIds = new Set<string>();

  for (const child of subagentSessions) {
    const spanId = `subagent:${child.id}`;
    const startMs =
      toTimestampMs(child.startedAt) ??
      toTimestampMs(child.createdAt) ??
      fallbackAnchorMs;
    const childFinishedMs = toTimestampMs(child.finishedAt);
    const childUpdatedMs = toTimestampMs(child.updatedAt);
    const isTerminal = TERMINAL_SESSION_STATUS_SET.has(child.status);

    let endMs: number;
    if (childFinishedMs !== null) {
      endMs = Math.max(startMs, childFinishedMs);
    } else if (isTerminal) {
      endMs = Math.max(startMs, childUpdatedMs ?? startMs);
    } else {
      endMs = Math.max(startMs, fallbackNowEndMs);
    }
    const durationMs = Math.max(0, endMs - startMs);

    // 优先按 spawn_subagent 返回的 childSessionId 精确关联；否则回退到最近前置 spawn 调用
    let matchedSpawn = spawnToolSpans.find(
      (s) => s.childSessionId === child.id,
    );
    if (!matchedSpawn) {
      let bestDelta = Number.POSITIVE_INFINITY;
      for (const candidate of spawnToolSpans) {
        if (usedSpawnToolIds.has(candidate.spanId)) continue;
        const delta = Math.abs(startMs - candidate.startMs);
        if (delta <= 15_000 && delta < bestDelta) {
          bestDelta = delta;
          matchedSpawn = candidate;
        }
      }
    }
    if (matchedSpawn) {
      usedSpawnToolIds.add(matchedSpawn.spanId);
    }

    const cleanTitle = child.title
      ? sanitizePreview(child.title, 120) || null
      : null;
    const cleanSummary = child.summary
      ? sanitizePreview(child.summary, WATERFALL_TEXT_CLIP_CHARS) || null
      : null;
    const cleanError = child.errorMessage
      ? sanitizePreview(child.errorMessage, WATERFALL_TEXT_CLIP_CHARS) || null
      : null;

    rawSpans.push({
      id: spanId,
      parentSpanId: matchedSpawn?.spanId ?? null,
      kind: "subagent",
      label: cleanTitle ?? `subagent:${child.id.slice(0, 8)}`,
      status: mapSubagentStatus(child.status),
      rawStatus: child.status,
      stepSeq: matchedSpawn?.stepSeq ?? null,
      startMs,
      endMs,
      durationMs,
      costMicroUsd: null,
      activeIntervals: durationMs > 0 ? [[startMs, endMs]] : [],
      ttftSegmentMs: 0,
      generationSegmentMs: 0,
      llm: null,
      tool: null,
      approval: null,
      subagent: {
        childSessionId: child.id,
        kind: child.kind,
        title: cleanTitle,
        summary: cleanSummary,
        errorMessage: cleanError,
        totalSteps: toNonNegativeInt(child.totalSteps),
        totalToolCalls: toNonNegativeInt(child.totalToolCalls),
        totalTokensIn: toNonNegativeInt(child.totalTokensIn),
        totalTokensOut: toNonNegativeInt(child.totalTokensOut),
      },
    });
  }

  // ── 5. 确定统一时间轴边界 ─────────────────────────────────────────────────
  let minSpanStartMs = Number.POSITIVE_INFINITY;
  let maxSpanEndMs = Number.NEGATIVE_INFINITY;
  for (const s of rawSpans) {
    if (s.startMs < minSpanStartMs) minSpanStartMs = s.startMs;
    if (s.endMs > maxSpanEndMs) maxSpanEndMs = s.endMs;
  }

  const timelineStartMs =
    rawSpans.length > 0
      ? sessionStartCandidate !== null
        ? Math.min(sessionStartCandidate, minSpanStartMs)
        : minSpanStartMs
      : sessionStartCandidate;

  let timelineEndMs: number | null;
  if (timelineStartMs === null) {
    timelineEndMs = null;
  } else if (sessionFinishedMs !== null) {
    timelineEndMs = Math.max(
      timelineStartMs,
      sessionFinishedMs,
      rawSpans.length > 0 ? maxSpanEndMs : timelineStartMs,
    );
  } else if (isSessionActive) {
    timelineEndMs = Math.max(
      timelineStartMs,
      nowMs,
      rawSpans.length > 0 ? maxSpanEndMs : timelineStartMs,
    );
  } else if (rawSpans.length > 0) {
    timelineEndMs = Math.max(timelineStartMs, maxSpanEndMs);
  } else {
    timelineEndMs = null;
  }

  const totalDurationMs =
    timelineStartMs !== null && timelineEndMs !== null
      ? Math.max(0, timelineEndMs - timelineStartMs)
      : 0;

  // ── 6. 关键路径与头号瓶颈计算 ──────────────────────────────────────────────
  const { criticalIds, bottleneckSpanId } =
    computeCriticalPathAndBottleneck(rawSpans);

  // ── 7. 汇总各阶段耗时与墙钟间隙 overheadMs ────────────────────────────────
  let llmTtftMs = 0;
  let llmGenerationMs = 0;
  let toolExecMs = 0;
  let approvalWaitMs = 0;
  let subagentMs = 0;
  const allActiveIntervals: Array<readonly [number, number]> = [];

  for (const s of rawSpans) {
    for (const interval of s.activeIntervals) {
      allActiveIntervals.push(interval);
    }
    switch (s.kind) {
      case "llm":
        llmTtftMs += s.ttftSegmentMs;
        llmGenerationMs += s.generationSegmentMs;
        break;
      case "tool":
        toolExecMs += s.durationMs;
        break;
      case "approval":
        approvalWaitMs += s.durationMs;
        break;
      case "subagent":
        subagentMs += s.durationMs;
        break;
    }
  }

  const coveredWallClockMs =
    timelineStartMs !== null && timelineEndMs !== null
      ? mergeCoveredIntervalsMs(
          allActiveIntervals,
          timelineStartMs,
          timelineEndMs,
        )
      : 0;
  const overheadMs = Math.max(0, totalDurationMs - coveredWallClockMs);

  const breakdownMs: TraceWaterfallBreakdownDto = {
    llmTtftMs,
    llmGenerationMs,
    toolExecMs,
    approvalWaitMs,
    subagentMs,
    overheadMs,
  };

  // ── 8. 计算缩进层级、排序与输出 DTO ────────────────────────────────────────
  const parentById = new Map<string, string | null>();
  for (const s of rawSpans) {
    parentById.set(s.id, s.parentSpanId);
  }

  rawSpans.sort(
    (a, b) =>
      a.startMs - b.startMs ||
      KIND_SORT_ORDER[a.kind] - KIND_SORT_ORDER[b.kind] ||
      b.durationMs - a.durationMs ||
      a.id.localeCompare(b.id),
  );

  const originMs = timelineStartMs ?? 0;
  const spans: TraceWaterfallSpanDto[] = rawSpans.map((s) => {
    const offsetMs = Math.max(0, s.startMs - originMs);
    const durationShare =
      totalDurationMs > 0
        ? roundTo(Math.min(1, s.durationMs / totalDurationMs), 4)
        : 0;
    const isCriticalPath = criticalIds.has(s.id);
    const isBottleneck = bottleneckSpanId === s.id;
    const depth = resolveDepth(s.id, parentById);

    const segments: TraceWaterfallSegmentDto[] = [];
    if (s.kind === "llm") {
      if (s.ttftSegmentMs > 0) {
        segments.push({
          kind: "llm_ttft",
          offsetMs,
          durationMs: s.ttftSegmentMs,
        });
      }
      if (s.generationSegmentMs > 0) {
        segments.push({
          kind: "llm_generation",
          offsetMs: offsetMs + s.ttftSegmentMs,
          durationMs: s.generationSegmentMs,
        });
      }
    }

    let llmDetail = s.llm;
    if (llmDetail) {
      const isSlowOrFailed =
        s.status !== "ok" ||
        isBottleneck ||
        s.durationMs >= WATERFALL_SLOW_LLM_MS ||
        (llmDetail.ttftMs !== null &&
          llmDetail.ttftMs >= WATERFALL_SLOW_TTFT_MS) ||
        durationShare >= WATERFALL_SLOW_SHARE_THRESHOLD;
      llmDetail = { ...llmDetail, isSlowOrFailed };
    }

    return {
      id: s.id,
      parentSpanId:
        s.parentSpanId && parentById.has(s.parentSpanId)
          ? s.parentSpanId
          : null,
      kind: s.kind,
      label: s.label,
      status: s.status,
      rawStatus: s.rawStatus,
      depth,
      stepSeq: s.stepSeq,
      startedAt: new Date(s.startMs).toISOString(),
      finishedAt: new Date(s.endMs).toISOString(),
      offsetMs,
      durationMs: s.durationMs,
      durationShare,
      isCriticalPath,
      isBottleneck,
      costMicroUsd: s.costMicroUsd,
      segments,
      llm: llmDetail,
      tool: s.tool,
      approval: s.approval,
      subagent: s.subagent,
    };
  });

  return {
    sessionId: session.id,
    sessionKind: session.kind,
    sessionStatus: session.status,
    startedAt:
      timelineStartMs !== null ? new Date(timelineStartMs).toISOString() : null,
    finishedAt:
      timelineEndMs !== null ? new Date(timelineEndMs).toISOString() : null,
    totalDurationMs,
    breakdownMs,
    totalCostMicroUsd: llmTrace.summary.totalCostMicroUsd,
    pricedCallCount: llmTrace.summary.pricedCallCount,
    unpricedCallCount: llmTrace.summary.unpricedCallCount,
    bottleneckSpanId,
    spans,
  };
}
