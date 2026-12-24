import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { PersonalAutomationsController } from "../personal-automations.controller";
import { PersonalAutomationsService } from "../personal-automations.service";
import { PersonalAutomationScheduleService } from "../personal-automation-schedule.service";

/**
 * Wave 14 (R51)：规则写路径 → 计划即时收敛的接线单测。
 *
 * 覆盖：
 *  (1) create / update / toggle / remove 成功后都按规则 id 调一次同步；
 *  (2) 同步抛错时端点仍按原成功语义返回（best-effort，失败只 warn）。
 */
const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@x",
  role: UserRole.ADMIN,
  isActive: true,
};

const AUTO_ID = "11111111-1111-4111-8111-111111111111";

const view = {
  id: AUTO_ID,
  name: "定时规则",
  triggerType: "schedule",
  actionType: "record",
  enabled: true,
};

function makeController(opts: { syncError?: Error } = {}) {
  const automations = {
    create: jest.fn(async () => view),
    update: jest.fn(async () => view),
    toggle: jest.fn(async () => view),
    remove: jest.fn(async () => undefined),
  } as unknown as PersonalAutomationsService;
  const schedules = {
    syncByAutomationId: jest.fn(async () => {
      if (opts.syncError) throw opts.syncError;
    }),
  } as unknown as PersonalAutomationScheduleService;
  const controller = new PersonalAutomationsController(automations, schedules);
  return { controller, automations, schedules };
}

describe("PersonalAutomationsController 计划即时收敛", () => {
  it("create / update / toggle / remove 成功后按规则 id 同步一次", async () => {
    const { controller, schedules } = makeController();
    const dto = { name: "定时规则" } as never;

    await expect(controller.create(ADMIN, dto)).resolves.toBe(view);
    await expect(controller.update(ADMIN, AUTO_ID, dto)).resolves.toBe(view);
    await expect(controller.toggle(ADMIN, AUTO_ID, dto)).resolves.toBe(view);
    await expect(controller.remove(ADMIN, AUTO_ID)).resolves.toBeUndefined();

    expect(schedules.syncByAutomationId).toHaveBeenCalledTimes(4);
    for (const call of (schedules.syncByAutomationId as jest.Mock).mock.calls) {
      expect(call[0]).toBe(AUTO_ID);
    }
  });

  it("同步失败不影响端点成功语义（best-effort fail-open）", async () => {
    const { controller, schedules } = makeController({
      syncError: new Error("invalid cron"),
    });
    const warn = jest
      .spyOn(
        // Nest Logger 实例的 warn；只断言被调用，不改全局行为。
        (controller as unknown as { logger: { warn: jest.Mock } }).logger,
        "warn",
      )
      .mockImplementation(() => undefined);

    await expect(
      controller.create(ADMIN, { name: "定时规则" } as never),
    ).resolves.toBe(view);
    expect(schedules.syncByAutomationId).toHaveBeenCalledWith(AUTO_ID);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
