import { GUARDS_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { randomUUID } from "node:crypto";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { ParseUuidShapePipe } from "../../../common/pipes/parse-uuid-shape.pipe";
import { UserRole } from "../../users/entities/user.entity";
import { UserNotificationController } from "../user-notification.controller";

const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

function makeService() {
  return {
    list: jest.fn(async () => ({
      data: [],
      total: 0,
      page: 1,
      pageSize: 20,
    })),
    unreadCount: jest.fn(async () => ({ count: 0 })),
    markRead: jest.fn(async () => ({
      id: "note-1",
      kind: "employee.grant.request.approved",
      payload: {},
      readAt: new Date(),
      createdAt: new Date(),
    })),
    markAllRead: jest.fn(async () => ({ updated: 0 })),
  };
}

describe("UserNotificationController (R359)", () => {
  it("四条路由只按 JWT 当前用户转发，不接受外部 userId", async () => {
    const service = makeService();
    const controller = new UserNotificationController(service as any);

    await controller.list({ page: 2, pageSize: 50 } as any, ALICE);
    expect(service.list).toHaveBeenCalledWith(ALICE.id, {
      page: 2,
      pageSize: 50,
    });

    await controller.unreadCount(ALICE);
    expect(service.unreadCount).toHaveBeenCalledWith(ALICE.id);

    await controller.readAll(ALICE);
    expect(service.markAllRead).toHaveBeenCalledWith(ALICE.id);

    const id = randomUUID();
    await controller.markRead(id, ALICE);
    expect(service.markRead).toHaveBeenCalledWith(ALICE.id, id);
  });

  it("类级 @UseGuards(JwtAuthGuard) 存在 → 未登录 401（无登录路径不可达）", () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      UserNotificationController,
    ) as unknown[];
    expect(guards).toBeDefined();
    expect(guards).toContain(JwtAuthGuard);
    expect(Reflect.getMetadata(PATH_METADATA, UserNotificationController)).toBe(
      "user-notifications",
    );
  });

  it("非法 id 走 ParseUuidShapePipe → 400 INVALID_VALUE_FORMAT", async () => {
    const pipe = new ParseUuidShapePipe();
    await expect(
      pipe.transform("not-a-uuid", { type: "param" } as any),
    ).rejects.toMatchObject({
      errorCode: "INVALID_VALUE_FORMAT",
    });
    const id = randomUUID();
    await expect(pipe.transform(id, { type: "param" } as any)).resolves.toBe(
      id,
    );
  });
});
