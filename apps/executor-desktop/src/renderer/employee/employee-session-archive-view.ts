/**
 * C2 员工会话归档 —— 渲染层纯函数（不 import React / window，可裸 Node 自检）。
 *
 * 对齐后端 EmployeeSessionArchiveDto / EmployeeSessionArchiveListDto：
 *   {id, employeeId, cloneId, userId, sessionId, threadId, summary, archivedAt, createdAt}
 *   {data, total, page, pageSize}
 *
 * 纪律：
 *  - 视图模型：坏行丢弃、整体形状不对返回 null；不伪造空列表；
 *  - 取消归档走 DELETE /:id（后端删除归档记录）；这里只做纯函数归一/集合，
 *    不在这里发请求，也不做批量语义；
 *  - 归档行没有 title 字段：标题取「已加载会话的 title」或 summary 首行，
 *    都拿不到时由调用方用短 session id 兜底（不编造标题）。
 */
import { sessionShortId } from './employee-session-search-view';

export const SESSION_ARCHIVE_PAGE_SIZE = 20;

export interface EmployeeSessionArchiveView {
  id: string;
  employeeId: string;
  cloneId: string | null;
  userId: number | null;
  sessionId: string;
  threadId: string;
  summary: string;
  archivedAt: string;
  createdAt: string;
}

export interface EmployeeSessionArchivePageView {
  items: EmployeeSessionArchiveView[];
  total: number;
  page: number;
  pageSize: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeEmployeeSessionArchiveView(
  raw: unknown,
): EmployeeSessionArchiveView | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const employeeId = typeof raw.employeeId === 'string' ? raw.employeeId.trim() : '';
  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId.trim() : '';
  const threadId = typeof raw.threadId === 'string' ? raw.threadId.trim() : '';
  const summary = typeof raw.summary === 'string' ? raw.summary : '';
  const archivedAt = typeof raw.archivedAt === 'string' ? raw.archivedAt : '';
  const createdAt = typeof raw.createdAt === 'string' ? raw.createdAt : '';
  if (!id || !employeeId || !sessionId || !threadId || !archivedAt || !createdAt) return null;
  return {
    id,
    employeeId,
    cloneId: typeof raw.cloneId === 'string' ? raw.cloneId : null,
    userId:
      typeof raw.userId === 'number' && Number.isFinite(raw.userId) ? raw.userId : null,
    sessionId,
    threadId,
    summary,
    archivedAt,
    createdAt,
  };
}

/** 归档列表信封 {data,total,page,pageSize} → 视图；坏形状 null。 */
export function normalizeEmployeeSessionArchivePage(
  raw: unknown,
): EmployeeSessionArchivePageView | null {
  if (!isRecord(raw) || !Array.isArray(raw.data)) return null;
  const items: EmployeeSessionArchiveView[] = [];
  for (const row of raw.data) {
    const view = normalizeEmployeeSessionArchiveView(row);
    if (view) items.push(view);
  }
  const total =
    typeof raw.total === 'number' && Number.isFinite(raw.total) && raw.total >= 0
      ? Math.trunc(raw.total)
      : items.length;
  const page =
    typeof raw.page === 'number' && Number.isFinite(raw.page) && raw.page >= 1
      ? Math.trunc(raw.page)
      : 1;
  const pageSize =
    typeof raw.pageSize === 'number' && Number.isFinite(raw.pageSize) && raw.pageSize >= 1
      ? Math.trunc(raw.pageSize)
      : SESSION_ARCHIVE_PAGE_SIZE;
  return { items, total, page, pageSize };
}

/** 已归档 threadId 列表（历史行徽标按 threadId 匹配）。 */
export function archivedThreadIdsOf(
  archives: readonly EmployeeSessionArchiveView[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const archive of archives) {
    if (seen.has(archive.threadId)) continue;
    seen.add(archive.threadId);
    out.push(archive.threadId);
  }
  return out;
}

/** 已归档 sessionId 列表（缺 threadId 的旧数据可退而按 sessionId 匹配）。 */
export function archivedSessionIdsOf(
  archives: readonly EmployeeSessionArchiveView[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const archive of archives) {
    if (seen.has(archive.sessionId)) continue;
    seen.add(archive.sessionId);
    out.push(archive.sessionId);
  }
  return out;
}

/**
 * 归档行展示标题：优先已加载会话的 title，其次 summary 首行；都没有 → null
 * （组件用「会话 <短 id>」兜底，不编造）。
 */
export function archiveDisplayTitle(
  archive: EmployeeSessionArchiveView,
  sessionTitles?: Readonly<Record<string, string | null | undefined>>,
): string | null {
  const fromSession = sessionTitles?.[archive.sessionId];
  if (typeof fromSession === 'string' && fromSession.trim()) return fromSession.trim();
  const firstLine = archive.summary.split(/\r?\n/, 1)[0]?.trim() ?? '';
  return firstLine ? firstLine.slice(0, 120) : null;
}

/** 归档行短 id（展示兜底用）。 */
export function archiveShortId(archive: EmployeeSessionArchiveView): string {
  return sessionShortId(archive.sessionId);
}
