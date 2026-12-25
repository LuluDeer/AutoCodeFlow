/**
 * C9 员工会话审批历史（主进程读面）：GET /api/agent/sessions/:id/approvals。
 *
 * ## 缺口
 *
 * 桌面员工模块此前只有「待我处理」的审批（`listPendingApprovals` → 按 sessionId
 * 过滤）：一张单被批准/拒绝后立刻从待办消失，员工侧就再也查不到「我当时批了什么、
 * 范围 once 还是 session、谁批的、什么时候批的」。后端还带类级 `@Roles(ADMIN)`，
 * 普通 USER 直接 403（后端已在本切片方法级放行本人会话，见 admin-api
 * `agent.controller.ts` 的 `listApprovals`）。
 *
 * ## 纪律（与 employee-desk.ts / employee-session.ts 一致）
 *
 *  - 复用 operations.acfRequest 同一条 Bearer / 401 刷新 / 脱敏通道，不新开登录态；
 *  - 入参白名单消毒：UUID 形状路径段，非法直接 `badParam` 且**零请求**；
 *  - 服务端错误原样透传（`AcfResult.error`），不重试、不降级、不伪造空列表；
 *  - 响应**按数组归一**：不是数组就是坏形状 ⇒ `{ok:false}`，绝不用 `[]` 冒充
 *    「没有审批历史」——这正是本仓要消灭的那类假事实；
 *  - 行投影是**白名单逐字段取**：后端已剔除管理面字段（策略指纹等），这里再窄一层，
 *    只留渲染层与导出真正要用的列——多一列就多一处将来被顺手渲染的泄密面。
 *
 * 依赖全部可注入（selftest 用假 request，无 electron、无真网）。
 */
import type { GuardedIpcMain } from '../ipc-sender-guard';
import type { AcfResult } from './types';
import { acfRequest } from './operations';

const MAX_ID = 120;
/** reason / decidedBy 等短文本上限（读面截断，不把整段塞进 IPC）。 */
const MAX_SHORT = 500;
/** 与后端 preview 信封的 2KB 截断对齐（超出只可能是旧行/异常，截断而非丢弃）。 */
const MAX_PREVIEW = 2_048;
/** approvalKey 实测形如 `apr-<uuid>-<16hex>`，留余量。 */
const MAX_KEY = 200;

/** 授权范围封闭值域（与后端 `AGENT_APPROVAL_SCOPES` 同源）。 */
export type EmployeeApprovalHistoryScope = 'once' | 'session';

/**
 * 一条审批历史行（渲染层与导出共用的形状）。
 *
 * `status` 保持**原样字符串**（后端封闭值域 pending/granted/consumed/denied/
 * expired/revoked）：将来后端加状态时，旧客户端应当如实显示未知状态，而不是把
 * 整行丢掉或伪造成 pending。
 */
export interface EmployeeSessionApprovalRow {
  /** 申请幂等键：渲染层按它与 pending 行去重（同一张单只出现一次）。 */
  approvalKey: string;
  toolName: string;
  status: string;
  scope: EmployeeApprovalHistoryScope | null;
  reason: string | null;
  preview: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  consumedAt: string | null;
  createdAt: string | null;
  /**
   * C8：时效到期时刻——中台算好的**绝对值**（= 申请时刻 + 服务端 TTL）。
   *
   * 渲染层只拿它做倒计时展示，**不自己按天加**：口径一变，硬编码的一方会静默算错。
   * null = 旧中台没给（存量/降级），不是「没有时效」。
   */
  expiresAt: string | null;
  /** C8：系统收口时刻；仅 `status='expired'` 的行非 null（= 后端 `expiredAt`）。 */
  expiredAt: string | null;
}

export interface EmployeeSessionApprovalsDeps {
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

/** 可选短文本：非字符串/空白 → null；超限截断（读面降级，不拒绝整行）。 */
function shortText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max) : s;
}

/**
 * 时间列：后端序列化成 ISO 字符串；容器/直连两种情况下也可能是 `Date`。
 * 其它形状一律 null（**不**用当前时间兜底——那会伪造审批时刻）。
 */
function timeText(value: unknown): string | null {
  if (typeof value === 'string') {
    const s = value.trim();
    return s && !Number.isNaN(Date.parse(s)) ? s : null;
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  return null;
}

function scopeOf(value: unknown): EmployeeApprovalHistoryScope | null {
  return value === 'once' || value === 'session' ? value : null;
}

/**
 * 行归一：缺 approvalKey 或 toolName 的行**整行丢弃**（没有键就无法与 pending
 * 去重、没有工具名就没有可读信息）；其余坏值逐列降级为 null。
 */
export function normalizeApprovalHistoryRow(
  row: unknown,
): EmployeeSessionApprovalRow | null {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) return null;
  const src = row as Record<string, unknown>;
  const approvalKey = shortText(src.approvalKey, MAX_KEY);
  const toolName = shortText(src.toolName, MAX_SHORT);
  if (!approvalKey || !toolName) return null;
  return {
    approvalKey,
    toolName,
    status: shortText(src.status, 16) ?? 'unknown',
    scope: scopeOf(src.scope),
    reason: shortText(src.reason, MAX_SHORT),
    preview: shortText(src.preview, MAX_PREVIEW),
    decidedBy: shortText(src.decidedBy, MAX_SHORT),
    decidedAt: timeText(src.decidedAt),
    consumedAt: timeText(src.consumedAt),
    createdAt: timeText(src.createdAt),
    // C8：时效两列同样走 timeText（坏时间 → null，不拿当前时间兜底）。
    expiresAt: timeText(src.expiresAt),
    expiredAt: timeText(src.expiredAt),
  };
}

/**
 * 响应归一（**按数组**）：后端这条面回裸数组。
 *
 * `null` = 形状非法（调用方据此报错，而不是回空列表）；空数组 = 该会话确实没有
 * 审批行。两者语义不同，不能合并。
 */
export function normalizeApprovalHistory(raw: unknown): EmployeeSessionApprovalRow[] | null {
  if (!Array.isArray(raw)) return null;
  const out: EmployeeSessionApprovalRow[] = [];
  for (const row of raw) {
    const view = normalizeApprovalHistoryRow(row);
    if (view) out.push(view);
  }
  return out;
}

/**
 * GET /api/agent/sessions/:id/approvals —— 本会话全部审批行（含已决）。
 *
 * 后端权限：ADMIN 全量；USER 仅本人会话（非本人与不存在同形 404，错误原样透传）。
 */
export async function listEmployeeSessionApprovals(
  sessionId: string,
  deps: EmployeeSessionApprovalsDeps = {},
): Promise<AcfResult<EmployeeSessionApprovalRow[]>> {
  const sid = uuidSegment(sessionId);
  if (!sid) return badParam('sessionId');
  const request =
    deps.request ?? ((path: string, options?: { method?: string; body?: unknown }) => acfRequest<unknown>(path, options));
  let result: AcfResult<unknown>;
  try {
    result = await request(`/api/agent/sessions/${sid}/approvals`);
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error && err.message ? err.message.slice(0, 300) : '审批历史请求失败',
    };
  }
  if (!result.ok) return { ok: false, error: result.error };
  const rows = normalizeApprovalHistory(result.data);
  if (rows === null) return { ok: false, error: '审批历史响应形状非法' };
  return { ok: true, data: rows };
}

/** 字面量 channel（preload 同名方法一一对应；禁通用 call 转发）。 */
export const EMPLOYEE_SESSION_APPROVALS_CHANNEL = 'acfConsole:employeeSessionApprovals';

function parseSessionApprovalsInput(
  input: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof input !== 'object' || input === null) return { ok: false, error: '参数非法' };
  const sid = uuidSegment((input as { sessionId?: unknown }).sessionId);
  if (!sid) return { ok: false, error: '会话 id 非法' };
  return { ok: true, value: sid };
}

/**
 * 注册审批历史读面 channel（复用 ipc.ts 里已包好 sender 闸的 acfIpc）。
 * 入参非法 → 直接 {ok:false,error} 且零请求；错误原样透传，不伪造空历史。
 */
export function registerEmployeeSessionApprovalsIpcHandlers(
  acfIpc: GuardedIpcMain,
  deps: EmployeeSessionApprovalsDeps = {},
): void {
  acfIpc.handle(EMPLOYEE_SESSION_APPROVALS_CHANNEL, async (_event, input: unknown) => {
    const parsed = parseSessionApprovalsInput(input);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    try {
      const result = await listEmployeeSessionApprovals(parsed.value, deps);
      return result.ok ? { ok: true, data: result.data } : { ok: false, error: result.error };
    } catch (err: unknown) {
      return {
        ok: false,
        error: err instanceof Error && err.message ? err.message.slice(0, 300) : '审批历史请求失败',
      };
    }
  });
}
