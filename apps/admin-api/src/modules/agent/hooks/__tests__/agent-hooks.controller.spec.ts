/**
 * Wave 21（w21-hooks）· AgentHooksController 路由、鉴权元数据与委托快照。
 */
import "reflect-metadata";
import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../../common/guards/roles.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentHooksController } from "../agent-hooks.controller";
import type { AgentHooksService } from "../agent-hooks.service";

describe("AgentHooksController · 路由与鉴权元数据", () => {
  it("class 级路径 agent/hooks；JwtAuthGuard + RolesGuard；写侧 ADMIN", () => {
    expect(Reflect.getMetadata(PATH_METADATA, AgentHooksController)).toBe(
      "agent/hooks",
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, AgentHooksController)).toEqual([
      JwtAuthGuard,
      RolesGuard,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, AgentHooksController)).toEqual([
      UserRole.ADMIN,
    ]);
  });

  it("暴露 GET/POST /、PATCH/DELETE :id、POST /test、GET /runs", () => {
    const proto = AgentHooksController.prototype;
    expect(Reflect.getMetadata(PATH_METADATA, proto.list)).toBe("/");
    expect(Reflect.getMetadata(METHOD_METADATA, proto.list)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.create)).toBe("/");
    expect(Reflect.getMetadata(METHOD_METADATA, proto.create)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.update)).toBe(":id");
    expect(Reflect.getMetadata(METHOD_METADATA, proto.update)).toBe(
      RequestMethod.PATCH,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.remove)).toBe(":id");
    expect(Reflect.getMetadata(METHOD_METADATA, proto.remove)).toBe(
      RequestMethod.DELETE,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.test)).toBe("test");
    expect(Reflect.getMetadata(METHOD_METADATA, proto.test)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.listRuns)).toBe("runs");
    expect(Reflect.getMetadata(METHOD_METADATA, proto.listRuns)).toBe(
      RequestMethod.GET,
    );
  });

  it("handler 把入参转交给 service（test 把 ctx 扁平化传）", async () => {
    const service = {
      list: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      remove: jest.fn().mockResolvedValue({}),
      testHooks: jest
        .fn()
        .mockResolvedValue({ decision: "allow", results: [] }),
      getRuns: jest.fn().mockResolvedValue([]),
    } as unknown as AgentHooksService;
    const controller = new AgentHooksController(service);
    const viewer = { id: 1, username: "alice" } as AuthUser;
    const dto = { name: "h", event: "PreToolUse", handlerType: "command" };

    await controller.list();
    expect(service.list).toHaveBeenCalledTimes(1);
    await controller.create(dto as never, viewer);
    expect(service.create).toHaveBeenCalledWith(dto, viewer);
    await controller.update("id-1", { name: "n" });
    expect(service.update).toHaveBeenCalledWith("id-1", { name: "n" });
    await controller.remove("id-1");
    expect(service.remove).toHaveBeenCalledWith("id-1");
    await controller.test({
      event: "PreToolUse",
      sessionId: "s-1",
      toolName: "Bash",
      input: { a: 1 },
    } as never);
    expect(service.testHooks).toHaveBeenCalledWith("PreToolUse", {
      sessionId: "s-1",
      toolName: "Bash",
      input: { a: 1 },
    });
    await controller.listRuns({ limit: 10, session: "s-1" } as never);
    expect(service.getRuns).toHaveBeenCalledWith(10, "s-1");
  });
});
