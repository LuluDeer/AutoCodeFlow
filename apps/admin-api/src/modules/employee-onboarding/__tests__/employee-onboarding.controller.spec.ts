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
import { EmployeeOnboardingController } from "../employee-onboarding.controller";

describe("EmployeeOnboardingController metadata", () => {
  const proto = EmployeeOnboardingController.prototype as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const methodNames = Object.getOwnPropertyNames(proto).filter(
    (name) => name !== "constructor",
  );

  it("is guarded by JwtAuthGuard with class-level ADMIN/USER roles", () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      EmployeeOnboardingController,
    ) as Array<{ name?: string }> | undefined;
    expect(Array.isArray(guards)).toBe(true);
    expect(
      guards?.some((g) => g === JwtAuthGuard || g?.name === "JwtAuthGuard"),
    ).toBe(true);
    const roles = Reflect.getMetadata(
      ROLES_KEY,
      EmployeeOnboardingController,
    ) as UserRole[] | undefined;
    expect(roles).toEqual(
      expect.arrayContaining([UserRole.ADMIN, UserRole.USER]),
    );
  });

  it("declares the employee-onboarding controller prefix", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, EmployeeOnboardingController),
    ).toBe("employee-onboarding");
  });

  it("exposes the two contract routes with method-level roles", () => {
    const routes: string[] = [];
    for (const name of methodNames) {
      const fn = proto[name];
      if (typeof fn !== "function") continue;
      const method = Reflect.getMetadata(METHOD_METADATA, fn) as
        RequestMethod | undefined;
      const path = Reflect.getMetadata(PATH_METADATA, fn) as string | undefined;
      if (method === undefined) continue;
      routes.push(`${RequestMethod[method]} /${path ?? ""}`);
      const roles = Reflect.getMetadata(ROLES_KEY, fn) as
        UserRole[] | undefined;
      expect(Array.isArray(roles) && roles.length > 0).toBe(true);
    }
    expect(routes.sort()).toEqual(
      ["POST /draft", "POST /draft/:draftId/apply"].sort(),
    );
  });
});
