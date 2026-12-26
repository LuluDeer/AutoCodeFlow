/**
 * W43-D（X-21）· RunOverviewController 装配单测：路由 / 守卫 / 角色 / 委派。
 */
import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../../users/entities/user.entity";
import { RunOverviewController } from "../run-overview.controller";

const RUN_ID = "44444444-4444-4444-8444-444444444444";

describe("RunOverviewController · 装配", () => {
  it("GET /runs/:runId/overview，JwtAuthGuard + Roles(ADMIN, USER)，委派给 service", async () => {
    const service = { getRunOverview: jest.fn(async () => ({ ok: true })) };
    const controller = new RunOverviewController(service as never);

    const proto = Object.getPrototypeOf(controller);
    const handler = proto.overview;

    const path = Reflect.getMetadata(PATH_METADATA, handler);
    const method = Reflect.getMetadata(METHOD_METADATA, handler);
    expect(path).toBe(":runId/overview");
    expect(method).toBe(RequestMethod.GET);

    const classGuards =
      Reflect.getMetadata(GUARDS_METADATA, RunOverviewController) ?? [];
    expect(classGuards.map((g: { name: string }) => g.name)).toContain(
      JwtAuthGuard.name,
    );
    const roles = Reflect.getMetadata(ROLES_KEY, handler);
    expect(roles).toEqual([UserRole.ADMIN, UserRole.USER]);

    const viewer = { id: 1, username: "alice" };
    const out = await controller.overview(RUN_ID, viewer as never);
    expect(service.getRunOverview).toHaveBeenCalledWith(RUN_ID, viewer);
    expect(out).toEqual({ ok: true });
  });
});
