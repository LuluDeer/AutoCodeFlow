import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentAutoResumeController } from "../agent-auto-resume.controller";

/** 控制器路由/权限元数据：确保 @Controller("agent/session-auto-resume") 与四个路由面无漂移。 */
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
});
