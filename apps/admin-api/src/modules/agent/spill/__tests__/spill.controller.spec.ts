/**
 * Wave 21（w21-spill）· Controller 路由与守卫元数据快照。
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
import { AgentSpillController } from "../spill.controller";

describe("AgentSpillController · 路由与鉴权元数据", () => {
  it("class 级路径 agent/spill；JwtAuthGuard + RolesGuard；Roles(ADMIN, USER)", () => {
    expect(Reflect.getMetadata(PATH_METADATA, AgentSpillController)).toBe(
      "agent/spill",
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, AgentSpillController)).toEqual([
      JwtAuthGuard,
      RolesGuard,
    ]);
    expect(Reflect.getMetadata(ROLES_KEY, AgentSpillController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
  });

  it("暴露 POST /、GET /:id、DELETE /:id", () => {
    const proto = AgentSpillController.prototype;
    const routes: Array<[unknown, string, RequestMethod]> = [
      [proto.save, "/", RequestMethod.POST],
      [proto.read, ":id", RequestMethod.GET],
      [proto.remove, ":id", RequestMethod.DELETE],
    ];
    for (const [handler, path, method] of routes) {
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
    }
  });

  it("save/read/remove 把 viewer 与参数转交 service", async () => {
    const service = {
      saveText: jest.fn().mockResolvedValue({
        id: "11111111-1111-4111-8111-111111111111",
        locator: "[SPILL:11111111-1111-4111-8111-111111111111]",
        bytes: 20,
        sha256: "a".repeat(64),
        retrievalHint: "提示",
      }),
      readByLocator: jest.fn().mockResolvedValue({
        text: "abc",
        nextOffset: null,
        total: 3,
      }),
      deleteById: jest.fn().mockResolvedValue(true),
    };
    const controller = new AgentSpillController(service as never);
    const viewer = { id: 1 } as AuthUser;
    const dto = {
      sessionId: "12345678-1234-4123-8123-123456789012",
      toolCallId: "c1",
      toolName: "web_fetch",
      content: "x".repeat(20),
    };

    const saved = await controller.save(dto as never, viewer);
    expect(service.saveText).toHaveBeenCalledWith(
      dto.sessionId,
      { toolCallId: "c1", toolName: "web_fetch", content: dto.content },
      viewer,
    );
    expect(saved).toMatchObject({ spilled: true, bytes: 20 });

    await controller.read(
      "11111111-1111-4111-8111-111111111111",
      { offset: 1, limit: 2, grep: "a" } as never,
      viewer,
    );
    expect(service.readByLocator).toHaveBeenCalledWith(
      "[SPILL:11111111-1111-4111-8111-111111111111]",
      { offset: 1, limit: 2, grep: "a" },
      viewer,
    );

    await expect(
      controller.remove("11111111-1111-4111-8111-111111111111", viewer),
    ).resolves.toEqual({
      id: "11111111-1111-4111-8111-111111111111",
      deleted: true,
    });
    expect(service.deleteById).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      viewer,
    );
  });

  it("未超阈值（saveText 返回 null）时 save 返回 spilled=false", async () => {
    const service = { saveText: jest.fn().mockResolvedValue(null) };
    const controller = new AgentSpillController(service as never);
    await expect(
      controller.save(
        {
          sessionId: "12345678-1234-4123-8123-123456789012",
          content: "short",
        } as never,
        { id: 1 } as AuthUser,
      ),
    ).resolves.toEqual({ spilled: false });
  });
});
