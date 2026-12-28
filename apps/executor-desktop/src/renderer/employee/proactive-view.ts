/**
 * C3 员工主动汇报读面的视图模型与纯函数（无 React / 无 IPC / 无 window）。
 *
 * 后端契约（employee-proactive.dto.ts）：
 *  - reports 信封 `{ data: item[], total, page, pageSize }`；
 *    item `{ id, signal, reportClass, subjectId|null, title, body, status,
 *            suppressReason|null, createdAt }`；
 *  - mute `{ employeeId, muted, updatedAt|null }`。
 *
 * 未读口径：本机只记「上次已读的 report id」（localStorage，按员工分键）。
 * 列表按后端顺序（新 → 旧）——位于锚点之前的「已发送」行才算未读；
 * 被抑制行（限流 / 静音）照常展示，但不计入未读（静音后只落记录，不提醒）。
 * 形状非法一律 null（UI 显式报错），绝不伪造空列表或默认状态。
 */
import { tProactive } from './proactive-texts';

/** 与后端 EmployeeProactiveReportQueryDto.status 同源。 */
export const PROACTIVE_REPORT_STATUSES = [
  'sent',
  'suppressed_rate_limited',
  'suppressed_muted',
] as const;

export type ProactiveReportStatus = (typeof PROACTIVE_REPORT_STATUSES)[number] | 'unknown';

export type ProactiveReportFilter = 'all' | 'unread' | 'suppressed';

/** 抑制行一律中性色（不冒充已送达）；只有已发送用 success。 */
export type ProactiveStatusTone = 'success' | 'neutral';

export interface ProactiveReportView {
  id: string;
  signal: string;
  reportClass: string;
  subjectId: string | null;
  title: string;
  body: string;
  status: ProactiveReportStatus;
  statusLabel: string;
  /** 是否被抑制（限流 / 静音）。 */
  suppressed: boolean;
  suppressReason: string | null;
  createdAt: string | null;
}

export interface ProactiveReportPage {
  items: ProactiveReportView[];
  total: number;
}

export interface ProactiveMuteView {
  employeeId: string;
  muted: boolean;
  updatedAt: string | null;
}

export interface ProactiveSummary {
  total: number;
  sent: number;
  suppressed: number;
  unread: number;
}

export const PROACTIVE_LAST_READ_KEY_PREFIX = 'acf.employee.proactive.lastRead.';

/** 只依赖 getItem/setItem 的最小存储面（selftest 可注入假实现）。 */
export interface ProactiveReadStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function optionalText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function isProactiveReportStatus(value: unknown): value is ProactiveReportStatus {
  return (
    typeof value === 'string' &&
    (PROACTIVE_REPORT_STATUSES as readonly string[]).includes(value)
  );
}

/** 状态标签（未知状态不假装已知）。 */
export function proactiveStatusLabel(status: string): string {
  switch (status) {
    case 'sent':
      return tProactive('proactive.status.sent');
    case 'suppressed_rate_limited':
      return tProactive('proactive.status.rateLimited');
    case 'suppressed_muted':
      return tProactive('proactive.status.muted');
    default:
      return tProactive('proactive.status.unknown');
  }
}

/** 已发送 → success；抑制行 / 未知 → neutral。 */
export function proactiveStatusTone(status: string): ProactiveStatusTone {
  return status === 'sent' ? 'success' : 'neutral';
}

export function normalizeProactiveReport(
  row: Record<string, unknown>,
): ProactiveReportView | null {
  const id = text(row.id);
  if (!id) return null;
  const rawStatus = row.status;
  const status: ProactiveReportStatus = isProactiveReportStatus(rawStatus)
    ? rawStatus
    : 'unknown';
  return {
    id,
    signal: optionalText(row.signal),
    reportClass: optionalText(row.reportClass),
    subjectId: text(row.subjectId),
    title: text(row.title) ?? tProactive('proactive.report.untitled'),
    body: optionalText(row.body),
    status,
    statusLabel: proactiveStatusLabel(status),
    suppressed:
      status === 'suppressed_rate_limited' || status === 'suppressed_muted',
    suppressReason: text(row.suppressReason),
    createdAt: text(row.createdAt),
  };
}

/** 裸四键信封 {data,total,page,pageSize}；形状非法 → null（不伪造空列表）。 */
export function normalizeProactiveReportPage(raw: unknown): ProactiveReportPage | null {
  if (!isRecord(raw) || !Array.isArray(raw.data)) return null;
  const items: ProactiveReportView[] = [];
  for (const row of raw.data) {
    if (!isRecord(row)) continue;
    const view = normalizeProactiveReport(row);
    if (view) items.push(view);
  }
  const total =
    typeof raw.total === 'number' && Number.isFinite(raw.total) && raw.total >= 0
      ? raw.total
      : items.length;
  return { items, total };
}

/** GET/PUT mute 回执归一：muted 必须是布尔，缺 employeeId 的坏形状 → null。 */
export function normalizeProactiveMute(raw: unknown): ProactiveMuteView | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.muted !== 'boolean') return null;
  const employeeId = text(raw.employeeId);
  if (!employeeId) return null;
  return {
    employeeId,
    muted: raw.muted,
    updatedAt: text(raw.updatedAt),
  };
}

/** 静音开关旁的状态文案（muted=true 已静音 / false 接收提醒）。 */
export function proactiveMuteLabel(muted: boolean): string {
  return muted ? tProactive('proactive.mute.on') : tProactive('proactive.mute.off');
}

export function proactiveLastReadKey(employeeId: string): string {
  return `${PROACTIVE_LAST_READ_KEY_PREFIX}${employeeId}`;
}

/** 上次已读 report id 的形状校验（空 / 超长 / 非字符串 → null）。 */
export function parseLastReadId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const id = raw.trim();
  if (!id || id.length > 120) return null;
  return id;
}

function defaultReadStorage(): ProactiveReadStorage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

/** 读上次已读锚点：localStorage 任何异常（隐私模式 / 配额 / 损坏）都静默降级 null。 */
export function readProactiveLastReadId(
  employeeId: string,
  storage?: ProactiveReadStorage | null,
): string | null {
  try {
    const store = storage === undefined ? defaultReadStorage() : storage;
    if (!store) return null;
    return parseLastReadId(store.getItem(proactiveLastReadKey(employeeId)));
  } catch {
    return null;
  }
}

/** 写上次已读锚点：只写合法 id；任何异常都吞掉并返回 false（不影响读面）。 */
export function writeProactiveLastReadId(
  employeeId: string,
  reportId: string,
  storage?: ProactiveReadStorage | null,
): boolean {
  const id = parseLastReadId(reportId);
  if (!id) return false;
  try {
    const store = storage === undefined ? defaultReadStorage() : storage;
    if (!store) return false;
    store.setItem(proactiveLastReadKey(employeeId), id);
    return true;
  } catch {
    return false;
  }
}

/**
 * 未读 report id（按列表顺序）：锚点之前的「已发送」行。
 *  - 没有锚点（首次）→ 当前列表里全部已发送行；
 *  - 锚点不在当前页（已翻页 / 被清理）→ 保守视作全部已发送未读；
 *  - 锚点是第一行 → 没有未读。
 * 抑制行（限流 / 静音）永远不计未读——它们没有推送。
 */
export function unreadProactiveIds(
  items: ProactiveReportView[],
  lastReadId: string | null,
): string[] {
  const anchor = parseLastReadId(lastReadId);
  let candidates = items;
  if (anchor) {
    const index = items.findIndex((item) => item.id === anchor);
    if (index >= 0) candidates = items.slice(0, index);
  }
  return candidates.filter((item) => item.status === 'sent').map((item) => item.id);
}

export function unreadProactiveCount(
  items: ProactiveReportView[],
  lastReadId: string | null,
): number {
  return unreadProactiveIds(items, lastReadId).length;
}

/** 摘要：总数 / 已发送 / 已抑制 / 未读（空列表 → 全 0）。 */
export function summarizeProactiveReports(
  items: ProactiveReportView[],
  lastReadId: string | null,
): ProactiveSummary {
  let sent = 0;
  let suppressed = 0;
  for (const item of items) {
    if (item.status === 'sent') sent += 1;
    else if (item.suppressed) suppressed += 1;
  }
  return {
    total: items.length,
    sent,
    suppressed,
    unread: unreadProactiveIds(items, lastReadId).length,
  };
}

export function filterProactiveReports(
  items: ProactiveReportView[],
  filter: ProactiveReportFilter,
  lastReadId: string | null,
): ProactiveReportView[] {
  if (filter === 'unread') {
    const unread = new Set(unreadProactiveIds(items, lastReadId));
    return items.filter((item) => unread.has(item.id));
  }
  if (filter === 'suppressed') return items.filter((item) => item.suppressed);
  return items;
}

/** 只取最近 limit 条（默认 5）；limit 非法回落默认值。 */
export function recentProactiveReports(
  items: ProactiveReportView[],
  limit = 5,
): ProactiveReportView[] {
  const n =
    typeof limit === 'number' && Number.isFinite(limit) && limit > 0
      ? Math.floor(limit)
      : 5;
  return items.slice(0, n);
}
