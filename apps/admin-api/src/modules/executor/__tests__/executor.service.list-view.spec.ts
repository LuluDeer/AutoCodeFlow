import { ExecutorService } from "../executor.service";

/**
 * W43-F：执行器列表视图（mine 排序）与 ownerNote 列级写的服务层单测。
 *
 * 独立小夹具（与 executor-patch-metadata.spec.ts 同款 Object.create 外壳），
 * 避免在基线棘轮文件 executor.service.spec.ts 内追加用例。
 */
describe("W43-F · executor 列表视图与 ownerNote", () => {
  const makeSvc = (repo: Record<string, jest.Mock>) => {
    const svc = Object.create(ExecutorService.prototype) as ExecutorService;
    (svc as unknown as { repo: typeof repo }).repo = repo;
    (svc as unknown as { configService: { get: jest.Mock } }).configService = {
      get: jest.fn(() => ""),
    };
    return svc;
  };

  describe("findAll 排序", () => {
    it("mine 视图按 lastHeartbeat DESC + id DESC 稳定排序（二级键防抖动）", async () => {
      const repo = {
        find: jest.fn().mockResolvedValue([{ id: "e1" }, { id: "e2" }]),
      };
      await makeSvc(repo).findAll(["e1", "e2"], { orderBy: "lastHeartbeat" });
      expect(repo.find).toHaveBeenCalledWith(
        expect.objectContaining({
          order: { lastHeartbeat: "DESC", id: "DESC" },
        }),
      );
    });

    it("默认视图仍按 createdAt DESC", async () => {
      const repo = { find: jest.fn().mockResolvedValue([{ id: "e1" }]) };
      await makeSvc(repo).findAll();
      expect(repo.find).toHaveBeenCalledWith(
        expect.objectContaining({ order: { createdAt: "DESC" } }),
      );
    });
  });

  describe("update ownerNote", () => {
    it("ownerNote 按列级 patch 落库；显式 null 清空备注", async () => {
      const repo = {
        findOne: jest.fn().mockResolvedValue({ id: "e1", ownerNote: "old" }),
        update: jest.fn().mockResolvedValue({ affected: 1 }),
      };
      const svc = makeSvc(repo);
      await svc.update("e1", { ownerNote: "edge node" });
      expect(repo.update).toHaveBeenCalledWith(
        { id: "e1" },
        { ownerNote: "edge node" },
      );
      await svc.update("e1", { ownerNote: null });
      expect(repo.update).toHaveBeenCalledWith(
        { id: "e1" },
        { ownerNote: null },
      );
    });
  });
});
