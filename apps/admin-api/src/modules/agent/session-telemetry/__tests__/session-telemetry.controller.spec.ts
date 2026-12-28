import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { SessionTelemetryController } from "../session-telemetry.controller";

const alice: AuthUser = {
  id: 1,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

describe("SessionTelemetryController · 角色门", () => {
  it("类级 @Roles 放行管理员与普通用户，PUT sharing 仅管理员", () => {
    expect(Reflect.getMetadata(ROLES_KEY, SessionTelemetryController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        SessionTelemetryController.prototype.setSharing,
      ),
    ).toEqual([UserRole.ADMIN]);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        SessionTelemetryController.prototype.record,
      ),
    ).toBeUndefined();
  });

  it("record 把会话编号、输入与当前用户透传给 service", async () => {
    const record = jest.fn(async () => ({
      accepted: true,
      id: "evt-1",
      reason: null,
    }));
    const controller = new SessionTelemetryController({
      record,
    } as never);
    const result = await controller.record(
      {
        sessionId: "11111111-1111-4111-8111-111111111111",
        kind: "feedback.rating",
        payload: { rating: 5 },
      },
      alice,
    );
    expect(result.accepted).toBe(true);
    expect(record).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      {
        kind: "feedback.rating",
        payload: { rating: 5 },
        occurredAt: undefined,
      },
      alice,
    );
  });
});
