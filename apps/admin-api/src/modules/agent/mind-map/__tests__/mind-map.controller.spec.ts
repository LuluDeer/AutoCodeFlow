/**
 * Wave 20（w20-mind-map）· AgentMindMapController 路由/守卫元数据快照。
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
import { AgentMindMapController } from "../mind-map.controller";
import type { AgentMindMapService } from "../mind-map.service";

describe("AgentMindMapController · 路由与鉴权元数据", () => {
  it("class 级路径 agent/session-mind-map；JwtAuthGuard + RolesGuard；Roles(ADMIN, USER)", () => {
    expect(Reflect.getMetadata(PATH_METADATA, AgentMindMapController)).toBe(
      "agent/session-mind-map",
    );
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AgentMindMapController),
    ).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, AgentMindMapController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
  });

  it("暴露 GET :sessionId 与 POST :sessionId/ops", () => {
    const proto = AgentMindMapController.prototype;
    expect(Reflect.getMetadata(PATH_METADATA, proto.getGraph)).toBe(
      ":sessionId",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, proto.getGraph)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.applyOps)).toBe(
      ":sessionId/ops",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, proto.applyOps)).toBe(
      RequestMethod.POST,
    );
  });

  it("两个 handler 都把 sessionId 与 viewer 传给 service，ops 取 dto.ops", async () => {
    const service = {
      getGraph: jest
        .fn()
        .mockResolvedValue({ goal: null, nodes: [], edges: [] }),
      applyOps: jest
        .fn()
        .mockResolvedValue({ goal: null, nodes: [], edges: [] }),
    } as unknown as AgentMindMapService;
    const controller = new AgentMindMapController(service);
    const viewer = { id: 1, username: "alice" } as AuthUser;
    const ops = [{ op: "set_goal", text: "目标" }];

    await controller.getGraph("sid-1", viewer);
    expect(service.getGraph).toHaveBeenCalledWith("sid-1", viewer);

    await controller.applyOps("sid-1", { ops } as never, viewer);
    expect(service.applyOps).toHaveBeenCalledWith("sid-1", ops, viewer);
  });
});
