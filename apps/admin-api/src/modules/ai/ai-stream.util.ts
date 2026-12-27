import {
  parseSseFrames,
  parseStreamDelta,
  type StreamToolCallDelta,
} from "./ai-sse";
import { normalizeToolCalls } from "./llm-response";
import {
  createStreamDegenerateLoopDetector,
  isLlmStreamDegenerateLoopError,
  LlmStreamDegenerateLoopError,
  type StreamDegenerateLoopOptions,
} from "./stream-degenerate-loop.util";
import {
  createStreamStallWatchdog,
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  isStreamStallError,
  StreamStallError,
} from "./stream-stall-watchdog.util";
import type { ToolCall } from "./ai.service";

export {
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  isLlmStreamDegenerateLoopError,
  isStreamStallError,
  LlmStreamDegenerateLoopError,
  StreamStallError,
  type StreamDegenerateLoopOptions,
};

export interface MultimodalStreamHandlers {
  onDelta?: (text: string) => void;
  onReasoningDelta?: (text: string) => void;
  onToolCallDelta?: (delta: StreamToolCallDelta) => void;
  signal?: AbortSignal;
  /**
   * 块间空闲看门狗超时（毫秒，默认 `DEFAULT_STREAM_IDLE_TIMEOUT_MS = 45_000`）。
   * 每次收到上游字节即重置计时器；超过该时长未收到任何字节时以 `StreamStallError`
   * 快速失败并销毁流（支持首块前切换备选）。传 `<= 0` 可显式关闭空闲看门狗。
   */
  streamIdleTimeoutMs?: number;
  /**
   * 上游退化复读循环守卫（默认开启）。
   * 检测到周期复读、空白失控或连续重复行时以 `LlmStreamDegenerateLoopError`
   * 立即中止并销毁流；传 `false` 可显式关闭，或传选项对象覆写阈值。
   */
  degenerateLoopGuard?: boolean | StreamDegenerateLoopOptions;
}

export interface StreamedCompletionResult {
  content: string;
  reasoning: string;
  toolCalls?: ToolCall[];
  finishReason?: string;
  usage: { tokensIn: number; tokensOut: number; cachedTokens?: number };
}

interface PendingToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** 构造标准 AbortError（保留 AbortError 名称以便调用方按名称分流中止与真失败）。 */
export function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error && reason.name === "AbortError") {
    return reason;
  }
  const message =
    typeof reason === "string" && reason.trim().length > 0
      ? reason.trim()
      : "流式推理请求已中止";
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

/** 按 index 累加流式工具调用增量片段。 */
export function accumulateToolCallDelta(
  acc: Map<number, PendingToolCall>,
  delta: StreamToolCallDelta,
): void {
  let entry = acc.get(delta.index);
  if (!entry) {
    entry = { id: "", name: "", arguments: "" };
    acc.set(delta.index, entry);
  }
  if (delta.id && !entry.id) {
    entry.id = delta.id;
  }
  if (delta.name) {
    if (!entry.name) {
      entry.name = delta.name;
    } else if (entry.name !== delta.name) {
      entry.name += delta.name;
    }
  }
  if (delta.argumentsDelta) {
    entry.arguments += delta.argumentsDelta;
  }
}

/** 将按 index 累加的片段转为与同步 `chatMultimodal` 同口径的 `ToolCall[]`。 */
export function finalizeStreamToolCalls(
  acc: Map<number, PendingToolCall>,
): ToolCall[] | undefined {
  if (acc.size === 0) return undefined;
  const raw = Array.from(acc.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, entry]) => ({
      id: entry.id || undefined,
      type: "function" as const,
      function: {
        name: entry.name,
        arguments: entry.arguments.length > 0 ? entry.arguments : undefined,
      },
    }));
  return normalizeToolCalls(raw);
}

function safeDestroyStream(stream: NodeJS.ReadableStream): void {
  const destroyable = stream as NodeJS.ReadableStream & {
    destroy?: () => void;
    listenerCount?: (event: string) => number;
    once?: (event: string, listener: () => void) => void;
  };
  if (
    typeof destroyable.listenerCount === "function" &&
    typeof destroyable.once === "function" &&
    destroyable.listenerCount("error") === 0
  ) {
    destroyable.once("error", () => {
      /* 忽略流销毁阶段晚到的底层 socket 错误，防止未监听 error 触发进程级异常 */
    });
  }
  if (typeof destroyable.destroy === "function") {
    try {
      destroyable.destroy();
    } catch {
      /* 忽略流销毁过程中的次生错误 */
    }
  }
}

/**
 * 消费 OpenAI 兼容 SSE 流：聚合正文、思考链、并行工具调用增量与用量，
 * 在 `handlers.signal` 触发时立即销毁底层流并抛出 AbortError，
 * 并在块间静默超过 `streamIdleTimeoutMs`（默认 45s）时抛出 `StreamStallError`。
 */
export async function consumeOpenAiSseStream(
  stream: NodeJS.ReadableStream,
  handlers: MultimodalStreamHandlers = {},
): Promise<StreamedCompletionResult> {
  if (handlers.signal?.aborted) {
    safeDestroyStream(stream);
    throw createAbortError(handlers.signal.reason);
  }

  const idleTimeoutMs =
    handlers.streamIdleTimeoutMs === undefined
      ? DEFAULT_STREAM_IDLE_TIMEOUT_MS
      : handlers.streamIdleTimeoutMs;

  const loopDetector =
    handlers.degenerateLoopGuard === false
      ? null
      : createStreamDegenerateLoopDetector(
          typeof handlers.degenerateLoopGuard === "object" &&
            handlers.degenerateLoopGuard !== null
            ? handlers.degenerateLoopGuard
            : undefined,
        );

  let content = "";
  let reasoning = "";
  let finishReason: string | undefined;
  let usage: { tokensIn: number; tokensOut: number; cachedTokens?: number } = {
    tokensIn: 0,
    tokensOut: 0,
  };
  const toolCallAcc = new Map<number, PendingToolCall>();

  const applyFrames = (
    frames: ReturnType<typeof parseSseFrames>["frames"],
  ): void => {
    for (const frame of frames) {
      const delta = parseStreamDelta(frame.data);
      if (!delta) continue;
      if (delta.usage) usage = delta.usage;
      if (delta.finishReason) finishReason = delta.finishReason;
      if (delta.reasoning) {
        loopDetector?.pushReasoning(delta.reasoning);
        reasoning += delta.reasoning;
        try {
          handlers.onReasoningDelta?.(delta.reasoning);
        } catch {
          // 下游回调异常不中断已开始的模型推理流
        }
      }
      if (delta.toolCallDeltas && delta.toolCallDeltas.length > 0) {
        for (const tcDelta of delta.toolCallDeltas) {
          if (tcDelta.argumentsDelta) {
            loopDetector?.pushToolCallArgs(
              tcDelta.argumentsDelta,
              tcDelta.index,
            );
          }
          accumulateToolCallDelta(toolCallAcc, tcDelta);
          try {
            handlers.onToolCallDelta?.(tcDelta);
          } catch {
            // 下游回调异常不中断工具调用聚合
          }
        }
      }
      if (delta.text) {
        loopDetector?.pushText(delta.text);
        content += delta.text;
        try {
          handlers.onDelta?.(delta.text);
        } catch {
          // 下游（HTTP 连接）断了不该中断已产生的推理——继续收完
        }
      }
    }
  };

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let buffer = "";
    const externalSignal = handlers.signal;
    const watchdog = createStreamStallWatchdog({
      idleTimeoutMs,
      signal: externalSignal,
    });

    const cleanup = () => {
      stream.removeListener("data", onData);
      stream.removeListener("end", onEnd);
      stream.removeListener("error", onError);
      watchdog.signal.removeEventListener("abort", onAbort);
      watchdog.dispose();
    };

    const fail = (err: unknown, destroy = false) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (destroy) safeDestroyStream(stream);
      reject(err);
    };

    const onAbort = () => {
      const reason = watchdog.stallError ?? watchdog.signal.reason;
      if (isStreamStallError(reason)) {
        fail(reason, true);
        return;
      }
      fail(createAbortError(externalSignal?.reason ?? reason), true);
    };

    const onData = (chunk: Buffer | string) => {
      if (settled) return;
      if (chunk.length > 0) {
        watchdog.touch();
      }
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      try {
        const parsedFrames = parseSseFrames(buffer);
        buffer = parsedFrames.rest;
        applyFrames(parsedFrames.frames);
      } catch (err) {
        fail(err, true);
      }
    };

    const onEnd = () => {
      if (settled) return;
      try {
        if (buffer.trim().length > 0) {
          const trailing = parseSseFrames(`${buffer}\n\n`);
          applyFrames(trailing.frames);
        }
        loopDetector?.flush();
      } catch (err) {
        fail(err, false);
        return;
      }
      settled = true;
      cleanup();
      resolve();
    };

    const onError = (err: Error) => {
      if (watchdog.stallError) {
        fail(watchdog.stallError, false);
        return;
      }
      if (externalSignal?.aborted) {
        fail(createAbortError(externalSignal.reason), false);
        return;
      }
      fail(err, false);
    };

    stream.on("data", onData);
    stream.on("end", onEnd);
    stream.on("error", onError);
    watchdog.signal.addEventListener("abort", onAbort, { once: true });
    if (watchdog.signal.aborted) {
      onAbort();
    }
  });

  const toolCalls = finalizeStreamToolCalls(toolCallAcc);
  return {
    content,
    reasoning,
    ...(toolCalls ? { toolCalls } : {}),
    ...(finishReason ? { finishReason } : {}),
    usage,
  };
}
