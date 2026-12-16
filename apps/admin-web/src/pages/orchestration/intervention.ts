/**
 * P4-C 干预动作矩阵与请求体构造（纯函数，无 React、无 client 静态依赖）。
 *
 * 矩阵是**用户可验收口径**：节点级矩阵只看 node_run.state，run 级矩阵只看
 * run.state（两者取值不同，别混用：paused 只存在于 run 侧）；服务端仍按
 * owner/manager/ADMIN 做细粒度授权，所以这里给出的是「可尝试」的动作集合，
 * 不是权限判定——真正的拒绝以 403/409 回到页面上，绝不在前端吞掉。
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

/** 节点干预和升级处置都显式声明实例归属；整 run 的端点只在路径上传 runId。 */
export interface NodeInterventionPayload extends InterventionPayload {
  runId: string;
}

/** 升级节点可用的处置动作（按钮顺序即推荐顺序）。 */
export const ESCALATION_ACTIONS = ['takeover', 'cancel', 'resume'] as const;

/**
 * node_run.state → 允许的人工动作；未列出的状态一律只读。
 *
 * 键必须是 DDL `chk_orch_node_run_state`（迁移 1790000000244）的**真实取值**：
 * created / queued / running / blocked / escalated / succeeded / failed /
 * cancelled / taken_over。这里曾经把 resume 挂在 `paused` 上——`paused` 只是
 * **run** 的状态（chk_orch_run_state），node_run 永远不会出现，于是
 * 「pause → resume」这条用户路径在 UI 上不可达（R13 真浏览器验收缺陷 1）。
 *
 * `escalated` 在 P4-E 起可动作：SLA 违约后**必须有人收口**，否则节点永远停在
 * 「已升级」。三个动作都是既有六动作里的词，走的是**升级处置端点**
 * （`POST /orchestration/nodes/:id/escalation-disposition`，body 带 action）而不是
 * `nodes/:id/:action`：升级节点的租约口径不同（值班人拿不到旧 holder 的 token），
 * 后端为此单独一条写路径，前端不能假装两者一样。
 */
const ACTIONS_BY_STATE: Readonly<Record<string, readonly InterventionAction[]>> = {
  // pause 把在途节点落成 blocked（run 落 paused）；resume / cancel 都是节点级端点
  // （POST /orchestration/nodes/:nodeRunId/{resume,cancel}）。
  blocked: ['resume', 'cancel'],
  failed: ['retry', 'reassign', 'takeover', 'resume'],
  running: ['pause', 'takeover'],
  // 升级待处置：顺序即推荐顺序（先人接手 → 再强制收口 → 最后才放回队列）。
  // 三个动作都通过升级处置端点提交，见 `isEscalationDisposition`。
  escalated: ESCALATION_ACTIONS,
};

/** 升级态的字面值（与后端 `ESCALATED_STATE` 同源语义，别写第三份）。 */
export const ESCALATION_STATE = 'escalated';

/**
 * 这个动作在当前状态下是否走**升级处置**端点。
 *
 * 判据只有一条：状态是 `escalated` 且动作在处置子集内。写成一个函数而不是让
 * 调用点各自 `state === 'escalated'`，是为了「矩阵改了、提交路径跟着改」不脱节。
 */
export function isEscalationDisposition(
  state: string,
  action: InterventionAction,
): boolean {
  return state === ESCALATION_STATE && ESCALATION_ACTIONS.some((item) => item === action);
}

/** `result.slaBreachedAt`（reconciler 写的升级时刻）→ 毫秒时间戳；非法/缺失为 null。 */
export function breachedAtMs(result: unknown): number | null {
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return null;
  const value = (result as Record<string, unknown>)['slaBreachedAt'];
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * 已升级时长（毫秒）：优先用升级时刻，退回 SLA 到期时刻；都解析不出来为 null。
 *
 * 与后端 `escalatedForMsOf` 同一口径（前端只做展示，不做判据）。
 */
export function escalatedForMs(
  result: unknown,
  slaAt: string | null | undefined,
  now: number,
): number | null {
  const breached = breachedAtMs(result);
  const parsed = breached ?? (slaAt ? Date.parse(slaAt) : Number.NaN);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.trunc(now - parsed));
}

export function actionsForState(state: string): readonly InterventionAction[] {
  return ACTIONS_BY_STATE[state] ?? [];
}

export function isReassign(action: InterventionAction): boolean {
  return action === 'reassign';
}

/** run 级动作：只作用于整个 run，端点见 api.ts 的 pauseRun/resumeRun/cancelRun。 */
export type RunAction = 'pause' | 'resume' | 'cancel';

/**
 * run.state → 允许的 run 级动作。键必须是 DDL `chk_orch_run_state`（迁移
 * 1790000000244）的真实取值：created / running / paused / blocked / succeeded /
 * failed / cancelled。
 *
 * 与后端 OrchestrationInterventionService 的对齐点（改动前先读它）：
 *  · pause 对 **created/running** 开放——它把该 run 全部在途节点置 blocked 并释放
 *    租约；`paused` 再暂停没有在途节点可停，`blocked` 的 run 同样没有，给按钮只会
 *    让用户点出一个「200 但什么都没发生」；
 *  · resume 对 **paused** 开放：非 paused 时服务端一律 409 ORCH_NODE_NOT_RUNNABLE
 *    （reason=resume_not_paused），paused 但无 blocked 节点也是 409
 *    （reason=resume_no_blocked_nodes）；
 *  · cancel 对除终态外的状态开放（终态由服务端补一条幂等审计行，前端不给入口）；
 *  · 未列出的状态（含 succeeded/failed/cancelled 等终态）一律只读。
 */
const RUN_ACTIONS_BY_STATE: Readonly<Record<string, readonly RunAction[]>> = {
  created: ['pause', 'cancel'],
  running: ['pause', 'cancel'],
  paused: ['resume', 'cancel'],
  blocked: ['cancel'],
};

/** 固定展示顺序：三个按钮始终渲染（不可用的置灰），顺序不随状态抖动。 */
export const RUN_ACTION_ORDER: readonly RunAction[] = ['pause', 'resume', 'cancel'];

export function runActionsForState(state: string): readonly RunAction[] {
  return RUN_ACTIONS_BY_STATE[state] ?? [];
}

export function isRunActionAllowed(state: string, action: RunAction): boolean {
  return runActionsForState(state).includes(action);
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

export function buildNodeInterventionPayload(
  runId: string,
  form: InterventionForm,
): NodeInterventionPayload {
  return { ...buildInterventionPayload(form), runId };
}

/** 冲突允许就地核对/修正；无响应或临时失败时结果可能未明，手动重试不能换键。 */
export function keepInterventionOpen(status: number | undefined): boolean {
  return status === undefined || status === 0 || status === 408 || status === 409 ||
    status === 425 || status === 429 || (status >= 500 && status < 600);
}

/**
 * 幂等键按「一次确认」生成：同一次确认重试复用同一键（重复键可能返回 409），
 * 关掉对话框再确认则是一份新意图 ⇒ 新键。
 */
export function newIdempotencyKey(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  return `orch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
