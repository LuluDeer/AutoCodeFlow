/**
 * 命令中心 · 历史执行检索（纯函数）。
 *
 * 数据源是既有 `window.electronAPI.getHistory()`（HistoryPageV2 同一条转发通道），
 * 不新增 IPC。返回形态兼容数组与 `{ records | items }` 信封；字段容错口径与
 * `pages/executor/history-v2-data.ts` 的 normalizeRecord 对齐：缺 executionId 的
 * 行直接丢弃，其余字段做 trim/类型校验，绝不把坏值渲染到面板里。
 */

/** 内存里最多保留的历史执行条数（避免把整页历史塞进命令面板）。 */
export const EXECUTION_RECORD_LIMIT = 20;
/** 一次展示的历史执行结果上限。 */
export const EXECUTION_RESULT_LIMIT = 8;

const MAX_ID = 256;
const MAX_TEXT = 200;

const STATUSES = ['running', 'success', 'failed', 'canceled', 'error', 'unknown'] as const;
export type ExecutionStatus = (typeof STATUSES)[number];

export interface ExecutionRecord {
  executionId: string;
  taskId: string;
  taskName: string;
  status: ExecutionStatus;
  errorMessage?: string;
  startTime?: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function textOf(value: unknown, max: number = MAX_TEXT): string {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  return text.length > max ? text.slice(0, max) : text;
}

function statusOf(value: unknown): ExecutionStatus {
  const raw = textOf(value).toLowerCase();
  return (STATUSES as readonly string[]).includes(raw) ? raw as ExecutionStatus : 'unknown';
}

function timeOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** 数组 / `{records|items}` → 归一后的执行记录（保序、去重、封顶 20）。 */
export function normalizeExecutionHistory(raw: unknown): ExecutionRecord[] {
  const envelope = asRecord(raw);
  const source = Array.isArray(raw)
    ? raw
    : envelope && Array.isArray(envelope.records)
      ? envelope.records
      : envelope && Array.isArray(envelope.items)
        ? envelope.items
        : [];
  const out: ExecutionRecord[] = [];
  const seen = new Set<string>();
  for (const item of source) {
    if (out.length >= EXECUTION_RECORD_LIMIT) break;
    const record = asRecord(item);
    if (!record) continue;
    const executionId = textOf(record.executionId, MAX_ID);
    if (!executionId || seen.has(executionId)) continue;
    seen.add(executionId);
    const taskName = textOf(record.taskName) || textOf(record.projectName) || executionId;
    const errorMessage = textOf(record.errorMessage);
    const startTime = timeOf(record.startTime);
    const entry: ExecutionRecord = {
      executionId,
      taskId: textOf(record.taskId),
      taskName,
      status: statusOf(record.status),
    };
    if (errorMessage) entry.errorMessage = errorMessage;
    if (startTime !== undefined) entry.startTime = startTime;
    out.push(entry);
  }
  return out;
}

/**
 * 历史执行检索：taskName / taskId / executionId / errorMessage 子串匹配。
 * 空查询返回 []（命令中心 home 由既有的 task/file 规则占据），最多返回 `limit` 条。
 */
export function searchExecutions(
  records: readonly ExecutionRecord[],
  query: string,
  limit: number = EXECUTION_RESULT_LIMIT,
): ExecutionRecord[] {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q || !Array.isArray(records)) return [];
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : EXECUTION_RESULT_LIMIT;
  const out: ExecutionRecord[] = [];
  for (const record of records) {
    if (!record || typeof record.executionId !== 'string' || !record.executionId) continue;
    const haystack = [
      record.executionId,
      record.taskId,
      record.taskName,
      record.errorMessage ?? '',
    ].join(' ').toLowerCase();
    if (!haystack.includes(q)) continue;
    out.push(record);
    if (out.length >= cap) break;
  }
  return out;
}

/** 行内错误摘要：单行化 + 截断，避免长堆栈撑破命令面板。 */
export function executionErrorSummary(message: string | undefined, max: number = 96): string {
  const text = String(message ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const cap = Number.isFinite(max) && max > 0 ? Math.floor(max) : 96;
  return text.length > cap ? `${text.slice(0, cap)}…` : text;
}
