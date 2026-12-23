/**
 * 数字员工模块视图模型与归一纯函数（ADR-054 一期）。
 *
 * 字段口径逐字对齐后端 DTO（2026-12-23 核对）：
 *  - 工位行 EmployeeDeskItemDto / 目录行 EmployeeDirectoryItemDto
 *    （apps/admin-api/src/modules/employee/dto/employee-desk.dto.ts、
 *     employee-grant-request.dto.ts）；
 *  - 我的申请 EmployeeGrantRequestMineItemDto；
 *  - 会话历史 EmployeeDeskSessionItemDto；
 *  - 任务板 EmployeeTaskBoardItemDto；
 *  - 会话详情 AgentSessionDetailResponseDto {session,steps,toolCalls,children}
 *    （agent-response.dto.ts；steps role ∈ system/user/assistant/tool，
 *     session.status ∈ pending/running/waiting_input/succeeded/failed/
 *     aborted/budget_exceeded）；
 *  - 待审批 AgentPendingApprovalsResponseDto {items,total,...}
 *    （agent-inbox.dto.ts，item 含 approvalKey/sessionId/toolName/reason/preview）。
 *
 * 归一纪律：形状非法返回 null（UI 显式报错），绝不伪造空列表；
 * 单行缺关键字段（id/name）整行丢弃并计数由调用方决定是否提示，
 * 这里只保留可安全渲染的行。
 */

export interface EmployeeCapabilityView {
  key: string;
  label: string;
}

export interface EmployeeView {
  employeeId: string;
  name: string;
  title: string | null;
  avatar: string | null;
  version: number | null;
  capabilities: EmployeeCapabilityView[];
  threadCount: number;
  lastActiveAt: string | null;
  remainingDailyRuns: number | null;
  favorite: boolean;
}

export type GrantState = 'granted' | 'pending' | 'none';

export interface DirectoryEmployeeView {
  employeeId: string;
  name: string;
  title: string | null;
  avatar: string | null;
  version: number | null;
  capabilities: EmployeeCapabilityView[];
  grantState: GrantState;
  pendingRequestId: string | null;
  favorite: boolean;
}

export type AccessRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface AccessRequestView {
  id: string;
  employeeId: string;
  employeeName: string;
  status: AccessRequestStatus;
  reason: string | null;
  requestedAt: string | null;
  decisionNote: string | null;
}

export interface EmployeeSessionItemView {
  sessionId: string;
  title: string | null;
  status: string;
  createdAt: string | null;
  lastActiveAt: string | null;
}

export interface TaskBoardItemView {
  id: string;
  entityType: string;
  entityId: string;
  state: Record<string, unknown>;
  version: number;
  updatedAt: string | null;
}

export interface SessionStepView {
  id: string;
  seq: number;
  role: string;
  content: string | null;
  summary: string | null;
  createdAt: string | null;
}

export interface SessionToolCallView {
  id: string;
  toolName: string;
  status: string;
  errorMessage: string | null;
  durationMs: number | null;
  createdAt: string | null;
}

export interface SessionDetailView {
  session: {
    id: string;
    status: string;
    title: string | null;
    summary: string | null;
    errorMessage: string | null;
    waitingFor: string | null;
  };
  steps: SessionStepView[];
  toolCalls: SessionToolCallView[];
  childrenCount: number;
}

export interface PendingApprovalView {
  approvalKey: string;
  sessionId: string;
  sessionTitle: string | null;
  toolName: string;
  reason: string | null;
  preview: string | null;
  createdAt: string | null;
}

export interface PagedView<T> {
  items: T[];
  total: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function capabilities(v: unknown): EmployeeCapabilityView[] {
  if (!Array.isArray(v)) return [];
  const out: EmployeeCapabilityView[] = [];
  for (const row of v) {
    if (!isRecord(row)) continue;
    const key = str(row.key);
    if (!key) continue;
    out.push({ key, label: str(row.label) ?? key });
  }
  return out;
}

function versionOf(row: Record<string, unknown>): number | null {
  return isRecord(row.currentVersion) ? num(row.currentVersion.version) : null;
}

/** 裸四键信封 {data,total,page,pageSize}；形状非法 → null。 */
export function normalizePaged<T>(
  raw: unknown,
  item: (row: Record<string, unknown>) => T | null,
): PagedView<T> | null {
  if (!isRecord(raw) || !Array.isArray(raw.data)) return null;
  const items: T[] = [];
  for (const row of raw.data) {
    if (!isRecord(row)) continue;
    const view = item(row);
    if (view) items.push(view);
  }
  return { items, total: num(raw.total) ?? items.length };
}

export function normalizeEmployee(row: Record<string, unknown>): EmployeeView | null {
  const employeeId = str(row.employeeId);
  const name = str(row.name);
  if (!employeeId || !name) return null;
  return {
    employeeId,
    name,
    title: str(row.title),
    avatar: str(row.avatar),
    version: versionOf(row),
    capabilities: capabilities(row.capabilities),
    threadCount: num(row.threadCount) ?? 0,
    lastActiveAt: str(row.lastActiveAt),
    remainingDailyRuns: num(row.remainingDailyRuns),
    favorite: row.favorite === true,
  };
}

export function normalizeDirectoryEmployee(
  row: Record<string, unknown>,
): DirectoryEmployeeView | null {
  const employeeId = str(row.employeeId);
  const name = str(row.name);
  if (!employeeId || !name) return null;
  const grantState: GrantState =
    row.grantState === 'granted' || row.grantState === 'pending' ? row.grantState : 'none';
  return {
    employeeId,
    name,
    title: str(row.title),
    avatar: str(row.avatar),
    version: versionOf(row),
    capabilities: capabilities(row.capabilities),
    grantState,
    pendingRequestId: str(row.pendingRequestId),
    favorite: row.favorite === true,
  };
}

export function normalizeAccessRequest(row: Record<string, unknown>): AccessRequestView | null {
  const id = str(row.id);
  const employeeId = str(row.employeeId);
  const employeeName = str(row.employeeName);
  if (!id || !employeeId || !employeeName) return null;
  const status: AccessRequestStatus =
    row.status === 'approved' || row.status === 'rejected' || row.status === 'cancelled'
      ? row.status
      : 'pending';
  return {
    id,
    employeeId,
    employeeName,
    status,
    reason: str(row.reason),
    requestedAt: str(row.requestedAt),
    decisionNote: str(row.decisionNote),
  };
}

export function normalizeSessionItem(row: Record<string, unknown>): EmployeeSessionItemView | null {
  const sessionId = str(row.sessionId);
  if (!sessionId) return null;
  return {
    sessionId,
    title: str(row.title),
    status: str(row.status) ?? 'unknown',
    createdAt: str(row.createdAt),
    lastActiveAt: str(row.lastActiveAt),
  };
}

export function normalizeTaskBoardItem(row: Record<string, unknown>): TaskBoardItemView | null {
  const id = str(row.id);
  const entityType = str(row.entityType);
  const entityId = str(row.entityId);
  if (!id || !entityType || !entityId) return null;
  return {
    id,
    entityType,
    entityId,
    state: isRecord(row.state) ? row.state : {},
    version: num(row.version) ?? 0,
    updatedAt: str(row.updatedAt),
  };
}

export function normalizeSessionDetail(raw: unknown): SessionDetailView | null {
  if (!isRecord(raw) || !isRecord(raw.session)) return null;
  const s = raw.session;
  const id = str(s.id);
  if (!id) return null;
  const steps: SessionStepView[] = [];
  if (Array.isArray(raw.steps)) {
    for (const row of raw.steps) {
      if (!isRecord(row)) continue;
      const stepId = str(row.id);
      if (!stepId) continue;
      steps.push({
        id: stepId,
        seq: num(row.seq) ?? 0,
        role: str(row.role) ?? 'assistant',
        content: typeof row.content === 'string' ? row.content : null,
        summary: str(row.summary),
        createdAt: str(row.createdAt),
      });
    }
  }
  steps.sort((a, b) => a.seq - b.seq);
  const toolCalls: SessionToolCallView[] = [];
  if (Array.isArray(raw.toolCalls)) {
    for (const row of raw.toolCalls) {
      if (!isRecord(row)) continue;
      const callId = str(row.id);
      const toolName = str(row.toolName);
      if (!callId || !toolName) continue;
      toolCalls.push({
        id: callId,
        toolName,
        status: str(row.status) ?? 'unknown',
        errorMessage: str(row.errorMessage),
        durationMs: num(row.durationMs),
        createdAt: str(row.createdAt),
      });
    }
  }
  return {
    session: {
      id,
      status: str(s.status) ?? 'unknown',
      title: str(s.title),
      summary: str(s.summary),
      errorMessage: str(s.errorMessage),
      waitingFor: str(s.waitingFor),
    },
    steps,
    toolCalls,
    childrenCount: Array.isArray(raw.children) ? raw.children.length : 0,
  };
}

/** 待审批信封 {items,total,...}；只保留属于指定会话的行（sessionId 为空=全部）。 */
export function normalizePendingApprovals(
  raw: unknown,
  sessionId?: string,
): PendingApprovalView[] | null {
  if (!isRecord(raw) || !Array.isArray(raw.items)) return null;
  const out: PendingApprovalView[] = [];
  for (const row of raw.items) {
    if (!isRecord(row)) continue;
    const approvalKey = str(row.approvalKey);
    const sid = str(row.sessionId);
    const toolName = str(row.toolName);
    if (!approvalKey || !sid || !toolName) continue;
    if (sessionId && sid !== sessionId) continue;
    out.push({
      approvalKey,
      sessionId: sid,
      sessionTitle: str(row.sessionTitle),
      toolName,
      reason: str(row.reason),
      preview: str(row.preview),
      createdAt: str(row.createdAt),
    });
  }
  return out;
}

/** 开会话回执 EmployeeDeskSessionStartedDto → sessionId；形状非法 → null。 */
export function startedSessionId(raw: unknown): string | null {
  return isRecord(raw) ? str(raw.sessionId) : null;
}

const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'aborted', 'budget_exceeded']);

export function isTerminalStatus(status: string): boolean {
  return TERMINAL_STATUSES.has(status);
}

/** 轮询判据：面板 active 且会话非终态才轮询 detail。 */
export function shouldPollDetail(active: boolean, status: string | null): boolean {
  return active && status !== null && !isTerminalStatus(status);
}
