/**
 * W4-6：上下文守卫配置读取（env 缺省回落；纯函数，不持状态）。
 *
 * 新增 env 键不在本仓库 `.env.example` / Joi 校验内登记：由 lead 按上线需要决定。
 * 列表与缺省值见 `readContextGuardConfig`。
 */

import type { PruneContextOptions } from "./context-pruner";
import { getEnvVar } from "../../../config/env";

/** 上下文守卫整体开关。 */
export const ENV_GUARD_ENABLED = "AGENT_CONTEXT_GUARD_ENABLED";
/** 修剪器字符预算。 */
export const ENV_PRUNER_MAX_CHARS = "AGENT_CONTEXT_PRUNER_MAX_CHARS";
/** 最近保留用户轮数。 */
export const ENV_KEEP_LAST_USER_TURNS = "AGENT_KEEP_LAST_USER_TURNS";
/** 最近保留工具结果轮数。 */
export const ENV_KEEP_TOOL_RESULTS_LAST_TURNS =
  "AGENT_KEEP_TOOL_RESULTS_LAST_TURNS";
/** 周期震荡最小重复轮数。 */
export const ENV_LOOP_CYCLE_MIN_REPEATS = "AGENT_LOOP_CYCLE_MIN_REPEATS";
/** 单次工具调用墙钟上限（毫秒）；0 表示关闭超时。 */
export const ENV_TOOL_CALL_TIMEOUT_MS = "AGENT_TOOL_CALL_TIMEOUT_MS";
/** 同参重复成功调用 advisory 阈值；0 或负值关闭。 */
export const ENV_REPEAT_ADVISORY_THRESHOLD =
  "AGENT_REPEAT_TOOL_ADVISORY_THRESHOLD";

function readInt(envKey: string, fallback: number): number {
  // ARCH-27：本切片为无 DI 纯函数链，经 getEnvVar 这个唯一放行口读取。
  const raw = getEnvVar(envKey);
  if (raw == null || raw.trim() === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** 允许 0 与正值的整数读取（0 是显式关闭语义，不能回落缺省）。 */
function readNonNegativeInt(envKey: string, fallback: number): number {
  const raw = getEnvVar(envKey);
  if (raw == null || raw.trim() === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

/** 提醒阈值：0 或负值都表示关闭（回成 0），不回落缺省。 */
function readThresholdOrOff(envKey: string, fallback: number): number {
  const raw = getEnvVar(envKey);
  if (raw == null || raw.trim() === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? Math.max(parsed, 0) : fallback;
}

function readBool(envKey: string, fallback: boolean): boolean {
  // ARCH-27：同上，经 getEnvVar 读取。
  const raw = getEnvVar(envKey);
  if (raw == null || raw.trim() === "") return fallback;
  return raw.trim() !== "0" && raw.trim().toLowerCase() !== "false";
}

export interface ContextGuardConfig {
  /** 总闸：关闭后修剪 / 脱敏定界 / 循环补强均不接入真实链路。 */
  enabled: boolean;
  pruner: Required<PruneContextOptions>;
  cycleMinRepeats: number;
  /** 单次工具调用墙钟上限（毫秒）；0 = 关闭超时。 */
  toolTimeoutMs: number;
  /** 同参重复成功 advisory 阈值；0/负 = 关闭。 */
  repeatAdvisoryThreshold: number;
}

/** 读取当前 env 配置（每次调用现读，便于运行时调整与测试覆写）。 */
export function readContextGuardConfig(): ContextGuardConfig {
  return {
    enabled: readBool(ENV_GUARD_ENABLED, true),
    pruner: {
      maxChars: readInt(ENV_PRUNER_MAX_CHARS, 32_000),
      keepLastUserTurns: readInt(ENV_KEEP_LAST_USER_TURNS, 6),
      keepToolResultsLastTurns: readInt(ENV_KEEP_TOOL_RESULTS_LAST_TURNS, 2),
      minToolResultChars: 300,
    },
    cycleMinRepeats: readInt(ENV_LOOP_CYCLE_MIN_REPEATS, 3),
    toolTimeoutMs: readNonNegativeInt(ENV_TOOL_CALL_TIMEOUT_MS, 120_000),
    repeatAdvisoryThreshold: readThresholdOrOff(
      ENV_REPEAT_ADVISORY_THRESHOLD,
      3,
    ),
  };
}
