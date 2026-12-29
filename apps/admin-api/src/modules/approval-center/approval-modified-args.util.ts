/**
 * W59-A2：审批人批准时行内改参（modifiedArgs）的**纯函数口径**与拒批引导。
 *
 * 这里只放判定/归一/摘要——不读库、不写审计、不抛 AppError。服务层
 * （`approval-center.service.ts`）负责把它接到鉴权、四眼原则、审计与底层
 * `AgentApprovalsService.decide` 上；执行体（`tool-executor.service.ts`）只在
 * 「已批准的一次性单带 modifiedArgs」时用它解析生效参数。
 *
 * ## 为什么结构校验必须 fail-closed 且有自己的上限
 *
 * modifiedArgs 来自 HTTP 请求体，是一条**新的写面输入**：它会进入 jsonb 列、
 * 进入审计详情，最终替代模型原始参数被执行。因此入口处必须先过一遍比
 * `JSON.parse` 更严的结构闸：
 *   · 只接受普通对象（数组 / 标量 / null / 非普通对象一律拒）；
 *   · 顶层键 ≤ 64、总键 ≤ 256、嵌套深度 ≤ 12、序列化后 ≤ 16KiB；
 *   · **任意层**出现 `__proto__` / `constructor` / `prototype` 即拒（原型污染键）；
 *   · 只允许 JSON 值（字符串 / 有限数字 / 布尔 / null / 数组 / 普通对象），
 *     拒绝 undefined / 函数 / symbol / bigint / NaN / Infinity / 循环引用。
 *
 * 校验通过后返回**经 JSON round-trip 的深拷贝**：与请求体对象断钩，调用方
 * 可以安全地把它写库或交给后续闸门。
 */
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { ErrorCode } from "../../common/errors/error-codes";
import type { AgentSession } from "../agent/entities/agent-session.entity";
import type {
  AgentBoundaryService,
  BoundaryVerdict,
} from "../agent/boundary/agent-boundary.service";
import type { ToolPolicyGatePort } from "../agent/boundary/tool-policy-gate.collaborator";
import {
  computeApprovalArgsDigest,
  computeApprovalPolicyFingerprint,
} from "../agent/runtime/agent-approvals.service";
import { sanitizeArgs } from "../agent/tools/agent-sanitize.util";
import { tierOf } from "../agent/tools/tool-call-row.util";
import {
  checkWithinPlanGrant,
  type PlanGrantVerdict,
} from "../agent-plan/plan-grant-guard";

/** modifiedArgs 序列化（UTF-8 JSON）后的最大字节数（16 KiB）。 */
export const APPROVAL_MODIFIED_ARGS_MAX_BYTES = 16 * 1024;
/** modifiedArgs 顶层键数上限。 */
export const APPROVAL_MODIFIED_ARGS_MAX_TOP_KEYS = 64;
/** modifiedArgs 递归总键数上限（数组元素不计键）。 */
export const APPROVAL_MODIFIED_ARGS_MAX_TOTAL_KEYS = 256;
/** modifiedArgs 最大嵌套深度（顶层对象为 0）。 */
export const APPROVAL_MODIFIED_ARGS_MAX_DEPTH = 12;
/** modifiedArgs 单个字符串值最大长度（字符）。 */
export const APPROVAL_MODIFIED_ARGS_MAX_STRING_LENGTH = 8000;

/** 任意层禁止出现的原型污染键。 */
export const APPROVAL_MODIFIED_ARGS_FORBIDDEN_KEYS: ReadonlySet<string> =
  new Set(["__proto__", "constructor", "prototype"]);

export type ApprovalModifiedArgsValidation =
  | {
      ok: true;
      value: Record<string, unknown>;
      digest: string;
      message?: undefined;
    }
  | {
      ok: false;
      message: string;
      value?: undefined;
      digest?: undefined;
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value as object) as unknown;
  return proto === Object.prototype || proto === null;
}

/**
 * 结构化校验 modifiedArgs（fail-closed）。任何一条不满足都返回可读中文原因；
 * 调用方在审批中心入口把它映射为 400 `APPROVAL_CENTER_MODIFIED_ARGS_INVALID`。
 */
export function validateApprovalModifiedArgs(
  input: unknown,
): ApprovalModifiedArgsValidation {
  if (input === undefined || input === null) {
    return { ok: false, message: "modifiedArgs 不能为空" };
  }
  if (!isPlainRecord(input)) {
    return {
      ok: false,
      message: "modifiedArgs 必须是 JSON 普通对象（不允许数组 / 标量 / null）",
    };
  }
  const topKeys = Object.keys(input);
  if (topKeys.length === 0) {
    return {
      ok: false,
      message: "modifiedArgs 不能是空对象（如需取消本次调用请直接拒绝审批）",
    };
  }
  if (topKeys.length > APPROVAL_MODIFIED_ARGS_MAX_TOP_KEYS) {
    return {
      ok: false,
      message: `modifiedArgs 顶层键数 ${topKeys.length} 超过上限 ${APPROVAL_MODIFIED_ARGS_MAX_TOP_KEYS}`,
    };
  }

  let totalKeys = 0;
  const ancestors = new WeakSet<object>();

  const walk = (value: unknown, path: string, depth: number): string | null => {
    if (depth > APPROVAL_MODIFIED_ARGS_MAX_DEPTH) {
      return `modifiedArgs 嵌套超过 ${APPROVAL_MODIFIED_ARGS_MAX_DEPTH} 层（${path}）`;
    }
    if (value === null) return null;
    const kind = typeof value;
    if (kind === "string") {
      return (value as string).length > APPROVAL_MODIFIED_ARGS_MAX_STRING_LENGTH
        ? `modifiedArgs.${path} 字符串长度超过上限 ${APPROVAL_MODIFIED_ARGS_MAX_STRING_LENGTH}`
        : null;
    }
    if (kind === "number") {
      return Number.isFinite(value as number)
        ? null
        : `modifiedArgs.${path} 含非有限数值（NaN / Infinity 不可序列化）`;
    }
    if (kind === "boolean") return null;
    if (kind !== "object") {
      return `modifiedArgs.${path} 含不可序列化值（${kind}）`;
    }
    const obj = value as object;
    if (ancestors.has(obj)) {
      return `modifiedArgs.${path} 含循环引用`;
    }
    ancestors.add(obj);
    try {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) {
          const err = walk(value[i], `${path}[${i}]`, depth + 1);
          if (err) return err;
        }
        return null;
      }
      if (!isPlainRecord(value)) {
        return `modifiedArgs.${path} 含非普通对象（只接受 JSON 对象 / 数组）`;
      }
      for (const [key, child] of Object.entries(value)) {
        totalKeys += 1;
        if (totalKeys > APPROVAL_MODIFIED_ARGS_MAX_TOTAL_KEYS) {
          return `modifiedArgs 递归键数超过上限 ${APPROVAL_MODIFIED_ARGS_MAX_TOTAL_KEYS}`;
        }
        if (APPROVAL_MODIFIED_ARGS_FORBIDDEN_KEYS.has(key)) {
          return `modifiedArgs 含禁用键 ${key}（原型污染键在任意层都不允许）`;
        }
        const err = walk(child, path ? `${path}.${key}` : key, depth + 1);
        if (err) return err;
      }
      return null;
    } finally {
      ancestors.delete(obj);
    }
  };

  for (const [key, value] of Object.entries(input)) {
    totalKeys += 1;
    if (totalKeys > APPROVAL_MODIFIED_ARGS_MAX_TOTAL_KEYS) {
      return {
        ok: false,
        message: `modifiedArgs 递归键数超过上限 ${APPROVAL_MODIFIED_ARGS_MAX_TOTAL_KEYS}`,
      };
    }
    if (APPROVAL_MODIFIED_ARGS_FORBIDDEN_KEYS.has(key)) {
      return {
        ok: false,
        message: `modifiedArgs 含禁用键 ${key}（原型污染键在任意层都不允许）`,
      };
    }
    const err = walk(value, key, 1);
    if (err) return { ok: false, message: err };
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(input);
  } catch {
    return { ok: false, message: "modifiedArgs 无法序列化为 JSON" };
  }
  if (typeof serialized !== "string") {
    return { ok: false, message: "modifiedArgs 无法序列化为 JSON" };
  }
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes > APPROVAL_MODIFIED_ARGS_MAX_BYTES) {
    return {
      ok: false,
      message: `modifiedArgs 序列化后 ${bytes} 字节，超过上限 ${APPROVAL_MODIFIED_ARGS_MAX_BYTES} 字节`,
    };
  }
  const value = JSON.parse(serialized) as Record<string, unknown>;
  return { ok: true, value, digest: computeApprovalArgsDigest(value) };
}

// ── 审计用脱敏摘要 ──────────────────────────────────────────────────────────

/** 审计详情里单个 args 摘要（before / after）允许的最大字符数。 */
export const APPROVAL_AUDIT_PREVIEW_MAX_CHARS = 1000;

export interface ApprovalArgsAuditSummary {
  argsDigest: string | null;
  preview: string | null;
  previewTruncated: boolean;
}

function clampAuditPreview(text: string | null): {
  preview: string | null;
  previewTruncated: boolean;
} {
  if (text === null) return { preview: null, previewTruncated: false };
  if (text.length <= APPROVAL_AUDIT_PREVIEW_MAX_CHARS) {
    return { preview: text, previewTruncated: false };
  }
  return {
    preview: text.slice(0, APPROVAL_AUDIT_PREVIEW_MAX_CHARS),
    previewTruncated: true,
  };
}

/**
 * 一组参数 → 审计摘要：**脱敏** JSON 片段（走 `sanitizeArgs` 唯一实现）+ 与
 * approvalKey / argsDigest 同源的规范化摘要（`computeApprovalArgsDigest`）。
 */
export function summarizeApprovalArgsForAudit(
  args: Record<string, unknown> | null | undefined,
): ApprovalArgsAuditSummary {
  if (!args) {
    return { argsDigest: null, preview: null, previewTruncated: false };
  }
  const sanitized = sanitizeArgs(args);
  let text: string;
  try {
    text = JSON.stringify(sanitized) ?? "null";
  } catch {
    text = "[UNSERIALIZABLE]";
  }
  const clamped = clampAuditPreview(text);
  return {
    argsDigest: computeApprovalArgsDigest(args),
    preview: clamped.preview,
    previewTruncated: clamped.previewTruncated,
  };
}

/** 审批行上已存的 `preview`（申请时已脱敏）→ 审计摘要里的 before 片段。 */
export function summarizeStoredApprovalPreview(
  preview: string | null | undefined,
  argsDigest: string | null | undefined,
): ApprovalArgsAuditSummary {
  const clamped = clampAuditPreview(
    typeof preview === "string" ? preview : null,
  );
  return {
    argsDigest: typeof argsDigest === "string" ? argsDigest : null,
    preview: clamped.preview,
    previewTruncated: clamped.previewTruncated,
  };
}

export interface ModifiedArgsAuditDetail {
  applied: true;
  modifiedBy: string;
  before: ApprovalArgsAuditSummary;
  after: ApprovalArgsAuditSummary;
}

/** 改参批准审计详情：before（申请时）/ after（生效参数）脱敏摘要 + 审批人。 */
export function buildModifiedArgsAuditDetail(input: {
  approver: string;
  originalPreview: string | null | undefined;
  originalDigest: string | null | undefined;
  modifiedArgs: Record<string, unknown>;
}): ModifiedArgsAuditDetail {
  return {
    applied: true,
    modifiedBy: input.approver,
    before: summarizeStoredApprovalPreview(
      input.originalPreview,
      input.originalDigest,
    ),
    after: summarizeApprovalArgsForAudit(input.modifiedArgs),
  };
}

// ── 拒批引导（结构化原因分类 + reason 规范化）────────────────────────────────

/** 审批决策 reason 的规范化上限（字符）。 */
export const APPROVAL_DECISION_REASON_MAX_LENGTH = 500;

export const APPROVAL_DENY_REASON_CATEGORIES = [
  "scope_mismatch",
  "policy_violation",
  "risk_unacceptable",
  "insufficient_context",
  "duplicate_or_unnecessary",
  "other",
] as const;
export type ApprovalDenyReasonCategory =
  (typeof APPROVAL_DENY_REASON_CATEGORIES)[number];

export interface ApprovalDenyReasonGuidance {
  category: ApprovalDenyReasonCategory;
  label: string;
  suggestion: string;
}

/** 建议的拒批原因分类与对应处置引导（结构与文案唯一事实源）。 */
export const APPROVAL_DENY_REASON_GUIDANCE: Readonly<
  Record<ApprovalDenyReasonCategory, ApprovalDenyReasonGuidance>
> = {
  scope_mismatch: {
    category: "scope_mismatch",
    label: "目标越界",
    suggestion:
      "目标资源不在会话/项目授权范围内；请让发起人缩小范围或由管理员直接操作。",
  },
  policy_violation: {
    category: "policy_violation",
    label: "违反策略",
    suggestion:
      "调用命中策略或不可覆写的命令黑名单，不得批准；如需继续请走人工直接操作并留痕。",
  },
  risk_unacceptable: {
    category: "risk_unacceptable",
    label: "风险不可接受",
    suggestion:
      "副作用或风险等级超出可接受范围；请拒绝并让发起人改用更安全的工具或方案。",
  },
  insufficient_context: {
    category: "insufficient_context",
    label: "信息不足",
    suggestion:
      "参数或上下文不足以判断影响范围；请补充信息后再处置，不要盲批。",
  },
  duplicate_or_unnecessary: {
    category: "duplicate_or_unnecessary",
    label: "重复或不必要",
    suggestion:
      "相同操作已完成或重复提交，无需再次批准；可指引发起人查看已有结果。",
  },
  other: {
    category: "other",
    label: "其他",
    suggestion: "请在 reason 中写明明确的拒绝原因，便于发起人调整后重新发起。",
  },
};

export function isApprovalDenyReasonCategory(
  value: unknown,
): value is ApprovalDenyReasonCategory {
  return (
    typeof value === "string" &&
    (APPROVAL_DENY_REASON_CATEGORIES as readonly string[]).includes(value)
  );
}

export interface NormalizedApprovalReason {
  text: string | null;
  truncated: boolean;
}

/**
 * 决策理由规范化（拒批侧）：
 *   · 去掉 C0/C1 控制字符（换行/制表保留为空白）；
 *   · 走全仓唯一 `sanitizeSecrets` 脱敏（凭据样式串 / 高熵词元）；
 *   · 截到 {@link APPROVAL_DECISION_REASON_MAX_LENGTH} 字符并标记 truncated。
 */
export function normalizeApprovalDecisionReason(
  reason: unknown,
): NormalizedApprovalReason {
  if (typeof reason !== "string") return { text: null, truncated: false };
  const cleaned = reason
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .trim();
  if (!cleaned) return { text: null, truncated: false };
  // maxLength 传上限 + 1：让脱敏器自己先截断，再据长度判断是否发生过截断；
  // 截断永远发生在打码之后（sanitize-secrets 头注的纪律）。
  const sanitized = sanitizeSecrets(cleaned, {
    maxLength: APPROVAL_DECISION_REASON_MAX_LENGTH + 1,
  });
  const truncated =
    cleaned.length > APPROVAL_DECISION_REASON_MAX_LENGTH ||
    sanitized.length > APPROVAL_DECISION_REASON_MAX_LENGTH;
  const text = sanitized.slice(0, APPROVAL_DECISION_REASON_MAX_LENGTH).trim();
  return {
    text: text.length > 0 ? text : null,
    truncated,
  };
}

// ── 审批时复验（boundary + 策略闸 + 策略指纹）─────────────────────────────────

export interface ModifiedArgsVerificationInput {
  approval: {
    approvalKey: string;
    toolName: string;
    policyFingerprint: string | null;
  };
  session: AgentSession;
  modifiedArgs: Record<string, unknown>;
  boundary: AgentBoundaryService;
  policyGate: ToolPolicyGatePort | null;
}

export type ModifiedArgsVerificationResult =
  | { ok: true; digest: string; reason?: string; message?: string }
  | { ok: false; reason: string; message: string; digest?: string };

/**
 * 审批时对改参后的参数**重跑**既有安全口径（与执行体同一份实现，不另写规则）：
 *   ① 策略指纹：当前生效策略必须与审批单申请时记录的指纹一致（否则授权依据
 *      已变，改参批准在执行时也必然被 tool-executor 的 `checkApprovalPolicyBasis` 拒）；
 *   ② `AgentBoundaryService.check`（带已批准键语义）：参数校验、不可覆写命令
 *      黑名单、scope、硬禁用、危险工具策略、自动化代码源闸——任一 DENY 即拒；
 *   ③ `ToolPolicyGate`（若装配）：工具权限规则表 / 员工 approvalPolicy 的显式
 *      deny 不可被审批或改参覆盖——非 ALLOW 即拒。
 * 任何一步求值异常都按 fail-closed 拒绝（返回 ok:false），不吞成放行。
 */
export async function verifyModifiedArgsForApproval(
  input: ModifiedArgsVerificationInput,
): Promise<ModifiedArgsVerificationResult> {
  const { approval, session, modifiedArgs, boundary, policyGate } = input;

  let currentFingerprint: string | null = null;
  try {
    const policy = boundary.resolveApprovalPolicy();
    currentFingerprint = computeApprovalPolicyFingerprint({
      writeRequiresApproval: policy.writeRequiresApproval,
      dangerousRequiresApproval: policy.dangerousRequiresApproval,
      allowDangerous: policy.allowDangerous,
      executableSourceGate: boundary.resolveExecutableSourceGate(),
    });
  } catch (err: unknown) {
    currentFingerprint = null;
    void err;
  }
  if (!currentFingerprint) {
    return {
      ok: false,
      reason: "policy_fingerprint_unreadable",
      message:
        "当前审批策略指纹不可读，无法证明改参后的授权依据（fail-closed）",
    };
  }
  if (!approval.policyFingerprint) {
    return {
      ok: false,
      reason: "policy_fingerprint_missing",
      message:
        "该审批单没有记录策略指纹（旧单）——无法证明改参后的授权依据，请重新发起审批",
    };
  }
  if (approval.policyFingerprint !== currentFingerprint) {
    return {
      ok: false,
      reason: "policy_fingerprint_mismatch",
      message:
        "审批单记录的策略指纹与当前生效策略不一致（策略已变更）——不能改参批准，请按当前策略重新发起审批",
    };
  }

  let verdict: BoundaryVerdict;
  try {
    verdict = boundary.check(
      session,
      approval.toolName,
      modifiedArgs,
      0,
      approval.approvalKey,
    );
  } catch (err: unknown) {
    return {
      ok: false,
      reason: "boundary_error",
      message: `改参后的安全边界校验求值异常（fail-closed）：${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
  if (verdict.kind !== "ALLOW") {
    return {
      ok: false,
      reason: verdict.kind === "DENY" ? verdict.reason : "approval_required",
      message: verdict.message || "改参后的参数未通过安全边界校验",
    };
  }

  if (policyGate) {
    let gated: BoundaryVerdict;
    try {
      gated = await policyGate.apply({
        session,
        toolName: approval.toolName,
        args: modifiedArgs,
        boundaryVerdict: verdict,
        approvedApprovalKey: approval.approvalKey,
      });
    } catch (err: unknown) {
      return {
        ok: false,
        reason: "policy_gate_error",
        message: `改参后的工具策略闸门求值异常（fail-closed）：${
          err instanceof Error ? err.message : String(err)
        }`,
      };
    }
    if (gated.kind !== "ALLOW") {
      return {
        ok: false,
        reason: gated.kind === "DENY" ? gated.reason : "policy_gate_not_allow",
        message: gated.message || "改参后的参数被工具策略规则拒绝",
      };
    }
  }

  return { ok: true, digest: computeApprovalArgsDigest(modifiedArgs) };
}

export interface PrepareModifiedArgsInput {
  approval: {
    approvalKey: string;
    toolName: string;
    status?: string | null;
    requiredApprovers?: number | null;
    policyFingerprint: string | null;
    preview: string | null | undefined;
    argsDigest: string | null | undefined;
  };
  session: AgentSession | null;
  /** 本次处置的授权依据（admin / owner / delegation）。 */
  basis: string;
  modifiedArgs: Record<string, unknown>;
  boundary: AgentBoundaryService | null;
  policyGate: ToolPolicyGatePort | null;
  approver: string;
}

export type PrepareModifiedArgsResult =
  | {
      kind: "applied";
      modifiedArgs: Record<string, unknown>;
      audit: ModifiedArgsAuditDetail;
    }
  | {
      kind: "reject";
      errorCode: ErrorCode;
      params: Record<string, unknown>;
    };

/**
 * 审批中心 decideOne 的行内改参前置编排：
 *   · 非 pending（已被处置）→ AGENT_APPROVAL_ALREADY_DECIDED；
 *   · 需多人会签（第二人规则）/ 委托代办 → 不允许改参（fail-closed）；
 *   · 边界/会话服务不可读 → 拒绝（无法证明改参安全）；
 *   · 其余交给 {@link verifyModifiedArgsForApproval} 按生效参数重跑既有闸门。
 * 通过时产出待落库的 modifiedArgs 与 before/after 脱敏审计摘要。
 */
export async function prepareModifiedArgsApproval(
  input: PrepareModifiedArgsInput,
): Promise<PrepareModifiedArgsResult> {
  const { approval, session, basis, modifiedArgs } = input;
  if (String(approval.status ?? "pending") !== "pending") {
    return {
      kind: "reject",
      errorCode: ErrorCode.AGENT_APPROVAL_ALREADY_DECIDED,
      params: {
        approvalKey: approval.approvalKey,
        status: String(approval.status ?? "unknown"),
      },
    };
  }
  if (Number(approval.requiredApprovers ?? 1) >= 2) {
    return {
      kind: "reject",
      errorCode: ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_NOT_ALLOWED,
      params: {
        detail:
          "需多人会签（第二人规则）的审批单不支持行内改参，请按原参数逐人会签",
      },
    };
  }
  if (basis === "delegation") {
    return {
      kind: "reject",
      errorCode: ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_NOT_ALLOWED,
      params: { detail: "委托代办不支持行内改参，请由审批人本人处置" },
    };
  }
  if (!input.boundary || !session) {
    return {
      kind: "reject",
      errorCode: ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_REJECTED,
      params: {
        reason: !input.boundary
          ? "boundary_unavailable"
          : "session_unavailable",
        detail: !input.boundary
          ? "安全边界服务未装配，无法验证改参后的参数（fail-closed）"
          : "会话不可读，无法按改参后的参数重跑校验（fail-closed）",
      },
    };
  }
  const verified = await verifyModifiedArgsForApproval({
    approval: {
      approvalKey: approval.approvalKey,
      toolName: approval.toolName,
      policyFingerprint: approval.policyFingerprint,
    },
    session,
    modifiedArgs,
    boundary: input.boundary,
    policyGate: input.policyGate,
  });
  if (!verified.ok) {
    return {
      kind: "reject",
      errorCode: ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_REJECTED,
      params: { reason: verified.reason, detail: verified.message },
    };
  }
  return {
    kind: "applied",
    modifiedArgs,
    audit: buildModifiedArgsAuditDetail({
      approver: input.approver,
      originalPreview: approval.preview,
      originalDigest: approval.argsDigest,
      modifiedArgs,
    }),
  };
}

// ── 执行体消费：已批准单的生效参数解析 ────────────────────────────────────────

export type ApprovedCallArgsResolution =
  | { kind: "none" }
  | { kind: "apply"; args: Record<string, unknown> }
  | { kind: "deny"; message: string };

/** Plan 授权范围守卫的薄封装（与 tool-executor 既有调用逐字同参）。 */
export function evaluatePlanGrantGate(
  session: {
    id: string;
    contextJson?: Record<string, unknown> | null;
    kind?: string | null;
  },
  toolName: string,
  args: Record<string, unknown> | null,
): PlanGrantVerdict {
  return checkWithinPlanGrant({
    sessionId: session.id,
    contextJson: session.contextJson,
    toolName,
    tier: tierOf(toolName),
    args,
    sessionKind: session.kind,
  });
}

/**
 * `sop_get` 的 slug → id 归一（原样搬自 tool-executor，行为逐字一致）。
 * 只处理「缺 sopId 且 slug 为字符串」的调用；slug 解析失败如实返回 error。
 */
export async function resolveSopGetArgs(
  sops:
    { getBySlug: (slug: string) => Promise<{ id: string }> } | null | undefined,
  toolName: string,
  args: Record<string, unknown> | null,
): Promise<
  | { args: Record<string, unknown> | null; error?: undefined }
  | { args: Record<string, unknown> | null; error: string }
> {
  if (
    toolName !== "sop_get" ||
    !args ||
    args.sopId ||
    typeof args.slug !== "string"
  ) {
    return { args };
  }
  if (!sops) {
    return { args, error: "SOP 端口未装配，无法解析 sop_get 的 slug" };
  }
  try {
    const sop = await sops.getBySlug(args.slug);
    return { args: { ...args, sopId: sop.id } };
  } catch (err: unknown) {
    return {
      args,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * N3：**已批准的一次性单是否仍可放行**（原样搬自 tool-executor，文案逐字不变）。
 * 返回 null = 可以；返回字符串 = 拒绝理由。
 *
 * 三道判据（顺序刻意：先"读不到当前策略"，再"这行没记录"，最后"记录的不等于
 * 当前的"——三种情形运维的处置动作不同，不能合并成一句"策略已变更"）：
 *   ① 当前指纹读不到（配置求值抛错）⇒ 拒绝（fail-closed）；
 *   ② 该行没有记录指纹（本列上线前创建的单）⇒ 拒绝（无法证明授权依据）；
 *   ③ 记录的 ≠ 当前的 ⇒ 拒绝（策略收紧 ⇒ 旧授权不再放行）。
 */
export function checkApprovalPolicyBasis(
  row: { policyFingerprint: string | null },
  currentPolicyFingerprint: string | null,
): string | null {
  if (!currentPolicyFingerprint) {
    return (
      `无法读取当前审批策略指纹（配置缺失或解析失败）——` +
      `按 fail-closed 拒绝放行：在不能证明"授权所依据的策略未变"的情况下，` +
      `本调用不执行。请修复策略配置后重新发起审批。`
    );
  }
  if (!row.policyFingerprint) {
    return (
      `该审批单没有记录策略指纹（本机制上线前创建）——` +
      `按 fail-closed 拒绝放行：无法证明它是在当前策略下被批准的。` +
      `请重新发起审批（策略未变时重新批准的代价只是一次点头）。`
    );
  }
  if (row.policyFingerprint !== currentPolicyFingerprint) {
    return (
      `该审批单的授权依据已失效：批准时的策略指纹与当前生效的策略不一致` +
      `（策略已变更/收紧）——按 fail-closed 拒绝放行。` +
      `请按当前策略重新发起审批，不要重复提交同一调用。`
    );
  }
  return null;
}

/**
 * 执行体在 `existingApproval.status === "granted"` 时调用：
 *   · 行上无 modifiedArgs → `none`（未改参，既有行为逐字不变）；
 *   · 有 modifiedArgs → 结构复验 + **按生效参数重跑**计划授权范围守卫；
 *     `sop_get` 的 slug→id 归一对生效参数重做（与申请时同一归一）；
 *   · 任一失败 → `deny`（执行体按拒绝落台账，零副作用）。
 */
export async function resolveApprovedCallArgs(input: {
  approval:
    | {
        status?: string | null;
        modifiedArgs?: Record<string, unknown> | null;
      }
    | null
    | undefined;
  session: Pick<AgentSession, "id" | "contextJson" | "kind">;
  toolName: string;
  sops?: { getBySlug: (slug: string) => Promise<{ id: string }> } | null;
}): Promise<ApprovedCallArgsResolution> {
  const { approval, session, toolName, sops } = input;
  if (
    !approval ||
    approval.status !== "granted" ||
    approval.modifiedArgs == null
  ) {
    return { kind: "none" };
  }
  // 纵深防御：即使落库列被外部改写，执行前仍按同一口径重验结构（fail-closed）。
  const checked = validateApprovalModifiedArgs(approval.modifiedArgs);
  if (!checked.ok) {
    return {
      kind: "deny",
      message: `审批改参 modifiedArgs 不合法（fail-closed）：${checked.message}`,
    };
  }
  const checkedValue = checked.value;
  if (!checkedValue) {
    return {
      kind: "deny",
      message: "审批改参 modifiedArgs 校验通过但缺少值（fail-closed）",
    };
  }
  let effective: Record<string, unknown> = checkedValue;

  const planGrant = evaluatePlanGrantGate(session, toolName, effective);
  if (!planGrant.allowed) {
    return {
      kind: "deny",
      message:
        planGrant.message ?? "计划模式下改参后的调用不在已批准的计划授权范围内",
    };
  }

  const sopResolved = await resolveSopGetArgs(sops, toolName, effective);
  if (sopResolved.error !== undefined) {
    return {
      kind: "deny",
      message: `sop_get 改参后 slug 解析失败：${sopResolved.error}`,
    };
  }
  if (sopResolved.args) effective = sopResolved.args;

  return { kind: "apply", args: effective };
}
