import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentToolPermissionController } from "../agent-tool-permission.controller";

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

describe("AgentToolPermissionController（w21-tool-permission routes）", () => {
  function makeController() {
    const service = {
      list: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: "rule-1" }),
      update: jest.fn().mockResolvedValue({ id: "rule-1" }),
      remove: jest.fn().mockResolvedValue({ id: "rule-1", deleted: true }),
      preview: jest.fn().mockReturnValue({ behavior: "default" }),
      evaluateEffective: jest.fn().mockResolvedValue({ finalEffect: "allow" }),
    };
    return {
      service,
      controller: new AgentToolPermissionController(service as never),
    };
  }

  it("类级路由 = agent/tool-permissions；双守卫；Roles = ADMIN + USER", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, AgentToolPermissionController),
    ).toBe("agent/tool-permissions");
    expect(
      Reflect.getMetadata(ROLES_KEY, AgentToolPermissionController),
    ).toEqual([UserRole.ADMIN, UserRole.USER]);
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AgentToolPermissionController),
    ).toEqual([JwtAuthGuard, RolesGuard]);
  });

  it("五个 handler 的 verb / path 与约定一致", () => {
    const proto = AgentToolPermissionController.prototype;
    expect([
      Reflect.getMetadata(PATH_METADATA, proto.list),
      Reflect.getMetadata(METHOD_METADATA, proto.list),
    ]).toEqual(["/", RequestMethod.GET]);
    expect([
      Reflect.getMetadata(PATH_METADATA, proto.create),
      Reflect.getMetadata(METHOD_METADATA, proto.create),
    ]).toEqual(["/", RequestMethod.POST]);
    expect([
      Reflect.getMetadata(PATH_METADATA, proto.update),
      Reflect.getMetadata(METHOD_METADATA, proto.update),
    ]).toEqual([":id", RequestMethod.PATCH]);
    expect([
      Reflect.getMetadata(PATH_METADATA, proto.remove),
      Reflect.getMetadata(METHOD_METADATA, proto.remove),
    ]).toEqual([":id", RequestMethod.DELETE]);
    expect([
      Reflect.getMetadata(PATH_METADATA, proto.evaluate),
      Reflect.getMetadata(METHOD_METADATA, proto.evaluate),
    ]).toEqual(["evaluate", RequestMethod.POST]);
    expect([
      Reflect.getMetadata(PATH_METADATA, proto.evaluateEffective),
      Reflect.getMetadata(METHOD_METADATA, proto.evaluateEffective),
    ]).toEqual(["evaluate-effective", RequestMethod.POST]);
  });

  it("写面方法级 @Roles 覆写为仅 ADMIN（读面不设）", () => {
    const proto = AgentToolPermissionController.prototype;
    expect(Reflect.getMetadata(ROLES_KEY, proto.create)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.update)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.remove)).toEqual([
      UserRole.ADMIN,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, proto.list)).toBeUndefined();
    expect(Reflect.getMetadata(ROLES_KEY, proto.evaluate)).toBeUndefined();
    expect(
      Reflect.getMetadata(ROLES_KEY, proto.evaluateEffective),
    ).toBeUndefined();
  });

  it("各 handler 把参数原样委派给 service", async () => {
    const { controller, service } = makeController();
    const query = { scopeType: "project" as const, scopeId: "p1" };
    await controller.list(query);
    expect(service.list).toHaveBeenCalledWith(query);

    const dto = {
      scopeType: "project" as const,
      scopeId: "p1",
      toolPattern: "deploy_*",
      behavior: "allow" as const,
    };
    await controller.create(dto, ADMIN);
    expect(service.create).toHaveBeenCalledWith(dto, ADMIN);

    await controller.update("rule-1", { priority: 3 }, ADMIN);
    expect(service.update).toHaveBeenCalledWith(
      "rule-1",
      { priority: 3 },
      ADMIN,
    );

    await controller.remove("rule-1", ADMIN);
    expect(service.remove).toHaveBeenCalledWith("rule-1", ADMIN);
  });

  it("evaluate 走 preview 且带 scope / ruleContent（dry-run 不落库）", () => {
    const { controller, service } = makeController();
    const dto = {
      ruleSet: [
        {
          scopeType: "global" as const,
          toolPattern: "deploy_*",
          behavior: "deny" as const,
        },
      ],
      toolName: "deploy_app",
      ruleContent: "deploy_prod",
      args: { target: "prod" },
      scopeType: "project" as const,
      scopeId: "p1",
    };
    controller.evaluate(dto);
    expect(service.preview).toHaveBeenCalledWith(
      dto.ruleSet,
      dto.toolName,
      dto.args,
      { scopeType: "project", scopeId: "p1" },
      dto.ruleContent,
    );
  });

  it("evaluateEffective 委派给 service.evaluateEffective", async () => {
    const { controller, service } = makeController();
    const dto = {
      toolName: "trigger_task",
      projectId: "p1",
      employeeId: "e1",
      employeeApprovalPolicy: { defaultMode: "ask" },
    };
    await controller.evaluateEffective(dto);
    expect(service.evaluateEffective).toHaveBeenCalledWith(dto);
  });
});
