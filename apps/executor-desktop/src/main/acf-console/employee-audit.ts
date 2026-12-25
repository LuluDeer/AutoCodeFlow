/**
 * C3（Wave 25）员工/授权维度活动记录 —— main 侧只读 IPC。
 *
 * 字面量 channel：`acfConsole:employeeAuditResource`
 *   入参 { resource: 'employee'|'employee_grant'|'employee_grant_request',
 *          resourceId: uuid, page?, pageSize?, action?, result? }
 *   → GET /api/audit/resource/:resource/:resourceId?page&pageSize&action&result
 *   → { ok:true, data:{data,total} } | { ok:false, error, status? }
 *
 * 逐资源判权在后端（audit.service.assertCanReadResourceAudit）：employee /
 * employee_grant / employee_grant_request 按「持有 active 授权」放行，无权与
 * 不存在同形 403（AUDIT_RESOURCE_FORBIDDEN，固定文案「审计资源不存在或无权访问」）。
 * **白名单不含 agent session** —— 这里只读员工与授权的活动记录，不是会话审计。
 *
 * 403 区分：`acfRequest` 只回 error 文本、不带 HTTP 状态。这里用错误目录里
 * 那条 403 的固定文案（zh/en）或稳定码 AUDIT_RESOURCE_FORBIDDEN 识别，命中
 * 才附 `status: 403`；其它失败（401/网络/5xx/入参）绝不带 403，渲染层也就
 * 不会把它显示成「无权限」，更不会显示成空列表。
 *
 * 入参纪律：resource 白名单、resourceId 严格 UUID 形状、page 1..10000、
 * pageSize 1..100（与后端 clampPage/clampPageSize 同界），action 有界且字符集
 * 收窄（不接收 actionLike —— 该参数不在本 channel 契约内）。
 */
import type { GuardedIpcMain } from '../ipc-sender-guard';
import { acfRequest } from './operations';
import type { AcfResult } from './types';

/** channel 名保持字面量（禁通用 call 转发）；preload 同名方法一一对应。 */
export const EMPLOYEE_AUDIT_CHANNEL = 'acfConsole:employeeAuditResource' as const;

/** 后端受控读面按 active 授权放行的三类资源；**不含 agent session**。 */
export const EMPLOYEE_AUDIT_RESOURCES = [
  'employee',
  'employee_grant',
  'employee_grant_request',
] as const;
export type EmployeeAuditResource = (typeof EMPLOYEE_AUDIT_RESOURCES)[number];

/** 渲染层默认页大小（「活动记录」每次 20 条）。 */
export const EMPLOYEE_AUDIT_DEFAULT_PAGE_SIZE = 20;
/** 与后端 pagination-bounds.util 的 clampPage / clampPageSize 同界。 */
export const EMPLOYEE_AUDIT_MAX_PAGE = 10_000;
export const EMPLOYEE_AUDIT_MAX_PAGE_SIZE = 100;
/** action 码上限（employee.grant.request.approve 等点分码最长也远小于此）。 */
export const EMPLOYEE_AUDIT_ACTION_MAX = 120;

/** 后端 AUDIT_RESOURCE_FORBIDDEN 的固定文案（error-codes catalog zh/en）。 */
export const EMPLOYEE_AUDIT_FORBIDDEN_MESSAGE = '审计资源不存在或无权访问';
export const EMPLOYEE_AUDIT_FORBIDDEN_EN_MESSAGE =
  'Audit resource not found or access denied';
export const EMPLOYEE_AUDIT_FORBIDDEN_STATUS = 403;

/** 通用 UUID 形状（8-4-4-4-12，大小写均可）。 */
const UUID_SHAPE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
/** action 点分码的保守字符集：字母数字开头，允许 . _ : -。 */
const ACTION_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;

/** IPC 包络：成功透传后端 `{data,total}`；403 时额外带 status。 */
export type EmployeeAuditIpcResult =
  | { ok: true; data: unknown }
  | { ok: false; error: string; status?: number };

export interface EmployeeAuditDeps {
  /** selftest 注入；生产走 acfRequest（同一条 Bearer / 401 刷新通道）。 */
  request?: (
    path: string,
    options?: { method?: string; body?: unknown },
  ) => Promise<AcfResult<unknown>>;
}

export type EmployeeAuditPathResult =
  | { ok: true; path: string }
  | { ok: false; error: string };

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function isEmployeeAuditResource(value: unknown): value is EmployeeAuditResource {
  return (
    typeof value === 'string' &&
    (EMPLOYEE_AUDIT_RESOURCES as readonly string[]).includes(value)
  );
}

export function isEmployeeAuditUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_SHAPE.test(value.trim());
}

/** 有限数 → 向下取整并钳到 [min,max]；其它一律回落 fallback。 */
function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/** 403 文案/码识别（acfRequest 不带 HTTP status 时的唯一判据）。 */
export function isEmployeeAuditForbidden(error: unknown): boolean {
  if (typeof error !== 'string') return false;
  const text = error.trim();
  if (!text) return false;
  return (
    text.includes(EMPLOYEE_AUDIT_FORBIDDEN_MESSAGE) ||
    text.includes(EMPLOYEE_AUDIT_FORBIDDEN_EN_MESSAGE) ||
    text.includes('AUDIT_RESOURCE_FORBIDDEN') ||
    /^HTTP 403\b/.test(text)
  );
}

/**
 * 入参校验 + URL 构造。任何非法入参都返回 {ok:false,error}，**绝不发请求**。
 * 未传 action/result 就不带这两个 query（空过滤 ≠ 空字符串过滤）。
 */
export function buildEmployeeAuditPath(input: unknown): EmployeeAuditPathResult {
  const value = recordOf(input);
  if (!value) return { ok: false, error: '活动记录参数非法' };
  const resource = value.resource;
  if (!isEmployeeAuditResource(resource)) return { ok: false, error: 'resource 参数非法' };
  const resourceId =
    typeof value.resourceId === 'string' ? value.resourceId.trim() : '';
  if (!isEmployeeAuditUuid(resourceId)) return { ok: false, error: 'resourceId 参数非法' };

  const params = new URLSearchParams();
  params.set('page', String(clampInt(value.page, 1, 1, EMPLOYEE_AUDIT_MAX_PAGE)));
  params.set(
    'pageSize',
    String(
      clampInt(
        value.pageSize,
        EMPLOYEE_AUDIT_DEFAULT_PAGE_SIZE,
        1,
        EMPLOYEE_AUDIT_MAX_PAGE_SIZE,
      ),
    ),
  );

  if (value.action !== undefined && value.action !== null) {
    if (typeof value.action !== 'string') return { ok: false, error: 'action 参数非法' };
    const action = value.action.trim();
    if (
      action.length === 0 ||
      action.length > EMPLOYEE_AUDIT_ACTION_MAX ||
      !ACTION_SHAPE.test(action)
    ) {
      return { ok: false, error: 'action 参数非法' };
    }
    params.set('action', action);
  }

  if (value.result !== undefined && value.result !== null) {
    if (value.result !== 'success' && value.result !== 'failure') {
      return { ok: false, error: 'result 参数非法' };
    }
    params.set('result', value.result);
  }

  return {
    ok: true,
    path: `/api/audit/resource/${resource}/${resourceId}?${params.toString()}`,
  };
}

/**
 * 注册 1 个字面量 channel。返回包络与其它 acf-console channel 同形；
 * 403 额外附 `status: 403`，其余失败不附 status。
 */
export function registerEmployeeAuditIpcHandlers(
  acfIpc: GuardedIpcMain,
  deps: EmployeeAuditDeps = {},
): void {
  const request = deps.request ?? ((path: string) => acfRequest<unknown>(path));

  acfIpc.handle(EMPLOYEE_AUDIT_CHANNEL, async (_event, input: unknown) => {
    const built = buildEmployeeAuditPath(input);
    if (!built.ok) return { ok: false, error: built.error };

    try {
      const result = await request(built.path);
      if (result.ok) return { ok: true, data: result.data };
      const rawError = typeof result.error === 'string' ? result.error.trim() : '';
      const error = (rawError || '活动记录请求失败').slice(0, 300);
      if (isEmployeeAuditForbidden(rawError)) {
        return { ok: false, error, status: EMPLOYEE_AUDIT_FORBIDDEN_STATUS };
      }
      return { ok: false, error };
    } catch (err: unknown) {
      const message =
        err instanceof Error && err.message.trim() !== ''
          ? err.message.slice(0, 300)
          : '活动记录请求失败';
      return { ok: false, error: message };
    }
  });
}
