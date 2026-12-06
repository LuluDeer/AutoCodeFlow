import { HealthController } from "../health.controller";
import { HealthService } from "../health.service";

/**
 * COV（覆盖率棘轮）：health.controller.ts 的未覆盖端点。
 *
 * 同目录 readiness-http-status.spec.ts 已覆盖 `ready()`（200/503 两个分支），
 * 本文件不从重复那部分，只驱动从未执行的 health / detailed / live /
 * services / metrics 五个方法体，重点覆盖 services 的并行组装与 metrics 的
 * `queue.size || 0` 投影分支。
 */
describe("HealthController 未覆盖端点（health/detailed/live/services/metrics）", () => {
  type ServiceMock = {
    getPublicHealth: jest.Mock;
    getFullHealth: jest.Mock;
    getLiveness: jest.Mock;
    getReadiness: jest.Mock;
    checkDatabase: jest.Mock;
    checkRedis: jest.Mock;
    checkQueue: jest.Mock;
    checkExecutors: jest.Mock;
    checkScheduler: jest.Mock;
    checkTasks: jest.Mock;
  };
  let service: ServiceMock;
  let controller: HealthController;

  beforeEach(() => {
    service = {
      getPublicHealth: jest.fn().mockResolvedValue({
        status: "healthy",
        timestamp: "2026-01-01T00:00:00Z",
      }),
      getFullHealth: jest
        .fn()
        .mockResolvedValue({ status: "healthy", components: {} }),
      getLiveness: jest.fn().mockResolvedValue({ status: "healthy" }),
      getReadiness: jest.fn().mockResolvedValue({ status: "ready" }),
      checkDatabase: jest
        .fn()
        .mockResolvedValue({ status: "healthy", marker: "db" }),
      checkRedis: jest
        .fn()
        .mockResolvedValue({ status: "healthy", marker: "redis" }),
      checkQueue: jest
        .fn()
        .mockResolvedValue({ status: "healthy", marker: "queue", size: 7 }),
      checkExecutors: jest.fn().mockResolvedValue({
        status: "healthy",
        marker: "executors",
        totalCount: 5,
        onlineCount: 4,
      }),
      checkScheduler: jest
        .fn()
        .mockResolvedValue({ status: "healthy", marker: "scheduler" }),
      checkTasks: jest.fn().mockResolvedValue({
        status: "healthy",
        totalCount: 10,
        activeCount: 2,
        runningCount: 3,
      }),
    };
    controller = new HealthController(service as unknown as HealthService);
  });

  it("health() 委托 getPublicHealth 并原样返回", async () => {
    const payload = { status: "healthy", timestamp: "2026-01-01T00:00:00Z" };
    service.getPublicHealth.mockResolvedValueOnce(payload);
    await expect(controller.health()).resolves.toBe(payload);
    expect(service.getPublicHealth).toHaveBeenCalledTimes(1);
  });

  it("detailed() 委托 getFullHealth 并原样返回", async () => {
    const payload = { status: "healthy", components: { db: "up" } };
    service.getFullHealth.mockResolvedValueOnce(payload);
    await expect(controller.detailed()).resolves.toBe(payload);
    expect(service.getFullHealth).toHaveBeenCalledTimes(1);
  });

  it("live() 委托 getLiveness 并原样返回", async () => {
    const payload = { status: "healthy" };
    service.getLiveness.mockResolvedValueOnce(payload);
    await expect(controller.live()).resolves.toBe(payload);
    expect(service.getLiveness).toHaveBeenCalledTimes(1);
  });

  it("services() 并行读五组件并按固定键组装", async () => {
    const result = await controller.services();
    expect(result).toEqual({
      database: { status: "healthy", marker: "db" },
      redis: { status: "healthy", marker: "redis" },
      queue: { status: "healthy", marker: "queue", size: 7 },
      executors: {
        status: "healthy",
        marker: "executors",
        totalCount: 5,
        onlineCount: 4,
      },
      scheduler: { status: "healthy", marker: "scheduler" },
    });
    for (const key of [
      "checkDatabase",
      "checkRedis",
      "checkQueue",
      "checkExecutors",
      "checkScheduler",
    ] as const) {
      expect(service[key]).toHaveBeenCalledTimes(1);
    }
  });

  it("services() 某组件检查拒绝时 Promise.all 不吞错", async () => {
    service.checkRedis.mockRejectedValueOnce(new Error("redis down"));
    await expect(controller.services()).rejects.toThrow("redis down");
  });

  it("metrics() 投影任务/执行器/队列计数", async () => {
    await expect(controller.metrics()).resolves.toEqual({
      totalTasks: 10,
      activeTasks: 2,
      runningExecutions: 3,
      totalExecutors: 5,
      onlineExecutors: 4,
      queueSize: 7,
    });
    for (const key of ["checkTasks", "checkExecutors", "checkQueue"] as const) {
      expect(service[key]).toHaveBeenCalledTimes(1);
    }
  });

  it.each([
    ["queue.size 缺席", undefined],
    ["queue.size = 0", 0],
  ])("metrics() %s 时 queueSize 归零（|| 0 分支）", async (_label, size) => {
    service.checkQueue.mockResolvedValueOnce({ status: "healthy", size });
    const result = await controller.metrics();
    expect(result.queueSize).toBe(0);
  });

  it("metrics() 某检查拒绝时不吞异常", async () => {
    service.checkTasks.mockRejectedValueOnce(new Error("db down"));
    await expect(controller.metrics()).rejects.toThrow("db down");
  });
});
