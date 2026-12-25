/**
 * C9（W26）员工任务板就地更新 —— 纯函数层（无 React / 无 IPC / 无 window）。
 *
 * 后端契约（`employee-task-board.service.ts` 核对）：
 *  · PUT body 只有 `{state, expectedVersion}`，**没有** title/status 顶层字段；
 *  · `state` 是整份 JSON 快照，服务端整体覆盖（不是 merge patch）——所以
 *    这里必须先合并既有 state，再整份提交；
 *  · `expectedVersion` ≥1 时条件更新：0 行 ⇒ 409 `TASK_BOARD_VERSION_CONFLICT`，
 *    成功 version+1，回包是整行（EmployeeTaskBoardItemDto）。
 *
 * 状态词表：后端**没有**枚举校验（state 是自由 JSON），状态语义由本仓
 * `taskboard-progress.ts` 的 STATUS_DEFS 定义（success/succeeded/completed 是
 * 已知终态，pending/queued 是非终态）。故：
 *  · 完成 → state.status = 'completed'（已知终态，显示「已完成」）；
 *  · 打回 → state.status = 'pending'（非终态，显示「排队中」，**不是删除**）；
 *  · 备注 → state.note（一行、去空白、≤200 字符；空 = 清除备注）。
 * 其它 state 字段原样保留（progress/title/sourceSessionId/...）。
 *
 * 版本号：乐观更新先 version+1（与后端「成功即 +1」同形，且能让
 * mergeTaskBoardPage 的「version 大者胜」在轮询回包更旧时保住乐观行）；
 * 失败回滚时用快照还原，但**不覆盖已经到达的更新版本**（并发改动）。
 */

import type { TaskBoardItemView } from './model';

/** 完成后的状态 token（taskboard-progress STATUS_DEFS 的已知终态）。 */
export const TASK_BOARD_DONE_STATUS = 'completed';
/** 打回后的状态 token（非终态；不是删除）。 */
export const TASK_BOARD_REOPEN_STATUS = 'pending';
/** 备注落在 state 的键名。 */
export const TASK_BOARD_NOTE_KEY = 'note';
/** 一行备注的最大长度（超出截断，不拒绝整次提交）。 */
export const MAX_TASK_BOARD_NOTE = 200;

export type TaskBoardEditAction = 'done' | 'reopen' | 'note';

export interface TaskBoardEditInput {
  /** 行 id（TaskBoardItemView.id）。 */
  id: string;
  action: TaskBoardEditAction;
  /** 仅 action='note' 用；空串 = 清除备注。 */
  note?: string;
}

/** 提交给主进程写通道的 patch（与后端 DTO 同形）。 */
export interface TaskBoardPatch {
  state: Record<string, unknown>;
  expectedVersion: number;
}

export interface TaskBoardOptimisticResult {
  /** 新数组（不改原数组；未变的行保持原引用）。 */
  nextItems: TaskBoardItemView[];
  /** 改动前的完整快照（失败回滚用，独立数组）。 */
  rollback: TaskBoardItemView[];
}

export type TaskBoardNow = Date | string | number;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 一行备注：去首尾空白、换行压成空格、≤200 字符；空 → null。 */
export function normalizeTaskBoardNote(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const line = raw.replace(/[\r\n]+/g, ' ').trim();
  if (line === '') return null;
  return line.length > MAX_TASK_BOARD_NOTE ? line.slice(0, MAX_TASK_BOARD_NOTE) : line;
}

function isoNow(now: TaskBoardNow | undefined): string | null {
  if (now === undefined || now === null) return null;
  const date = now instanceof Date ? now : new Date(now);
  const time = date.getTime();
  if (!Number.isFinite(time)) return null;
  return date.toISOString();
}

/**
 * 既有 state + 一次动作 → 新 state（整份快照，其它键原样保留）。
 * 未知动作 / note 动作但 note 不是字符串 → null（不猜、不写）。
 */
export function nextTaskBoardState(
  state: Record<string, unknown> | null | undefined,
  edit: Pick<TaskBoardEditInput, 'action' | 'note'>,
): Record<string, unknown> | null {
  const base: Record<string, unknown> = isRecord(state) ? { ...state } : {};
  if (edit.action === 'done') {
    base.status = TASK_BOARD_DONE_STATUS;
    return base;
  }
  if (edit.action === 'reopen') {
    base.status = TASK_BOARD_REOPEN_STATUS;
    return base;
  }
  if (edit.action === 'note') {
    if (typeof edit.note !== 'string') return null;
    const note = normalizeTaskBoardNote(edit.note);
    if (note === null) {
      delete base[TASK_BOARD_NOTE_KEY];
    } else {
      base[TASK_BOARD_NOTE_KEY] = note;
    }
    return base;
  }
  return null;
}

/**
 * 一次动作 → PUT patch（`{state, expectedVersion}`）。
 *
 * expectedVersion 用当前行的 version（必须 ≥1；缺失/0 → null，调用方应提示
 * 「刷新后重试」而不是拿 0 去撞「新建意图」）。
 */
export function nextTaskBoardPatch(
  item: TaskBoardItemView,
  edit: Pick<TaskBoardEditInput, 'action' | 'note'>,
): TaskBoardPatch | null {
  const state = nextTaskBoardState(item.state, edit);
  if (state === null) return null;
  const expectedVersion = item.version;
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) return null;
  return { state, expectedVersion };
}

/**
 * 乐观更新：按 id 合并一行，version+1，updatedAt=now。
 * 找不到 id / 动作非法 → 返回原样内容的拷贝（nextItems 与 rollback 都是新数组）。
 */
export function applyOptimisticTaskBoard(
  items: readonly TaskBoardItemView[],
  edit: TaskBoardEditInput,
  now?: TaskBoardNow,
): TaskBoardOptimisticResult {
  const rollback = items.slice();
  const at = items.findIndex((item) => item.id === edit.id);
  if (at < 0) return { nextItems: items.slice(), rollback };
  const item = items[at];
  const state = nextTaskBoardState(item.state, edit);
  if (state === null) return { nextItems: items.slice(), rollback };

  const nextVersion = Number.isInteger(item.version) && item.version > 0 ? item.version + 1 : item.version;
  const nextUpdatedAt = isoNow(now) ?? item.updatedAt;
  const optimistic: TaskBoardItemView = {
    ...item,
    state,
    version: nextVersion,
    updatedAt: nextUpdatedAt,
  };
  const nextItems = items.map((row, index) => (index === at ? optimistic : row));
  return { nextItems, rollback };
}

/**
 * 失败回滚：把仍是「本次乐观对象」的行换回 rollback 快照。
 *
 * 不能只看 version：乐观行本来就是 snapshot.version+1，与「并发客户端刚写入的
 * 同版本行」不可区分。这里按**对象身份**判：`optimistic` 是
 * applyOptimisticTaskBoard 产出的 nextItems —— 轮询/其他回包若已用服务端行
 * 替换了它（mergeTaskBoardPage 的 version 大者胜），对象身份就变了，回滚
 * **不再覆盖**那一行（否则就是用旧快照静默盖掉更新的事实）。
 */
export function revertOptimisticTaskBoard(
  items: readonly TaskBoardItemView[],
  rollback: readonly TaskBoardItemView[],
  optimistic: readonly TaskBoardItemView[],
): TaskBoardItemView[] {
  const snapshot = new Map(rollback.map((item) => [item.id, item]));
  const pending = new Set(optimistic.map((item) => item.id));
  const pendingObjects = new Map(optimistic.map((item) => [item.id, item]));
  return items.map((item) => {
    if (!pending.has(item.id) || pendingObjects.get(item.id) !== item) return item;
    return snapshot.get(item.id) ?? item;
  });
}

/** 从错误对象读 HTTP status（主进程回包经 api.ts 挂在 Error 上）。 */
export function taskBoardErrorStatus(err: unknown): number | null {
  if (isRecord(err) && typeof err.status === 'number' && Number.isFinite(err.status)) {
    return err.status;
  }
  return null;
}

/**
 * 是否版本冲突（409）：优先看 status；缺 status 时退回文案匹配
 * （服务端 `TASK_BOARD_VERSION_CONFLICT` 中文/英文文案）。
 */
export function isConflictError(err: unknown): boolean {
  if (taskBoardErrorStatus(err) === 409) return true;
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return /TASK_BOARD_VERSION_CONFLICT|version\s*conflict|版本冲突/i.test(message);
}
