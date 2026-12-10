import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";

import { EmployeeGrantController } from "../employee-grant.controller";
import { EmployeeGrantService } from "../employee-grant.service";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { UserRole } from "../../users/entities/user.entity";

/**
 * 切片 2（R283-A）：EmployeeGrantController 单测。
 *
 * 重点：三个端点全部 `@Roles(UserRole.ADMIN)`（与员工管理写面一致），路由形态
 * 与 service 调用参数正确；响应经 DTO mapper 输出。
 */
const USER = {
  id: 1,
  username: "admin",
  email: "admin@autoflow.local",
  role: "admin",
  isActive: true,
} as const;

const grantRow = {
  id: "g-1",
  employeeId: "emp-1",
  userId: 2,
  parentGrantId: null,
  capabilitySubset: ["notify.send"],
  scopeJson: {},
  quota: {},
  deviceBinding: [],
  expiryAt: null,
  status: "active",
  grantedBy: "admin",
  grantedAt: new Date("2026-12-09T00:00:00.000Z"),
  revokedAt: null,
  createdAt: new Date("2026-12-09T00:00:00.000Z"),
  updatedAt: new Date("2026-12-09T00:00:00.000Z"),
};

describe("EmployeeGrantController", () => {
  const service = {
    list: jest.fn(),
    create: jest.fn(),
    revoke: jest.fn(),
    updateQuota: jest.fn(),
  };
  const controller = new EmployeeGrantController(
    service as unknown as EmployeeGrantService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("路由与鉴权：类路径 employees，四个 handler 全部 ADMIN", () => {
    expect(Reflect.getMetadata(PATH_METADATA, EmployeeGrantController)).toBe(
      "employees",
    );
    for (const method of ["list", "create", "updateQuota", "revoke"] as const) {
      const handler = EmployeeGrantController.prototype[method];
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([UserRole.ADMIN]);
    }
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeGrantController.prototype.list,
      ),
    ).toBe(":id/grants");
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        EmployeeGrantController.prototype.list,
      ),
    ).toBe(RequestMethod.GET);
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeGrantController.prototype.create,
      ),
    ).toBe(":id/grants");
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        EmployeeGrantController.prototype.create,
      ),
    ).toBe(RequestMethod.POST);
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeGrantController.prototype.revoke,
      ),
    ).toBe(":id/grants/:grantId/revoke");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeGrantController.prototype.updateQuota,
      ),
    ).toBe(":id/grants/:grantId/quota");
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        EmployeeGrantController.prototype.updateQuota,
      ),
    ).toBe(RequestMethod.PATCH);
  });

  it("list：调用 service 并映射为响应 DTO", async () => {
    service.list.mockResolvedValue([grantRow]);

    const result = await controller.list("emp-1");

    expect(service.list).toHaveBeenCalledWith("emp-1");
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: "g-1",
      employeeId: "emp-1",
      capabilitySubset: ["notify.send"],
      status: "active",
    });
  });

  it("create：透传 dto 与当前用户", async () => {
    service.create.mockResolvedValue(grantRow);
    const dto = { userId: 2, capabilitySubset: ["notify.send"] };

    const result = await controller.create("emp-1", dto as any, USER as any);

    expect(service.create).toHaveBeenCalledWith("emp-1", dto, USER);
    expect(result.id).toBe("g-1");
  });

  it("create：quota 原样透传（有值键不改写，空对象不补默认值）", async () => {
    service.create.mockResolvedValue(grantRow);
    const dto = { userId: 2, quota: { dailyRuns: 20, monthlyRuns: 400 } };

    await controller.create("emp-1", dto as any, USER as any);

    expect(service.create).toHaveBeenCalledWith("emp-1", dto, USER);
  });

  it("list：quota 按 EmployeeQuotaDto 形状原样映射给前端派生类型", async () => {
    service.list.mockResolvedValue([
      { ...grantRow, quota: { dailyRuns: 20, maxActive: 3 } },
    ]);

    const result = await controller.list("emp-1");

    expect(result[0].quota).toEqual({ dailyRuns: 20, maxActive: 3 });
  });

  it("updateQuota：PATCH 透传 employeeId / grantId / dto / 当前用户", async () => {
    const dto = { dailyRuns: 2, monthlyRuns: null };
    service.updateQuota.mockResolvedValue({
      ...grantRow,
      quota: { dailyRuns: 2 },
    });

    const result = await controller.updateQuota(
      "emp-1",
      "g-1",
      dto as any,
      USER as any,
    );

    expect(service.updateQuota).toHaveBeenCalledWith("emp-1", "g-1", dto, USER);
    expect(result.quota).toEqual({ dailyRuns: 2 });
  });

  it("revoke：透传 employeeId / grantId / 当前用户", async () => {
    service.revoke.mockResolvedValue({ ...grantRow, status: "revoked" });

    const result = await controller.revoke("emp-1", "g-1", USER as any);

    expect(service.revoke).toHaveBeenCalledWith("emp-1", "g-1", USER);
    expect(result.status).toBe("revoked");
  });
});

describe("EmployeeGrantService.create 配额跨字段断言（employee-quota-v1 §3.1）", () => {
  it("dailyRuns > monthlyRuns → 400 VALIDATION_FAILED，落库前零写入", async () => {
    const grantRepo = { insert: jest.fn() };
    const realService = new EmployeeGrantService(
      grantRepo as any,
      {} as any,
      {} as any,
    );

    await expect(
      realService.create(
        "emp-1",
        { userId: 2, quota: { dailyRuns: 20, monthlyRuns: 10 } } as any,
        USER as any,
      ),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(grantRepo.insert).not.toHaveBeenCalled();
  });

  it("单边配置 / 相等值放行断言（具体 insert 由仓储测试覆盖）", async () => {
    const insert = jest.fn(async () => undefined);
    const dataSource = {
      transaction: jest.fn(async (fn: any) =>
        fn({
          getRepository: () => ({
            insert,
            findOne: jest.fn(async () => grantRow),
          }),
          query: jest.fn(async () => undefined),
        }),
      ),
    };
    const realService = new EmployeeGrantService(
      { insert } as any,
      { findOne: jest.fn(async () => ({})) } as any,
      dataSource as any,
    );

    await expect(
      realService.create(
        "emp-1",
        { userId: 2, quota: { dailyRuns: 10, monthlyRuns: 10 } } as any,
        USER as any,
      ),
    ).resolves.toMatchObject({ id: "g-1" });
    expect(insert).toHaveBeenCalledTimes(1);
  });
});

/**
 * employee-quota-v2 §2.1：PATCH 的服务层分支。
 *
 * 用内存仓储替身只证明「合并 / null 清规则 / 锁 / 审计」的分支逻辑（验收第 2 级）；
 * 真 PG 行锁与真审计表由 owner-verify 的 e2e 覆盖。
 */
describe("EmployeeGrantService.updateQuota（employee-quota-v2 §2.1）", () => {
  const makeHarness = (
    opts: {
      employeeMissing?: boolean;
      grantMissing?: boolean;
      status?: string;
      expiryAt?: Date | null;
      quota?: Record<string, unknown>;
      auditFail?: boolean;
    } = {},
  ) => {
    const state = {
      status: opts.status ?? "active",
      expiryAt: opts.expiryAt === undefined ? null : opts.expiryAt,
      quota: {
        ...(opts.quota ?? { dailyRuns: 1, monthlyRuns: 400, maxActive: 3 }),
      },
    };
    const auditLog = jest.fn(async (_payload: any) => {
      if (opts.auditFail) throw new Error("audit down");
    });
    const grantRepo = {
      findOne: jest.fn(async () =>
        opts.grantMissing
          ? null
          : { ...grantRow, ...state, quota: { ...state.quota } },
      ),
      update: jest.fn(async (_where: unknown, patch: any) => {
        state.quota = { ...patch.quota };
        return { affected: 1 };
      }),
      insert: jest.fn(),
    };
    const employeeRepo = {
      findOne: jest.fn(async () => (opts.employeeMissing ? null : {})),
    };
    const manager = {
      query: jest.fn(async () => undefined),
      getRepository: jest.fn((entity: any) =>
        entity.name === "EmployeeGrant" ? grantRepo : employeeRepo,
      ),
    };
    const dataSource = {
      transaction: jest.fn(async (fn: any) => fn(manager)),
    };
    const service = new EmployeeGrantService(
      grantRepo as any,
      employeeRepo as any,
      dataSource as any,
      { log: auditLog } as any,
    );
    return { service, grantRepo, manager, dataSource, auditLog, state };
  };

  it("只改传入字段；null 清键；事务内取员工 advisory lock；审计 detail 精确", async () => {
    const h = makeHarness();

    const saved = await h.service.updateQuota(
      "emp-1",
      "g-1",
      { dailyRuns: 2, monthlyRuns: null } as any,
      USER as any,
    );

    expect(h.manager.query).toHaveBeenCalledWith(
      expect.stringContaining("pg_advisory_xact_lock"),
      ["emp-1"],
    );
    expect(h.grantRepo.update).toHaveBeenCalledWith(
      { id: "g-1", employeeId: "emp-1" },
      { quota: { dailyRuns: 2, maxActive: 3 } },
    );
    expect(saved.quota).toEqual({ dailyRuns: 2, maxActive: 3 });
    expect(h.auditLog).toHaveBeenCalledTimes(1);
    const payload = h.auditLog.mock.calls[0][0] as any;
    expect(payload).toMatchObject({
      action: "employee.grant.quota.updated",
      resource: "employee",
      resourceId: "g-1",
    });
    expect(Object.keys(payload.detail).sort()).toEqual(
      [
        "employeeId",
        "grantId",
        "userId",
        "before",
        "after",
        "updatedBy",
      ].sort(),
    );
    expect(payload.detail.before).toEqual({
      dailyRuns: 1,
      monthlyRuns: 400,
      maxActive: 3,
    });
    expect(payload.detail.after).toEqual({
      dailyRuns: 2,
      monthlyRuns: null,
      maxActive: 3,
    });
    expect(payload.detail.userId).toBe(2);
    expect(payload.detail.updatedBy).toBe("admin");
  });

  it("空 body → 400 VALIDATION_FAILED，零事务", async () => {
    const h = makeHarness();
    await expect(
      h.service.updateQuota("emp-1", "g-1", {} as any, USER as any),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(h.dataSource.transaction).not.toHaveBeenCalled();
    expect(h.auditLog).not.toHaveBeenCalled();
  });

  it("非法值 / 合并后 dailyRuns>monthlyRuns → 400，零写入", async () => {
    const badValue = makeHarness();
    await expect(
      badValue.service.updateQuota(
        "emp-1",
        "g-1",
        { dailyRuns: 0 } as any,
        USER as any,
      ),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(badValue.grantRepo.update).not.toHaveBeenCalled();

    const conflict = makeHarness();
    await expect(
      conflict.service.updateQuota(
        "emp-1",
        "g-1",
        { dailyRuns: 500 } as any,
        USER as any,
      ),
    ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
    expect(conflict.grantRepo.update).not.toHaveBeenCalled();
    expect(conflict.auditLog).not.toHaveBeenCalled();
  });

  it("员工缺失 → 404 EMPLOYEE_NOT_FOUND；grant 不属于该员工 → 404 EMPLOYEE_GRANT_NOT_FOUND", async () => {
    const noEmployee = makeHarness({ employeeMissing: true });
    await expect(
      noEmployee.service.updateQuota(
        "emp-1",
        "g-1",
        { dailyRuns: 2 } as any,
        USER as any,
      ),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_NOT_FOUND" });

    const noGrant = makeHarness({ grantMissing: true });
    await expect(
      noGrant.service.updateQuota(
        "emp-1",
        "g-1",
        { dailyRuns: 2 } as any,
        USER as any,
      ),
    ).rejects.toMatchObject({ errorCode: "EMPLOYEE_GRANT_NOT_FOUND" });
    expect(noGrant.grantRepo.update).not.toHaveBeenCalled();
  });

  it("非 active / 已过期 grant → EMPLOYEE_GRANT_INVALID（lead 裁决：既有 400）", async () => {
    for (const opts of [
      { status: "revoked" },
      { expiryAt: new Date(Date.now() - 1000) },
    ]) {
      const h = makeHarness(opts);
      await expect(
        h.service.updateQuota(
          "emp-1",
          "g-1",
          { dailyRuns: 2 } as any,
          USER as any,
        ),
      ).rejects.toMatchObject({ errorCode: "EMPLOYEE_GRANT_INVALID" });
      expect(h.grantRepo.update).not.toHaveBeenCalled();
    }
  });

  it("before == after：不写审计；审计失败只 warn，不回滚已保存的配额", async () => {
    const same = makeHarness();
    await expect(
      same.service.updateQuota(
        "emp-1",
        "g-1",
        { dailyRuns: 1 } as any,
        USER as any,
      ),
    ).resolves.toMatchObject({ id: "g-1" });
    expect(same.auditLog).not.toHaveBeenCalled();

    const failing = makeHarness({ auditFail: true });
    await expect(
      failing.service.updateQuota(
        "emp-1",
        "g-1",
        { dailyRuns: 2 } as any,
        USER as any,
      ),
    ).resolves.toMatchObject({ id: "g-1" });
    expect(failing.state.quota).toEqual({
      dailyRuns: 2,
      monthlyRuns: 400,
      maxActive: 3,
    });
  });
});
