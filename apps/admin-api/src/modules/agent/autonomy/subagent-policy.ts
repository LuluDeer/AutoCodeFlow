import type { ConfigService } from "@nestjs/config";

/** 同一父会话的非终态子代理并发上限默认值。 */
export const SUBAGENT_MAX_CONCURRENT_DEFAULT = 5;

/** 子代理默认超时（毫秒）。 */
export const SUBAGENT_TIMEOUT_MS_DEFAULT = 900000;

/** 并发上限的 clamp 区间。 */
export const SUBAGENT_MAX_CONCURRENT_MIN = 1;
export const SUBAGENT_MAX_CONCURRENT_MAX = 50;

/** 超时（毫秒）的 clamp 区间：1 秒 .. 24 小时。 */
export const SUBAGENT_TIMEOUT_MS_MIN = 1000;
export const SUBAGENT_TIMEOUT_MS_MAX = 86_400_000;

export interface SubagentPolicy {
  maxConcurrent: number;
  timeoutMs: number;
}

function positiveInteger(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.trunc(n);
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/**
 * 解析子代理并发 / 超时策略。
 *
 * 读 `agent.subagent.maxConcurrent` / `agent.subagent.timeoutMs`（configuration.ts
 * 的 env → 配置映射）。缺失 / NaN / <=0 回落默认；越界按合理区间 clamp
 * （并发 1..50、超时 1000..86400000）。
 */
export function resolveSubagentPolicy(
  config?: ConfigService | null,
): SubagentPolicy {
  const maxConcurrentRaw = config?.get<unknown>("agent.subagent.maxConcurrent");
  const timeoutRaw = config?.get<unknown>("agent.subagent.timeoutMs");
  const maxConcurrent = positiveInteger(maxConcurrentRaw);
  const timeoutMs = positiveInteger(timeoutRaw);
  return {
    maxConcurrent:
      maxConcurrent === null
        ? SUBAGENT_MAX_CONCURRENT_DEFAULT
        : clamp(
            maxConcurrent,
            SUBAGENT_MAX_CONCURRENT_MIN,
            SUBAGENT_MAX_CONCURRENT_MAX,
          ),
    timeoutMs:
      timeoutMs === null
        ? SUBAGENT_TIMEOUT_MS_DEFAULT
        : clamp(timeoutMs, SUBAGENT_TIMEOUT_MS_MIN, SUBAGENT_TIMEOUT_MS_MAX),
  };
}
