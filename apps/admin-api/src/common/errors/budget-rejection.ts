/**
 * W43-C 切片：员工预算账本 / 网关 Key 花费上限两类拒绝的**归一形状**。
 *
 * ## 背景（X-15）
 *
 * 员工预算层（employee/budget、quota-layers）与网关上限层（gateway cap）此前
 * 各自抛出，错误参数形状不一致：同一员工在两侧看到两种失败，运营要翻两处
 * 日志才能拼出一次拒绝的原因。本切片不做统一账本（大工程），只把两层拒绝
 * 对外收敛成同一个形状：
 *
 * ```json
 * {
 *   "layer": "employee_budget | gateway_cap",
 *   "scopeId": "被拒范围 id（账本分配行 / run / employee，或网关 Key id）",
 *   "scope": "账本层 scope（仅员工侧保留）"
 * }
 * ```
 *
 * ## 错误码复用（不新增码）
 *
 * - 员工侧：复用既有 `EMPLOYEE_BUDGET_EXHAUSTED`（409）；
 * - 网关侧：复用既有 `LLM_BUDGET_EXCEEDED`（429）。
 *
 * 本文件只负责装配归一参数；抛出点仍在各业务模块。网关侧抛出点位于
 * `modules/llm-gateway/`（在途切片目录，本切片不改动），其封装接入方式见
 * 网关侧 `gatewayCapRejectionParams`——lead 在抛出点把 Key id 作为 `scopeId`
 * 传入即可复用同一形状。
 */

/** 归一闸层封闭枚举。 */
export const BUDGET_REJECTION_LAYERS = [
  "employee_budget",
  "gateway_cap",
] as const;

/** 归一闸层类型。 */
export type BudgetRejectionLayer = (typeof BUDGET_REJECTION_LAYERS)[number];

/** 归一化拒绝详情（两层对外同形）。 */
export interface BudgetRejectionDetail {
  layer: BudgetRejectionLayer;
  scopeId: string;
}

/** 员工预算账本拒绝入参。 */
export interface EmployeeBudgetRejectionInput {
  /** 账本层 scope：employee / clone / work_item / run。 */
  scope: string;
  /** 被拒范围 id（分配行 / run / employee）。 */
  scopeId: string;
  /** 可用额度（RU，模板渲染用字符串或 number 均可）。 */
  availableRu: number | string;
  /** 本次请求额度（RU）。 */
  requestedRu: number | string;
  /** 稳定拒绝原因 code（对账 / 日志 / 测试断言用，不随文案变化）。 */
  reason?: string;
}

/**
 * 装配员工预算账本拒绝参数。
 *
 * 既有参数键保留：`scopeId` / `availableRu` / `requestedRu` / `reason`；
 * 旧账本层 scope 由 `layer` 移到 `scope`，`layer` 收敛为归一闸层
 * `employee_budget`，保证两层对外同形。
 */
export function employeeBudgetRejectionParams(
  input: EmployeeBudgetRejectionInput,
): Record<string, unknown> {
  const params: Record<string, unknown> = {
    layer: "employee_budget",
    scope: input.scope,
    scopeId: input.scopeId,
    availableRu: input.availableRu,
    requestedRu: input.requestedRu,
  };
  if (input.reason !== undefined) params.reason = input.reason;
  return params;
}

/** 网关 Key 花费上限拒绝入参。 */
export interface GatewayCapRejectionInput {
  /** 被拒范围 id（网关 Key id）。 */
  scopeId: string;
  /** 预算周期标签（如 period / window）。 */
  period?: string;
  /** 上限（微美元）。 */
  capMicroUsd?: number;
  /** 已用（微美元）。 */
  spendMicroUsd?: number;
  /** 本次预估上界（微美元）。 */
  estimateMicroUsd?: number;
  /** 稳定拒绝原因 code（对账 / 日志用）。 */
  reason?: string;
}

/**
 * 装配网关 Key 花费上限拒绝参数（归一形状与员工侧同构）。
 *
 * 网关侧抛出点在 `modules/llm-gateway/`，本切片不改动该目录；此 helper 供
 * 网关封装侧接入：抛出 `LLM_BUDGET_EXCEEDED` 时把 Key id 作为 `scopeId` 传入。
 */
export function gatewayCapRejectionParams(
  input: GatewayCapRejectionInput,
): Record<string, unknown> {
  const params: Record<string, unknown> = {
    layer: "gateway_cap",
    scopeId: input.scopeId,
  };
  if (input.period !== undefined) params.period = input.period;
  if (input.capMicroUsd !== undefined) params.capMicroUsd = input.capMicroUsd;
  if (input.spendMicroUsd !== undefined)
    params.spendMicroUsd = input.spendMicroUsd;
  if (input.estimateMicroUsd !== undefined)
    params.estimateMicroUsd = input.estimateMicroUsd;
  if (input.reason !== undefined) params.reason = input.reason;
  return params;
}
