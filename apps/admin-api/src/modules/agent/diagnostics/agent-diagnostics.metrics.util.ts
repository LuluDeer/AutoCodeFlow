import type { Logger } from "@nestjs/common";
import type { DataSource } from "typeorm";

import type { MultimodalMessage, ToolCall } from "../../ai/ai.service";
import {
  computeCallCostMicroUsd,
  createPriceBook,
  loadModelPriceRows,
  lookupModelPrice,
  mergeConfigPrices,
  MODEL_PRICES_CONFIG_KEYS,
  type PriceBook,
} from "../../cost-attribution/cost-attribution.pricing";
import type { AgentSession } from "../entities/agent-session.entity";
import type { AgentStep } from "../entities/agent-step.entity";
import type { AgentToolCall } from "../entities/agent-tool-call.entity";
import { buildInitialUserMessage } from "../runtime/agent-prompt-registry";
import { resolveSystemContent } from "../runtime/agent-runtime-realtime.collaborator";
import { sanitizeString, sanitizeValue } from "../tools/agent-sanitize.util";
import type {
  ReplayDiffHunkDto,
  ReplayMessagePreviewDto,
  ReplayPromptPreviewDto,
  ReplayTextDiffSummaryDto,
  TraceStepSummaryDto,
} from "./dto/agent-diagnostics.dto";

const STEP_PREVIEW_MAX_CHARS = 240;
const MESSAGE_PREVIEW_MAX_CHARS = 2000;
const DIFF_HUNK_MAX_COUNT = 20;
const DIFF_LINE_MAX_CHARS = 240;
const LCS_MAX_MATRIX_LINES = 200;
const TOOL_ARGS_PREVIEW_MAX_CHARS = 320;
const TOOL_OUTPUT_REPLAY_MAX_CHARS = 4000;

/** 保留指定小数位（非有限值回落 0）。 */
export function roundTo(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** 将 DB 返回的 bigint/int/string 归一化为非负整数。 */
export function toNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : fallback;
  }
  if (typeof value === "bigint") {
    return value >= 0n ? Number(value) : fallback;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return fallback;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0
      ? Math.trunc(parsed)
      : fallback;
  }
  return fallback;
}

/** 将可空整数列归一化为 `number | null`（非法/负值一律收敛为 null）。 */
export function toNullableNonNegativeInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
  }
  if (typeof value === "bigint") {
    return value >= 0n ? Number(value) : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : null;
  }
  return null;
}

/**
 * 计算单次调用输出速率（Tokens Per Second）。
 *
 * 严格按 `tokensOut / (generationDurationMs / 1000)` 计算；
 * 当 `generationDurationMs` 缺失或 `<= 0` 时返回 `null`，绝不退化为总延迟 `latencyMs`。
 */
export function computeOutputTps(
  tokensOut: number,
  generationDurationMs: number | null | undefined,
): number | null {
  if (
    typeof generationDurationMs !== "number" ||
    !Number.isFinite(generationDurationMs) ||
    generationDurationMs <= 0
  ) {
    return null;
  }
  if (!Number.isFinite(tokensOut) || tokensOut < 0) return null;
  return roundTo(tokensOut / (generationDurationMs / 1000), 2);
}

/**
 * 计算 Prompt Cache 命中率（`cachedTokens / tokensIn`，收敛到 `[0, 1]`）。
 * `tokensIn <= 0` 时返回 `null`，避免除以零或把空输入误算为 0% 命中。
 */
export function computeCacheHitRate(
  cachedTokens: number,
  tokensIn: number,
): number | null {
  if (!Number.isFinite(tokensIn) || tokensIn <= 0) return null;
  if (!Number.isFinite(cachedTokens) || cachedTokens <= 0) return 0;
  const ratio = Math.min(1, Math.max(0, cachedTokens / tokensIn));
  return roundTo(ratio, 4);
}

/** 安全截断并脱敏文本。 */
export function sanitizePreview(
  raw: string | null | undefined,
  maxChars: number,
): string {
  if (!raw) return "";
  const clean = sanitizeString(raw);
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars)}…`;
}

/** 将 `AgentStep` 投影为只读摘要 DTO。 */
export function toTraceStepSummary(step: AgentStep): TraceStepSummaryDto {
  const toolCalls = Array.isArray(step.toolCallsJson) ? step.toolCallsJson : [];
  const rawPreview = step.summary
    ? `[阶段小结] ${step.summary}`
    : (step.content ?? "");
  return {
    seq: step.seq,
    role: step.role,
    provider: step.provider ?? null,
    model: step.model ?? null,
    tokensIn: toNonNegativeInt(step.tokensIn),
    tokensOut: toNonNegativeInt(step.tokensOut),
    latencyMs: toNonNegativeInt(step.latencyMs),
    costMicroUsd: toNullableNonNegativeInt(step.costMicroUsd),
    promptVersion: step.promptVersion ?? null,
    toolCallCount: toolCalls.length,
    hasSummary: Boolean(step.summary),
    contentPreview: sanitizePreview(rawPreview, STEP_PREVIEW_MAX_CHARS),
    createdAt:
      step.createdAt instanceof Date
        ? step.createdAt.toISOString()
        : new Date(step.createdAt).toISOString(),
  };
}

/** 提取 `AgentStep.toolCallsJson` 中的工具名称列表（只读）。 */
export function extractStepToolCallNames(step: AgentStep): string[] {
  if (!Array.isArray(step.toolCallsJson)) return [];
  const names: string[] = [];
  for (const item of step.toolCallsJson) {
    if (!item || typeof item !== "object") continue;
    const fn = (item as { function?: { name?: unknown } }).function;
    if (typeof fn?.name === "string" && fn.name.trim()) {
      names.push(fn.name.trim());
    }
  }
  return names;
}

/**
 * 读取只读价目表快照（复用 `cost-attribution.pricing` 口径）。
 * 表缺失或查询异常一律 fail-open 返回空表，绝不打断诊断读面。
 */
export async function loadDiagnosticsPriceBook(
  dataSource: DataSource | null | undefined,
  logger?: Logger,
): Promise<PriceBook> {
  const book = createPriceBook();
  if (!dataSource || typeof dataSource.query !== "function") return book;

  try {
    const priceRows = (await dataSource.query(
      'SELECT "provider", "model", "inputMicroUsdPer1k", "outputMicroUsdPer1k", "effectiveFrom" ' +
        'FROM "model_prices" ORDER BY "effectiveFrom" DESC',
    )) as unknown[];
    if (Array.isArray(priceRows)) {
      loadModelPriceRows(priceRows, book);
    }
  } catch (err: unknown) {
    logger?.debug(
      `diagnostics price lookup (model_prices) degraded to empty: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  try {
    const configRows = (await dataSource.query(
      'SELECT "key", "value" FROM "system_configs" WHERE "key" = ANY($1)',
      [[...MODEL_PRICES_CONFIG_KEYS]],
    )) as Array<{ key?: unknown; value?: unknown }>;
    if (Array.isArray(configRows)) {
      mergeConfigPrices(book, configRows);
    }
  } catch (err: unknown) {
    logger?.debug(
      `diagnostics price lookup (system_configs) degraded to empty: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  return book;
}

/** 按点时单价计算单次调用估算费用（微美元整数；查无单价返回 null）。 */
export function estimateCostMicroUsdFromBook(
  book: PriceBook,
  providerId: string | null | undefined,
  model: string | null | undefined,
  tokensIn: number,
  tokensOut: number,
  at?: Date | string | number | null,
): number | null {
  const cleanModel = (model ?? "").trim();
  if (!cleanModel) return null;
  const cleanProvider = (providerId ?? "").trim();
  const modelRef = cleanProvider
    ? `${cleanProvider}/${cleanModel}`
    : cleanModel;
  const price = lookupModelPrice(book, modelRef, at);
  const cost = computeCallCostMicroUsd(tokensIn, tokensOut, price);
  return cost === null ? null : Number(cost);
}

/** 格式化历史工具调用为纯文本注记（确保 `tools: []` 下跨 Provider 100% 兼容）。 */
function formatHistoricalToolCallsNote(rawCalls: unknown[] | null): string {
  if (!Array.isArray(rawCalls) || rawCalls.length === 0) return "";
  const lines: string[] = [];
  for (const item of rawCalls) {
    if (!item || typeof item !== "object") continue;
    const call = item as Partial<ToolCall>;
    const name =
      typeof call.function?.name === "string" && call.function.name.trim()
        ? call.function.name.trim()
        : "unknown_tool";
    const rawArgs =
      typeof call.function?.arguments === "string"
        ? call.function.arguments
        : "";
    const argsPreview = sanitizePreview(rawArgs, TOOL_ARGS_PREVIEW_MAX_CHARS);
    lines.push(`- ${name}(${argsPreview || "{}"})`);
  }
  if (lines.length === 0) return "";
  return `[历史工具调用记录（回放已禁用工具执行）]\n${lines.join("\n")}`;
}

/** 格式化历史工具台账记录为脱敏文本（只读，不改动 DB）。 */
function formatToolLedgerFallback(row: AgentToolCall | undefined): string {
  if (!row) return "【历史工具结果未记录】";
  if (row.status === "ok") {
    const safeResult = sanitizeValue(row.resultJson, 0, {
      preserveDigests: true,
    });
    const text =
      typeof safeResult === "string"
        ? safeResult
        : JSON.stringify(safeResult ?? {});
    return sanitizePreview(text, TOOL_OUTPUT_REPLAY_MAX_CHARS);
  }
  const errText = row.errorMessage
    ? `：${sanitizeString(row.errorMessage)}`
    : "";
  return `【历史工具调用状态：${row.status}${errText}】`;
}

export interface ReconstructedDryRunContext {
  messages: MultimodalMessage[];
  preview: ReplayPromptPreviewDto;
  originalAssistantStep: AgentStep | null;
}

/**
 * 从历史 `agent_steps` + `agent_tool_calls` 纯内存重建截至 `upToStepSeq` 的脱敏消息数组。
 *
 * 语义：
 *  - 若 `upToStepSeq` 指向 `assistant` 步：取 `seq < upToStepSeq` 的步骤作为输入上下文，
 *    并以该 `assistant` 步作为原始对比基准（重放「模型在这一步原本会怎么答」）；
 *  - 若 `upToStepSeq` 指向 `user` / `tool` / `system` 步：取 `seq <= upToStepSeq` 的步骤
 *    作为输入上下文，并查找紧随其后的首个 `assistant` 步作为原始对比基准。
 *
 * 兼容性：
 *  - 因为 What-If 回放强制 `tools: []`，历史中的 `tool_calls` 与 `role="tool"` 输出会
 *    转为脱敏纯文本注记，避免 OpenAI 兼容端点因未传 `tools` 而拒绝 `role="tool"` 消息。
 */
export function reconstructDryRunMessages(
  session: AgentSession,
  steps: readonly AgentStep[],
  toolCalls: readonly AgentToolCall[],
  upToStepSeq: number,
  overrideSystemPrompt?: string,
): ReconstructedDryRunContext {
  const sorted = [...steps].sort((a, b) => a.seq - b.seq);
  const targetStep = sorted.find((s) => s.seq === upToStepSeq);

  let contextSteps: AgentStep[];
  let originalAssistantStep: AgentStep | null;

  if (targetStep && targetStep.role === "assistant") {
    contextSteps = sorted.filter((s) => s.seq < targetStep.seq);
    originalAssistantStep = targetStep;
  } else {
    contextSteps = sorted.filter((s) => s.seq <= upToStepSeq);
    originalAssistantStep =
      sorted.find((s) => s.seq > upToStepSeq && s.role === "assistant") ?? null;
  }

  const trimmedOverride = (overrideSystemPrompt ?? "").trim();
  const systemPromptSource = trimmedOverride ? "override" : "session_default";
  const rawSystemContent = trimmedOverride
    ? trimmedOverride
    : resolveSystemContent(session);
  const safeSystemContent = sanitizeString(rawSystemContent);

  const messages: MultimodalMessage[] = [
    { role: "system", content: safeSystemContent },
  ];
  const previewMessages: ReplayMessagePreviewDto[] = [
    {
      role: "system",
      content: sanitizePreview(safeSystemContent, MESSAGE_PREVIEW_MAX_CHARS),
      charCount: safeSystemContent.length,
      sourceStepSeq: null,
    },
  ];

  const answeredCallIds = new Set(
    contextSteps
      .filter((s) => s.role === "tool" && s.toolCallId)
      .map((s) => s.toolCallId as string),
  );
  const ledgerByCallId = new Map<string, AgentToolCall>();
  for (const tc of toolCalls) {
    if (tc.toolCallId) ledgerByCallId.set(tc.toolCallId, tc);
  }
  const consumedLedgerIds = new Set<string>();

  const pushMessage = (
    role: "system" | "user" | "assistant" | "tool",
    content: string,
    sourceStepSeq: number | null,
  ) => {
    const clean = sanitizeString(content);
    messages.push({ role, content: clean });
    previewMessages.push({
      role,
      content: sanitizePreview(clean, MESSAGE_PREVIEW_MAX_CHARS),
      charCount: clean.length,
      sourceStepSeq,
    });
  };

  let hasNonSystemMessage = false;

  for (const step of contextSteps) {
    if (step.summary && step.role !== "system") {
      const foldedRole = step.role === "assistant" ? "assistant" : "user";
      pushMessage(foldedRole, `[阶段小结] ${step.summary}`, step.seq);
      hasNonSystemMessage = true;
      continue;
    }

    if (step.role === "system") {
      if (step.content && step.content.trim()) {
        pushMessage("system", step.content, step.seq);
      }
      continue;
    }

    if (step.role === "user") {
      pushMessage("user", step.content ?? "", step.seq);
      hasNonSystemMessage = true;
      continue;
    }

    if (step.role === "tool") {
      const label = step.toolCallId
        ? `[历史工具输出 ${step.toolCallId}]`
        : "[历史工具输出]";
      const body = sanitizePreview(
        step.content ?? "",
        TOOL_OUTPUT_REPLAY_MAX_CHARS,
      );
      pushMessage("user", `${label}\n${body}`, step.seq);
      hasNonSystemMessage = true;
      continue;
    }

    if (step.role === "assistant") {
      const textPart = (step.content ?? "").trim();
      const callsNote = formatHistoricalToolCallsNote(step.toolCallsJson);
      const combined = [textPart, callsNote].filter(Boolean).join("\n\n");
      pushMessage("assistant", combined || "（空回复）", step.seq);
      hasNonSystemMessage = true;

      // 补齐历史中缺失 tool 步的工具结果注记（纯只读回放）
      const calls = Array.isArray(step.toolCallsJson)
        ? (step.toolCallsJson as ToolCall[])
        : [];
      for (const call of calls) {
        if (!call?.id || answeredCallIds.has(call.id)) continue;
        let row = ledgerByCallId.get(call.id);
        if (row) {
          consumedLedgerIds.add(row.id);
        } else {
          const toolName = call.function?.name ?? "";
          row = toolCalls.find(
            (r) =>
              r.stepId === step.id &&
              r.toolName === toolName &&
              !consumedLedgerIds.has(r.id),
          );
          if (row) consumedLedgerIds.add(row.id);
        }
        const toolName = call.function?.name ?? row?.toolName ?? "tool";
        pushMessage(
          "user",
          `[历史工具输出 ${toolName}/${call.id}]\n${formatToolLedgerFallback(row)}`,
          step.seq,
        );
        answeredCallIds.add(call.id);
      }
    }
  }

  if (!hasNonSystemMessage) {
    const initialUser = sanitizeString(buildInitialUserMessage(session));
    pushMessage("user", initialUser, null);
  }

  const totalChars = previewMessages.reduce((acc, m) => acc + m.charCount, 0);

  return {
    messages,
    preview: {
      systemPromptSource,
      contextStepSeqs: contextSteps.map((s) => s.seq),
      messageCount: previewMessages.length,
      totalChars,
      messages: previewMessages,
    },
    originalAssistantStep,
  };
}

function splitLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, "\n").split("\n");
}

/**
 * 计算原始回复与 What-If 候选回复之间的结构化文本差异摘要。
 *
 * 行数 <= 200 时使用精确 LCS 逐行比对；超出上限时退化为有界频次比对，
 * 避免超长回复占用 O(N*M) 内存。所有输出片段均经过脱敏与长度截断。
 */
export function computeTextDiffSummary(
  originalText: string,
  candidateText: string,
): ReplayTextDiffSummaryDto {
  const safeOrig = sanitizeString(originalText ?? "");
  const safeCand = sanitizeString(candidateText ?? "");
  const identical = safeOrig === safeCand;
  const origLines = splitLines(safeOrig);
  const candLines = splitLines(safeCand);

  const originalChars = safeOrig.length;
  const candidateChars = safeCand.length;
  const charDelta = candidateChars - originalChars;

  if (identical) {
    return {
      identical: true,
      originalChars,
      candidateChars,
      charDelta: 0,
      originalLines: origLines.length,
      candidateLines: candLines.length,
      addedLines: 0,
      removedLines: 0,
      unchangedLines: origLines.length,
      similarityRatio: 1,
      summary: "与原始历史回复完全一致",
      hunks: [],
    };
  }

  let addedLines = 0;
  let removedLines = 0;
  let unchangedLines = 0;
  const hunks: ReplayDiffHunkDto[] = [];

  const pushHunk = (type: "added" | "removed", line: string) => {
    if (hunks.length >= DIFF_HUNK_MAX_COUNT) return;
    hunks.push({
      type,
      text: sanitizePreview(line, DIFF_LINE_MAX_CHARS),
    });
  };

  if (
    origLines.length <= LCS_MAX_MATRIX_LINES &&
    candLines.length <= LCS_MAX_MATRIX_LINES
  ) {
    const n = origLines.length;
    const m = candLines.length;
    const dp: Uint16Array[] = Array.from(
      { length: n + 1 },
      () => new Uint16Array(m + 1),
    );
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        if (origLines[i] === candLines[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (origLines[i] === candLines[j]) {
        unchangedLines++;
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        removedLines++;
        pushHunk("removed", origLines[i]);
        i++;
      } else {
        addedLines++;
        pushHunk("added", candLines[j]);
        j++;
      }
    }
    while (i < n) {
      removedLines++;
      pushHunk("removed", origLines[i]);
      i++;
    }
    while (j < m) {
      addedLines++;
      pushHunk("added", candLines[j]);
      j++;
    }
  } else {
    // 有界回退：按行频次估算增删，保证时间与空间复杂度 O(N + M)
    const origCounts = new Map<string, number>();
    for (const line of origLines) {
      origCounts.set(line, (origCounts.get(line) ?? 0) + 1);
    }
    const candCounts = new Map<string, number>();
    for (const line of candLines) {
      candCounts.set(line, (candCounts.get(line) ?? 0) + 1);
    }
    for (const line of origLines) {
      const c = candCounts.get(line) ?? 0;
      if (c > 0) {
        unchangedLines++;
        candCounts.set(line, c - 1);
      } else {
        removedLines++;
        pushHunk("removed", line);
      }
    }
    for (const line of candLines) {
      const o = origCounts.get(line) ?? 0;
      if (o > 0) {
        origCounts.set(line, o - 1);
      } else {
        addedLines++;
        pushHunk("added", line);
      }
    }
  }

  const totalLinePool = unchangedLines + addedLines + removedLines;
  const similarityRatio =
    totalLinePool > 0 ? roundTo(unchangedLines / totalLinePool, 4) : 1;
  const deltaSign = charDelta >= 0 ? `+${charDelta}` : String(charDelta);
  const summary =
    `正文变更：+${addedLines} 行 / -${removedLines} 行，` +
    `字数变化 ${deltaSign}，相似度 ${roundTo(similarityRatio * 100, 1)}%`;

  return {
    identical: false,
    originalChars,
    candidateChars,
    charDelta,
    originalLines: origLines.length,
    candidateLines: candLines.length,
    addedLines,
    removedLines,
    unchangedLines,
    similarityRatio,
    summary,
    hunks,
  };
}
