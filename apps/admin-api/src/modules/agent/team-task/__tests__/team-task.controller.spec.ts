/**
 * Wave 19（w19-team-task）· AgentTeamTaskController 路由/守卫元数据快照。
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
import { UserRole } from "../../../users/entities/user.entity";
import { AgentTeamTaskController } from "../team-task.controller";

describe("AgentTeamTaskController · 路由与鉴权元数据", () => {
  it("class 级路径 agent/team-tasks；JwtAuthGuard + RolesGuard；Roles(ADMIN, USER)", () => {
    expect(Reflect.getMetadata(PATH_METADATA, AgentTeamTaskController)).toBe(
      "agent/team-tasks",
    );
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AgentTeamTaskController),
    ).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, AgentTeamTaskController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
  });

  it("暴露 POST /、GET /、POST /:id/claim|complete|release|reopen（+ GET /:id）", () => {
    const proto = AgentTeamTaskController.prototype;
    const routes: Array<[unknown, string, RequestMethod]> = [
      [proto.create, "/", RequestMethod.POST],
      [proto.list, "/", RequestMethod.GET],
      [proto.get, ":id", RequestMethod.GET],
      [proto.claim, ":id/claim", RequestMethod.POST],
      [proto.complete, ":id/complete", RequestMethod.POST],
      [proto.release, ":id/release", RequestMethod.POST],
      [proto.reopen, ":id/reopen", RequestMethod.POST],
    ];
    for (const [handler, path, method] of routes) {
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
    }
  });
});
