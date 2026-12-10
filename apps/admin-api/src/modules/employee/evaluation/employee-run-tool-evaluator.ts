/**
 * R287-A（重试 slice A）· employee_run 副作用工具统一求值门禁的决策包装。
 *
 * ## 边界
 * 本文件**不修改** `EmployeeEvaluationService`（G/S 来源由并行切片 B/C 负责）。
 * 它只做两件纯逻辑：
 *   ① `resolveToolCapability` 从 `tool-capability-map` 拿 capabilityKey（read → 跳过，
 *      unmapped → fail-closed 拒绝，不调用 evaluator）；
 *   ② `decideEmployeeRunTool` 把 `EmployeeScopeEvaluation` 折叠成 allow/deny/ask：
 *      · allow ⇒ 放行；
 *      · deny / 未知 ⇒ fail-closed 拒绝（不调用执行体）；
 *      · ask（ASK_PENDING_APPROVAL）⇒ 打 `ask` 标记，由 R288-A 的审批薄调用
 *        升级为真审批单（挂起 + 人工批准 → 重放命中 granted → 真正执行）。
 *        **批准前零副作用**，缺审批服务/指纹则同样 fail-closed 拒绝。
 *
 * executor 侧在 boundary 通过之后、执行体之前调用：
 *   `evaluateEmployeeRunTool(evaluator, session, toolName, tier, args)`。
 * evaluator 是 `Pick<EmployeeEvaluationService, "evaluateSystemEmployeeRun">` 的窄口——
 * 单测可以塞 fake，生产由 AgentModule 经 ModuleRef 注入。
 *
 * 为什么用 setter 注入而不是构造器参数：`ToolExecutorService` 的 ctorParams 已在
 * size baseline 顶格（6）；新增构造器参数会让 `check-size-caps` 红。
 */
import type { EmployeeScopeEvaluation } from "./employee-scope-evaluator";
import type { EmployeeEvaluationService } from "./employee-evaluation.service";
import { resolveToolCapability } from "./tool-capability-map";

/** executor 只需要求值服务的方法——窄接口便于 fake。 */
export type EmployeeRunEvaluator = Pick<
  EmployeeEvaluationService,
  | "evaluateSystemEmployeeRun"
  | "evaluateUserEmployeeChatTool"
  | "backfillEmployeeRunAudit"
  | "linkEmployeeRunAuditApproval"
>;

export interface EmployeeRunToolDecision {
  /** true = 放行执行体；false = 不执行任何副作用（拒绝或等待审批）。 */
  allowed: boolean;
  /** 拒绝/挂起原因（含稳定 reasonCode），供台账与模型可见文案复用。 */
  reason: string;
  /**
   * R288-A：ask 分支标记。存在即表示「求值要求人工审批」，调用方必须走
   * 真审批链路；**不得**把它当作 allow 放行，也不得直接 deny 后什么都不做。
   */
  ask?: {
    reasonCode: string | null;
    detail: string;
  };
}

/**
 * 纯决策：把一次求值结果折叠成 gate 结论。
 *
 * `allow` 且 reasonCode 为空 ⇒ 放行；`ask` ⇒ 带标记拒绝（调用方据此升级审批）；
 * 其余（deny / 未知 decision / 非空 reasonCode）⇒ fail-closed 拒绝，reason 带
 * `reasonCode` 与 `reasonDetail` 供运维归因。
 */
export function decideEmployeeRunTool(
  evaluation: EmployeeScopeEvaluation,
  toolName: string,
): EmployeeRunToolDecision {
  const code = evaluation?.reasonCode ?? "UNKNOWN";
  const detail =
    typeof evaluation?.details?.reasonDetail === "string" &&
    evaluation.details.reasonDetail.trim()
      ? `/${evaluation.details.reasonDetail}`
      : "";
  if (evaluation?.decision === "allow" && evaluation.reasonCode === null) {
    return { allowed: true, reason: "" };
  }
  if (evaluation?.decision === "ask") {
    return {
      allowed: false,
      reason: `${toolName}: 员工能力求值需要人工审批（${code}${detail}）——已升级审批单，批准前不执行`,
      ask: { reasonCode: evaluation.reasonCode ?? null, detail },
    };
  }
  return {
    allowed: false,
    reason: `${toolName}: 员工能力求值拒绝（${code}${detail}）——employee_run 未执行该工具`,
  };
}

/** 未装配 / 未映射 / 缺快照时的统一拒绝文案（不调 evaluator）。 */
export function employeeRunToolDenyReason(
  toolName: string,
  cause: "EVALUATOR_MISSING" | "UNMAPPED_TOOL" | "EMPLOYEE_ID_MISSING",
): string {
  return `${toolName}: employee_run 工具门禁 fail-closed（${cause}）——未执行该工具`;
}

/**
 * executor 侧统一门禁入口。
 *
 * - `session.kind !== "employee_run"` 或 `tier === "read"` ⇒ 调用方不应进这里；
 *   这里仍做一次保险（返回 allow，不碰 evaluator），避免误用改变非目标路径。
 * - 未映射工具 ⇒ 直接拒绝，**不调用 evaluator**（无能力 key 可求值）。
 * - evaluator 缺失 ⇒ 直接拒绝并 fail-closed（不降级为放行）。
 * - employeeId 快照缺失 ⇒ 直接拒绝（非法 FK / 匿名路径）。
 * - 其余 ⇒ 调 `evaluateSystemEmployeeRun`（G/S 来源由 B/C 的实现决定），
 *   把结果交给 `decideEmployeeRunTool`；ask 分支在 R288-A 由 executor 侧的
 *   审批薄调用升级为 pending 单，不在此处直接建单（本文件保持零 IO）。
 */
export async function evaluateEmployeeRunTool(
  evaluator: EmployeeRunEvaluator | null,
  session: {
    id: string;
    kind: string;
    contextJson: Record<string, unknown> | null;
  },
  toolName: string,
  tier: string,
  args: Record<string, unknown> | null,
): Promise<EmployeeRunToolDecision> {
  const resolution = resolveToolCapability(toolName, tier);
  if (resolution.status === "not-required") {
    return { allowed: true, reason: "" };
  }
  if (resolution.status === "unmapped") {
    return {
      allowed: false,
      reason: employeeRunToolDenyReason(toolName, "UNMAPPED_TOOL"),
    };
  }
  if (!evaluator) {
    return {
      allowed: false,
      reason: employeeRunToolDenyReason(toolName, "EVALUATOR_MISSING"),
    };
  }
  const context = (session.contextJson ?? null) as Record<
    string,
    unknown
  > | null;
  const employeeId =
    typeof context?.employeeId === "string" ? context.employeeId.trim() : "";
  if (!employeeId) {
    return {
      allowed: false,
      reason: employeeRunToolDenyReason(toolName, "EMPLOYEE_ID_MISSING"),
    };
  }
  const projectId =
    typeof context?.projectId === "string" && context.projectId.trim()
      ? context.projectId.trim()
      : null;
  const evaluation = await evaluator.evaluateSystemEmployeeRun({
    employeeId,
    projectId,
    capabilityKey: resolution.capabilityKey,
    args: args ?? {},
    // R287-C：把会话 id 传给求值服务，让它反查 thread 取 S（无 thread 时
    // 保持 S = E∩G 过渡语义）。
    sessionId: session.id,
  });
  return decideEmployeeRunTool(evaluation, toolName);
}
