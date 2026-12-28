/**
 * Wave 20（w20-session-worktree）· Controller 路由与守卫元数据快照。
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
import { AgentSessionWorktreeController } from "../session-worktree.controller";

describe("AgentSessionWorktreeController · 路由与鉴权元数据", () => {
  it("class 级路径 agent/session-worktrees；JwtAuthGuard + RolesGuard；Roles(ADMIN, USER)", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, AgentSessionWorktreeController),
    ).toBe("agent/session-worktrees");
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AgentSessionWorktreeController),
    ).toEqual([JwtAuthGuard, RolesGuard]);
    expect(
      Reflect.getMetadata(ROLES_KEY, AgentSessionWorktreeController),
    ).toEqual([UserRole.ADMIN, UserRole.USER]);
  });

  it("暴露 POST /、GET /、DELETE /:id", () => {
    const proto = AgentSessionWorktreeController.prototype;
    const routes: Array<[unknown, string, RequestMethod]> = [
      [proto.create, "/", RequestMethod.POST],
      [proto.list, "/", RequestMethod.GET],
      [proto.remove, ":id", RequestMethod.DELETE],
    ];
    for (const [handler, path, method] of routes) {
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
    }
  });

  it("create/list/remove 把 viewer 与参数转交 service", async () => {
    const service = {
      create: jest.fn().mockResolvedValue({ id: "w1" }),
      list: jest.fn().mockResolvedValue([]),
      remove: jest.fn().mockResolvedValue({ id: "w1", state: "removed" }),
    };
    const controller = new AgentSessionWorktreeController(service as never);
    const viewer = { id: 1 } as AuthUser;
    const dto = { sessionId: "s1", repoPath: "/repo" };

    await controller.create(dto as never, viewer);
    expect(service.create).toHaveBeenCalledWith("s1", dto, viewer);

    await controller.list({ sessionId: "s1" } as never, viewer);
    expect(service.list).toHaveBeenCalledWith("s1", viewer);

    await controller.remove("w1", viewer);
    expect(service.remove).toHaveBeenCalledWith("w1", viewer);
  });
});
