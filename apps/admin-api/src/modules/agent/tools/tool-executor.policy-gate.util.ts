import { checkCapabilityCall } from "../../capability/capability-call-gate";
import type { BoundaryVerdict } from "../boundary/agent-boundary.service";
import type { ToolPolicyGatePort } from "../boundary/tool-policy-gate.collaborator";
import type { AgentSession } from "../entities/agent-session.entity";
import type { RecordToolCallInput } from "../runtime/agent-session.service";
import * as sanitize from "./agent-sanitize.util";
import { deniedRow, tierOf, type ToolCallRowIds } from "./tool-call-row.util";

export interface CapabilityGateExecutionInput {
  session: AgentSession;
  toolName: string;
  args: Record<string, unknown> | null;
  rowIds: ToolCallRowIds;
  sanitizeArgs: (
    args: Record<string, unknown> | null,
  ) => Record<string, unknown> | null;
  persist: (row: RecordToolCallInput) => Promise<void>;
  logWarn: (message: string) => void;
}

/**
 * 能力调用闸（Wave 33 · C09）薄包装：拒绝时落 denied 台账并返回模型可见文案；放行返回 null。
 */
export async function runCapabilityCallGate(
  input: CapabilityGateExecutionInput,
): Promise<{ content: string; truncated: false } | null> {
  const { session, toolName, args, rowIds, sanitizeArgs, persist, logWarn } =
    input;
  const capabilityCall = await checkCapabilityCall(toolName, args);
  if (capabilityCall.allowed !== false) return null;
  const capabilityReason = sanitize.sanitizeString(capabilityCall.reason);
  await persist(
    deniedRow(rowIds, tierOf(toolName), sanitizeArgs(args), capabilityReason),
  );
  logWarn(
    `Agent tool call denied by capability gate: session=${session.id} ` +
      `tool=${toolName} capability=${capabilityCall.capabilityKey ?? "-"} ` +
      `verdict=${capabilityCall.verdict}`,
  );
  return { content: `【调用被拒绝】${capabilityReason}`, truncated: false };
}

/**
 * 闸门抛错（策略不可读）的 fail-closed 收口：落 denied 台账 + 记 warn + 回模型可见拒绝文案。
 */
export async function handleBoundaryCheckError(
  input: CapabilityGateExecutionInput & { err: unknown },
): Promise<{ content: string; truncated: false }> {
  const {
    session,
    toolName,
    args,
    rowIds,
    sanitizeArgs,
    persist,
    logWarn,
    err,
  } = input;
  const msg = err instanceof Error ? err.message : String(err);
  logWarn(
    `Agent boundary check failed (policy unreadable) — failing closed: ` +
      `session=${session.id} tool=${toolName} err=${sanitize.sanitizeString(msg)}`,
  );
  await persist(
    deniedRow(
      rowIds,
      tierOf(toolName),
      sanitizeArgs(args),
      `策略不可读（fail-closed）：${sanitize.sanitizeString(msg)}`,
    ),
  );
  return {
    content:
      `【调用被拒绝】策略不可读（fail-closed）：${msg}。` +
      `这是环境侧的问题（配置读取失败），不是本次调用本身有问题；` +
      `请让管理员修复配置后重试，本次调用没有任何副作用。`,
    truncated: false,
  };
}

/**
 * Wave 44（W44-1）：在硬边界未 DENY 时组合工具权限规则表与员工版本 approvalPolicy。
 * 闸门未装配时恒原样返回 boundaryVerdict，保持既有单测行为不变。
 */
export async function applyToolPolicyGate(
  gate: ToolPolicyGatePort | null,
  input: {
    session: AgentSession;
    toolName: string;
    args: Record<string, unknown> | null;
    boundaryVerdict: BoundaryVerdict;
    approvedApprovalKey: string | null;
  },
): Promise<BoundaryVerdict> {
  if (!gate || input.boundaryVerdict.kind === "DENY") {
    return input.boundaryVerdict;
  }
  return gate.apply(input);
}
