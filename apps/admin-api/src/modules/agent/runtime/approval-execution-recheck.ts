/**
 * Wave 60 · R16 净室：**审批执行期连续复核**的纯判定（无 IO、无 DB、无时钟依赖）。
 *
 * ## 为什么需要它
 *
 * 现有链路只在**执行前一刻**检查审批单：`consume` 的条件 UPDATE 钉住
 * `status='granted' ∧ policyFingerprint=当前`，`resolveApprovedCallArgs` 再验
 * 一次改参。这回答的是「**批的那一刻**是否允许」，不是「**此刻**是否仍被允许」：
 *   · 长执行期间人会撤销会话级授权（`revokeSessionGrant`）、策略会收紧（指纹变）、
 *     会话级授权会到期；
 *   · 一次性单领取之后（status=consumed）也可能被运维/审计撤回（status=revoked）。
 * 这些情况下已放行的调用若继续跑完，授权就成了「一次点头管到底」。
 *
 * 本模块把「这张审批事实**现在**还算不算数」抽成确定性纯函数，供执行体在
 * 进入副作用前、以及长执行的间隔点上重复求值（同一输入必得同一结论）。
 *
 * ## 五种判定
 *
 * | decision | 含义 | 调用方动作 |
 * |---|---|---|
 * | `permit` | 授权仍成立（一次性单已被本次调用领取 / 会话级授权仍生效） | 继续执行 |
 * | `revoked` | 已被撤销（revokedAt / status=revoked）或已被拒绝（denied） | 立即中止，写明确终态 |
 * | `expired` | 已过期（expiresAt ≤ now 或 status=expired） | 立即中止 |
 * | `fingerprint_changed` | 批准时策略指纹 ≠ 当前（或当前读不到/记录缺失） | 立即中止（fail-closed） |
 * | `uncertain` | 单据缺失/已被别处领取/参数摘要不一致/状态不是已批准/读取异常 | 立即中止并保留不确定 |
 *
 * `uncertain` 不是「可能可以」：它同样**不放行**（fail-closed），只是把「证不出来」
 * 与「明确被撤销/过期/改策略」区分开，便于运维与审计知道该去查哪一类。
 *
 * ## 判定顺序（有意的）
 *
 * 1. 撤销 → 2. 过期 → 3. 指纹 → 4. 参数摘要 → 5. 状态。
 * 先看「明确否定」再看「状态是否仍可用」：一张已撤销的单即便 status 还是 granted
 * （历史脏行）也必须判 revoked；反过来一张 consumed 的单在「本次调用领取」前提下
 * 才是 permit（否则 consumed_elsewhere）。
 */

/** 执行期复核的五种判定（对外契约）。 */
export type ApprovalRecheckDecision =
  "permit" | "revoked" | "expired" | "fingerprint_changed" | "uncertain";

/** 细粒度原因（用于日志/终态文案；不改变上面的五态判定）。 */
export type ApprovalRecheckReason =
  | "ok"
  | "revoked"
  | "denied"
  | "expired"
  | "expired_status"
  | "policy_fingerprint_changed"
  | "policy_fingerprint_unreadable"
  | "policy_fingerprint_missing"
  | "args_digest_mismatch"
  | "approval_missing"
  | "consumed_elsewhere"
  | "not_granted"
  | "read_error";

/** 复核只需要审批行的这几个字段（构造自 AgentApproval，测试可传最小对象）。 */
export interface ApprovalRecheckSnapshot {
  status?: string | null;
  scope?: string | null;
  policyFingerprint?: string | null;
  argsDigest?: string | null;
  expiresAt?: Date | string | null;
  revokedAt?: Date | string | null;
}

export interface ApprovalRecheckInput {
  /** 审批单快照；null/undefined = 单据缺失（fail-closed → uncertain）。 */
  approval: ApprovalRecheckSnapshot | null | undefined;
  /** 当前生效策略的指纹；null/空 = 读不到（fail-closed → uncertain）。 */
  currentPolicyFingerprint: string | null | undefined;
  /** 复核时刻（默认 now；测试可注入固定时刻）。 */
  now?: Date | string | number;
  /**
   * 本次调用是否已通过 `consume` 领取了这张**一次性**审批单。
   * 领取后 status 会变成 consumed —— 那是正常态，不是「被别处用掉」。
   * 会话级授权（scope=session，从不 consume）保持 false。
   */
  claimedByThisCall?: boolean;
  /**
   * 可选：按**生效参数**现算的 argsDigest（无改参时传入）。
   * 若与单据记录不一致 → uncertain（批的与要跑的不是同一组参数）。
   * 有 modifiedArgs（审批人改参批准）时调用方应传 null：改参本身就是被批准的差异。
   */
  expectedArgsDigest?: string | null;
}

export interface ApprovalRecheckResult {
  decision: ApprovalRecheckDecision;
  reason: ApprovalRecheckReason;
  /** 是否放行（== decision === "permit"）。 */
  permit: boolean;
  /** 可直接展示/落库的中文说明（permit 时为空串）。 */
  message: string;
  /** 复核看到的单据状态（诊断用）。 */
  approvalStatus: string | null;
}

function toMs(value: Date | string | number | null | undefined): number | null {
  if (value == null) return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function nonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function result(
  decision: ApprovalRecheckDecision,
  reason: ApprovalRecheckReason,
  message: string,
  approvalStatus: string | null,
): ApprovalRecheckResult {
  return {
    decision,
    reason,
    permit: decision === "permit",
    message,
    approvalStatus,
  };
}

/**
 * 求值一张审批事实在**此刻**是否仍然允许继续执行。
 *
 * 纯函数：不读时钟（now 由入参传入）、不访问数据库、不抛异常。
 */
export function evaluateApprovalRecheck(
  input: ApprovalRecheckInput,
): ApprovalRecheckResult {
  const approval = input.approval ?? null;
  const nowMs = toMs(input.now) ?? Date.now();
  const status = nonEmpty(approval?.status)?.toLowerCase() ?? null;

  if (!approval) {
    return result(
      "uncertain",
      "approval_missing",
      "审批单不存在或已被清理，无法证明本次调用仍被授权（fail-closed）。",
      null,
    );
  }

  // ① 撤销 / 拒绝：明确否定，优先于任何状态判断。
  const revokedMs = toMs(approval.revokedAt);
  if (revokedMs !== null || status === "revoked") {
    return result(
      "revoked",
      "revoked",
      "审批单已被撤销，本次调用不再被允许继续执行。",
      status,
    );
  }
  if (status === "denied") {
    return result(
      "revoked",
      "denied",
      "审批单已被拒绝，本次调用不得执行。",
      status,
    );
  }

  // ② 过期（时间或状态）。
  const expiresMs = toMs(approval.expiresAt);
  if (expiresMs !== null && expiresMs <= nowMs) {
    return result(
      "expired",
      "expired",
      "审批单已过期，本次调用不再被允许继续执行。",
      status,
    );
  }
  if (status === "expired") {
    return result(
      "expired",
      "expired_status",
      "审批单状态为已过期，本次调用不得继续执行。",
      status,
    );
  }

  // ③ 策略指纹：读不到 / 未记录 / 不一致，三态都 fail-closed。
  const current = nonEmpty(input.currentPolicyFingerprint);
  if (!current) {
    return result(
      "uncertain",
      "policy_fingerprint_unreadable",
      "无法读取当前审批策略指纹，不能证明授权依据未变（fail-closed）。",
      status,
    );
  }
  // 注：字段**省略**（undefined）表示调用方未携带该项（精简快照）——该项不参与
  // 判定；显式 null 仍按「未记录」fail-closed。生产快照来自完整实体行，二者可区分。
  if (approval.policyFingerprint !== undefined) {
    const recorded = nonEmpty(approval.policyFingerprint);
    if (!recorded) {
      return result(
        "uncertain",
        "policy_fingerprint_missing",
        "审批单没有记录策略指纹，无法证明它是在当前策略下被批准的（fail-closed）。",
        status,
      );
    }
    if (recorded !== current) {
      return result(
        "fingerprint_changed",
        "policy_fingerprint_changed",
        "批准时的策略指纹与当前生效策略不一致（策略已变更/收紧），原授权不再成立。",
        status,
      );
    }
  }

  // ④ 参数摘要（可选）：批的与要跑的不是同一组参数 -> uncertain。
  const expectedDigest = nonEmpty(input.expectedArgsDigest);
  const recordedDigest = nonEmpty(approval.argsDigest);
  if (expectedDigest && recordedDigest && expectedDigest !== recordedDigest) {
    return result(
      "uncertain",
      "args_digest_mismatch",
      "审批单记录的参数摘要与本次调用不一致，无法证明批的就是这次调用（fail-closed）。",
      status,
    );
  }

  // ⑤ 状态：granted 可直接放行；consumed 仅当本次调用已领取时放行。
  if (status === "granted") {
    return result("permit", "ok", "", status);
  }
  if (status === "consumed") {
    if (input.claimedByThisCall) {
      return result("permit", "ok", "", status);
    }
    return result(
      "uncertain",
      "consumed_elsewhere",
      "审批单已被其他调用领取（一张一次性单只放行一次），本次调用不能继续执行。",
      status,
    );
  }

  return result(
    "uncertain",
    "not_granted",
    `审批单当前状态（${status ?? "unknown"}）不是已批准，本次调用不能继续执行（fail-closed）。`,
    status,
  );
}

/**
 * 把复核失败结果拼成落库/回给模型的一行中文说明。
 * （单独导出，调用方与测试共用同一份文案口径。）
 */
export function describeApprovalRecheckFailure(
  evaluation: ApprovalRecheckResult,
  approvalKey: string,
  timing: "pre_execution" | "mid_execution" = "pre_execution",
): string {
  if (evaluation.permit) return "";
  const where =
    timing === "mid_execution"
      ? "执行期间复核未通过（已请求中止；若副作用可能已发生，请先核实再重试）"
      : "执行前复核未通过（未执行任何副作用）";
  return (
    `审批执行期复核拒绝（decision=${evaluation.decision}, reason=${evaluation.reason}）：` +
    `${evaluation.message} 审批单 ${approvalKey} 已失效或无法证明仍被授权——${where}。`
  );
}
