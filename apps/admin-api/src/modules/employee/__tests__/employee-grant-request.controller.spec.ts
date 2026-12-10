import { randomUUID } from "node:crypto";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { PATH_METADATA } from "@nestjs/common/constants";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeDeskController } from "../employee-desk.controller";
import { EmployeeGrantRequestController } from "../employee-grant-request.controller";
import {
  EmployeeGrantRequestBatchDecisionDto,
  EmployeeGrantRequestCancelDto,
} from "../dto/employee-grant-request.dto";

/**
 * R347/R350 切片 A：员工授权申请 controller 单测。
 *
 * 覆盖：目录/申请路由转发、管理员队列/角标/审批/拒绝/批量审批转发、角色元数据
 * （员工工位 ADMIN+USER；`/employee-grant-requests` 各端点 ADMIN），以及批量 DTO
 * 的 1..50 / 重复 / 非法 uuid 校验。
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
    cancel: jest.fn(async () => ({
      id: "req-1",
      status: "cancelled",
      decidedAt: new Date(),
    })),
    approveMany: jest.fn(async (ids: string[]) => ({
      requested: ids.length,
      succeeded: [],
      failed: [],
    })),
    rejectMany: jest.fn(async (ids: string[]) => ({
      requested: ids.length,
      succeeded: [],
      failed: [],
    })),
  };
}

describe("EmployeeDeskController (R347 additions)", () => {
  it("目录路由转发 user + 分页参数 + q", async () => {
    const desk = makeDesk();
    const controller = new EmployeeDeskController(
      desk as any,
      makeRequests() as any,
    );
    await controller.listDirectory(
      { page: 2, pageSize: 10, q: "研发" } as any,
      ADMIN,
    );
    expect(desk.listDirectory).toHaveBeenCalledWith(ADMIN, {
      page: 2,
      pageSize: 10,
      q: "研发",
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

  it("撤销路由转发 requestId/body/user，路径为 access-requests/:requestId/cancel，回执原样返回", async () => {
    const requests = makeRequests();
    const controller = new EmployeeDeskController(
      makeDesk() as any,
      requests as any,
    );
    const expected = {
      id: "req-1",
      status: "cancelled",
      decidedAt: new Date(),
    };
    requests.cancel.mockResolvedValue(expected);
    await expect(
      controller.cancelAccessRequest(
        "req-1",
        { reason: "选错了" } as any,
        ADMIN,
      ),
    ).resolves.toBe(expected);
    expect(requests.cancel).toHaveBeenCalledWith(
      "req-1",
      { reason: "选错了" },
      ADMIN,
    );
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeDeskController.prototype.cancelAccessRequest,
      ),
    ).toBe("access-requests/:requestId/cancel");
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

    await controller.list({
      status: "cancelled",
      page: 1,
      pageSize: 20,
    } as any);
    expect(requests.listAdmin).toHaveBeenCalledWith({
      status: "cancelled",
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

    await controller.batchApprove(
      { ids: ["req-1", "req-2"], note: "批量同意" } as any,
      ADMIN,
    );
    expect(requests.approveMany).toHaveBeenCalledWith(
      ["req-1", "req-2"],
      { ids: ["req-1", "req-2"], note: "批量同意" },
      ADMIN,
    );

    await controller.batchReject(
      { ids: ["req-3"], note: "批量拒绝" } as any,
      ADMIN,
    );
    expect(requests.rejectMany).toHaveBeenCalledWith(
      ["req-3"],
      { ids: ["req-3"], note: "批量拒绝" },
      ADMIN,
    );
  });

  it("六个管理端点均声明 ADMIN 角色", () => {
    for (const method of [
      "list",
      "summary",
      "approve",
      "reject",
      "batchApprove",
      "batchReject",
    ] as const) {
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        EmployeeGrantRequestController.prototype[method],
      );
      expect(roles).toEqual([UserRole.ADMIN]);
    }
  });
});

describe("EmployeeGrantRequestBatchDecisionDto", () => {
  async function errorsOf(input: unknown) {
    return validate(
      plainToInstance(EmployeeGrantRequestBatchDecisionDto, input),
      { whitelist: true },
    );
  }

  it("接受 1 条与 50 条合法 uuid", async () => {
    await expect(errorsOf({ ids: [randomUUID()] })).resolves.toHaveLength(0);
    await expect(
      errorsOf({ ids: Array.from({ length: 50 }, () => randomUUID()) }),
    ).resolves.toHaveLength(0);
  });

  it("空数组与 51 条均拒绝", async () => {
    const empty = await errorsOf({ ids: [] });
    expect(empty.some((e) => e.property === "ids")).toBe(true);

    const tooMany = await errorsOf({
      ids: Array.from({ length: 51 }, () => randomUUID()),
    });
    expect(tooMany.some((e) => e.property === "ids")).toBe(true);
  });

  it("重复 id 拒绝", async () => {
    const id = randomUUID();
    const errors = await errorsOf({ ids: [id, id] });
    expect(errors.some((e) => e.property === "ids")).toBe(true);
  });

  it("非法 uuid 拒绝", async () => {
    const errors = await errorsOf({ ids: ["not-a-uuid"] });
    expect(errors.some((e) => e.property === "ids")).toBe(true);
  });

  it("note 超过 500 字拒绝", async () => {
    const errors = await errorsOf({
      ids: [randomUUID()],
      note: "x".repeat(501),
    });
    expect(errors.some((e) => e.property === "note")).toBe(true);
  });
});

describe("EmployeeGrantRequestCancelDto (R354)", () => {
  async function errorsOf(input: unknown) {
    return validate(plainToInstance(EmployeeGrantRequestCancelDto, input), {
      whitelist: true,
    });
  }

  it("reason 缺省与 200 字通过，201 字拒绝", async () => {
    await expect(errorsOf({})).resolves.toHaveLength(0);
    await expect(errorsOf({ reason: "x".repeat(200) })).resolves.toHaveLength(
      0,
    );
    const tooLong = await errorsOf({ reason: "x".repeat(201) });
    expect(tooLong.some((e) => e.property === "reason")).toBe(true);
  });

  it("reason 非字符串拒绝", async () => {
    const errors = await errorsOf({ reason: 123 });
    expect(errors.some((e) => e.property === "reason")).toBe(true);
  });
});
