/**
 * R288-A · `employee_run` 求值门禁的 **ask → 真审批** 薄调用实现。
 *
 * ## 为什么单独成文件
 * `ToolExecutorService.execute` 的体量已顶格（size baseline：nonCommentLines=930 /
 * 最长函数体=658），任何直接新增逻辑都会把 `check-size-caps` 判红。本文件承载
 * 「ask 升级、fail-closed、审计桥接」全部决策，executor 侧只保留一次薄调用。
 *
 * ## 语义
 * - `allow` ⇒ 返回 null，调用方继续执行体；
 * - `ask` ⇒ 用 `requestApproval` 端口复用**既有**申请链路（稳定键 `approvalKey`
 *   幂等 + awaiting 台账 + markWaiting + 通知），返回 `needsApproval:true`；
 *   **批准前绝不调用执行体**，零副作用；
 * - `deny` / 求值异常 / 缺会话 / 指纹不可读 / 申请抛错 ⇒ 落 denied 台账并返回
 *   拒绝文案，绝不退化成放行（fail-closed）。
 *
 * 与 boundary 自身 NEED_APPROVAL 分支互斥：executor 在该分支先返回，不会进入
 * 本文件；若同一键已有 granted 单（boundary 已批过这次调用），视为「人已对
 * 同一工具+同一参数点头」，直接复用、不重复建单。
 */
import type { AgentSession } from "../../agent/entities/agent-session.entity";
import type { AgentApprovalStatus } from "../../agent/entities/agent-approval.entity";
import type { RecordToolCallInput } from "../../agent/runtime/agent-session.service";
import type { ToolCallRowIds } from "../../agent/tools/tool-call-row.util";
import { deniedRow, awaitingRow } from "../../agent/tools/tool-call-row.util";
import { resolveToolCapability } from "./tool-capability-map";
import {
  evaluateEmployeeRunTool,
  type EmployeeRunEvaluator,
} from "./employee-run-tool-evaluator";

/** 调用方传入的既有审批单最小投影（不依赖整个实体）。 */
export interface EmployeeRunGateApproval {
  id: string;
  status: AgentApprovalStatus;
}

export interface EmployeeRunGateInput {
  evaluator: EmployeeRunEvaluator | null;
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
export type EmployeeRunGateOutcome = {
  content: string;
  truncated: false;
  needsApproval?: boolean;
} | null;

/** 该工具对应的能力 key；read/未映射 ⇒ null（没有审计行可回填）。 */
export function employeeAuditCapability(
  toolName: string,
  tier: string,
): string | null {
  const resolution = resolveToolCapability(toolName, tier);
  return resolution.status === "mapped" ? resolution.capabilityKey : null;
}

/**
 * 门禁端口装配（evaluator 消费面）：requestApproval 闭包、审计单桥接回调、
 * 消毒与日志端口。executor 只绑定自己的委托（`runApproval` / `sanitizeArgs` /
 * `logWarn`），不在执行器里堆闭包主体——两条会话路径（employee_run /
 * employee_chat）共用同一工厂，唯一差异是审计桥接主体 `principalId`。
 */
export interface EmployeeGatePorts {
  sanitizeArgs: (
    args: Record<string, unknown> | null,
  ) => Record<string, unknown> | null;
  requestApproval: (reason: string, approvalKey: string) => Promise<void>;
  linkAuditApproval: (approvalKey: string) => Promise<void>;
  logWarn: (message: string) => void;
}

export interface EmployeeGatePortsDeps {
  session: AgentSession;
  toolName: string;
  tier: RecordToolCallInput["tier"];
  args: Record<string, unknown> | null;
  rowIds: ToolCallRowIds;
  policyFingerprint: string | null;
  persist: (row: RecordToolCallInput) => Promise<void>;
  evaluator: EmployeeRunEvaluator | null;
  principalId?: string;
  /** executor 绑定的审批申请（落单 + markWaiting + 通知）；awaiting 台账由本工厂构造。 */
  runApproval: (
    reason: string,
    approvalKey: string,
    awaitingPersist: () => Promise<void>,
  ) => Promise<void>;
  sanitizeArgs: (
    args: Record<string, unknown> | null,
  ) => Record<string, unknown> | null;
  logWarn: (message: string) => void;
}

export function buildEmployeeGatePorts(
  deps: EmployeeGatePortsDeps,
): EmployeeGatePorts {
  const capabilityKey = employeeAuditCapability(deps.toolName, deps.tier);
  const context = deps.session.contextJson as Record<string, unknown> | null;
  const employeeId =
    typeof context?.employeeId === "string" ? context.employeeId : "";
  return {
    sanitizeArgs: deps.sanitizeArgs,
    requestApproval: (reason, key) =>
      deps.runApproval(reason, key, () =>
        deps.persist(
          awaitingRow(
            deps.rowIds,
            deps.tier,
            deps.sanitizeArgs(deps.args),
            key,
            reason,
          ),
        ),
      ),
    linkAuditApproval: async (key) => {
      if (!capabilityKey || !employeeId) return;
      await deps.evaluator?.linkEmployeeRunAuditApproval?.({
        approvalKey: key,
        employeeId,
        capabilityKey,
        args: deps.args ?? {},
        principalId: deps.principalId,
      });
    },
    logWarn: deps.logWarn,
  };
}

/** 台账终态 → audit_action.result_status 的单一映射；非终态返回 null。 */
export function employeeAuditResultOfStatus(
  status: string,
): "success" | "failure" | "rejected" | null {
  if (status === "ok") return "success";
  if (status === "error" || status === "timeout") return "failure";
  if (status === "denied") return "rejected";
  return null;
}

/**
 * 终态回填薄壳（由 executor 的 `persist` 闭包调用）：
 * 非 employee_run / 非终态 / 无能力映射 / 缺 evaluator 一律 no-op；
 * 求值服务内部已做 best-effort + warn，这里再包一层确保**回填失败绝不影响主流程**。
 */
export async function backfillEmployeeAuditOutcome(input: {
  evaluator: EmployeeRunEvaluator | null;
  session: AgentSession;
  toolName: string;
  tier: string;
  args: Record<string, unknown> | null;
  status: string;
  approvalId: string | null;
  logWarn: (message: string) => void;
}): Promise<void> {
  const resultStatus = employeeAuditResultOfStatus(input.status);
  if (
    !resultStatus ||
    (input.session.kind !== "employee_run" &&
      input.session.kind !== "employee_chat")
  )
    return;
  const capabilityKey = employeeAuditCapability(input.toolName, input.tier);
  const context = input.session.contextJson as Record<string, unknown> | null;
  const employeeId =
    typeof context?.employeeId === "string" ? context.employeeId.trim() : "";
  if (
    !capabilityKey ||
    !employeeId ||
    !input.evaluator?.backfillEmployeeRunAudit
  )
    return;
  try {
    // employee_chat 审计行主体是 user:<id>（evaluate() 落 principal_id=subject）；
    // employee_run 保持缺省 system:schedule（既有行为逐字不变）。
    const principalId =
      input.session.kind === "employee_chat"
        ? (input.session.createdBy ?? undefined)
        : undefined;
    await input.evaluator.backfillEmployeeRunAudit({
      employeeId,
      capabilityKey,
      args: input.args ?? {},
      resultStatus,
      approvalId: input.approvalId,
      principalId,
    });
  } catch (err: unknown) {
    input.logWarn(
      `employee audit backfill skipped: ${input.toolName} status=${input.status} ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
  }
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
    `${toolName}: employee_run 审批升级 fail-closed（${cause}` +
    `${detail ? `/${detail}` : ""}）——本次调用未执行任何副作用`
  );
}

/**
 * 员工门禁总入口。见文件头注释；本函数本身零 DB 依赖，所有 IO 走端口。
 */
export async function handleEmployeeRunGate(
  input: EmployeeRunGateInput,
): Promise<EmployeeRunGateOutcome> {
  const deny = async (reason: string): Promise<EmployeeRunGateOutcome> => {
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
      `Employee run tool gated: session=${input.session.id} ` +
        `tool=${input.toolName} reason=${reason}`,
    );
    return { content: `【调用被拒绝】${reason}`, truncated: false }; // mutation-residue-ok: 拒绝文案为固定短句，不进截断分支，类型契约要求该字段
  };

  let decision: Awaited<ReturnType<typeof evaluateEmployeeRunTool>>;
  try {
    decision = await evaluateEmployeeRunTool(
      input.evaluator,
      input.session,
      input.toolName,
      input.tier,
      input.args,
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return deny(`${input.toolName}: 员工能力求值异常（fail-closed）：${msg}`);
  }

  if (decision.allowed) return null;

  if (!decision.ask) return deny(decision.reason);

  // 同一 (会话, 工具, 参数) 已有人工 granted ⇒ 复用同一张单（boundary 已让
  // 人点过头），避免 ask 再建一张 pending 把会话挂死；随后 executor 会照常
  // consume 该单，一次批准后仍只执行一次。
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
    // 桥接审批单 uuid 到审计行：expire 扫描按 (session, status=expired) 回填
    // rejected 时需要这条关联。best-effort，失败不改主流程。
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
