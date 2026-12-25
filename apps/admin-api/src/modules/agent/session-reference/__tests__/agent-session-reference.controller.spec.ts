import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentSessionReferenceController } from "../agent-session-reference.controller";

const VIEWER: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

const VIEW = {
  id: "ref-1",
  fromSessionId: "11111111-1111-4111-8111-111111111111",
  toSessionId: "22222222-2222-4222-8222-222222222222",
  messageSeqs: [1, 2],
  snapshotText: "assistant: 结论",
  capturedThroughSeq: 2,
  truncated: false,
  createdBy: "user:admin",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  block: "[session-reference:ref-1]\nassistant: 结论",
};

describe("AgentSessionReferenceController (W20 session-reference routes)", () => {
  function makeController() {
    const service = {
      create: jest.fn().mockResolvedValue(VIEW),
      list: jest.fn().mockResolvedValue([VIEW]),
      get: jest.fn().mockResolvedValue(VIEW),
      remove: jest.fn().mockResolvedValue({ id: "ref-1", deleted: true }),
    };
    return {
      service,
      controller: new AgentSessionReferenceController(service as never),
    };
  }

  it("类级路由 = agent/session-references，Roles 为 ADMIN+USER", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, AgentSessionReferenceController),
    ).toBe("agent/session-references");
    expect(
      Reflect.getMetadata(ROLES_KEY, AgentSessionReferenceController),
    ).toEqual([UserRole.ADMIN, UserRole.USER]);
  });

  it("四个 handler 的 verb/path 与约定一致", () => {
    const proto = AgentSessionReferenceController.prototype;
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
    ]).toEqual([":id", RequestMethod.GET]);
    expect([
      Reflect.getMetadata(PATH_METADATA, proto.remove),
      Reflect.getMetadata(METHOD_METADATA, proto.remove),
    ]).toEqual([":id", RequestMethod.DELETE]);
  });

  it("create 把 toSessionId 作为落点、viewer 原样传给 service 并回 DTO", async () => {
    const { controller, service } = makeController();
    const dto = await controller.create(VIEWER, {
      toSessionId: VIEW.toSessionId,
      fromSessionId: VIEW.fromSessionId,
      messageSeqs: [2, 1],
      label: "复盘",
    });
    expect(service.create).toHaveBeenCalledWith(
      VIEW.toSessionId,
      {
        fromSessionId: VIEW.fromSessionId,
        messageSeqs: [2, 1],
        label: "复盘",
      },
      VIEWER,
    );
    expect(dto).toEqual(VIEW);
  });

  it("list 用查询参数 toSessionId 过滤，返回数组", async () => {
    const { controller, service } = makeController();
    const rows = await controller.list(VIEWER, {
      toSessionId: VIEW.toSessionId,
    });
    expect(service.list).toHaveBeenCalledWith(VIEW.toSessionId, VIEWER);
    expect(rows).toEqual([VIEW]);
  });

  it("detail / remove 按引用 id 委派", async () => {
    const { controller, service } = makeController();
    await controller.detail("ref-1", VIEWER);
    expect(service.get).toHaveBeenCalledWith("ref-1", VIEWER);
    await controller.remove("ref-1", VIEWER);
    expect(service.remove).toHaveBeenCalledWith("ref-1", VIEWER);
  });
});
