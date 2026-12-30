import {
  AUDIT_CHECKPOINT_VERSION,
  checkPersistedAuditMutation,
  commitStagedBackup,
  createAuditCheckpoint,
  prepareAuditMutation,
  resolveAuditMutationPhase,
  stageBackupCheckpoint,
  validateAuditCheckpoint,
  type AuditCheckpoint,
  type AuditMutationInput,
  type AuditMutationRecord,
} from "../audit-checkpoint.util";
import { SHA256_HEX_RE } from "../audit-hash-chain.util";

const HEAD_A = "a".repeat(64);
const HEAD_B = "b".repeat(64);

// strictNullChecks=false 下布尔判别联合在失败分支内不收窄，用显式读取代替。
function failReason(result: { ok: boolean }): string | undefined {
  return (result as { reason?: string }).reason;
}

function failBackup<T>(result: { ok: boolean }): T | undefined {
  return (result as { backup?: T }).backup;
}

function makeCheckpoint(
  migrationId = "1790000000465-AddAuditCheckpoints",
  chainHeadSha256 = HEAD_A,
  entries: string[] = ["m1:up", "m1:down"],
): AuditCheckpoint {
  const created = createAuditCheckpoint({
    migrationId,
    chainHeadSha256,
    entries,
  });
  if (!created.ok) throw new Error(failReason(created));
  return created.value;
}

function makeInput(
  overrides: Partial<AuditMutationInput> = {},
): AuditMutationInput {
  return {
    idempotencyKey: "1790000000465:up:main",
    migrationId: "1790000000465-AddAuditCheckpoints",
    operation: "migration.up",
    chainHeadSha256: HEAD_A,
    payload: { applied: 1 },
    ...overrides,
  };
}

function ensurePrepared(input: AuditMutationInput): AuditMutationRecord {
  const prepared = prepareAuditMutation(input);
  if (!prepared.ok) throw new Error(failReason(prepared));
  return prepared.value;
}

describe("audit-checkpoint.util (R98-L3 pure model)", () => {
  describe("immutable checkpoint", () => {
    it("creates a deep-frozen checkpoint with sorted unique entries and deterministic digest", () => {
      const cp = makeCheckpoint("m-1", HEAD_A, ["z", "a", "a"]);
      expect(cp.version).toBe(AUDIT_CHECKPOINT_VERSION);
      expect(cp.rowCount).toBe(2);
      expect(cp.entries).toEqual(["a", "z"]);
      expect(SHA256_HEX_RE.test(cp.digest)).toBe(true);
      expect(Object.isFrozen(cp)).toBe(true);
      expect(Object.isFrozen(cp.entries)).toBe(true);
      expect(() => {
        (cp as unknown as { rowCount: number }).rowCount = 999;
      }).toThrow();
      const again = createAuditCheckpoint({
        migrationId: "m-1",
        chainHeadSha256: HEAD_A,
        entries: ["a", "z", "z"],
      });
      expect(again.ok && again.value.digest).toBe(cp.digest);
    });

    it("rejects invalid version / chain head / rowCount / entries / digest (fail-closed)", () => {
      const cp = makeCheckpoint();
      expect(validateAuditCheckpoint({ ...cp, version: 99 })).toEqual({
        ok: false,
        reason: "invalid_version",
      });
      expect(
        validateAuditCheckpoint({ ...cp, chainHeadSha256: "not-hex" }),
      ).toEqual({
        ok: false,
        reason: "invalid_chain_head",
      });
      expect(validateAuditCheckpoint({ ...cp, rowCount: -1 })).toEqual({
        ok: false,
        reason: "invalid_row_count",
      });
      expect(validateAuditCheckpoint({ ...cp, entries: ["a", "a"] })).toEqual({
        ok: false,
        reason: "invalid_entries",
      });
      expect(validateAuditCheckpoint({ ...cp, entries: ["only-one"] })).toEqual(
        {
          ok: false,
          reason: "invalid_entries",
        },
      );
      expect(validateAuditCheckpoint({ ...cp, digest: HEAD_B })).toEqual({
        ok: false,
        reason: "digest_mismatch",
      });
      expect(validateAuditCheckpoint(null)).toEqual({
        ok: false,
        reason: "digest_mismatch",
      });
    });

    it("accepts a plain deserialized JSON checkpoint with identical digest", () => {
      const cp = makeCheckpoint();
      const parsed = JSON.parse(JSON.stringify(cp));
      const checked = validateAuditCheckpoint(parsed);
      expect(checked.ok && checked.value.digest).toBe(cp.digest);
    });
  });

  describe("backup staging validation before replacement", () => {
    it("stages a valid candidate without mutating current backup, then commits once", () => {
      const current = makeCheckpoint("m-1", HEAD_A, ["a"]);
      const candidate = makeCheckpoint("m-2", HEAD_B, ["a", "b"]);
      const staged = stageBackupCheckpoint(current, candidate);
      expect(staged.ok).toBe(true);
      if (!staged.ok) return;
      expect(current.digest).not.toBe(candidate.digest);
      expect(staged.staged.expectedDigest).toBe(candidate.digest);
      expect(staged.staged.previousDigest).toBe(current.digest);
      const committed = commitStagedBackup(current, staged.staged);
      expect(committed.ok).toBe(true);
      if (!committed.ok) return;
      expect(committed.backup?.digest).toBe(candidate.digest);
      expect(committed.stagingCleared).toBe(true);
    });

    it("preserves original backup when staging is corrupt, missing, tampered, or stale", () => {
      const current = makeCheckpoint("m-1", HEAD_A, ["a"]);
      const candidate = makeCheckpoint("m-2", HEAD_B, ["a", "b"]);
      const corrupt = stageBackupCheckpoint(current, {
        ...candidate,
        digest: HEAD_B,
      });
      expect(corrupt.ok).toBe(false);
      if (!corrupt.ok) {
        expect(failBackup<AuditCheckpoint>(corrupt)).toBe(current);
      }

      const staged = stageBackupCheckpoint(current, candidate);
      if (!staged.ok) throw new Error("expected staging ok");
      const tampered = commitStagedBackup(current, {
        ...staged.staged,
        expectedDigest: HEAD_A,
      });
      expect(tampered.ok).toBe(false);
      if (!tampered.ok) {
        expect(failReason(tampered)).toBe("staging_digest_mismatch");
        expect(failBackup<AuditCheckpoint>(tampered)).toBe(current);
      }
      const concurrent = makeCheckpoint("m-3", HEAD_B, ["c"]);
      const stale = commitStagedBackup(concurrent, staged.staged);
      expect(stale.ok).toBe(false);
      if (!stale.ok) {
        expect(failReason(stale)).toBe("staging_conflict");
        expect(failBackup<AuditCheckpoint>(stale)).toBe(concurrent);
      }
      const missing = commitStagedBackup(current, null);
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(failReason(missing)).toBe("staging_missing");
        expect(failBackup<AuditCheckpoint>(missing)).toBe(current);
      }
    });
  });

  describe("idempotent audit tri-state", () => {
    it("prepare is deterministic and does not mutate input", () => {
      const input = makeInput();
      const first = prepareAuditMutation(input);
      const second = prepareAuditMutation(input);
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) return;
      expect(first.value.digest).toBe(second.value.digest);
      expect(SHA256_HEX_RE.test(first.value.digest)).toBe(true);
      expect(input.payload).toEqual({ applied: 1 });
    });

    it("returns existing on identical replay, conflict on same key with different payload", () => {
      const input = makeInput();
      const prepared = ensurePrepared(input);
      const existing = { [prepared.idempotencyKey]: prepared };
      const replay = resolveAuditMutationPhase(input, existing, HEAD_A);
      expect(replay.status).toBe("existing");
      const altered = resolveAuditMutationPhase(
        makeInput({ payload: { applied: 2 } }),
        existing,
        HEAD_A,
      );
      expect(altered.status).toBe("conflict");
      if (altered.status === "conflict") {
        expect(altered.reason).toBe("key_digest_mismatch");
      }
    });

    it("fails closed on chain head mismatch both for new and existing records", () => {
      const input = makeInput();
      const prepared = ensurePrepared(input);
      const fresh = resolveAuditMutationPhase(input, null, HEAD_B);
      expect(fresh.status).toBe("conflict");
      if (fresh.status === "conflict") {
        expect(fresh.reason).toBe("chain_head_mismatch");
      }
      const replay = resolveAuditMutationPhase(
        input,
        { [prepared.idempotencyKey]: prepared },
        HEAD_B,
      );
      expect(replay.status).toBe("conflict");
      if (replay.status === "conflict") {
        expect(replay.reason).toBe("chain_head_mismatch");
      }
    });

    it("permits prepare when no existing record and chain head matches", () => {
      const phase = resolveAuditMutationPhase(makeInput(), null, HEAD_A);
      expect(phase.status).toBe("prepare");
      if (phase.status !== "prepare") return;
      expect(phase.record.digest).toBe(ensurePrepared(makeInput()).digest);
    });

    it("persist(check) verifies digest and key of the committed record", () => {
      const prepared = ensurePrepared(makeInput());
      expect(checkPersistedAuditMutation(prepared, prepared)).toEqual({
        ok: true,
        status: "persisted",
      });
      expect(checkPersistedAuditMutation(prepared, null)).toEqual({
        ok: false,
        reason: "missing",
      });
      expect(
        checkPersistedAuditMutation(prepared, { ...prepared, digest: HEAD_B }),
      ).toEqual({ ok: false, reason: "digest_mismatch" });
      expect(
        checkPersistedAuditMutation(prepared, {
          ...prepared,
          idempotencyKey: "other",
        }),
      ).toEqual({ ok: false, reason: "key_mismatch" });
    });

    it("rejects malformed input / corrupt existing record", () => {
      expect(
        prepareAuditMutation(makeInput({ chainHeadSha256: "bad" })).ok,
      ).toBe(false);
      const phase = resolveAuditMutationPhase(
        makeInput(),
        {
          [makeInput().idempotencyKey]: {
            digest: "bad",
          } as AuditMutationRecord,
        },
        HEAD_A,
      );
      expect(phase.status).toBe("conflict");
      if (phase.status === "conflict")
        expect(phase.reason).toBe("invalid_record");
    });
  });
});
