import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { ConfigService } from "@nestjs/config";
import { EventEmitter } from "events";
// NETOPT-5②: 断言 createClient 收到的 TLS 入参
import { createClient } from "redis";
// PLAN-OBSERVABILITY §5.1: 磁盘 / 堆水位检查的边界断言（statfs / V8 堆上限）
import { promises as fs } from "node:fs";
import v8 from "node:v8";
import { HealthService } from "../health.service";
import { Task } from "../../task/entities/task.entity";
import { Executor } from "../../executor/entities/executor.entity";
import { TaskExecution } from "../../task/entities/task-execution.entity";

// Mock the redis createClient so HealthService constructor doesn't open a real connection
//
// ARCH-008: `on` 必须存在——构造函数现在会注册 error 监听器（缺它就是击穿
// 进程的根因，见 health.service.ts 内注释）。若这里漏掉 `on`，本套件会在
// 构造期抛 "on is not a function"，恰好也起到守卫作用。
const mockRedisOn = jest.fn();
// R282：onModuleDestroy 收口断言用的句柄（open 态由 mockRedisFlags 控制）
const mockRedisQuit = jest.fn().mockResolvedValue("OK");
const mockRedisDestroy = jest.fn();
const mockRedisFlags = { isOpen: false };
jest.mock("redis", () => ({
  createClient: jest.fn(() => ({
    isReady: false,
    get isOpen() {
      return mockRedisFlags.isOpen;
    },
    connect: jest.fn().mockResolvedValue(undefined),
    ping: jest.fn().mockResolvedValue("PONG"),
    on: mockRedisOn,
    quit: mockRedisQuit,
    destroy: mockRedisDestroy,
  })),
}));

const makeRepoMock = (overrides: Partial<Record<string, jest.Mock>> = {}) => ({
  find: jest.fn().mockResolvedValue([]),
  findOne: jest.fn(),
  count: jest.fn().mockResolvedValue(0),
  query: jest.fn().mockResolvedValue([{ "?column?": 1 }]),
  ...overrides,
});

const makeQueueMock = () => ({
  getWaitingCount: jest.fn().mockResolvedValue(0),
  getActiveCount: jest.fn().mockResolvedValue(1),
  getDelayedCount: jest.fn().mockResolvedValue(0),
  getFailedCount: jest.fn().mockResolvedValue(0),
  getJobs: jest.fn().mockResolvedValue([]),
  // NETOPT-5④: checkScheduler 改用 Redis 侧聚合的 getJobCounts（不再全量物化）
  getJobCounts: jest.fn().mockResolvedValue({ wait: 0, active: 1 }),
  // A7（第二轮审计）：调度活性依据——BullMQ worker 在位数（Redis workers 集合）。
  getWorkersCount: jest.fn().mockResolvedValue(1),
});

describe("HealthService", () => {
  let service: HealthService;
  let taskRepo: ReturnType<typeof makeRepoMock>;
  let executorRepo: ReturnType<typeof makeRepoMock>;
  let execRepo: ReturnType<typeof makeRepoMock>;
  let taskQueue: ReturnType<typeof makeQueueMock>;

  // WIKI-OPT-1: 模块装配抽为 helper——阈值/缓存配置化后，部分用例需要在
  // 构造期注入自定义 health.* 配置（HealthService 在构造器读取配置），
  // 通过 configMap 覆盖对应键；未覆盖的键回退 ConfigService.get 的第二参
  // 默认值（与生产 configuration.ts 的回退默认一致）。
  const buildService = async (
    configMap: Record<string, unknown> = {},
  ): Promise<HealthService> => {
    const module = await Test.createTestingModule({
      providers: [
        HealthService,
        { provide: getRepositoryToken(Task), useValue: taskRepo },
        { provide: getRepositoryToken(Executor), useValue: executorRepo },
        { provide: getRepositoryToken(TaskExecution), useValue: execRepo },
        { provide: "BullQueue_task-queue", useValue: taskQueue },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string, def?: unknown) =>
              key in configMap ? configMap[key] : def,
            ),
          },
        },
      ],
    }).compile();
    return module.get(HealthService);
  };

  beforeEach(async () => {
    taskRepo = makeRepoMock();
    executorRepo = makeRepoMock();
    execRepo = makeRepoMock();
    taskQueue = makeQueueMock();
    mockRedisFlags.isOpen = false;
    mockRedisQuit.mockReset().mockResolvedValue("OK");
    mockRedisDestroy.mockReset();
    service = await buildService();
  });

  describe("checkDatabase", () => {
    it("returns healthy when SELECT 1 succeeds", async () => {
      taskRepo.query.mockResolvedValue([{ "?column?": 1 }]);
      const result = await service.checkDatabase();
      expect(result.status).toBe("healthy");
      expect(taskRepo.query).toHaveBeenCalledWith("SELECT 1");
    });

    it("returns unhealthy when query throws", async () => {
      taskRepo.query.mockRejectedValue(new Error("connection refused"));
      const result = await service.checkDatabase();
      expect(result.status).toBe("unhealthy");
      expect(result.details).toContain("connection refused");
    });
  });

  describe("checkQueue", () => {
    it("returns healthy when queue counts are normal", async () => {
      const result = await service.checkQueue();
      expect(result.status).toBe("healthy");
      expect(typeof result.size).toBe("number");
    });

    it("returns degraded when failed count exceeds threshold", async () => {
      taskQueue.getFailedCount.mockResolvedValue(200);
      const result = await service.checkQueue();
      expect(result.status).toBe("degraded");
    });

    it("returns unhealthy when queue throws", async () => {
      taskQueue.getWaitingCount.mockRejectedValue(new Error("Bull down"));
      const result = await service.checkQueue();
      expect(result.status).toBe("unhealthy");
    });
  });

  describe("checkExecutors", () => {
    it("returns degraded when no executors are registered", async () => {
      executorRepo.count.mockResolvedValue(0);
      const result = await service.checkExecutors();
      expect(result.status).toBe("degraded");
      expect(result.totalCount).toBe(0);
    });

    it("returns unhealthy when all executors are offline", async () => {
      // count(where) counts online; count() with no args is the total
      executorRepo.count.mockImplementation((opts?: unknown) => (opts ? 0 : 2));
      const result = await service.checkExecutors();
      expect(result.status).toBe("unhealthy");
      expect(result.onlineCount).toBe(0);
    });

    it("returns healthy when majority of executors are online", async () => {
      executorRepo.count.mockImplementation((opts?: unknown) => (opts ? 2 : 3));
      const result = await service.checkExecutors();
      expect(result.status).toBe("healthy");
      expect(result.onlineCount).toBe(2);
      expect(result.totalCount).toBe(3);
    });

    it("returns degraded when fewer than 50% of executors are online", async () => {
      executorRepo.count.mockImplementation((opts?: unknown) => (opts ? 1 : 3));
      const result = await service.checkExecutors();
      expect(result.status).toBe("degraded");
    });

    it("returns unhealthy with zeroed counts when the executor repo throws", async () => {
      executorRepo.count.mockRejectedValue(new Error("executors db down"));
      const result = await service.checkExecutors();
      expect(result.status).toBe("unhealthy");
      expect(result.onlineCount).toBe(0);
      expect(result.totalCount).toBe(0);
      expect(result.details).toContain("executors db down");
    });
  });

  describe("checkTasks", () => {
    it("returns task counts correctly", async () => {
      // count(where) counts active tasks; count() with no args is the total
      taskRepo.count.mockImplementation((opts?: unknown) => (opts ? 2 : 3));
      execRepo.count.mockResolvedValue(1);

      const result = await service.checkTasks();
      expect(result.status).toBe("healthy");
      expect(result.activeCount).toBe(2);
      expect(result.totalCount).toBe(3);
      expect(result.runningCount).toBe(1);
    });

    it("returns unhealthy with zeroed counts when the task repo throws", async () => {
      taskRepo.count.mockRejectedValue(new Error("tasks db down"));
      const result = await service.checkTasks();
      expect(result.status).toBe("unhealthy");
      expect(result.activeCount).toBe(0);
      expect(result.totalCount).toBe(0);
      expect(result.runningCount).toBe(0);
      expect(result.details).toContain("tasks db down");
    });
  });

  describe("checkScheduler", () => {
    // NETOPT-5④: 改用 getJobCounts 聚合统计，不再 getJobs 全量物化
    it("uses getJobCounts and reports the wait+active total", async () => {
      taskQueue.getJobCounts.mockResolvedValue({ wait: 2, active: 0 });
      const result = await service.checkScheduler();
      expect(taskQueue.getJobCounts).toHaveBeenCalledWith("wait", "active");
      expect(result.status).toBe("healthy");
      expect(result.details).toContain("2 jobs");
      // A7: details 如实标注语义边界——不含调度循环 tick 节奏测量
      expect(result.details).toContain("tick cadence is not measured");
    });

    // A7（第二轮审计）：worker 全部掉线时不得再报 healthy（此前只读队列计数，
    // Redis 可达就绿，而此刻入队执行永远不会被拾取）。
    it("returns unhealthy when no BullMQ worker is connected (A7)", async () => {
      taskQueue.getWorkersCount.mockResolvedValue(0);
      const result = await service.checkScheduler();
      expect(result.status).toBe("unhealthy");
      expect(result.details).toContain("No BullMQ worker");
    });

    it("tolerates null count fields from BullMQ (redis-side aggregation)", async () => {
      taskQueue.getJobCounts.mockResolvedValue({ wait: null, active: null });
      const result = await service.checkScheduler();
      expect(result.status).toBe("healthy");
      expect(result.details).toContain("0 jobs");
    });

    it("returns unhealthy when getJobCounts throws", async () => {
      taskQueue.getJobCounts.mockRejectedValue(new Error("queue error"));
      const result = await service.checkScheduler();
      expect(result.status).toBe("unhealthy");
      expect(result.details).toContain("queue error");
    });

    it("returns unhealthy when getWorkersCount throws", async () => {
      taskQueue.getWorkersCount.mockRejectedValue(new Error("workers error"));
      const result = await service.checkScheduler();
      expect(result.status).toBe("unhealthy");
      expect(result.details).toContain("workers error");
    });
  });

  // R-25（DEEP_REVIEW 0ef3bbe）：公开健康端点不得暴露 executor 在线数、
  // 队列深度、任务计数等内部运维指标——只返回 status + timestamp。
  describe("getPublicHealth (R-25)", () => {
    it("returns only status and timestamp, no sensitive fields", async () => {
      taskRepo.count.mockImplementation((opts?: unknown) => (opts ? 2 : 3));
      execRepo.count.mockResolvedValue(1);
      executorRepo.count.mockImplementation((opts?: unknown) => (opts ? 3 : 3));
      taskQueue.getFailedCount.mockResolvedValue(0);
      taskQueue.getWaitingCount.mockResolvedValue(0);

      const result = await service.getPublicHealth();

      expect(result).toEqual({
        status: expect.any(String),
        timestamp: expect.any(String),
      });
      // 断言不包含任何敏感字段
      expect(result).not.toHaveProperty("services");
      expect(result).not.toHaveProperty("metrics");
      expect(result).not.toHaveProperty("components");
      expect(result).not.toHaveProperty("onlineExecutors");
      expect(result).not.toHaveProperty("queueSize");
      expect(result).not.toHaveProperty("totalExecutors");
    });

    it("returns degraded status when components are degraded", async () => {
      executorRepo.count.mockImplementation((opts?: unknown) => (opts ? 1 : 3));

      const result = await service.getPublicHealth();

      expect(result.status).toBe("degraded");
      expect(result).not.toHaveProperty("services");
    });

    it("propagates unhealthy status", async () => {
      taskRepo.count.mockRejectedValue(new Error("db down"));

      const result = await service.getPublicHealth();

      expect(result.status).toBe("unhealthy");
      expect(result).not.toHaveProperty("metrics");
    });
  });

  // WIKI-OPT-1: 单项检查异常不得击穿 getFullHealth（此前 checkTasks/
  // checkExecutors 无 try/catch，任一 reject 会让整体 Promise.all 拒绝）。
  describe("getFullHealth failure isolation", () => {
    it("resolves unhealthy and aggregates a tasks component when checkTasks fails", async () => {
      taskRepo.count.mockRejectedValue(new Error("tasks db down"));

      const result = await service.getFullHealth();

      expect(result.status).toBe("unhealthy");
      expect(result.services.tasks.status).toBe("unhealthy");
      expect(result.services.tasks.details).toContain("tasks db down");
      expect(result.services.tasks.totalCount).toBe(0);
      const tasksComponent = result.components.find((c) => c.name === "tasks");
      expect(tasksComponent).toBeDefined();
      expect(tasksComponent?.status).toBe("unhealthy");
      expect(tasksComponent?.message).toContain("tasks db down");
      // metrics 用归零后的计数，而非 undefined
      expect(result.metrics.totalTasks).toBe(0);
      expect(result.metrics.activeTasks).toBe(0);
    });

    it("resolves unhealthy when checkExecutors fails", async () => {
      executorRepo.count.mockRejectedValue(new Error("executors db down"));

      const result = await service.getFullHealth();

      expect(result.status).toBe("unhealthy");
      expect(result.services.executors.status).toBe("unhealthy");
      expect(result.services.executors.details).toContain("executors db down");
      const executorsComponent = result.components.find(
        (c) => c.name === "executors",
      );
      expect(executorsComponent?.status).toBe("unhealthy");
    });

    it("aggregates all six checks (including tasks) into components on the healthy path", async () => {
      taskRepo.count.mockImplementation((opts?: unknown) => (opts ? 2 : 3));
      execRepo.count.mockResolvedValue(1);
      executorRepo.count.mockImplementation((opts?: unknown) => (opts ? 3 : 3));

      const result = await service.getFullHealth();

      expect(result.status).toBe("healthy");
      expect(result.services.tasks).toEqual({
        status: "healthy",
        activeCount: 2,
        totalCount: 3,
        runningCount: 1,
      });
      expect(result.components.map((c) => c.name)).toEqual([
        "database",
        "redis",
        "queue",
        "executors",
        "tasks",
        "scheduler",
        // PLAN-OBSERVABILITY §5.1：磁盘 / 堆水位
        "disk",
        "memory",
      ]);
    });
  });

  // PLAN-OBSERVABILITY §5.1（2026-10-17 优化计划轮）：磁盘 / 堆水位检查。
  //
  // 为什么值得一组独立用例：这两个检查的价值全在**边界判定**与**未知态
  // 不谎报健康**上。盘满/堆满在真机上无法按需复现，只能靠这里钉住：
  //   · 阈值分档（85 degraded / 95 unhealthy）方向正确；
  //   · statfs 抛错 → degraded（未知 ≠ 健康），不是 healthy；
  //   · 分母用 V8 heap_size_limit 而非 os.totalmem（容器内才有意义）。
  describe("checkDisk (PLAN-OBSERVABILITY §5.1)", () => {
    const MB = 1024 * 1024;

    /** 造一个 statfs 返回值：totalMb 总容量，usedPercent 已用百分比。 */
    const statfsOf = (totalMb: number, usedPercent: number) => {
      const bsize = 4096;
      const blocks = (totalMb * MB) / bsize;
      const availBlocks = Math.round((blocks * (100 - usedPercent)) / 100);
      return { blocks, bsize, bavail: availBlocks, bfree: availBlocks };
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it("returns healthy below the degraded threshold", async () => {
      jest
        .spyOn(fs, "statfs")
        .mockResolvedValue(statfsOf(1000, 50) as unknown as never);
      const result = await service.checkDisk();
      expect(result.status).toBe("healthy");
      expect(result.usedPercent).toBeCloseTo(50, 0);
    });

    it("returns degraded at/above 85% and unhealthy at/above 95%", async () => {
      jest
        .spyOn(fs, "statfs")
        .mockResolvedValue(statfsOf(1000, 85) as unknown as never);
      expect((await service.checkDisk()).status).toBe("degraded");

      jest
        .spyOn(fs, "statfs")
        .mockResolvedValue(statfsOf(1000, 95) as unknown as never);
      const critical = await service.checkDisk();
      expect(critical.status).toBe("unhealthy");
      // 文案必须点名"写入会失败"——运维要能直接从探针响应判断处置优先级
      expect(critical.details).toContain("fail to write");
    });

    it("returns degraded (never healthy) when statfs throws — unknown is not healthy", async () => {
      jest
        .spyOn(fs, "statfs")
        .mockRejectedValue(new Error("ENOSYS: statfs not supported"));
      const result = await service.checkDisk();
      expect(result.status).toBe("degraded");
      expect(result.details).toContain("ENOSYS");
      // 读不到水位时不得臆造数值
      expect(result.usedPercent).toBeUndefined();
    });

    it("thresholds follow configuration", async () => {
      const custom = await buildService({
        "health.diskUsageDegradedPercent": 10,
        "health.diskUsageUnhealthyPercent": 20,
      });
      jest
        .spyOn(fs, "statfs")
        .mockResolvedValue(statfsOf(1000, 50) as unknown as never);
      expect((await custom.checkDisk()).status).toBe("unhealthy");
    });
  });

  describe("checkMemory (PLAN-OBSERVABILITY §5.1)", () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** 伪造 V8 堆上限 + 已用量（process.memoryUsage 与 getHeapStatistics 同改）。 */
    const mockHeap = (usedBytes: number, limitBytes: number) => {
      jest
        .spyOn(process, "memoryUsage")
        .mockReturnValue({ heapUsed: usedBytes } as NodeJS.MemoryUsage);
      jest
        .spyOn(v8, "getHeapStatistics")
        .mockReturnValue({ heap_size_limit: limitBytes } as never);
    };

    it("returns healthy well below the threshold", () => {
      mockHeap(100 * 1024 * 1024, 1024 * 1024 * 1024);
      const result = service.checkMemory();
      expect(result.status).toBe("healthy");
      expect(result.heapUsedPercent).toBeCloseTo(9.8, 0);
    });

    it("returns degraded at 85% and unhealthy at 95%", () => {
      mockHeap(850 * 1024 * 1024, 1000 * 1024 * 1024);
      expect(service.checkMemory().status).toBe("degraded");

      mockHeap(960 * 1024 * 1024, 1000 * 1024 * 1024);
      const critical = service.checkMemory();
      expect(critical.status).toBe("unhealthy");
      expect(critical.details).toContain("OOM kill is imminent");
    });

    it("uses the V8 heap limit as the denominator, not total system memory", () => {
      // 容器限 512MB、宿主 32GB 的场景：若误用 os.totalmem 作分母，
      // 400MB 已用会被算成 ~1%，永远不告警。
      mockHeap(400 * 1024 * 1024, 512 * 1024 * 1024);
      const result = service.checkMemory();
      expect(result.heapUsedPercent).toBeCloseTo(78.1, 0);
      expect(result.status).toBe("healthy"); // < 85
    });

    it("returns degraded (never healthy) when the heap limit is unreadable", () => {
      jest
        .spyOn(v8, "getHeapStatistics")
        .mockReturnValue({ heap_size_limit: 0 } as never);
      const result = service.checkMemory();
      expect(result.status).toBe("degraded");
      expect(result.heapUsedPercent).toBeUndefined();
    });
  });

  describe("readiness stays core-dependency-only (PLAN-OBSERVABILITY §5.1)", () => {
    it("does not consult disk/memory — a full disk must not pull traffic", async () => {
      const statfsSpy = jest
        .spyOn(fs, "statfs")
        .mockRejectedValue(new Error("ENOSYS"));
      const result = await service.getReadiness();
      expect(result.status).toBe("ready");
      expect(result.checks.map((c) => c.name)).toEqual(["database", "redis"]);
      expect(statfsSpy).not.toHaveBeenCalled();
      jest.restoreAllMocks();
    });
  });

  // WIKI-OPT-1: 判定阈值配置化（health.* 节）——改配置值须改变判定结果。
  describe("configurable thresholds", () => {
    it("queue degraded judgment follows the configured failed threshold", async () => {
      taskQueue.getFailedCount.mockResolvedValue(50);

      // 默认阈值 100 → 50 个 failed 仍 healthy
      const defaultResult = await service.checkQueue();
      expect(defaultResult.status).toBe("healthy");

      // 阈值降到 10 → 同样的积压判为 degraded
      service = await buildService({ "health.queueFailedMax": 10 });
      const tunedResult = await service.checkQueue();
      expect(tunedResult.status).toBe("degraded");
      expect(tunedResult.details).toContain("High queue backlog");
    });

    it("executor degraded judgment follows the configured online ratio minimum", async () => {
      executorRepo.count.mockImplementation((opts?: unknown) => (opts ? 1 : 3));

      // 默认比例下限 0.5 → 1/3 在线判为 degraded
      const defaultResult = await service.checkExecutors();
      expect(defaultResult.status).toBe("degraded");

      // 下限放宽到 0.2 → 1/3 在线判为 healthy
      service = await buildService({ "health.executorOnlineRatioMin": 0.2 });
      const tunedResult = await service.checkExecutors();
      expect(tunedResult.status).toBe("healthy");
    });
  });

  // WIKI-OPT-1: getFullHealth 短 TTL 缓存（health.cacheTtlMs，默认 0=关闭）；
  // live/ready 探针（getReadiness）不缓存。
  describe("full health cache (HEALTH_CACHE_TTL_MS)", () => {
    it("does not cache by default: every call recomputes", async () => {
      await service.getFullHealth();
      await service.getFullHealth();
      expect(taskQueue.getWaitingCount).toHaveBeenCalledTimes(2);
    });

    it("serves the cached response within the TTL window", async () => {
      service = await buildService({ "health.cacheTtlMs": 60000 });

      const first = await service.getFullHealth();
      expect(taskQueue.getWaitingCount).toHaveBeenCalledTimes(1);

      const second = await service.getFullHealth();
      expect(taskQueue.getWaitingCount).toHaveBeenCalledTimes(1);
      expect(second).toBe(first);
    });

    it("recomputes once the TTL window has elapsed", async () => {
      service = await buildService({ "health.cacheTtlMs": 1 });

      await service.getFullHealth();
      await new Promise((resolve) => setTimeout(resolve, 5));
      await service.getFullHealth();

      expect(taskQueue.getWaitingCount).toHaveBeenCalledTimes(2);
    });

    it("never caches readiness checks even when the cache is enabled", async () => {
      service = await buildService({ "health.cacheTtlMs": 60000 });

      await service.getReadiness();
      await service.getReadiness();

      expect(taskRepo.query).toHaveBeenCalledTimes(2);
    });
  });

  // ============================================================================
  // NETOPT-5②/④: redis TLS 透传 + 公开拨测缓存。
  // ============================================================================
  describe("redis client TLS passthrough (NETOPT-5②)", () => {
    it("passes socket.tls + rejectUnauthorized when redis.tls=true", async () => {
      await buildService({
        "redis.tls": true,
        "redis.tlsRejectUnauthorized": false,
      });
      const mocked = jest.mocked(createClient);
      const lastCall = mocked.mock.calls[mocked.mock.calls.length - 1][0] as {
        socket?: { tls?: boolean; rejectUnauthorized?: boolean };
      };
      expect(lastCall.socket).toEqual({
        tls: true,
        rejectUnauthorized: false,
      });
    });

    it("rejectUnauthorized defaults to true (self-signed must opt out explicitly)", async () => {
      await buildService({ "redis.tls": true });
      const mocked = jest.mocked(createClient);
      const lastCall = mocked.mock.calls[mocked.mock.calls.length - 1][0] as {
        socket?: { tls?: boolean; rejectUnauthorized?: boolean };
      };
      expect(lastCall.socket).toEqual({ tls: true, rejectUnauthorized: true });
    });

    it("builds a plain (no socket override) client when redis.tls is off", async () => {
      await buildService({});
      const mocked = jest.mocked(createClient);
      const lastCall = mocked.mock.calls[mocked.mock.calls.length - 1][0] as {
        socket?: unknown;
      };
      expect(lastCall.socket).toBeUndefined();
    });
  });

  // ============================================================================
  // ARCH-008: 健康检查 Redis 客户端**必须**注册 error 监听器。
  //
  // 这是本仓最严重的一次生产事故的根因锁定测试：node-redis 的
  // `RedisClient extends EventEmitter`，而 EventEmitter 在**无 'error'
  // 监听器**时 `emit('error')` 会直接 throw。socket 一断即变成进程级
  // uncaughtException → main.ts gracefulFatalShutdown → exit(1)，整个
  // admin-api 消失（生产实测两次全站 502）。
  //
  // 为什么只有此处致命（另两处 ioredis 客户端同样"忘了挂"却没事）：ioredis
  // 自带 silentEmit 保护——无监听器时只 console.error 后返回、不 throw；
  // node-redis 没有这层保护。故本断言不可省。
  // ============================================================================
  describe("ARCH-008: redis error listener (进程级存活红线)", () => {
    it("构造时注册 'error' 监听器（缺它 = Redis 抖动即整实例退出）", async () => {
      mockRedisOn.mockClear();
      await buildService({});
      const errorRegistrations = mockRedisOn.mock.calls.filter(
        (c) => c[0] === "error",
      );
      expect(errorRegistrations).toHaveLength(1);
      expect(typeof errorRegistrations[0][1]).toBe("function");
    });

    it("监听器本身不抛——回调可安全接收 Error（否则等于没挂）", async () => {
      mockRedisOn.mockClear();
      await buildService({});
      const handler = mockRedisOn.mock.calls.find(
        (c) => c[0] === "error",
      )?.[1] as (err: Error) => void;
      // 真实场景：socket 断开时 node-redis 传入一个 Error。回调必须吞掉它，
      // 而不是二次抛出（那会让"已挂监听器"形同虚设）。
      expect(() => handler(new Error("socket closed"))).not.toThrow();
    });

    it("EventEmitter 无监听器时 emit('error') 确实会 throw（根因成立的证明）", () => {
      // 直接用原生 EventEmitter 证明机制，不依赖对 node-redis 内部行为的假设：
      // 这是"没挂监听器 → 进程崩溃"这条因果链的最小复现。
      const bare = new EventEmitter();
      expect(() => bare.emit("error", new Error("boom"))).toThrow("boom");
      // 挂了监听器之后不再抛——正是本修复的作用
      const guarded = new EventEmitter();
      guarded.on("error", () => undefined);
      expect(() => guarded.emit("error", new Error("boom"))).not.toThrow();
    });
  });

  describe("public health cache (NETOPT-5④, HEALTH_PUBLIC_CACHE_TTL_MS)", () => {
    it("caches the status/timestamp projection by default (5s window)", async () => {
      const first = await service.getPublicHealth();
      const second = await service.getPublicHealth();
      // 第二次命中缓存：DB SELECT 1 只跑一次
      expect(taskRepo.query).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
      // R-25 语义不变：仍只有 status + timestamp
      expect(Object.keys(second).sort()).toEqual(["status", "timestamp"]);
    });

    it("recomputes after the public TTL window elapses", async () => {
      service = await buildService({ "health.publicCacheTtlMs": 1 });
      await service.getPublicHealth();
      await new Promise((resolve) => setTimeout(resolve, 5));
      await service.getPublicHealth();
      expect(taskRepo.query).toHaveBeenCalledTimes(2);
    });

    it("can be disabled with publicCacheTtlMs=0 (recomputes every call)", async () => {
      service = await buildService({ "health.publicCacheTtlMs": 0 });
      await service.getPublicHealth();
      await service.getPublicHealth();
      expect(taskRepo.query).toHaveBeenCalledTimes(2);
    });
  });

  // R282：S0 15s 强退根因——health-check node-redis 客户端此前没有停机收口。
  // 真栈实测：探活过 /api/health 后 SIGTERM，Nest 全部 hook ~10ms 完成，但该
  // TCP socket 仍挂在事件循环上，15s 后 ShutdownGuard forcing exit(1)。
  describe("R282: onModuleDestroy 收口 health-check Redis 客户端", () => {
    it("open client → 调 quit，成功后不再 destroy", async () => {
      mockRedisFlags.isOpen = true;
      await service.onModuleDestroy();
      expect(mockRedisQuit).toHaveBeenCalledTimes(1);
      expect(mockRedisDestroy).not.toHaveBeenCalled();
    });

    it("已关闭 client → 不调 quit，直接 destroy 兜底", async () => {
      mockRedisFlags.isOpen = false;
      await service.onModuleDestroy();
      expect(mockRedisQuit).not.toHaveBeenCalled();
      expect(mockRedisDestroy).toHaveBeenCalledTimes(1);
    });

    it("quit 失败 → 只 warn 并 destroy，不向上抛（不阻断其它模块停机）", async () => {
      mockRedisFlags.isOpen = true;
      mockRedisQuit.mockRejectedValueOnce(new Error("redis down"));
      await expect(service.onModuleDestroy()).resolves.toBeUndefined();
      expect(mockRedisDestroy).toHaveBeenCalledTimes(1);
    });

    it("quit 超过 1s 未返回 → 有界超时后 destroy（Redis 挂死不能拖住停机）", async () => {
      jest.useFakeTimers();
      try {
        mockRedisFlags.isOpen = true;
        mockRedisQuit.mockImplementationOnce(
          () => new Promise(() => undefined),
        );
        const pending = service.onModuleDestroy();
        await jest.advanceTimersByTimeAsync(1_000);
        await pending;
        expect(mockRedisDestroy).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
