import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../../users/entities/user.entity";
import { EmployeeBudgetController } from "../employee-budget.controller";

/**
 * P3-C 预算分配 HTTP 面鉴权 + 路由表（任务书 §3）。
 *
 * 类级 JwtAuthGuard + @Roles(ADMIN)，不挂 @WriteGuard；六条路由的 path / method
 * 与 controller → service 的参数透传逐条钉死。
 */
describe("EmployeeBudgetController（P3-C §3 HTTP 面）", () => {
  const allocation = {
    id: "00000000-0000-4000-8000-000000000001",
    scope: "employee" as const,
    scopeId: "00000000-0000-4000-8000-0000000000aa",
    parentId: null,
    periodStart: "2026-12-01T00:00:00.000Z",
    periodEnd: "2027-01-01T00:00:00.000Z",
    amountRu: 10000,
    reserved: 0,
    settled: 0,
    availableRu: 10000,
    createdAt: "2026-12-14T00:00:00.000Z",
    updatedAt: "2026-12-14T00:00:00.000Z",
  };

  function makeController() {
    const service = {
      createAllocation: jest.fn(async () => allocation),
      list: jest.fn(async () => ({
        data: [allocation],
        total: 1,
        page: 1,
        pageSize: 20,
      })),
      getAllocation: jest.fn(async () => allocation),
      reserve: jest.fn(async () => allocation),
      settle: jest.fn(async () => allocation),
      release: jest.fn(async () => allocation),
    };
    const controller = new EmployeeBudgetController(service as never);
    return { controller, service };
  }

  it("类级 JwtAuthGuard + @Roles(ADMIN)，不挂 @WriteGuard", () => {
    expect(Reflect.getMetadata(ROLES_KEY, EmployeeBudgetController)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(
      Reflect.getMetadata(GUARDS_METADATA, EmployeeBudgetController),
    ).toEqual(expect.arrayContaining([JwtAuthGuard]));
    expect(
      Reflect.getMetadata(WRITE_GUARD_KEY, EmployeeBudgetController),
    ).toBeUndefined();
  });

  it("路由表：6 条 employee-budget-allocations 路由（方法 + path）", () => {
    const paths = (handler: object) =>
      String(Reflect.getMetadata(PATH_METADATA, handler) ?? "").replace(
        /^\/+/,
        "",
      );
    const cases: Array<[keyof EmployeeBudgetController, number, string]> = [
      ["create", RequestMethod.POST, ""],
      ["list", RequestMethod.GET, ""],
      ["get", RequestMethod.GET, ":id"],
      ["reserve", RequestMethod.POST, ":id/reserve"],
      ["settle", RequestMethod.POST, ":id/settle"],
      ["release", RequestMethod.POST, ":id/release"],
    ];
    for (const [name, method, path] of cases) {
      const handler = EmployeeBudgetController.prototype[name];
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
      expect(paths(handler)).toBe(path);
    }
    expect(Reflect.getMetadata(PATH_METADATA, EmployeeBudgetController)).toBe(
      "employee-budget-allocations",
    );
  });

  it("create/list/get 透传到 service", async () => {
    const { controller, service } = makeController();
    const dto = {
      scope: "employee" as const,
      scopeId: allocation.scopeId,
      amountRu: 10000,
      periodStart: allocation.periodStart,
      periodEnd: allocation.periodEnd,
    };
    await expect(controller.create(dto)).resolves.toBe(allocation);
    expect(service.createAllocation).toHaveBeenCalledWith(dto);
    await expect(
      controller.list({ page: 1, pageSize: 20 }),
    ).resolves.toMatchObject({ total: 1 });
    await expect(controller.get(allocation.id)).resolves.toBe(allocation);
    expect(service.getAllocation).toHaveBeenCalledWith(allocation.id);
  });

  it("reserve/settle/release：透传 id + amountRu", async () => {
    const { controller, service } = makeController();
    await controller.reserve(allocation.id, { amountRu: 5 });
    await controller.settle(allocation.id, { amountRu: 6 });
    await controller.release(allocation.id, { amountRu: 7 });
    expect(service.reserve).toHaveBeenCalledWith(allocation.id, 5);
    expect(service.settle).toHaveBeenCalledWith(allocation.id, 6);
    expect(service.release).toHaveBeenCalledWith(allocation.id, 7);
  });
});
