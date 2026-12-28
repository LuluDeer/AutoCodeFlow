/**
 * Wave 21（w21-session-goal）· Controller 路由与守卫元数据快照。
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
import { AgentSessionGoalController } from "../session-goal.controller";

describe("AgentSessionGoalController · 路由与鉴权元数据", () => {
  it("class 级路径 agent/session-goal；JwtAuthGuard + RolesGuard；Roles(ADMIN, USER)", () => {
    expect(Reflect.getMetadata(PATH_METADATA, AgentSessionGoalController)).toBe(
      "agent/session-goal",
    );
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AgentSessionGoalController),
    ).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, AgentSessionGoalController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
  });

  it("暴露 GET/POST/PUT/PATCH/DELETE /:sessionId 与 pause|resume|block|complete|admit-round", () => {
    const proto = AgentSessionGoalController.prototype;
    const routes: Array<[unknown, string, RequestMethod]> = [
      [proto.get, ":sessionId", RequestMethod.GET],
      [proto.create, ":sessionId", RequestMethod.POST],
      [proto.put, ":sessionId", RequestMethod.PUT],
      [proto.patch, ":sessionId", RequestMethod.PATCH],
      [proto.clear, ":sessionId", RequestMethod.DELETE],
      [proto.pause, ":sessionId/pause", RequestMethod.POST],
      [proto.resume, ":sessionId/resume", RequestMethod.POST],
      [proto.block, ":sessionId/block", RequestMethod.POST],
      [proto.complete, ":sessionId/complete", RequestMethod.POST],
      [proto.admitRound, ":sessionId/admit-round", RequestMethod.POST],
    ];
    for (const [handler, path, method] of routes) {
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
    }
  });

  it("方法把 sessionId、dto 与 viewer 转交 service", async () => {
    const service = {
      get: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: "g1" }),
      upsert: jest.fn().mockResolvedValue({ id: "g1" }),
      patch: jest.fn().mockResolvedValue({ id: "g1" }),
      clear: jest.fn().mockResolvedValue(undefined),
      pause: jest.fn().mockResolvedValue({ id: "g1" }),
      resume: jest.fn().mockResolvedValue({ id: "g1" }),
      block: jest.fn().mockResolvedValue({ id: "g1" }),
      complete: jest.fn().mockResolvedValue({ id: "g1" }),
      admitRound: jest.fn().mockResolvedValue({
        admitted: false,
        reason: "not_found",
        goal: null,
      }),
    };
    const controller = new AgentSessionGoalController(service as never);
    const viewer = { id: 1 } as AuthUser;
    const dto = { objective: "x" };

    await controller.get("s1", viewer);
    expect(service.get).toHaveBeenCalledWith("s1", viewer);
    await controller.create("s1", dto as never, viewer);
    expect(service.create).toHaveBeenCalledWith("s1", dto, viewer);
    await controller.put("s1", dto as never, viewer);
    expect(service.upsert).toHaveBeenCalledWith("s1", dto, viewer);
    await controller.patch("s1", dto as never, viewer);
    expect(service.patch).toHaveBeenCalledWith("s1", dto, viewer);
    await controller.clear("s1", {}, viewer);
    expect(service.clear).toHaveBeenCalledWith("s1", {}, viewer);
    await controller.pause("s1", {}, viewer);
    expect(service.pause).toHaveBeenCalledWith("s1", {}, viewer);
    await controller.resume("s1", {}, viewer);
    expect(service.resume).toHaveBeenCalledWith("s1", {}, viewer);
    const blockDto = { blockedReason: "等待" };
    await controller.block("s1", blockDto as never, viewer);
    expect(service.block).toHaveBeenCalledWith("s1", blockDto, viewer);
    await controller.complete("s1", {}, viewer);
    expect(service.complete).toHaveBeenCalledWith("s1", {}, viewer);
    await controller.admitRound("s1", viewer);
    expect(service.admitRound).toHaveBeenCalledWith("s1", viewer);
  });
});
