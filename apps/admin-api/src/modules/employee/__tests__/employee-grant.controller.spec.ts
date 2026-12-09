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
  };
  const controller = new EmployeeGrantController(
    service as unknown as EmployeeGrantService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("路由与鉴权：类路径 employees，三个 handler 全部 ADMIN", () => {
    expect(Reflect.getMetadata(PATH_METADATA, EmployeeGrantController)).toBe(
      "employees",
    );
    for (const method of ["list", "create", "revoke"] as const) {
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

  it("revoke：透传 employeeId / grantId / 当前用户", async () => {
    service.revoke.mockResolvedValue({ ...grantRow, status: "revoked" });

    const result = await controller.revoke("emp-1", "g-1", USER as any);

    expect(service.revoke).toHaveBeenCalledWith("emp-1", "g-1", USER);
    expect(result.status).toBe("revoked");
  });
});
