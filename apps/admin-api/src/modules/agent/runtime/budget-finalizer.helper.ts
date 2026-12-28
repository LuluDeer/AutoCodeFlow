import { Logger } from "@nestjs/common";

import type {
  AiService,
  MultimodalMessage,
  MultimodalPart,
  MultimodalResponse,
} from "../../ai/ai.service";
import type { AgentSession } from "../entities/agent-session.entity";
import { DEFAULT_BUDGET, type BudgetExceedKind } from "./agent-budget.service";

const logger = new Logger("AgentBudgetFinalizer");

/** 单次无工具收口总结的默认输出 token 上限。 */
export const BUDGET_FINALIZER_DEFAULT_MAX_TOKENS = 1024;
/** 单次无工具收口总结的默认超时（毫秒）。 */
export const BUDGET_FINALIZER_DEFAULT_TIMEOUT_MS = 10_000;
/**
 * 墙钟预算预留缓冲（毫秒）：在真正撞上 wallClockMs 之前留出 15s 窗口，
 * 以便 runtime 提前停止新一轮工具推理并做一次无工具优雅收口。
 */
export const BUDGET_FINALIZER_WALL_CLOCK_RESERVE_MS = 15_000;

/** 喂给无工具总结模型的上下文摘要总字符上限（防止超窗或再次触发大 token 消耗）。 */
const MAX_DIGEST_TOTAL_CHARS = 16_000;
const MAX_MESSAGE_SNIPPET_CHARS = 800;
const MAX_FALLBACK_ITEMS = 6;
const MAX_FALLBACK_EVIDENCE_CHARS = 240;

/** 预算触顶收口固定四段结构化交接模板标题。 */
export const BUDGET_FINALIZER_SECTIONS = [
  "已完成事项",
  "已定位证据",
  "未完成项",
  "建议人工或续跑下一步",
] as const;

const BUDGET_KIND_LABELS: Readonly<Record<BudgetExceedKind, string>> = {
  max_steps: "轮次上限（max_steps）",
  max_tokens: "令牌上限（max_tokens）",
  wall_clock: "墙钟耗时上限（wall_clock）",
  max_tool_calls: "工具调用次数上限（max_tool_calls）",
};

/** 预算收口依赖的最小 AI 端口（与 AiService.chatMultimodal 同形，解耦 DI 便于单测替身）。 */
export type BudgetFinalizerAiPort = Pick<AiService, "chatMultimodal">;

/** 预算收口所需的最小会话快照。 */
export interface BudgetFinalizerSessionLike {
  id: string;
  title?: string | null;
  kind?: string | null;
  totalSteps?: number | null;
  totalTokensIn?: number | null;
  totalTokensOut?: number | null;
  totalToolCalls?: number | null;
  startedAt?: Date | string | null;
  budgetJson?: AgentSession["budgetJson"];
}

export interface FinalizeSessionOnBudgetExceededInput {
  ai: BudgetFinalizerAiPort | null | undefined;
  session: BudgetFinalizerSessionLike;
  messages: readonly MultimodalMessage[];
  /** 触发收口的原因（可传 BudgetExceedKind 或人类可读说明）。 */
  reason: BudgetExceedKind | string;
  /** 显式预算触顶类型（省略时从 reason 自动推断）。 */
  kind?: BudgetExceedKind | null;
  /** 本次无工具总结的 maxTokens 上限（默认 1024）。 */
  maxTokens?: number;
  /** 本次无工具总结的超时毫秒数（默认 10000）。 */
  timeoutMs?: number;
  /** 可选自定义 warn 回调（供调用方接入自有 logger）。 */
  onWarn?: (message: string) => void;
}

export interface BudgetFinalizerResult {
  /** 最终可直接落入 session.summary / 交接结论步的摘要正文（永不为空）。 */
  summary: string;
  /** 摘要来源：llm = 单次无工具总结成功；fallback = 上游失败/超时/空回复安全回退。 */
  source: "llm" | "fallback";
  /** 归一化预算触顶类型（无法识别时为 null）。 */
  kind: BudgetExceedKind | null;
  /** 归一化后的触发原因说明。 */
  reason: string;
  /** 降级回退原因（llm 成功时为 null）。 */
  fallbackReason: string | null;
  /** LLM 响应的 token 用量（fallback 时为 null）。 */
  usage: MultimodalResponse["usage"] | null;
  model: string | null;
  provider: string | null;
  latencyMs: number;
}

export interface WallClockReserveCheck {
  /** 是否已进入墙钟预留缓冲期（剩余时间 <= reserveMs）。 */
  exceeded: boolean;
  /** 距离 wallClockMs 的剩余毫秒数（无法判定时为 null）。 */
  remainingMs: number | null;
  /** 会话配置的 wallClockMs（无法判定时为 null）。 */
  wallClockMs: number | null;
  /** 命中预留缓冲时的可读原因（未命中时为 null）。 */
  message: string | null;
}

/**
 * 判定会话是否已进入「墙钟预留缓冲期」。
 *
 * 在 `AgentRuntimeService` 循环开头预算检查后调用：当距离 `wallClockMs`
 * 不足 `reserveMs`（默认 15s）时提前退出推理循环并触发无工具优雅收口，
 * 避免在墙钟彻底耗尽后连收口摘要都没有时间落盘。
 */
export function isWallClockApproachingLimit(
  session: Pick<BudgetFinalizerSessionLike, "startedAt" | "budgetJson">,
  options: { nowMs?: number; reserveMs?: number } = {},
): WallClockReserveCheck {
  if (!session?.startedAt) {
    return {
      exceeded: false,
      remainingMs: null,
      wallClockMs: null,
      message: null,
    };
  }
  const startedMs =
    session.startedAt instanceof Date
      ? session.startedAt.getTime()
      : new Date(session.startedAt).getTime();
  if (!Number.isFinite(startedMs)) {
    return {
      exceeded: false,
      remainingMs: null,
      wallClockMs: null,
      message: null,
    };
  }
  const rawWall = Number(
    (session.budgetJson as { wallClockMs?: unknown } | null)?.wallClockMs ??
      DEFAULT_BUDGET.wallClockMs,
  );
  if (!Number.isFinite(rawWall) || rawWall <= 0) {
    return {
      exceeded: false,
      remainingMs: null,
      wallClockMs: null,
      message: null,
    };
  }
  const reserveMs =
    typeof options.reserveMs === "number" &&
    Number.isFinite(options.reserveMs) &&
    options.reserveMs >= 0
      ? options.reserveMs
      : BUDGET_FINALIZER_WALL_CLOCK_RESERVE_MS;
  const nowMs =
    typeof options.nowMs === "number" && Number.isFinite(options.nowMs)
      ? options.nowMs
      : Date.now();
  const elapsedMs = Math.max(0, nowMs - startedMs);
  const remainingMs = rawWall - elapsedMs;
  const exceeded = remainingMs <= reserveMs;
  return {
    exceeded,
    remainingMs,
    wallClockMs: rawWall,
    message: exceeded
      ? `临近墙钟上限（总限 ${Math.round(rawWall / 1000)}s，剩余 ${Math.max(0, Math.round(remainingMs / 1000))}s，预留缓冲 ${Math.round(reserveMs / 1000)}s）`
      : null,
  };
}

/**
 * 预算触顶无工具优雅收口（W45-3）。
 *
 * 纪律：
 *  1. 严格以 `tools: []` + `toolChoice: "none"` 发起**单次**无工具 LLM 总结请求，
 *     严禁再触发任何工具调用；
 *  2. 将原始 `messages` 压缩为纯文本过程轨迹（剔除原始 `role: "tool"` / `tool_calls`
 *     结构），兼容所有不支持「无 tools 时携带 tool 消息」的上游模型网关；
 *  3. 超时（默认 10s）、上游报错、路由不可用返回空串或入参异常时，均安全回退到
 *     结构化步骤汇总文案，**绝不抛错**，确保会话可靠收敛到 `budget_exceeded` 终态。
 */
export async function finalizeSessionOnBudgetExceeded(
  input: FinalizeSessionOnBudgetExceededInput,
): Promise<BudgetFinalizerResult> {
  const startedAt = Date.now();
  const safeSession: BudgetFinalizerSessionLike = input?.session ?? {
    id: "unknown",
  };
  const safeMessages = Array.isArray(input?.messages) ? input.messages : [];
  const kind = input?.kind ?? inferBudgetExceedKind(input?.reason);
  const normalizedReason = normalizeBudgetReason(input?.reason, kind);
  const warn = (msg: string) => {
    try {
      if (input?.onWarn) input.onWarn(msg);
      else logger.warn(msg);
    } catch {
      // 日志回调异常不影响收口主链
    }
  };

  try {
    const maxTokens = normalizePositiveInt(
      input?.maxTokens,
      BUDGET_FINALIZER_DEFAULT_MAX_TOKENS,
    );
    const timeoutMs = normalizePositiveInt(
      input?.timeoutMs,
      BUDGET_FINALIZER_DEFAULT_TIMEOUT_MS,
    );

    if (!input?.ai || typeof input.ai.chatMultimodal !== "function") {
      return buildFallbackResult({
        session: safeSession,
        messages: safeMessages,
        kind,
        reason: normalizedReason,
        fallbackReason: "ai_port_unavailable",
        startedAt,
      });
    }

    const promptMessages = buildFinalizerMessages(
      safeSession,
      safeMessages,
      normalizedReason,
    );

    const response = await callWithTimeout(
      () =>
        input.ai!.chatMultimodal({
          sessionId: safeSession.id,
          purpose: "agent",
          messages: promptMessages,
          tools: [],
          toolChoice: "none",
          maxTokens,
        }),
      timeoutMs,
    );

    const content =
      typeof response?.content === "string" ? response.content.trim() : "";
    if (!content) {
      warn(
        `budget finalizer received empty LLM content session=${safeSession.id} kind=${kind ?? "unknown"}, falling back to structured digest`,
      );
      return buildFallbackResult({
        session: safeSession,
        messages: safeMessages,
        kind,
        reason: normalizedReason,
        fallbackReason: "empty_llm_response",
        startedAt,
      });
    }

    return {
      summary: content,
      source: "llm",
      kind,
      reason: normalizedReason,
      fallbackReason: null,
      usage: response.usage ?? null,
      model: response.model ?? null,
      provider: response.provider ?? null,
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const isTimeout = err instanceof BudgetFinalizerTimeoutError;
    warn(
      `budget finalizer ${isTimeout ? "timed out" : "failed"} session=${safeSession.id} kind=${kind ?? "unknown"}: ${errMsg}`,
    );
    return buildFallbackResult({
      session: safeSession,
      messages: safeMessages,
      kind,
      reason: normalizedReason,
      fallbackReason: isTimeout ? "timeout" : `error:${truncate(errMsg, 120)}`,
      startedAt,
    });
  }
}

/**
 * 构造确定性的结构化步骤汇总回退文案（严格遵循四段交接模板）。
 * 在 LLM 不可用 / 超时 / 报错 / 返回空内容时兜底，保证终态 summary 清晰可读。
 */
export function buildStructuredBudgetFallbackSummary(params: {
  session: BudgetFinalizerSessionLike;
  messages: readonly MultimodalMessage[];
  reason: string;
  kind?: BudgetExceedKind | null;
}): string {
  const { session, messages, reason } = params;
  const completed: string[] = [];
  const evidence: string[] = [];
  let lastUserGoal: string | null = null;

  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    const text = extractMessageText(msg.content);

    if (msg.role === "user" && text && !lastUserGoal) {
      lastUserGoal = truncate(
        collapseWhitespace(text),
        MAX_FALLBACK_EVIDENCE_CHARS,
      );
    }

    if (msg.role === "assistant") {
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        const names = msg.tool_calls
          .map((c) => c?.function?.name)
          .filter((n): n is string => typeof n === "string" && n.length > 0);
        if (names.length > 0 && completed.length < MAX_FALLBACK_ITEMS) {
          completed.push(`已发起工具调用：${names.join("、")}`);
        }
      }
      if (text && completed.length < MAX_FALLBACK_ITEMS) {
        completed.push(
          truncate(collapseWhitespace(text), MAX_FALLBACK_EVIDENCE_CHARS),
        );
      }
    }

    if (msg.role === "tool" && text && evidence.length < MAX_FALLBACK_ITEMS) {
      evidence.push(
        truncate(collapseWhitespace(text), MAX_FALLBACK_EVIDENCE_CHARS),
      );
    }
  }

  const headerParts: string[] = [];
  if (session.title) headerParts.push(`会话「${truncate(session.title, 80)}」`);
  if (typeof session.totalSteps === "number") {
    headerParts.push(`已执行 ${session.totalSteps} 步`);
  }
  if (typeof session.totalToolCalls === "number") {
    headerParts.push(`工具调用 ${session.totalToolCalls} 次`);
  }
  const tokensTotal =
    (typeof session.totalTokensIn === "number" ? session.totalTokensIn : 0) +
    (typeof session.totalTokensOut === "number" ? session.totalTokensOut : 0);
  if (tokensTotal > 0) {
    headerParts.push(`累计消耗约 ${tokensTotal} tokens`);
  }

  const lines: string[] = [
    `### 预算触顶交接摘要（自动回退汇总）`,
    `- 触发原因：${reason}`,
  ];
  if (headerParts.length > 0) {
    lines.push(`- 执行概况：${headerParts.join("；")}`);
  }
  if (lastUserGoal) {
    lines.push(`- 初始诉求：${lastUserGoal}`);
  }

  lines.push("", "#### 已完成事项");
  if (completed.length > 0) {
    for (const item of completed) lines.push(`- ${item}`);
  } else {
    lines.push("- 暂未从历史步骤中提取到明确的阶段性完成项。");
  }

  lines.push("", "#### 已定位证据");
  if (evidence.length > 0) {
    for (const item of evidence) lines.push(`- ${item}`);
  } else {
    lines.push("- 暂未记录可引用的工具返回或定位证据。");
  }

  lines.push(
    "",
    "#### 未完成项",
    `- 会话因触达预算闸门（${reason}）已主动停止继续推理与工具调用，剩余目标尚未最终闭环。`,
    "",
    "#### 建议人工或续跑下一步",
    "- 请先复核上方「已完成事项」与「已定位证据」，确认已有改动或排查结论是否满足预期。",
    "- 如需继续推进，请缩小单次任务范围或调高会话预算后人工接管 / 发起续跑。",
  );

  return lines.join("\n");
}

/** 从自由文本 reason 推断标准 BudgetExceedKind。 */
export function inferBudgetExceedKind(
  reason: unknown,
): BudgetExceedKind | null {
  if (typeof reason !== "string") return null;
  const lower = reason.trim().toLowerCase();
  if (
    lower === "max_steps" ||
    lower.includes("max_steps") ||
    lower.includes("轮次上限")
  ) {
    return "max_steps";
  }
  if (
    lower === "max_tokens" ||
    lower.includes("max_tokens") ||
    lower.includes("令牌上限")
  ) {
    return "max_tokens";
  }
  if (
    lower === "wall_clock" ||
    lower.includes("wall_clock") ||
    lower.includes("墙钟")
  ) {
    return "wall_clock";
  }
  if (
    lower === "max_tool_calls" ||
    lower.includes("max_tool_calls") ||
    lower.includes("工具调用上限")
  ) {
    return "max_tool_calls";
  }
  return null;
}

class BudgetFinalizerTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`budget finalizer LLM call timed out after ${timeoutMs}ms`);
    this.name = "BudgetFinalizerTimeoutError";
  }
}

async function callWithTimeout<T>(
  fn: () => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const taskPromise = Promise.resolve().then(fn);
  // 防止超时分支胜出后，原 Promise 晚些 reject 触发 UnhandledPromiseRejection。
  taskPromise.catch((): void => undefined);

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new BudgetFinalizerTimeoutError(timeoutMs));
    }, timeoutMs);
  });

  try {
    return await Promise.race([taskPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function buildFinalizerMessages(
  session: BudgetFinalizerSessionLike,
  messages: readonly MultimodalMessage[],
  reason: string,
): MultimodalMessage[] {
  const transcript = renderBoundedTranscript(messages, MAX_DIGEST_TOTAL_CHARS);
  const metaParts: string[] = [`sessionId=${session.id}`];
  if (session.title) metaParts.push(`title=${truncate(session.title, 80)}`);
  if (session.kind) metaParts.push(`kind=${session.kind}`);
  if (typeof session.totalSteps === "number") {
    metaParts.push(`steps=${session.totalSteps}`);
  }
  if (typeof session.totalToolCalls === "number") {
    metaParts.push(`toolCalls=${session.totalToolCalls}`);
  }

  return [
    {
      role: "system",
      content: [
        "你是 AutoCodeFlow 会话收口助手。当前会话已触达预算上限，禁止调用任何工具，也不要编造未执行的动作或未观察到的证据。",
        "请严格基于给定执行轨迹，用简洁、客观、可交接的中文输出最终交接摘要，必须包含以下四个一级小节标题：",
        "1. 已完成事项",
        "2. 已定位证据",
        "3. 未完成项",
        "4. 建议人工或续跑下一步",
      ].join("\n"),
    },
    {
      role: "user",
      content: [
        `触发收口原因：${reason}`,
        `会话元数据：${metaParts.join(" | ")}`,
        "",
        "以下为本会话截至触顶前的过程轨迹（已截断保界）：",
        transcript || "（无历史过程消息）",
        "",
        "请直接按「已完成事项 / 已定位证据 / 未完成项 / 建议人工或续跑下一步」四个小节输出最终交接摘要。",
      ].join("\n"),
    },
  ];
}

function renderBoundedTranscript(
  messages: readonly MultimodalMessage[],
  maxTotalChars: number,
): string {
  const entries: string[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg || typeof msg !== "object") continue;
    // 跳过冗长的原始 system prompt，聚焦用户目标、助手推理与工具观察。
    if (msg.role === "system") continue;
    const text = extractMessageText(msg.content);
    const toolSummary =
      Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0
        ? `[调用工具: ${msg.tool_calls
            .map((c) => {
              const name = c?.function?.name ?? "unknown";
              const args = c?.function?.arguments
                ? truncate(collapseWhitespace(c.function.arguments), 160)
                : "";
              return args ? `${name}(${args})` : name;
            })
            .join(", ")}]`
        : "";
    const body = [
      toolSummary,
      text ? truncate(collapseWhitespace(text), MAX_MESSAGE_SNIPPET_CHARS) : "",
    ]
      .filter(Boolean)
      .join(" ");
    if (!body) continue;
    entries.push(`[${i + 1}:${msg.role}] ${body}`);
  }

  if (entries.length === 0) return "";

  // 优先保留首条（通常是用户原始目标）以及尾部最新轨迹。
  const full = entries.join("\n");
  if (full.length <= maxTotalChars) return full;

  const head = entries[0];
  const tail: string[] = [];
  let budget = maxTotalChars - head.length - 40;
  for (let i = entries.length - 1; i >= 1 && budget > 0; i -= 1) {
    const line = entries[i];
    if (line.length + 1 > budget) {
      if (tail.length === 0) {
        tail.unshift(truncate(line, Math.max(80, budget)));
      }
      break;
    }
    tail.unshift(line);
    budget -= line.length + 1;
  }

  return [head, "…（中间较早步骤已省略）…", ...tail].join("\n");
}

function extractMessageText(content: MultimodalMessage["content"]): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content as readonly MultimodalPart[]) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string") {
      parts.push(part.text);
    } else if (part.type === "image_url") {
      parts.push("[图片附件]");
    } else if (part.type === "video_url") {
      parts.push("[视频附件]");
    }
  }
  return parts.join(" ").trim();
}

function normalizeBudgetReason(
  rawReason: unknown,
  kind: BudgetExceedKind | null,
): string {
  const trimmed = typeof rawReason === "string" ? rawReason.trim() : "";
  if (trimmed && kind && trimmed.toLowerCase() === kind) {
    return BUDGET_KIND_LABELS[kind];
  }
  if (trimmed) return trimmed;
  if (kind) return BUDGET_KIND_LABELS[kind];
  return "会话已触达预算上限";
}

function normalizePositiveInt(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.trunc(value);
}

function collapseWhitespace(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function truncate(raw: string, maxChars: number): string {
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, Math.max(0, maxChars - 1))}…`;
}

function buildFallbackResult(params: {
  session: BudgetFinalizerSessionLike;
  messages: readonly MultimodalMessage[];
  kind: BudgetExceedKind | null;
  reason: string;
  fallbackReason: string;
  startedAt: number;
}): BudgetFinalizerResult {
  return {
    summary: buildStructuredBudgetFallbackSummary({
      session: params.session,
      messages: params.messages,
      reason: params.reason,
      kind: params.kind,
    }),
    source: "fallback",
    kind: params.kind,
    reason: params.reason,
    fallbackReason: params.fallbackReason,
    usage: null,
    model: null,
    provider: null,
    latencyMs: Math.max(0, Date.now() - params.startedAt),
  };
}
