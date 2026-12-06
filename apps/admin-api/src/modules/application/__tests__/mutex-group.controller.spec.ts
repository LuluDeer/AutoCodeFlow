import { MutexGroupController } from "../mutex-group.controller";
import { MutexGroupService } from "../mutex-group.service";

/**
 * COV（覆盖率棘轮）：mutex-group.controller.ts 的方法体此前从未执行——
 * 现有 spec 只在模块装配/路由元数据层面引用该控制器（装饰器在 import 期执行，
 * 方法体不会跑）。本文件直接实例化控制器并以假服务驱动四个动作，
 * 重点覆盖 remove 的 force 字符串→布尔转换（"true" 之外的形态一律 false）。
 */
describe("MutexGroupController（委托与 force 参数）", () => {
  type ServiceMock = {
    findAll: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    remove: jest.Mock;
  };
  let service: ServiceMock;
  let controller: MutexGroupController;

  beforeEach(() => {
    service = {
      findAll: jest.fn().mockResolvedValue([{ id: "g-1", name: "sso" }]),
      create: jest.fn().mockResolvedValue({ id: "g-2", name: "new" }),
      update: jest.fn().mockResolvedValue({ id: "g-1", name: "renamed" }),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    controller = new MutexGroupController(
      service as unknown as MutexGroupService,
    );
  });

  it("findAll 委托 service.findAll 并原样返回结果", async () => {
    const result = await controller.findAll();
    expect(service.findAll).toHaveBeenCalledTimes(1);
    expect(result).toEqual([{ id: "g-1", name: "sso" }]);
  });

  it("create 把 dto 原样交给 service.create", async () => {
    const dto = { name: "new", maxConcurrentPerDevice: 2 };
    const result = await controller.create(dto as never);
    expect(service.create).toHaveBeenCalledTimes(1);
    expect(service.create).toHaveBeenCalledWith(dto);
    expect(result).toEqual({ id: "g-2", name: "new" });
  });

  it("update 把 id 与 dto 一起交给 service.update", async () => {
    const id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
    const dto = { name: "renamed" };
    service.update.mockResolvedValueOnce({ id, name: "renamed" });
    const result = await controller.update(id, dto as never);
    expect(service.update).toHaveBeenCalledTimes(1);
    expect(service.update).toHaveBeenCalledWith(id, dto);
    expect(result).toEqual({ id, name: "renamed" });
  });

  it("remove(force='true') 传布尔 true 且返回 { ok: true }", async () => {
    const id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
    const result = await controller.remove(id, "true");
    expect(service.remove).toHaveBeenCalledTimes(1);
    expect(service.remove).toHaveBeenCalledWith(id, true);
    expect(result).toEqual({ ok: true });
  });

  it.each([
    ["省略 force", undefined, false],
    ["force='false'", "false", false],
    ["force='TRUE'（大小写敏感，仅小写 true 生效）", "TRUE", false],
    ["force='1'", "1", false],
  ])("remove(%s) 传布尔 false", async (_label, force, expected) => {
    const id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
    await controller.remove(id, force as string | undefined);
    expect(service.remove).toHaveBeenCalledWith(id, expected);
  });

  it("service 抛错时控制器不吞异常（错误交全局过滤器）", async () => {
    const id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
    service.remove.mockRejectedValueOnce(new Error("group has applications"));
    await expect(controller.remove(id, "true")).rejects.toThrow(
      "group has applications",
    );
    expect(service.remove).toHaveBeenCalledWith(id, true);
  });
});
