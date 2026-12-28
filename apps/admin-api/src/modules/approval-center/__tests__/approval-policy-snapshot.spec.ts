/**
 * W11-2：审批策略指纹与漂移复查单测（内存替身 repo，覆盖：
 *  (a) canonical JSON 指纹稳定性 / 键序无关 / undefined 剔除；
 *  (b) record 幂等、漂移追加 drift_detected（只记前/后 hash）；
 *  (c) verify matched / mismatch / 计数；
 *  (d) list 分页正序与权限（ADMIN / session 创建者 / 其他 404 / 写越权 403）；
 *  (e) 错误码分片定义与审计 action / resource / fail-open。
 */
import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import {
  canonicalizeApprovalPolicy,
  computeApprovalPolicyFingerprint,
  isValidPolicyFingerprint,
  type ApprovalPolicyFingerprintInput,
} from "../approval-policy-snapshot.util";
import { ApprovalPolicySnapshotService } from "../approval-policy-snapshot.service";
import { APPROVAL_POLICY_SNAPSHOT_CODES } from "../../../common/errors/catalog/approval-policy-snapshot-codes";
import type { ApprovalPolicySnapshot } from "../entities/approval-policy-snapshot.entity";
import type { AgentApproval } from "../../agent/entities/agent-approval.entity";
import type { AgentSession } from "../../agent/entities/agent-session.entity";

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 3,
  username: "bob",
  email: "bob@x",
  role: UserRole.USER,
  isActive: true,
};

const KEY = "apr-sess-1-abcdef0123456789";

type AnyRow = Record<string, unknown>;

function matchesWhere(where: unknown, row: AnyRow): boolean {
  if (!where || typeof where !== "object") return true;
  return Object.entries(where as AnyRow).every(
    ([key, value]) => row[key] === value,
  );
}

function makeRepo<T extends object>(rows: T[], prefix: string) {
  let seq = rows.length;
  const nextId = () => `${prefix}-${++seq}`;
  return {
    rows,
    create: jest.fn((entity: object) => ({ ...entity })),
    save: jest.fn(async (entity: object) => {
      const record = { ...entity } as AnyRow;
      if (!record.id) record.id = nextId();
      if (!record.createdAt) record.createdAt = new Date();
      rows.push(record as unknown as T);
      return record as unknown as T;
    }),
    find: jest.fn(
      async (
        opts: {
          where?: unknown;
          order?: unknown;
          skip?: number;
          take?: number;
        } = {},
      ) => {
        const matched = rows.filter((row) =>
          matchesWhere(opts.where, row as AnyRow),
        );
        const sorted = [...matched].sort((a, b) => {
          const aTime = Number((a as AnyRow).createdAt ?? 0);
          const bTime = Number((b as AnyRow).createdAt ?? 0);
          if (aTime !== bTime) return aTime - bTime;
          return String((a as AnyRow).id).localeCompare(
            String((b as AnyRow).id),
          );
        });
        const skip = opts.skip ?? 0;
        const take = opts.take ?? sorted.length;
        return sorted.slice(skip, skip + take);
      },
    ),
    findOne: jest.fn(async (opts: { where?: unknown } = {}) => {
      return (
        rows.find((row) => matchesWhere(opts.where, row as AnyRow)) ?? null
      );
    }),
    findAndCount: jest.fn(
      async (opts: { where?: unknown; skip?: number; take?: number } = {}) => {
        const matched = rows
          .filter((row) => matchesWhere(opts.where, row as AnyRow))
          .sort((a, b) => {
            const aTime = Number((a as AnyRow).createdAt ?? 0);
            const bTime = Number((b as AnyRow).createdAt ?? 0);
            if (aTime !== bTime) return aTime - bTime;
            return String((a as AnyRow).id).localeCompare(
              String((b as AnyRow).id),
            );
          });
        const skip = opts.skip ?? 0;
        const take = opts.take ?? matched.length;
        return [matched.slice(skip, skip + take), matched.length] as [
          T[],
          number,
        ];
      },
    ),
  };
}

function makeService(
  opts: {
    approvals?: Partial<AgentApproval>[];
    sessions?: Partial<AgentSession>[];
    snapshots?: Partial<ApprovalPolicySnapshot>[];
    audit?: { log: jest.Mock };
  } = {},
) {
  const approvals = makeRepo<AgentApproval>(
    (opts.approvals ?? [seedApproval()]).map((a) => ({
      ...a,
    })) as AgentApproval[],
    "apr",
  );
  const sessions = makeRepo<AgentSession>(
    (opts.sessions ?? [seedSession()]).map((s) => ({ ...s })) as AgentSession[],
    "sess",
  );
  const snapshots = makeRepo<ApprovalPolicySnapshot>(
    (opts.snapshots ?? []).map((s) => ({ ...s })) as ApprovalPolicySnapshot[],
    "snap",
  );
  const txManager = {
    getRepository: jest.fn(() => snapshots),
  };
  const dataSource = {
    transaction: jest.fn(
      async (fn: (manager: typeof txManager) => Promise<unknown>) =>
        fn(txManager),
    ),
  };
  const svc = new ApprovalPolicySnapshotService(
    snapshots as never,
    approvals as never,
    sessions as never,
    dataSource as never,
    opts.audit as never,
  );
  return { svc, approvals, sessions, snapshots, dataSource, audit: opts.audit };
}

function seedApproval(patch: Partial<AgentApproval> = {}): AgentApproval {
  return {
    id: "approval-row-1",
    approvalKey: KEY,
    sessionId: "sess-1",
    toolName: "task.create",
    reason: "write requires approval",
    argsDigest: "a".repeat(64),
    preview: null,
    status: "pending",
    scope: "once",
    policyFingerprint: "b".repeat(64),
    expiresAt: null,
    decidedBy: null,
    decidedAt: null,
    consumedAt: null,
    revokedAt: null,
    revokedBy: null,
    createdAt: new Date("2026-12-24T10:00:00Z"),
    ...patch,
  } as AgentApproval;
}

function seedSession(patch: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "sess-1",
    createdBy: "user:2",
    ...patch,
  } as AgentSession;
}

const BASE_POLICY: ApprovalPolicyFingerprintInput = {
  policyFingerprint: "b".repeat(64),
  scope: "once",
  toolName: "task.create",
  argsDigest: "a".repeat(64),
};

function assertErrorCode(
  err: unknown,
  code: keyof typeof APPROVAL_POLICY_SNAPSHOT_CODES,
  status: number,
) {
  const e = err as { errorCode?: string; status?: number };
  expect(e.errorCode).toBe(code);
  expect(e.status).toBe(status);
}

describe("computeApprovalPolicyFingerprint", () => {
  it("键序不同但内容相同 → 指纹一致，且为 64 位小写十六进制", () => {
    const reordered = Object.fromEntries(
      Object.entries(BASE_POLICY).reverse(),
    ) as ApprovalPolicyFingerprintInput;
    const a = computeApprovalPolicyFingerprint(BASE_POLICY);
    const b = computeApprovalPolicyFingerprint(reordered);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(isValidPolicyFingerprint(a)).toBe(true);
  });

  it("canonical JSON 无空格且键排序；undefined 剔除、null 与 undefined 等价", () => {
    const canonical = canonicalizeApprovalPolicy(BASE_POLICY);
    expect(canonical).not.toContain(", ");
    expect(canonical).not.toContain(": ");
    expect(canonical.indexOf('"argsDigest"')).toBeLessThan(
      canonical.indexOf('"policyFingerprint"'),
    );
    expect(canonical).not.toContain("undefined");
    const withUndefined = {
      ...BASE_POLICY,
      extra: undefined,
    } as ApprovalPolicyFingerprintInput & { extra?: undefined };
    expect(computeApprovalPolicyFingerprint(withUndefined)).toBe(
      computeApprovalPolicyFingerprint(BASE_POLICY),
    );
    expect(
      computeApprovalPolicyFingerprint({
        ...BASE_POLICY,
        argsDigest: undefined,
      }),
    ).toBe(
      computeApprovalPolicyFingerprint({ ...BASE_POLICY, argsDigest: null }),
    );
  });

  it("任一维度变化 → 指纹变化；不含 args 原文", () => {
    const base = computeApprovalPolicyFingerprint(BASE_POLICY);
    expect(
      computeApprovalPolicyFingerprint({
        ...BASE_POLICY,
        scope: "session",
      }),
    ).not.toBe(base);
    expect(
      computeApprovalPolicyFingerprint({
        ...BASE_POLICY,
        toolName: "task.delete",
      }),
    ).not.toBe(base);
    expect(
      computeApprovalPolicyFingerprint({
        ...BASE_POLICY,
        argsDigest: "c".repeat(64),
      }),
    ).not.toBe(base);
    expect(base).not.toContain("task.create");
  });

  it("非 64 位小写十六进制的指纹被拒绝", () => {
    expect(isValidPolicyFingerprint("ABC")).toBe(false);
    expect(isValidPolicyFingerprint("z".repeat(64))).toBe(false);
    expect(isValidPolicyFingerprint("a".repeat(63))).toBe(false);
    expect(isValidPolicyFingerprint("a".repeat(64))).toBe(true);
  });
});

describe("ApprovalPolicySnapshotService", () => {
  it("record 写入 policy_snapshot 并记录审计；同指纹幂等不重复写", async () => {
    const audit = { log: jest.fn(async () => undefined) };
    const { svc, snapshots } = makeService({ audit });
    const expected = computeApprovalPolicyFingerprint(BASE_POLICY);

    const first = await svc.record(KEY, undefined, "2", ALICE);
    expect(first).toEqual({
      fingerprint: expected,
      driftDetected: false,
      snapshotId: "snap-1",
    });
    expect(snapshots.rows).toHaveLength(1);
    expect(snapshots.rows[0]).toMatchObject({
      approvalKey: KEY,
      sessionId: "sess-1",
      policyFingerprint: expected,
      snapshotKind: "policy_snapshot",
      actorUserId: "2",
    });
    expect(snapshots.rows[0].policyJson).toEqual(BASE_POLICY);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "approval_policy.snapshot",
        resource: "approval_policy_snapshot",
        resourceId: KEY,
      }),
    );

    const second = await svc.record(KEY, undefined, "2", ALICE);
    expect(second).toEqual(first);
    expect(snapshots.rows).toHaveLength(1);
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it("策略变更 → 追加 policy_snapshot + drift_detected（只记前/后 hash，不含正文）", async () => {
    const audit = { log: jest.fn(async () => undefined) };
    const { svc, approvals, snapshots } = makeService({ audit });
    const beforeHash = computeApprovalPolicyFingerprint(BASE_POLICY);
    const first = await svc.record(KEY, undefined, "2", ALICE);
    expect(first.fingerprint).toBe(beforeHash);

    approvals.rows[0].argsDigest = "c".repeat(64);
    const afterHash = computeApprovalPolicyFingerprint({
      ...BASE_POLICY,
      argsDigest: "c".repeat(64),
    });
    const second = await svc.record(KEY, undefined, "2", ALICE);
    expect(second).toEqual({
      fingerprint: afterHash,
      driftDetected: true,
      snapshotId: "snap-2",
    });
    expect(snapshots.rows).toHaveLength(3);

    const drift = snapshots.rows.find(
      (row) => row.snapshotKind === "drift_detected",
    );
    expect(drift).toMatchObject({
      approvalKey: KEY,
      policyFingerprint: afterHash,
      actorUserId: "2",
      policyJson: { previousHash: beforeHash, currentHash: afterHash },
    });
    expect(JSON.stringify(drift?.policyJson)).not.toContain("task.create");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "approval_policy.drift_detected",
        resource: "approval_policy_snapshot",
        resourceId: KEY,
      }),
    );

    // 再次以同一新指纹调用：幂等不追加（不重复报漂移）
    const third = await svc.record(KEY, undefined, "2", ALICE);
    expect(third).toEqual({
      fingerprint: afterHash,
      driftDetected: false,
      snapshotId: "snap-2",
    });
    expect(snapshots.rows).toHaveLength(3);
  });

  it("verify matched / mismatch 与快照 / 漂移计数", async () => {
    const { svc, approvals } = makeService();
    const beforeHash = computeApprovalPolicyFingerprint(BASE_POLICY);
    await svc.record(KEY, undefined, "2", ALICE);
    approvals.rows[0].scope = "session";
    const afterHash = computeApprovalPolicyFingerprint({
      ...BASE_POLICY,
      scope: "session",
    });
    await svc.record(KEY, undefined, "2", ALICE);

    expect(await svc.verify(ADMIN, KEY, beforeHash)).toEqual({
      matched: false,
      currentFingerprint: afterHash,
      expectedFingerprint: beforeHash,
      snapshotCount: 2,
      driftCount: 1,
    });
    expect(await svc.verify(ADMIN, KEY, afterHash)).toEqual({
      matched: true,
      currentFingerprint: afterHash,
      expectedFingerprint: afterHash,
      snapshotCount: 2,
      driftCount: 1,
    });
  });

  it("verify 无快照时 matched=false、currentFingerprint=null", async () => {
    const { svc } = makeService();
    const expected = computeApprovalPolicyFingerprint(BASE_POLICY);
    expect(await svc.verify(ADMIN, KEY, expected)).toEqual({
      matched: false,
      currentFingerprint: null,
      expectedFingerprint: expected,
      snapshotCount: 0,
      driftCount: 0,
    });
  });

  it("list 证据链按时间正序分页，且支持 snapshotKind 过滤", async () => {
    const { svc } = makeService();
    await svc.record(KEY, undefined, "2", ALICE);
    const first = await svc.list(ALICE, KEY, { page: 1, pageSize: 1 });
    expect(first.total).toBe(1);
    expect(first.pageSize).toBe(1);
    expect(first.totalPages).toBe(1);
    expect(first.items).toHaveLength(1);
    expect(first.items[0].snapshotKind).toBe("policy_snapshot");

    const filtered = await svc.list(ALICE, KEY, {
      snapshotKind: "drift_detected",
    });
    expect(filtered.items).toEqual([]);
  });

  it("权限：ADMIN 与 session 创建者可见；其他用户读 404、写 403；verify 仅 ADMIN", async () => {
    const { svc } = makeService();
    await svc.record(KEY, undefined, "2", ALICE);
    const hash = computeApprovalPolicyFingerprint(BASE_POLICY);

    expect((await svc.list(ADMIN, KEY)).items).toHaveLength(1);
    expect((await svc.list(ALICE, KEY)).items).toHaveLength(1);
    await expect(svc.list(BOB, KEY)).rejects.toMatchObject({
      errorCode: "APPROVAL_POLICY_SNAPSHOT_NOT_FOUND",
      status: 404,
    });
    await expect(svc.record(KEY, undefined, "3", BOB)).rejects.toMatchObject({
      errorCode: "APPROVAL_POLICY_SNAPSHOT_FORBIDDEN",
      status: 403,
    });
    await expect(svc.record(KEY, undefined, "1", ADMIN)).resolves.toMatchObject(
      {
        driftDetected: false,
      },
    );

    await expect(svc.verify(ALICE, KEY, hash)).rejects.toMatchObject({
      errorCode: "APPROVAL_POLICY_SNAPSHOT_FORBIDDEN",
      status: 403,
    });
    await expect(svc.verify(ADMIN, KEY, "invalid")).rejects.toMatchObject({
      errorCode: "APPROVAL_POLICY_SNAPSHOT_INVALID_FINGERPRINT",
      status: 400,
    });
    await expect(svc.verify(ADMIN, "apr-missing", hash)).rejects.toMatchObject({
      errorCode: "APPROVAL_POLICY_SNAPSHOT_APPROVAL_NOT_FOUND",
      status: 404,
    });
    await expect(
      svc.record("apr-missing", undefined, "1", ADMIN),
    ).rejects.toMatchObject({
      errorCode: "APPROVAL_POLICY_SNAPSHOT_APPROVAL_NOT_FOUND",
      status: 404,
    });
  });

  it("错误码分片定义与断言口径一致（含全部四个码）", async () => {
    expect(
      APPROVAL_POLICY_SNAPSHOT_CODES.APPROVAL_POLICY_SNAPSHOT_NOT_FOUND.status,
    ).toBe(404);
    expect(
      APPROVAL_POLICY_SNAPSHOT_CODES.APPROVAL_POLICY_SNAPSHOT_FORBIDDEN.status,
    ).toBe(403);
    expect(
      APPROVAL_POLICY_SNAPSHOT_CODES
        .APPROVAL_POLICY_SNAPSHOT_INVALID_FINGERPRINT.status,
    ).toBe(400);
    expect(
      APPROVAL_POLICY_SNAPSHOT_CODES.APPROVAL_POLICY_SNAPSHOT_APPROVAL_NOT_FOUND
        .status,
    ).toBe(404);
    try {
      await svcOf().list(BOB, KEY);
      throw new Error("should have failed");
    } catch (err) {
      assertErrorCode(err, "APPROVAL_POLICY_SNAPSHOT_NOT_FOUND", 404);
    }
  });

  it("审计失败 fail-open：证据写入仍成功", async () => {
    const audit = {
      log: jest.fn(async () => {
        throw new Error("audit boom");
      }),
    };
    const { svc, snapshots } = makeService({ audit });
    const result = await svc.record(KEY, undefined, "2", ALICE);
    expect(result.driftDetected).toBe(false);
    expect(snapshots.rows).toHaveLength(1);
    expect(audit.log).toHaveBeenCalled();
  });
});

function svcOf() {
  return makeService().svc;
}
