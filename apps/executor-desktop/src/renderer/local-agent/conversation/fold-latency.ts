/**
 * R31 折叠头纯 helper 入口：
 *   - foldLatencyOf / foldLatencyMs：墙钟 − 审批等待（见 turn-units.ts 口径注释）
 *   - foldOutcomeCountsOf / isCancelledStep：失败 / 取消计数
 *   - createFoldDisclosureCache / foldDisclosureCache：开合状态 window-local LRU
 *
 * 实现放在 `./turn-units` 内：既有的 5 个 selftest（conversation-find /
 * conversation-turn-navigator / perf-progressive / retry-turn / escape-stop）
 * 用严格依赖注入表直接加载 turn-units.ts，新增静态 import 会让它们缺依赖变红；
 * 本轮只允许改授权文件，故 turn-units.ts 保持无新运行时依赖，本文件作为独立
 * 纯 helper 入口 re-export，供新 selftest 与后续消费者引用。
 */
export {
  FOLD_DISCLOSURE_CACHE_LIMIT,
  createFoldDisclosureCache,
  foldDisclosureCache,
  foldDisclosureCacheKey,
  foldLatencyMs,
  foldLatencyOf,
  foldOutcomeCountsOf,
  isCancelledStep,
} from './turn-units';
export type {
  FoldDisclosureCache,
  FoldLatencyResult,
  FoldOutcomeCounts,
} from './turn-units';
