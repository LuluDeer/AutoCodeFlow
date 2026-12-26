import { ExecutorController } from "../executor.controller";
import { UserRole } from "../../users/entities/user.entity";

/**
 * W43-F：GET /executors?mine=1 归属收口控制器级单测。
 *
 * 口径：
 *  - mine=1：管理员/普通用户都收窄到本人绑定执行器，按 lastHeartbeat 视图排序；
 *  - ApiKey 机器凭据 fail-closed → 空集，不查绑定表；
 *  - 未带 mine：管理员不过滤（null），行为与既有读面一致。
 */
describe("W43-F · GET /executors?mine=1", () => {
  const makeHarness = () => {
    const svc = { findAll: jest.fn().mockResolvedValue([]) };
    const binding = {
      listBoundExecutorIds: jest.fn().mockResolvedValue(["e1", "e2"]),
    };
    // 构造位次：svc, config, systemConfig, pullService, projectAccess, bindingApiService
    const controller = new ExecutorController(
      svc as never,
      {} as never,
      {} as never,
      null,
      null,
      binding as never,
    );
    return { svc, binding, controller };
  };

  const admin = { id: 1, username: "admin", role: UserRole.ADMIN } as never;
  const normal = { id: 2, username: "op", role: UserRole.USER } as never;
  const apiKey = {
    type: "apiKey",
    userId: 1,
    apiKeyId: 9,
    keyPrefix: "AK",
    scope: "read",
  } as never;

  it("mine=1 把管理员视图也收窄到本人绑定，并走 lastHeartbeat 排序视图", async () => {
    const { svc, binding, controller } = makeHarness();
    await controller.findAll(admin, "1");
    expect(binding.listBoundExecutorIds).toHaveBeenCalledWith(1);
    expect(svc.findAll).toHaveBeenCalledWith(["e1", "e2"], {
      orderBy: "lastHeartbeat",
    });
  });

  it("普通用户 mine=1 取本人绑定执行器", async () => {
    const { svc, controller } = makeHarness();
    await controller.findAll(normal, "1");
    expect(svc.findAll).toHaveBeenCalledWith(["e1", "e2"], {
      orderBy: "lastHeartbeat",
    });
  });

  it("ApiKey 凭据 mine=1 fail-closed 为空集，不查绑定表", async () => {
    const { svc, binding, controller } = makeHarness();
    await controller.findAll(apiKey, "1");
    expect(binding.listBoundExecutorIds).not.toHaveBeenCalled();
    expect(svc.findAll).toHaveBeenCalledWith([], { orderBy: "lastHeartbeat" });
  });

  it("未带 mine 参数：管理员不过滤（null），行为不变", async () => {
    const { svc, controller } = makeHarness();
    await controller.findAll(admin, undefined);
    expect(svc.findAll).toHaveBeenCalledWith(null);
  });
});
