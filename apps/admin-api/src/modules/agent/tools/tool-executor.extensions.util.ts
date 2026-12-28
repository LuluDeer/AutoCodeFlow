import type { AgentSession } from "../entities/agent-session.entity";
import type { BoundaryVerdict } from "../boundary/agent-boundary.service";
import type { AgentDurableApprovalsService } from "../durable-approvals";
import type { AgentSpillService } from "../spill/spill.service";
import {
  evaluatePreToolHooksTightenOnly,
  fireLifecycleHookSafe,
  type PreToolHooksServicePort,
} from "../hooks/hook-runtime.facade";

export interface ToolExecutorExtensionPorts {
  lifecycleHooks: PreToolHooksServicePort | null;
  durableApprovals: Pick<
    AgentDurableApprovalsService,
    "tryConsumeMatch"
  > | null;
  spillService: Pick<AgentSpillService, "maybeSpillToolOutput"> | null;
}

export function createEmptyToolExecutorExtensionPorts(): ToolExecutorExtensionPorts {
  return {
    lifecycleHooks: null,
    durableApprovals: null,
    spillService: null,
  };
}

function trimNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function resolveSessionProjectId(session: AgentSession): string | null {
  const ctxJson = (session.contextJson ?? {}) as Record<string, unknown>;
  const scopeJson = (session.scopeJson ?? {}) as Record<string, unknown>;
  const direct =
    trimNonEmptyString(ctxJson.projectId) ??
    trimNonEmptyString(scopeJson.projectId);
  if (direct) return direct;
  if (Array.isArray(scopeJson.projects) && scopeJson.projects.length === 1) {
    return trimNonEmptyString(scopeJson.projects[0]);
  }
  return null;
}

export async function applyPreToolLifecycleHooks(
  ports: ToolExecutorExtensionPorts,
  args: {
    session: AgentSession;
    toolName: string;
    toolArgs: Record<string, unknown> | null;
    verdict: BoundaryVerdict;
    approvedApprovalKey: string | null;
    onWarn: (msg: string) => void;
  },
): Promise<BoundaryVerdict> {
  if (!ports.lifecycleHooks || args.verdict.kind === "DENY") {
    return args.verdict;
  }
  // 仅允许一次性/人工审批重放键满足 PreToolUse 的 ask；绝不接受持久化票据（durable:...）。
  const manualApprovedKey =
    args.approvedApprovalKey && !args.approvedApprovalKey.startsWith("durable:")
      ? args.approvedApprovalKey
      : null;
  const hookEval = await evaluatePreToolHooksTightenOnly(ports.lifecycleHooks, {
    sessionId: args.session.id,
    toolName: args.toolName,
    input: args.toolArgs,
    boundaryVerdict: args.verdict,
    approvedApprovalKey: manualApprovedKey,
    onWarn: args.onWarn,
  });
  return hookEval.verdict ?? args.verdict;
}

export async function tryConsumeDurableApprovalIfNeeded(
  ports: ToolExecutorExtensionPorts,
  args: {
    session: AgentSession;
    toolName: string;
    toolArgs: Record<string, unknown> | null;
    verdict: BoundaryVerdict;
    approvedKey: string | null;
    currentPolicyFingerprint: string | null;
  },
): Promise<{
  verdict: BoundaryVerdict;
  durableApprovalId: string | null;
}> {
  if (
    !ports.durableApprovals ||
    args.verdict.kind !== "NEED_APPROVAL" ||
    args.approvedKey ||
    !args.currentPolicyFingerprint
  ) {
    return { verdict: args.verdict, durableApprovalId: null };
  }
  // 逐工具人工闸（approvalRequired）、持久化副作用（effectBound=persisted）及可执行代码源闸
  // 永不交由持久化票据放行。
  if (
    args.verdict.spec.approvalRequired === true ||
    args.verdict.spec.effectBound === "persisted" ||
    args.verdict.approvalCause === "approval_required" ||
    args.verdict.approvalCause === "executable_source"
  ) {
    return { verdict: args.verdict, durableApprovalId: null };
  }
  const ctxJson = (args.session.contextJson ?? {}) as Record<string, unknown>;
  const match = await ports.durableApprovals
    .tryConsumeMatch({
      sessionId: args.session.id,
      employeeId: trimNonEmptyString(ctxJson.employeeId),
      projectId: resolveSessionProjectId(args.session),
      toolName: args.toolName,
      toolTier: args.verdict.spec.tier,
      args: args.toolArgs ?? {},
      policyFingerprint: args.currentPolicyFingerprint,
      isSubagent: Boolean(args.session.parentSessionId),
    })
    .catch((): { matched: false; approval: null } => ({
      matched: false,
      approval: null,
    }));
  if (match.matched && match.approval) {
    return {
      verdict: {
        kind: "ALLOW",
        spec: args.verdict.spec,
        approvedApprovalKey: `durable:${match.approval.id}`,
      },
      durableApprovalId: match.approval.id,
    };
  }
  return { verdict: args.verdict, durableApprovalId: null };
}

export async function maybeSpillLargeToolObservation(
  ports: ToolExecutorExtensionPorts,
  args: {
    sessionId: string;
    stepId: string | null;
    toolCallId: string;
    toolName: string;
    serialized: string;
    observation: { content: string; truncated: boolean };
  },
): Promise<{ content: string; truncated: boolean }> {
  if (!ports.spillService || args.serialized.length <= 4096) {
    return args.observation;
  }
  const spilled = await ports.spillService
    .maybeSpillToolOutput(
      args.sessionId,
      args.stepId,
      args.toolCallId,
      args.toolName,
      args.serialized,
    )
    .catch((): null => null);
  if (spilled?.spilled) {
    return { content: spilled.content, truncated: true };
  }
  return args.observation;
}

export function buildPostToolHookContext(
  sessionId: string,
  toolName: string,
  input: Record<string, unknown> | null,
  result: { isError?: boolean; errorMessage?: string | null },
): Record<string, unknown> {
  return result.isError
    ? {
        sessionId,
        toolName,
        input,
        error: result.errorMessage ?? "unknown",
      }
    : { sessionId, toolName, input };
}

export async function firePostToolHookSafe(
  ports: ToolExecutorExtensionPorts,
  event: "PostToolUse" | "PostToolUseFailure",
  ctx: Record<string, unknown>,
  onWarn: (msg: string) => void,
): Promise<void> {
  await fireLifecycleHookSafe(ports.lifecycleHooks, event, ctx, {
    onError: (err) => onWarn(`${event} hook failed: ${String(err)}`),
  });
}
