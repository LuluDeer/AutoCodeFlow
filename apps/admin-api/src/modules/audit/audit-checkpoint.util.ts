import { createHash } from "node:crypto";
import { canonicalSerialize, SHA256_HEX_RE } from "./audit-hash-chain.util";

/**
 * R97-K4 对照后的最小纯函数模型（不接高风险生产写路径）：
 *  1. 不可变审计检查点（冻结 + 摘要自校验）；
 *  2. 备份 staging 校验后替换（任何失败保留原备份，不局部修补）；
 *  3. 幂等审计三态（prepare / existing / persist(check)），冲突与链头不匹配一律 fail-closed。
 *
 * 与既有 audit-hash-chain.util.ts 共用 canonicalSerialize / SHA256_HEX_RE，
 * 不复制哈希语义；不触碰迁移执行器或审计账本写路径。
 */

export const AUDIT_CHECKPOINT_VERSION = 1;

export interface AuditCheckpoint {
  readonly version: number;
  readonly migrationId: string;
  readonly chainHeadSha256: string;
  readonly rowCount: number;
  readonly entries: readonly string[];
  readonly digest: string;
}

export type CheckpointValidationReason =
  | "invalid_version"
  | "invalid_migration_id"
  | "invalid_chain_head"
  | "invalid_row_count"
  | "invalid_entries"
  | "digest_mismatch"
  | "staging_missing"
  | "staging_digest_mismatch"
  | "staging_conflict";

export type CheckpointResult<T> =
  { ok: true; value: T } | { ok: false; reason: CheckpointValidationReason };

export interface StagedBackup<T> {
  readonly staging: T;
  readonly expectedDigest: string;
  readonly previousDigest: string;
}

export type BackupDecision<T> =
  | { ok: true; backup: T; stagingCleared: true }
  | { ok: false; reason: CheckpointValidationReason; backup: T };

export interface AuditMutationInput {
  readonly idempotencyKey: string;
  readonly migrationId: string;
  readonly operation: string;
  readonly chainHeadSha256: string;
  readonly payload?: Record<string, unknown>;
}

export interface AuditMutationRecord {
  readonly idempotencyKey: string;
  readonly migrationId: string;
  readonly operation: string;
  readonly chainHeadSha256: string;
  readonly payload: Record<string, unknown>;
  readonly digest: string;
}

export type AuditMutationPhase =
  | { status: "prepare"; record: AuditMutationRecord }
  | { status: "existing"; record: AuditMutationRecord }
  | {
      status: "conflict";
      reason: "key_digest_mismatch" | "chain_head_mismatch" | "invalid_record";
      record: AuditMutationRecord;
      existing: AuditMutationRecord | null;
    };

export type PersistCheckResult =
  | { ok: true; status: "persisted" }
  | { ok: false; reason: "missing" | "digest_mismatch" | "key_mismatch" };

function sha256Canonical(value: unknown): string {
  return createHash("sha256")
    .update(canonicalSerialize(value), "utf8")
    .digest("hex");
}

function checkpointDigestOf(input: Omit<AuditCheckpoint, "digest">): string {
  return sha256Canonical({
    v: AUDIT_CHECKPOINT_VERSION,
    migrationId: input.migrationId,
    chainHeadSha256: input.chainHeadSha256,
    rowCount: input.rowCount,
    entries: input.entries,
  });
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/** 校验候选检查点的结构不变量与摘要一致性（不要求候选已冻结，便于校验反序列化 JSON）。 */
export function validateAuditCheckpoint(
  candidate: unknown,
): CheckpointResult<AuditCheckpoint> {
  if (!isPlainRecord(candidate))
    return { ok: false, reason: "digest_mismatch" };
  if (candidate.version !== AUDIT_CHECKPOINT_VERSION) {
    return { ok: false, reason: "invalid_version" };
  }
  if (!nonEmptyString(candidate.migrationId)) {
    return { ok: false, reason: "invalid_migration_id" };
  }
  if (
    typeof candidate.chainHeadSha256 !== "string" ||
    !SHA256_HEX_RE.test(candidate.chainHeadSha256)
  ) {
    return { ok: false, reason: "invalid_chain_head" };
  }
  if (
    typeof candidate.rowCount !== "number" ||
    !Number.isInteger(candidate.rowCount) ||
    candidate.rowCount < 0
  ) {
    return { ok: false, reason: "invalid_row_count" };
  }
  if (
    !Array.isArray(candidate.entries) ||
    candidate.entries.length !== candidate.rowCount ||
    !candidate.entries.every((entry) => nonEmptyString(entry)) ||
    new Set(candidate.entries).size !== candidate.entries.length
  ) {
    return { ok: false, reason: "invalid_entries" };
  }
  if (
    typeof candidate.digest !== "string" ||
    !SHA256_HEX_RE.test(candidate.digest)
  ) {
    return { ok: false, reason: "digest_mismatch" };
  }
  const base: Omit<AuditCheckpoint, "digest"> = {
    version: AUDIT_CHECKPOINT_VERSION,
    migrationId: candidate.migrationId,
    chainHeadSha256: candidate.chainHeadSha256,
    rowCount: candidate.rowCount,
    entries: [...candidate.entries].sort(),
  };
  if (checkpointDigestOf(base) !== candidate.digest) {
    return { ok: false, reason: "digest_mismatch" };
  }
  Object.freeze(base.entries);
  return {
    ok: true,
    value: Object.freeze({ ...base, digest: candidate.digest }),
  };
}

/** 从业务事实创建不可变检查点：entries 排序去重，digest 覆盖全部字段。 */
export function createAuditCheckpoint(input: {
  readonly migrationId: string;
  readonly chainHeadSha256: string;
  readonly entries: readonly string[];
}): CheckpointResult<AuditCheckpoint> {
  const entries = Array.from(new Set(input.entries)).sort();
  const base: Omit<AuditCheckpoint, "digest"> = {
    version: AUDIT_CHECKPOINT_VERSION,
    migrationId: input.migrationId,
    chainHeadSha256: input.chainHeadSha256,
    rowCount: entries.length,
    entries,
  };
  return validateAuditCheckpoint({
    ...base,
    digest: checkpointDigestOf(base),
  });
}

/** 只校验候选并产出 staging 描述；原备份 current 保持原样，绝不就地替换。 */
export function stageBackupCheckpoint(
  current: AuditCheckpoint | null,
  candidate: unknown,
):
  | { ok: true; staged: StagedBackup<AuditCheckpoint> }
  | {
      ok: false;
      reason: CheckpointValidationReason;
      backup: AuditCheckpoint | null;
    } {
  const checked = validateAuditCheckpoint(candidate);
  if (checked.ok === false) {
    return { ok: false, reason: checked.reason, backup: current };
  }
  const currentDigest = current ? validateDigest(current) : null;
  return {
    ok: true,
    staged: {
      staging: checked.value,
      expectedDigest: checked.value.digest,
      previousDigest: currentDigest ?? "",
    },
  };
}

function validateDigest(checkpoint: AuditCheckpoint): string | null {
  const checked = validateAuditCheckpoint(checkpoint);
  return checked.ok ? checked.value.digest : null;
}

/**
 * 校验 staging 后再一次性替换主备份：
 *  - staging 缺失 / 非法 / 摘要不符 / 与当前备份的前驱摘要不一致 ⇒ 保留 current；
 *  - 成功返回已冻结的 staging 对象，调用方再执行真实原子替换。
 */
export function commitStagedBackup(
  current: AuditCheckpoint | null,
  staged: StagedBackup<AuditCheckpoint> | null | undefined,
): BackupDecision<AuditCheckpoint | null> {
  if (!staged || !isPlainRecord(staged as unknown)) {
    return { ok: false, reason: "staging_missing", backup: current };
  }
  const checked = validateAuditCheckpoint(staged.staging);
  if (checked.ok === false) {
    return { ok: false, reason: checked.reason, backup: current };
  }
  if (
    typeof staged.expectedDigest !== "string" ||
    staged.expectedDigest !== checked.value.digest
  ) {
    return { ok: false, reason: "staging_digest_mismatch", backup: current };
  }
  const currentDigest = current ? validateDigest(current) : null;
  if ((currentDigest ?? "") !== staged.previousDigest) {
    return { ok: false, reason: "staging_conflict", backup: current };
  }
  return { ok: true, backup: checked.value, stagingCleared: true };
}

/** prepare 阶段：计算幂等键与确定性摘要，不产生任何写副作用。 */
export function prepareAuditMutation(
  input: AuditMutationInput,
): CheckpointResult<AuditMutationRecord> {
  if (
    !nonEmptyString(input.idempotencyKey) ||
    !nonEmptyString(input.migrationId) ||
    !nonEmptyString(input.operation) ||
    typeof input.chainHeadSha256 !== "string" ||
    !SHA256_HEX_RE.test(input.chainHeadSha256)
  ) {
    return { ok: false, reason: "digest_mismatch" };
  }
  const payload = input.payload ?? {};
  if (!isPlainRecord(payload)) {
    return { ok: false, reason: "digest_mismatch" };
  }
  const base = {
    idempotencyKey: input.idempotencyKey,
    migrationId: input.migrationId,
    operation: input.operation,
    chainHeadSha256: input.chainHeadSha256,
    payload,
  };
  const digest = sha256Canonical(base);
  return { ok: true, value: Object.freeze({ ...base, digest }) };
}

/**
 * 幂等审计三态的判定核心（prepare → existing / prepare / conflict）：
 *  - 同键同摘要且链头一致 ⇒ existing（不重复写）；
 *  - 同键不同摘要，或链头与当前链头不一致 ⇒ conflict（fail-closed）；
 *  - 无同键记录且链头一致 ⇒ prepare（允许写入）。
 */
export function resolveAuditMutationPhase(
  input: AuditMutationInput,
  existingByKey:
    Readonly<Record<string, AuditMutationRecord>> | null | undefined,
  currentChainHead: string | null,
): AuditMutationPhase | { status: "invalid" } {
  const prepared = prepareAuditMutation(input);
  if (!prepared.ok) return { status: "invalid" };
  const record = prepared.value;
  const existing =
    existingByKey &&
    Object.prototype.hasOwnProperty.call(existingByKey, record.idempotencyKey)
      ? existingByKey[record.idempotencyKey]
      : null;
  if (existing) {
    if (
      !isPlainRecord(existing) ||
      typeof existing.digest !== "string" ||
      !SHA256_HEX_RE.test(existing.digest)
    ) {
      return {
        status: "conflict",
        reason: "invalid_record",
        record,
        existing: null,
      };
    }
    if (existing.digest !== record.digest) {
      return {
        status: "conflict",
        reason: "key_digest_mismatch",
        record,
        existing,
      };
    }
    if (
      currentChainHead !== null &&
      existing.chainHeadSha256 !== currentChainHead
    ) {
      return {
        status: "conflict",
        reason: "chain_head_mismatch",
        record,
        existing,
      };
    }
    return { status: "existing", record: existing };
  }
  if (
    currentChainHead !== null &&
    currentChainHead !== record.chainHeadSha256
  ) {
    return {
      status: "conflict",
      reason: "chain_head_mismatch",
      record,
      existing: null,
    };
  }
  return { status: "prepare", record };
}

/** persist(check)：核对真实落库记录与 prepare 摘要逐位一致，否则 fail-closed。 */
export function checkPersistedAuditMutation(
  prepared: AuditMutationRecord,
  persisted: AuditMutationRecord | null | undefined,
): PersistCheckResult {
  if (!persisted || !isPlainRecord(persisted)) {
    return { ok: false, reason: "missing" };
  }
  if (persisted.idempotencyKey !== prepared.idempotencyKey) {
    return { ok: false, reason: "key_mismatch" };
  }
  if (persisted.digest !== prepared.digest) {
    return { ok: false, reason: "digest_mismatch" };
  }
  return { ok: true, status: "persisted" };
}
