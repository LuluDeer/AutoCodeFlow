import "reflect-metadata";
import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../users/entities/user.entity";
import { GroupChatController } from "../group-chat.controller";

/**
 * Wave 62 群聊控制器元数据断言：类级守卫/角色、14 条路由的形状与顺序、
 * 写端点全部具备 @Roles（满足 route-authz-matrix / write-guard-coverage）。
 */
describe("GroupChatController metadata", () => {
  const proto = GroupChatController.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const methodNames = Object.getOwnPropertyNames(proto).filter(
    (name) => name !== "constructor",
  );

  it("is guarded by JwtAuthGuard with class-level ADMIN/USER roles", () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, GroupChatController) as
      Array<{ name?: string }> | undefined;
    expect(Array.isArray(guards)).toBe(true);
    expect(
      guards?.some((g) => g === JwtAuthGuard || g?.name === "JwtAuthGuard"),
    ).toBe(true);
    const roles = Reflect.getMetadata(ROLES_KEY, GroupChatController) as
      UserRole[] | undefined;
    expect(roles).toEqual(
      expect.arrayContaining([UserRole.ADMIN, UserRole.USER]),
    );
  });

  it("declares the chat-groups controller prefix", () => {
    expect(Reflect.getMetadata(PATH_METADATA, GroupChatController)).toBe(
      "chat-groups",
    );
  });

  it("exposes all 14 contract routes with method-level roles", () => {
    const routes: Array<{ method: number; path: string; name: string }> = [];
    for (const name of methodNames) {
      const fn = proto[name];
      if (typeof fn !== "function") continue;
      const method = Reflect.getMetadata(METHOD_METADATA, fn) as
        RequestMethod | undefined;
      const path = Reflect.getMetadata(PATH_METADATA, fn) as string | undefined;
      if (method === undefined) continue;
      routes.push({ method, path: path ?? "", name });
      const roles = Reflect.getMetadata(ROLES_KEY, fn) as
        UserRole[] | undefined;
      expect(Array.isArray(roles) && roles.length > 0).toBe(true);
    }
    const normalized = routes
      .map((r) => {
        const path = r.path === "/" ? "" : r.path;
        return `${RequestMethod[r.method]} /${path}`;
      })
      .sort();
    expect(normalized).toEqual(
      [
        "GET /",
        "POST /",
        "GET /:id",
        "PATCH /:id",
        "POST /:id/archive",
        "POST /:id/members",
        "PATCH /:id/members/:memberKey",
        "DELETE /:id/members/:memberKey",
        "GET /:id/messages",
        "POST /:id/messages",
        "POST /:id/recipients/preview",
        "GET /:id/read-cursor",
        "POST /:id/read-cursor",
        "POST /:id/messages/:messageId/delegate",
      ].sort(),
    );
  });

  it("declares static GET/POST routes before :id routes", () => {
    const ordered = methodNames
      .map((name) => {
        const fn = proto[name];
        const method = Reflect.getMetadata(METHOD_METADATA, fn) as
          RequestMethod | undefined;
        if (method === undefined) return null;
        const raw = (Reflect.getMetadata(PATH_METADATA, fn) as string) ?? "";
        return { method, path: raw === "/" ? "" : raw };
      })
      .filter((x): x is { method: RequestMethod; path: string } => x !== null);
    const firstParamRoute = ordered.findIndex((r) => r.path.includes(":id"));
    const lastStatic = ordered.reduce(
      (acc, r, i) => (r.path.includes(":id") ? acc : i),
      -1,
    );
    expect(firstParamRoute).toBeGreaterThan(lastStatic);
  });
});
