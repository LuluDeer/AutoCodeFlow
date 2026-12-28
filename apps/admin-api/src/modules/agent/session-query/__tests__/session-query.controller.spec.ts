/**
 * Wave 20（w20-session-query）· AgentSessionQueryController 路由/守卫元数据快照。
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
import { AgentSessionQueryController } from "../session-query.controller";
import type { AgentSessionQueryService } from "../session-query.service";

const USER: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};

describe("AgentSessionQueryController · 路由与鉴权元数据", () => {
  it("class 级路径 agent/session-query；JwtAuthGuard + RolesGuard；Roles(ADMIN, USER)", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, AgentSessionQueryController),
    ).toBe("agent/session-query");
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AgentSessionQueryController),
    ).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, AgentSessionQueryController)).toEqual(
      [UserRole.ADMIN, UserRole.USER],
    );
  });

  it("暴露 GET search 与 POST sessions/:id/sync", () => {
    const proto = AgentSessionQueryController.prototype;
    const routes: Array<[unknown, string, RequestMethod]> = [
      [proto.search, "search", RequestMethod.GET],
      [proto.sync, "sessions/:id/sync", RequestMethod.POST],
    ];
    for (const [handler, path, method] of routes) {
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
    }
  });

  it("把 viewer 原样透传给 service", async () => {
    const calls: unknown[] = [];
    const service = {
      search: jest.fn(async (...args: unknown[]) => {
        calls.push(args);
        return { items: [], nextCursor: null };
      }),
      syncSession: jest.fn(async (...args: unknown[]) => {
        calls.push(args);
        return { sessionId: "s1", indexed: 0, skipped: 0 };
      }),
    };
    const controller = new AgentSessionQueryController(
      service as unknown as AgentSessionQueryService,
    );
    const dto = { q: "结论" };
    await controller.search(dto, USER);
    await controller.sync("11111111-1111-4111-8111-111111111111", USER);
    expect(service.search).toHaveBeenCalledWith(dto, USER);
    expect(service.syncSession).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      USER,
    );
    expect(calls).toHaveLength(2);
  });
});
