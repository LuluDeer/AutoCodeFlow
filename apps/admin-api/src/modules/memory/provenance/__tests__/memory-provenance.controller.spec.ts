/**
 * Wave 21（w21-memory-provenance）· MemoryProvenanceController 路由/守卫元数据快照。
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
import { MemoryProvenanceController } from "../memory-provenance.controller";
import type { MemoryProvenanceService } from "../memory-provenance.service";

describe("MemoryProvenanceController · 路由与鉴权元数据", () => {
  it("class 级路径 memory-provenance；JwtAuthGuard + RolesGuard；Roles(ADMIN, USER)", () => {
    expect(Reflect.getMetadata(PATH_METADATA, MemoryProvenanceController)).toBe(
      "memory-provenance",
    );
    expect(
      Reflect.getMetadata(GUARDS_METADATA, MemoryProvenanceController),
    ).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, MemoryProvenanceController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
  });

  it("暴露 GET exclusions、GET :memoryId/origins、POST forget", () => {
    const proto = MemoryProvenanceController.prototype;
    expect(Reflect.getMetadata(PATH_METADATA, proto.listExclusions)).toBe(
      "exclusions",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, proto.listExclusions)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.listOrigins)).toBe(
      ":memoryId/origins",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, proto.listOrigins)).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(PATH_METADATA, proto.forgetBySession)).toBe(
      "forget",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, proto.forgetBySession)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(ROLES_KEY, proto.forgetBySession)).toEqual([
      UserRole.ADMIN,
    ]);
  });

  it("handler 把参数传给 service", async () => {
    const service = {
      listOrigins: jest.fn().mockResolvedValue([]),
      forgetBySession: jest.fn().mockResolvedValue({}),
      listExclusions: jest.fn().mockResolvedValue([]),
    } as unknown as MemoryProvenanceService;
    const controller = new MemoryProvenanceController(service);
    const viewer = { id: 1, username: "alice" } as AuthUser;

    await controller.listOrigins("memory-1", viewer);
    expect(service.listOrigins).toHaveBeenCalledWith("memory-1", viewer);

    await controller.forgetBySession(
      { sessionId: "session-1", dryRun: true, reason: "预览" },
      viewer,
    );
    expect(service.forgetBySession).toHaveBeenCalledWith(
      "session-1",
      { dryRun: true, reason: "预览" },
      viewer,
    );
  });
});
