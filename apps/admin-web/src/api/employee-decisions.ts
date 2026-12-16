/**
 * P1 S4 · 待裁决视图读/写契约（admin-api employee-decision.controller.ts，全局前缀 /api）。
 *
 * 字段严格来自冻结契约；不补造主脑建议或业务人员姓名。分页信封与仓库其它
 * employee-* 列表一致（{data,total,page,pageSize}），同时容忍 {items,total}
 * 以防后端分页中间件形状漂移；二者都走统一运行时校验，读坏即抛，不静默变空态。
 */
import { client } from './client';
import { parsePageResponse, type PageEnvelope } from './pagination';
import type { components, paths } from '../types/generated/api-types';

// 合同派生：枚举/选项/请求体直接用生成 schema，避免手写类型与后端漂移。
export type DecisionKind = components['schemas']['EmployeeDecisionResponseDto']['kind'];
export type DecisionStatus =
  components['schemas']['EmployeeDecisionResponseDto']['status'];
export type DecisionDecidedBy =
  components['schemas']['EmployeeDecisionResponseDto']['decidedBy'];
export type DecisionOption = components['schemas']['EmployeeDecisionOptionDto'];
export type EmployeeDecisionResolution =
  components['schemas']['ResolveEmployeeDecisionDto'];
export type EmployeeDecisionListParams =
  paths['/employee-decisions']['get']['parameters']['query'];

// 读面归一化：生成 schema 把可空列标成可选，这里补回必填 `| null`，与 UI
// 「字段存在但值为空」的消费方式一致；不新增 schema 之外的字段。
export type EmployeeDecision =
  components['schemas']['EmployeeDecisionResponseDto'] & {
    cloneId: string | null;
    threadId: string | null;
    chosen: string | null;
    rationale: string | null;
    policyVersion: string | null;
    slaAt: string | null;
    decidedBy: Exclude<DecisionDecidedBy, undefined>;
    decidedAt: string | null;
  };

/**
 * 纯函数：按注入时钟把 slaAt 的毫秒差压成「n小时 n分 / n分 n秒 / n秒」。
 * 只算数值，不拼语言相关文案；无效 SLA 返回 null，不编造倒计时。
 */
export function slaRemainingInfo(
  slaAt: string | null,
  nowMs: number,
): { overdue: boolean; duration: string } | null {
  if (!slaAt) return null;
  const delta = Date.parse(slaAt) - nowMs;
  if (Number.isNaN(delta)) return null;
  const totalSeconds = Math.floor(Math.abs(delta) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  let duration: string;
  if (hours > 0) duration = `${hours}h ${String(minutes).padStart(2, '0')}m`;
  else if (minutes > 0) duration = `${String(minutes).padStart(2, '0')}m ${seconds}s`;
  else duration = `${seconds}s`;
  return { overdue: delta <= 0, duration };
}

/** GET /api/employee-decisions?employeeId=&cloneId=&status=&page=&pageSize= */
export async function listEmployeeDecisions(
  params: EmployeeDecisionListParams = {},
  signal?: AbortSignal,
): Promise<PageEnvelope<EmployeeDecision>> {
  const raw = await client.get(
    '/employee-decisions',
    signal ? { params, signal } : { params },
  );
  return parsePageResponse<EmployeeDecision>(
    raw,
    { module: 'employeeDecisions.list', endpoint: 'GET /employee-decisions' },
    { itemsKeys: ['data', 'items'] },
  );
}

/** GET /api/employee-decisions/:id（详情含 options、evidence、SLA）。 */
export function getEmployeeDecision(
  id: string,
  signal?: AbortSignal,
): Promise<EmployeeDecision> {
  return client.get(
    `/employee-decisions/${encodeURIComponent(id)}`,
    signal ? { signal } : undefined,
  );
}

/** POST /api/employee-decisions/:id/resolve，body `{chosen,rationale}`。 */
export function resolveEmployeeDecision(
  id: string,
  body: EmployeeDecisionResolution,
): Promise<EmployeeDecision> {
  return client.post(
    `/employee-decisions/${encodeURIComponent(id)}/resolve`,
    body,
  );
}

/** POST /api/employee-decisions/:id/override，body `{chosen,rationale}`；decided_by=human。 */
export function overrideEmployeeDecision(
  id: string,
  body: EmployeeDecisionResolution,
): Promise<EmployeeDecision> {
  return client.post(
    `/employee-decisions/${encodeURIComponent(id)}/override`,
    body,
  );
}

/**
 * 员工详情「待裁决」角标计数：只取分页信封的 total，不渲染行。
 * 后端尚未实现该端点时静默回退为 0（角标不打断员工详情主路径）。
 */
export async function countProposedEmployeeDecisions(
  employeeId: string,
  signal?: AbortSignal,
): Promise<number> {
  const raw = await client.get('/employee-decisions', {
    params: { employeeId, status: 'proposed', page: 1, pageSize: 1 },
    skipGlobalToast: true,
    ...(signal ? { signal } : {}),
  });
  const page = parsePageResponse<EmployeeDecision>(
    raw,
    { module: 'employeeDecisions.badge', endpoint: 'GET /employee-decisions' },
    { itemsKeys: ['data', 'items'] },
  );
  return page.total;
}
