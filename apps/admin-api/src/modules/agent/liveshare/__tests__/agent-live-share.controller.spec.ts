/**
 * Wave 21（w21-liveshare）· Controller 路由与鉴权元数据快照。
 */
import "reflect-metadata";
import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";

import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentLiveSharePublicController } from "../agent-live-share-public.controller";
import { AgentLiveShareController } from "../agent-live-share.controller";

describe("AgentLiveShareController · 受保护管理面元数据", () => {
  it("class 级路径 agent/session-shares；JwtAuthGuard + RolesGuard；Roles(ADMIN, USER)", () => {
    expect(Reflect.getMetadata(PATH_METADATA, AgentLiveShareController)).toBe(
      "agent/session-shares",
    );
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AgentLiveShareController),
    ).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, AgentLiveShareController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, AgentLiveShareController),
    ).toBeUndefined();
  });

  it("暴露 POST /、GET /、POST /:id/revoke", () => {
    const proto = AgentLiveShareController.prototype;
    const routes: Array<[unknown, string, RequestMethod]> = [
      [proto.create, "/", RequestMethod.POST],
      [proto.list, "/", RequestMethod.GET],
      [proto.revoke, ":id/revoke", RequestMethod.POST],
    ];
    for (const [handler, path, method] of routes) {
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
    }
  });

  it("create/list/revoke 把 viewer 与参数转交 service", async () => {
    const service = {
      createShare: jest.fn().mockResolvedValue({ id: "s1" }),
      list: jest.fn().mockResolvedValue([]),
      revoke: jest.fn().mockResolvedValue({ id: "s1" }),
    };
    const controller = new AgentLiveShareController(service as never);
    const viewer = { id: 1, username: "alice" } as AuthUser;
    const dto = { sessionId: "s1", ttlHours: 2, messageLimit: 5 };

    await controller.create(dto as never, viewer);
    expect(service.createShare).toHaveBeenCalledWith(
      "s1",
      { ttlHours: 2, messageLimit: 5 },
      viewer,
    );

    await controller.list({ sessionId: "s1" } as never, viewer);
    expect(service.list).toHaveBeenCalledWith("s1", viewer);

    await controller.revoke("s1", viewer);
    expect(service.revoke).toHaveBeenCalledWith("s1", viewer);
  });
});

describe("AgentLiveSharePublicController · @Public 公开读面", () => {
  it("class 级路径 agent/session-share 且 @Public()，无任何守卫", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, AgentLiveSharePublicController),
    ).toBe("agent/session-share");
    expect(
      Reflect.getMetadata(IS_PUBLIC_KEY, AgentLiveSharePublicController),
    ).toBe(true);
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AgentLiveSharePublicController),
    ).toBeUndefined();
  });

  it("GET /:token 把 token 与分页参数转交 readShared", async () => {
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        AgentLiveSharePublicController.prototype.readShared,
      ),
    ).toBe(":token");
    expect(
      Reflect.getMetadata(
        METHOD_METADATA,
        AgentLiveSharePublicController.prototype.readShared,
      ),
    ).toBe(RequestMethod.GET);

    const service = { readShared: jest.fn().mockResolvedValue({ steps: [] }) };
    const controller = new AgentLiveSharePublicController(service as never);
    await controller.readShared("a".repeat(64), { limit: 10, beforeSeq: 3 });
    expect(service.readShared).toHaveBeenCalledWith("a".repeat(64), {
      limit: 10,
      beforeSeq: 3,
    });
  });
});
