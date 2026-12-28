/**
 * Wave 19（w19-kill-switch）· controller 权限声明 + DTO 校验的轻量单测。
 *
 * 不启 Nest app：只看 @Roles 元数据（写路由仅 ADMIN），以及 class-validator
 * 对 reason 必填的拒绝。路由路径 / HTTP 方法由装饰器元数据断言。
 */
import { PATH_METADATA } from "@nestjs/common/constants";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { KillSwitchController } from "../kill-switch.controller";
import { SetKillSwitchDto } from "../dto/kill-switch.dto";

function asUser(role: UserRole): AuthUser {
  return {
    id: 7,
    username: "viewer",
    email: "viewer@example.com",
    role,
    isActive: true,
  };
}

describe("Wave 19 · KillSwitchController 权限声明", () => {
  it("路由前缀 = agent/kill-switch；GET 可读（无 @Roles），POST/resume 仅 ADMIN", () => {
    expect(Reflect.getMetadata(PATH_METADATA, KillSwitchController)).toBe(
      "agent/kill-switch",
    );
    expect(
      Reflect.getMetadata(ROLES_KEY, KillSwitchController.prototype.getState),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        KillSwitchController.prototype.getActiveSnapshot,
      ),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        PATH_METADATA,
        KillSwitchController.prototype.getActiveSnapshot,
      ),
    ).toBe("active");
    expect(
      Reflect.getMetadata(ROLES_KEY, KillSwitchController.prototype.setSwitch),
    ).toEqual([UserRole.ADMIN]);
    expect(
      Reflect.getMetadata(ROLES_KEY, KillSwitchController.prototype.resume),
    ).toEqual([UserRole.ADMIN]);
  });

  it("GET active 委托 getActiveSnapshot 返回生效摘要", async () => {
    const snapshot = {
      anyActive: true,
      globalPaused: true,
      global: {
        paused: true,
        reason: "事故",
        by: "root",
        at: "2026-01-01T00:00:00.000Z",
      },
      activeProjects: [],
      activeProjectCount: 0,
      checkedAt: "2026-01-01T00:00:01.000Z",
    };
    const fake = {
      setSwitch: jest.fn(),
      getState: jest.fn(),
      getActiveSnapshot: jest.fn(async () => snapshot),
      resume: jest.fn(),
    };
    const controller = new KillSwitchController(fake as never);
    await expect(controller.getActiveSnapshot()).resolves.toEqual(snapshot);
    expect(fake.getActiveSnapshot).toHaveBeenCalledTimes(1);
  });

  it("非 ADMIN 调 setSwitch → KILL_SWITCH_ADMIN_ONLY 403（handler 内 assertAdmin）", async () => {
    const fake = {
      setSwitch: jest.fn(),
      getState: jest.fn(),
      resume: jest.fn(),
    };
    const controller = new KillSwitchController(fake as never);
    await expect(
      controller.setSwitch(asUser(UserRole.USER), {
        paused: true,
        reason: "x",
      }),
    ).rejects.toMatchObject({ errorCode: "KILL_SWITCH_ADMIN_ONLY" });
    expect(fake.setSwitch).not.toHaveBeenCalled();
  });
});

describe("Wave 19 · SetKillSwitchDto 校验", () => {
  it("合法 body（global 无 scopeId）通过校验", async () => {
    const dto = plainToInstance(SetKillSwitchDto, {
      paused: true,
      reason: "事故应急",
    });
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it("reason 为空/纯空白 → 校验失败", async () => {
    for (const reason of ["", "   "]) {
      const dto = plainToInstance(SetKillSwitchDto, { paused: true, reason });
      const errors = await validate(dto);
      expect(errors.some((e) => e.property === "reason")).toBe(true);
    }
  });

  it("paused 非布尔 / scope 非法 → 校验失败", async () => {
    const dto = plainToInstance(SetKillSwitchDto, {
      paused: "yes",
      scope: "all",
      reason: "x",
    });
    const errors = await validate(dto);
    expect(errors.some((e) => e.property === "paused")).toBe(true);
    expect(errors.some((e) => e.property === "scope")).toBe(true);
  });
});
