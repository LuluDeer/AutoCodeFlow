import { QueryFailedError } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { EmployeeDeskService } from "../employee-desk.service";
import {
  ADMIN,
  ALICE,
  FakeState,
  baseState,
  expectCode,
  makeService,
  matchWhere,
} from "./employee-grant-request-test.helpers";

/**
 * R347/R350 切片 A：EmployeeGrantRequestService 单测（假仓储 / 假 DataSource）。
 *
 * 覆盖（契约 §2.1 A-2/A-3）：
 *  - 申请幂等：pending 重复 409、active 未过期 409、并发 23505 翻译为 pending 409；
 *  - 未发布 / 不存在员工零写；
 *  - 我的申请只按当前用户过滤 + employeeName 批量回填；
 *  - 管理队列 status 过滤 / 分页 / employeeName+username+email；
 *  - approve：事务锁行、默认 grant 字段、复用既有 active grant、404/409/未发布、
 *    23505 回读复用；
 *  - reject：只改申请、不建 grant、404/409；
 *  - cancel（R354）：本人撤销只按 id+user+status 条件写、404/409、审计 detail、
 *    零 grant、重复撤销、mine/admin 列表含 cancelled 且 summary 不计 cancelled；
 *  - 四个审计 action 的 resource/resourceId/detail；
 *  - 目录搜索 q（过滤/空串/无匹配/过滤后分页）。
 *
 * 批量审批用例独立在 `employee-grant-request-batch.service.spec.ts`。
 */

describe("EmployeeGrantRequestService", () => {
  let state: FakeState;
  let harness: ReturnType<typeof makeService>;

  beforeEach(() => {
    state = baseState();
    harness = makeService(state);
  });

  describe("create", () => {
    it("成功插入 pending 并写 employee.grant.request.create 审计", async () => {
      const res = await harness.service.create(
        "emp-1",
        { reason: "需要做财务报表" },
        ALICE,
      );

      expect(res.status).toBe("pending");
      expect(res.id).toBeTruthy();
      expect(res.requestedAt).toBeInstanceOf(Date);
      expect(harness.repos.requestRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          id: res.id,
          employeeId: "emp-1",
          userId: 2,
          status: "pending",
          reason: "需要做财务报表",
          decidedAt: null,
          decidedBy: null,
          grantId: null,
        }),
      );
      expect(harness.audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 2,
          username: "alice",
          action: "employee.grant.request.create",
          resource: "employee_grant_request",
          resourceId: res.id,
          detail: expect.objectContaining({
            employeeId: "emp-1",
            userId: 2,
            reason: "需要做财务报表",
          }),
        }),
      );
    });

    it("已有 pending 申请 → 409 EMPLOYEE_GRANT_REQUEST_PENDING 且零写", async () => {
      state.requests.push({
        id: "req-old",
        employeeId: "emp-1",
        userId: 2,
        status: "pending",
        requestedAt: new Date(),
      });
      await expectCode(
        harness.service.create("emp-1", {}, ALICE),
        "EMPLOYEE_GRANT_REQUEST_PENDING",
      );
      expect(harness.repos.requestRepo.insert).not.toHaveBeenCalled();
    });

    it("已有未过期 active grant → 409 EMPLOYEE_GRANT_ALREADY_ACTIVE", async () => {
      state.grants.push({
        id: "grant-1",
        employeeId: "emp-1",
        userId: 2,
        principalKind: "user",
        status: "active",
        expiryAt: null,
      });
      await expectCode(
        harness.service.create("emp-1", {}, ALICE),
        "EMPLOYEE_GRANT_ALREADY_ACTIVE",
      );
      expect(harness.repos.requestRepo.insert).not.toHaveBeenCalled();
    });

    it("过期 active grant 不挡申请", async () => {
      state.grants.push({
        id: "grant-old",
        employeeId: "emp-1",
        userId: 2,
        principalKind: "user",
        status: "active",
        expiryAt: new Date(Date.now() - 1000),
      });
      const res = await harness.service.create("emp-1", {}, ALICE);
      expect(res.status).toBe("pending");
    });

    it("员工未发布 → 409 EMPLOYEE_NOT_PUBLISHED", async () => {
      state.employees[0].status = "draft";
      await expectCode(
        harness.service.create("emp-1", {}, ALICE),
        "EMPLOYEE_NOT_PUBLISHED",
      );
      expect(harness.repos.requestRepo.insert).not.toHaveBeenCalled();
    });

    it("当前版本非 published → 409 EMPLOYEE_NOT_PUBLISHED", async () => {
      state.versions[0].status = "deprecated";
      await expectCode(
        harness.service.create("emp-1", {}, ALICE),
        "EMPLOYEE_NOT_PUBLISHED",
      );
      expect(harness.repos.requestRepo.insert).not.toHaveBeenCalled();
    });

    it("员工不存在 → 404 EMPLOYEE_NOT_FOUND", async () => {
      await expectCode(
        harness.service.create("missing", {}, ALICE),
        "EMPLOYEE_NOT_FOUND",
      );
    });

    it("并发唯一冲突 23505 → 409 EMPLOYEE_GRANT_REQUEST_PENDING", async () => {
      harness.repos.requestRepo.insert.mockRejectedValueOnce(
        new QueryFailedError("INSERT", [], {
          code: "23505",
          message: "duplicate key",
        } as any),
      );
      await expectCode(
        harness.service.create("emp-1", {}, ALICE),
        "EMPLOYEE_GRANT_REQUEST_PENDING",
      );
    });
  });

  describe("cancel (R354)", () => {
    function pushPending(over: Record<string, unknown> = {}) {
      state.requests.push({
        id: "req-1",
        employeeId: "emp-1",
        userId: ALICE.id,
        status: "pending",
        reason: "选错了",
        requestedAt: new Date("2026-12-02T00:00:00Z"),
        decidedAt: null,
        decidedBy: null,
        decisionNote: null,
        grantId: null,
        createdAt: new Date("2026-12-02T00:00:00Z"),
        ...over,
      });
    }

    it("本人撤销 pending：只按 id+user+status 条件写，cancelled/decidedAt/by/note，零 grant + cancel 审计", async () => {
      pushPending();
      const res = await harness.service.cancel(
        "req-1",
        { reason: "选错了" },
        ALICE,
      );
      expect(res.decidedAt).toBeInstanceOf(Date);
      expect(res).toEqual({
        id: "req-1",
        status: "cancelled",
        decidedAt: res.decidedAt,
      });
      expect(harness.repos.requestRepo.update).toHaveBeenCalledWith(
        { id: "req-1", userId: ALICE.id, status: "pending" },
        expect.objectContaining({
          status: "cancelled",
          decidedBy: "alice",
          decisionNote: "选错了",
        }),
      );
      expect(state.requests[0]).toMatchObject({
        status: "cancelled",
        decidedBy: "alice",
        decisionNote: "选错了",
        grantId: null,
      });
      expect(state.requests[0].decidedAt).toBeInstanceOf(Date);
      expect(harness.repos.grantRepo.insert).not.toHaveBeenCalled();
      expect(harness.audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 2,
          username: "alice",
          action: "employee.grant.request.cancel",
          resource: "employee_grant_request",
          resourceId: "req-1",
          detail: {
            requestId: "req-1",
            employeeId: "emp-1",
            userId: 2,
            reason: "选错了",
          },
        }),
      );
    });

    it("reason 缺省写 null，审计 detail.reason 也是 null", async () => {
      pushPending();
      await harness.service.cancel("req-1", {}, ALICE);
      expect(state.requests[0].decisionNote).toBeNull();
      expect(harness.audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "employee.grant.request.cancel",
          detail: {
            requestId: "req-1",
            employeeId: "emp-1",
            userId: 2,
            reason: null,
          },
        }),
      );
    });

    it("他人申请（不存在于本人视图）→ 404 且零写零审计", async () => {
      pushPending({ userId: 99 });
      await expectCode(
        harness.service.cancel("req-1", {}, ALICE),
        "EMPLOYEE_GRANT_REQUEST_NOT_FOUND",
      );
      expect(harness.repos.requestRepo.update).not.toHaveBeenCalled();
      expect(harness.audit.log).not.toHaveBeenCalled();
    });

    it("已 approved/rejected/cancelled 再撤均 409（重复撤销同口径）", async () => {
      for (const status of ["approved", "rejected", "cancelled"] as const) {
        state.requests.length = 0;
        pushPending({
          status,
          grantId: status === "approved" ? "g-old" : null,
          decidedAt: new Date(),
          decidedBy: "admin",
        });
        await expectCode(
          harness.service.cancel("req-1", {}, ALICE),
          "EMPLOYEE_GRANT_REQUEST_NOT_PENDING",
        );
      }
      expect(harness.repos.requestRepo.update).not.toHaveBeenCalled();
      expect(harness.audit.log).not.toHaveBeenCalled();
    });

    it("条件 UPDATE 命中 0 行（并发被审批抢先）→ 按当前状态回 409", async () => {
      pushPending();
      harness.repos.requestRepo.update.mockResolvedValueOnce({ affected: 0 });
      state.requests[0].status = "approved";
      await expectCode(
        harness.service.cancel("req-1", {}, ALICE),
        "EMPLOYEE_GRANT_REQUEST_NOT_PENDING",
      );
      expect(harness.audit.log).not.toHaveBeenCalled();
    });

    it("连续两次撤销：第二次 409，不产生第二条审计", async () => {
      pushPending();
      await harness.service.cancel("req-1", {}, ALICE);
      await expectCode(
        harness.service.cancel("req-1", {}, ALICE),
        "EMPLOYEE_GRANT_REQUEST_NOT_PENDING",
      );
      expect(harness.audit.log).toHaveBeenCalledTimes(1);
    });
  });

  describe("listMine / listAdmin / summary", () => {
    it("我的申请只按当前用户过滤，employeeName 批量回填且分页", async () => {
      state.requests.push(
        {
          id: "r1",
          employeeId: "emp-1",
          userId: 2,
          status: "pending",
          reason: "r1",
          requestedAt: new Date("2026-12-02T00:00:00Z"),
          decidedAt: null,
          decisionNote: null,
          createdAt: new Date(),
        },
        {
          id: "r2",
          employeeId: "emp-2",
          userId: 2,
          status: "rejected",
          reason: "r2",
          requestedAt: new Date("2026-12-03T00:00:00Z"),
          decidedAt: new Date("2026-12-04T00:00:00Z"),
          decisionNote: "不批",
          createdAt: new Date(),
        },
        {
          id: "r-other",
          employeeId: "emp-1",
          userId: 99,
          status: "pending",
          reason: "other",
          requestedAt: new Date("2026-12-05T00:00:00Z"),
          createdAt: new Date(),
        },
      );
      const res = await harness.service.listMine(ALICE, {
        page: 1,
        pageSize: 20,
      });
      expect(res.total).toBe(2);
      expect(res.data.map((x) => x.id)).toEqual(["r2", "r1"]);
      expect(res.data[0]).toMatchObject({
        employeeId: "emp-2",
        employeeName: "运维小张",
        status: "rejected",
        reason: "r2",
        decisionNote: "不批",
      });
    });

    it("管理队列按 status 过滤，回填 employeeName/username/email", async () => {
      state.requests.push({
        id: "r1",
        employeeId: "emp-1",
        userId: 2,
        status: "pending",
        reason: null,
        requestedAt: new Date("2026-12-02T00:00:00Z"),
        decidedAt: null,
        decidedBy: null,
        decisionNote: null,
        grantId: null,
        createdAt: new Date("2026-12-02T00:00:00Z"),
      });
      const res = await harness.service.listAdmin({ status: "pending" });
      expect(res.total).toBe(1);
      expect(res.data[0]).toMatchObject({
        id: "r1",
        employeeId: "emp-1",
        employeeName: "财务小美",
        userId: 2,
        username: "alice",
        email: "alice@autoflow.local",
        status: "pending",
      });
    });

    it("我的申请列表包含 cancelled 状态行", async () => {
      state.requests.push({
        id: "r-cancel",
        employeeId: "emp-1",
        userId: ALICE.id,
        status: "cancelled",
        reason: "选错了",
        requestedAt: new Date("2026-12-06T00:00:00Z"),
        decidedAt: new Date("2026-12-07T00:00:00Z"),
        decidedBy: "alice",
        decisionNote: "重复申请",
        createdAt: new Date("2026-12-06T00:00:00Z"),
      });
      const res = await harness.service.listMine(ALICE);
      expect(res.data).toHaveLength(1);
      expect(res.data[0]).toMatchObject({
        id: "r-cancel",
        status: "cancelled",
        decisionNote: "重复申请",
      });
    });

    it("ADMIN 队列 status=cancelled 可过滤，summary 不计 cancelled", async () => {
      state.requests.push(
        {
          id: "r-cancel",
          employeeId: "emp-1",
          userId: ALICE.id,
          status: "cancelled",
          reason: null,
          requestedAt: new Date("2026-12-06T00:00:00Z"),
          decidedAt: new Date("2026-12-07T00:00:00Z"),
          decidedBy: "alice",
          decisionNote: "重复申请",
          grantId: null,
          createdAt: new Date("2026-12-06T00:00:00Z"),
        },
        { id: "r-pending", status: "pending", userId: 3, employeeId: "emp-1" },
      );
      const res = await harness.service.listAdmin({ status: "cancelled" });
      expect(res.total).toBe(1);
      expect(res.data[0]).toMatchObject({
        id: "r-cancel",
        status: "cancelled",
        decidedBy: "alice",
        grantId: null,
      });
      await expect(harness.service.summary()).resolves.toEqual({ pending: 1 });
    });

    it("summary 只统计 pending", async () => {
      state.requests.push(
        { id: "r1", status: "pending", userId: 2, employeeId: "emp-1" },
        { id: "r2", status: "approved", userId: 2, employeeId: "emp-1" },
        { id: "r3", status: "pending", userId: 3, employeeId: "emp-1" },
      );
      await expect(harness.service.summary()).resolves.toEqual({ pending: 2 });
    });
  });

  describe("approve", () => {
    function pushPending(over: Record<string, unknown> = {}) {
      state.requests.push({
        id: "req-1",
        employeeId: "emp-1",
        userId: 2,
        status: "pending",
        reason: "想用",
        requestedAt: new Date("2026-12-02T00:00:00Z"),
        decidedAt: null,
        decidedBy: null,
        decisionNote: null,
        grantId: null,
        createdAt: new Date("2026-12-02T00:00:00Z"),
        ...over,
      });
    }

    it("批准：创建契约默认 grant，更新申请 approved，审计 detail 完整", async () => {
      pushPending();
      const res = await harness.service.approve(
        "req-1",
        { note: "同意开通" },
        ADMIN,
      );

      expect(res.status).toBe("approved");
      expect(res.grantId).toBeTruthy();
      expect(harness.repos.grantRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: "emp-1",
          userId: 2,
          principalKind: "user",
          principalRef: null,
          capabilitySubset: [],
          scopeJson: {},
          quota: {},
          deviceBinding: [],
          expiryAt: null,
          status: "active",
          grantedBy: "admin",
          revokedAt: null,
        }),
      );
      expect(state.requests[0]).toMatchObject({
        status: "approved",
        decidedBy: "admin",
        grantId: res.grantId,
      });
      expect(state.requests[0].decidedAt).toBeInstanceOf(Date);
      expect(harness.audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "employee.grant.request.approve",
          resource: "employee_grant_request",
          resourceId: "req-1",
          detail: expect.objectContaining({
            requestId: "req-1",
            employeeId: "emp-1",
            userId: 2,
            grantId: res.grantId,
            note: "同意开通",
            decidedBy: "admin",
          }),
        }),
      );
    });

    it("已有 active grant：复用其 id，不插新 grant", async () => {
      pushPending();
      state.grants.push({
        id: "grant-existing",
        employeeId: "emp-1",
        userId: 2,
        principalKind: "user",
        status: "active",
        expiryAt: null,
      });
      const res = await harness.service.approve("req-1", {}, ADMIN);
      expect(res.grantId).toBe("grant-existing");
      expect(harness.repos.grantRepo.insert).not.toHaveBeenCalled();
    });

    it("过期 active grant 先懒失效再插新 grant", async () => {
      pushPending();
      state.grants.push({
        id: "grant-old",
        employeeId: "emp-1",
        userId: 2,
        principalKind: "user",
        status: "active",
        expiryAt: new Date(Date.now() - 1000),
      });
      const res = await harness.service.approve("req-1", {}, ADMIN);
      expect(state.grants[0]).toMatchObject({
        id: "grant-old",
        status: "expired",
      });
      expect(res.grantId).not.toBe("grant-old");
      expect(harness.repos.grantRepo.insert).toHaveBeenCalledTimes(1);
    });

    it("申请不存在 → 404 EMPLOYEE_GRANT_REQUEST_NOT_FOUND", async () => {
      await expectCode(
        harness.service.approve("missing", {}, ADMIN),
        "EMPLOYEE_GRANT_REQUEST_NOT_FOUND",
      );
    });

    it("申请非 pending → 409 EMPLOYEE_GRANT_REQUEST_NOT_PENDING 且零副作用", async () => {
      pushPending({ status: "approved", grantId: "g-old" });
      await expectCode(
        harness.service.approve("req-1", {}, ADMIN),
        "EMPLOYEE_GRANT_REQUEST_NOT_PENDING",
      );
      expect(harness.repos.grantRepo.insert).not.toHaveBeenCalled();
    });

    it("员工未发布 → 409 EMPLOYEE_NOT_PUBLISHED 且申请保持 pending", async () => {
      pushPending();
      state.employees[0].status = "draft";
      await expectCode(
        harness.service.approve("req-1", {}, ADMIN),
        "EMPLOYEE_NOT_PUBLISHED",
      );
      expect(state.requests[0].status).toBe("pending");
      expect(harness.repos.grantRepo.insert).not.toHaveBeenCalled();
    });

    it("并发 23505：SAVEPOINT 回滚后回读既有 active grant 复用", async () => {
      pushPending();
      const raced = {
        id: "grant-raced",
        employeeId: "emp-1",
        userId: 2,
        principalKind: "user",
        status: "active",
        expiryAt: null,
      };
      harness.repos.grantRepo.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(raced);
      harness.repos.grantRepo.insert.mockRejectedValueOnce(
        new QueryFailedError("INSERT", [], {
          code: "23505",
          message: "duplicate key",
        } as any),
      );
      const res = await harness.service.approve("req-1", {}, ADMIN);
      expect(res.grantId).toBe("grant-raced");
      expect(harness.managerQuery).toHaveBeenCalledWith(
        expect.stringContaining("ROLLBACK TO SAVEPOINT"),
      );
    });
  });

  describe("reject", () => {
    it("拒绝：更新 rejected/decisionNote，不建 grant，审计 reject", async () => {
      state.requests.push({
        id: "req-1",
        employeeId: "emp-1",
        userId: 2,
        status: "pending",
        reason: null,
        requestedAt: new Date("2026-12-02T00:00:00Z"),
        decidedAt: null,
        decidedBy: null,
        decisionNote: null,
        grantId: null,
      });
      const res = await harness.service.reject(
        "req-1",
        { note: "暂不开放" },
        ADMIN,
      );
      expect(res.status).toBe("rejected");
      expect(state.requests[0]).toMatchObject({
        status: "rejected",
        decidedBy: "admin",
        decisionNote: "暂不开放",
      });
      expect(harness.repos.grantRepo.insert).not.toHaveBeenCalled();
      expect(harness.audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "employee.grant.request.reject",
          resource: "employee_grant_request",
          resourceId: "req-1",
          detail: expect.objectContaining({
            requestId: "req-1",
            employeeId: "emp-1",
            userId: 2,
            note: "暂不开放",
            decidedBy: "admin",
          }),
        }),
      );
    });

    it("申请不存在 → 404；非 pending → 409", async () => {
      await expectCode(
        harness.service.reject("missing", {}, ADMIN),
        "EMPLOYEE_GRANT_REQUEST_NOT_FOUND",
      );
      state.requests.push({
        id: "req-1",
        employeeId: "emp-1",
        userId: 2,
        status: "rejected",
      });
      await expectCode(
        harness.service.reject("req-1", {}, ADMIN),
        "EMPLOYEE_GRANT_REQUEST_NOT_PENDING",
      );
    });
  });

  it("审计失败不阻断业务成功（best-effort）", async () => {
    harness.audit.log.mockRejectedValueOnce(new Error("audit down"));
    const res = await harness.service.create("emp-1", {}, ALICE);
    expect(res.status).toBe("pending");
  });

  it("AppError 抛出的状态码符合契约", async () => {
    try {
      await harness.service.create("missing", {}, ALICE);
    } catch (err) {
      expect((err as AppError).errorCode).toBe("EMPLOYEE_NOT_FOUND");
      expect((err as AppError).getStatus()).toBe(404);
    }
  });
});

describe("EmployeeDeskService.listDirectory (R347)", () => {
  function makeDirectoryService(state: FakeState) {
    const requestRepo: any = {
      find: jest.fn(async ({ where }: any) =>
        state.requests.filter((row) => matchWhere(row, where)),
      ),
    };
    const employeeRepo: any = {
      find: jest.fn(async ({ where }: any) =>
        state.employees.filter((row) => matchWhere(row, where)),
      ),
      manager: { getRepository: () => requestRepo },
    };
    const versionRepo: any = {
      find: jest.fn(async ({ where }: any) =>
        state.versions.filter((row) => matchWhere(row, where)),
      ),
    };
    const grantRepo: any = {
      find: jest.fn(async ({ where }: any) =>
        state.grants.filter((row) => matchWhere(row, where)),
      ),
    };
    const capabilityRepo: any = {
      find: jest.fn(async () => [
        { key: "finance.read", label: "财务查看" },
        { key: "ops.read", label: "运维查看" },
      ]),
    };
    const noop: any = {};
    const service = new EmployeeDeskService(
      employeeRepo,
      versionRepo,
      grantRepo,
      capabilityRepo,
      noop,
      noop,
      noop,
      null,
    );
    return { service, requestRepo };
  }

  it("grantState=granted/pending/none + pendingRequestId，排除未发布/旧版本", async () => {
    const state = baseState();
    state.employees.push(
      {
        id: "emp-3",
        name: "待审批员工",
        title: null,
        avatar: null,
        currentVersionId: "ver-3",
        status: "published",
      },
      {
        id: "emp-4",
        name: "可申请员工",
        title: null,
        avatar: null,
        currentVersionId: "ver-4",
        status: "published",
      },
      {
        id: "emp-draft",
        name: "草稿员工",
        title: null,
        avatar: null,
        currentVersionId: "ver-draft",
        status: "draft",
      },
      {
        id: "emp-oldver",
        name: "旧版本员工",
        title: null,
        avatar: null,
        currentVersionId: "ver-old",
        status: "published",
      },
    );
    state.versions.push(
      {
        id: "ver-3",
        employeeId: "emp-3",
        version: 1,
        status: "published",
        capabilitySet: ["finance.read"],
      },
      {
        id: "ver-4",
        employeeId: "emp-4",
        version: 1,
        status: "published",
        capabilitySet: ["ops.read"],
      },
      {
        id: "ver-draft",
        employeeId: "emp-draft",
        version: 1,
        status: "published",
        capabilitySet: [],
      },
      {
        id: "ver-old",
        employeeId: "emp-oldver",
        version: 1,
        status: "deprecated",
        capabilitySet: [],
      },
    );
    state.grants.push({
      id: "grant-1",
      employeeId: "emp-1",
      userId: ALICE.id,
      principalKind: "user",
      status: "active",
      expiryAt: null,
    });
    state.requests.push(
      {
        id: "req-mine",
        employeeId: "emp-3",
        userId: ALICE.id,
        status: "pending",
        requestedAt: new Date("2026-12-02T00:00:00Z"),
      },
      {
        id: "req-other",
        employeeId: "emp-4",
        userId: 99,
        status: "pending",
        requestedAt: new Date("2026-12-03T00:00:00Z"),
      },
    );

    const { service, requestRepo } = makeDirectoryService(state);
    const res = await service.listDirectory(ALICE, { page: 1, pageSize: 20 });

    const byId = new Map(res.data.map((row) => [row.employeeId, row]));
    expect(byId.get("emp-1")).toMatchObject({
      grantState: "granted",
      pendingRequestId: null,
    });
    expect(byId.get("emp-3")).toMatchObject({
      grantState: "pending",
      pendingRequestId: "req-mine",
    });
    expect(byId.get("emp-4")).toMatchObject({
      grantState: "none",
      pendingRequestId: null,
    });
    expect(byId.has("emp-draft")).toBe(false);
    expect(byId.has("emp-oldver")).toBe(false);
    expect(byId.get("emp-3")?.capabilities).toEqual([
      { key: "finance.read", label: "财务查看" },
    ]);
    expect(requestRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: ALICE.id, status: "pending" }),
      }),
    );
  });

  function addEmployee(
    state: FakeState,
    id: string,
    name: string,
    title: string | null,
    versionStatus: "published" | "draft" = "published",
  ) {
    state.employees.push({
      id,
      name,
      title,
      avatar: null,
      currentVersionId: `ver-${id}`,
      status: "published",
    });
    state.versions.push({
      id: `ver-${id}`,
      employeeId: id,
      version: 1,
      status: versionStatus,
      capabilitySet: ["finance.read"],
      publishedAt: new Date("2026-12-01T00:00:00Z"),
    });
  }

  it("q 按 name/title 大小写不敏感子串过滤（trim 后生效），未发布不返回", async () => {
    const state = baseState();
    addEmployee(state, "emp-alice", "Alice Chen", "Engineer");
    addEmployee(state, "emp-bob", "Bob Li", "Sales");
    addEmployee(state, "emp-hidden", "研发草稿", "研发", "draft");
    const { service } = makeDirectoryService(state);

    const byName = await service.listDirectory(ALICE, { q: "  ALICE  " });
    expect(byName.data.map((row) => row.employeeId)).toEqual(["emp-alice"]);
    const byTitle = await service.listDirectory(ALICE, { q: "sales" });
    expect(byTitle.data.map((row) => row.employeeId)).toEqual(["emp-bob"]);
    const chineseTitle = await service.listDirectory(ALICE, { q: "运维" });
    expect(chineseTitle.data.map((row) => row.employeeId)).toEqual(["emp-2"]);
    const hidden = await service.listDirectory(ALICE, { q: "研发" });
    expect(hidden.total).toBe(0);
    expect(hidden.data).toEqual([]);
  });

  it("空串 / 全空白等价无过滤；无匹配返回空且 total=0", async () => {
    const state = baseState();
    addEmployee(state, "emp-alice", "Alice Chen", "Engineer");
    const { service } = makeDirectoryService(state);

    const all = await service.listDirectory(ALICE, { q: "   " });
    expect(all.total).toBe(3);
    expect(new Set(all.data.map((row) => row.employeeId))).toEqual(
      new Set(["emp-1", "emp-2", "emp-alice"]),
    );
    const none = await service.listDirectory(ALICE, { q: "不存在" });
    expect(none.total).toBe(0);
    expect(none.data).toEqual([]);
  });

  it("分页与 total 均在过滤后计算，排序仍按 name", async () => {
    const state = baseState();
    addEmployee(state, "emp-c1", "A研发", "研发");
    addEmployee(state, "emp-c2", "B研发", "研发");
    addEmployee(state, "emp-c3", "C研发", "研发");
    const { service } = makeDirectoryService(state);

    const first = await service.listDirectory(ALICE, {
      q: "研发",
      page: 1,
      pageSize: 2,
    });
    expect(first.total).toBe(3);
    expect(first.data.map((row) => row.employeeId)).toEqual([
      "emp-c1",
      "emp-c2",
    ]);
    const second = await service.listDirectory(ALICE, {
      q: "研发",
      page: 2,
      pageSize: 2,
    });
    expect(second.total).toBe(3);
    expect(second.data.map((row) => row.employeeId)).toEqual(["emp-c3"]);
  });
});
