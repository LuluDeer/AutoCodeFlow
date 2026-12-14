import { INestApplication, RequestMethod } from "@nestjs/common";
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeService } from "../employee.service";
import { EmployeeVersionService } from "../employee-version.service";
import { EmployeeUsageService } from "../employee-usage.service";
import { EmployeeTriggerVisibilityService } from "../employee-trigger-visibility.service";
import { EmployeeTriggerControlService } from "../employee-trigger-control.service";
import { EmployeeController } from "../employee.controller";

/**
 * R351 + R352 切片 A：EmployeeController 路由元数据与转发。
 *
 * 仅验证装饰器事实（Nest 运行时守卫真正读取的元数据）与控制器转发；
 * 403/404 的真 HTTP 行为由切片 C 真 PG e2e 覆盖。
 */

const roleOf = (handler: (...args: any[]) => unknown) =>
  Reflect.getMetadata(ROLES_KEY, handler);
const pathOf = (handler: (...args: any[]) => unknown) =>
  Reflect.getMetadata(PATH_METADATA, handler);
const methodOf = (handler: (...args: any[]) => unknown) =>
  Reflect.getMetadata(METHOD_METADATA, handler);
const httpCodeOf = (handler: (...args: any[]) => unknown) =>
  Reflect.getMetadata(HTTP_CODE_METADATA, handler);

function makeController() {
  const employeeService: any = {};
  const versionService: any = {};
  const usageService: any = {};
  const triggerVisibilityService: any = {
    listTriggers: jest.fn(async () => [{ id: "trg-1" }]),
    listRuns: jest.fn(async () => ({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    })),
  };
  const triggerControlService: any = {
    disable: jest.fn(async () => ({ id: "trg-1", enabled: false })),
    enable: jest.fn(async () => ({ id: "trg-1", enabled: true })),
    runNow: jest.fn(async () => ({ status: "ran", sessionId: "ses-1" })),
  };
  const controller = new EmployeeController(
    employeeService,
    versionService,
    usageService,
    triggerVisibilityService,
    triggerControlService,
  );
  return { controller, triggerVisibilityService, triggerControlService };
}

const adminUser = { id: 7, username: "admin" } as any;

describe("EmployeeController（R351 · 定时运行可见性路由元数据）", () => {
  it("GET /employees/:id/triggers 是 ADMIN-only", () => {
    expect(pathOf(EmployeeController.prototype.getTriggers)).toBe(
      ":id/triggers",
    );
    expect(methodOf(EmployeeController.prototype.getTriggers)).toBe(
      RequestMethod.GET,
    );
    expect(roleOf(EmployeeController.prototype.getTriggers)).toEqual([
      UserRole.ADMIN,
    ]);
  });

  it("GET /employees/:id/runs 是 ADMIN-only", () => {
    expect(pathOf(EmployeeController.prototype.getRuns)).toBe(":id/runs");
    expect(methodOf(EmployeeController.prototype.getRuns)).toBe(
      RequestMethod.GET,
    );
    expect(roleOf(EmployeeController.prototype.getRuns)).toEqual([
      UserRole.ADMIN,
    ]);
  });

  it("控制器把 triggers / runs 请求转发给 EmployeeTriggerVisibilityService", async () => {
    const { controller, triggerVisibilityService } = makeController();

    await expect(
      controller.getTriggers("emp-1", { includeDisabled: false }),
    ).resolves.toEqual([{ id: "trg-1" }]);
    expect(triggerVisibilityService.listTriggers).toHaveBeenCalledWith(
      "emp-1",
      {
        includeDisabled: false,
      },
    );

    await expect(
      controller.getTriggers("emp-1", { includeDisabled: true }),
    ).resolves.toEqual([{ id: "trg-1" }]);
    expect(triggerVisibilityService.listTriggers).toHaveBeenLastCalledWith(
      "emp-1",
      { includeDisabled: true },
    );

    await expect(
      controller.getRuns("emp-1", { page: 2, pageSize: 10 }),
    ).resolves.toEqual({ data: [], total: 0, page: 1, pageSize: 20 });
    expect(triggerVisibilityService.listRuns).toHaveBeenCalledWith("emp-1", {
      page: 2,
      pageSize: 10,
    });
  });
});

describe("EmployeeController（R352 · 停用/启用/立即运行路由元数据）", () => {
  it("POST /employees/:id/triggers/:triggerId/disable 是 ADMIN-only + 200", () => {
    const handler = EmployeeController.prototype.disableTrigger;
    expect(pathOf(handler)).toBe(":id/triggers/:triggerId/disable");
    expect(methodOf(handler)).toBe(RequestMethod.POST);
    expect(roleOf(handler)).toEqual([UserRole.ADMIN]);
    expect(httpCodeOf(handler)).toBe(200);
  });

  it("POST /employees/:id/triggers/:triggerId/enable 是 ADMIN-only + 200", () => {
    const handler = EmployeeController.prototype.enableTrigger;
    expect(pathOf(handler)).toBe(":id/triggers/:triggerId/enable");
    expect(methodOf(handler)).toBe(RequestMethod.POST);
    expect(roleOf(handler)).toEqual([UserRole.ADMIN]);
    expect(httpCodeOf(handler)).toBe(200);
  });

  it("POST /employees/:id/triggers/:triggerId/run-now 是 ADMIN-only + 默认 201", () => {
    const handler = EmployeeController.prototype.runTriggerNow;
    expect(pathOf(handler)).toBe(":id/triggers/:triggerId/run-now");
    expect(methodOf(handler)).toBe(RequestMethod.POST);
    expect(roleOf(handler)).toEqual([UserRole.ADMIN]);
    // 没有 @HttpCode ⇒ Nest POST 默认 201（契约 §2.1 A-3）。
    expect(httpCodeOf(handler)).toBeUndefined();
  });

  it("控制器把三个动作转发给 EmployeeTriggerControlService，并透传当前 ADMIN", async () => {
    const { controller, triggerControlService } = makeController();

    await expect(
      controller.disableTrigger("emp-1", "trg-1", adminUser),
    ).resolves.toEqual({ id: "trg-1", enabled: false });
    expect(triggerControlService.disable).toHaveBeenCalledWith(
      "emp-1",
      "trg-1",
      adminUser,
    );

    await expect(
      controller.enableTrigger("emp-1", "trg-1", adminUser),
    ).resolves.toEqual({ id: "trg-1", enabled: true });
    expect(triggerControlService.enable).toHaveBeenCalledWith(
      "emp-1",
      "trg-1",
      adminUser,
    );

    await expect(
      controller.runTriggerNow("emp-1", "trg-1", adminUser),
    ).resolves.toEqual({ status: "ran", sessionId: "ses-1" });
    expect(triggerControlService.runNow).toHaveBeenCalledWith(
      "emp-1",
      "trg-1",
      adminUser,
    );
  });
});

describe("EmployeeController（P3-A · 组织树 / 直接下级）", () => {
  const validId = "11111111-1111-4111-8111-111111111111";
  const employeeService = {
    getOrgTree: jest.fn(),
    listReports: jest.fn(),
  };
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [EmployeeController],
      providers: [
        { provide: EmployeeService, useValue: employeeService },
        { provide: EmployeeVersionService, useValue: {} },
        { provide: EmployeeUsageService, useValue: {} },
        { provide: EmployeeTriggerVisibilityService, useValue: {} },
        { provide: EmployeeTriggerControlService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("GET /employees/org-tree 可达并返回 {nodes, roots}", async () => {
    employeeService.getOrgTree.mockResolvedValueOnce({
      nodes: [
        {
          id: "e1",
          name: "Boss",
          title: null,
          grade: "L2",
          status: "published",
          managerId: null,
          directReportCount: 0,
        },
      ],
      roots: ["e1"],
    });

    const res = await request(app.getHttpServer())
      .get("/employees/org-tree")
      .expect(200);

    expect(res.body).toMatchObject({
      roots: ["e1"],
      nodes: [expect.objectContaining({ id: "e1", directReportCount: 0 })],
    });
  });

  it("GET /employees/:id/reports 可达并映射员工 DTO", async () => {
    employeeService.listReports.mockResolvedValueOnce([
      {
        id: "e2",
        projectId: null,
        name: "执行小美",
        title: null,
        avatar: null,
        managerId: validId,
        grade: "L1",
        currentVersionId: null,
        status: "draft",
        createdBy: null,
        publishedBy: null,
        publishedAt: null,
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
        updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ]);

    const res = await request(app.getHttpServer())
      .get(`/employees/${validId}/reports`)
      .expect(200);

    expect(res.body).toEqual([
      expect.objectContaining({ id: "e2", managerId: validId, grade: "L1" }),
    ]);
    expect(employeeService.listReports).toHaveBeenCalledWith(validId);
  });

  it("GET /employees/:id/reports：员工不存在 → 404 EMPLOYEE_NOT_FOUND", async () => {
    employeeService.listReports.mockRejectedValueOnce(
      new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId: validId }),
    );

    const res = await request(app.getHttpServer())
      .get(`/employees/${validId}/reports`)
      .expect(404);

    expect(res.body).toMatchObject({
      errorCode: "EMPLOYEE_NOT_FOUND",
      params: { employeeId: validId },
    });
  });

  it("路由元数据：org-tree 与 :id/reports 都是 GET（JWT 类级守卫，无额外角色限制）", () => {
    expect(pathOf(EmployeeController.prototype.getOrgTree)).toBe("org-tree");
    expect(methodOf(EmployeeController.prototype.getOrgTree)).toBe(
      RequestMethod.GET,
    );
    expect(roleOf(EmployeeController.prototype.getOrgTree)).toBeUndefined();

    expect(pathOf(EmployeeController.prototype.listReports)).toBe(
      ":id/reports",
    );
    expect(methodOf(EmployeeController.prototype.listReports)).toBe(
      RequestMethod.GET,
    );
    expect(roleOf(EmployeeController.prototype.listReports)).toBeUndefined();
  });
});
