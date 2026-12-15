/**
 * P4-C 干预动作矩阵与请求体构造（纯函数，无 React、无 client 静态依赖）。
 *
 * 矩阵是**用户可验收口径**：哪个状态允许哪几个动作，只看 node_run.state；
 * 服务端仍按 owner/manager/ADMIN 做细粒度授权，所以这里给出的是「可尝试」的
 * 动作集合，不是权限判定——真正的拒绝以 403/409 回到页面上，绝不在前端吞掉。
 *
 * 与后端 OrchestrationInterventionService 的对齐点（改动前先读它）：
 *  · pause 把该 node_run 落 blocked（run 落 paused）并释放其租约（不轮转新 token）；
 *  · retry / reassign / takeover / resume / cancel 会轮转 fencing token：
 *    若该节点仍持有在途租约而请求没带 expectedFencingToken，服务端回 409
 *    RESOURCE_LEASE_FENCED；因此 token 在 UI 侧是「可填」而不是必填——
 *    没有租约时省略它是合法请求，有租约时由服务端给出明确冲突。
 */

export type InterventionAction =
  | 'pause'
  | 'resume'
  | 'retry'
  | 'reassign'
  | 'takeover'
  | 'cancel';

/** 节点级路由段：六个动作都有节点级端点（pause 于 R14 补齐，不再用 run 级猜第一个节点）。 */
export type NodeAction = InterventionAction;

/** 后端 InterventionBodyDto 的实际字段名（forbidNonWhitelisted ⇒ 写错即 400）。 */
export interface InterventionPayload {
  reason: string;
  idempotencyKey: string;
  expectedFencingToken?: string;
  toEmployeeId?: string;
}

/**
 * node_run.state → 允许的人工动作；未列出的状态一律只读。
 *
 * 键必须是 DDL `chk_orch_node_run_state`（迁移 1790000000244）的**真实取值**：
 * created / queued / running / blocked / escalated / succeeded / failed /
 * cancelled / taken_over。这里曾经把 resume 挂在 `paused` 上——`paused` 只是
 * **run** 的状态（chk_orch_run_state），node_run 永远不会出现，于是
 * 「pause → resume」这条用户路径在 UI 上不可达（R13 真浏览器验收缺陷 1）。
 * `escalated` 刻意不给动作：升级件的出口是人工处理流程，不做自动放行。
 */
const ACTIONS_BY_STATE: Readonly<Record<string, readonly InterventionAction[]>> = {
  // pause 把在途节点落成 blocked（run 落 paused）；resume / cancel 都是节点级端点
  // （POST /orchestration/nodes/:nodeRunId/{resume,cancel}）。
  blocked: ['resume', 'cancel'],
  failed: ['retry', 'reassign', 'takeover', 'resume'],
  running: ['pause', 'takeover'],
};

export function actionsForState(state: string): readonly InterventionAction[] {
  return ACTIONS_BY_STATE[state] ?? [];
}

export function isReassign(action: InterventionAction): boolean {
  return action === 'reassign';
}

export interface InterventionForm {
  reason: string;
  idempotencyKey: string;
  expectedFencingToken?: string;
  toEmployeeId?: string;
}

/**
 * 组装请求体：空串一律省略（服务端 tokenOf('') 视为非法 ⇒ 409），
 * 避免把「没填」伪装成一个假 token。
 */
export function buildInterventionPayload(form: InterventionForm): InterventionPayload {
  const payload: InterventionPayload = {
    reason: form.reason.trim(),
    idempotencyKey: form.idempotencyKey,
  };
  const token = form.expectedFencingToken?.trim();
  if (token) payload.expectedFencingToken = token;
  const target = form.toEmployeeId?.trim();
  if (target) payload.toEmployeeId = target;
  return payload;
}

/**
 * 幂等键按「一次确认」生成：同一次确认重复点击复用同一键（服务端回原干预行），
 * 关掉对话框再确认则是一份新意图 ⇒ 新键。
 */
export function newIdempotencyKey(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  return `orch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
