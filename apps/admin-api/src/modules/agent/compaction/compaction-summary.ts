/**
 * W19-compaction：无 summaryText 时的确定性 fallback 摘要。
 *
 * 只做「原文摘录」——不推断、不补写、不编造事实（与 agent-context.ts 的
 * buildDigest 同一纪律）。同输入必同输出，便于单测与审计复算。
 */

import type { CompactionPlannerStep } from "./compaction-planner";

export const FALLBACK_SUMMARY_MAX_CHARS = 4_000;
const FALLBACK_SUMMARY_LINE_MAX_CHARS = 200;

function clip(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, max)}…`;
}

function callNamesOf(step: CompactionPlannerStep): string[] {
  if (!Array.isArray(step.toolCallsJson)) return [];
  const names: string[] = [];
  for (const raw of step.toolCallsJson) {
    if (raw === null || typeof raw !== "object") continue;
    const fn = (raw as { function?: unknown }).function;
    if (fn === null || typeof fn !== "object") continue;
    const name = (fn as { name?: unknown }).name;
    if (typeof name === "string" && name.length > 0) names.push(name);
  }
  return names;
}

/**
 * 把 shadowedSeqs 对应的步骤转成有界的确定性原文摘录。
 *
 * @param steps 会话的 agent_steps（按 seq 读；函数内自行按 seq 建索引）
 * @param shadowedSeqs 被 shadow 的 seq 列表
 * @param maxChars 摘要字符上限（默认 4000）
 */
export function buildFallbackCompactionSummary(
  steps: readonly CompactionPlannerStep[],
  shadowedSeqs: readonly number[],
  maxChars: number = FALLBACK_SUMMARY_MAX_CHARS,
): string {
  const bySeq = new Map<number, CompactionPlannerStep>();
  for (const step of steps) bySeq.set(step.seq, step);
  const seqs = [...new Set(shadowedSeqs)].sort((a, b) => a - b);

  const head = `【上下文压缩摘要（确定性）】已压缩 ${seqs.length} 条历史步骤（seq ${seqs[0] ?? "-"}–${seqs[seqs.length - 1] ?? "-"}）。以下为原文摘录，未作推断：`;
  const lines = [head];
  for (const seq of seqs) {
    const step = bySeq.get(seq);
    if (!step) continue;
    const names = callNamesOf(step);
    const callText =
      names.length > 0 ? ` [tool_call: ${names.join("、")}]` : "";
    const text = clip(step.content ?? "", FALLBACK_SUMMARY_LINE_MAX_CHARS);
    lines.push(
      `· seq ${seq} ${step.role}${callText}${text ? `: ${text}` : ""}`,
    );
  }
  const full = lines.join("\n");
  if (full.length <= maxChars) return full;
  if (maxChars <= 1) return full.slice(0, Math.max(0, maxChars));
  return `${full.slice(0, maxChars - 1)}…`;
}

/** 结构化 LLM 摘要的输出字符硬上限（避免摘要自身膨胀挤占上下文窗口）。 */
export const LLM_SUMMARY_MAX_CHARS = 6_000;
/** 结构化 LLM 摘要的默认 maxTokens 预算（快速模型输出上限）。 */
export const LLM_SUMMARY_MAX_TOKENS = 1_500;
/** 送入摘要模型的历史转录字符上限（防摘要请求自身越窗）。 */
export const LLM_COMPACTION_INPUT_MAX_CHARS = 32_000;
const LLM_STEP_CONTENT_MAX_CHARS = 1_200;
const LLM_TOOL_ARGS_MAX_CHARS = 240;

/** 注入回消息前缀时的稳定标记（最大化后续轮次 KV Cache 命中率）。 */
export const COMPACTION_SUMMARY_PREFIX_TAG = "[上下文压缩摘要]";

/**
 * 结构化上下文压缩的系统提示词（固定 6 节：目标 / 已验证事实 / 已产生副作用 /
 * 失败路径 / 未完成清单 / 关键路径或 ID）。
 */
export const COMPACTION_SUMMARY_SYSTEM_PROMPT = [
  "你是 AutoCodeFlow 会话上下文压缩器。你的职责是将早期对话与工具调用历史浓缩为高保真的结构化摘要，供后续推理无缝衔接。",
  "",
  "硬性纪律：",
  "1. 只总结输入历史中明确出现过的事实、观察结果与调用记录，严禁编造、补写或推测未发生的操作与结论；",
  "2. 原样保留关键路径、文件名、任务/执行/审批/会话 ID、错误码以及 `[SPILL:<id>]` 溢写定位符；",
  "3. 明确区分「已产生副作用（已完成写操作，切勿重复执行）」与「未完成清单（待继续事项）」；",
  "4. 若某分节没有信息，请简写「无」，不要留空或删节；直接输出 Markdown 分节，不要外包多余寒暄。",
  "",
  "请严格按以下 6 个分节输出：",
  "## 目标",
  "## 已验证事实",
  "## 已产生副作用",
  "## 失败路径",
  "## 未完成清单",
  "## 关键路径或 ID",
].join("\n");

function clipHeadTail(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  if (maxChars < 32) return `${trimmed.slice(0, Math.max(0, maxChars - 1))}…`;
  const omitted = trimmed.length - maxChars;
  const marker = `\n…[省略 ${omitted} 字符]…\n`;
  const budget = maxChars - marker.length;
  if (budget < 16) return `${trimmed.slice(0, maxChars - 1)}…`;
  const head = Math.ceil(budget * 0.65);
  const tail = budget - head;
  return `${trimmed.slice(0, head)}${marker}${trimmed.slice(-tail)}`;
}

function formatStepToolCalls(step: CompactionPlannerStep): string {
  if (!Array.isArray(step.toolCallsJson) || step.toolCallsJson.length === 0) {
    return "";
  }
  const parts: string[] = [];
  for (const raw of step.toolCallsJson) {
    if (raw === null || typeof raw !== "object") continue;
    const rec = raw as {
      id?: unknown;
      function?: { name?: unknown; arguments?: unknown } | null;
    };
    const name =
      typeof rec.function?.name === "string" ? rec.function.name.trim() : "";
    if (!name) continue;
    const callId = typeof rec.id === "string" && rec.id ? `#${rec.id}` : "";
    const argsRaw =
      typeof rec.function?.arguments === "string"
        ? clip(rec.function.arguments, LLM_TOOL_ARGS_MAX_CHARS)
        : "";
    parts.push(argsRaw ? `${name}${callId}(${argsRaw})` : `${name}${callId}()`);
  }
  return parts.length > 0 ? ` [tool_calls: ${parts.join("; ")}]` : "";
}

export interface BuildLlmCompactionPromptOptions {
  /** 可选：上一条已提交压缩锚点的摘要文本（增量合并时避免重读远古步骤）。 */
  priorSummary?: string | null;
  /** 转录文本总字符上限（默认 32_000）。 */
  maxInputChars?: number;
}

/**
 * 把待压缩步骤构造成有界的结构化摘要输入提示词。
 */
export function buildLlmCompactionPrompt(
  steps: readonly CompactionPlannerStep[],
  shadowedSeqs: readonly number[],
  options: BuildLlmCompactionPromptOptions = {},
): string {
  const maxInputChars =
    typeof options.maxInputChars === "number" &&
    Number.isFinite(options.maxInputChars) &&
    options.maxInputChars > 0
      ? Math.floor(options.maxInputChars)
      : LLM_COMPACTION_INPUT_MAX_CHARS;

  const bySeq = new Map<number, CompactionPlannerStep>();
  for (const step of steps) bySeq.set(step.seq, step);
  const seqs = [...new Set(shadowedSeqs)].sort((a, b) => a - b);

  const sections: string[] = [];
  const prior =
    typeof options.priorSummary === "string" ? options.priorSummary.trim() : "";
  if (prior) {
    sections.push(
      `【既有前序压缩摘要（请与下方新增步骤合并更新，保留仍有效的事实、副作用与 ID）】\n${clipHeadTail(prior, Math.floor(maxInputChars * 0.35))}`,
    );
  }

  const header = `【待压缩历史步骤（共 ${seqs.length} 条，seq ${seqs[0] ?? "-"}–${seqs[seqs.length - 1] ?? "-"}）】`;
  const stepLines: string[] = [];
  for (const seq of seqs) {
    const step = bySeq.get(seq);
    if (!step) continue;
    const calls = formatStepToolCalls(step);
    const toolId =
      step.role === "tool" && step.toolCallId
        ? ` [tool_call_id=${step.toolCallId}]`
        : "";
    const bodySource = step.summary
      ? `[已有摘要] ${step.summary}`
      : (step.content ?? "");
    const body = clipHeadTail(bodySource, LLM_STEP_CONTENT_MAX_CHARS);
    stepLines.push(
      `[seq=${seq} role=${step.role}${toolId}${calls}]${body ? `\n${body}` : ""}`,
    );
  }

  sections.push(`${header}\n${stepLines.join("\n\n")}`);
  const combined = sections.join("\n\n");
  if (combined.length <= maxInputChars) return combined;
  return clipHeadTail(combined, maxInputChars);
}

/** 清理 LLM 摘要文本（去首尾空白与外层 markdown 代码围栏，并按上限截断）。 */
export function normalizeLlmCompactionSummary(
  raw: string,
  maxChars: number = LLM_SUMMARY_MAX_CHARS,
): string {
  if (typeof raw !== "string") return "";
  let text = raw.trim();
  const fenced = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i.exec(text);
  if (fenced) {
    text = fenced[1].trim();
  }
  if (!text) return "";
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return text.slice(0, Math.max(0, maxChars));
  return `${text.slice(0, maxChars - 1)}…`;
}

/**
 * 渲染注入到 `rebuildMessages` 的稳定单条压缩摘要前缀。
 *
 * 确定性纯函数：只依赖已提交锚点的 `startSeq` / `endSeq` / `summaryText`，
 * 不含时间戳或随机字段，确保后续轮次前缀逐字节一致以最大化 KV Cache 命中率。
 */
export function formatCompactionSummaryPrefix(compaction: {
  startSeq: number;
  endSeq: number;
  summaryText: string;
}): string {
  const body = (compaction.summaryText ?? "").trim();
  return (
    `${COMPACTION_SUMMARY_PREFIX_TAG} 以下为本会话早期步骤（seq ${compaction.startSeq}–${compaction.endSeq}）的持久化压缩摘要；` +
    `已发生的工具调用与副作用请以摘要为准，切勿重复执行已完成写操作：\n\n${body}`
  );
}
