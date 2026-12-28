import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentCheckpointController } from "../agent-checkpoint.controller";
import { AgentSessionBranchesController } from "../agent-session-branches.controller";

const VIEWER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

describe("AgentCheckpointController (W19 checkpoint slice routes)", () => {
  function makeController() {
    const service = {
      createCheckpoint: jest.fn().mockResolvedValue({ id: "cp-1" }),
      list: jest.fn().mockResolvedValue([]),
      getCheckpoint: jest.fn().mockResolvedValue({ id: "cp-1" }),
      rewind: jest.fn().mockResolvedValue({ newSessionId: "s-new" }),
      fork: jest.fn().mockResolvedValue({ newSessionId: "s-fork" }),
    };
    return {
      service,
      controller: new AgentCheckpointController(service as never),
    };
  }

  it("类级路由 = agent/sessions/:id/checkpoints，且 Roles 为 ADMIN+USER", () => {
    expect(Reflect.getMetadata(PATH_METADATA, AgentCheckpointController)).toBe(
      "agent/sessions/:id/checkpoints",
    );
    expect(Reflect.getMetadata(ROLES_KEY, AgentCheckpointController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
  });

  it("五个 handler 的 verb/path 与约定一致", () => {
    const proto = AgentCheckpointController.prototype;
    expect([
      Reflect.getMetadata(PATH_METADATA, proto.create),
      Reflect.getMetadata(METHOD_METADATA, proto.create),
    ]).toEqual(["/", RequestMethod.POST]);
    expect([
      Reflect.getMetadata(PATH_METADATA, proto.list),
      Reflect.getMetadata(METHOD_METADATA, proto.list),
    ]).toEqual(["/", RequestMethod.GET]);
    expect([
      Reflect.getMetadata(PATH_METADATA, proto.detail),
      Reflect.getMetadata(METHOD_METADATA, proto.detail),
    ]).toEqual([":checkpointId", RequestMethod.GET]);
    expect([
      Reflect.getMetadata(PATH_METADATA, proto.rewind),
      Reflect.getMetadata(METHOD_METADATA, proto.rewind),
    ]).toEqual(["rewind", RequestMethod.POST]);
    expect([
      Reflect.getMetadata(PATH_METADATA, proto.fork),
      Reflect.getMetadata(METHOD_METADATA, proto.fork),
    ]).toEqual(["fork", RequestMethod.POST]);
  });

  it("handler 把 session id / viewer / dto 原样委托给 service", async () => {
    const { controller, service } = makeController();
    await controller.create("sid", VIEWER, { label: "x" });
    expect(service.createCheckpoint).toHaveBeenCalledWith("sid", VIEWER, {
      label: "x",
    });
    await controller.list("sid", VIEWER);
    expect(service.list).toHaveBeenCalledWith("sid", VIEWER);
    await controller.detail("sid", "cp-1", VIEWER);
    expect(service.getCheckpoint).toHaveBeenCalledWith("sid", "cp-1", VIEWER);
    await controller.rewind("sid", VIEWER, { checkpointId: "cp-1" });
    expect(service.rewind).toHaveBeenCalledWith(
      "sid",
      { checkpointId: "cp-1", label: undefined },
      VIEWER,
    );
    await controller.fork("sid", VIEWER, { checkpointId: "cp-1", label: "l" });
    expect(service.fork).toHaveBeenCalledWith(
      "sid",
      { checkpointId: "cp-1", label: "l" },
      VIEWER,
    );
    await controller.fork("sid", VIEWER, {
      label: "alt",
      upToStepSeq: 3,
      followUpPrompt: "换个方向排查",
    });
    expect(service.fork).toHaveBeenCalledWith(
      "sid",
      {
        checkpointId: undefined,
        label: "alt",
        upToStepSeq: 3,
        followUpPrompt: "换个方向排查",
      },
      VIEWER,
    );
  });
});

describe("AgentSessionBranchesController", () => {
  it("类级路由 = agent/sessions/:id/branches，GET /，且 Roles 为 ADMIN+USER", async () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, AgentSessionBranchesController),
    ).toBe("agent/sessions/:id/branches");
    expect(
      Reflect.getMetadata(ROLES_KEY, AgentSessionBranchesController),
    ).toEqual([UserRole.ADMIN, UserRole.USER]);

    const proto = AgentSessionBranchesController.prototype;
    expect([
      Reflect.getMetadata(PATH_METADATA, proto.listBranches),
      Reflect.getMetadata(METHOD_METADATA, proto.listBranches),
    ]).toEqual(["/", RequestMethod.GET]);

    const service = {
      listBranches: jest.fn().mockResolvedValue({
        currentSessionId: "sid",
        rootSessionId: "sid",
        currentIndex: 0,
        total: 1,
        branches: [],
      }),
    };
    const controller = new AgentSessionBranchesController(service as never);
    await controller.listBranches("sid", VIEWER);
    expect(service.listBranches).toHaveBeenCalledWith("sid", VIEWER);
  });
});
