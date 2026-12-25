/**
 * W19 Token Meter Controller 单测：路由/角色元数据 + 委托 service。
 */
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentTokenMeterController } from "../token-meter.controller";
import type { AgentTokenMeterService } from "../token-meter.service";

describe("AgentTokenMeterController.getContextPressure", () => {
  const handler = AgentTokenMeterController.prototype.getContextPressure;

  it("注册 GET /agent/sessions/:id/context-pressure，方法级放行 ADMIN/USER", () => {
    expect(Reflect.getMetadata(PATH_METADATA, AgentTokenMeterController)).toBe(
      "agent/sessions",
    );
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(
      ":id/context-pressure",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(ROLES_KEY, AgentTokenMeterController)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
  });

  it("委托 tokenMeter.getContextPressure(id, user)", async () => {
    const view = {
      pressureTokens: 1,
      projectedTokens: 2,
      contextWindow: 3,
      usedRatio: 0.5,
    };
    const getContextPressure = jest.fn().mockResolvedValue(view);
    const controller = new AgentTokenMeterController({
      getContextPressure,
    } as unknown as AgentTokenMeterService);
    const user = { id: 1, username: "alice", role: UserRole.USER } as AuthUser;

    await expect(controller.getContextPressure("s-1", user)).resolves.toBe(
      view,
    );
    expect(getContextPressure).toHaveBeenCalledWith("s-1", user);
  });
});
