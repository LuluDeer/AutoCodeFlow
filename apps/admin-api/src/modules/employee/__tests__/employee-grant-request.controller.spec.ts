import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeDeskController } from "../employee-desk.controller";
import { EmployeeGrantRequestController } from "../employee-grant-request.controller";

/**
 * R347 切片 A：员工授权申请 controller 单测。
 *
 * 覆盖：目录/申请路由转发、管理员队列/角标/审批/拒绝转发、以及角色元数据
 * （员工工位 ADMIN+USER；`/employee-grant-requests` 各端点 ADMIN）。
 */

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@autoflow.local",
  role: UserRole.ADMIN,
  isActive: true,
};

function makeDesk() {
  return {
    listDesk: jest.fn(async () => ({
      data: [],
      total: 0,
      page: 1,
      pageSize: 50,
    })),
    listDirectory: jest.fn(async () => ({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    })),
  };
}

function makeRequests() {
  return {
    create: jest.fn(async () => ({
      id: "req-1",
      status: "pending",
      requestedAt: new Date(),
    })),
    listMine: jest.fn(async () => ({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    })),
    listAdmin: jest.fn(async () => ({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    })),
    summary: jest.fn(async () => ({ pending: 0 })),
    approve: jest.fn(async () => ({
      id: "req-1",
      status: "approved",
      grantId: "grant-1",
      decidedAt: new Date(),
    })),
    reject: jest.fn(async () => ({
      id: "req-1",
      status: "rejected",
      decidedAt: new Date(),
    })),
  };
}

describe("EmployeeDeskController (R347 additions)", () => {
  it("目录路由转发 user + 分页参数", async () => {
    const desk = makeDesk();
    const controller = new EmployeeDeskController(
      desk as any,
      makeRequests() as any,
    );
    await controller.listDirectory({ page: 2, pageSize: 10 } as any, ADMIN);
    expect(desk.listDirectory).toHaveBeenCalledWith(ADMIN, {
      page: 2,
      pageSize: 10,
    });
  });

  it("申请路由转发 employeeId/dto/user 与我的申请分页", async () => {
    const requests = makeRequests();
    const controller = new EmployeeDeskController(
      makeDesk() as any,
      requests as any,
    );
    await controller.createAccessRequest(
      "emp-1",
      { reason: "想用" } as any,
      ADMIN,
    );
    expect(requests.create).toHaveBeenCalledWith(
      "emp-1",
      { reason: "想用" },
      ADMIN,
    );

    await controller.listMyAccessRequests(
      { page: 1, pageSize: 20 } as any,
      ADMIN,
    );
    expect(requests.listMine).toHaveBeenCalledWith(ADMIN, {
      page: 1,
      pageSize: 20,
    });
  });

  it("工位控制器类级角色 = ADMIN+USER", () => {
    const roles = Reflect.getMetadata(ROLES_KEY, EmployeeDeskController);
    expect(roles).toEqual([UserRole.ADMIN, UserRole.USER]);
  });
});

describe("EmployeeGrantRequestController", () => {
  it("列表/角标/审批/拒绝全部转发", async () => {
    const requests = makeRequests();
    const controller = new EmployeeGrantRequestController(requests as any);

    await controller.list({
      status: "pending",
      page: 1,
      pageSize: 20,
    } as any);
    expect(requests.listAdmin).toHaveBeenCalledWith({
      status: "pending",
      page: 1,
      pageSize: 20,
    });

    await controller.summary();
    expect(requests.summary).toHaveBeenCalled();

    await controller.approve("req-1", { note: "同意" } as any, ADMIN);
    expect(requests.approve).toHaveBeenCalledWith(
      "req-1",
      { note: "同意" },
      ADMIN,
    );

    await controller.reject("req-1", { note: "不批" } as any, ADMIN);
    expect(requests.reject).toHaveBeenCalledWith(
      "req-1",
      { note: "不批" },
      ADMIN,
    );
  });

  it("四个管理端点均声明 ADMIN 角色", () => {
    for (const method of ["list", "summary", "approve", "reject"] as const) {
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        EmployeeGrantRequestController.prototype[method],
      );
      expect(roles).toEqual([UserRole.ADMIN]);
    }
  });
});
