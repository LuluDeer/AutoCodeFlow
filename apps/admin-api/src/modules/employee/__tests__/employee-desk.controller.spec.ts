import { PATH_METADATA } from "@nestjs/common/constants";

import { EmployeeDeskController } from "../employee-desk.controller";
import { EmployeeDeskService } from "../employee-desk.service";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";

/**
 * 员工工位 v1（切片 A）：EmployeeDeskController 单测。
 *
 * 重点：路由前缀 `employee-desk`、三个子路径、类级 `@Roles(ADMIN, USER)`；
 * handler 把参数与当前用户透传给 service，响应不做二次加工。
 */
const USER: AuthUser = {
  id: 1,
  username: "alice",
  email: "alice@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

describe("EmployeeDeskController", () => {
  const service = {
    listDesk: jest.fn(),
    startSession: jest.fn(),
    listHistory: jest.fn(),
  };
  const controller = new EmployeeDeskController(
    service as unknown as EmployeeDeskService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("类路径 employee-desk，类级 Roles(ADMIN, USER)，三个 handler 继承", () => {
    expect(Reflect.getMetadata(PATH_METADATA, EmployeeDeskController)).toBe(
      "employee-desk",
    );
    // Roles 挂在类级（guard 用 getAllAndOverride 合并 handler/class）。
    expect(Reflect.getMetadata(ROLES_KEY, EmployeeDeskController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
  });

  it("GET / 列表：透传 query 与当前用户", async () => {
    service.listDesk.mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      pageSize: 50,
    });
    const query = { page: 2, pageSize: 20 };
    await controller.listDesk(query as any, USER as any);
    expect(service.listDesk).toHaveBeenCalledWith(USER, {
      page: 2,
      pageSize: 20,
    });
  });

  it("POST :employeeId/sessions：透传路径参数、请求体与当前用户", async () => {
    service.startSession.mockResolvedValue({
      sessionId: "s-1",
      threadId: "t-1",
      status: "pending",
      kind: "employee_chat",
      employee: { id: "emp-1", name: "Alpha", version: 3 },
    });
    const body = { prompt: "hi", title: "t" };
    await controller.startSession("emp-1", body as any, USER as any);
    expect(service.startSession).toHaveBeenCalledWith("emp-1", body, USER);
  });

  it("GET :employeeId/sessions 历史：透传路径参数、query 与当前用户", async () => {
    service.listHistory.mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    });
    const query = { page: 1, pageSize: 20 };
    await controller.listHistory("emp-1", query as any, USER as any);
    expect(service.listHistory).toHaveBeenCalledWith("emp-1", USER, {
      page: 1,
      pageSize: 20,
    });
  });

  it("三个子路径注册正确", () => {
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeDeskController.prototype.listDesk,
      ),
    ).toBe("/");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeDeskController.prototype.startSession,
      ),
    ).toBe(":employeeId/sessions");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeDeskController.prototype.listHistory,
      ),
    ).toBe(":employeeId/sessions");
  });
});
