/**
 * W15-3：合规巡检风险接受 / 豁免服务单测（内存替身 repo，未接真实 PG）。
 *
 * 覆盖：
 *  (a) 申请成功：权限（运行发起人或 ADMIN）、理由归一化、审计 detail 不放理由原文；
 *  (b) 非失败结果 409 / 过期有效期 409 / 越权 403 / 结果不存在 404；
 *  (c) 同一结果已有 pending 或未过期 approved → 409 ALREADY_ACTIVE；过期 approved
 *      写前懒过期释放部分唯一索引槽位；
 *  (d) 批准 / 驳回（仅 ADMIN，条件写 pending→approved/rejected，已裁决 409）；
 *  (e) 过期：pending 过期批准 409 EXPIRED；approved 过期读面 effectiveStatus=expired；
 *  (f) 列表可见性（ADMIN 全部 / 运行发起人 / 申请人）与 status / runId / 分页过滤；
 *  (g) 取消（申请人或 ADMIN）与审计 fail-open。
 */
import { FindOperator } from "typeorm";

import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { ComplianceWaiverService } from "../compliance-waiver.service";
import type { ComplianceCheckWaiver } from "../entities/compliance-check-waiver.entity";
import type { ComplianceCheckResult } from "../entities/compliance-check-result.entity";
import type { ComplianceCheckRun } from "../entities/compliance-check-run.entity";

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

const NOW = Date.now();
const FUTURE = new Date(NOW + 24 * 60 * 60 * 1000);
const PAST = new Date(NOW - 24 * 60 * 60 * 1000);
const baseDate = new Date("2026-12-24T10:00:00Z");

type AnyRow = Record<string, unknown>;
const asRow = (value: object): AnyRow => value as AnyRow;

function matchValue(cond: unknown, actual: unknown): boolean {
  if (cond instanceof FindOperator) {
    const value = cond.value as unknown;
    switch (cond.type) {
      case "in":
        return (value as unknown[]).includes(actual);
      case "lessThanOrEqual":
        return (
          actual instanceof Date &&
          value instanceof Date &&
          actual.getTime() <= value.getTime()
        );
      case "lessThan":
        return (
          actual instanceof Date &&
          value instanceof Date &&
          actual.getTime() < value.getTime()
        );
      default:
        return false;
    }
  }
  return actual === cond;
}

function matchesWhere(where: unknown, row: object): boolean {
  if (Array.isArray(where)) {
    return where.some((clause) => matchesWhere(clause, row));
  }
  if (!where || typeof where !== "object") return true;
  const record = asRow(row);
  return Object.entries(where as AnyRow).every(([key, cond]) =>
    matchValue(cond, record[key]),
  );
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() - b.getTime();
  }
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}

function sortRows<T extends object>(
  rows: T[],
  order?: Record<string, "ASC" | "DESC">,
): T[] {
  if (!order) return rows;
  const entries = Object.entries(order);
  return [...rows].sort((a, b) => {
    for (const [key, direction] of entries) {
      const cmp = compareValues(asRow(a)[key], asRow(b)[key]);
      if (cmp !== 0) return direction === "ASC" ? cmp : -cmp;
    }
    return 0;
  });
}

interface FindOpts {
  where?: unknown;
  order?: Record<string, "ASC" | "DESC">;
  skip?: number;
  take?: number;
}

function makeRepo<T extends object>(rows: T[], prefix: string) {
  let seq = rows.length;
  const nextId = () => `${prefix}-${++seq}`;
  const filtered = (where?: unknown) =>
    rows.filter((row) => matchesWhere(where, row));

  return {
    rows,
    create: jest.fn((entity: object) => ({ ...entity })),
    insert: jest.fn(async (input: object | object[]) => {
      const list = Array.isArray(input) ? input : [input];
      const identifiers: Array<{ id: string }> = [];
      for (const entity of list) {
        const record = asRow(entity);
        const id = record.id ? String(record.id) : nextId();
        const row = {
          ...entity,
          id,
          createdAt: record.createdAt ?? new Date(),
          updatedAt: record.updatedAt ?? new Date(),
        };
        rows.push(row as unknown as T);
        identifiers.push({ id });
      }
      return { identifiers };
    }),
    find: jest.fn(async (opts: FindOpts = {}) => {
      const matched = sortRows(filtered(opts.where), opts.order);
      const skip = opts.skip ?? 0;
      const take = opts.take ?? matched.length;
      return matched.slice(skip, skip + take);
    }),
    findOne: jest.fn(async (opts: FindOpts = {}) => {
      const matched = sortRows(filtered(opts.where), opts.order);
      return matched[0] ?? null;
    }),
    findOneOrFail: jest.fn(async (opts: FindOpts = {}) => {
      const matched = sortRows(filtered(opts.where), opts.order);
      if (!matched[0]) throw new Error("not found");
      return matched[0];
    }),
    findAndCount: jest.fn(async (opts: FindOpts = {}) => {
      const matched = sortRows(filtered(opts.where), opts.order);
      const skip = opts.skip ?? 0;
      const take = opts.take ?? matched.length;
      return [matched.slice(skip, skip + take), matched.length] as const;
    }),
    update: jest.fn(async (criteria: object, patch: object) => {
      let affected = 0;
      for (const row of rows) {
        if (!matchesWhere(criteria, row)) continue;
        Object.assign(asRow(row), patch, { updatedAt: new Date() });
        affected += 1;
      }
      return { affected };
    }),
  };
}

function seedRun(
  overrides: Partial<ComplianceCheckRun> = {},
): ComplianceCheckRun {
  return {
    id: "run-1",
    templateId: "tpl-1",
    templateName: "安全基线巡检",
    status: "completed",
    totalItems: 1,
    passedItems: 0,
    failedItems: 1,
    startedByUserId: String(ALICE.id),
    startedAt: baseDate,
    completedAt: baseDate,
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function seedResult(
  overrides: Partial<ComplianceCheckResult> = {},
): ComplianceCheckResult {
  return {
    id: "res-1",
    runId: "run-1",
    itemKey: "mfa",
    title: "未开启 MFA",
    description: null,
    severity: "high",
    passed: false,
    note: null,
    evidence: null,
    checkedByUserId: null,
    checkedAt: null,
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function seedWaiver(
  overrides: Partial<ComplianceCheckWaiver> = {},
): ComplianceCheckWaiver {
  return {
    id: "wv-1",
    resultId: "res-1",
    runId: "run-1",
    templateId: "tpl-1",
    status: "pending",
    reason: "临时豁免",
    requestedByUserId: String(ALICE.id),
    requestedByUsername: "alice",
    decidedByUserId: null,
    decidedByUsername: null,
    decidedAt: null,
    decisionNote: null,
    expiresAt: FUTURE,
    createdAt: baseDate,
    updatedAt: baseDate,
    ...overrides,
  };
}

function makeService(
  opts: {
    runs?: ComplianceCheckRun[];
    results?: ComplianceCheckResult[];
    waivers?: ComplianceCheckWaiver[];
    audit?: { log: jest.Mock } | null;
  } = {},
) {
  const runsRepo = makeRepo(opts.runs ?? [seedRun()], "run");
  const resultsRepo = makeRepo(opts.results ?? [seedResult()], "res");
  const waiversRepo = makeRepo(opts.waivers ?? [], "wv");
  const audit =
    opts.audit === undefined
      ? { log: jest.fn(async () => undefined) }
      : opts.audit;
  const service = new ComplianceWaiverService(
    waiversRepo as never,
    resultsRepo as never,
    runsRepo as never,
    audit as never,
  );
  return { service, runsRepo, resultsRepo, waiversRepo, audit };
}

async function expectError(
  promise: Promise<unknown>,
  errorCode: string,
  status: number,
): Promise<void> {
  const err = (await promise.then(
    () => null,
    (value: unknown) => value,
  )) as { errorCode?: string; getStatus?: () => number } | null;
  expect(err?.errorCode).toBe(errorCode);
  expect(err?.getStatus?.()).toBe(status);
}

describe("ComplianceWaiverService", () => {
  it("申请成功：运行发起人可申请，理由归一化，审计 detail 不含理由原文", async () => {
    const { service, audit } = makeService();
    const created = await service.request(ALICE, {
      resultId: "res-1",
      reason: "  临时豁免，月底前整改  ",
      expiresAt: FUTURE.toISOString(),
    });

    expect(created).toMatchObject({
      resultId: "res-1",
      runId: "run-1",
      templateId: "tpl-1",
      status: "pending",
      effectiveStatus: "pending",
      reason: "临时豁免，月底前整改",
      requestedByUserId: String(ALICE.id),
      requestedByUsername: "alice",
      resultTitle: "未开启 MFA",
      resultSeverity: "high",
      runStatus: "completed",
    });
    expect(created.expiresAt.getTime()).toBe(FUTURE.getTime());

    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "compliance_check.waiver_requested",
        resource: "compliance_check_waiver",
        resourceId: created.id,
        detail: {
          id: created.id,
          resultId: "res-1",
          status: "pending",
          expiresAt: FUTURE.toISOString(),
        },
      }),
    );
    const logged = (audit?.log as jest.Mock).mock.calls[0][0] as {
      detail: Record<string, unknown>;
    };
    expect(JSON.stringify(logged.detail)).not.toContain("临时豁免");

    // ADMIN 也可以对他人运行下的失败结果发起申请。
    const adminSvc = makeService({
      results: [seedResult({ id: "res-admin" })],
    });
    const adminCreated = await adminSvc.service.request(ADMIN, {
      resultId: "res-admin",
      reason: "管理员代申请",
      expiresAt: FUTURE.toISOString(),
    });
    expect(adminCreated.requestedByUserId).toBe(String(ADMIN.id));
    expect(adminCreated.requestedByUsername).toBe("admin");
  });

  it("非失败结果 409；过期有效期 409；非发起人 403；结果不存在 404", async () => {
    const { service } = makeService({
      results: [
        seedResult({ id: "res-1", passed: false }),
        seedResult({ id: "res-passed", passed: true }),
        seedResult({ id: "res-unfilled", passed: null }),
      ],
    });

    await expectError(
      service.request(ALICE, {
        resultId: "res-passed",
        reason: "x",
        expiresAt: FUTURE.toISOString(),
      }),
      "COMPLIANCE_WAIVER_RESULT_NOT_FAILED",
      409,
    );
    await expectError(
      service.request(ALICE, {
        resultId: "res-unfilled",
        reason: "x",
        expiresAt: FUTURE.toISOString(),
      }),
      "COMPLIANCE_WAIVER_RESULT_NOT_FAILED",
      409,
    );
    await expectError(
      service.request(ALICE, {
        resultId: "res-1",
        reason: "x",
        expiresAt: PAST.toISOString(),
      }),
      "COMPLIANCE_WAIVER_EXPIRED",
      409,
    );
    await expectError(
      service.request(BOB, {
        resultId: "res-1",
        reason: "x",
        expiresAt: FUTURE.toISOString(),
      }),
      "COMPLIANCE_CHECK_FORBIDDEN",
      403,
    );
    await expectError(
      service.request(ALICE, {
        resultId: "res-missing",
        reason: "x",
        expiresAt: FUTURE.toISOString(),
      }),
      "COMPLIANCE_CHECK_RESULT_NOT_FOUND",
      404,
    );
  });

  it("重复 active 409；过期 approved 写前懒过期后释放槽位", async () => {
    const withPending = makeService({ waivers: [seedWaiver()] });
    await expectError(
      withPending.service.request(ALICE, {
        resultId: "res-1",
        reason: "再来一单",
        expiresAt: FUTURE.toISOString(),
      }),
      "COMPLIANCE_WAIVER_ALREADY_ACTIVE",
      409,
    );

    const withApproved = makeService({
      waivers: [
        seedWaiver({
          id: "wv-approved",
          status: "approved",
          expiresAt: FUTURE,
        }),
      ],
    });
    await expectError(
      withApproved.service.request(ALICE, {
        resultId: "res-1",
        reason: "再来一单",
        expiresAt: FUTURE.toISOString(),
      }),
      "COMPLIANCE_WAIVER_ALREADY_ACTIVE",
      409,
    );

    const withExpiredApproved = makeService({
      waivers: [
        seedWaiver({
          id: "wv-expired",
          status: "approved",
          expiresAt: PAST,
        }),
      ],
    });
    const created = await withExpiredApproved.service.request(ALICE, {
      resultId: "res-1",
      reason: "重新申请",
      expiresAt: FUTURE.toISOString(),
    });
    expect(created.status).toBe("pending");
    const old = withExpiredApproved.waiversRepo.rows.find(
      (row) => row.id === "wv-expired",
    );
    expect(old?.status).toBe("expired");
  });

  it("批准：仅 ADMIN；条件写 pending→approved 并记录决定人 / 备注 / 审计", async () => {
    const { service, audit } = makeService({ waivers: [seedWaiver()] });

    await expectError(
      service.approve(ALICE, "wv-1", {}),
      "COMPLIANCE_WAIVER_FORBIDDEN",
      403,
    );
    await expectError(
      service.approve(ADMIN, "wv-missing", {}),
      "COMPLIANCE_WAIVER_NOT_FOUND",
      404,
    );

    const approved = await service.approve(ADMIN, "wv-1", {
      decisionNote: "  同意，月底前整改  ",
    });
    expect(approved).toMatchObject({
      id: "wv-1",
      status: "approved",
      effectiveStatus: "approved",
      decidedByUsername: "admin",
      decisionNote: "同意，月底前整改",
    });
    expect(approved.decidedAt).toBeInstanceOf(Date);
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "compliance_check.waiver_approved",
        resource: "compliance_check_waiver",
        resourceId: "wv-1",
      }),
    );
  });

  it("驳回：pending→rejected；已裁决再次批准 / 驳回 409 INVALID_STATE", async () => {
    const { service, audit } = makeService({ waivers: [seedWaiver()] });
    const rejected = await service.reject(ADMIN, "wv-1", {});
    expect(rejected).toMatchObject({
      status: "rejected",
      effectiveStatus: "rejected",
      decidedByUsername: "admin",
      decisionNote: null,
    });
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "compliance_check.waiver_rejected",
        resource: "compliance_check_waiver",
      }),
    );

    await expectError(
      service.approve(ADMIN, "wv-1", {}),
      "COMPLIANCE_WAIVER_INVALID_STATE",
      409,
    );
    await expectError(
      service.reject(ADMIN, "wv-1", {}),
      "COMPLIANCE_WAIVER_INVALID_STATE",
      409,
    );
  });

  it("过期：pending 过期批准 409 EXPIRED；approved 过期读面 effectiveStatus=expired", async () => {
    const pendingExpired = makeService({
      waivers: [seedWaiver({ expiresAt: PAST })],
    });
    await expectError(
      pendingExpired.service.approve(ADMIN, "wv-1", {}),
      "COMPLIANCE_WAIVER_EXPIRED",
      409,
    );
    expect(pendingExpired.waiversRepo.rows[0].status).toBe("pending");

    const approvedExpired = makeService({
      waivers: [
        seedWaiver({
          id: "wv-expired",
          status: "approved",
          expiresAt: PAST,
          decidedByUserId: String(ADMIN.id),
          decidedByUsername: "admin",
          decidedAt: PAST,
        }),
      ],
    });
    const listed = await approvedExpired.service.list(ADMIN, {});
    expect(listed.items[0]).toMatchObject({
      id: "wv-expired",
      status: "expired",
      effectiveStatus: "expired",
    });
    expect(approvedExpired.waiversRepo.rows[0].status).toBe("expired");

    await expectError(
      approvedExpired.service.reject(ADMIN, "wv-expired", {}),
      "COMPLIANCE_WAIVER_EXPIRED",
      409,
    );
  });

  it("列表可见性：ADMIN 全部；普通用户仅运行发起人或本人申请；支持过滤与分页", async () => {
    const { service } = makeService({
      runs: [
        seedRun({ id: "run-1", startedByUserId: String(ALICE.id) }),
        seedRun({ id: "run-2", startedByUserId: String(BOB.id) }),
      ],
      results: [
        seedResult({ id: "res-1", runId: "run-1", title: "结果一" }),
        seedResult({ id: "res-2", runId: "run-2", title: "结果二" }),
        seedResult({ id: "res-3", runId: "run-2", title: "结果三" }),
      ],
      waivers: [
        seedWaiver({
          id: "wv-1",
          resultId: "res-1",
          runId: "run-1",
          requestedByUserId: String(ALICE.id),
          requestedByUsername: "alice",
          status: "pending",
          createdAt: new Date("2026-12-24T10:00:00Z"),
        }),
        seedWaiver({
          id: "wv-2",
          resultId: "res-2",
          runId: "run-2",
          requestedByUserId: String(BOB.id),
          requestedByUsername: "bob",
          status: "approved",
          createdAt: new Date("2026-12-24T11:00:00Z"),
        }),
        seedWaiver({
          id: "wv-3",
          resultId: "res-3",
          runId: "run-2",
          requestedByUserId: String(ADMIN.id),
          requestedByUsername: "admin",
          status: "rejected",
          createdAt: new Date("2026-12-24T12:00:00Z"),
        }),
      ],
    });

    const adminAll = await service.list(ADMIN, { pageSize: 10 });
    expect(adminAll.total).toBe(3);
    expect(adminAll.items.map((row) => row.id)).toEqual([
      "wv-3",
      "wv-2",
      "wv-1",
    ]);
    expect(adminAll.items[0]).toMatchObject({
      resultTitle: "结果三",
      resultSeverity: "high",
      runStatus: "completed",
    });

    const aliceList = await service.list(ALICE, {});
    expect(aliceList.items.map((row) => row.id)).toEqual(["wv-1"]);

    const bobList = await service.list(BOB, {});
    expect(bobList.items.map((row) => row.id)).toEqual(["wv-3", "wv-2"]);

    const pendingOnly = await service.list(ADMIN, { status: "pending" });
    expect(pendingOnly.items.map((row) => row.id)).toEqual(["wv-1"]);

    const runTwo = await service.list(ADMIN, { runId: "run-2" });
    expect(runTwo.items.map((row) => row.id)).toEqual(["wv-3", "wv-2"]);

    const aliceRunTwo = await service.list(ALICE, { runId: "run-2" });
    expect(aliceRunTwo.items).toEqual([]);

    const paged = await service.list(ADMIN, { page: 2, pageSize: 1 });
    expect(paged).toMatchObject({
      total: 3,
      page: 2,
      pageSize: 1,
      totalPages: 3,
    });
    expect(paged.items.map((row) => row.id)).toEqual(["wv-2"]);
  });

  it("取消：申请人或 ADMIN；非 pending 409；审计 fail-open", async () => {
    const { service, audit } = makeService({ waivers: [seedWaiver()] });

    await expectError(
      service.cancel(BOB, "wv-1"),
      "COMPLIANCE_CHECK_FORBIDDEN",
      403,
    );
    const cancelled = await service.cancel(ALICE, "wv-1");
    expect(cancelled).toMatchObject({
      status: "cancelled",
      effectiveStatus: "cancelled",
    });
    expect(audit?.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "compliance_check.waiver_cancelled",
        resource: "compliance_check_waiver",
      }),
    );
    await expectError(
      service.cancel(ALICE, "wv-1"),
      "COMPLIANCE_WAIVER_INVALID_STATE",
      409,
    );

    const adminCancel = makeService({ waivers: [seedWaiver()] });
    const byAdmin = await adminCancel.service.cancel(ADMIN, "wv-1");
    expect(byAdmin.status).toBe("cancelled");

    const failingAudit = {
      log: jest.fn(async () => {
        throw new Error("audit down");
      }),
    };
    const failOpen = makeService({ audit: failingAudit });
    await expect(
      failOpen.service.request(ALICE, {
        resultId: "res-1",
        reason: "审计失败仍成功",
        expiresAt: FUTURE.toISOString(),
      }),
    ).resolves.toMatchObject({ status: "pending" });
  });
});
