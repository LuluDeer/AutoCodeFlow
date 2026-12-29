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
import { EmployeeDeliveryController } from "../employee-delivery.controller";

/**
 * Wave 63 · 交付回推控制器元数据断言：类级守卫/角色、`employee-deliveries` 前缀、
 * 三条合同路由（GET /、POST /、POST /:id/notice/replay）与方法级 @Roles
 * （满足 route-authz-matrix / write-guard-coverage）。
 */
describe("EmployeeDeliveryController metadata", () => {
  const proto = EmployeeDeliveryController.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const methodNames = Object.getOwnPropertyNames(proto).filter(
    (name) => name !== "constructor" && name !== "requireHuman",
  );

  it("is guarded by JwtAuthGuard with class-level ADMIN/USER roles", () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      EmployeeDeliveryController,
    ) as Array<{ name?: string }> | undefined;
    expect(Array.isArray(guards)).toBe(true);
    expect(
      guards?.some((g) => g === JwtAuthGuard || g?.name === "JwtAuthGuard"),
    ).toBe(true);
    const roles = Reflect.getMetadata(ROLES_KEY, EmployeeDeliveryController) as
      UserRole[] | undefined;
    expect(roles).toEqual(
      expect.arrayContaining([UserRole.ADMIN, UserRole.USER]),
    );
  });

  it("declares the employee-deliveries controller prefix", () => {
    expect(Reflect.getMetadata(PATH_METADATA, EmployeeDeliveryController)).toBe(
      "employee-deliveries",
    );
  });

  it("exposes the three contract routes with method-level roles", () => {
    const routes: Array<{ method: number; path: string }> = [];
    for (const name of methodNames) {
      const fn = proto[name];
      if (typeof fn !== "function") continue;
      const method = Reflect.getMetadata(METHOD_METADATA, fn) as
        RequestMethod | undefined;
      if (method === undefined) continue;
      const path = Reflect.getMetadata(PATH_METADATA, fn) as string | undefined;
      routes.push({ method, path: path ?? "" });
      const roles = Reflect.getMetadata(ROLES_KEY, fn) as
        UserRole[] | undefined;
      expect(Array.isArray(roles) && roles.length > 0).toBe(true);
    }
    const normalized = routes
      .map((r) => `${RequestMethod[r.method]} /${r.path === "/" ? "" : r.path}`)
      .sort();
    expect(normalized).toEqual(
      ["GET /", "POST /", "POST /:id/notice/replay"].sort(),
    );
  });

  it("declares static routes before any parameter route", () => {
    let seenParameterRoute = false;
    for (const name of methodNames) {
      const fn = proto[name];
      if (typeof fn !== "function") continue;
      const path = Reflect.getMetadata(PATH_METADATA, fn) as string | undefined;
      if (path === undefined) continue;
      const isParameterRoute = path.includes(":");
      if (isParameterRoute) {
        seenParameterRoute = true;
      } else {
        expect(seenParameterRoute).toBe(false);
      }
    }
  });
});
