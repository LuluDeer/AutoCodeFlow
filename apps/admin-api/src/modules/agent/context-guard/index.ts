/**
 * W4-6：上下文守卫门面（分级修剪 / 回灌定界二次脱敏 / 防循环补强）。
 *
 * 全部为纯函数与 env 配置读取，无 DB / DI 依赖；宿主经本 barrel 引用，
 * 避免散落的深路径 import。
 */

export {
  pruneContext,
  pruneForModel,
  DEFAULT_PRUNE_OPTIONS,
} from "./context-pruner";
export type {
  ContextGuardMessage,
  PruneContextOptions,
  PruneContextResult,
} from "./context-pruner";

export {
  sanitizeToolResultForModel,
  sanitizeToolResultDetailed,
  sanitizeToolResultText,
} from "./result-sanitizer";
export type { SanitizedToolResult } from "./result-sanitizer";

export { detectRepeat, detectLoopCycle, canonicalLoopKey } from "./loop-cycle";
export type {
  LoopReasonCode,
  LoopObservation,
  RepeatVerdict,
  CycleVerdict,
} from "./loop-cycle";

export {
  readContextGuardConfig,
  DEFAULT_DOOM_LOOP_EXCLUDE,
  DEFAULT_DOOM_LOOP_RESTART_COUNT_AFTER,
  DEFAULT_DOOM_LOOP_ARGUMENTS_PREVIEW_CHARS,
} from "./config";
export type { ContextGuardConfig, DoomLoopGuardConfig } from "./config";

export {
  raceToolCall,
  resolveToolTimeoutMs,
  timeoutErrorMessage,
  timeoutResultText,
} from "./tool-timeout";
export type { ToolTimeoutOutcome } from "./tool-timeout";

export {
  RepeatAdvisoryTracker,
  argsDigest,
  isEligibleAdvisoryResult,
  advisoryReminder,
} from "./repeat-advisory";
export type { AdvisoryRecord } from "./repeat-advisory";

export {
  CHECKPOINT_PREFIX,
  fnv1aHex,
  extractConstraints,
  buildCheckpointContent,
  parseCheckpoint,
  isCheckpointContent,
  stripCheckpoint,
} from "./checkpoint";
export type { CheckpointInfo } from "./checkpoint";

export { ToolGuardHooks } from "./tool-guard-hooks";
export type {
  ToolTier,
  ToolLedgerPort,
  ToolCallLike,
} from "./tool-guard-hooks";
