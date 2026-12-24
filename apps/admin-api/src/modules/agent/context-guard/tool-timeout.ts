/**
 * W5-5：单次工具调用墙钟超时（纯函数、无 DB / 状态依赖）。
 *
 * ## 逻辑超时 vs 底层取消（必须随代码一起读）
 *
 * 既有 `AgentToolExecutor.execute` 接口不接收 `AbortSignal`，本仓也不允许改
 * `tool-executor.service.ts`，因此这里只能做 **Promise.race 放弃等待**：
 *
 * - 超时后运行时不再等待底层 Promise，按工具失败终局回灌一条说明性 error 结果；
 * - 底层执行仍在后台继续跑，**不会被取消**；它稍后 resolve/reject 时结果被丢弃，
 *   不会再回灌给模型；底层 promise 的悬挂 rejection 已在本模块内吞掉，避免
 *   unhandledRejection 噪声。
 *
 * 这与 `runtime/observation-timeout.util.ts` 的取舍一致：race-only，定时器 `unref`，
 * 不阻止进程退出。若将来执行器接口支持 `AbortSignal`，应在此处改为信号取消并补单测。
 */

/** 超时结果的判别联合：ok 带回执行值，timeout 仅表示等待超时。 */
export type ToolTimeoutOutcome<T> =
  { outcome: "ok"; value: T } | { outcome: "timeout"; timeoutMs: number };

/**
 * 预留的按工具名超时覆盖表（简单优先：当前为空，需要时按工具名在此登记毫秒数）。
 * 与 env 缺省值的关系：显式登记项优先，未登记回落到调用方传入的缺省上界。
 */
const PER_TOOL_TIMEOUT_MS: Record<string, number> = {};

/** 解析某工具调用的墙钟上界：按工具名覆盖优先，否则用缺省值。 */
export function resolveToolTimeoutMs(
  toolName: string,
  defaultMs: number,
): number {
  return PER_TOOL_TIMEOUT_MS[toolName] ?? defaultMs;
}

/**
 * 给一次工具调用套墙钟上界。
 *
 * @param run        实际执行（返回 Promise；惰性调用，便于测试钉住）
 * @param timeoutMs  上界毫秒；≤0 或非有限值表示不设超时，直接等待执行结果
 * @param toolName   诊断标签（进日志，不含凭据）
 */
export async function raceToolCall<T>(
  run: () => Promise<T>,
  timeoutMs: number,
  toolName: string,
): Promise<ToolTimeoutOutcome<T>> {
  const effective = resolveToolTimeoutMs(toolName, timeoutMs);
  if (!Number.isFinite(effective) || effective <= 0) {
    return { outcome: "ok", value: await run() };
  }

  const promise = run();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ outcome: "timeout" }>((resolve) => {
    timer = setTimeout(() => resolve({ outcome: "timeout" }), effective);
    // 不要让待触发的超时器把进程吊住。
    timer.unref?.();
  });

  const winner = await Promise.race<
    { outcome: "ok"; value: T } | { outcome: "timeout" }
  >([
    promise.then((value: T): { outcome: "ok"; value: T } => ({
      outcome: "ok",
      value,
    })),
    timeout,
  ]);

  if (timer) clearTimeout(timer);
  // 底层 Promise 若在上限之后才 settle，不能让它变成未处理的拒绝。
  promise.catch((): undefined => undefined);

  return winner.outcome === "ok"
    ? winner
    : { outcome: "timeout", timeoutMs: effective };
}

/** 落库终局行的错误信息（截断保护，与既有工具失败口径一致）。 */
export function timeoutErrorMessage(timeoutMs: number): string {
  return `timeout: ${timeoutMs}ms`.slice(0, 500);
}

/** 回灌给模型的超时说明性 tool 结果正文（不含凭据）。 */
export function timeoutResultText(toolName: string, timeoutMs: number): string {
  return `【调用超时】工具「${toolName}」在 ${timeoutMs}ms 内未返回结果；请改用其他手段、更换参数或稍后重试。`;
}
