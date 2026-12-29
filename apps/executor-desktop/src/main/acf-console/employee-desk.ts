/**
 * 数字员工模块主进程数据层（ADR-054 一期）：employee-desk + agent 会话面薄封装。
 *
 * 纪律与 employee-session.ts / operations.ts 一致：
 *  - 复用 operations.acfRequest 同一条 Bearer / 401 刷新 / 脱敏通道，不新开登录态；
 *  - 入参白名单消毒：UUID 形状路径段、分页钳制、文本限长，非法直接 badParam
 *    且零请求，绝不静默截断后发出去（q/reason/content 超限一律拒绝）；
 *  - 服务端错误原样透传（AcfResult.error），不重试、不降级、不伪造空列表。
 *
 * 后端契约（2026-12-23 对 controller/DTO 核对）：
 *  - employee-desk 面类级 JwtAuthGuard + Roles(ADMIN, USER)；
 *  - agent 会话面（detail/messages/cancel/steer/grant/deny/phrase）类级
 *    Roles(ADMIN)，仅 approvals/pending 方法级放行 USER。普通用户调用会话面
 *    会拿到服务端 403 并原样透传——这是后端待补的归属级放行缺口，
 *    本层不做任何绕过或伪装。
 *  - SSE 流（GET /api/agent/sessions/:id/stream）本切片不转发：渲染层先用
 *    getEmployeeSessionDetail 轮询，流式留后续切片。
 */
import type { AcfResult } from './types';
import { acfRequest } from './operations';

const MAX_ID = 120;
const MAX_Q = 100;
const MAX_CREATE_REASON = 500;
const MAX_CANCEL_REASON = 200;
const MAX_CONTENT = 4_000;
const MAX_PHRASE = 64;
const MAX_APPROVAL_KEY = 200;
const MAX_PAGE = 10_000;
const MAX_PAGE_SIZE = 100;

/** 记忆域封闭值域（与后端 EmployeeDeskMemoriesQueryDto.scope 同源）。 */
const MEMORY_SCOPES = new Set(['private', 'team', 'role', 'task']);

/** 主动汇报状态封闭值域（与后端 EmployeeProactiveReportQueryDto.status 同源）。 */
const PROACTIVE_REPORT_STATUSES = new Set([
  'sent',
  'suppressed_rate_limited',
  'suppressed_muted',
]);

export interface EmployeePageInput {
  page?: number;
  pageSize?: number;
}

/** 所有副作用可注入：selftest 用假 request，无 electron、无真网。 */
export interface EmployeeDeskDeps {
  request?: (
    path: string,
    options?: { method?: string; body?: unknown },
  ) => Promise<AcfResult<unknown>>;
}

function badParam(what: string): AcfResult<never> {
  return { ok: false, error: `${what} 参数非法` };
}

/** UUID 形状路径段（与后端 ParseUuidShapePipe 对齐）+ encodeURIComponent。 */
function uuidSegment(value: unknown): string {
  if (typeof value !== 'string') return '';
  const s = value.trim();
  if (!s || s.length > MAX_ID || s.includes('..')) return '';
  return /^[0-9a-fA-F][0-9a-fA-F-]*$/.test(s) ? encodeURIComponent(s) : '';
}

/** approvalKey 允许斜杠分段（与 operations.decideApproval 同口径）。 */
function approvalKeySegment(value: unknown): string {
  if (typeof value !== 'string') return '';
  const s = value.trim();
  if (!s || s.length > MAX_APPROVAL_KEY || s.includes('..')) return '';
  return /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(s) ? encodeURIComponent(s) : '';
}

/** 可选文本：undefined → ''；非字符串或超限 → null（拒绝，不截断）。 */
function optionalText(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const s = value.trim();
  return s.length > max ? null : s;
}

/** 必填文本：空或超限 → null。 */
function requiredText(value: unknown, max: number): string | null {
  const s = optionalText(value, max);
  return s ? s : null;
}

function pageQuery(input: EmployeePageInput | undefined): string {
  const params = new URLSearchParams();
  const page = input?.page;
  const pageSize = input?.pageSize;
  if (typeof page === 'number' && Number.isFinite(page)) {
    params.set('page', String(Math.min(MAX_PAGE, Math.max(1, Math.floor(page)))));
  }
  if (typeof pageSize === 'number' && Number.isFinite(pageSize)) {
    params.set('pageSize', String(Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(pageSize)))));
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

async function call(
  deps: EmployeeDeskDeps,
  path: string,
  options?: { method?: string; body?: unknown },
): Promise<AcfResult<unknown>> {
  const request = deps.request ?? ((p, o) => acfRequest<unknown>(p, o));
  try {
    return await request(path, options);
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error && err.message ? err.message.slice(0, 300) : '数字员工请求失败',
    };
  }
}

/** GET /api/employee-desk —— 我的可用员工（已发布 ∩ 有效 grant ∩ 有效能力）。 */
export async function listMyEmployees(
  input: EmployeePageInput = {},
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  return call(deps, `/api/employee-desk${pageQuery(input)}`);
}

/** GET /api/employee-desk/directory?q= —— 已发布员工目录（含我的申请/授权状态）。 */
export async function listEmployeeDirectory(
  input: EmployeePageInput & { q?: string } = {},
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const q = optionalText(input?.q, MAX_Q);
  if (q === null) return badParam('q');
  const qs = pageQuery(input);
  const sep = qs ? '&' : '?';
  return call(deps, `/api/employee-desk/directory${qs}${q ? `${sep}q=${encodeURIComponent(q)}` : ''}`);
}

/** PUT/DELETE /api/employee-desk/:employeeId/favorite —— 收藏/取消收藏（幂等）。 */
export async function setEmployeeFavorite(
  employeeId: string,
  favorite: boolean,
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(employeeId);
  if (!id) return badParam('employeeId');
  if (typeof favorite !== 'boolean') return badParam('favorite');
  return call(deps, `/api/employee-desk/${id}/favorite`, {
    method: favorite ? 'PUT' : 'DELETE',
  });
}

/** GET /api/employee-desk/access-requests —— 我的授权申请列表。 */
export async function listMyAccessRequests(
  input: EmployeePageInput = {},
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  return call(deps, `/api/employee-desk/access-requests${pageQuery(input)}`);
}

/** POST /api/employee-desk/:employeeId/access-requests —— 申请开通（reason ≤500）。 */
export async function createAccessRequest(
  employeeId: string,
  reason?: string,
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(employeeId);
  if (!id) return badParam('employeeId');
  const cleanReason = optionalText(reason, MAX_CREATE_REASON);
  if (cleanReason === null) return badParam('reason');
  return call(deps, `/api/employee-desk/${id}/access-requests`, {
    method: 'POST',
    body: cleanReason ? { reason: cleanReason } : {},
  });
}

/** POST /api/employee-desk/access-requests/:requestId/cancel —— 撤销申请（reason ≤200）。 */
export async function cancelAccessRequest(
  requestId: string,
  reason?: string,
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(requestId);
  if (!id) return badParam('requestId');
  const cleanReason = optionalText(reason, MAX_CANCEL_REASON);
  if (cleanReason === null) return badParam('reason');
  return call(deps, `/api/employee-desk/access-requests/${id}/cancel`, {
    method: 'POST',
    body: cleanReason ? { reason: cleanReason } : {},
  });
}

/** GET /api/employee-desk/:employeeId/sessions —— 我的该员工会话历史。 */
export async function listEmployeeSessions(
  employeeId: string,
  input: EmployeePageInput = {},
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(employeeId);
  if (!id) return badParam('employeeId');
  return call(deps, `/api/employee-desk/${id}/sessions${pageQuery(input)}`);
}

/** GET /api/employee-desk/:employeeId/task-board —— 员工工作事实列表（只读）。 */
export async function getEmployeeTaskBoard(
  employeeId: string,
  input: EmployeePageInput = {},
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(employeeId);
  if (!id) return badParam('employeeId');
  return call(deps, `/api/employee-desk/${id}/task-board${pageQuery(input)}`);
}

/**
 * GET /api/employee-desk/sessions/:sessionId/artifacts —— 本人员工会话产物（只读）。
 * 后端路由不带 employeeId 段（归属由 sessionId 反查 + 当前用户鉴权）。
 */
export async function listSessionArtifacts(
  sessionId: string,
  input: EmployeePageInput = {},
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(sessionId);
  if (!id) return badParam('sessionId');
  return call(deps, `/api/employee-desk/sessions/${id}/artifacts${pageQuery(input)}`);
}

/**
 * GET /api/employee-desk/:employeeId/memories —— 本人可见四域记忆聚合（只读）。
 * scope 省略=四域聚合；传入则按后端封闭值域收窄，非法枚举直接 badParam 零请求。
 */
export async function listEmployeeMemories(
  employeeId: string,
  input: EmployeePageInput & { scope?: string },
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(employeeId);
  if (!id) return badParam('employeeId');
  const rawScope = input?.scope;
  let scopeParam = '';
  if (rawScope !== undefined) {
    if (typeof rawScope !== 'string' || !MEMORY_SCOPES.has(rawScope)) return badParam('scope');
    scopeParam = `scope=${encodeURIComponent(rawScope)}`;
  }
  const qs = pageQuery(input);
  const sep = qs ? '&' : '?';
  return call(
    deps,
    `/api/employee-desk/${id}/memories${qs}${scopeParam ? `${sep}${scopeParam}` : ''}`,
  );
}

/** GET /api/agent/sessions/:id —— 会话详情（session/steps/toolCalls/children），轮询用。 */
export async function getEmployeeSessionDetail(
  sessionId: string,
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(sessionId);
  if (!id) return badParam('sessionId');
  return call(deps, `/api/agent/sessions/${id}`);
}

/** POST /api/agent/sessions/:id/messages —— 多轮消息（content 1..4000，mode followup|steer）。 */
export async function sendEmployeeSessionMessage(
  sessionId: string,
  content: string,
  mode?: 'followup' | 'steer',
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(sessionId);
  if (!id) return badParam('sessionId');
  const cleanContent = requiredText(content, MAX_CONTENT);
  if (!cleanContent) return badParam('content');
  if (mode !== undefined && mode !== 'followup' && mode !== 'steer') return badParam('mode');
  return call(deps, `/api/agent/sessions/${id}/messages`, {
    method: 'POST',
    body: mode ? { content: cleanContent, mode } : { content: cleanContent },
  });
}

/** read-cursor seq：非负安全整数（与后端 AgentReadCursorDto 的 @IsInt @Min(0) 同口径）。 */
function readCursorSeq(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < 0 || Math.trunc(value) !== value) return null;
  return value <= Number.MAX_SAFE_INTEGER ? value : null;
}

/**
 * GET /api/agent/sessions/:id/read-cursor —— 当前登录主体在该会话的读位点与未读数
 * （R81-V1 / D-8：跨端已读一致；归属口径同 SSE 流，无权与不存在同形 404）。
 */
export async function getEmployeeReadCursor(
  sessionId: string,
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(sessionId);
  if (!id) return badParam('sessionId');
  return call(deps, `/api/agent/sessions/${id}/read-cursor`);
}

/**
 * POST /api/agent/sessions/:id/read-cursor —— 推进读位点（服务端 GREATEST 单调、幂等）。
 * seq 非法直接 badParam 且零请求，不静默截断后发出去。
 */
export async function ackEmployeeReadCursor(
  sessionId: string,
  seq: number,
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(sessionId);
  if (!id) return badParam('sessionId');
  const cleanSeq = readCursorSeq(seq);
  if (cleanSeq === null) return badParam('seq');
  return call(deps, `/api/agent/sessions/${id}/read-cursor`, {
    method: 'POST',
    body: { seq: cleanSeq },
  });
}

/** POST /api/agent/sessions/:id/cancel —— 取消会话（幂等，终态不覆盖）。 */
export async function cancelEmployeeSession(
  sessionId: string,
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(sessionId);
  if (!id) return badParam('sessionId');
  return call(deps, `/api/agent/sessions/${id}/cancel`, { method: 'POST', body: {} });
}

/** POST /api/agent/sessions/:id/steer —— waiting_input 期追加 steer 意图（content ≤4000）。 */
export async function steerEmployeeSession(
  sessionId: string,
  content: string,
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(sessionId);
  if (!id) return badParam('sessionId');
  const cleanContent = requiredText(content, MAX_CONTENT);
  if (!cleanContent) return badParam('content');
  return call(deps, `/api/agent/sessions/${id}/steer`, {
    method: 'POST',
    body: { content: cleanContent },
  });
}

/**
 * POST /api/agent/sessions/:id/approvals/:key/{grant|deny}
 * 与 operations.decideApproval 的差别：grant 可带 scope（once|session，
 * 缺省不传、由后端默认 session）；deny 带 reason。console 既有通道不动。
 */
export async function decideEmployeeApproval(
  input: {
    sessionId: string;
    key: string;
    decision: 'grant' | 'deny';
    scope?: 'once' | 'session';
    reason?: string;
  },
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const sid = uuidSegment(input?.sessionId);
  if (!sid) return badParam('sessionId');
  const key = approvalKeySegment(input?.key);
  if (!key) return badParam('approvalKey');
  if (input?.decision !== 'grant' && input?.decision !== 'deny') return badParam('decision');
  if (input.scope !== undefined && input.scope !== 'once' && input.scope !== 'session') {
    return badParam('scope');
  }
  const reason = optionalText(input.reason, 500);
  if (reason === null) return badParam('reason');
  const body: Record<string, string> = {};
  if (input.decision === 'grant' && input.scope) body.scope = input.scope;
  if (input.decision === 'deny' && reason) body.reason = reason;
  return call(deps, `/api/agent/sessions/${sid}/approvals/${key}/${input.decision}`, {
    method: 'POST',
    body,
  });
}

/** POST /api/agent/sessions/:id/approvals/:key/phrase —— 短语审批（后端 ADMIN-only）。 */
export async function decideEmployeeApprovalByPhrase(
  sessionId: string,
  key: string,
  phrase: string,
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const sid = uuidSegment(sessionId);
  if (!sid) return badParam('sessionId');
  const k = approvalKeySegment(key);
  if (!k) return badParam('approvalKey');
  const cleanPhrase = requiredText(phrase, MAX_PHRASE);
  if (!cleanPhrase) return badParam('phrase');
  return call(deps, `/api/agent/sessions/${sid}/approvals/${k}/phrase`, {
    method: 'POST',
    body: { phrase: cleanPhrase },
  });
}

/**
 * GET /api/employee-proactive/:employeeId/reports —— 我的该员工主动汇报记录
 * （含被抑制行）。status 省略返回全部；传入则按后端封闭值域收窄，非法枚举
 * 直接 badParam 零请求（与 listEmployeeMemories 的 scope 校验同口径）。
 */
export async function getEmployeeProactiveReports(
  employeeId: string,
  query: EmployeePageInput & { status?: string } = {},
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(employeeId);
  if (!id) return badParam('employeeId');
  const rawStatus = query?.status;
  let statusParam = '';
  if (rawStatus !== undefined) {
    if (typeof rawStatus !== 'string' || !PROACTIVE_REPORT_STATUSES.has(rawStatus)) {
      return badParam('status');
    }
    statusParam = `status=${encodeURIComponent(rawStatus)}`;
  }
  const qs = pageQuery(query);
  const sep = qs ? '&' : '?';
  return call(
    deps,
    `/api/employee-proactive/${id}/reports${qs}${statusParam ? `${sep}${statusParam}` : ''}`,
  );
}

/** GET /api/employee-proactive/:employeeId/mute —— 我对该员工的主动汇报静音开关。 */
export async function getEmployeeProactiveMute(
  employeeId: string,
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(employeeId);
  if (!id) return badParam('employeeId');
  return call(deps, `/api/employee-proactive/${id}/mute`);
}

/** PUT /api/employee-proactive/:employeeId/mute —— 设置静音开关（幂等，muted 必须布尔）。 */
export async function setEmployeeProactiveMute(
  employeeId: string,
  body: { muted: boolean },
  deps: EmployeeDeskDeps = {},
): Promise<AcfResult<unknown>> {
  const id = uuidSegment(employeeId);
  if (!id) return badParam('employeeId');
  if (typeof body?.muted !== 'boolean') return badParam('muted');
  return call(deps, `/api/employee-proactive/${id}/mute`, {
    method: 'PUT',
    body: { muted: body.muted },
  });
}
