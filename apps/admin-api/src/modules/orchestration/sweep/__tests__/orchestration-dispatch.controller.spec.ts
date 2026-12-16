import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { UserRole } from "../../../users/entities/user.entity";
import { OrchestrationDispatchService } from "../../dispatch/orchestration-dispatch.service";
import { OrchestrationDispatchController } from "../orchestration-dispatch.controller";

/**
 * P4 · dispatch 手动触发端点（单测/内存替身）：钉住路由与 ADMIN 门禁形状，
 * 以及端点确实调用 `dispatchQueued()` 且不接受 limit 覆盖。
 */
describe("P4 dispatch worker 手动触发 controller（单测）", () => {
  it("路由：POST /orchestration-sweeps/dispatch，类级仅 ADMIN", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, OrchestrationDispatchController),
    ).toBe("orchestration-sweeps");
    expect(
      Reflect.getMetadata(ROLES_KEY, OrchestrationDispatchController),
    ).toEqual([UserRole.ADMIN]);
    const handler = OrchestrationDispatchController.prototype.runDispatch;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("dispatch");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.POST,
    );
  });

  it("调用 dispatchQueued()，原样返回结果（不传 limit 覆盖）", async () => {
    const result = {
      scanned: 2,
      started: [{ nodeRunId: "nr-1", state: "running" }],
      skipped: [{ nodeRunId: "nr-2", reason: "budget_required" }],
      failed: [],
    };
    const dispatcher = { dispatchQueued: jest.fn(async () => result) };
    const controller = new OrchestrationDispatchController(
      dispatcher as unknown as OrchestrationDispatchService,
    );
    await expect(controller.runDispatch()).resolves.toEqual(result);
    expect(dispatcher.dispatchQueued).toHaveBeenCalledTimes(1);
    expect(dispatcher.dispatchQueued).toHaveBeenCalledWith();
  });
});
