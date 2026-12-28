/**
 * Wave 21（w21-workspace-instructions）· Controller 路由与守卫元数据快照。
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
import { WorkspaceInstructionController } from "../workspace-instruction.controller";

describe("WorkspaceInstructionController · 路由与鉴权元数据", () => {
  it("class 级路径 agent/workspace-instructions；JwtAuthGuard + RolesGuard；Roles(ADMIN, USER)", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, WorkspaceInstructionController),
    ).toBe("agent/workspace-instructions");
    expect(
      Reflect.getMetadata(GUARDS_METADATA, WorkspaceInstructionController),
    ).toEqual([JwtAuthGuard, RolesGuard]);
    expect(
      Reflect.getMetadata(ROLES_KEY, WorkspaceInstructionController),
    ).toEqual([UserRole.ADMIN, UserRole.USER]);
  });

  it("暴露 GET /、PUT /、DELETE /:id", () => {
    const proto = WorkspaceInstructionController.prototype;
    const routes: Array<[unknown, string, RequestMethod]> = [
      [proto.list, "/", RequestMethod.GET],
      [proto.upsert, "/", RequestMethod.PUT],
      [proto.remove, ":id", RequestMethod.DELETE],
    ];
    for (const [handler, path, method] of routes) {
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
    }
  });

  it("写方法单独要求 ADMIN，读方法不设方法级角色（走 class 级 ADMIN+USER）", () => {
    const proto = WorkspaceInstructionController.prototype;
    expect(Reflect.getMetadata(ROLES_KEY, proto.upsert)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.remove)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.list)).toBeUndefined();
  });

  it("list/upsert/remove 把参数与 viewer 转交 service", async () => {
    const service = {
      list: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockResolvedValue({ id: "d1" }),
      remove: jest.fn().mockResolvedValue({ id: "d1", removed: true }),
    };
    const controller = new WorkspaceInstructionController(service as never);
    const viewer = { id: 1, username: "admin" } as AuthUser;
    const dto = {
      scopeType: "user" as const,
      scopeId: "alice",
      path: "AGENTS.md",
      content: "规则",
      enabled: true,
    };

    await controller.list({ scopeType: "user", scopeId: "alice" } as never);
    expect(service.list).toHaveBeenCalledWith("user", "alice");

    await controller.upsert(dto, viewer);
    expect(service.upsert).toHaveBeenCalledWith(
      "user",
      "alice",
      "AGENTS.md",
      "规则",
      true,
      viewer,
    );

    await controller.remove("d1", viewer);
    expect(service.remove).toHaveBeenCalledWith("d1", viewer);
  });
});
