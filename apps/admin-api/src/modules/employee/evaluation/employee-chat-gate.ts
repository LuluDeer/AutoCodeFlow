/**
 * v2 切片 D · `employee_chat` 受控工具级治理薄调用（user 主体）。
 *
 * ## 为什么单独成文件
 * 与 `employee-run-ask-approval.ts` 同一先例：`ToolExecutorService.execute`
 * 体量已顶 size baseline，决策/建单/fail-closed 全部下沉到本文件，executor 侧
 * 只保留一次薄调用 + 端口装配。本文件零 DB 依赖，所有 IO 走传入端口。
 *
 * ## 语义（契约 §2.3，逐条）
 * - `allow` ⇒ 返回 null，调用方继续执行体；
 * - `deny` / 未映射（`resolveToolCapability` 返回 unmapped）/ 求值异常 /
 *   缺 `employeeId` / 缺可解析 subject ⇒ **零执行** + `deniedRow` 台账 +
 *   `【调用被拒绝】…`，绝不退化成放行（fail-closed）；
 * - `ask` ⇒ 复用 executor 的 `requestApproval` 端口建单（稳定键幂等 + awaiting
 *   台账 + markWaiting + 通知），返回 `needsApproval: true`，批准前绝不调用执行体；
 * - 同键已有 `granted` 单 ⇒ 返回 null 复用（批准后重放只执行一次，靠既有一次性
 *   单 consume 语义）；同键 `denied` 单 ⇒ deny；策略指纹不可读 ⇒ fail-closed deny。
 *
 * 与 `handleEmployeeRunGate` 平行但不共用判定：两条路径的主体（user / system）、
 * 求值入口与审计主体不同；`employee_run` 的既有行为逐字不变。
 */
import type { AgentSession } from "../../agent/entities/agent-session.entity";
import type { RecordToolCallInput } from "../../agent/runtime/agent-session.service";
import type { ToolCallRowIds } from "../../agent/tools/tool-call-row.util";
import { deniedRow } from "../../agent/tools/tool-call-row.util";
import { resolveToolCapability } from "./tool-capability-map";
import {
  parseSubjectPrincipal,
  type EmployeeEvaluationService,
} from "./employee-evaluation.service";
import type { EmployeeScopeEvaluation } from "./employee-scope-evaluator";
import {
  handleEmployeeRunGate,
  buildEmployeeGatePorts,
  type EmployeeRunGateApproval,
  type EmployeeRunGateOutcome,
} from "./employee-run-ask-approval";
import type { EmployeeRunEvaluator } from "./employee-run-tool-evaluator";

/** executor 只需要求值服务的三个方法——窄接口便于 fake。 */
export type EmployeeChatEvaluator = Pick<
  EmployeeEvaluationService,
  | "evaluateUserEmployeeChatTool"
  | "linkEmployeeRunAuditApproval"
  | "backfillEmployeeRunAudit"
>;

export interface EmployeeChatGateInput {
  evaluator: EmployeeChatEvaluator | null;
  session: AgentSession;
  toolName: string;
  tier: string;
  args: Record<string, unknown> | null;
  rowIds: ToolCallRowIds;
  approvalKey: string;
  existingApproval: EmployeeRunGateApproval | null;
  policyFingerprint: string | null;
  persist: (row: RecordToolCallInput) => Promise<void>;
  sanitizeArgs: (
    args: Record<string, unknown> | null,
  ) => Record<string, unknown> | null;
  /**
   * 复用 executor 的 `requestApproval`（落单 + awaiting 行 + markWaiting + 通知）。
   * 抛错即视为申请失败 ⇒ fail-closed 拒绝。
   */
  requestApproval: (reason: string, approvalKey: string) => Promise<void>;
  /** best-effort：把新单的 uuid 写进本次求值审计行的 approval_id。 */
  linkAuditApproval: (approvalKey: string) => Promise<void>;
  logWarn: (message: string) => void;
}

/** null = 继续走执行体；对象 = executor 必须立即返回给模型的结果。 */
export type EmployeeChatGateOutcome = {
  content: string;
  truncated: false;
  needsApproval?: boolean;
} | null;

interface ChatDecision {
  /** true = 放行执行体；false = 不执行任何副作用（拒绝或等待审批）。 */
  allowed: boolean;
  reason: string;
  ask?: { reasonCode: string | null; detail: string };
}

/** 未装配 / 未映射 / 缺快照时的统一拒绝文案（不调 evaluator）。 */
function chatDenyReason(
  toolName: string,
  cause:
    | "EVALUATOR_MISSING"
    | "UNMAPPED_TOOL"
    | "EMPLOYEE_ID_MISSING"
    | "SUBJECT_MISSING",
): string {
  return `${toolName}: employee_chat 工具门禁 fail-closed（${cause}）——未执行该工具`;
}

/** 把一次求值结果折叠成 gate 结论（与 `decideEmployeeRunTool` 同构，措辞按 chat）。 */
function decideEmployeeChatTool(
  evaluation: EmployeeScopeEvaluation,
  toolName: string,
): ChatDecision {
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
    reason: `${toolName}: 员工能力求值拒绝（${code}${detail}）——employee_chat 未执行该工具`,
  };
}

function failClosedReason(
  toolName: string,
  cause:
    | "SESSION_MISSING"
    | "POLICY_FINGERPRINT_MISSING"
    | "APPROVAL_REQUEST_FAILED",
  detail = "",
): string {
  return (
    `${toolName}: employee_chat 审批升级 fail-closed（${cause}` +
    `${detail ? `/${detail}` : ""}）——本次调用未执行任何副作用`
  );
}

/**
 * 员工会话门禁总入口。见文件头注释；本函数本身零 DB 依赖，所有 IO 走端口。
 */
export async function handleEmployeeChatGate(
  input: EmployeeChatGateInput,
): Promise<EmployeeChatGateOutcome> {
  const deny = async (reason: string): Promise<EmployeeChatGateOutcome> => {
    await input.persist(
      deniedRow(
        input.rowIds,
        input.tier as RecordToolCallInput["tier"],
        input.sanitizeArgs(input.args),
        reason,
        input.existingApproval?.id ?? null,
      ),
    );
    input.logWarn(
      `Employee chat tool gated: session=${input.session.id} ` +
        `tool=${input.toolName} reason=${reason}`,
    );
    return { content: `【调用被拒绝】${reason}`, truncated: false }; // mutation-residue-ok: 拒绝文案为固定短句，不进截断分支，类型契约要求该字段
  };

  // ① 能力映射：未映射 ⇒ 直接拒绝，不调 evaluator（无能力 key 可求值）。
  const resolution = resolveToolCapability(input.toolName, input.tier);
  if (resolution.status === "not-required") return null;
  if (resolution.status === "unmapped") {
    return deny(chatDenyReason(input.toolName, "UNMAPPED_TOOL"));
  }

  // ② 身份快照：employeeId 来自会话上下文（模型不可改）；subject 来自 createdBy。
  const context = (input.session.contextJson ?? null) as Record<
    string,
    unknown
  > | null;
  const employeeId =
    typeof context?.employeeId === "string" ? context.employeeId.trim() : "";
  if (!employeeId) {
    return deny(chatDenyReason(input.toolName, "EMPLOYEE_ID_MISSING"));
  }
  const subject =
    typeof input.session.createdBy === "string"
      ? input.session.createdBy.trim()
      : "";
  if (parseSubjectPrincipal(subject).kind === "invalid") {
    return deny(chatDenyReason(input.toolName, "SUBJECT_MISSING"));
  }

  // ③ evaluator 缺失 ⇒ fail-closed，不降级为放行。
  if (!input.evaluator) {
    return deny(chatDenyReason(input.toolName, "EVALUATOR_MISSING"));
  }

  // ④ 求值；抛错一律 fail-closed 拒绝（不退化放行）。
  let evaluation: EmployeeScopeEvaluation;
  try {
    evaluation = await input.evaluator.evaluateUserEmployeeChatTool({
      employeeId,
      subject,
      sessionId: input.session.id,
      capabilityKey: resolution.capabilityKey,
      args: input.args ?? {},
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return deny(`${input.toolName}: 员工能力求值异常（fail-closed）：${msg}`);
  }

  const decision = decideEmployeeChatTool(evaluation, input.toolName);
  if (decision.allowed) return null;
  if (!decision.ask) return deny(decision.reason);

  // ⑤ ask：同一键已 granted ⇒ 复用；已 denied ⇒ 拒绝；缺会话/指纹 ⇒ fail-closed。
  if (input.existingApproval?.status === "granted") return null;
  if (input.existingApproval?.status === "denied") {
    return deny(
      `${input.toolName}: 该调用已被人工拒绝（审批单 ${input.approvalKey}），未执行`,
    );
  }
  if (!input.session.id || !input.policyFingerprint) {
    return deny(
      failClosedReason(
        input.toolName,
        !input.session.id ? "SESSION_MISSING" : "POLICY_FINGERPRINT_MISSING",
      ),
    );
  }

  const reason =
    `${decision.reason}；审批单 ${input.approvalKey} 待人工处置，` +
    `批准前不执行任何副作用`;
  try {
    await input.requestApproval(reason, input.approvalKey);
    // 桥接审批单 uuid 到本次求值审计行（best-effort，失败不改主流程）。
    await input.linkAuditApproval(input.approvalKey);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return deny(
      failClosedReason(input.toolName, "APPROVAL_REQUEST_FAILED", msg),
    );
  }

  return {
    content:
      `【需人工审批，已提交审批单】${reason}` +
      `会话已挂起；管理员批准后将自动恢复并重放本次调用，请勿重复提交。`,
    truncated: false, // mutation-residue-ok: 挂起文案为固定短句，不进截断分支，类型契约要求该字段
    needsApproval: true,
  };
}

/**
 * executor 侧员工会话门禁薄装配：在 employee_run（system 主体）与
 * employee_chat（user 主体）两条平行分支间分发。只读工具（tier==="read"）
 * 两分支都不进入；返回 null = 继续执行体，对象 = 立即返回给模型。
 * 决策/建单/回填全在两个薄调用里，这里只做端口装配与分支分发。
 */
export interface EmployeeSessionGateContext {
  session: AgentSession;
  tier: RecordToolCallInput["tier"];
  toolName: string;
  args: Record<string, unknown> | null;
  rowIds: ToolCallRowIds;
  approvalKey: string;
  existingApproval: EmployeeRunGateApproval | null;
  policyFingerprint: string | null;
  persist: (row: RecordToolCallInput) => Promise<void>;
  evaluator: EmployeeRunEvaluator | null;
  approvalRequester: (
    reason: string,
    key: string,
    awaitingPersist: () => Promise<void>,
  ) => Promise<void>;
  sanitizeArgs: (
    args: Record<string, unknown> | null,
  ) => Record<string, unknown> | null;
  logWarn: (message: string) => void;
}

export async function employeeSessionGate(
  ctx: EmployeeSessionGateContext,
): Promise<EmployeeRunGateOutcome | null> {
  const {
    session,
    tier,
    toolName,
    args,
    rowIds,
    approvalKey,
    existingApproval,
    policyFingerprint,
    persist,
    evaluator,
    approvalRequester,
    sanitizeArgs,
    logWarn,
  } = ctx;

  if (session.kind === "employee_run" && tier !== "read") {
    const ports = buildEmployeeGatePorts({
      session,
      toolName,
      tier,
      args,
      rowIds,
      policyFingerprint,
      persist,
      evaluator,
      runApproval: approvalRequester,
      sanitizeArgs,
      logWarn,
    });
    const gate = await handleEmployeeRunGate({
      evaluator,
      session,
      toolName,
      tier,
      args,
      rowIds,
      approvalKey,
      existingApproval,
      policyFingerprint,
      persist,
      ...ports,
    });
    if (gate) return gate;
  }

  if (session.kind === "employee_chat" && tier !== "read") {
    const ports = buildEmployeeGatePorts({
      session,
      toolName,
      tier,
      args,
      rowIds,
      policyFingerprint,
      persist,
      evaluator,
      principalId: session.createdBy ?? undefined,
      runApproval: approvalRequester,
      sanitizeArgs,
      logWarn,
    });
    const gate = await handleEmployeeChatGate({
      evaluator,
      session,
      toolName,
      tier,
      args,
      rowIds,
      approvalKey,
      existingApproval,
      policyFingerprint,
      persist,
      ...ports,
    });
    if (gate) return gate;
  }

  return null;
}
