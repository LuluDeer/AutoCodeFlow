/**
 * P4-D · 闸门节点（`human_approval` / `wait_event`）人工操作的判据与请求体构造
 * （纯函数，无 React、无 client 静态依赖，与 ../intervention 同口径）。
 *
 * 与后端的对齐点（改动前先读 orchestration-node-gate.controller.ts 与
 * transport/{human-approval,wait-event}-transport.adapter.ts）：
 *  · 两类闸门在「等人」期间节点**保持 running**：传输层建单 / 登记事件键之后刻意
 *    不改节点状态（把「在等」标成 succeeded 等于假装审批已经过了）。因此页面判据
 *    只能是「node_type ∈ {human_approval, wait_event} 且 state === 'running'」；
 *  · 处置结果：allow ⇒ succeeded + 预算结算 + 释放租约；deny ⇒ failed + 预算退回；
 *    事件命中 ⇒ succeeded 且载荷落 `node_run.result`。重复同向处置由服务端幂等；
 *  · 权限：审批端点 `@Roles(ADMIN, USER)`，但**红档**（`needsHuman=true` 或
 *    `riskLevel/risk_level/risk/approvalLevel` ∈ high|red|critical|p0）只有 ADMIN 能
 *    处置，非 ADMIN 由服务端 403 零写入；事件上报端点 `@Roles(ADMIN)`。
 *    所以这里按角色禁用按钮是**可用性**判断，不是授权：服务端 403/409 一律原样
 *    回到页面错误条，前端绝不当成「已成功」。
 */

export type GateKind = 'approval' | 'event';

/** 闸门节点的 node_type 字面值（与 orchestration 节点类型枚举同源）。 */
export const GATE_NODE_TYPES: Readonly<Record<string, GateKind>> = {
  human_approval: 'approval',
  wait_event: 'event',
};

/**
 * 闸门「等待中」的唯一判据：state === 'running'。
 *
 * 刻意不认 `blocked`/`escalated`：blocked 是 pause 之后的收口态（动作在
 * ../intervention 的矩阵里），escalated 是 SLA 违约后的升级件（动作在
 * EscalationPendingPanel / 升级处置端点）。把它们也挂上「批准 / 上报事件」会给出
 * 一条服务端必然 409 的入口。
 */
export const GATE_WAITING_STATE = 'running';

export function isGateWaiting(state: string): boolean {
  return state === GATE_WAITING_STATE;
}

/** node_type → 闸门种类；非闸门节点返回 null。 */
export function gateKindOf(nodeType: string | null | undefined): GateKind | null {
  if (typeof nodeType !== 'string') return null;
  return GATE_NODE_TYPES[nodeType] ?? null;
}

/** 「这个节点实例此刻该显示哪一类人工操作」；不满足返回 null（面板整体不渲染）。 */
export function gateKindFor(
  nodeType: string | null | undefined,
  state: string,
): GateKind | null {
  const kind = gateKindOf(nodeType);
  if (kind === null) return null;
  return isGateWaiting(state) ? kind : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 红档判据：与后端 `isRedGrade` 逐条同一口径（字段名、取值集合都照抄）。
 * 后端仍是唯一裁判——这里只决定「要不要让非 ADMIN 点进一个必然 403 的对话框」。
 */
export function isRedGradeConfig(config: unknown): boolean {
  if (!isRecord(config)) return false;
  if (config['needsHuman'] === true) return true;
  for (const field of ['riskLevel', 'risk_level', 'risk', 'approvalLevel']) {
    const value = config[field];
    if (typeof value !== 'string') continue;
    const normalized = value.trim().toLowerCase();
    if (['high', 'red', 'critical', 'p0'].includes(normalized)) return true;
  }
  return false;
}

/** 角色归一：后端 JWT `role` 是 'admin' | 'user'（缺失按非 ADMIN 处理）。 */
export function isAdminRole(role: string | null | undefined): boolean {
  return role === 'admin';
}

/** 审批处置：ADMIN / USER 都可进；红档只给 ADMIN。 */
export function canDecideApproval(
  role: string | null | undefined,
  redGrade: boolean,
): boolean {
  if (isAdminRole(role)) return true;
  if (role !== 'user') return false;
  return !redGrade;
}

/** 事件上报：端点只对 ADMIN 开放。 */
export function canDeliverEvent(role: string | null | undefined): boolean {
  return isAdminRole(role);
}

/**
 * 节点登记的等待事件键：后端 `resolveEventKey` 先看 `config.eventKey`，再看
 * 实例 `input_snapshot`。生成契约把 `config` 收成空对象，故这里按 unknown 读，
 * 读不到就返回空串（让用户自己填，不伪造默认值）。
 */
export function registeredEventKeyOf(config: unknown): string {
  if (!isRecord(config)) return '';
  const key = config['eventKey'];
  return typeof key === 'string' ? key.trim() : '';
}

/** 后端 DTO 的长度上限（class-validator `@Length`）：前端先拦一遍，省一次 400。 */
export const GATE_RATIONALE_MAX = 2000;
export const GATE_EVENT_KEY_MAX = 200;

/** 处置入参：与 `DecideGateApprovalDto` 同字段（decision / rationale）。 */
export interface GateApprovalPayload {
  decision: 'allow' | 'deny';
  rationale: string;
}

/** 事件上报入参：与 `DeliverWaitEventDto` 同字段（eventKey / payload）。 */
export interface GateEventPayload {
  eventKey: string;
  payload?: Record<string, unknown>;
}

export interface GateFieldErrors {
  rationale?: string;
  eventKey?: string;
  payload?: string;
}

export interface GateApprovalForm {
  decision: 'allow' | 'deny';
  rationale: string;
}

/** 审批表单 → 请求体；字段不合法时 `payload` 为 null（调用方只展示 errors）。 */
export function buildApprovalPayload(
  form: GateApprovalForm,
  labels: { required: string; tooLong: string },
): { errors: GateFieldErrors; payload: GateApprovalPayload | null } {
  const rationale = form.rationale.trim();
  const errors: GateFieldErrors = {};
  if (rationale.length === 0) errors.rationale = labels.required;
  else if (rationale.length > GATE_RATIONALE_MAX) errors.rationale = labels.tooLong;
  if (errors.rationale) return { errors, payload: null };
  return { errors, payload: { decision: form.decision, rationale } };
}

export interface GateEventForm {
  eventKey: string;
  /** 载荷按用户输入的原始文本保留：解析失败要能原地展示错误、不丢输入。 */
  payloadText: string;
}

/**
 * 事件表单 → 请求体。
 *
 * 最小校验：事件键 trim 后非空且不超上限；载荷留空表示不带载荷（后端字段可选），
 * 非空则必须是 **JSON 对象**——数组 / 标量 / 非法 JSON 一律拦在前端，因为后端
 * `@IsObject` 会以 400 拒绝，而这类 400 对用户没有可操作信息。
 */
export function buildEventPayload(
  form: GateEventForm,
  labels: { keyRequired: string; keyTooLong: string; payloadInvalid: string },
): { errors: GateFieldErrors; payload: GateEventPayload | null } {
  const eventKey = form.eventKey.trim();
  const errors: GateFieldErrors = {};
  if (eventKey.length === 0) errors.eventKey = labels.keyRequired;
  else if (eventKey.length > GATE_EVENT_KEY_MAX) errors.eventKey = labels.keyTooLong;

  let payload: Record<string, unknown> | undefined;
  const raw = form.payloadText.trim();
  if (raw.length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) errors.payload = labels.payloadInvalid;
      else payload = parsed;
    } catch {
      errors.payload = labels.payloadInvalid;
    }
  }

  if (errors.eventKey || errors.payload) return { errors, payload: null };
  return { errors, payload: payload ? { eventKey, payload } : { eventKey } };
}
