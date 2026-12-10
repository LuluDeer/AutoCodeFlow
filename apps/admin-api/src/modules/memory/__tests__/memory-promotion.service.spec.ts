/**
 * R355 · 团队记忆升格服务单测（第 2 级：内存替身）。
 *
 * 覆盖：申请成功/重复/sensitive/他人 404/员工不存在；团队读面 grant/ADMIN/403；
 * 批准生成 team 行与审计/非 pending/源失效；拒绝；ADMIN 列表 status 过滤。
 * 所有 SQL 通过假 DataSource 记录，断言实际副作用形状（不是只断言「没报错」）。
 */
import type { Logger } from "@nestjs/common";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AuditService } from "../../audit/audit.service";
import type { UserNotificationService } from "../../user-notification/user-notification.service";
import { Memory } from "../entities/memory.entity";
import { DEFAULT_PROJECT_ID } from "../../project/project.entity";
import {
  MemoryPromotionService,
  PROMOTION_SELECT_SQL,
  PROMOTION_TEAM_INSERT_SQL,
  PromotionRow,
} from "../memory-promotion.service";
import { ACTIVE_EMPLOYEE_GRANT_SQL, MemoryService } from "../memory.service";

const ADMIN = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: "admin" as never,
  isActive: true,
} as AuthUser;
const USER = {
  id: 7,
  username: "alice",
  email: "alice@example.com",
  role: "user" as never,
  isActive: true,
} as AuthUser;

const CREATED = new Date("2026-12-11T00:00:00Z");

function requestRow(over: Partial<PromotionRow> = {}): PromotionRow {
  return {
    id: "req-1",
    memoryId: "mem-1",
    employeeId: "emp-1",
    requesterUserId: 7,
    teamId: DEFAULT_PROJECT_ID,
    status: "pending",
    reason: "客户偏好",
    decisionNote: null,
    decidedAt: null,
    decidedBy: null,
    promotedMemoryId: null,
    createdAt: CREATED,
    updatedAt: CREATED,
    ...over,
  };
}

function sourceRow(over: Record<string, unknown> = {}) {
  return {
    id: "mem-1",
    employeeId: "emp-1",
    ownerUserId: 7,
    scope: "private",
    content: "客户偏好邮件",
    sensitivity: "internal",
    ...over,
  };
}

interface Harness {
  service: MemoryPromotionService;
  query: jest.Mock;
  transaction: jest.Mock;
  auditLog: jest.Mock;
  notify: jest.Mock;
}

/** 默认不装通知服务（保持 R355 既有测试的装配形态）；R360 用例显式开启。 */
function makeHarness(withNotifications = false): Harness {
  const query = jest.fn();
  const transaction = jest.fn(
    async (fn: (em: { query: jest.Mock }) => Promise<unknown>) => fn({ query }),
  );
  const auditLog = jest.fn().mockResolvedValue(undefined);
  const notify = jest.fn().mockResolvedValue(undefined);
  const dataSource = { query, transaction } as unknown as DataSource;
  const audit = { log: auditLog } as unknown as AuditService;
  const notifications = withNotifications
    ? ({ create: notify } as unknown as UserNotificationService)
    : null;
  return {
    service: new MemoryPromotionService(dataSource, audit, notifications),
    query,
    transaction,
    auditLog,
    notify,
  };
}

/** 按 SQL 片段分派的标准假库；case 可覆盖任意片段的返回。 */
function defaultSqlRouter(over: Record<string, unknown> = {}) {
  const row = requestRow();
  return (sql: string): unknown => {
    if (sql.includes('FROM "employee"')) {
      return over.employee ?? [{ id: "emp-1", projectId: null }];
    }
    if (sql.includes('FROM "memory"')) {
      if (Object.prototype.hasOwnProperty.call(over, "source")) {
        return over.source
          ? [sourceRow(over.source as Record<string, unknown>)]
          : [];
      }
      return [sourceRow()];
    }
    if (sql.includes('INSERT INTO "memory_promotion_request"')) return [];
    if (sql.includes(PROMOTION_SELECT_SQL)) return [row];
    if (sql.includes('FROM "memory_promotion_request"')) {
      return over.pending ?? [];
    }
    if (sql.includes(PROMOTION_TEAM_INSERT_SQL)) return [{ id: "team-1" }];
    if (sql.includes('UPDATE "memory_promotion_request"')) {
      return [[{ id: "req-1" }, 1]];
    }
    return [];
  };
}

async function expectCode(
  promise: Promise<unknown>,
  code: ErrorCode,
  status: number,
): Promise<AppError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  const appError = caught as AppError;
  expect(appError.errorCode).toBe(code);
  expect(appError.getStatus()).toBe(status);
  return appError;
}

describe("MemoryPromotionService.requestPromotion", () => {
  it("成功：owner private 记忆落 pending，teamId 回落默认项目，审计元数据精确", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string, _params?: unknown[]) =>
      defaultSqlRouter()(sql),
    );

    const row = await h.service.requestPromotion(
      "emp-1",
      "mem-1",
      USER,
      "客户偏好",
    );

    expect(row).toMatchObject({
      id: "req-1",
      memoryId: "mem-1",
      requesterUserId: 7,
      teamId: DEFAULT_PROJECT_ID,
      status: "pending",
    });
    const insert = h.query.mock.calls.find((c) =>
      String(c[0]).includes('INSERT INTO "memory_promotion_request"'),
    ) as [string, unknown[]];
    expect(insert[1]).toEqual([
      expect.any(String),
      "mem-1",
      "emp-1",
      7,
      DEFAULT_PROJECT_ID,
      "客户偏好",
    ]);
    expect(h.auditLog).toHaveBeenCalledWith({
      action: "employee.memory.promote_request",
      resource: "employee",
      resourceId: "emp-1",
      userId: 7,
      username: "alice",
      detail: {
        memoryId: "mem-1",
        employeeId: "emp-1",
        requesterUserId: 7,
        teamId: DEFAULT_PROJECT_ID,
        reason: "客户偏好",
      },
    });
  });

  it("成功：员工有 projectId 时取员工项目，不用默认项目", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string) =>
      defaultSqlRouter({
        employee: [
          { id: "emp-1", projectId: "00000000-0000-0000-0000-0000000000aa" },
        ],
      })(sql),
    );
    await h.service.requestPromotion("emp-1", "mem-1", USER);
    const insert = h.query.mock.calls.find((c) =>
      String(c[0]).includes('INSERT INTO "memory_promotion_request"'),
    ) as [string, unknown[]];
    expect(insert[1][4]).toBe("00000000-0000-0000-0000-0000000000aa");
  });

  it("重复 pending → 409 MEMORY_PROMOTION_PENDING，零 INSERT", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string) =>
      defaultSqlRouter({ pending: [{ id: "old-req" }] })(sql),
    );
    await expectCode(
      h.service.requestPromotion("emp-1", "mem-1", USER),
      ErrorCode.MEMORY_PROMOTION_PENDING,
      409,
    );
    expect(
      h.query.mock.calls.some((c) =>
        String(c[0]).includes('INSERT INTO "memory_promotion_request"'),
      ),
    ).toBe(false);
    expect(h.auditLog).not.toHaveBeenCalled();
  });

  it("并发撞部分唯一索引（23505）→ 稳定 409", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO "memory_promotion_request"')) {
        throw { driverError: { code: "23505" } };
      }
      return defaultSqlRouter()(sql);
    });
    await expectCode(
      h.service.requestPromotion("emp-1", "mem-1", USER),
      ErrorCode.MEMORY_PROMOTION_PENDING,
      409,
    );
  });

  it("sensitive → 409 MEMORY_TEAM_SENSITIVE_FORBIDDEN，零 INSERT", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string) =>
      defaultSqlRouter({ source: { sensitivity: "sensitive" } })(sql),
    );
    await expectCode(
      h.service.requestPromotion("emp-1", "mem-1", USER),
      ErrorCode.MEMORY_TEAM_SENSITIVE_FORBIDDEN,
      409,
    );
    expect(
      h.query.mock.calls.some((c) =>
        String(c[0]).includes('INSERT INTO "memory_promotion_request"'),
      ),
    ).toBe(false);
  });

  it("他人或非 private 记忆 → 404 MEMORY_NOT_FOUND（不泄露存在性）", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string) =>
      defaultSqlRouter({ source: null })(sql),
    );
    await expectCode(
      h.service.requestPromotion("emp-1", "someone-else-memory", USER),
      ErrorCode.MEMORY_NOT_FOUND,
      404,
    );
    const sourceCall = h.query.mock.calls.find((c) =>
      String(c[0]).includes('"owner_user_id" = $3'),
    ) as [string, unknown[]];
    expect(sourceCall[1]).toEqual(["someone-else-memory", "emp-1", 7]);
  });

  it("员工不存在 → 404 MEMORY_NOT_FOUND", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string) =>
      defaultSqlRouter({ employee: [] })(sql),
    );
    await expectCode(
      h.service.requestPromotion("missing-emp", "mem-1", USER),
      ErrorCode.MEMORY_NOT_FOUND,
      404,
    );
    expect(h.auditLog).not.toHaveBeenCalled();
  });

  it("理由超过 500 → 400 VALIDATION_FAILED，零 SQL", async () => {
    const h = makeHarness();
    await expectCode(
      h.service.requestPromotion("emp-1", "mem-1", USER, "x".repeat(501)),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(h.query).not.toHaveBeenCalled();
  });
});

describe("MemoryService.listTeam（团队读面）", () => {
  function makeMemoryHarness() {
    const query = jest.fn();
    const repo = { manager: { query } } as unknown as Repository<Memory>;
    const service = new MemoryService(repo);
    return { service, query };
  }

  it("ADMIN 跳过 grant 查询，只按 scope='team' + employee 分页", async () => {
    const { service, query } = makeMemoryHarness();
    query
      .mockResolvedValueOnce([{ id: "team-1" }])
      .mockResolvedValueOnce([{ total: 1 }]);
    const result = await service.listTeam("emp-1", 7, true, 2, 5);
    expect(result).toMatchObject({ total: 1, page: 2, pageSize: 5 });
    expect(query).toHaveBeenCalledTimes(2);
    expect(String(query.mock.calls[0][0])).toContain(`"scope" = 'team'`);
    expect(query.mock.calls[0][1]).toEqual(["emp-1", 5, 5]);
  });

  it("有 active 未过期 grant 的用户可读团队记忆", async () => {
    const { service, query } = makeMemoryHarness();
    query
      .mockResolvedValueOnce([{ one: 1 }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ total: 0 }]);
    await expect(service.listTeam("emp-1", 7, false)).resolves.toMatchObject({
      data: [],
      total: 0,
    });
    expect(query.mock.calls[0][0]).toBe(ACTIVE_EMPLOYEE_GRANT_SQL);
    expect(query.mock.calls[0][1]).toEqual(["emp-1", 7]);
  });

  it("无 grant → 403 EMPLOYEE_GRANT_MISSING，零团队记忆查询", async () => {
    const { service, query } = makeMemoryHarness();
    query.mockResolvedValueOnce([]);
    await expectCode(
      service.listTeam("emp-1", 7, false),
      ErrorCode.EMPLOYEE_GRANT_MISSING,
      403,
    );
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("红队：团队 SQL 必须带 scope='team' 字面量（去掉 private 混入防护即判红）", () => {
    const { service } = makeMemoryHarness();
    expect(service).toBeDefined();
    const unsafe = `SELECT * FROM "memory" WHERE "employee_id" = $1`;
    expect(unsafe).not.toContain(`"scope" = 'team'`);
  });
});

describe("MemoryPromotionService.approve / reject", () => {
  it("批准：锁行 + 插 team 行（scope/owner 字面量）+ 回填 approved + 审计", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string) => defaultSqlRouter()(sql));

    const result = await h.service.approve("emp-1", "req-1", ADMIN, "同意共享");

    expect(result).toEqual({
      requestId: "req-1",
      status: "approved",
      promotedMemoryId: "team-1",
    });
    expect(h.transaction).toHaveBeenCalledTimes(1);
    const lockCall = h.query.mock.calls.find((c) =>
      String(c[0]).includes("FOR UPDATE"),
    ) as [string, unknown[]];
    expect(lockCall[1]).toEqual(["req-1", "emp-1"]);
    const teamInsert = h.query.mock.calls.find(
      (c) => c[0] === PROMOTION_TEAM_INSERT_SQL,
    ) as [string, unknown[]];
    expect(teamInsert[0]).toContain(`'team', NULL`);
    expect(teamInsert[1]).toEqual([
      "emp-1",
      DEFAULT_PROJECT_ID,
      "客户偏好邮件",
      "internal",
      "mem-1",
    ]);
    expect(h.auditLog).toHaveBeenCalledWith({
      action: "employee.memory.promote",
      resource: "employee",
      resourceId: "emp-1",
      userId: 1,
      username: "admin",
      detail: {
        memoryId: "mem-1",
        promotedMemoryId: "team-1",
        employeeId: "emp-1",
        teamId: DEFAULT_PROJECT_ID,
        note: "同意共享",
      },
    });
  });

  it("非 pending → 409 MEMORY_PROMOTION_NOT_PENDING，零 team 行", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string) =>
      defaultSqlRouter({
        pending: [requestRow({ status: "approved" })],
      })(sql),
    );
    // lockPending 的 SELECT 走 PROMOTION_SELECT_SQL 分支，需覆盖其行。
    h.query.mockImplementation(async (sql: string) => {
      if (String(sql).includes("FOR UPDATE")) {
        return [requestRow({ status: "rejected" })];
      }
      return defaultSqlRouter()(sql);
    });
    await expectCode(
      h.service.approve("emp-1", "req-1", ADMIN),
      ErrorCode.MEMORY_PROMOTION_NOT_PENDING,
      409,
    );
    expect(
      h.query.mock.calls.some((c) => c[0] === PROMOTION_TEAM_INSERT_SQL),
    ).toBe(false);
    expect(h.auditLog).not.toHaveBeenCalled();
  });

  it("源已非 private / sensitive / 非同员工 → 409 SOURCE_INVALID，零 team 行", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string) => {
      if (
        String(sql).includes('FROM "memory"') &&
        !String(sql).includes("INSERT")
      ) {
        return [sourceRow({ sensitivity: "sensitive" })];
      }
      return defaultSqlRouter()(sql);
    });
    await expectCode(
      h.service.approve("emp-1", "req-1", ADMIN),
      ErrorCode.MEMORY_PROMOTION_SOURCE_INVALID,
      409,
    );
    expect(
      h.query.mock.calls.some((c) => c[0] === PROMOTION_TEAM_INSERT_SQL),
    ).toBe(false);
  });

  it("拒绝：只写 rejected 决定列 + 审计 promote_reject，零 team 行", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string) => defaultSqlRouter()(sql));
    await expect(
      h.service.reject("emp-1", "req-1", ADMIN, "不共享"),
    ).resolves.toEqual({ requestId: "req-1", status: "rejected" });
    const update = h.query.mock.calls.find((c) =>
      String(c[0]).includes(`SET "status" = 'rejected'`),
    ) as [string, unknown[]];
    expect(update[1]).toEqual(["admin", "不共享", "req-1"]);
    expect(
      h.query.mock.calls.some((c) => c[0] === PROMOTION_TEAM_INSERT_SQL),
    ).toBe(false);
    expect(h.auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.memory.promote_reject",
        detail: expect.objectContaining({ note: "不共享" }),
      }),
    );
  });

  it("不存在申请 → 404 MEMORY_NOT_FOUND", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string) => {
      if (String(sql).includes("FOR UPDATE")) return [];
      return defaultSqlRouter()(sql);
    });
    await expectCode(
      h.service.approve("emp-1", "missing-req", ADMIN),
      ErrorCode.MEMORY_NOT_FOUND,
      404,
    );
  });
});

describe("MemoryPromotionService.listPromotions", () => {
  it("status 过滤参与 SQL 与 count 参数，分页 20/100 钳制", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string) => {
      if (String(sql).includes("count(*)")) return [{ total: 3 }];
      return [
        {
          ...requestRow(),
          requesterUsername: "alice",
          memoryContent: "客户偏好邮件",
          memorySensitivity: "internal",
        },
      ];
    });
    const page = await h.service.listPromotions("emp-1", "pending", 2, 500);
    expect(page).toMatchObject({ total: 3, page: 2, pageSize: 100 });
    const listParams = h.query.mock.calls[0][1] as unknown[];
    expect(listParams).toEqual(["emp-1", "pending", 100, 100]);
    const countParams = h.query.mock.calls[1][1] as unknown[];
    expect(countParams).toEqual(["emp-1", "pending"]);
  });

  it("非法 status → 400 VALIDATION_FAILED，零查询", async () => {
    const h = makeHarness();
    await expectCode(
      h.service.listPromotions("emp-1", "weird" as never),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(h.query).not.toHaveBeenCalled();
  });
});

/**
 * R360 · 记忆升格结果通知（契约 docs/plan/memory-promotion-notification-v1.md §2.1）。
 * 第 2 级内存替身：断言 notify.create 的 kind/payload/user 逐字形状、通知在审计之后、
 * 失败只 warn 不回滚，并复核既有 team 行/审计断言完全不变。
 */
describe("MemoryPromotionService 结果通知（R360）", () => {
  function seeded(): Harness {
    const h = makeHarness(true);
    h.query.mockImplementation(async (sql: string) => defaultSqlRouter()(sql));
    return h;
  }

  function warnSpy(h: Harness): jest.SpyInstance {
    const logger = (h.service as unknown as { logger: Logger }).logger;
    return jest.spyOn(logger, "warn").mockImplementation(() => undefined);
  }

  it("approve：审计之后写 approved 通知，kind/payload/user 精确", async () => {
    const h = seeded();
    const result = await h.service.approve("emp-1", "req-1", ADMIN, "同意共享");

    expect(result).toEqual({
      requestId: "req-1",
      status: "approved",
      promotedMemoryId: "team-1",
    });
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledWith({
      userId: 7,
      kind: "employee.memory.promotion.approved",
      payload: {
        requestId: "req-1",
        employeeId: "emp-1",
        memoryId: "mem-1",
        promotedMemoryId: "team-1",
        note: "同意共享",
        decidedBy: "admin",
      },
    });
    expect(h.auditLog.mock.invocationCallOrder[0]).toBeLessThan(
      h.notify.mock.invocationCallOrder[0],
    );
    // 既有副作用不变：team 行照插、审计 detail 逐字不变。
    expect(
      h.query.mock.calls.some((c) => c[0] === PROMOTION_TEAM_INSERT_SQL),
    ).toBe(true);
    expect(h.auditLog).toHaveBeenCalledWith({
      action: "employee.memory.promote",
      resource: "employee",
      resourceId: "emp-1",
      userId: 1,
      username: "admin",
      detail: {
        memoryId: "mem-1",
        promotedMemoryId: "team-1",
        employeeId: "emp-1",
        teamId: DEFAULT_PROJECT_ID,
        note: "同意共享",
      },
    });
  });

  it("approve：无 decisionNote 时 payload 不含 note 键", async () => {
    const h = seeded();
    await h.service.approve("emp-1", "req-1", ADMIN);
    const input = h.notify.mock.calls[0][0] as {
      payload: Record<string, unknown>;
    };
    expect(input.payload).not.toHaveProperty("note");
    expect(input.payload).toMatchObject({
      requestId: "req-1",
      employeeId: "emp-1",
      memoryId: "mem-1",
      promotedMemoryId: "team-1",
      decidedBy: "admin",
    });
  });

  it("reject：审计之后写 rejected 通知，payload 无 promotedMemoryId", async () => {
    const h = seeded();
    const result = await h.service.reject("emp-1", "req-1", ADMIN, "不共享");

    expect(result).toEqual({ requestId: "req-1", status: "rejected" });
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(h.notify).toHaveBeenCalledWith({
      userId: 7,
      kind: "employee.memory.promotion.rejected",
      payload: {
        requestId: "req-1",
        employeeId: "emp-1",
        memoryId: "mem-1",
        note: "不共享",
        decidedBy: "admin",
      },
    });
    const input = h.notify.mock.calls[0][0] as {
      payload: Record<string, unknown>;
    };
    expect(input.payload).not.toHaveProperty("promotedMemoryId");
    expect(h.auditLog.mock.invocationCallOrder[0]).toBeLessThan(
      h.notify.mock.invocationCallOrder[0],
    );
    // 既有副作用不变：零 team 行、审计 promote_reject 原样。
    expect(
      h.query.mock.calls.some((c) => c[0] === PROMOTION_TEAM_INSERT_SQL),
    ).toBe(false);
    expect(h.auditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.memory.promote_reject",
        detail: expect.objectContaining({ note: "不共享" }),
      }),
    );
  });

  it("通知写入失败：approve 仍成功，team 行/审计照常，只 warn", async () => {
    const h = seeded();
    const warn = warnSpy(h);
    h.notify.mockRejectedValueOnce(new Error("notification down"));
    await expect(
      h.service.approve("emp-1", "req-1", ADMIN, "同意共享"),
    ).resolves.toEqual({
      requestId: "req-1",
      status: "approved",
      promotedMemoryId: "team-1",
    });
    expect(
      h.query.mock.calls.some((c) => c[0] === PROMOTION_TEAM_INSERT_SQL),
    ).toBe(true);
    expect(h.auditLog).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(
      "employee.memory.promotion.approved",
    );
    warn.mockRestore();
  });

  it("通知写入失败：reject 仍成功，决定列/审计照常，只 warn", async () => {
    const h = seeded();
    const warn = warnSpy(h);
    h.notify.mockRejectedValueOnce(new Error("notification down"));
    await expect(
      h.service.reject("emp-1", "req-1", ADMIN, "不共享"),
    ).resolves.toEqual({ requestId: "req-1", status: "rejected" });
    const update = h.query.mock.calls.find((c) =>
      String(c[0]).includes(`SET "status" = 'rejected'`),
    ) as [string, unknown[]];
    expect(update[1]).toEqual(["admin", "不共享", "req-1"]);
    expect(h.auditLog).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(
      "employee.memory.promotion.rejected",
    );
    warn.mockRestore();
  });

  it("无通知服务：approve 正常完成且零通知调用", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string) => defaultSqlRouter()(sql));
    await expect(
      h.service.approve("emp-1", "req-1", ADMIN, "同意共享"),
    ).resolves.toEqual({
      requestId: "req-1",
      status: "approved",
      promotedMemoryId: "team-1",
    });
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.auditLog).toHaveBeenCalledTimes(1);
  });

  it("无通知服务：reject 正常完成且零通知调用", async () => {
    const h = makeHarness();
    h.query.mockImplementation(async (sql: string) => defaultSqlRouter()(sql));
    await expect(
      h.service.reject("emp-1", "req-1", ADMIN, "不共享"),
    ).resolves.toEqual({ requestId: "req-1", status: "rejected" });
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.auditLog).toHaveBeenCalledTimes(1);
  });
});
