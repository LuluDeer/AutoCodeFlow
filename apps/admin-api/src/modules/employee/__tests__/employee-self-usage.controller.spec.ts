import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeSelfUsageController } from "../employee-self-usage.controller";

/**
 * W40-12：控制器装饰器事实 + 转发（分级 4.4：单测 / 内存替身）。
 *
 * 真正要钉的是「**不是** ADMIN-only」：角色元数据必须是 [ADMIN, USER]，因为
 * RolesGuard 读的就是这份元数据；写成 ADMIN-only 时员工本人永远 403。
 */

const handler = EmployeeSelfUsageController.prototype.getSelfUsage;

describe("EmployeeSelfUsageController", () => {
  it("路由是 GET /employees/:id/usage/self", () => {
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(":id/usage/self");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.GET,
    );
  });

  it("角色是 ADMIN + USER（不是 ADMIN-only）", () => {
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
  });

  it("把 id 与当前用户原样转发给 service", async () => {
    const payload = {
      employeeId: "11111111-1111-4111-8111-111111111111",
      unit: "RU",
      rows: [],
      todayFrom: "2026-12-26T00:00:00.000Z",
      monthFrom: "2026-12-01T00:00:00.000Z",
      asOf: "2026-12-26T03:04:05.000Z",
    };
    const selfUsage = { getSelfUsage: jest.fn(async () => payload) };
    const controller = new EmployeeSelfUsageController(selfUsage as any);
    const user = { id: 7, role: UserRole.USER } as any;

    const result = await controller.getSelfUsage(
      "11111111-1111-4111-8111-111111111111",
      user,
    );

    expect(selfUsage.getSelfUsage).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      user,
    );
    expect(result).toBe(payload);
  });
});
