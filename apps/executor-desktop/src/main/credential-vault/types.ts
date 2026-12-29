/**
 * R16 净室借鉴：个人桌面节点本地凭据保险库（固定能力壁 + 前后审计收据）。
 *
 * 只借「claim → prepare → 前置审计收据 → prepareSubmission → claimSubmission →
 * cleanup → appendOutcome → settle」的隔离使用协议、三类撤销信号与「不确定即保留
 * 隔离态」的保守语义；命名、状态机实现与落盘格式均为独立设计，未复制参考库代码。
 *
 * 本模块零 Electron 依赖（safeStorage 经 ../token-crypto 的注入式适配器），
 * 可在裸 Node 下被 selftest 直接驱动。
 */

/** 一次凭据使用的状态机状态。终态：settled_ok / settled_failed / revoked / blocked / uncertain。 */
export type CredentialUseState =
  | "claimed"
  | "prepared"
  | "pre_audited"
  | "submission_prepared"
  | "submission_claimed"
  | "submitted"
  | "settled_ok"
  | "settled_failed"
  | "revoked"
  | "blocked"
  | "uncertain";

/** 三类撤销信号：停止 / 审批撤销 / 本地 epoch 递增。 */
export type RevocationSignal = "stop" | "approval_revoked" | "local_epoch";

export type SubmissionOutcome = "ok" | "failed";

export type AuditPhase = "pre_audit" | "delivery" | "outcome" | "revoked" | "settled";

export type AuditOutcome = "ok" | "failed" | "uncertain" | "revoked" | "blocked";

/** 凭据元数据（读面投影：不含密文与明文）。 */
export interface CredentialMeta {
  ref: string;
  label: string | null;
  createdAt: number;
  updatedAt: number;
}

/** 一次使用的读面投影：**永远不含 secret**。 */
export interface UseView {
  useId: string;
  requestId: string;
  credentialRef: string;
  sinkId: string;
  origin: string;
  actor: string;
  sessionId: string;
  state: CredentialUseState;
  createdAt: number;
  deliveredAt: number | null;
  settledAt: number | null;
  outcome: SubmissionOutcome | null;
  revokedReason: RevocationSignal | null;
  uncertainReason: string | null;
}

/** 审计条目（严格白名单字段，无自由文本）。 */
export interface AuditEntryInput {
  phase: AuditPhase;
  actor: string;
  sessionId: string;
  credentialRef: string;
  origin: string;
  requestId: string;
  useId: string;
  outcome?: AuditOutcome;
  signal?: RevocationSignal;
}

export interface AuditReceipt {
  receiptId: string;
}

export interface AuditReceiptPort {
  append(entry: AuditEntryInput): AuditReceipt;
}

/** 结构化错误码：IPC 层按 code 映射为稳定回执，不泄露内部细节。 */
export class VaultError extends Error {
  readonly code: string;
  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = "VaultError";
    this.code = code;
  }
}

/** 标识型字符串的统一白名单（requestId / actor / sessionId / credentialRef）。 */
export const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;
