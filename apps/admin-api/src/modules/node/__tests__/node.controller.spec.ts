import { RequestMethod } from "@nestjs/common";
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";

import { WRITE_GUARD_KEY } from "../../../common/decorators/write-guard.decorator";
import { Node } from "../entities/node.entity";
import { hashMachineToken } from "../node.service";
import { NodeController } from "../node.controller";

/**
 * R361 契约 §2.1：`POST /api/nodes/:id/offline` 的控制器面单测。
 *
 * service 语义（online→offline / offline 幂等 / 422 / 400）由
 * `node.service.spec.ts` 与真 PG e2e 覆盖；本 spec 只钉三件事：
 *  1. 路由形态：`nodes` 前缀、POST、`:id/offline`、`@HttpCode(200)`；
 *  2. 鉴权声明：`@WriteGuard("node", { scope: "authenticated" })`（与 register /
 *     heartbeat 同口径，owner 校验在 service 条件写里）；
 *  3. 响应经 `toNodeDto` 输出，**不含 `machineTokenHash`**（凭据摘要不进 HTTP）。
 */
const USER = {
  id: 7,
  username: "u7",
  email: "u7@autoflow.local",
  role: "user",
  isActive: true,
} as const;

const nodeRow = (over: Partial<Node> = {}): Node =>
  ({
    id: "node-1",
    deviceFingerprint: "fp-1",
    machineTokenHash: hashMachineToken("plain-token"),
    ownerUserId: USER.id,
    executorId: null,
    capabilityProfile: "personal",
    assetOwnership: "personal",
    status: "offline",
    resourceLimits: {},
    clientVersion: "1.0.0",
    lastHeartbeatAt: new Date("2026-12-10T00:00:00.000Z"),
    createdAt: new Date("2026-12-09T00:00:00.000Z"),
    updatedAt: new Date("2026-12-10T00:00:00.000Z"),
    ...over,
  }) as Node;

describe("NodeController（R361 offline）", () => {
  const service = {
    registerPersonal: jest.fn(),
    heartbeat: jest.fn(),
    markOfflineForOwner: jest.fn(),
    listMine: jest.fn(),
    listAll: jest.fn(),
    markOrphaned: jest.fn(),
    revoke: jest.fn(),
  };
  const controller = new NodeController(service as never);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("路由形态：POST /nodes/:id/offline，200，类级前缀 nodes", () => {
    expect(Reflect.getMetadata(PATH_METADATA, NodeController)).toBe("nodes");
    const handler = NodeController.prototype.markOffline;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(":id/offline");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.POST,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(200);
  });

  it("鉴权声明：WriteGuard('node', scope='authenticated')，不并挂 @Roles", () => {
    const declared = Reflect.getMetadata(
      WRITE_GUARD_KEY,
      NodeController.prototype.markOffline,
    ) as { resource?: string; scope?: string } | undefined;
    expect(declared).toMatchObject({
      resource: "node",
      scope: "authenticated",
    });
  });

  it("markOffline 委托 service 并输出 DTO：无 machineTokenHash / 无 machineToken", async () => {
    service.markOfflineForOwner.mockResolvedValue(nodeRow());

    const result = await controller.markOffline("node-1", USER as never);

    expect(service.markOfflineForOwner).toHaveBeenCalledWith("node-1", USER.id);
    expect(result).toMatchObject({
      id: "node-1",
      ownerUserId: USER.id,
      status: "offline",
    });
    expect(result).not.toHaveProperty("machineTokenHash");
    expect(result).not.toHaveProperty("machineToken");
  });
});
