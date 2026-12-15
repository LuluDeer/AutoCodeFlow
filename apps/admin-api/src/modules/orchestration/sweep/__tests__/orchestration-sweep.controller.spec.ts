import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { UserRole } from "../../../users/entities/user.entity";
import { OrchestrationBudgetReclaimSweepService } from "../orchestration-budget-reclaim-sweep.service";
import { OrchestrationSweepController } from "../orchestration-sweep.controller";

/**
 * 手动触发端点（单测/内存替身）：只钉两件事——路由与角色门禁的形状，以及
 * **确实调用既有 `sweep()`**（不另写一套回收逻辑、不覆盖 grace/limit）。
 */
describe("P4 预算回收清扫 controller（单测）", () => {
  it("路由：POST /orchestration-sweeps/budget-reclaim，类级仅 ADMIN", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, OrchestrationSweepController),
    ).toBe("orchestration-sweeps");
    expect(
      Reflect.getMetadata(ROLES_KEY, OrchestrationSweepController),
    ).toEqual([UserRole.ADMIN]);
    const handler = OrchestrationSweepController.prototype.runBudgetReclaim;
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("budget-reclaim");
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.POST,
    );
  });

  it("调用既有 sweep()，原样返回结果（不传 grace/limit 覆盖）", async () => {
    const result = {
      scannedAllocations: 2,
      scannedLeases: 1,
      reclaimedAllocations: ["a"],
      reclaimedLeases: ["l"],
      releasedRu: ["5.0000"],
      failed: 0,
    };
    const sweeps = { sweep: jest.fn(async () => result) };
    const controller = new OrchestrationSweepController(
      sweeps as unknown as OrchestrationBudgetReclaimSweepService,
    );
    await expect(controller.runBudgetReclaim()).resolves.toEqual(result);
    expect(sweeps.sweep).toHaveBeenCalledTimes(1);
    expect(sweeps.sweep).toHaveBeenCalledWith();
  });
});
