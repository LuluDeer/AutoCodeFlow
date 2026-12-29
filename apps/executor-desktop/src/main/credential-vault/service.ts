/**
 * R16 净室借鉴：本地凭据隔离使用协议（状态机 + 撤销保守语义）。
 *
 * 协议：claim → prepare → 前置审计收据 → prepareSubmission → claimSubmission →
 *       deliver（固定 sink 消费）→ cleanup → appendOutcome → settle。
 *
 * 撤销：stop / approval_revoked / local_epoch 三类信号任一命中后——
 *   · 未交付的使用 0 次明文交付、0 次提交；
 *   · 已结算的终态不被改写；晚到的 outcome 不会把 revoked/uncertain 复活。
 * 审计失败：前置失败 → blocked（阻断交付）；后置失败或可能已生效 → uncertain（保留隔离态）。
 */
import { createHash, randomBytes } from "node:crypto";
import type { AuditReceiptPort, CredentialMeta, SubmissionOutcome, UseView, RevocationSignal } from "./types";
import { SAFE_ID_PATTERN, VaultError } from "./types";
import type { CredentialStore } from "./store";
import type { DeclaredSink, SinkRegistry, SinkView } from "./sinks";

const TERMINAL_STATES: ReadonlySet<string> = new Set([
  "settled_ok",
  "settled_failed",
  "revoked",
  "blocked",
  "uncertain",
]);

const SINK_ORIGIN_FALLBACK = "";

export interface BeginUseInput {
  requestId: string;
  credentialRef: string;
  sinkId: string;
  actor: string;
  sessionId: string;
}

export interface OutcomeInput {
  eventId: string;
  outcome: SubmissionOutcome;
}

export interface CredentialVaultServiceOptions {
  store: CredentialStore;
  audit: AuditReceiptPort;
  sinks: SinkRegistry;
  now?: () => number;
  newId?: (prefix: string) => string;
  /** 内存里保留的使用记录上限（有界，只淘汰终态最旧项）。 */
  maxUses?: number;
}

export interface VaultStatus {
  credentials: number;
  activeUses: number;
  epoch: number;
  sinks: number;
}

interface UseRecord {
  useId: string;
  requestId: string;
  credentialRef: string;
  sinkId: string;
  origin: string;
  actor: string;
  sessionId: string;
  state: UseView["state"];
  createdAt: number;
  epoch: number;
  fingerprint: string;
  deliveredAt: number | null;
  settledAt: number | null;
  cleanedAt: number | null;
  outcome: SubmissionOutcome | null;
  revokedReason: RevocationSignal | null;
  uncertainReason: string | null;
  preAuditReceipt: string | null;
  submissionToken: string | null;
  secret?: string;
  eventIds: Set<string>;
}

function assertSafeId(value: unknown, name: string): string {
  if (typeof value !== "string" || !SAFE_ID_PATTERN.test(value)) {
    throw new VaultError("invalid_request", `invalid ${name}`);
  }
  return value;
}

export class CredentialVaultService {
  private readonly uses = new Map<string, UseRecord>();
  private readonly useByRequest = new Map<string, string>();
  private readonly now: () => number;
  private readonly newId: (prefix: string) => string;
  private readonly maxUses: number;
  private epoch = 0;

  constructor(private readonly opts: CredentialVaultServiceOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.newId = opts.newId ?? ((prefix) => `${prefix}_${randomBytes(10).toString("hex")}`);
    this.maxUses = opts.maxUses ?? 200;
  }

  // ── 凭据与 sink 的只读面 ────────────────────────────────────────────────
  listCredentials(): CredentialMeta[] {
    return this.opts.store.list();
  }

  listSinks(): SinkView[] {
    return this.opts.sinks.list();
  }

  registerSink(sink: DeclaredSink): void {
    this.opts.sinks.declare(sink);
  }

  status(): VaultStatus {
    let activeUses = 0;
    for (const rec of this.uses.values()) {
      if (!TERMINAL_STATES.has(rec.state)) activeUses += 1;
    }
    return {
      credentials: this.opts.store.list().length,
      activeUses,
      epoch: this.epoch,
      sinks: this.opts.sinks.list().length,
    };
  }

  listUses(sessionId?: string): UseView[] {
    const out: UseView[] = [];
    for (const rec of this.uses.values()) {
      if (sessionId === undefined || rec.sessionId === sessionId) out.push(this.view(rec));
    }
    return out.sort((a, b) => a.createdAt - b.createdAt);
  }

  getView(useId: string): UseView {
    return this.view(this.requireUse(useId));
  }

  // ── 协议各步 ────────────────────────────────────────────────────────────
  beginUse(input: BeginUseInput): UseView {
    assertSafeId(input.requestId, "requestId");
    assertSafeId(input.credentialRef, "credentialRef");
    assertSafeId(input.sinkId, "sinkId");
    assertSafeId(input.actor, "actor");
    assertSafeId(input.sessionId, "sessionId");
    const fingerprint = createHash("sha256")
      .update([input.credentialRef, input.sinkId, input.actor, input.sessionId].join("\u0000"))
      .digest("hex");
    const existingId = this.useByRequest.get(input.requestId);
    if (existingId) {
      const existing = this.uses.get(existingId);
      if (!existing) throw new VaultError("use_not_found");
      if (existing.fingerprint !== fingerprint) throw new VaultError("request_conflict");
      return this.view(existing);
    }
    const sink = this.opts.sinks.get(input.sinkId);
    if (!this.opts.store.has(input.credentialRef)) {
      throw new VaultError("credential_missing");
    }
    const useId = this.newId("use");
    const rec: UseRecord = {
      useId,
      requestId: input.requestId,
      credentialRef: input.credentialRef,
      sinkId: input.sinkId,
      origin: sink.origin,
      actor: input.actor,
      sessionId: input.sessionId,
      state: "claimed",
      createdAt: this.now(),
      epoch: this.epoch,
      fingerprint,
      deliveredAt: null,
      settledAt: null,
      cleanedAt: null,
      outcome: null,
      revokedReason: null,
      uncertainReason: null,
      preAuditReceipt: null,
      submissionToken: null,
      eventIds: new Set<string>(),
    };
    this.uses.set(useId, rec);
    this.useByRequest.set(input.requestId, useId);
    this.prune();
    return this.view(rec);
  }

  /** claimed → prepared：把明文读入内存（仅主进程可见），不返回明文。 */
  prepare(useId: string): UseView {
    const rec = this.requireActive(useId);
    if (rec.state === "prepared") return this.view(rec);
    if (rec.state !== "claimed") throw new VaultError("invalid_state");
    let secret: string;
    try {
      secret = this.opts.store.get(rec.credentialRef);
    } catch {
      rec.state = "blocked";
      rec.uncertainReason = "credential_unreadable";
      throw new VaultError("credential_unreadable");
    }
    rec.secret = secret;
    rec.state = "prepared";
    return this.view(rec);
  }

  /** 前置审计收据：失败即 blocked，阻断后续交付。 */
  recordPreAudit(useId: string): UseView {
    const rec = this.requireActive(useId);
    if (rec.state === "pre_audited") return this.view(rec);
    if (rec.state !== "prepared") throw new VaultError("invalid_state");
    try {
      const receipt = this.opts.audit.append({
        phase: "pre_audit",
        actor: rec.actor,
        sessionId: rec.sessionId,
        credentialRef: rec.credentialRef,
        origin: rec.origin,
        requestId: rec.requestId,
        useId: rec.useId,
      });
      rec.preAuditReceipt = receipt.receiptId;
    } catch {
      rec.state = "blocked";
      rec.uncertainReason = "pre_audit_failed";
      this.clearSecret(rec);
      throw new VaultError("audit_unavailable");
    }
    rec.state = "pre_audited";
    return this.view(rec);
  }

  prepareSubmission(useId: string): UseView {
    const rec = this.requireActive(useId);
    if (rec.state === "submission_prepared") return this.view(rec);
    if (rec.state !== "pre_audited") throw new VaultError("invalid_state");
    rec.submissionToken = this.newId("sub");
    rec.state = "submission_prepared";
    return this.view(rec);
  }

  claimSubmission(useId: string): UseView {
    const rec = this.requireActive(useId);
    if (rec.state === "submission_claimed") return this.view(rec);
    if (rec.state !== "submission_prepared") throw new VaultError("invalid_state");
    rec.state = "submission_claimed";
    return this.view(rec);
  }

  /**
   * 固定 sink 消费：claimSubmission 之后才允许；交付前后都复核撤销；
   * 后置审计失败或 sink 抛错 → uncertain（可能已生效，保留隔离态）。
   */
  async deliver(useId: string): Promise<UseView> {
    const rec = this.requireActive(useId);
    if (rec.state !== "submission_claimed") throw new VaultError("invalid_state");
    if (!rec.secret) throw new VaultError("secret_missing");
    const sink = this.opts.sinks.get(rec.sinkId);
    let deliveryFailed = false;
    try {
      await sink.deliver(rec.secret, {
        useId: rec.useId,
        requestId: rec.requestId,
        actor: rec.actor,
        sessionId: rec.sessionId,
        origin: rec.origin,
      });
      rec.deliveredAt = this.now();
      rec.state = "submitted";
    } catch {
      deliveryFailed = true;
      rec.state = "uncertain";
      rec.uncertainReason = "delivery_failed";
    }
    this.clearSecret(rec);
    if (deliveryFailed) {
      try {
        this.opts.audit.append({
          phase: "delivery",
          actor: rec.actor,
          sessionId: rec.sessionId,
          credentialRef: rec.credentialRef,
          origin: rec.origin,
          requestId: rec.requestId,
          useId: rec.useId,
          outcome: "failed",
        });
      } catch {
        /* 已是不确定态：保留隔离态，不再升级 */
      }
      throw new VaultError("delivery_uncertain");
    }
    try {
      this.opts.audit.append({
        phase: "delivery",
        actor: rec.actor,
        sessionId: rec.sessionId,
        credentialRef: rec.credentialRef,
        origin: rec.origin,
        requestId: rec.requestId,
        useId: rec.useId,
        outcome: "ok",
      });
    } catch {
      rec.state = "uncertain";
      rec.uncertainReason = "post_audit_failed";
      throw new VaultError("audit_unavailable");
    }
    return this.view(rec);
  }

  /** 清理内存里的明文（幂等；任何时候可调）。 */
  cleanup(useId: string): UseView {
    const rec = this.requireUse(useId);
    this.clearSecret(rec);
    rec.cleanedAt = this.now();
    return this.view(rec);
  }

  /** 记录结果（eventId 幂等）；终态后晚到的结果不改写状态、不复活资格。 */
  appendOutcome(useId: string, input: OutcomeInput): UseView {
    const rec = this.requireUse(useId);
    assertSafeId(input.eventId, "eventId");
    if (input.outcome !== "ok" && input.outcome !== "failed") {
      throw new VaultError("invalid_request", "invalid outcome");
    }
    if (rec.eventIds.has(input.eventId)) return this.view(rec);
    rec.eventIds.add(input.eventId);
    if (TERMINAL_STATES.has(rec.state)) return this.view(rec);
    if (rec.state !== "submitted") throw new VaultError("invalid_state");
    try {
      this.opts.audit.append({
        phase: "outcome",
        actor: rec.actor,
        sessionId: rec.sessionId,
        credentialRef: rec.credentialRef,
        origin: rec.origin,
        requestId: rec.requestId,
        useId: rec.useId,
        outcome: input.outcome,
      });
    } catch {
      rec.state = "uncertain";
      rec.uncertainReason = "post_audit_failed";
      this.clearSecret(rec);
      throw new VaultError("audit_unavailable");
    }
    rec.outcome = input.outcome;
    return this.view(rec);
  }

  settle(useId: string): UseView {
    const rec = this.requireUse(useId);
    if (TERMINAL_STATES.has(rec.state)) {
      if (rec.settledAt === null) rec.settledAt = this.now();
      return this.view(rec);
    }
    if (rec.state !== "submitted") throw new VaultError("invalid_state");
    if (rec.outcome === "ok") rec.state = "settled_ok";
    else if (rec.outcome === "failed") rec.state = "settled_failed";
    else {
      rec.state = "uncertain";
      rec.uncertainReason = rec.uncertainReason ?? "no_outcome";
    }
    rec.settledAt = this.now();
    this.clearSecret(rec);
    try {
      this.opts.audit.append({
        phase: "settled",
        actor: rec.actor,
        sessionId: rec.sessionId,
        credentialRef: rec.credentialRef,
        origin: rec.origin,
        requestId: rec.requestId,
        useId: rec.useId,
        outcome:
          rec.state === "settled_ok" ? "ok" : rec.state === "settled_failed" ? "failed" : "uncertain",
      });
    } catch {
      /* 结算审计尽力而为：状态已定，不回滚 */
    }
    return this.view(rec);
  }

  // ── 撤销信号 ────────────────────────────────────────────────────────────
  cancel(useId: string, signal: RevocationSignal = "stop"): UseView {
    const rec = this.requireUse(useId);
    if (TERMINAL_STATES.has(rec.state)) return this.view(rec);
    this.markRevoked(rec, signal);
    return this.view(rec);
  }

  /** 审批撤销：按 requestId 定位使用记录。 */
  revokeByRequest(requestId: string, signal: RevocationSignal = "approval_revoked"): UseView | null {
    const useId = this.useByRequest.get(requestId);
    if (!useId) return null;
    return this.cancel(useId, signal);
  }

  /** 停止信号：撤销某会话下所有未终态使用。 */
  revokeSession(sessionId: string, signal: RevocationSignal = "stop"): number {
    let count = 0;
    for (const rec of this.uses.values()) {
      if (rec.sessionId !== sessionId || TERMINAL_STATES.has(rec.state)) continue;
      this.markRevoked(rec, signal);
      count += 1;
    }
    return count;
  }

  /** 本地 epoch 递增：所有旧世代未终态使用立即撤销。 */
  bumpLocalEpoch(): number {
    this.epoch += 1;
    for (const rec of this.uses.values()) {
      if (TERMINAL_STATES.has(rec.state)) continue;
      if (rec.epoch < this.epoch) this.markRevoked(rec, "local_epoch");
    }
    return this.epoch;
  }

  // ── 内部 ────────────────────────────────────────────────────────────────
  private markRevoked(rec: UseRecord, signal: RevocationSignal): void {
    rec.state = "revoked";
    rec.revokedReason = signal;
    this.clearSecret(rec);
    try {
      this.opts.audit.append({
        phase: "revoked",
        actor: rec.actor,
        sessionId: rec.sessionId,
        credentialRef: rec.credentialRef,
        origin: rec.origin,
        requestId: rec.requestId,
        useId: rec.useId,
        signal,
      });
    } catch {
      /* 撤销是安全动作：审计失败不回滚撤销 */
    }
  }

  private clearSecret(rec: UseRecord): void {
    if (rec.secret !== undefined) rec.secret = undefined;
  }

  private requireUse(useId: string): UseRecord {
    if (typeof useId !== "string" || !SAFE_ID_PATTERN.test(useId)) {
      throw new VaultError("use_not_found");
    }
    const rec = this.uses.get(useId);
    if (!rec) throw new VaultError("use_not_found");
    return rec;
  }

  /** 取一个仍可推进的使用记录：终态或已撤销 → 拒绝；epoch 过期 → 立即撤销并拒绝。 */
  private requireActive(useId: string): UseRecord {
    const rec = this.requireUse(useId);
    if (TERMINAL_STATES.has(rec.state)) {
      throw new VaultError(rec.state === "revoked" ? "revoked" : "use_not_active");
    }
    if (rec.epoch !== this.epoch) {
      this.markRevoked(rec, "local_epoch");
      throw new VaultError("revoked");
    }
    return rec;
  }

  private view(rec: UseRecord): UseView {
    return {
      useId: rec.useId,
      requestId: rec.requestId,
      credentialRef: rec.credentialRef,
      sinkId: rec.sinkId,
      origin: rec.origin || SINK_ORIGIN_FALLBACK,
      actor: rec.actor,
      sessionId: rec.sessionId,
      state: rec.state,
      createdAt: rec.createdAt,
      deliveredAt: rec.deliveredAt,
      settledAt: rec.settledAt,
      outcome: rec.outcome,
      revokedReason: rec.revokedReason,
      uncertainReason: rec.uncertainReason,
    };
  }

  /** 有界内存：超出上限时只淘汰终态里最旧的记录。 */
  private prune(): void {
    if (this.uses.size <= this.maxUses) return;
    const terminal = [...this.uses.values()]
      .filter((rec) => TERMINAL_STATES.has(rec.state))
      .sort((a, b) => a.createdAt - b.createdAt);
    let overflow = this.uses.size - this.maxUses;
    for (const rec of terminal) {
      if (overflow <= 0) break;
      this.uses.delete(rec.useId);
      this.useByRequest.delete(rec.requestId);
      overflow -= 1;
    }
  }
}
