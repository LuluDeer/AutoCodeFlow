import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentAutoResumeController } from "../agent-auto-resume.controller";

/** 控制器路由/权限元数据：确保 @Controller("agent/session-auto-resume") 与全部路由面无漂移。 */
describe("w19-auto-resume · AgentAutoResumeController 路由元数据", () => {
  const proto = AgentAutoResumeController.prototype as unknown as Record<
    string,
    object
  >;

  it("控制器前缀为 agent/session-auto-resume", () => {
    expect(Reflect.getMetadata(PATH_METADATA, AgentAutoResumeController)).toBe(
      "agent/session-auto-resume",
    );
  });

  it.each([
    ["getPolicy", "policy", RequestMethod.GET],
    ["getCandidates", "candidates", RequestMethod.GET],
    ["scan", "scan", RequestMethod.POST],
    ["dismiss", "dismiss", RequestMethod.POST],
    ["continueAll", "continue-all", RequestMethod.POST],
  ])("%s → %s %s 且 ADMIN+USER 门", (name, path, method) => {
    const handler = proto[name];
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
  });

  it.each([
    ["continueBatch", "continue-batch", RequestMethod.POST],
    ["dismissBatch", "dismiss-batch", RequestMethod.POST],
  ])(
    "%s → %s %s 且挂 @WriteGuard authenticated（不与 @Roles 共存）",
    (name, path, method) => {
      const handler = proto[name];
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
      expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toEqual({
        resource: "agent-session-auto-resume",
        scope: "authenticated",
      });
      expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
    },
  );

  it("BUG-FE-02: 全部会话操作端点均将 @CurrentUser 透传给 AgentAutoResumeService", async () => {
    const service = {
      listCandidates: jest.fn(async () => ({
        policy: "ask" as const,
        candidates: [],
      })),
      scan: jest.fn(async () => ({
        policy: "ask" as const,
        candidates: [],
        resumed: [],
        skipped: 0,
      })),
      dismiss: jest.fn(async () => 1),
      continueAll: jest.fn(async () => ({
        policy: "ask" as const,
        candidates: [],
        resumed: [],
        skipped: 0,
      })),
      continueBatch: jest.fn(async () => ({
        policy: "ask" as const,
        candidates: [],
        resumed: [],
        skipped: 0,
      })),
      dismissBatch: jest.fn(async () => ({
        ok: true,
        dismissed: 0,
        sessionIds: [],
      })),
    };
    const ctrl = new AgentAutoResumeController(service as never);
    const user: AuthUser = {
      id: 7,
      username: "alice",
      email: "alice@local",
      role: UserRole.USER,
      isActive: true,
    };

    await ctrl.getCandidates(user);
    expect(service.listCandidates).toHaveBeenCalledWith(expect.any(Date), {
      viewer: user,
    });

    await ctrl.scan(user);
    expect(service.scan).toHaveBeenCalledWith(expect.any(Date), {
      viewer: user,
    });

    await ctrl.dismiss({ sessionId: "s-1" }, user);
    expect(service.dismiss).toHaveBeenCalledWith("s-1", expect.any(Date), user);

    await ctrl.continueAll(
      { candidates: [{ sessionId: "s-1", turn: 1 }] },
      user,
    );
    expect(service.continueAll).toHaveBeenCalledWith(
      [{ sessionId: "s-1", turn: 1 }],
      expect.any(Date),
      user,
    );

    await ctrl.continueBatch({ sessionIds: ["s-1"] }, user);
    expect(service.continueBatch).toHaveBeenCalledWith(
      { sessionIds: ["s-1"], candidates: undefined },
      expect.any(Date),
      user,
    );

    await ctrl.dismissBatch({ sessionIds: ["s-1"] }, user);
    expect(service.dismissBatch).toHaveBeenCalledWith(
      ["s-1"],
      expect.any(Date),
      user,
    );
  });
});
