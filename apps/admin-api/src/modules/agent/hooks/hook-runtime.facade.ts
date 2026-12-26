import type { BoundaryVerdict } from "../boundary/agent-boundary.service";
import type { AgentHooksService, HookRunSummary } from "./agent-hooks.service";
import type { HookDecision, HookEvent, HookRunContext } from "./hook.util";

/**
 * Wave 45（W45-4）：Agent 生命周期 Hooks 的运行时门面。
 *
 * - `evaluatePreToolHooksTightenOnly`：单向收紧决策合成器，供工具执行前置接入；
 * - `fireLifecycleHookSafe`：异常隔离旁路触发器，供 PostToolUse / PostToolUseFailure /
 *   SessionStart / Stop 等旁路事件调用，永不抛错打断主流程。
 */

/** 运行时仅需依赖 `AgentHooksService.runHooks` 一法，便于单测注入轻替身。 */
export type PreToolHooksServicePort = Pick<AgentHooksService, "runHooks">;

/** 附加说明文本截断上限（防止单次 Hook 注入过长文本撑爆审批卡片或模型上下文）。 */
export const HOOK_ADDITIONAL_CONTEXT_MAX_CHARS = 2000;

export interface PreToolHookEvalContext extends HookRunContext {
  sessionId?: string;
  toolName: string;
  input?: unknown;
  /**
   * 可选的系统边界裁决（来自 `AgentBoundaryService.check` 及策略闸门）。
   * 传入时严格执行「单向收紧」安全不变量：
   *  - `DENY` 立即短路保持 `DENY`，绝不放宽；
   *  - `NEED_APPROVAL` 绝不因 Hook 返回 `allow` 而降级，仅可被 `deny` 进一步收紧，
   *    或由 `additionalContext` 补充审批说明；
   *  - `ALLOW` 可被 Hook `deny` 收紧为 `DENY`，或被 `ask` 收紧为 `NEED_APPROVAL`。
   */
  boundaryVerdict?: BoundaryVerdict;
  /**
   * 本次具体调用已持有效人工审批单时的重放键；
   * 仅当 `boundaryVerdict.kind === "ALLOW"` 且 Hook 返回 `ask` 时视为已由审批满足，
   * 避免同一调用陷入重复审批死循环；Hook 返回 `deny` 时绝不放行。
   */
  approvedApprovalKey?: string | null;
  /** 是否记入 `agent_hook_runs` 执行账本，默认 true。 */
  record?: boolean;
  /** 调度层异常时的观测告警回调（单条 Hook 失败已由 AgentHooksService 按 onError 收口）。 */
  onWarn?: (message: string) => void;
}

export interface PreToolHookTightenResult {
  /** 单向收紧后的最终三态决策：deny > ask > allow。 */
  decision: HookDecision;
  /** 本次是否由 Hook 实际收紧了决策（allow→ask、allow→deny、ask→deny）。 */
  tightened: boolean;
  /** 阻断或转审批原因说明。 */
  reason?: string;
  /** Hook 提供的附加备注（截断在安全上限内；可用于审批备注或阻断说明）。 */
  additionalContext?: string;
  /** 若入参带了 `boundaryVerdict`，返回合成后的最终 `BoundaryVerdict`。 */
  verdict?: BoundaryVerdict;
  /** 是否因已持有 `approvedApprovalKey` 满足了 Hook 的 `ask` 要求。 */
  satisfiedByApproval: boolean;
  /** 原始 Hook 执行汇总（未装配服务或 boundary=DENY 短路时为 null）。 */
  summary: HookRunSummary | null;
  /** 触发 deny / ask 收紧的钩子名称列表。 */
  triggeredHookNames: string[];
}

export interface FireLifecycleHookSafeOptions {
  /** 是否记入 `agent_hook_runs` 执行账本，默认 true。 */
  record?: boolean;
  /** 旁路 Hook 触发异常时的观测回调（本回调即使抛错也会被安全隔离）。 */
  onError?: (error: unknown, event: HookEvent) => void;
}

function clampAdditionalContext(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length <= HOOK_ADDITIONAL_CONTEXT_MAX_CHARS) return trimmed;
  return `${trimmed.slice(0, HOOK_ADDITIONAL_CONTEXT_MAX_CHARS)}…`;
}

function buildHookRunContext(ctx: PreToolHookEvalContext): HookRunContext {
  const out: HookRunContext = {};
  for (const [key, value] of Object.entries(ctx)) {
    if (
      key === "boundaryVerdict" ||
      key === "approvedApprovalKey" ||
      key === "record" ||
      key === "onWarn" ||
      typeof value === "function"
    ) {
      continue;
    }
    out[key] = value;
  }
  return out;
}

function preserveBoundaryVerdict(
  boundaryVerdict: BoundaryVerdict | undefined,
  summary: HookRunSummary | null,
  additionalContext?: string,
): PreToolHookTightenResult {
  if (boundaryVerdict?.kind === "DENY") {
    return {
      decision: "deny",
      tightened: false,
      reason: boundaryVerdict.message,
      ...(additionalContext ? { additionalContext } : {}),
      verdict: boundaryVerdict,
      satisfiedByApproval: false,
      summary,
      triggeredHookNames: [],
    };
  }
  if (boundaryVerdict?.kind === "NEED_APPROVAL") {
    const mergedMessage = additionalContext
      ? `${boundaryVerdict.message}；钩子备注：${additionalContext}`
      : boundaryVerdict.message;
    return {
      decision: "ask",
      tightened: false,
      reason: mergedMessage,
      ...(additionalContext ? { additionalContext } : {}),
      verdict: additionalContext
        ? { ...boundaryVerdict, message: mergedMessage }
        : boundaryVerdict,
      satisfiedByApproval: false,
      summary,
      triggeredHookNames: [],
    };
  }
  return {
    decision: "allow",
    tightened: false,
    ...(additionalContext ? { additionalContext } : {}),
    ...(boundaryVerdict ? { verdict: boundaryVerdict } : {}),
    satisfiedByApproval: false,
    summary,
    triggeredHookNames: [],
  };
}

function firstFailureHint(summary: HookRunSummary): string | undefined {
  for (const item of summary.results) {
    if (item.decision === "deny" && item.error) {
      const text = item.error.trim();
      if (text.length > 0) return text.slice(0, 300);
    }
  }
  return undefined;
}

/**
 * 单向收紧版 `PreToolUse` 钩子求值器。
 *
 * 安全不变量：
 * 1. 系统 `boundaryVerdict === DENY` 时直接短路返回 `DENY`，绝不调用外部钩子，绝不放宽；
 * 2. 系统 `boundaryVerdict === NEED_APPROVAL` 时，Hook 返回 `allow` 绝不可降级为放行；
 * 3. Hook 返回 `deny` 永远阻断（即便存在既有 `approvedApprovalKey`）；
 * 4. Hook 返回 `ask` 将 `ALLOW` 收紧为 `NEED_APPROVAL` 并附带 `additionalContext` 备注；
 * 5. 刻意忽略 Hook 返回的 `updatedInput`，防止绕过前置 boundary / 审批参数签名校验。
 */
export async function evaluatePreToolHooksTightenOnly(
  hooksService: PreToolHooksServicePort | null | undefined,
  ctx: PreToolHookEvalContext,
): Promise<PreToolHookTightenResult> {
  const { boundaryVerdict, approvedApprovalKey } = ctx;

  // 不变量 1：硬边界已 DENY 时立即短路，零机会放宽。
  if (boundaryVerdict?.kind === "DENY") {
    return preserveBoundaryVerdict(boundaryVerdict, null);
  }

  // 服务未装配：原样保持既有 boundary 裁决（fail-open，但不放宽 NEED_APPROVAL）。
  if (!hooksService || typeof hooksService.runHooks !== "function") {
    return preserveBoundaryVerdict(boundaryVerdict, null);
  }

  let summary: HookRunSummary;
  try {
    summary = await hooksService.runHooks(
      "PreToolUse",
      buildHookRunContext(ctx),
      { record: ctx.record },
    );
  } catch (error) {
    try {
      ctx.onWarn?.(
        `PreToolUse 钩子调度异常（已保持原 boundary 裁决）：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } catch {
      // 忽略告警回调自身异常
    }
    return preserveBoundaryVerdict(boundaryVerdict, null);
  }

  const additionalContext = clampAdditionalContext(summary.additionalContext);

  // 收紧路径 A：任一 Hook 判定 deny → 强制阻断（无论 boundary 是 ALLOW 还是 NEED_APPROVAL）。
  if (summary.decision === "deny") {
    const denyingHooks = summary.results
      .filter((item) => item.decision === "deny")
      .map((item) => item.hookName);
    const label =
      denyingHooks.length > 0 ? denyingHooks.join("、") : "PreToolUse";
    const detail = additionalContext ?? firstFailureHint(summary);
    const reason = detail
      ? `前置生命周期钩子拒绝执行（${label}）：${detail}`
      : `前置生命周期钩子拒绝执行（${label}）`;
    const nextVerdict: BoundaryVerdict | undefined = boundaryVerdict
      ? {
          kind: "DENY",
          reason: "needs_approval",
          message: reason,
        }
      : undefined;
    return {
      decision: "deny",
      tightened: true,
      reason,
      ...(additionalContext ? { additionalContext } : {}),
      ...(nextVerdict ? { verdict: nextVerdict } : {}),
      satisfiedByApproval: false,
      summary,
      triggeredHookNames: denyingHooks,
    };
  }

  // 收紧路径 B：任一 Hook 判定 ask → 转审批并附 additionalContext 备注。
  if (summary.decision === "ask") {
    const askingHooks = summary.results
      .filter((item) => item.decision === "ask")
      .map((item) => item.hookName);
    const label =
      askingHooks.length > 0 ? askingHooks.join("、") : "PreToolUse";

    if (boundaryVerdict?.kind === "NEED_APPROVAL") {
      const note = additionalContext
        ? `${boundaryVerdict.message}；钩子（${label}）备注：${additionalContext}`
        : `${boundaryVerdict.message}；钩子（${label}）同步要求人工审批`;
      return {
        decision: "ask",
        tightened: false,
        reason: note,
        ...(additionalContext ? { additionalContext } : {}),
        verdict: { ...boundaryVerdict, message: note },
        satisfiedByApproval: false,
        summary,
        triggeredHookNames: askingHooks,
      };
    }

    // 若调用方已持有效人工审批单正在重放且 boundary 已放行，则 ask 已被人工批准满足。
    if (boundaryVerdict?.kind === "ALLOW" && approvedApprovalKey) {
      return {
        decision: "allow",
        tightened: false,
        ...(additionalContext ? { additionalContext } : {}),
        verdict: boundaryVerdict,
        satisfiedByApproval: true,
        summary,
        triggeredHookNames: askingHooks,
      };
    }

    const reason = additionalContext
      ? `前置生命周期钩子要求人工审批（${label}）：${additionalContext}`
      : `前置生命周期钩子要求人工审批（${label}）`;
    const nextVerdict: BoundaryVerdict | undefined =
      boundaryVerdict?.kind === "ALLOW"
        ? {
            kind: "NEED_APPROVAL",
            spec: boundaryVerdict.spec,
            message: reason,
            approvalCause: "approval_required",
          }
        : undefined;

    return {
      decision: "ask",
      tightened: true,
      reason,
      ...(additionalContext ? { additionalContext } : {}),
      ...(nextVerdict ? { verdict: nextVerdict } : {}),
      satisfiedByApproval: false,
      summary,
      triggeredHookNames: askingHooks,
    };
  }

  // 路径 C：Hook 判定 allow → 绝不可放宽 boundary（NEED_APPROVAL 仍保持 NEED_APPROVAL）。
  return preserveBoundaryVerdict(boundaryVerdict, summary, additionalContext);
}

/**
 * 旁路触发非阻断生命周期 Hook（`PostToolUse` / `PostToolUseFailure` / `SessionStart` / `Stop` 等）。
 *
 * 强不变量：无论 `hooksService` 缺席、抛出同步/异步异常或告警回调自身出错，
 * 本函数**永不抛错**，绝不打断主流程。
 */
export async function fireLifecycleHookSafe(
  hooksService: PreToolHooksServicePort | null | undefined,
  event: HookEvent,
  ctx: HookRunContext = {},
  options: FireLifecycleHookSafeOptions = {},
): Promise<HookRunSummary | null> {
  if (!hooksService || typeof hooksService.runHooks !== "function") {
    return null;
  }
  try {
    return await hooksService.runHooks(event, ctx, { record: options.record });
  } catch (error) {
    try {
      options.onError?.(error, event);
    } catch {
      // 吞掉观测回调异常，严格维持永不抛错契约。
    }
    return null;
  }
}
