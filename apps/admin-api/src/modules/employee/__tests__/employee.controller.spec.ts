import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeController } from "../employee.controller";

/**
 * R351 切片 A：EmployeeController 新增两条只读路由的角色元数据。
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
  const controller = new EmployeeController(
    employeeService,
    versionService,
    usageService,
    triggerVisibilityService,
  );
  return { controller, triggerVisibilityService };
}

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

    await expect(controller.getTriggers("emp-1")).resolves.toEqual([
      { id: "trg-1" },
    ]);
    expect(triggerVisibilityService.listTriggers).toHaveBeenCalledWith("emp-1");

    await expect(
      controller.getRuns("emp-1", { page: 2, pageSize: 10 }),
    ).resolves.toEqual({ data: [], total: 0, page: 1, pageSize: 20 });
    expect(triggerVisibilityService.listRuns).toHaveBeenCalledWith("emp-1", {
      page: 2,
      pageSize: 10,
    });
  });
});
