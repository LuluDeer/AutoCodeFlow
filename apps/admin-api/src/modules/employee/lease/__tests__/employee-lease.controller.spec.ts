import { GUARDS_METADATA } from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../../users/entities/user.entity";
import { EmployeeLeaseController } from "../employee-lease.controller";

describe("EmployeeLeaseController（P2-B §4 HTTP 面）", () => {
  const lease = {
    id: "00000000-0000-4000-8000-000000000001",
    resourceKey: "task:t1",
    holderRunId: "session-a",
    mode: "exclusive" as const,
    fencingToken: 7,
    expiresAt: "2026-12-14T00:02:00.000Z",
  };

  function makeController() {
    const service = {
      acquire: jest.fn(async () => lease),
      renew: jest.fn(async () => lease),
      release: jest.fn(async () => undefined),
    };
    const controller = new EmployeeLeaseController(service as never);
    return { controller, service };
  }

  it("类级 JwtAuthGuard + @Roles(ADMIN)，不挂 @WriteGuard（lead 裁决）", () => {
    expect(Reflect.getMetadata(ROLES_KEY, EmployeeLeaseController)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(
      Reflect.getMetadata(GUARDS_METADATA, EmployeeLeaseController),
    ).toEqual(expect.arrayContaining([JwtAuthGuard]));
  });

  it("POST 创建：透传 resourceKey / holderRunId / ttl / mode", async () => {
    const { controller, service } = makeController();
    await expect(
      controller.create({
        resourceKey: "task:t1",
        holderRunId: "session-a",
        ttlSeconds: 120,
        mode: "exclusive",
      }),
    ).resolves.toBe(lease);
    expect(service.acquire).toHaveBeenCalledWith(
      "task:t1",
      "session-a",
      120,
      "exclusive",
    );
  });

  it("POST renew：透传 id / fencingToken / ttl", async () => {
    const { controller, service } = makeController();
    await expect(
      controller.renew(lease.id, { fencingToken: 7, ttlSeconds: 300 }),
    ).resolves.toBe(lease);
    expect(service.renew).toHaveBeenCalledWith(lease.id, 7, 300);
  });

  it("DELETE：header x-fencing-token 透传；缺 header 交 service 400", async () => {
    const { controller, service } = makeController();
    await expect(controller.remove(lease.id, "7")).resolves.toBeUndefined();
    expect(service.release).toHaveBeenLastCalledWith(lease.id, "7");

    await expect(
      controller.remove(lease.id, undefined),
    ).resolves.toBeUndefined();
    expect(service.release).toHaveBeenLastCalledWith(lease.id, "");
  });
});
