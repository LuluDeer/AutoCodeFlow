import "reflect-metadata";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { EmployeeDeliverablesController } from "../employee-deliverables.controller";

const EMP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const alice = { id: 1, username: "alice", role: UserRole.USER } as AuthUser;

describe("EmployeeDeliverablesController · 路由与鉴权元数据", () => {
  it("class 级路径 employees；Roles(ADMIN, USER)（全局 JwtAuthGuard/RolesGuard 随后强制）", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, EmployeeDeliverablesController),
    ).toBe("employees");
    expect(
      Reflect.getMetadata(ROLES_KEY, EmployeeDeliverablesController),
    ).toEqual([UserRole.ADMIN, UserRole.USER]);
  });

  it("暴露 GET :id/deliverables", () => {
    const handler = EmployeeDeliverablesController.prototype.list;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(
      ":id/deliverables",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.GET,
    );
  });

  it("把 id / query 三参 / 当前用户原样透传给 service", async () => {
    const view = { data: [], total: 0, limit: 20, offset: 0, days: 30 };
    const service = {
      listForEmployee: jest.fn().mockResolvedValue(view),
    };
    const controller = new EmployeeDeliverablesController(service as never);
    const query = { days: 7, limit: 10, offset: 5 } as never;

    await expect(controller.list(EMP, query, alice)).resolves.toEqual(view);
    expect(service.listForEmployee).toHaveBeenCalledWith(
      EMP,
      { days: 7, limit: 10, offset: 5 },
      alice,
    );
  });
});
