/**
 * 数字员工模块桥封装（ADR-054 一期）。
 *
 * 纪律与 acf-console/api.ts 一致：调用前 typeof 守卫，缺方法/信封非法/
 * IPC reject 一律归一成 Error 交页面原位渲染，绝不炸整棵树；
 * 服务端错误脱敏后原样透传（主进程已脱敏），不重试、不伪造空列表。
 * 登录态复用 acf-console 通道（getSession），不新开登录表单。
 */
import { ipcErrorMessage } from '../ipc-error';
import {
  normalizeReadCursorView,
  type ReadCursorView,
} from './employee-read-cursor';
import { getSession as consoleGetSession } from '../acf-console/api';
import type { AcfSessionView } from '../acf-console/types';
import {
  normalizeAccessRequest,
  normalizeDirectoryEmployee,
  normalizeEmployee,
  normalizeEmployeeMemory,
  normalizePaged,
  normalizePendingApprovals,
  normalizeSessionArtifact,
  normalizeSessionDetail,
  normalizeTaskBoardItem,
  startedSessionId,
  type AccessRequestView,
  type DirectoryEmployeeView,
  type EmployeeArtifactView,
  type EmployeeMemoryView,
  type EmployeeView,
  type PagedView,
  type PendingApprovalView,
  type SessionDetailView,
  type TaskBoardItemView,
} from './model';
import { tEmployee } from './texts';
import type { TaskBoardPatch } from './taskboard-edit';
import { tSessionSearch } from './employee-session-search-texts';
import {
  employeeIdFromSessionDetail,
  normalizeSessionSearchResult,
  prepareSessionSearchInput,
  type EmployeeSessionSearchInput,
  type EmployeeSessionSearchResultView,
} from './employee-session-search-view';
import {
  normalizeEmployeeSessionArchivePage,
  normalizeEmployeeSessionArchiveView,
  type EmployeeSessionArchivePageView,
  type EmployeeSessionArchiveView,
} from './employee-session-archive-view';
import {
  normalizeSessionPage,
  SESSION_PAGE_SIZE,
  type SessionPageInput,
  type SessionPageView,
} from './session-paging';
import {
  normalizeApprovalHistoryView,
  type SessionApprovalHistoryRow,
} from './session-approval-history-view';
import {
  normalizeEmployeeSessionTitleView,
  type EmployeeSessionTitleView,
} from './session-title';

type InvokeFn = (...args: unknown[]) => Promise<unknown>;

function bridge(): Record<string, unknown> | null {
  if (typeof window === 'undefined') return null;
  const host = (window as unknown as { electronAPI?: { acfConsole?: Record<string, unknown> } })
    .electronAPI;
  return host?.acfConsole ?? null;
}

function requireFn(name: string): InvokeFn {
  const fn = bridge()?.[name];
  if (typeof fn !== 'function') throw new Error(tEmployee('employee.error.bridgeMissing'));
  return fn as InvokeFn;
}

const INTERNAL_CODES = new Set(['acf_console_failed', 'local_agent_failed']);

/** 内部兜底码收敛为通用文案；业务错误原样透传。 */
export function employeeErrorMessage(err: unknown): string {
  const message = ipcErrorMessage(err).trim();
  if (message === '' || INTERNAL_CODES.has(message)) return tEmployee('employee.error.generic');
  return message;
}

/**
 * 桥回包失败 → Error，并把 preload 透传的 `status` 挂在错误对象上
 * （C9：409 版本冲突要能被 isConflictError 识别，不能只剩一句文案）。
 */
function bridgeFailure(message: string, status: unknown): Error {
  const err = new Error(message) as Error & { status?: number };
  if (typeof status === 'number' && Number.isFinite(status)) err.status = status;
  return err;
}

async function callData(name: string, args: unknown[]): Promise<unknown> {
  const fn = requireFn(name);
  let raw: unknown;
  try {
    raw = await fn(...args);
  } catch (err) {
    throw new Error(employeeErrorMessage(err));
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const env = raw as { ok?: unknown; data?: unknown; error?: unknown; status?: unknown };
    if (env.ok === true) return env.data;
    if (env.ok === false) {
      throw bridgeFailure(
        typeof env.error === 'string' && env.error.trim()
          ? employeeErrorMessage(new Error(env.error))
          : tEmployee('employee.error.generic'),
        env.status,
      );
    }
  }
  throw new Error(tEmployee('employee.error.badShape'));
}

function paged<T>(raw: unknown, item: Parameters<typeof normalizePaged<T>>[1]): PagedView<T> {
  const view = normalizePaged(raw, item);
  if (!view) throw new Error(tEmployee('employee.error.badShape'));
  return view;
}

/** 登录态：复用 acf-console 通道，未登录返回 null。 */
export async function getEmployeeSession(): Promise<AcfSessionView | null> {
  return consoleGetSession();
}

export async function listMyEmployees(): Promise<PagedView<EmployeeView>> {
  return paged(await callData('employeeList', [{ page: 1, pageSize: 100 }]), normalizeEmployee);
}

export async function listDirectory(q: string): Promise<PagedView<DirectoryEmployeeView>> {
  const input: Record<string, unknown> = { page: 1, pageSize: 100 };
  if (q.trim()) input.q = q.trim();
  return paged(await callData('employeeDirectory', [input]), normalizeDirectoryEmployee);
}

export async function setFavorite(employeeId: string, favorite: boolean): Promise<void> {
  await callData('employeeSetFavorite', [{ employeeId, favorite }]);
}

export async function listAccessRequests(): Promise<PagedView<AccessRequestView>> {
  return paged(
    await callData('employeeListAccessRequests', [{ page: 1, pageSize: 100 }]),
    normalizeAccessRequest,
  );
}

export async function createAccessRequest(employeeId: string, reason: string): Promise<void> {
  const input: Record<string, unknown> = { employeeId };
  if (reason.trim()) input.reason = reason.trim();
  await callData('employeeCreateAccessRequest', [input]);
}

export async function cancelAccessRequest(requestId: string): Promise<void> {
  await callData('employeeCancelAccessRequest', [{ requestId }]);
}

/**
 * 该员工的会话历史（C9：page/pageSize 透传给后端既有分页）。
 * 省略入参时沿用旧口径 page 1 / pageSize 50；返回信封显式带 page/pageSize，
 * 供 hook 判断「还有下一页」，不再由渲染层猜。
 */
export async function listSessions(
  employeeId: string,
  input?: SessionPageInput,
): Promise<SessionPageView> {
  const page = input?.page ?? 1;
  const pageSize = input?.pageSize ?? SESSION_PAGE_SIZE;
  const view = normalizeSessionPage(
    await callData('employeeListSessions', [{ employeeId, page, pageSize }]),
    { page, pageSize },
  );
  if (!view) throw new Error(tEmployee('employee.error.badShape'));
  return view;
}

/**
 * C1：跨员工会话的消息全文检索（走新桥 `employeeSessionSearch`）。
 * q 去空白后为空 → 直接报错不发请求；limit 钳 1..50；cursor 原样透传。
 */
export async function searchEmployeeSessionMessages(
  input: EmployeeSessionSearchInput,
): Promise<EmployeeSessionSearchResultView> {
  const prepared = prepareSessionSearchInput(input);
  if (!prepared) throw new Error(tSessionSearch('search.noQuery'));
  const view = normalizeSessionSearchResult(await callData('employeeSessionSearch', [prepared]));
  if (!view) throw new Error(tEmployee('employee.error.badShape'));
  return view;
}

/**
 * C1：搜索命中只有 sessionId —— 从会话详情原始响应解析 employeeId
 * （`session.contextJson.employeeId`，employee_chat 建会话时服务端写入）。
 * 取不到 → null；调用方必须给明确提示且不得跳转。
 */
export async function resolveEmployeeSessionEmployeeId(
  sessionId: string,
): Promise<string | null> {
  const raw = await callData('employeeSessionDetail', [{ sessionId }]);
  return employeeIdFromSessionDetail(raw);
}

/** C2：归档一个自己的员工线程（threadId 必填；summary 省略由后端生成确定性摘要）。 */
export async function archiveEmployeeSession(
  threadId: string,
  summary?: string,
): Promise<EmployeeSessionArchiveView> {
  const input: Record<string, unknown> = { threadId };
  if (typeof summary === 'string' && summary.trim()) input.summary = summary.trim();
  const view = normalizeEmployeeSessionArchiveView(
    await callData('employeeSessionArchiveCreate', [input]),
  );
  if (!view) throw new Error(tEmployee('employee.error.badShape'));
  return view;
}

/** C2：我的员工会话归档列表（可按 employeeId 过滤；可按员工/分页查看）。 */
export async function listEmployeeSessionArchives(
  employeeId?: string,
  page?: number,
  pageSize?: number,
): Promise<EmployeeSessionArchivePageView> {
  const input: Record<string, unknown> = {};
  if (employeeId) input.employeeId = employeeId;
  if (typeof page === 'number') input.page = page;
  if (typeof pageSize === 'number') input.pageSize = pageSize;
  const view = normalizeEmployeeSessionArchivePage(
    await callData('employeeSessionArchiveList', [input]),
  );
  if (!view) throw new Error(tEmployee('employee.error.badShape'));
  return view;
}

/** C2：归档详情（他人线程与不存在同形 404，错误文案原样透传）。 */
export async function getEmployeeSessionArchive(
  id: string,
): Promise<EmployeeSessionArchiveView> {
  const view = normalizeEmployeeSessionArchiveView(
    await callData('employeeSessionArchiveGet', [{ id }]),
  );
  if (!view) throw new Error(tEmployee('employee.error.badShape'));
  return view;
}

/**
 * C2：取消归档（DELETE /:id，走主进程 `employeeSessionArchiveDelete` 桥）。
 * 成功返回被删归档行；失败抛 Error（404 与无权同形，文案原样可读）。
 * 取消归档只删归档记录，线程/会话本体保留，可再次归档。
 */
export async function deleteEmployeeSessionArchive(
  id: string,
): Promise<EmployeeSessionArchiveView> {
  const view = normalizeEmployeeSessionArchiveView(
    await callData('employeeSessionArchiveDelete', [{ id }]),
  );
  if (!view) throw new Error(tEmployee('employee.error.badShape'));
  return view;
}

export async function getTaskBoard(employeeId: string): Promise<PagedView<TaskBoardItemView>> {
  return paged(
    await callData('employeeTaskBoard', [{ employeeId, page: 1, pageSize: 50 }]),
    normalizeTaskBoardItem,
  );
}

/**
 * C9：就地更新一条任务板事实（PUT，乐观锁）。patch 是后端 DTO 的实际形状：
 * `{state, expectedVersion}`（state 是整份 JSON 快照，调用侧先合并再提交）。
 * 失败抛 Error；409 版本冲突时 err.status === 409（见 bridgeFailure）。
 */
export async function upsertTaskBoardItem(
  employeeId: string,
  entityType: string,
  entityId: string,
  patch: TaskBoardPatch,
): Promise<TaskBoardItemView> {
  const input = {
    employeeId,
    entityType,
    entityId,
    patch: { state: patch.state, expectedVersion: patch.expectedVersion },
  };
  const raw = await callData('employeeTaskBoardUpsert', [input]);
  const row =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const view = row ? normalizeTaskBoardItem(row) : null;
  if (!view) throw new Error(tEmployee('employee.error.badShape'));
  return view;
}

/** 本人员工会话的云端产物（只读；无既有下载桥，列表给路径 + 复制）。 */
export async function listSessionArtifacts(
  sessionId: string,
): Promise<PagedView<EmployeeArtifactView>> {
  return paged(
    await callData('employeeSessionArtifacts', [{ sessionId, page: 1, pageSize: 50 }]),
    normalizeSessionArtifact,
  );
}

/** 本人可见的员工四域记忆聚合（只读；scope 省略由后端返回四域聚合）。 */
export async function listEmployeeMemories(
  employeeId: string,
): Promise<PagedView<EmployeeMemoryView>> {
  return paged(
    await callData('employeeMemories', [{ employeeId, page: 1, pageSize: 50 }]),
    normalizeEmployeeMemory,
  );
}

/** 开会话：nodeId 由主进程注入，渲染层只给 employeeId/prompt。返回 sessionId。 */
export async function startSession(employeeId: string, prompt: string): Promise<string> {
  const raw = await callData('startEmployeeSession', [{ employeeId, prompt }]);
  const sessionId = startedSessionId(raw);
  if (!sessionId) throw new Error(tEmployee('employee.error.badShape'));
  return sessionId;
}

export async function getSessionDetail(sessionId: string): Promise<SessionDetailView> {
  const view = normalizeSessionDetail(await callData('employeeSessionDetail', [{ sessionId }]));
  if (!view) throw new Error(tEmployee('employee.error.badShape'));
  return view;
}

/**
 * R81-V1（D-8）：读取当前登录主体在该会话的读位点与未读数。
 * 响应形状不认识 ⇒ null（调用方按「未知」处理，不伪造 0）。
 */
export async function getSessionReadCursor(sessionId: string): Promise<ReadCursorView | null> {
  const raw = await callData('employeeReadCursorGet', [{ sessionId }]);
  return normalizeReadCursorView(raw);
}

/**
 * R81-V1（D-8）：把读位点推进到 seq（服务端 GREATEST 单调、幂等）。
 * 失败会 throw —— 调用方必须忽略失败且不得阻塞 UI（已读确认是尽力而为）。
 */
export async function ackSessionReadCursor(
  sessionId: string,
  seq: number,
): Promise<ReadCursorView | null> {
  const raw = await callData('employeeReadCursorAck', [{ sessionId, seq }]);
  return normalizeReadCursorView(raw);
}

/**
 * 追加一条用户消息。
 *
 * C6：`clientMessageId` 是**发送幂等键**（1..64，`[A-Za-z0-9_-]`）。同一次发送的重试
 * 必须传同一个值——服务端据此只落一条用户消息、只续跑一轮。缺省不传 = 不做幂等
 * （与旧行为逐字一致）。
 *
 * 注意：本字段要到达后端，还依赖 preload/main 的两跳透传（`employeeSendMessage` 与
 * `sendEmployeeSessionMessage` 目前只转发 sessionId/content/mode）；未接线前这里传的键
 * 会被丢弃，行为退化为旧版非幂等发送。
 */
export async function sendMessage(
  sessionId: string,
  content: string,
  clientMessageId?: string | null,
): Promise<void> {
  const key = typeof clientMessageId === 'string' ? clientMessageId.trim() : '';
  await callData('employeeSendMessage', [
    { sessionId, content, ...(key ? { clientMessageId: key } : {}) },
  ]);
}

export async function cancelSession(sessionId: string): Promise<void> {
  await callData('employeeCancelSession', [{ sessionId }]);
}

/**
 * C3：重命名会话标题（主进程 PATCH /api/agent/session-title/:sessionId）。
 * 成功返回后端视图 `{title,titleSource:'user',titleGeneratedAt}`；坏形状抛
 * 「响应格式异常」而不是伪造标题。校验/trim 在调用方（hook）与主进程各做一次。
 */
export async function setEmployeeSessionTitle(
  sessionId: string,
  title: string,
): Promise<EmployeeSessionTitleView> {
  const view = normalizeEmployeeSessionTitleView(
    await callData('employeeSessionTitleSet', [{ sessionId, title }]),
  );
  if (!view) throw new Error(tEmployee('employee.error.badShape'));
  return view;
}

/**
 * C3：重新生成自动标题（主进程 POST /api/agent/session-title/:sessionId/regenerate）。
 * 后端在 `titleSource === 'user'` 时原样返回当前视图（不覆盖手工标题）——
 * 渲染层据此隐藏入口，本函数不额外拦截。
 */
export async function regenerateEmployeeSessionTitle(
  sessionId: string,
): Promise<EmployeeSessionTitleView> {
  const view = normalizeEmployeeSessionTitleView(
    await callData('employeeSessionTitleRegenerate', [{ sessionId }]),
  );
  if (!view) throw new Error(tEmployee('employee.error.badShape'));
  return view;
}

export async function steerSession(sessionId: string, content: string): Promise<void> {
  await callData('employeeSteerSession', [{ sessionId, content }]);
}

export async function listSessionApprovals(sessionId: string): Promise<PendingApprovalView[]> {
  const view = normalizePendingApprovals(await callData('listPendingApprovals', [100]), sessionId);
  if (!view) throw new Error(tEmployee('employee.error.badShape'));
  return view;
}

/**
 * C9：本会话**全部**审批行（含已决）。与 listSessionApprovals（待办，来自
 * `/agent/approvals/pending` 再按会话过滤）是两条不同的面：待办回答「还要我点什么」，
 * 这条回答「当时批成什么」。后端权限：ADMIN 全量 / USER 仅本人会话。
 */
export async function listSessionApprovalHistory(
  sessionId: string,
): Promise<SessionApprovalHistoryRow[]> {
  const rows = normalizeApprovalHistoryView(
    await callData('employeeSessionApprovals', [{ sessionId }]),
  );
  if (!rows) throw new Error(tEmployee('employee.error.badShape'));
  return rows;
}

export async function decideApproval(input: {
  sessionId: string;
  key: string;
  decision: 'grant' | 'deny';
  scope?: 'once' | 'session';
  reason?: string;
}): Promise<void> {
  await callData('employeeDecideApproval', [input]);
}

export async function decideApprovalByPhrase(
  sessionId: string,
  key: string,
  phrase: string,
): Promise<void> {
  await callData('employeeApprovalPhrase', [{ sessionId, key, phrase }]);
}
