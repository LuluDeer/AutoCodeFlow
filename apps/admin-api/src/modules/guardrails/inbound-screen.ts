/**
 * Wave 33 / C10 —— 入站方向内容护栏：给「模型读到的指令」补齐半程。
 *
 * 缺口（R69-C10）：`GuardrailsService.evaluateText(direction, text)`
 * （guardrails.service.ts:376）的生产调用点只有一个 `direction="output"`
 * （agent-runtime.service.ts:2266，语义是「工具结果回灌前求值」）。
 * grep `evaluateText("input"` 全部落在 guardrails 自身与测试里——于是员工侧真正
 * 该被检的入站内容（用户消息 / 派单正文 / SOP 正文 / 知识库片段）进模型前不过任何策略。
 *
 * 本文件是**薄封装**：不改判据、不改策略表、不落 guardrail_hits（那是
 * `evaluate(persist:true)` 的既有职责），只做四件事：
 *  1. 固定方向：一律 `evaluateText("input", text)`；
 *  2. 结论归一：`{ blocked, action, matchedRuleIds, matchedPolicyIds, reason, output }`；
 *  3. **fail-open**：求值异常不阻断对话，只 warn + 计数（degraded=true）；
 *  4. **命中即审计**：block 命中写 `guardrails.inbound_blocked`，审计失败只 warn，
 *     绝不改变 blocked 结论（与 guardrails.service.ts:940 的 fail-open 审计同款）。
 *
 * 失败语义（逐条）：
 *  - 端口未装配 ⇒ allow（degraded=false，reason「入站护栏未接线」）；
 *  - 空文本 / 非字符串 ⇒ allow，不调用求值（省一次策略表扫描）；
 *  - 求值抛错 ⇒ allow + degraded=true + stats.errors++ + warn；
 *  - 审计抛错 ⇒ 不改变 blocked，stats.auditFailures++ + warn；
 *  - `killSwitch: true` ⇒ allow（运维开关；不改变计数器口径）。
 *
 * 验收级别：单测 / 内存替身（真 PG / 真 Nest DI 由主控收口）。
 */
import type { GuardrailAction } from "./constants";

/** 入站内容来源分类：只用于审计 detail 与排障，不参与判定。 */
export type InboundScreenStage =
  "user_turn" | "dispatch_task" | "sop" | "kb_fragment" | "unknown";

export interface InboundScreenContext {
  readonly stage?: InboundScreenStage | string;
  readonly sessionId?: string | null;
  readonly employeeId?: string | null;
  readonly userId?: number | string | null;
  readonly username?: string | null;
  /** 调用点标识（如 "agent.runtime.createTurn"），进审计 detail。 */
  readonly source?: string;
}

/** evaluateText 返回体里本层真正消费的字段（结构类型，不依赖 DTO）。 */
export interface InboundEvaluateHit {
  readonly policyId?: string;
  readonly policyName?: string;
  readonly action?: GuardrailAction | string;
  readonly ruleLabel?: string;
  readonly excerpt?: string;
}

export interface InboundEvaluateResult {
  readonly action: GuardrailAction | string;
  readonly blocked: boolean;
  readonly output: string;
  readonly hits: readonly InboundEvaluateHit[];
}

/**
 * 仅取 `evaluateText` 一法：与 agent-runtime.service.ts:568-580 的既有端口同形状，
 * 生产由 GuardrailsService 满足（`Pick` 语义等价，但不 import 服务类）。
 */
export interface InboundScreenEvaluator {
  evaluateText(
    direction: "input" | "output",
    text: string,
  ): Promise<InboundEvaluateResult>;
}

/** 审计口：`AuditService.log` 的结构子集（userId 为数字，与 AuditLogPayload 同口径）。 */
export interface InboundScreenAudit {
  log(payload: {
    action: string;
    resource?: string;
    resourceId?: string;
    userId?: number;
    username?: string;
    detail?: Record<string, unknown>;
    result?: "success" | "failure";
  }): Promise<void>;
}

export interface InboundScreenDeps {
  readonly guardrails: InboundScreenEvaluator;
  readonly audit?: InboundScreenAudit | null;
  /** 运维开关：true 时短路放行（审计 detail 不变）。 */
  readonly killSwitch?: boolean;
  /** warn 口径（缺省 console.warn）。 */
  readonly warn?: (message: string) => void;
}

/** 审计 action 字面量：审计守卫只认 `<域>.<动作>` 字面量，常量引用会失明。 */
export const GUARDRAILS_INBOUND_BLOCKED_ACTION = "guardrails.inbound_blocked";

/** 审计 resource（与 guardrail_policy 的既有写面区分开：这是运行时命中，不是策略变更）。 */
export const GUARDRAILS_INBOUND_RESOURCE = "guardrail";

export interface InboundScreenResult {
  /** 唯一的阻断开关：true = 这一轮不要把这些文本送进模型。 */
  readonly blocked: boolean;
  readonly action: GuardrailAction | "allow";
  /** 命中的规则单元（evaluateText 只暴露 ruleLabel，这是它的稳定单元标识）。 */
  readonly matchedRuleIds: readonly string[];
  readonly matchedPolicyIds: readonly string[];
  /** 可读结论，可直接进日志或拒绝理由。 */
  readonly reason: string;
  /** 可回灌文本：block 时为空串；redact 时是脱敏后文本；其余为原文。 */
  readonly output: string;
  /** true = 求值异常已 fail-open（不是策略放行）。 */
  readonly degraded: boolean;
  readonly hitCount: number;
}

export interface InboundScreenStats {
  evaluations: number;
  blocked: number;
  redacted: number;
  flagged: number;
  allowed: number;
  errors: number;
  auditFailures: number;
}

const stats: InboundScreenStats = {
  evaluations: 0,
  blocked: 0,
  redacted: 0,
  flagged: 0,
  allowed: 0,
  errors: 0,
  auditFailures: 0,
};

/** 计数器快照（返回副本，调用方改不动内部状态）。 */
export function inboundScreenStats(): Readonly<InboundScreenStats> {
  return { ...stats };
}

/** 计数器复位（单测用）。 */
export function resetInboundScreenStats(): void {
  stats.evaluations = 0;
  stats.blocked = 0;
  stats.redacted = 0;
  stats.flagged = 0;
  stats.allowed = 0;
  stats.errors = 0;
  stats.auditFailures = 0;
}

// ── 端口 ──────────────────────────────────────────────────────────────

let ports: InboundScreenDeps | null = null;

/** 装配 / 拆卸端口（单测传 null 复位）。护栏求值只读，进程内共享安全。 */
export function setInboundScreenDeps(next: InboundScreenDeps | null): void {
  ports = next;
}

export function getInboundScreenDeps(): InboundScreenDeps | null {
  return ports;
}

function emptyResult(
  reason: string,
  overrides: Partial<InboundScreenResult> = {},
): InboundScreenResult {
  return {
    blocked: false,
    action: "allow",
    matchedRuleIds: [],
    matchedPolicyIds: [],
    reason,
    output: "",
    degraded: false, // mutation-residue-ok: allow 分支未进入求值，degraded 恒 false
    hitCount: 0,
    ...overrides,
  };
}

function uniqueStrings(values: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) {
      seen.add(value.trim());
    }
  }
  return [...seen];
}

function stageOf(ctx: InboundScreenContext | undefined): string {
  const stage = ctx?.stage;
  return typeof stage === "string" && stage.trim().length > 0
    ? stage.trim()
    : "unknown";
}

/**
 * 入站内容筛查（唯一入口）。
 *
 * `deps` 缺省取已装配端口；`deps` 与端口都缺席 ⇒ allow（未接线不改变既有行为）。
 */
export async function screenInboundText(
  text: string,
  ctx: InboundScreenContext = {},
  deps: InboundScreenDeps | null = ports,
): Promise<InboundScreenResult> {
  if (!deps) {
    return emptyResult("允许：入站护栏未接线（默认放行）");
  }
  const warn = (message: string): void => {
    if (typeof deps.warn === "function") deps.warn(message);
    else console.warn(message);
  };

  if (deps.killSwitch === true) {
    return emptyResult("允许：入站护栏已被运维开关关闭");
  }
  if (typeof text !== "string" || text.trim().length === 0) {
    return emptyResult("允许：空文本，无需筛查");
  }

  stats.evaluations += 1;
  let evaluated: InboundEvaluateResult;
  try {
    evaluated = await deps.guardrails.evaluateText("input", text);
  } catch (err: unknown) {
    stats.errors += 1;
    const detail = err instanceof Error ? err.message : String(err);
    warn(
      `[inbound-screen] evaluateText('input') 失败，fail-open 放行（stage=${stageOf(ctx)}）: ${detail}`,
    );
    return emptyResult(`允许：入站护栏求值异常，fail-open（${detail}）`, {
      degraded: true, // mutation-residue-ok: 求值异常已 warn + errors 计数，degraded 恒 true
      output: text,
    });
  }

  const hits = Array.isArray(evaluated?.hits) ? evaluated.hits : [];
  const matchedRuleIds = uniqueStrings(hits.map((hit) => hit?.ruleLabel));
  const matchedPolicyIds = uniqueStrings(hits.map((hit) => hit?.policyId));
  const blocked = evaluated?.blocked === true || evaluated?.action === "block";
  const action: GuardrailAction | "allow" = blocked
    ? "block"
    : evaluated?.action === "redact"
      ? "redact"
      : evaluated?.action === "flag"
        ? "flag"
        : "allow";

  if (action === "block") {
    stats.blocked += 1;
    const reason =
      `阻断：入站内容命中 ${matchedRuleIds.length} 条规则` +
      (matchedRuleIds.length > 0 ? `（${matchedRuleIds.join("、")}）` : "");
    await writeBlockedAudit(
      deps,
      ctx,
      { matchedRuleIds, matchedPolicyIds, hitCount: hits.length },
      warn,
    );
    // block 结论不回灌原文：output 置空，调用方据此不要拼进 messages。
    return {
      blocked: true,
      action,
      matchedRuleIds,
      matchedPolicyIds,
      reason,
      output: "",
      degraded: false, // mutation-residue-ok: block 分支不回灌原文，degraded 恒 false
      hitCount: hits.length,
    };
  }

  if (action === "redact") {
    stats.redacted += 1;
    return {
      blocked: false,
      action,
      matchedRuleIds,
      matchedPolicyIds,
      reason: `放行：入站内容已按 ${matchedRuleIds.length} 条规则脱敏`,
      output: typeof evaluated.output === "string" ? evaluated.output : text,
      degraded: false, // mutation-residue-ok: redact 分支求值成功，degraded 恒 false
      hitCount: hits.length,
    };
  }

  if (action === "flag") {
    stats.flagged += 1;
    return {
      blocked: false,
      action,
      matchedRuleIds,
      matchedPolicyIds,
      reason: `放行：入站内容命中 ${matchedRuleIds.length} 条 flag 规则，仅留痕`,
      output: text,
      degraded: false, // mutation-residue-ok: flag 分支求值成功，degraded 恒 false
      hitCount: hits.length,
    };
  }

  stats.allowed += 1;
  return {
    blocked: false,
    action: "allow",
    matchedRuleIds,
    matchedPolicyIds,
    reason: "放行：未命中入站策略",
    output: text,
    degraded: false, // mutation-residue-ok: allow 分支求值成功，degraded 恒 false
    hitCount: hits.length,
  };
}

/**
 * 命中审计：`guardrails.inbound_blocked`。失败只 warn + 计数，
 * 不改变 blocked 结论（护栏不能因为审计库抖动而放行）。
 */
async function writeBlockedAudit(
  deps: InboundScreenDeps,
  ctx: InboundScreenContext | undefined,
  payload: {
    matchedRuleIds: readonly string[];
    matchedPolicyIds: readonly string[];
    hitCount: number;
  },
  warn: (message: string) => void,
): Promise<void> {
  const audit = deps.audit;
  if (!audit) return;
  const userId =
    typeof ctx?.userId === "number" && Number.isFinite(ctx.userId)
      ? ctx.userId
      : undefined;
  try {
    await audit.log({
      // 字面量：审计守卫只认 action: "<域>.<动作>"，常量引用会失明（历史教训）
      action: "guardrails.inbound_blocked",
      resource: "guardrail",
      resourceId:
        typeof ctx?.sessionId === "string" && ctx.sessionId.length > 0
          ? ctx.sessionId
          : "inbound",
      ...(userId === undefined ? {} : { userId }),
      ...(typeof ctx?.username === "string" && ctx.username.length > 0
        ? { username: ctx.username }
        : {}),
      detail: {
        stage: stageOf(ctx),
        source:
          typeof ctx?.source === "string" && ctx.source.length > 0
            ? ctx.source
            : "unknown",
        employeeId: ctx?.employeeId ?? null,
        sessionId: ctx?.sessionId ?? null,
        action: "block",
        matchedRuleIds: [...payload.matchedRuleIds],
        matchedPolicyIds: [...payload.matchedPolicyIds],
        hitCount: payload.hitCount,
      },
      result: "failure",
    });
  } catch (err: unknown) {
    stats.auditFailures += 1;
    warn(
      "[inbound-screen] audit " +
        GUARDRAILS_INBOUND_BLOCKED_ACTION +
        " failed (fail-open): " +
        (err instanceof Error ? err.message : String(err)),
    );
  }
}
