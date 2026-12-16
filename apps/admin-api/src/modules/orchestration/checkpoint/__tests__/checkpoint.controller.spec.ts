import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import { UserRole } from "../../../users/entities/user.entity";
import { CheckpointController } from "../checkpoint.controller";

const NODE = "11111111-1111-1111-1111-111111111111";
const CHECKPOINT = { id: "cp-1", seq: 1 };

function makeService() {
  return {
    commit: jest.fn(async () => CHECKPOINT),
    findLatest: jest.fn(async () => CHECKPOINT),
    recover: jest.fn(async () => ({ ok: true })),
    recoverOrThrow: jest.fn(async () => ({ ok: true })),
  };
}

function pathOf(handler: object): string {
  return String(Reflect.getMetadata(PATH_METADATA, handler) ?? "").replace(
    /^\/+/,
    "",
  );
}

describe("CheckpointController（P4-B HTTP 面）", () => {
  it("类级 JWT；POST 写 ADMIN、GET latest 只 JWT", () => {
    expect(Reflect.getMetadata(PATH_METADATA, CheckpointController)).toBe(
      "orchestration-node-runs",
    );
    expect(Reflect.getMetadata(GUARDS_METADATA, CheckpointController)).toEqual(
      expect.arrayContaining([JwtAuthGuard]),
    );
    const post = CheckpointController.prototype.commit;
    const get = CheckpointController.prototype.findLatest;
    expect(Reflect.getMetadata(METHOD_METADATA, post)).toBe(RequestMethod.POST);
    expect(pathOf(post)).toBe(":id/checkpoints");
    expect(Reflect.getOwnMetadata(ROLES_KEY, post)).toEqual([UserRole.ADMIN]);
    expect(Reflect.getMetadata(METHOD_METADATA, get)).toBe(RequestMethod.GET);
    expect(pathOf(get)).toBe(":id/checkpoints/latest");
    expect(Reflect.getOwnMetadata(ROLES_KEY, get)).toBeUndefined();
  });

  it("commit 把 path id 覆写进 dto；findLatest 透传 attempt", async () => {
    const service = makeService();
    const controller = new CheckpointController(service as never);
    const dto = {
      runId: "22222222-2222-2222-2222-222222222222",
      nodeRunId: "untrusted-from-body",
      attempt: 1,
      seq: 1,
      kind: "before_tool" as const,
      cursor: {},
      fencingToken: "7",
    };
    await expect(controller.commit(NODE, dto)).resolves.toBe(CHECKPOINT);
    expect(service.commit).toHaveBeenCalledWith({
      ...dto,
      nodeRunId: NODE,
    });
    await expect(controller.findLatest(NODE, { attempt: 2 })).resolves.toBe(
      CHECKPOINT,
    );
    expect(service.findLatest).toHaveBeenCalledWith(NODE, 2);
  });
});
