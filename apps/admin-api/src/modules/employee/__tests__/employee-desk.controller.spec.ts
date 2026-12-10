import { GUARDS_METADATA, PATH_METADATA } from "@nestjs/common/constants";

import { EmployeeDeskController } from "../employee-desk.controller";
import { EmployeeDeskService } from "../employee-desk.service";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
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
    listDirectory: jest.fn(),
    favorite: jest.fn(),
    unfavorite: jest.fn(),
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

  it("类级 JwtAuthGuard（未登录 401 由 guard 产生）", () => {
    expect(
      Reflect.getMetadata(GUARDS_METADATA, EmployeeDeskController),
    ).toContain(JwtAuthGuard);
  });

  it("PUT :employeeId/favorite：透传路径参数与当前用户，回执原样返回", async () => {
    service.favorite.mockResolvedValue({
      employeeId: "emp-1",
      favorite: true,
    });
    await expect(controller.favorite("emp-1", USER as any)).resolves.toEqual({
      employeeId: "emp-1",
      favorite: true,
    });
    expect(service.favorite).toHaveBeenCalledWith("emp-1", USER);
  });

  it("DELETE :employeeId/favorite：透传路径参数与当前用户，回执原样返回", async () => {
    service.unfavorite.mockResolvedValue({
      employeeId: "emp-1",
      favorite: false,
    });
    await expect(controller.unfavorite("emp-1", USER as any)).resolves.toEqual({
      employeeId: "emp-1",
      favorite: false,
    });
    expect(service.unfavorite).toHaveBeenCalledWith("emp-1", USER);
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

  it("POST access-requests/:requestId/cancel：透传 requestId/body/user 并原样返回", async () => {
    const requests = {
      cancel: jest.fn(async () => ({
        id: "req-1",
        status: "cancelled",
        decidedAt: new Date("2026-12-10T00:00:00Z"),
      })),
    };
    const withRequests = new EmployeeDeskController(
      service as unknown as EmployeeDeskService,
      requests as any,
    );
    const expected = {
      id: "req-1",
      status: "cancelled",
      decidedAt: new Date("2026-12-10T00:00:00Z"),
    };
    requests.cancel.mockResolvedValue(expected);
    const body = { reason: "选错了" };
    await expect(
      withRequests.cancelAccessRequest("req-1", body as any, USER),
    ).resolves.toEqual(expected);
    expect(requests.cancel).toHaveBeenCalledWith("req-1", body, USER);
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeDeskController.prototype.cancelAccessRequest,
      ),
    ).toBe("access-requests/:requestId/cancel");
  });

  it("task-board 三条路由注册正确且透传参数（创建 201 / 更新 200）", async () => {
    const taskBoard = {
      list: jest.fn(async () => ({
        data: [],
        total: 0,
        page: 1,
        pageSize: 20,
      })),
      getOne: jest.fn(async () => ({ id: "row-1" })),
      upsert: jest.fn(async () => ({
        created: true,
        row: { id: "row-1", version: 1 },
      })),
    };
    const withBoard = new EmployeeDeskController(
      service as unknown as EmployeeDeskService,
      undefined,
      taskBoard as any,
    );

    await withBoard.listTaskBoard(
      "emp-1",
      { page: 2, pageSize: 10 } as any,
      USER,
    );
    expect(taskBoard.list).toHaveBeenCalledWith("emp-1", USER, {
      page: 2,
      pageSize: 10,
    });

    await withBoard.getTaskBoardEntity("emp-1", "customer", "C-001", USER);
    expect(taskBoard.getOne).toHaveBeenCalledWith(
      "emp-1",
      "customer",
      "C-001",
      USER,
    );

    const res = { status: jest.fn() } as any;
    const body = { state: { a: 1 }, expectedVersion: 1 };
    const created = await withBoard.upsertTaskBoard(
      "emp-1",
      "customer",
      "C-001",
      body as any,
      USER,
      res,
    );
    expect(res.status).toHaveBeenCalledWith(201);
    expect(created).toEqual({ id: "row-1", version: 1 });
    expect(taskBoard.upsert).toHaveBeenCalledWith(
      "emp-1",
      "customer",
      "C-001",
      body,
      USER,
    );

    taskBoard.upsert.mockResolvedValueOnce({
      created: false,
      row: { id: "row-1", version: 2 },
    });
    const res2 = { status: jest.fn() } as any;
    await withBoard.upsertTaskBoard(
      "emp-1",
      "customer",
      "C-001",
      { state: { a: 2 }, expectedVersion: 1 } as any,
      USER,
      res2,
    );
    expect(res2.status).not.toHaveBeenCalled();
  });

  it("task-board 路由路径与 HTTP 动作", () => {
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeDeskController.prototype.listTaskBoard,
      ),
    ).toBe(":employeeId/task-board");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeDeskController.prototype.getTaskBoardEntity,
      ),
    ).toBe(":employeeId/task-board/:entityType/:entityId");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeDeskController.prototype.upsertTaskBoard,
      ),
    ).toBe(":employeeId/task-board/:entityType/:entityId");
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
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeDeskController.prototype.favorite,
      ),
    ).toBe(":employeeId/favorite");
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        EmployeeDeskController.prototype.unfavorite,
      ),
    ).toBe(":employeeId/favorite");
  });
});
