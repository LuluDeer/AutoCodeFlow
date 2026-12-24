/**
 * W9-8：合规巡检策略指纹与证据链单测（内存替身 repo，覆盖：
 *  (a) canonical JSON 指纹稳定性（键序 / 空值等价）；
 *  (b) 模板变更导致的指纹漂移与 drift_detected 追加；
 *  (c) snapshot 幂等、notes 追加、证据链分页与正序查询；
 *  (d) verify 校验与权限（runner/ADMIN/越权 403/404）；
 *  (e) 错误码与审计 action / resource / fail-open。
 */
import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import {
  canonicalizeTemplateItems,
  computeTemplateFingerprint,
  isValidTemplateVersionHash,
} from "../compliance-evidence.util";
import { ComplianceEvidenceService } from "../compliance-evidence.service";
import { COMPLIANCE_EVIDENCE_CODES } from "../../../common/errors/catalog/compliance-evidence-codes";
import type { ComplianceCheckEvidence } from "../entities/compliance-evidence.entity";
import type { ComplianceCheckRun } from "../entities/compliance-check-run.entity";
import type { ComplianceCheckTemplate } from "../entities/compliance-check-template.entity";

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
    templates?: Partial<ComplianceCheckTemplate>[];
    runs?: Partial<ComplianceCheckRun>[];
    evidence?: Partial<ComplianceCheckEvidence>[];
    audit?: { log: jest.Mock };
  } = {},
) {
  const templates = makeRepo<ComplianceCheckTemplate>(
    (opts.templates ?? [seedTemplate()]).map((t) => ({
      ...t,
    })) as ComplianceCheckTemplate[],
    "tpl",
  );
  const runs = makeRepo<ComplianceCheckRun>(
    (opts.runs ?? [seedRun()]).map((r) => ({ ...r })) as ComplianceCheckRun[],
    "run",
  );
  const evidence = makeRepo<ComplianceCheckEvidence>(
    (opts.evidence ?? []).map((e) => ({ ...e })) as ComplianceCheckEvidence[],
    "ev",
  );
  const txManager = {
    getRepository: jest.fn(() => evidence),
  };
  const dataSource = {
    transaction: jest.fn(
      async (fn: (manager: typeof txManager) => Promise<unknown>) =>
        fn(txManager),
    ),
  };
  const svc = new ComplianceEvidenceService(
    evidence as never,
    runs as never,
    templates as never,
    dataSource as never,
    opts.audit as never,
  );
  return { svc, templates, runs, evidence, dataSource, audit: opts.audit };
}

function seedTemplate(
  patch: Partial<ComplianceCheckTemplate> = {},
): ComplianceCheckTemplate {
  return {
    id: "tpl-1",
    name: "基线模板",
    description: null,
    category: null,
    items: [
      { key: "mfa", title: "开启 MFA", description: null, severity: "high" },
      {
        key: "audit_log",
        title: "日志留存",
        description: null,
        severity: "medium",
      },
    ],
    enabled: true,
    createdByUserId: "1",
    createdAt: new Date("2026-12-24T09:00:00Z"),
    updatedAt: new Date("2026-12-24T09:00:00Z"),
    ...patch,
  } as ComplianceCheckTemplate;
}

function seedRun(patch: Partial<ComplianceCheckRun> = {}): ComplianceCheckRun {
  return {
    id: "run-1",
    templateId: "tpl-1",
    templateName: "基线模板",
    status: "in_progress",
    totalItems: 2,
    passedItems: 0,
    failedItems: 0,
    startedByUserId: "2",
    startedAt: new Date("2026-12-24T10:00:00Z"),
    completedAt: null,
    createdAt: new Date("2026-12-24T10:00:00Z"),
    updatedAt: new Date("2026-12-24T10:00:00Z"),
    ...patch,
  } as ComplianceCheckRun;
}

function assertErrorCode(
  err: unknown,
  code: keyof typeof COMPLIANCE_EVIDENCE_CODES,
  status: number,
) {
  const e = err as { errorCode?: string; status?: number };
  expect(e.errorCode).toBe(code);
  expect(e.status).toBe(status);
}

describe("computeTemplateFingerprint", () => {
  const items = [
    { key: "mfa", title: "开启 MFA", description: null, severity: "high" },
    {
      key: "audit_log",
      title: "日志留存",
      description: null,
      severity: "medium",
    },
  ];

  it("键序不同但内容相同 → 指纹一致，且为 64 位小写十六进制", () => {
    const reordered = items.map(
      (item) => Object.fromEntries(Object.entries(item).reverse()) as any,
    );
    const a = computeTemplateFingerprint(items);
    const b = computeTemplateFingerprint(reordered);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(isValidTemplateVersionHash(a)).toBe(true);
  });

  it("canonical JSON 无空格且键排序；description 缺失与 null 等价", () => {
    const canonical = canonicalizeTemplateItems(items);
    expect(canonical).not.toContain(", ");
    expect(canonical).not.toContain(": ");
    expect(canonical.indexOf('"description"')).toBeLessThan(
      canonical.indexOf('"key"'),
    );
    const withoutDescription = items.map(
      ({ description: _drop, ...rest }) => rest,
    );
    expect(computeTemplateFingerprint(withoutDescription)).toBe(
      computeTemplateFingerprint(items),
    );
  });

  it("severity 或标题变更 → 指纹变化", () => {
    const base = computeTemplateFingerprint(items);
    const changedSeverity = items.map((item) =>
      item.key === "mfa" ? { ...item, severity: "low" } : item,
    );
    const changedTitle = items.map((item) =>
      item.key === "mfa" ? { ...item, title: "关闭 MFA" } : item,
    );
    expect(computeTemplateFingerprint(changedSeverity)).not.toBe(base);
    expect(computeTemplateFingerprint(changedTitle)).not.toBe(base);
  });

  it("非 64 位小写十六进制的哈希被拒绝", () => {
    expect(isValidTemplateVersionHash("ABC")).toBe(false);
    expect(isValidTemplateVersionHash("z".repeat(64))).toBe(false);
    expect(isValidTemplateVersionHash("a".repeat(63))).toBe(false);
  });
});

describe("ComplianceEvidenceService", () => {
  it("snapshot 写入 policy_snapshot 并记录审计；同 hash 幂等不重复写", async () => {
    const audit = { log: jest.fn(async () => undefined) };
    const { svc, evidence } = makeService({ audit });
    const expectedHash = computeTemplateFingerprint(seedTemplate().items);

    const first = await svc.snapshot(ALICE, "run-1");
    expect(first.hash).toBe(expectedHash);
    expect(first.driftDetected).toBe(false);
    expect(first.evidenceId).toBeTruthy();
    expect(evidence.rows).toHaveLength(1);
    expect(evidence.rows[0]).toMatchObject({
      runId: "run-1",
      templateId: "tpl-1",
      templateVersionHash: expectedHash,
      evidenceType: "policy_snapshot",
      actorUserId: "2",
    });
    expect(evidence.rows[0].payload).toMatchObject({
      templateId: "tpl-1",
      itemCount: 2,
      severityCounts: { low: 0, medium: 1, high: 1 },
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "compliance_evidence.snapshot",
        resource: "compliance_evidence",
        resourceId: "run-1",
      }),
    );

    const second = await svc.snapshot(ALICE, "run-1");
    expect(second).toEqual(first);
    expect(evidence.rows).toHaveLength(1);
    // 幂等命中不产生新证据，因此不重复写审计。
    expect(audit.log).toHaveBeenCalledTimes(1);
  });

  it("模板变更 → 追加 policy_snapshot + drift_detected，verify 反映漂移计数", async () => {
    const { svc, templates, evidence } = makeService();
    const beforeHash = computeTemplateFingerprint(seedTemplate().items);
    const first = await svc.snapshot(ALICE, "run-1");
    expect(first.hash).toBe(beforeHash);

    templates.rows[0].items = [
      { key: "mfa", title: "开启 MFA", description: null, severity: "low" },
      {
        key: "audit_log",
        title: "日志留存",
        description: null,
        severity: "medium",
      },
    ];
    const afterHash = computeTemplateFingerprint(templates.rows[0].items);
    const second = await svc.snapshot(ALICE, "run-1");
    expect(second.hash).toBe(afterHash);
    expect(second.driftDetected).toBe(true);
    expect(evidence.rows).toHaveLength(3);

    const drift = evidence.rows.find(
      (row) => row.evidenceType === "drift_detected",
    );
    expect(drift).toMatchObject({
      runId: "run-1",
      templateVersionHash: afterHash,
      actorUserId: "2",
      payload: { previousHash: beforeHash, currentHash: afterHash },
    });

    const verify = await svc.verify(ADMIN, "run-1", beforeHash);
    expect(verify).toEqual({
      matched: false,
      currentHash: afterHash,
      expectedHash: beforeHash,
      snapshotCount: 2,
      driftCount: 1,
    });
    const matched = await svc.verify(ADMIN, "run-1", afterHash);
    expect(matched.matched).toBe(true);
  });

  it("notes 追加 result_note 证据 + 审计；证据链按时间正序分页查询", async () => {
    const audit = { log: jest.fn(async () => undefined) };
    const { svc, evidence } = makeService({ audit });
    const hash = computeTemplateFingerprint(seedTemplate().items);

    await svc.snapshot(ALICE, "run-1");
    const note = await svc.addNote(ALICE, "run-1", {
      note: "  已核对备份策略  ",
      evidenceRef: "https://evidence.example/1",
    });
    expect(note).toMatchObject({
      runId: "run-1",
      templateVersionHash: hash,
      evidenceType: "result_note",
      actorUserId: "2",
      payload: {
        note: "已核对备份策略",
        evidenceRef: "https://evidence.example/1",
      },
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "compliance_evidence.note",
        resource: "compliance_evidence",
        resourceId: "run-1",
      }),
    );

    const page1 = await svc.list(ALICE, "run-1", { page: 1, pageSize: 1 });
    expect(page1.total).toBe(2);
    expect(page1.pageSize).toBe(1);
    expect(page1.totalPages).toBe(2);
    expect(page1.items).toHaveLength(1);
    expect(page1.items[0].evidenceType).toBe("policy_snapshot");

    const page2 = await svc.list(ALICE, "run-1", { page: 2, pageSize: 1 });
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0].evidenceType).toBe("result_note");
    expect(page2.items[0].id).toBe(note.id);

    const filtered = await svc.list(ALICE, "run-1", {
      evidenceType: "result_note",
    });
    expect(filtered.items.map((row) => row.id)).toEqual([note.id]);
    expect(evidence.rows).toHaveLength(2);
  });

  it("权限：starter 与 ADMIN 可见；其他用户读 404、写 403；verify 仅 ADMIN", async () => {
    const { svc } = makeService();
    await svc.snapshot(ALICE, "run-1");

    expect((await svc.list(ADMIN, "run-1")).items).toHaveLength(1);
    expect((await svc.list(ALICE, "run-1")).items).toHaveLength(1);
    await expect(svc.list(BOB, "run-1")).rejects.toMatchObject({
      errorCode: "COMPLIANCE_EVIDENCE_NOT_FOUND",
      status: 404,
    });

    await expect(svc.snapshot(BOB, "run-1")).rejects.toMatchObject({
      errorCode: "COMPLIANCE_EVIDENCE_FORBIDDEN",
      status: 403,
    });
    await expect(
      svc.addNote(BOB, "run-1", { note: "越权备注" }),
    ).rejects.toMatchObject({
      errorCode: "COMPLIANCE_EVIDENCE_FORBIDDEN",
      status: 403,
    });
    await expect(svc.snapshot(ADMIN, "run-1")).resolves.toMatchObject({
      driftDetected: false,
    });

    const hash = computeTemplateFingerprint(seedTemplate().items);
    await expect(svc.verify(ALICE, "run-1", hash)).rejects.toMatchObject({
      errorCode: "COMPLIANCE_CHECK_FORBIDDEN",
      status: 403,
    });
    await expect(svc.verify(ADMIN, "run-1", "invalid")).rejects.toMatchObject({
      errorCode: "COMPLIANCE_EVIDENCE_INVALID_HASH",
      status: 400,
    });
    await expect(svc.verify(ADMIN, "run-missing", hash)).rejects.toMatchObject({
      errorCode: "COMPLIANCE_EVIDENCE_RUN_NOT_FOUND",
      status: 404,
    });
    await expect(svc.snapshot(ADMIN, "run-missing")).rejects.toMatchObject({
      errorCode: "COMPLIANCE_EVIDENCE_RUN_NOT_FOUND",
      status: 404,
    });
  });

  it("错误码分片定义与断言口径一致（含所有四个码）", () => {
    expect(COMPLIANCE_EVIDENCE_CODES.COMPLIANCE_EVIDENCE_NOT_FOUND.status).toBe(
      404,
    );
    expect(COMPLIANCE_EVIDENCE_CODES.COMPLIANCE_EVIDENCE_FORBIDDEN.status).toBe(
      403,
    );
    expect(
      COMPLIANCE_EVIDENCE_CODES.COMPLIANCE_EVIDENCE_RUN_NOT_FOUND.status,
    ).toBe(404);
    expect(
      COMPLIANCE_EVIDENCE_CODES.COMPLIANCE_EVIDENCE_INVALID_HASH.status,
    ).toBe(400);
  });

  it("审计失败 fail-open：证据写入仍成功", async () => {
    const audit = {
      log: jest.fn(async () => {
        throw new Error("audit boom");
      }),
    };
    const { svc, evidence } = makeService({ audit });
    const result = await svc.snapshot(ALICE, "run-1");
    expect(result.driftDetected).toBe(false);
    expect(evidence.rows).toHaveLength(1);
    expect(audit.log).toHaveBeenCalled();
  });

  it("assertErrorCode 辅助函数验证错误码携带形态", async () => {
    const { svc } = makeService();
    try {
      await svc.list(BOB, "run-1");
      throw new Error("should have failed");
    } catch (err) {
      assertErrorCode(err, "COMPLIANCE_EVIDENCE_NOT_FOUND", 404);
    }
  });
});
