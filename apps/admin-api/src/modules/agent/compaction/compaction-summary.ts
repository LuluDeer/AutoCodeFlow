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
