import type { AiService, MultimodalMessage } from "../../ai/ai.service";
import {
  AGENT_TERMINAL_STATUSES,
  type AgentSession,
} from "../entities/agent-session.entity";
import type { AgentStep } from "../entities/agent-step.entity";
import type { AgentKillSwitchService } from "../kill-switch/agent-kill-switch.service";
import type { AgentCompactionService } from "../compaction/agent-compaction.service";
import type { SessionGoalSafeAdmissionResult } from "../session-goal/session-goal.service";
import type { AgentSessionService } from "./agent-session.service";
import {
  finalizeSessionOnBudgetExceeded,
  isWallClockApproachingLimit,
  type FinalizeSessionOnBudgetExceededInput,
} from "./budget-finalizer.helper";
import {
  fireLifecycleHookSafe,
  type PreToolHooksServicePort,
} from "../hooks/hook-runtime.facade";
import { resolveInstructionPromptBlock } from "../workspace-instructions/workspace-instruction-runtime.facade";
import type {
  EmployeeIdentityOwnerContext,
  EmployeeIdentityPromptResult,
} from "../../employee/identity/employee-identity-block";

export const ASK_USER_TOOL_NAME_RUNTIME = "ask_user";
export const ASK_USER_WAITING_FOR = "ask_user";

const TOOL_ERROR_PREFIXES = [
  "【调用失败】",
  "【调用被拒绝】",
  "【调用超时】",
  "【结果未知",
  "【未执行】",
  "【等待人工审批】",
] as const;

/** R16：员工 typed 身份块解析端口（只读投影；缺席即不注入）。 */
export interface EmployeeIdentityBlockResolverPort {
  resolveIdentityBlockForPrompt(
    employeeId: string,
    ctx?: EmployeeIdentityOwnerContext | null,
  ): Promise<EmployeeIdentityPromptResult | null>;
}

export interface EmployeeEnvSummaryResolverPort {
  resolveSafeSummaryForPrompt(
    employeeId: string,
  ): Promise<{ promptBlock: string } | null>;
  /**
   * R16：可选——员工会话 typed 身份块（平台自述 + 员工身份）。
   * 同一端口对象同时承载环境变量摘要与身份块；老调用方不实现本方法时
   * 行为完全不变（fail-open，不注入身份块）。
   */
  resolveIdentityBlockForPrompt?: EmployeeIdentityBlockResolverPort["resolveIdentityBlockForPrompt"];
}

export interface RuntimeExtensionPorts {
  killSwitch: Pick<AgentKillSwitchService, "checkRuntimeAllowed"> | null;
  compaction: Pick<
    AgentCompactionService,
    "shouldTriggerCompaction" | "runCompaction" | "applyLatestCompactionToSteps"
  > | null;
  sessionGoalChecker:
    ((sessionId: string) => Promise<SessionGoalSafeAdmissionResult>) | null;
  lifecycleHooks: PreToolHooksServicePort | null;
  sessionModelResolver:
    | ((
        sessionId: string,
        requirements?: {
          vision?: boolean;
          tools?: boolean;
          estimatedInputTokens?: number;
        },
      ) => Promise<{ providerRef: string | null }>)
    | null;
  employeeEnvSummaryResolver?: EmployeeEnvSummaryResolverPort | null;
}

export function createEmptyRuntimeExtensionPorts(): RuntimeExtensionPorts {
  return {
    killSwitch: null,
    compaction: null,
    sessionGoalChecker: null,
    lifecycleHooks: null,
    sessionModelResolver: null,
    employeeEnvSummaryResolver: null,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function addNormalizedId(target: Set<string>, value: unknown): void {
  if (typeof value !== "string") return;
  const trimmed = value.trim();
  if (trimmed) target.add(trimmed);
}

/**
 * 统一采集会话关联的候选项目 ID（去重、去空白）：
 * - `contextJson.projectId`
 * - `contextJson.extra.projectId`
 * - `scopeJson.projectId`
 * - `scopeJson.projectIds`
 * - `scopeJson.projects`（与边界闸门资源集合约定对齐）
 */
export function extractSessionProjectIds(
  session: Pick<AgentSession, "contextJson" | "scopeJson"> | null | undefined,
): string[] {
  const ids = new Set<string>();
  const ctx = session?.contextJson;
  if (isPlainRecord(ctx)) {
    addNormalizedId(ids, ctx.projectId);
    if (isPlainRecord(ctx.extra)) {
      addNormalizedId(ids, ctx.extra.projectId);
    }
  }
  const scope = session?.scopeJson;
  if (isPlainRecord(scope)) {
    addNormalizedId(ids, scope.projectId);
    if (Array.isArray(scope.projectIds)) {
      for (const item of scope.projectIds) {
        addNormalizedId(ids, item);
      }
    }
    if (Array.isArray(scope.projects)) {
      for (const item of scope.projects) {
        addNormalizedId(ids, item);
      }
    }
  }
  return [...ids];
}

export function extractSessionEmployeeId(
  session: Pick<AgentSession, "contextJson" | "scopeJson"> | null | undefined,
): string | null {
  const ctx = session?.contextJson;
  if (isPlainRecord(ctx)) {
    const direct =
      typeof ctx.employeeId === "string" ? ctx.employeeId.trim() : "";
    if (direct) return direct;
    if (isPlainRecord(ctx.extra)) {
      const nested =
        typeof ctx.extra.employeeId === "string"
          ? ctx.extra.employeeId.trim()
          : "";
      if (nested) return nested;
    }
  }
  const scope = session?.scopeJson;
  if (isPlainRecord(scope)) {
    const scoped =
      typeof scope.employeeId === "string" ? scope.employeeId.trim() : "";
    if (scoped) return scoped;
  }
  return null;
}

export async function checkKillSwitchGate(
  ports: RuntimeExtensionPorts,
  session: AgentSession,
): Promise<{ blocked: boolean; scope?: string; reason?: string }> {
  if (!ports.killSwitch) return { blocked: false };
  const projectIds = extractSessionProjectIds(session);
  const targets: Array<string | null> =
    projectIds.length > 0 ? projectIds : [null];
  for (const projectId of targets) {
    const verdict = await ports.killSwitch.checkRuntimeAllowed(projectId);
    if (!verdict.allowed) {
      return {
        blocked: true,
        scope: verdict.scope,
        reason: verdict.reason ?? "紧急停机闸已开启",
      };
    }
  }
  return { blocked: false };
}

export function isSuccessfulAskUserResult(
  toolName: string | undefined,
  result: {
    content: string;
    needsApproval?: boolean;
    isError?: boolean;
  },
): boolean {
  if (toolName !== ASK_USER_TOOL_NAME_RUNTIME) return false;
  if (result.needsApproval === true || result.isError === true) return false;
  const trimmed = (result.content ?? "").trim();
  if (!trimmed) return false;
  return !TOOL_ERROR_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

export async function ensureWaitingForAskUser(
  sessionService: Pick<AgentSessionService, "requireById" | "markWaiting">,
  sessionId: string,
): Promise<void> {
  const latest = await sessionService.requireById(sessionId);
  if ((AGENT_TERMINAL_STATUSES as readonly string[]).includes(latest.status)) {
    return;
  }
  if (
    latest.status !== "waiting_input" ||
    latest.waitingFor !== ASK_USER_WAITING_FOR
  ) {
    await sessionService.markWaiting(sessionId, ASK_USER_WAITING_FOR);
  }
}

export async function runBudgetGracefulFinalize(args: {
  ai: AiService;
  session: AgentSession;
  messages: MultimodalMessage[];
  exceedKind: NonNullable<FinalizeSessionOnBudgetExceededInput["kind"]>;
  exceedReason: string;
  onWarn: (msg: string) => void;
}) {
  return finalizeSessionOnBudgetExceeded({
    ai: args.ai,
    session: args.session,
    messages: args.messages,
    kind: args.exceedKind,
    reason: args.exceedReason,
    onWarn: args.onWarn,
  });
}

export function checkWallClockReserve(session: AgentSession) {
  return isWallClockApproachingLimit(session);
}

export async function applyRebuildExtensions(
  ports: RuntimeExtensionPorts,
  session: AgentSession,
  rawSteps: AgentStep[],
  baseSystemContent: string,
): Promise<{ steps: AgentStep[]; systemContent: string }> {
  const steps = ports.compaction
    ? await ports.compaction
        .applyLatestCompactionToSteps(session.id, rawSteps)
        .catch(() => rawSteps)
    : rawSteps;
  const instructionBlock = await resolveInstructionPromptBlock(session).catch(
    (): {
      block: string | null;
      sha256: string | null;
      matchedDocIds: string[];
    } => ({
      block: null,
      sha256: null,
      matchedDocIds: [],
    }),
  );
  let systemContent = instructionBlock.block
    ? `${baseSystemContent}\n\n${instructionBlock.block}`
    : baseSystemContent;
  const employeeId = extractSessionEmployeeId(session);
  if (employeeId && ports.employeeEnvSummaryResolver) {
    const resolver = ports.employeeEnvSummaryResolver;
    // R16：先注入不可变 typed 身份块（平台自述 + 员工身份），再注入受控配置键摘要。
    const identityResolver = resolver.resolveIdentityBlockForPrompt;
    if (typeof identityResolver === "function") {
      const identity = await identityResolver
        .call(resolver, employeeId, {
          sessionCreatedBy: session.createdBy ?? null,
        })
        .catch((): null => null);
      const identityBlock =
        identity &&
        identity.status === "ok" &&
        typeof identity.promptBlock === "string"
          ? identity.promptBlock.trim()
          : "";
      if (identityBlock) {
        systemContent = `${systemContent}\n\n${identityBlock}`;
      }
    }
    const envSummary = await resolver
      .resolveSafeSummaryForPrompt(employeeId)
      .catch((): null => null);
    const promptBlock =
      typeof envSummary?.promptBlock === "string"
        ? envSummary.promptBlock.trim()
        : "";
    if (promptBlock) {
      systemContent = `${systemContent}\n\n${promptBlock}`;
    }
  }
  return { steps, systemContent };
}

export async function maybeAutoCompactContext(
  ports: RuntimeExtensionPorts,
  sessionId: string,
  estimatedTokens: number,
  maxTokens: number,
): Promise<boolean> {
  if (!ports.compaction) return false;
  if (!ports.compaction.shouldTriggerCompaction(estimatedTokens, maxTokens)) {
    return false;
  }
  const compacted = await ports.compaction
    .runCompaction(sessionId, {
      contextWindow: maxTokens,
      createdBy: "runtime:auto",
    })
    .catch((): null => null);
  return compacted?.status === "compacted";
}

export async function resolveSessionModelOverride(
  ports: RuntimeExtensionPorts,
  sessionId: string,
  prunedMessages: MultimodalMessage[],
  hasTools: boolean,
): Promise<string | null> {
  if (!ports.sessionModelResolver) return null;
  const visionRequired = prunedMessages.some(
    (m) =>
      Array.isArray(m.content) &&
      m.content.some((p) => p.type === "image_url" || p.type === "video_url"),
  );
  const resolved = await ports
    .sessionModelResolver(sessionId, {
      vision: visionRequired,
      tools: hasTools,
    })
    .catch((): null => null);
  return resolved?.providerRef ?? null;
}

export async function fireRuntimeHookSafe(
  ports: RuntimeExtensionPorts,
  event: "SessionStart" | "Stop",
  ctx: Record<string, unknown>,
  onWarn: (msg: string) => void,
): Promise<void> {
  await fireLifecycleHookSafe(ports.lifecycleHooks, event, ctx, {
    onError: (err) => onWarn(`${event} hook failed: ${String(err)}`),
  });
}

export async function fireStopHookIfTerminal(
  ports: RuntimeExtensionPorts,
  sessionId: string,
  outcome: { status: string; steps: number; reason?: string },
  onWarn: (msg: string) => void,
): Promise<void> {
  if (
    !(AGENT_TERMINAL_STATUSES as readonly string[]).includes(outcome.status)
  ) {
    return;
  }
  await fireRuntimeHookSafe(
    ports,
    "Stop",
    {
      sessionId,
      status: outcome.status,
      steps: outcome.steps,
      reason: outcome.reason,
    },
    onWarn,
  );
}
