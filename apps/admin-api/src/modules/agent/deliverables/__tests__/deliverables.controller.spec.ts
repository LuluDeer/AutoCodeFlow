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
import { AgentDeliverablesController } from "../deliverables.controller";

const SID = "11111111-1111-4111-8111-111111111111";
const alice = { id: 1, username: "alice", role: UserRole.USER } as AuthUser;

describe("AgentDeliverablesController · 路由与鉴权元数据", () => {
  it("class 级路径 agent/session-deliverables；JwtAuthGuard + RolesGuard；Roles(ADMIN, USER)", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, AgentDeliverablesController),
    ).toBe("agent/session-deliverables");
    expect(
      Reflect.getMetadata(GUARDS_METADATA, AgentDeliverablesController),
    ).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, AgentDeliverablesController)).toEqual(
      [UserRole.ADMIN, UserRole.USER],
    );
  });

  it("暴露 GET :sessionId（全部轮次摘要）、GET :sessionId/turns/:turnSeq、两个 POST", () => {
    const proto = AgentDeliverablesController.prototype;
    const routes: Array<[unknown, string, RequestMethod]> = [
      [proto.getSessionDeliverableTurns, ":sessionId", RequestMethod.GET],
      [
        proto.getTurnDeliverables,
        ":sessionId/turns/:turnSeq",
        RequestMethod.GET,
      ],
      [
        proto.recordDeclared,
        ":sessionId/turns/:turnSeq/declared",
        RequestMethod.POST,
      ],
      [
        proto.recordWorkspaceChanges,
        ":sessionId/turns/:turnSeq/changes",
        RequestMethod.POST,
      ],
    ];
    for (const [handler, path, method] of routes) {
      expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
      expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(method);
    }
  });

  it("四个 handler 把 sessionId/turnSeq/files/viewer 透传给 service", async () => {
    const view = { summary: { total: 0 }, items: [] };
    const turnsView = { turns: [], truncated: false };
    const service = {
      getSessionDeliverableTurns: jest.fn().mockResolvedValue(turnsView),
      getTurnDeliverables: jest.fn().mockResolvedValue(view),
      recordDeclared: jest.fn().mockResolvedValue(view),
      recordWorkspaceChanges: jest.fn().mockResolvedValue(view),
    };
    const controller = new AgentDeliverablesController(service as never);
    const files = [{ path: "src/a.ts" }];

    await expect(
      controller.getSessionDeliverableTurns(SID, alice),
    ).resolves.toEqual(turnsView);
    expect(service.getSessionDeliverableTurns).toHaveBeenCalledWith(SID, alice);

    await controller.getTurnDeliverables(SID, 3, alice);
    expect(service.getTurnDeliverables).toHaveBeenCalledWith(SID, 3, alice);

    await controller.recordDeclared(SID, 3, { files } as never, alice);
    expect(service.recordDeclared).toHaveBeenCalledWith(SID, 3, files, alice);

    await controller.recordWorkspaceChanges(SID, 3, { files } as never, alice);
    expect(service.recordWorkspaceChanges).toHaveBeenCalledWith(
      SID,
      3,
      files,
      alice,
    );
  });
});
