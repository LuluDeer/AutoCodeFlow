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
 *
 * R68-C2（Wave 32）：等待原因的三态（`waitingKind`）与自动续跑到期时刻
 * （`resumeAt`）在中台派生后下发。本文件**只做形状归一**（字符串/数字/null），
 * 值域校验与倒计时换算都在 `session-waiting.ts`（纯函数 + 传入 now）——
 * 这里刻意**不** import 它：本模块被多个 selftest 以「无依赖注入」方式直接求值，
 * 多一条 import 就会让那些自检在 requireShim 上抛错。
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
  /** 员工线程 id（后端 EmployeeDeskSessionItemDto 已有；旧数据缺省）。归档按它归属。 */
  threadId?: string;
  title: string | null;
  /**
   * C3（Wave 28）：标题来源 —— `auto` | `fallback` | `user` | null。
   * `user` = 用户手工命名（钉住）：UI 显示「已手动命名」且不显示「重新生成」。
   * 中台 `EmployeeDeskSessionItemDto.titleSource` 投影补口后才有；此前的存量
   * 响应没有该键 ⇒ undefined（UI 按「未知来源」处理，不显示标记）。
   */
  titleSource?: string;
  status: string;
  createdAt: string | null;
  lastActiveAt: string | null;
  /**
   * R68-C2（Wave 32）：**这条会话在等我**——中台按 `classifyWaitingFor` 派生的
   * 布尔值（`kind === 'approval'`）。`auto_resume` 期间会话同样是 `waiting_input`，
   * 用 status 或原始串都分不出来，所以判据只在服务端一份。
   * 缺键（旧中台/旧响应）⇒ 不带该键，列表行不显示「在等我」徽标（不猜）。
   */
  needsMe?: boolean;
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
  /**
   * C6（Wave 32）：这条调用关联的审批业务键（语义 = `agent_approvals.approvalKey`，
   * 中台 `AgentToolCallDto.approvalId` 早有该列，是桌面白名单把它丢了）。
   *
   * null = **没有关联**（这条调用本来就不经过审批，或拒绝不可归因到某张单）；
   * 缺键 = 旧中台，按 null 处理。**不要按 toolName 猜配对**：同名调用是常见形态。
   */
  approvalId?: string | null;
}

export interface SessionDetailView {
  session: {
    id: string;
    status: string;
    title: string | null;
    /**
     * C3（Wave 28）：详情面 `GET /api/agent/sessions/:id` 直接回 `AgentSession`
     * 实体（只剥 reviewKey），因此**本就带** `titleSource`；此前模型没声明它。
     * 列表面要靠中台投影补口（见 `EmployeeSessionItemView.titleSource`）。
     */
    titleSource?: string | null;
    /**
     * R68-C2（Wave 32）：等待原因的三态分类，**中台派生**（`AgentSessionDto.waitingKind`）。
     *
     * 渲染层**不解析** `waitingFor` 的前缀（前缀字面量只在中台
     * `agent-approval-waiting.ts` 一处）——旧中台不给该键时为 null，
     * 此时只能如实显示原始串。
     */
    waitingKind?: string | null;
    /**
     * R68-C2：自动续跑的预定恢复时刻（RFC3339，服务端 = `updatedAt + 60s`）。
     * 仅 `waitingKind === 'auto_resume'` 时非 null；倒计时由
     * `resolveAutoResumeCountdown` 用**当前时刻**换算（到期即消失）。
     */
    resumeAt?: string | null;
    /** R68-C2：自动续跑次数（= 窗口内「第 N 次」的 N）。缺键按第 1 次。 */
    autoResumeCount?: number | null;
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
  /**
   * C8（Wave 32）：时效到期时刻——**服务端算好的绝对值**（= 申请时刻 + 服务端 TTL）。
   *
   * 客户端**不**拿 `createdAt + 7 天` 自己加：口径在服务端（可配置/可缩窄），硬编码
   * 会在口径变更那天静默算错。缺键（旧中台）⇒ null ⇒ 展示「未提供时效」，不猜。
   */
  expiresAt?: string | null;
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
  const threadId = str(row.threadId);
  // C3：来源列缺席（旧响应/旧数据）⇒ 不带该键，绝不猜 'auto'。
  const titleSource = str(row.titleSource);
  // R68-C2：只认服务端布尔值 true；缺键/false/'true' 字符串一律不标（不猜）。
  const needsMe = row.needsMe === true;
  return {
    sessionId,
    ...(threadId ? { threadId } : {}),
    title: str(row.title),
    ...(titleSource ? { titleSource } : {}),
    status: str(row.status) ?? 'unknown',
    createdAt: str(row.createdAt),
    lastActiveAt: str(row.lastActiveAt),
    ...(needsMe ? { needsMe: true } : {}),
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
        // C6：原样取关联键（null 就是 null，不按工具名兜底猜一张单）。
        approvalId: str(row.approvalId),
      });
    }
  }
  return {
    session: {
      id,
      status: str(s.status) ?? 'unknown',
      title: str(s.title),
      titleSource: str(s.titleSource),
      // R68-C2：三态分类原样透出，值域校验在 resolveWaitingBanner 里做（非法/缺席
      // ⇒ 不猜成 approval）；resumeAt / autoResumeCount 同样只归一形状，
      // 是否显示与显示几秒由纯函数按当前时刻判。
      waitingKind: str(s.waitingKind),
      resumeAt: str(s.resumeAt),
      autoResumeCount: num(s.autoResumeCount),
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
      // C8：时效只认服务端给的绝对值；缺键（旧中台）⇒ null，展示「未提供时效」。
      expiresAt: str(row.expiresAt),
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

// ── R40-S9：会话产物回流 + 四域记忆人话面 ──────────────────────────────────

/** 记忆域封闭值域（与后端 EmployeeDeskMemoryItemDto.scope 同源）。 */
export const MEMORY_SCOPE_VALUES = ['private', 'team', 'role', 'task'] as const;
export type MemoryScope = (typeof MEMORY_SCOPE_VALUES)[number];

/** 敏感级封闭值域（与后端 EmployeeDeskMemoryItemDto.sensitivity 同源）。 */
const MEMORY_SENSITIVITY_VALUES = ['public', 'internal', 'sensitive'] as const;
export type MemorySensitivity = (typeof MEMORY_SENSITIVITY_VALUES)[number];

export interface EmployeeArtifactView {
  id: string;
  executionId: string;
  name: string;
  sizeBytes: number;
  contentType: string;
  createdAt: string | null;
  downloadUrl: string;
}

export interface EmployeeMemoryView {
  id: string;
  employeeId: string;
  scope: MemoryScope;
  content: string;
  sensitivity: MemorySensitivity;
  createdAt: string | null;
  updatedAt: string | null;
  ttlAt: string | null;
}

/** 产物行归一：缺 id/name 整行丢弃；size 非数字回落 0。 */
export function normalizeSessionArtifact(row: Record<string, unknown>): EmployeeArtifactView | null {
  const id = str(row.id);
  const name = str(row.name);
  if (!id || !name) return null;
  return {
    id,
    executionId: str(row.executionId) ?? '',
    name,
    sizeBytes: num(row.size) ?? 0,
    contentType: str(row.contentType) ?? 'application/octet-stream',
    createdAt: str(row.createdAt),
    downloadUrl: str(row.downloadUrl) ?? '',
  };
}

/** 记忆行归一：scope 不在封闭值域内整行丢弃（坏形状不塞进任何分组）。 */
export function normalizeEmployeeMemory(row: Record<string, unknown>): EmployeeMemoryView | null {
  const id = str(row.id);
  const content = str(row.content);
  const scopeRaw = str(row.scope);
  if (!id || !content || !scopeRaw) return null;
  const scope = (MEMORY_SCOPE_VALUES as readonly string[]).includes(scopeRaw)
    ? (scopeRaw as MemoryScope)
    : null;
  if (!scope) return null;
  const rawSensitivity = str(row.sensitivity);
  const sensitivity = (MEMORY_SENSITIVITY_VALUES as readonly string[]).includes(rawSensitivity ?? '')
    ? (rawSensitivity as MemorySensitivity)
    : 'internal';
  return {
    id,
    employeeId: str(row.employeeId) ?? '',
    scope,
    content,
    sensitivity,
    createdAt: str(row.createdAt),
    updatedAt: str(row.updatedAt),
    ttlAt: str(row.ttlAt),
  };
}

/** 字节数 → 人话大小：<1KB 按 B，<1MB 按 KB（1 位小数），否则 MB（1 位小数）。 */
export function formatArtifactSize(bytes: number): string {
  const n = typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0 ? bytes : 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// ── 提示词历史（本地、按员工隔离）─────────────────────────────────────────

export const PROMPT_HISTORY_LIMIT = 30;
export const PROMPT_HISTORY_MAX_LEN = 2_000;

/**
 * 历史入栈：同内容去重置顶，超长截断到 2000 字，上限 30 条。
 * 空文本原样返回；非数组 prev 按空数组处理。纯函数，无 localStorage 副作用。
 */
export function pushPromptHistory(prev: string[], prompt: string): string[] {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text) return Array.isArray(prev) ? [...prev] : [];
  const clipped = text.length > PROMPT_HISTORY_MAX_LEN ? text.slice(0, PROMPT_HISTORY_MAX_LEN) : text;
  const rest = (Array.isArray(prev) ? prev : []).filter((item) => item !== clipped);
  return [clipped, ...rest].slice(0, PROMPT_HISTORY_LIMIT);
}
