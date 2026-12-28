/**
 * W4-6：分级上下文修剪器（纯函数、无 DB / 状态依赖）。
 *
 * ## 与既有 `planContextWindow`（agent-context.ts）的分工
 * `planContextWindow` 按**估算 token** 把早期整组消息折叠成一条确定性摘要；
 * 本修剪器按**字符预算**做分级收缩，硬保证 OpenAI 兼容协议的配对完整性：
 *   · 受保护消息（system / 显式置顶 / 最近 K 轮用户消息）绝不删除；
 *   · 超预算时按「最老的非保护工具结果 → 非保护助手长文本 → 超窗的最老普通对话轮」
 *     分级收缩；工具结果只收缩成有界摘要（保留首尾与错误信号），不直接抹除；
 *   · 修剪后每个 `role:"tool"` 的 `tool_call_id` 都能在保留的 assistant `tool_calls`
 *     里找到对应项；被整体裁掉的 assistant，其 tool 应答同步裁掉，不留孤儿。
 *
 * ## 纪律
 * 只生成给模型用的上下文副本，**绝不回写持久化消息**；同输入必同输出（可重入）。
 */

import type { MultimodalMessage } from "../../ai/ai.service";
import { readContextGuardConfig } from "./config";

/** 与仓内 `MultimodalMessage` 兼容的消息形状；`pinned` 为可选置顶扩展标记。 */
export type ContextGuardMessage = MultimodalMessage & {
  /** 显式置顶事实消息（调用方标注；修剪全程保护）。 */
  pinned?: boolean;
};

/** 修剪预算参数。 */
export interface PruneContextOptions {
  /** 输出总字符预算；受保护内容本身已超预算时返回 `protectedOverflow: true`。 */
  maxChars: number;
  /** 最近 K 轮用户消息绝不删除。 */
  keepLastUserTurns?: number;
  /** 最近 N 轮的工具结果优先保留（分级收缩时先压更老的）。 */
  keepToolResultsLastTurns?: number;
  /** 工具结果被压成摘要后，单段保留内容的目标字符下限。 */
  minToolResultChars?: number;
}

/** 修剪结果（账本口径，便于日志与断言）。 */
export interface PruneContextResult {
  messages: ContextGuardMessage[];
  /** 被整体裁掉的消息条数。 */
  droppedCount: number;
  /** 被收缩成摘要的工具结果条数。 */
  compressedCount: number;
  /** 修剪前总字符数。 */
  beforeChars: number;
  /** 修剪后总字符数。 */
  afterChars: number;
  /** 受保护内容本身已超预算（未破坏受保护消息）。 */
  protectedOverflow: boolean;
}

/** 工具结果摘要里保留的头/尾长度。 */
const SUMMARY_HEAD_CHARS = 80;
const SUMMARY_TAIL_CHARS = 80;
/** 错误信号行在摘要里的长度上限。 */
const ERROR_LINE_CHARS = 80;

/** 错误信号行：失败 / 异常 / 拒绝类措辞，摘要里必须保留。 */
const ERROR_LINE_RE =
  /(?:调用失败|执行失败|错误|异常|报错|超时|拒绝|未授权|denied|error|exception|failed|traceback|status\s*[:=]\s*(?:4|5)\d\d)/i;

function messageText(content: ContextGuardMessage["content"]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part?.type === "text" ? (part.text ?? "") : ""))
    .filter((s) => s.length > 0)
    .join(" ");
}

function messageChars(message: ContextGuardMessage): number {
  let total = messageText(message.content).length;
  if (Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      total += (call?.function?.name ?? "").length;
      total += (call?.function?.arguments ?? "").length;
    }
  }
  return total;
}

/** 把消息按「assistant + 紧随的全部 tool 应答」切成不可拆分的组。 */
function groupMessages(
  messages: readonly ContextGuardMessage[],
): ContextGuardMessage[][] {
  const groups: ContextGuardMessage[][] = [];
  let i = 0;
  while (i < messages.length) {
    const msg = messages[i];
    const hasCalls =
      msg.role === "assistant" &&
      Array.isArray(msg.tool_calls) &&
      msg.tool_calls.length > 0;
    if (hasCalls) {
      const group: ContextGuardMessage[] = [msg];
      let j = i + 1;
      while (j < messages.length && messages[j].role === "tool") {
        group.push(messages[j]);
        j += 1;
      }
      groups.push(group);
      i = j;
      continue;
    }
    groups.push([msg]);
    i += 1;
  }
  return groups;
}

/** 从工具结果正文里摘出错误信号行（找不到返回空串）。 */
function extractErrorLine(text: string): string {
  const lines = text.split(/\r?\n/);
  const hit = lines.find((line) => ERROR_LINE_RE.test(line.trim()));
  return hit ? hit.trim().slice(0, ERROR_LINE_CHARS) : "";
}

/** 把一条超长工具结果压成有界摘要（保留首尾与错误信号，标注原文长度）。 */
function compressToolResult(original: string, minChars: number): string {
  const origLen = original.length;
  if (origLen <= Math.max(SUMMARY_HEAD_CHARS + SUMMARY_TAIL_CHARS, minChars)) {
    return original;
  }
  const head = original.slice(0, SUMMARY_HEAD_CHARS).trimEnd();
  const tail = original.slice(-SUMMARY_TAIL_CHARS).trimStart();
  const errorLine = extractErrorLine(original);
  const parts = [
    `【工具结果已压缩】原文 ${origLen} 字符，中段已省略；仅保留首尾与错误信号。`,
    head,
  ];
  if (errorLine) parts.push(`错误信号：${errorLine}`);
  parts.push(`…\n${tail}`);
  const summary = parts.join("\n");
  // 摘要不应比原文还长；否则保留原文，由调用方继续分级收缩。
  return summary.length >= origLen ? original : summary;
}

/**
 * 分级修剪入口。
 *
 * @param messages 原始上下文（不被修改；函数内做浅拷贝）。
 * @param options  预算参数，缺省值见 `DEFAULT_PRUNE_OPTIONS`。
 */
export function pruneContext(
  messages: readonly ContextGuardMessage[],
  options: Partial<PruneContextOptions> = {},
): PruneContextResult {
  const opts: Required<PruneContextOptions> = {
    maxChars: options.maxChars ?? 32_000,
    keepLastUserTurns: options.keepLastUserTurns ?? 6,
    keepToolResultsLastTurns: options.keepToolResultsLastTurns ?? 2,
    minToolResultChars: options.minToolResultChars ?? 300,
  };

  const beforeChars = messages.reduce((sum, m) => sum + messageChars(m), 0);
  const unchanged: PruneContextResult = {
    messages: messages.map((m) => ({ ...m })),
    droppedCount: 0,
    compressedCount: 0,
    beforeChars,
    afterChars: beforeChars,
    protectedOverflow: false,
  };
  if (opts.maxChars <= 0 || messages.length === 0) return unchanged;
  if (beforeChars <= opts.maxChars) return unchanged;

  // ── 受保护集合 ────────────────────────────────────────────────────────────
  const protectedIdx = new Set<number>();
  const lastUserIndexes: number[] = [];
  messages.forEach((msg, idx) => {
    if (msg.role === "system" || msg.pinned === true) protectedIdx.add(idx);
    if (msg.role === "user") lastUserIndexes.push(idx);
  });
  const protectedUserCount = Math.min(
    opts.keepLastUserTurns,
    lastUserIndexes.length,
  );
  for (
    let k = lastUserIndexes.length - protectedUserCount;
    k < lastUserIndexes.length;
    k += 1
  ) {
    protectedIdx.add(lastUserIndexes[k]);
  }
  // 最近 N 条工具结果优先保留（分级一先压更老的）。
  const toolIndexes: number[] = [];
  messages.forEach((msg, idx) => {
    if (msg.role === "tool") toolIndexes.push(idx);
  });
  const protectedToolCount = Math.min(
    opts.keepToolResultsLastTurns,
    toolIndexes.length,
  );
  for (
    let k = toolIndexes.length - protectedToolCount;
    k < toolIndexes.length;
    k += 1
  ) {
    protectedIdx.add(toolIndexes[k]);
  }

  const retained: ContextGuardMessage[] = messages.map((m) => ({ ...m }));
  let droppedCount = 0;
  let compressedCount = 0;

  const currentChars = () =>
    retained.reduce((sum, m) => sum + messageChars(m), 0);

  // 分级一：最老的非保护工具结果先压成有界摘要。
  for (let i = 0; i < retained.length; i += 1) {
    if (currentChars() <= opts.maxChars) break;
    const msg = retained[i];
    if (!msg || msg.role !== "tool" || protectedIdx.has(i)) continue;
    const original = messageText(msg.content);
    const compressed = compressToolResult(original, opts.minToolResultChars);
    if (compressed !== original) {
      msg.content = compressed;
      compressedCount += 1;
    }
  }

  // 分级二：整组裁掉最老的非保护普通对话轮（assistant + 其 tool 应答成对处理）。
  const groups = groupMessages(retained);
  const protectedGroup = groups.map((group) =>
    group.some((m) => {
      const idx = retained.indexOf(m);
      return protectedIdx.has(idx);
    }),
  );

  if (currentChars() > opts.maxChars) {
    for (let g = 0; g < groups.length; g += 1) {
      if (currentChars() <= opts.maxChars) break;
      if (protectedGroup[g]) continue;
      const group = groups[g];
      const onlySystem = group.every((m) => m.role === "system");
      if (onlySystem) continue;
      for (const m of group) {
        const idx = retained.indexOf(m);
        if (idx >= 0) retained.splice(idx, 1);
      }
      droppedCount += group.length;
    }
  }

  // ── 协议配对完整性（硬不变量）─────────────────────────────────────────────
  // 保留的 assistant tool_calls id 集合。
  const keptCallIds = new Set<string>();
  for (const msg of retained) {
    if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
      for (const call of msg.tool_calls) {
        if (call?.id) keptCallIds.add(call.id);
      }
    }
  }
  // 孤立 tool 应答：其 tool_call_id 在保留的 assistant 里找不到 ⇒ 裁掉。
  for (let i = retained.length - 1; i >= 0; i -= 1) {
    const msg = retained[i];
    if (
      msg.role === "tool" &&
      msg.tool_call_id &&
      !keptCallIds.has(msg.tool_call_id)
    ) {
      retained.splice(i, 1);
      droppedCount += 1;
    }
  }

  const afterChars = retained.reduce((sum, m) => sum + messageChars(m), 0);
  return {
    messages: retained,
    droppedCount,
    compressedCount,
    beforeChars,
    afterChars,
    protectedOverflow: afterChars > opts.maxChars,
  };
}

/** 与 `PruneContextOptions` 对齐的缺省值（供宿主读取与测试引用）。 */
export const DEFAULT_PRUNE_OPTIONS: Required<PruneContextOptions> = {
  maxChars: 32_000,
  keepLastUserTurns: 6,
  keepToolResultsLastTurns: 2,
  minToolResultChars: 300,
};

/**
 * 宿主装配入口：读总闸与修剪预算，总闸关闭时原样返回浅拷贝，开启时走分级修剪。
 * 宿主热路径只调这一行，总闸与预算细节留在 context-guard 目录内。
 */
export function pruneForModel(
  messages: readonly ContextGuardMessage[],
): ContextGuardMessage[] {
  const cfg = readContextGuardConfig();
  if (!cfg.enabled) return messages.map((m) => ({ ...m }));
  return pruneContext(messages, cfg.pruner).messages;
}
