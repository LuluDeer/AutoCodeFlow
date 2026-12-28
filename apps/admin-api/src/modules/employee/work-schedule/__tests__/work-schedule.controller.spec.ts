/**
 * Wave 21（w21-work-schedule）· Controller 路由与守卫元数据快照。
 */
import "reflect-metadata";
import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { EmployeeWorkScheduleController } from "../work-schedule.controller";

describe("EmployeeWorkScheduleController · 路由与鉴权元数据", () => {
  it("class 级路径 employees/:id/work-schedule；JwtAuthGuard + RolesGuard；Roles(ADMIN, USER)", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, EmployeeWorkScheduleController),
    ).toBe("employees/:id/work-schedule");
    expect(
      Reflect.getMetadata(GUARDS_METADATA, EmployeeWorkScheduleController),
    ).toEqual([JwtAuthGuard, RolesGuard]);
    expect(
      Reflect.getMetadata(ROLES_KEY, EmployeeWorkScheduleController),
    ).toEqual([UserRole.ADMIN, UserRole.USER]);
  });

  it("暴露 GET / 与 PUT /；PUT 的 handler 级 Roles(ADMIN) 覆盖 class 级", () => {
    const proto = EmployeeWorkScheduleController.prototype;
    const routes: Array<[unknown, string, RequestMethod]> = [
      [proto.get, "/", RequestMethod.GET],
      [proto.upsert, "/", RequestMethod.PUT],
    ];
    for (const [handler, path, method] of routes) {
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
    }
    expect(Reflect.getMetadata(ROLES_KEY, proto.upsert)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.get)).toBeUndefined();
  });

  it("GET 转交 getByEmployee；空配置返回 null", async () => {
    const service = {
      getByEmployee: jest.fn().mockResolvedValue(null),
      upsert: jest.fn(),
    };
    const controller = new EmployeeWorkScheduleController(service as never);
    await expect(controller.get("e-1")).resolves.toBeNull();
    expect(service.getByEmployee).toHaveBeenCalledWith("e-1");
  });

  it("PUT 把 dto 与 viewer 转交 service，并映射为响应 DTO", async () => {
    const row = {
      id: "w-1",
      employeeId: "e-1",
      enabled: true,
      startHour: 9,
      endHour: 18,
      timezone: "Asia/Shanghai",
      workDays: [1, 2, 3, 4, 5],
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    };
    const service = {
      getByEmployee: jest.fn(),
      upsert: jest.fn().mockResolvedValue(row),
    };
    const controller = new EmployeeWorkScheduleController(service as never);
    const viewer = { id: 1, username: "admin" } as AuthUser;
    const dto = { startHour: 9, endHour: 18, workDays: [1] };
    const result = await controller.upsert("e-1", dto as never, viewer);
    expect(service.upsert).toHaveBeenCalledWith("e-1", dto, viewer);
    expect(result.employeeId).toBe("e-1");
    expect(result.workDays).toEqual([1, 2, 3, 4, 5]);
  });
});
