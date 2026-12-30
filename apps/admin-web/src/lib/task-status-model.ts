/**
 * 统一任务/执行状态模型（R110-X1；范式源 R11 toUnifiedTaskStatus / taskDetailNeedsStatusPoll）。
 * 事实源：后端 TaskStatus(active|paused|deleted)、ExecutionStatus(pending|running|waiting|
 * success|failed|timeout|killed|cancelled)，以及 TaskListPage 遗留显示态 inactive/failed。
 * 未知状态一律 fail-closed 为 'unknown'（不猜成功、也不猜终态，轮询继续）。
 */

export const UNIFIED_TASK_STATUS_KEYS = [
  'active', 'paused', 'inactive', 'deleted',
  'pending', 'running', 'waiting', 'success', 'failed', 'timeout', 'killed', 'cancelled',
] as const;

export type UnifiedTaskStatus = (typeof UNIFIED_TASK_STATUS_KEYS)[number] | 'unknown';
export type UnifiedStatusBadge = 'success' | 'processing' | 'error' | 'default' | 'warning';
export type UnifiedStatusColor = 'green' | 'orange' | 'red' | 'default';

/** TaskListPage STATUS_CONFIG 的显示态白名单（保持既有 4 态语义不变）。 */
export const TASK_LIST_DISPLAY_STATUS_KEYS = ['active', 'paused', 'inactive', 'failed'] as const;
export type TaskListDisplayStatus = (typeof TASK_LIST_DISPLAY_STATUS_KEYS)[number];

const KNOWN_STATUSES: ReadonlySet<string> = new Set<string>(UNIFIED_TASK_STATUS_KEYS);
const TERMINAL_STATUSES: ReadonlySet<string> = new Set<string>([
  'success', 'failed', 'timeout', 'killed', 'cancelled', 'deleted', 'inactive',
]);

interface StatusPresentation {
  readonly badge: UnifiedStatusBadge;
  readonly color: UnifiedStatusColor;
}

const PRESENTATION: Readonly<Record<UnifiedTaskStatus, StatusPresentation>> = Object.freeze({
  active: { badge: 'success', color: 'green' },
  paused: { badge: 'warning', color: 'orange' },
  inactive: { badge: 'default', color: 'default' },
  deleted: { badge: 'default', color: 'default' },
  pending: { badge: 'processing', color: 'default' },
  running: { badge: 'processing', color: 'default' },
  waiting: { badge: 'warning', color: 'orange' },
  success: { badge: 'success', color: 'green' },
  failed: { badge: 'error', color: 'red' },
  timeout: { badge: 'error', color: 'red' },
  killed: { badge: 'default', color: 'default' },
  cancelled: { badge: 'default', color: 'default' },
  unknown: { badge: 'default', color: 'default' },
});

/** 所有已知状态映射到自身；未知/非字符串/原型键一律 'unknown'（fail-closed）。 */
export function toUnifiedTaskStatus(raw: unknown): UnifiedTaskStatus {
  return typeof raw === 'string' && KNOWN_STATUSES.has(raw)
    ? (raw as UnifiedTaskStatus)
    : 'unknown';
}

/** 终态判定：未知状态不是终态（不静默停止轮询）。 */
export function isTerminalTaskStatus(raw: unknown): boolean {
  const status = toUnifiedTaskStatus(raw);
  return status !== 'unknown' && TERMINAL_STATUSES.has(status);
}

/** 任务详情/执行详情是否需要继续轮询：终态 false，非终态与未知均 true。 */
export function taskDetailNeedsStatusPoll(raw: unknown): boolean {
  return !isTerminalTaskStatus(raw);
}

/** 展示用 badge/color；未知借用 default 中性呈现，不编造成功/错误语义。 */
export function unifiedStatusPresentation(raw: unknown): StatusPresentation {
  return PRESENTATION[toUnifiedTaskStatus(raw)];
}

/** 生成 STATUS_CONFIG 的单一事实源：仅接受已注册显示态，未知键 fail-closed 跳过。 */
export function buildTaskListStatusPresentation(
  labelFor: (key: TaskListDisplayStatus) => string,
): Record<string, { badge: UnifiedStatusBadge; label: string; color: UnifiedStatusColor }> {
  const result: Record<string, { badge: UnifiedStatusBadge; label: string; color: UnifiedStatusColor }> = {};
  for (const key of TASK_LIST_DISPLAY_STATUS_KEYS) {
    const unified = toUnifiedTaskStatus(key);
    if (unified === 'unknown') continue;
    const { badge, color } = PRESENTATION[unified];
    result[unified] = { badge, label: labelFor(key), color };
  }
  return result;
}

/**
 * 后端 ExecutionStatus 的规范键集（R111-Y1）：全部属于 UNIFIED_TASK_STATUS_KEYS。
 * 仅作为文案/枚举键的单一事实源；Badge/Tag 色仍由 utils/status-color.ts 按渲染目标
 * 独立维护（同一枚举在 Badge 与 Tag 词表下取值不同，不硬合成超集）。
 */
export const EXECUTION_STATUS_KEYS = [
  'pending', 'running', 'waiting', 'success', 'failed', 'timeout', 'killed', 'cancelled',
] as const satisfies readonly UnifiedTaskStatus[];
export type ExecutionStatusKey = (typeof EXECUTION_STATUS_KEYS)[number];

/**
 * 按统一状态键集收敛执行状态文案表：只保留经 toUnifiedTaskStatus 确认的规范键，
 * 文案逐字沿用传入表（不改 badge/label/color 语义）；未知/原型键 fail-closed 丢弃。
 */
export function buildExecutionStatusLabels(
  labels: Readonly<Record<string, string>>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of EXECUTION_STATUS_KEYS) {
    if (toUnifiedTaskStatus(key) === 'unknown') continue;
    const value = Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : undefined;
    result[key] = typeof value === 'string' ? value : key;
  }
  return result;
}