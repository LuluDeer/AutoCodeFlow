/**
 * C10 任务板进度：纯函数（无 React / IPC / i18n 运行时依赖，node selftest 可直译）。
 *
 * 后端 task-board 行是「工作事实快照」：state 是自由 JSON，没有固定状态枚举。
 * 本模块只读 state 里已有的字段并派生展示信息；字段缺失一律 null，不补默认值、
 * 不伪造进度/来源。状态词表与任务执行状态（task-execution.entity ExecutionStatus）
 * 对齐：pending / running / waiting / success / failed / timeout / killed / cancelled。
 *
 * 状态只认 state.status（或 state.executionStatus 别名）；没见过的状态原样回显
 * 该 token（label=token、colorKey=neutral、terminal=null）——不把它说成终态，
 * 也不假装认识它。
 */
import type { PagedView, TaskBoardItemView } from './model';

/** 活跃期轻轮询间隔：5s（仅 active 且存在非终态时排下一轮）。 */
export const TASK_BOARD_POLL_MS = 5000;

/** 状态色键，与 renderer/ui Badge 的 tone 同名（neutral/info/success/warning/danger）。 */
export type TaskBoardStatusColorKey = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export type TaskBoardLocale = 'zh' | 'en';

interface TaskBoardStatusDef {
  zh: string;
  en: string;
  colorKey: TaskBoardStatusColorKey;
  terminal: boolean;
}

const STATUS_DEFS: Readonly<Record<string, TaskBoardStatusDef>> = {
  pending: { zh: '排队中', en: 'Queued', colorKey: 'warning', terminal: false },
  queued: { zh: '排队中', en: 'Queued', colorKey: 'warning', terminal: false },
  running: { zh: '运行中', en: 'Running', colorKey: 'info', terminal: false },
  in_progress: { zh: '运行中', en: 'Running', colorKey: 'info', terminal: false },
  waiting: { zh: '等待中', en: 'Waiting', colorKey: 'warning', terminal: false },
  success: { zh: '已完成', en: 'Completed', colorKey: 'success', terminal: true },
  succeeded: { zh: '已完成', en: 'Completed', colorKey: 'success', terminal: true },
  completed: { zh: '已完成', en: 'Completed', colorKey: 'success', terminal: true },
  failed: { zh: '失败', en: 'Failed', colorKey: 'danger', terminal: true },
  error: { zh: '失败', en: 'Failed', colorKey: 'danger', terminal: true },
  timeout: { zh: '已超时', en: 'Timed out', colorKey: 'danger', terminal: true },
  killed: { zh: '已终止', en: 'Stopped', colorKey: 'neutral', terminal: true },
  cancelled: { zh: '已取消', en: 'Cancelled', colorKey: 'neutral', terminal: true },
  canceled: { zh: '已取消', en: 'Cancelled', colorKey: 'neutral', terminal: true },
  aborted: { zh: '已取消', en: 'Cancelled', colorKey: 'neutral', terminal: true },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 状态归一：trim + 小写；非字符串/空串 → null（不补默认状态）。 */
export function normalizeTaskBoardStatus(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  return value === '' ? null : value;
}

function statusDef(status: string | null): TaskBoardStatusDef | null {
  if (status === null) return null;
  if (!Object.prototype.hasOwnProperty.call(STATUS_DEFS, status)) return null;
  return STATUS_DEFS[status];
}

/** 人话标签；没见过的非空 token 原样回显；无状态 → null。 */
export function taskBoardStatusLabel(
  status: string | null,
  locale: TaskBoardLocale = 'zh',
): string | null {
  if (status === null) return null;
  const def = statusDef(status);
  return def ? def[locale] : status;
}

/** 状态色键；未知但存在的 token → neutral；无状态 → null。 */
export function taskBoardStatusColorKey(status: string | null): TaskBoardStatusColorKey | null {
  if (status === null) return null;
  return statusDef(status)?.colorKey ?? 'neutral';
}

/** true=已知终态；false=已知非终态；null=没字段或没见过的状态（不猜）。 */
export function taskBoardStatusTerminal(status: string | null): boolean | null {
  if (status === null) return null;
  const def = statusDef(status);
  return def ? def.terminal : null;
}

export function isTerminalTaskBoardStatus(status: string | null | undefined): boolean {
  return taskBoardStatusTerminal(normalizeTaskBoardStatus(status)) === true;
}

export interface TaskBoardProgressView {
  id: string;
  entityType: string;
  entityId: string;
  /** state.title/name/taskName/subject 的第一个非空字符串；没有 → null。 */
  title: string | null;
  /** 归一后的原始状态 token（小写）；无状态字段 → null。 */
  status: string | null;
  /** 人话标签；未知 token 原样回显；无状态 → null。 */
  statusLabel: string | null;
  statusColorKey: TaskBoardStatusColorKey | null;
  /** 已知终态 true / 已知非终态 false / 未知或缺失 null。 */
  terminal: boolean | null;
  updatedAt: string | null;
  sourceSessionId: string | null;
  version: number | null;
  errorMessage: string | null;
  progressPercent: number | null;
  /** 行备注（state.note/remark/memo 的第一个非空字符串，≤200 字符）；无 → null。 */
  note: string | null;
}

function firstText(state: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = state[key];
    if (typeof value === 'string') {
      const text = value.trim();
      if (text !== '') return text;
    }
  }
  return null;
}

/**
 * 后端 task-board 行（已由 normalizeTaskBoardItem 归一）→ 进度视图。
 *
 * 只读 state 里的既有键：status/executionStatus（状态）、title/name/taskName/subject
 * （标题）、sourceSessionId/source_session_id/sessionId/agentSessionId（来源会话）、
 * errorMessage/error/failureReason（失败文案）、progress（0–100 数值百分比）。
 * 字段缺失或类型不对 → null，绝不补 0/空串/默认状态。
 */
export function toTaskBoardProgressView(
  item: TaskBoardItemView,
  locale: TaskBoardLocale = 'zh',
): TaskBoardProgressView {
  const state = isRecord(item.state) ? item.state : {};
  const status = normalizeTaskBoardStatus(firstText(state, ['status', 'executionStatus']));
  const progress = state.progress;
  const updatedAt =
    typeof item.updatedAt === 'string' && item.updatedAt.trim() !== '' ? item.updatedAt : null;
  return {
    id: item.id,
    entityType: item.entityType,
    entityId: item.entityId,
    title: firstText(state, ['title', 'name', 'taskName', 'subject']),
    status,
    statusLabel: taskBoardStatusLabel(status, locale),
    statusColorKey: taskBoardStatusColorKey(status),
    terminal: taskBoardStatusTerminal(status),
    updatedAt,
    sourceSessionId: firstText(state, [
      'sourceSessionId',
      'source_session_id',
      'sessionId',
      'agentSessionId',
    ]),
    version: typeof item.version === 'number' && Number.isFinite(item.version) ? item.version : null,
    errorMessage: firstText(state, ['errorMessage', 'error', 'failureReason']),
    progressPercent:
      typeof progress === 'number' && Number.isFinite(progress) && progress >= 0 && progress <= 100
        ? progress
        : null,
    note: firstText(state, ['note', 'remark', 'memo'])?.slice(0, 200) ?? null,
  };
}

export function mapTaskBoardProgress(
  items: readonly TaskBoardItemView[],
  locale: TaskBoardLocale = 'zh',
): TaskBoardProgressView[] {
  return items.map((item) => toTaskBoardProgressView(item, locale));
}

/**
 * 合并任务板页：按 id 去重；prev 的顺序稳定保留（新 id 按 next 顺序追加在后），
 * 同 id 取 version 更大的快照（version 相同用后到的 next）。
 * total 取 next 的权威总数，且不小于可见行数；next 缺失时退回 prev。
 */
export function mergeTaskBoardPage(
  prev: PagedView<TaskBoardItemView> | null | undefined,
  next: PagedView<TaskBoardItemView> | null | undefined,
): PagedView<TaskBoardItemView> {
  const merged: TaskBoardItemView[] = [];
  const indexById = new Map<string, number>();
  for (const item of [...(prev?.items ?? []), ...(next?.items ?? [])]) {
    const at = indexById.get(item.id);
    if (at === undefined) {
      indexById.set(item.id, merged.length);
      merged.push(item);
    } else if (item.version >= merged[at].version) {
      merged[at] = item;
    }
  }
  const declaredTotal = next ? next.total : (prev?.total ?? 0);
  const total = Number.isFinite(declaredTotal) ? Math.max(declaredTotal, merged.length) : merged.length;
  return { items: merged, total };
}

export interface TaskBoardPollInput {
  /** 面板是否处于活跃期（EmployeeModule active；可再与「会话运行中」相与）。 */
  active: boolean;
  /** 当前板行的 state.status 列表（可为 null/undefined；没有状态的行不算活跃）。 */
  lastStatuses: ReadonlyArray<string | null | undefined>;
}

/**
 * 轮询建议：仅 active 且至少有一行「已知非终态 / 未知状态」→ true；
 * 非 active、空板、全终态、或行上没有状态字段（静止）→ false。
 * 未知状态按非终态对待（宁可轻轮询，不把未知当完成）。
 */
export function shouldPollTaskBoard({ active, lastStatuses }: TaskBoardPollInput): boolean {
  if (!active || !Array.isArray(lastStatuses)) return false;
  return lastStatuses.some((status) => {
    const normalized = normalizeTaskBoardStatus(status);
    return normalized !== null && taskBoardStatusTerminal(normalized) !== true;
  });
}

/** 直接给调度用的建议：需要轮询 → 5000ms，否则 null（不排定时器）。 */
export function taskBoardPollDelayMs(input: TaskBoardPollInput): number | null {
  return shouldPollTaskBoard(input) ? TASK_BOARD_POLL_MS : null;
}
