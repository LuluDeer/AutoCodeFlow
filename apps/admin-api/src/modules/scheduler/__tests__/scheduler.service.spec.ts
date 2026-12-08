import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { getQueueToken } from "@nestjs/bullmq";
import {
  SchedulerService,
  computeTriggerDedupTtlMs,
  computeMisfireThresholdMs,
  taskTriggerFingerprint,
  SCHEDULER_RECONCILE_EVERY,
  TRIGGER_DEDUP_MIN_TTL_MS,
  TRIGGER_DEDUP_JITTER_BUFFER_MS,
  ACTIVE_TASK_PAGE_SIZE,
  MUTEX_WAKE_PAGE_SIZE,
  SCHEDULER_LEADER_VERIFY_MAX_FAILURES,
  SCHEDULER_LEADER_VERIFY_MS,
  SCHEDULER_LEADER_TTL_MS,
  SCHEDULER_LEADER_RETRY_MS,
} from "../scheduler.service";
// A4: 入队 priority 断言需要与实现同一方向换算（util 映射表另有专属单测）。
import { toBullPriority } from "../../../common/utils/task-priority.util";
import { SchedulerMetricsService } from "../scheduler-metrics.service";
import {
  Task,
  TaskStatus,
  TaskTriggerType,
  BlockStrategy,
  MisfireStrategy,
  TaskPriority,
} from "../../task/entities/task.entity";
import {
  TaskExecution,
  ExecutionStatus,
  ExecutionFailureReason,
} from "../../task/entities/task-execution.entity";
import {
  Executor,
  ExecutorStatus,
} from "../../executor/entities/executor.entity";
import * as fs from "node:fs";
import * as path from "node:path";
import { DataSource, In, getMetadataArgsStorage } from "typeorm";
// correctness #3 根治（阶段 ①）：迁移与实体列的逐字契约断言（见本文件末尾的
// "broadcastTargetIds column" 分组——该列的唯一第一读者就是本文件的 sweep 用例）。
import { AddBroadcastTargetIds1790000000202 } from "../../../migrations/1790000000202-AddBroadcastTargetIds";
import * as nodeCron from "node-cron";
import { ConfigService } from "@nestjs/config";
import { RedisLockService } from "../../../common/services/redis-lock.service";
import { ExecutorService } from "../../executor/executor.service";
// correctness #4：超时桶动作分布指标（recordRuntime，纯内存计数）。
import {
  getRuntimeCountersSnapshot,
  resetRuntimeMetrics,
} from "../../metrics/runtime-metrics-entry";
import { RUNTIME_COUNTERS } from "../../metrics/runtime-metrics";

const mockRepo = () => ({
  // N-14：闸门（block-strategy-gate）用 find 拉在跑/排队执行，默认空=无阻塞
  find: jest.fn().mockResolvedValue([]),
  findOne: jest.fn(),
  save: jest.fn(),
  create: jest.fn(),
  findBy: jest.fn(),
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  // R126-A1: 触发去重的**权威**是 DB 条件 claim（claimTaskTrigger），每条入队路径
  // 都会走一次条件 UPDATE。默认「领取成功」，需要竞争语义的用例自行 override。
  createQueryBuilder: jest.fn(() => makeUpdateQb({ affected: 1 })),
  // R1 阶段 1 · 1-C：补偿前的「窗口内是否已有执行」查询（hasExecutionInWindow）。
  // 默认 0 = 窗口内无执行 ⇒ 补偿照常进行（既有用例逐字不变）。
  count: jest.fn().mockResolvedValue(0),
});

const mockQueue = () => ({
  add: jest.fn().mockResolvedValue({ id: "job-1" }),
  getJobCounts: jest.fn().mockResolvedValue({
    waiting: 0,
    active: 0,
    delayed: 0,
    failed: 0,
    completed: 0,
  }),
});

const mockRedisLock = () => ({
  acquireLock: jest.fn(),
  extendLock: jest.fn().mockResolvedValue(true),
  releaseLock: jest.fn().mockResolvedValue(true),
  // correctness #3 阶段 ④：广播槽位释放的一次性闸（与回调侧共用键）。
  // 默认"抢到" ⇒ 既有用例的释放语义逐字节不变。
  setIfAbsent: jest.fn().mockResolvedValue(true),
});

// P2: stale sweep 重试兑现所需的 ExecutorService 协作面。默认"预算未耗尽、
// kill/重试均成功"，各用例按需 override。
const mockExecutorService = () => ({
  hasRetryBudget: jest.fn().mockReturnValue(true),
  notifyExecutorKill: jest.fn().mockResolvedValue(undefined),
  scheduleRetryAfterRecovery: jest.fn().mockResolvedValue(undefined),
  // correctness #3 根治（阶段 ④）：广播行恢复时按**目标 id**释放广播占坑
  // （减 broadcastReservedCount，而不是 runningTaskCount——广播占坑当初就是按
  // id 加在那一列上的）。
  releaseBroadcastSlotById: jest.fn().mockResolvedValue(undefined),
});

// P2: STALE_RECOVERY_RETRY_ENABLED 开关。get 缺省返回 undefined → 服务侧按
// 默认开启处理；关闭用例 override 为 false。
const mockConfigService = () => ({
  get: jest.fn(),
});

const mockDataSource = () => ({
  createQueryBuilder: jest.fn(() => ({
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    returning: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ affected: 1 }),
  })),
  // CONSISTENCY-02: recoverStaleExecutions 活性探测经 getRepository(Executor).find
  // 批量查在线执行器。默认返回空集（等价"无在线执行器上报"→ 维持既有恢复），
  // 需要探测语义的用例各自 override getRepository。
  getRepository: jest.fn(() => ({
    find: jest.fn().mockResolvedValue([]),
  })),
  transaction: jest.fn(),
  // S3-C5：运维诊断查询（事务外）默认返回空集（无被拒绝收尾）。
  query: jest.fn(async () => []),
});

/**
 * A6b：构造 node-cron 的 **TaskContext**（cron 回调的第 1 个实参）。
 *
 * 为什么必须有：`scheduleOne` 的 cron 回调签名是 `(ctx) => ...`——`ctx.date` 是
 * **该落点时刻本身**（A6b 的跳过判定要用它）。既有用例此前以 `callback()` 无参
 * 调用，service 里为此曾挂一个「缺省 ctx ⇒ 用 now 兜底」的分支（`fireTimeFallback`）。
 * 那个分支在生产**不可达**（node-cron 的 `createContext` 恒传 ctx），留着会让
 * 后来者以为存在「无 ctx 的真实路径」⇒ 已删除，测试改为**如实传 ctx**。
 *
 * `date` 按分钟对齐（= node-cron 落点的真实形态：秒/毫秒恒 0）。
 */
const cronCtx = (date?: Date): { date: Date } => ({
  date: date ?? new Date(Math.floor(Date.now() / 60_000) * 60_000),
});

const makeTask = (overrides: Partial<Task> = {}): Task =>
  ({
    id: "task-1",
    name: "Test Task",
    status: TaskStatus.ACTIVE,
    triggerType: TaskTriggerType.CRON,
    cronExpression: "* * * * *",
    fixedRate: null,
    blockStrategy: BlockStrategy.SERIAL,
    misfireStrategy: MisfireStrategy.IGNORE,
    maxRetry: 3,
    retryDelay: 5,
    priority: 2,
    params: {},
    currentVersion: 1,
    lastTriggerTime: null,
    ...overrides,
  }) as unknown as Task;

/** 构造 UPDATE ... RETURNING 风格的 QueryBuilder mock */
const makeUpdateQb = (result: { affected: number; raw?: unknown[] }) => {
  const qb: Record<string, jest.Mock> = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    returning: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue(result),
  };
  return qb;
};

describe("SchedulerService", () => {
  let service: SchedulerService;
  let taskRepo: ReturnType<typeof mockRepo>;
  let execRepo: ReturnType<typeof mockRepo>;
  let queue: ReturnType<typeof mockQueue>;
  let redisLockService: ReturnType<typeof mockRedisLock>;
  let dataSource: ReturnType<typeof mockDataSource>;
  let metrics: SchedulerMetricsService;
  let executorService: ReturnType<typeof mockExecutorService>;
  let configService: ReturnType<typeof mockConfigService>;

  const makeLeader = async () => {
    redisLockService.acquireLock.mockResolvedValueOnce({
      key: "scheduler:leader",
      lockId: "leader-lock-id",
      ttlMs: 90000,
      released: false,
      release: jest.fn().mockResolvedValue(true),
    });
    await service.initLeaderElection();
    expect(service.getStats().isLeader).toBe(true);
  };

  /**
   * INCIDENT-2026-10-28（P1-3）：让 Leader 真的丢掉租约。
   *
   * 语义变更：单次 `extendLock → false` **不再** demote（改成连续
   * `SCHEDULER_LEADER_VERIFY_MAX_FAILURES` 次才 demote），所以这里必须把
   * 校验跑到阈值。所有"期望 demote 发生"的用例都经由本 helper，避免每处
   * 重复计数逻辑、也避免以后调阈值时漏改。
   */
  const loseLeadership = async () => {
    redisLockService.extendLock.mockResolvedValue(false);
    for (let i = 0; i < SCHEDULER_LEADER_VERIFY_MAX_FAILURES; i++) {
      await (service as any).verifyLeadership();
    }
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SchedulerService,
        SchedulerMetricsService,
        { provide: getRepositoryToken(Task), useFactory: mockRepo },
        { provide: getRepositoryToken(TaskExecution), useFactory: mockRepo },
        { provide: getQueueToken("task-queue"), useFactory: mockQueue },
        { provide: RedisLockService, useFactory: mockRedisLock },
        { provide: DataSource, useFactory: mockDataSource },
        { provide: ExecutorService, useFactory: mockExecutorService },
        { provide: ConfigService, useFactory: mockConfigService },
      ],
    }).compile();

    service = module.get<SchedulerService>(SchedulerService);
    taskRepo = module.get(getRepositoryToken(Task));
    execRepo = module.get(getRepositoryToken(TaskExecution));
    queue = module.get(getQueueToken("task-queue"));
    redisLockService = module.get(RedisLockService);
    dataSource = module.get(DataSource);
    metrics = module.get(SchedulerMetricsService);
    executorService = module.get(ExecutorService);
    configService = module.get(ConfigService);
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.clearAllMocks();
  });

  describe("leader election (TASK-006)", () => {
    it("should become leader when the leader lock is acquired", async () => {
      await makeLeader();
      expect(service.getStats().isLeader).toBe(true);
      expect(redisLockService.acquireLock).toHaveBeenCalledWith(
        "scheduler:leader",
        expect.any(Number),
      );
    });

    // NETOPT-3③: checkMisfires 此前只挂 onModuleInit——Leader failover 后
    // 新 Leader 永远不再补跑，FIRE_ONCE 错失补偿就此静默丢失。晋升瞬间
    // 必须补跑一轮 misfire 检查。
    it("NETOPT-3③: promotion (wasLeader=false -> leader) runs a misfire check", async () => {
      const misfireSpy = jest
        .spyOn(service, "checkMisfires")
        .mockResolvedValue();
      redisLockService.acquireLock.mockResolvedValueOnce({
        key: "scheduler:leader",
        lockId: "leader-lock-id",
        ttlMs: 30000,
        released: false,
        release: jest.fn().mockResolvedValue(true),
      });
      await service.initLeaderElection();
      expect(service.getStats().isLeader).toBe(true);
      await Promise.resolve(); // 让 fire-and-forget 的补跑 settle
      expect(misfireSpy).toHaveBeenCalledTimes(1);
      misfireSpy.mockRestore();
    });

    it("NETOPT-3③: re-acquiring leadership after demotion re-runs the misfire check; retention while leader does not", async () => {
      const misfireSpy = jest
        .spyOn(service, "checkMisfires")
        .mockResolvedValue();
      // 首次晋升
      await makeLeader();
      await Promise.resolve();
      expect(misfireSpy).toHaveBeenCalledTimes(1);
      // 已是 Leader 的重复竞选成功（续期路径）不再补跑
      await (service as any).tryAcquireLeadership();
      await Promise.resolve();
      expect(misfireSpy).toHaveBeenCalledTimes(1);
      misfireSpy.mockRestore();
    });

    it("stays follower when the leader lock is held by another instance", async () => {
      redisLockService.acquireLock.mockResolvedValue(null);
      await service.initLeaderElection();
      expect(service.getStats().isLeader).toBe(false);
    });

    it("degrades to leader (fail-open) when Redis throws, then re-contends later", async () => {
      redisLockService.acquireLock.mockRejectedValue(
        new Error("Redis connection down"),
      );
      await service.initLeaderElection();
      // 降级行为：调度不停摆，按 Leader 运行
      expect(service.getStats().isLeader).toBe(true);

      // Redis 恢复且锁被其他实例持有 → 让位
      redisLockService.acquireLock.mockResolvedValue(null);
      await service.initLeaderElection();
      expect(service.getStats().isLeader).toBe(false);
    });

    it("non-leader skips scan ticks: reload / checkMisfires / recoverStaleExecutions", async () => {
      redisLockService.acquireLock.mockResolvedValue(null);
      await service.initLeaderElection();

      await service.reload();
      await service.checkMisfires();
      await service.recoverStaleExecutions();

      expect(taskRepo.find).not.toHaveBeenCalled();
      expect(execRepo.find).not.toHaveBeenCalled();
      expect(service.getStats().activeTimers).toBe(0);
      expect(service.getStats().activeCronTasks).toBe(0);
    });

    it("non-leader skips scheduleOne registration but leader registers", async () => {
      redisLockService.acquireLock.mockResolvedValue(null);
      await service.initLeaderElection();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
      });
      await service.scheduleOne(task);
      expect(service.getStats().activeCronTasks).toBe(0);

      await makeLeader();
      await service.scheduleOne(task);
      expect(service.getStats().activeCronTasks).toBe(1);
    });

    it("demotes when the leader lease is lost (extendLock returns false)", async () => {
      await makeLeader();
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        fixedRate: 60,
        cronExpression: null,
      });
      await service.scheduleOne(task);
      expect(service.getStats().activeTimers).toBe(1);

      // INCIDENT-2026-10-28（P0-1）：demote 不再清空定时器——旧行为（stop 全部
      // timer）会丢失整个调度落点，正是 10-28 12:00 丢点的直接机制。
      // 现在只放弃 Leader 身份，定时器存活、重复派发交给 DB claim 判决。
      await loseLeadership();

      expect(service.getStats().isLeader).toBe(false);
      expect(service.getStats().activeTimers).toBe(1);
    });

    // INCIDENT-2026-10-28 §2.5：demote 必须清 runningTasks，否则某任务在
    // demote 瞬间卡在 set(true) 与 delete 之间时会被永久判为"仍在运行"，
    // 此后每次落点都静默跳过（旧实现靠 stop() 顺带清理，P0-1 后不再调 stop）。
    it("demote clears runningTasks so a stuck task is not wedged forever", async () => {
      await makeLeader();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 12 * * *",
      });
      await service.scheduleOne(task);

      // 模拟：某任务在 demote 瞬间正卡在回调里
      (service as any).runningTasks.set(task.id, true);
      expect((service as any).runningTasks.size).toBe(1);

      await loseLeadership();

      expect((service as any).runningTasks.size).toBe(0);
    });

    // INCIDENT-2026-10-28 §2.5：demote 递增调度代际号，让仍卡在旧回调里的
    // 触发在恢复后识别自己是上一代并放弃入队。
    it("demote bumps the schedule generation", async () => {
      await makeLeader();
      const before = (service as any).runGeneration;
      await loseLeadership();
      expect((service as any).runGeneration).toBe(before + 1);
    });

    // INCIDENT-2026-10-28（P1-3）：单次 extendLock=false 不再 demote——
    // 一次命令超时/毛刺不该升级成调度中断。需连续 N 次才判定丢锁。
    // INCIDENT-2026-10-28（P1-3）：TTL / 校验周期 / 重试间隔三者解耦。
    // 事故中 28s 冻结打穿 30s TTL；且此前校验周期 = TTL/2，导致"TTL 越长
    // 真故障切换越慢"。这里把三个值的关系钉死，防止有人改回耦合写法。
    it("leader timing constants are decoupled (TTL / verify / retry)", () => {
      // TTL 必须显著大于事故实测冻结时长（28~40s）
      expect(SCHEDULER_LEADER_TTL_MS).toBeGreaterThanOrEqual(60_000);
      // 校验周期固定，且**不等于** TTL/2（回归：耦合写法会让切换变慢）
      expect(SCHEDULER_LEADER_VERIFY_MS).toBe(15_000);
      expect(SCHEDULER_LEADER_VERIFY_MS).not.toBe(SCHEDULER_LEADER_TTL_MS / 2);
      // 丢锁后要尽快拿回
      expect(SCHEDULER_LEADER_RETRY_MS).toBeLessThanOrEqual(5_000);
      // 校验周期必须短于 TTL——否则租约到期才第一次发现，等于没校验
      expect(SCHEDULER_LEADER_VERIFY_MS).toBeLessThan(SCHEDULER_LEADER_TTL_MS);
    });

    it("a single failed lease check does NOT demote (P1-3 tolerance)", async () => {
      await makeLeader();
      redisLockService.extendLock.mockResolvedValueOnce(false);
      await (service as any).verifyLeadership();

      expect(service.getStats().isLeader).toBe(true);
      expect((service as any).leaderVerifyFailures).toBe(1);
    });

    it("demotes only after SCHEDULER_LEADER_VERIFY_MAX_FAILURES consecutive failures", async () => {
      await makeLeader();
      redisLockService.extendLock.mockResolvedValue(false);

      // 差一次时仍然在位
      for (let i = 0; i < SCHEDULER_LEADER_VERIFY_MAX_FAILURES - 1; i++) {
        await (service as any).verifyLeadership();
      }
      expect(service.getStats().isLeader).toBe(true);

      // 补上最后一次 → demote
      await (service as any).verifyLeadership();
      expect(service.getStats().isLeader).toBe(false);
    });

    it("a successful check resets the consecutive-failure counter", async () => {
      await makeLeader();
      redisLockService.extendLock.mockResolvedValueOnce(false);
      await (service as any).verifyLeadership();
      expect((service as any).leaderVerifyFailures).toBe(1);

      // 成功一次即清零，不应累积成"最终一定会 demote"
      redisLockService.extendLock.mockResolvedValueOnce(true);
      await (service as any).verifyLeadership();
      expect((service as any).leaderVerifyFailures).toBe(0);
      expect(service.getStats().isLeader).toBe(true);

      // 再失败一次仍是第 1 次
      redisLockService.extendLock.mockResolvedValueOnce(false);
      await (service as any).verifyLeadership();
      expect((service as any).leaderVerifyFailures).toBe(1);
      expect(service.getStats().isLeader).toBe(true);
    });

    it("keeps leadership when the lease check hits a redis hiccup (extendLock throws)", async () => {
      await makeLeader();
      redisLockService.extendLock.mockRejectedValue(new Error("timeout"));
      await (service as any).verifyLeadership();
      expect(service.getStats().isLeader).toBe(true);
    });

    // TASK-006 demote 语义边角：lease 校验发现锁对象已 released → 直接返回，
    // 既不 demote 也不触 EQ 探测（锁已由 onModuleDestroy 等路径主动释放）。
    it("verifyLeadership is a no-op when the lock was already released", async () => {
      const lock = {
        key: "scheduler:leader",
        lockId: "leader-lock-id",
        ttlMs: 30000,
        released: true,
        release: jest.fn().mockResolvedValue(true),
      };
      redisLockService.acquireLock.mockResolvedValueOnce(lock);
      await service.initLeaderElection();
      expect(service.getStats().isLeader).toBe(true);

      await (service as any).verifyLeadership();

      expect(redisLockService.extendLock).not.toHaveBeenCalled();
      expect(service.getStats().isLeader).toBe(true);
    });

    // fail-open 降级 Leader 让位边角：降级期间（isLeader=true 且 leaderLock 为
    // null）真实锁被其它实例拿到 → 立即 demote，避免双 Leader。
    it("degraded leader yields when another instance acquires the real lock", async () => {
      // 第一轮：Redis 抛错 → fail-open 降级为 Leader（leaderLock=null）
      redisLockService.acquireLock.mockRejectedValueOnce(
        new Error("redis down"),
      );
      await service.initLeaderElection();
      expect(service.getStats().isLeader).toBe(true);

      // 下一轮重试：Redis 恢复但锁已被其它实例持有 → 降级 Leader 必须让位
      redisLockService.acquireLock.mockResolvedValueOnce(null);
      await (service as any).tryAcquireLeadership();

      expect(service.getStats().isLeader).toBe(false);
    });

    it("only one instance wins the leader lock when two contend (redis-backed)", async () => {
      // 模拟两个实例串行竞选：Redis SET NX 保证只有一个 OK
      const results: boolean[] = [];
      redisLockService.acquireLock.mockImplementation(async () => {
        // 第一次调用成功，后续全部失败（锁已被占用）
        if (results.length === 0) {
          results.push(true);
          return {
            key: "scheduler:leader",
            lockId: "instance-a",
            ttlMs: 30000,
            released: false,
            release: jest.fn().mockResolvedValue(true),
          };
        }
        results.push(false);
        return null;
      });

      const instanceA = service;
      await instanceA.initLeaderElection();

      const moduleB: TestingModule = await Test.createTestingModule({
        providers: [
          SchedulerService,
          SchedulerMetricsService,
          { provide: getRepositoryToken(Task), useFactory: mockRepo },
          { provide: getRepositoryToken(TaskExecution), useFactory: mockRepo },
          { provide: getQueueToken("task-queue"), useFactory: mockQueue },
          { provide: RedisLockService, useFactory: mockRedisLock },
          { provide: DataSource, useFactory: mockDataSource },
          { provide: ExecutorService, useFactory: mockExecutorService },
          { provide: ConfigService, useFactory: mockConfigService },
        ],
      }).compile();
      const instanceB = moduleB.get<SchedulerService>(SchedulerService);
      try {
        await instanceB.initLeaderElection();

        expect(instanceA.getStats().isLeader).toBe(true);
        expect(instanceB.getStats().isLeader).toBe(false);

        // 只有 Leader 注册调度
        const task = makeTask({
          triggerType: TaskTriggerType.CRON,
          cronExpression: "0 * * * *",
        });
        taskRepo.find.mockResolvedValue([task]);
        await instanceA.reload();
        await instanceB.reload();
        expect(instanceA.getStats().activeCronTasks).toBe(1);
        expect(instanceB.getStats().activeCronTasks).toBe(0);
      } finally {
        instanceB.onModuleDestroy();
      }
    });
  });

  describe("claimTaskTrigger — DB conditional claim (TASK-006)", () => {
    /**
     * 构造"两个实例并发扫描"场景：Redis 锁服务不可用（两实例都走 DB claim
     * 兜底路径），数据库行级条件 UPDATE 保证只有一个实例 claim 成功。
     */
    const setupConcurrentClaim = (task: Task, winner: "first" | "second") => {
      redisLockService.acquireLock.mockRejectedValue(new Error("redis down"));
      let calls = 0;
      taskRepo.createQueryBuilder.mockImplementation(() =>
        makeUpdateQb({
          affected: (calls += 1) === (winner === "first" ? 1 : 2) ? 1 : 0,
        }),
      );
      // claim 成功后 enqueue 的正常路径
      taskRepo.findOne.mockResolvedValue(task);
      const exec = {
        id: "exec-1",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);
    };

    it("two instances claim concurrently — exactly one wins and enqueues", async () => {
      await makeLeader();
      const task = makeTask();
      setupConcurrentClaim(task, "first");

      const [resultA, resultB] = await Promise.all([
        service.enqueue(task, "cron"),
        service.enqueue({ ...task }, "cron"),
      ]);

      const winners = [resultA, resultB].filter(Boolean);
      expect(winners).toHaveLength(1);
      expect(winners[0]).toEqual(execRepo.create.mock.results[0].value);
      expect(queue.add).toHaveBeenCalledTimes(1);
    });

    it("the losing instance skips without creating any execution", async () => {
      await makeLeader();
      const task = makeTask();
      setupConcurrentClaim(task, "second");
      // 直接验证 claim 失败即跳过：条件 UPDATE 返回 affected=0
      taskRepo.createQueryBuilder.mockImplementation(() =>
        makeUpdateQb({ affected: 0 }),
      );

      const result = await service.enqueue(task, "cron");
      expect(result).toBeNull();
      expect(queue.add).not.toHaveBeenCalled();
      expect(execRepo.create).not.toHaveBeenCalled();
    });

    it("db claim UPDATE is guarded by status=ACTIVE and the trigger window", async () => {
      await makeLeader();
      const task = makeTask();
      redisLockService.acquireLock.mockRejectedValue(new Error("redis down"));
      // R126-A1: claim 现固定发生在「回读 ACTIVE 行」之后（唯一权威，与 Redis
      // 是否可用无关），因此本用例需要先让回读命中。
      taskRepo.findOne.mockResolvedValue(task);
      taskRepo.createQueryBuilder.mockImplementation(() =>
        makeUpdateQb({ affected: 0 }),
      );

      await service.enqueue(task, "cron");

      const qb = taskRepo.createQueryBuilder.mock.results[0].value;
      expect(qb.where).toHaveBeenCalledWith(
        expect.stringContaining('"status" = :status'),
        expect.objectContaining({ status: TaskStatus.ACTIVE }),
      );
      expect(qb.where).toHaveBeenCalledWith(
        expect.stringContaining('"lastTriggerTime"'),
        expect.objectContaining({ windowStart: expect.any(Date) }),
      );
      expect(qb.set).toHaveBeenCalledWith(
        expect.objectContaining({ lastTriggerTime: expect.any(Date) }),
      );
    });

    // R126-A1: 旧契约是「redis 健康时不做 db claim」——正是缺陷本身（两条路径
    // 互不相认，部分 Redis 故障时同一窗口派两次）。新契约：Redis 锁只是先手
    // 快筛，DB 条件 claim 是**与 Redis 可用性无关的唯一判决**。
    it("R126-A1: redis 健康时同样以 db claim 判决（Redis 锁只是快筛）", async () => {
      await makeLeader();
      const task = makeTask();
      redisLockService.acquireLock.mockResolvedValueOnce({
        key: `task:trigger:${task.id}`,
        lockId: "l1",
        ttlMs: 5000,
        released: false,
        release: jest.fn().mockResolvedValue(true),
      });
      taskRepo.findOne.mockResolvedValue(task);
      const exec = {
        id: "exec-1",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);

      await service.enqueue(task, "manual");
      const claimQb = taskRepo.createQueryBuilder.mock.results[0]?.value;
      expect(claimQb).toBeDefined();
      expect(claimQb.set).toHaveBeenCalledWith(
        expect.objectContaining({ lastTriggerTime: expect.any(Date) }),
      );
      expect(queue.add).toHaveBeenCalled();
      // R4-P0: the trigger dedup lock must NOT be renewed by a watchdog —
      // it is never released and its TTL is the dedup window, so renewal
      // would permanently suppress every later trigger of the task.
      expect(redisLockService.acquireLock).toHaveBeenCalledWith(
        `task:trigger:${task.id}`,
        expect.any(Number),
        { renew: false },
      );
      // ...while the leader lease keeps the default (renewing) behaviour.
      expect(redisLockService.acquireLock).toHaveBeenCalledWith(
        "scheduler:leader",
        expect.any(Number),
      );
    });

    /**
     * R126-A1（轴1 头号缺陷）：Redis 快路径与 DB claim 快路径此前**互不知情**。
     *
     * 缺陷现场：只有 acquireLock **抛错**时才走 claimTaskTrigger；Redis 正常时
     * 入队完全不读 lastTriggerTime。于是「部分 Redis 故障」（连接池耗尽 / 单次
     * 超时 / 网络抖动——不是整个 Redis 挂掉）会同时激活两条互不相认的权威：
     *   · 实例 A：acquireLock 超时 → DB 条件 claim 推进 lastTriggerTime → 入队；
     *   · 实例 B：Redis 正常 → 拿到 task:trigger:<id> 锁（A 从未持有过它）→
     *     同一去重窗口内**再入队一次**。
     * 结果：同一 tick 两次执行。也就是说跨实例去重实际由「谁先拿到 Redis 锁」
     * 单点决定，DB 侧那条条件 UPDATE 只在 Redis 全挂时才生效——两条路径不同源，
     * 等于没有单一权威（多副本下各自为政）。
     *
     * 本例用内存替身复现 tasks.lastTriggerTime 的条件 UPDATE 语义，让「第二次
     * claim 必然落空」由**状态**而非硬编码 affected=0 决定。
     */
    const installTaskCasDb = (task: Task) => {
      const state = { lastTriggerTime: task.lastTriggerTime ?? null } as {
        lastTriggerTime: Date | null;
      };
      taskRepo.createQueryBuilder.mockImplementation(() => {
        const qb = makeUpdateQb({ affected: 1 });
        let next: Date | null = null;
        let windowStart: Date | null = null;
        qb.set.mockImplementation((values: { lastTriggerTime?: Date }) => {
          next = values?.lastTriggerTime ?? null;
          return qb;
        });
        qb.where.mockImplementation(
          (_sql: string, params?: { windowStart?: Date }) => {
            if (params?.windowStart) windowStart = params.windowStart;
            return qb;
          },
        );
        qb.execute.mockImplementation(async () => {
          const available =
            state.lastTriggerTime == null ||
            (windowStart != null &&
              state.lastTriggerTime.getTime() < windowStart.getTime());
          if (available && next) state.lastTriggerTime = next;
          return { affected: available ? 1 : 0 };
        });
        return qb;
      });
      return state;
    };

    it("R126-A1: 部分 Redis 故障下同一去重窗口内只派发一次（DB claim 是唯一权威）", async () => {
      await makeLeader();
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        fixedRate: 60,
        cronExpression: null,
        timeout: 300,
      });
      const db = installTaskCasDb(task);
      taskRepo.findOne.mockResolvedValue(task);
      const exec = {
        id: "exec-1",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);

      // 实例 A：Redis 超时 → 降级到 DB 条件 claim → 领取成功 → 入队 + 推进 lastTriggerTime
      redisLockService.acquireLock.mockRejectedValueOnce(
        new Error("redis command timed out"),
      );
      const first = await service.enqueue(task, "fixed_rate");
      expect(first).toEqual(exec);
      expect(db.lastTriggerTime).not.toBeNull();

      // 实例 B：同一去重窗口内、Redis 健康（A 从未占用该 key）→ 拿到锁
      redisLockService.acquireLock.mockResolvedValueOnce({
        key: `task:trigger:${task.id}`,
        lockId: "l-b",
        ttlMs: 59_500,
        released: false,
        release: jest.fn().mockResolvedValue(true),
      });
      const second = await service.enqueue({ ...task }, "fixed_rate");

      // 去重窗口内第二次触发必须被 DB claim 拦住（当前实现会再派一次 → 红）
      expect(second).toBeNull();
      expect(queue.add).toHaveBeenCalledTimes(1);
      expect(execRepo.create).toHaveBeenCalledTimes(1);
    });

    /**
     * R126-A1 钉子：**已有**的跨路径去重守卫——checkMisfires 的 5 分钟 tick 与
     * Leader 晋升钩子（tryAcquireLeadership 里的 fire-and-forget 补跑）会重叠，
     * 两份扫描同时命中同一个 FIRE_ONCE 任务。这里用 NX 语义的内存锁守住
     * 「同一任务在去重窗口内至多一次补偿入队」——即 checkMisfires 注释
     * line 613-620 声称的「tick 与晋升钩子重叠是安全的」，此前没有用例覆盖。
     */
    it("R126-A1 钉子: 晋升钩子与 cron tick 重叠扫描同一 FIRE_ONCE 任务 → 只补偿一次", async () => {
      await makeLeader();
      const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
      const task = makeTask({
        cronExpression: "0 * * * *",
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime: old,
      });
      taskRepo.find.mockResolvedValue([task]);
      taskRepo.findOne.mockResolvedValue(task);
      const exec = {
        id: "exec-m",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);
      // NX 语义：同一 key 在 TTL 窗口内只放行一次
      const held = new Set<string>();
      redisLockService.acquireLock.mockImplementation(async (key: string) => {
        if (held.has(key)) return null;
        held.add(key);
        return {
          key,
          lockId: "l1",
          ttlMs: 1000,
          released: false,
          release: jest.fn().mockResolvedValue(true),
        };
      });

      await Promise.all([service.checkMisfires(), service.checkMisfires()]);

      expect(queue.add).toHaveBeenCalledTimes(1);
      expect(execRepo.save).toHaveBeenCalledTimes(1);
    });
  });

  describe("getStats", () => {
    it("should return healthy stats with zero counts initially", () => {
      const stats = service.getStats();
      expect(stats.healthy).toBe(true);
      expect(stats.activeTimers).toBe(0);
      expect(stats.activeCronTasks).toBe(0);
      expect(stats.runningTaskCount).toBe(0);
      expect(stats.totalScheduledTasks).toBe(0);
      expect(stats.uptime).toBeGreaterThanOrEqual(0);
    });
  });

  describe("stop", () => {
    it("should not throw when stopping a task that was never scheduled", () => {
      expect(() => service.stop("nonexistent")).not.toThrow();
    });
  });

  describe("onModuleDestroy", () => {
    it("should not throw when no timers or cron tasks are active", () => {
      expect(() => service.onModuleDestroy()).not.toThrow();
    });

    it("releases the leader lock on shutdown", async () => {
      const release = jest.fn().mockResolvedValue(true);
      redisLockService.acquireLock.mockResolvedValueOnce({
        key: "scheduler:leader",
        lockId: "leader-lock-id",
        ttlMs: 30000,
        released: false,
        release,
      });
      await service.initLeaderElection();
      await service.onModuleDestroy();
      expect(release).toHaveBeenCalled();
      expect(service.getStats().isLeader).toBe(false);
    });
  });

  describe("checkMisfires", () => {
    /**
     * R126-A1（轴2 钉子）：落点校验 / 周期估算必须按**任务声明的 timezone**
     * 评估壁钟，而不是进程 TZ。守的是 B-1 的时区传播：`cronHasMissedFirePoint`
     * → `lastWindowCronFireBefore(expr, now, lookback, task.timezone)` 这一跳。
     * 若有人删掉末尾的 timezone 实参，本用例会在 UTC 进程下立刻变红——此时
     * 任务把「09:00（上海）」当成「09:00（UTC）」，misfire 判定整体错 8 小时。
     *
     * 夹具：lastTriggerTime=2026-01-01T00:00:00Z，now=02:00:00Z。
     *  - Asia/Shanghai：最近落点 09:00 CST = 01:00Z ∈ (00:00Z, 02:00Z] → 有漏
     *  - UTC：          最近落点 = 2025-12-31T09:00Z（早于 lastTriggerTime）→ 无漏
     */
    it("R126-A1 钉子: 漏点判定按任务 timezone 的壁钟评估（@Cron 注册同一时区语义）", () => {
      const lastTriggerTime = new Date("2026-01-01T00:00:00Z");
      const now = new Date("2026-01-01T02:00:00Z");
      const missed = (task: Task) =>
        (service as any).cronHasMissedFirePoint(task, lastTriggerTime, now);

      expect(
        missed(
          makeTask({ cronExpression: "0 9 * * *", timezone: "Asia/Shanghai" }),
        ),
      ).toBe(true);
      // 同一表达式、同一时刻，只换时区 → 结论必须相反
      expect(
        missed(makeTask({ cronExpression: "0 9 * * *", timezone: "UTC" })),
      ).toBe(false);
    });

    // INCIDENT-2026-10-28（P2-2）：manual/api/webhook 任务没有"计划落点"，
    // computeMisfireThresholdMs 对它们恒返回 2min，导致只要 2 分钟没跑就被判
    // 一次 misfire——实测 2.4 天 12,342 条告警，真丢点被完全淹没。
    it("skips manual/webhook tasks entirely (no scheduled fire point exists)", async () => {
      await makeLeader();
      // 3 小时前触发过 → 远超 manual 的 2min 阈值
      const stale = new Date(Date.now() - 3 * 60 * 60 * 1000);
      const manualTask = makeTask({
        triggerType: TaskTriggerType.MANUAL,
        cronExpression: null,
        lastTriggerTime: stale,
      });
      taskRepo.find.mockResolvedValue([manualTask]);
      const warnSpy = jest.spyOn((service as any).logger, "warn");

      await service.checkMisfires();

      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining("Misfire detected"),
      );
    });

    it("still reports misfires for cron tasks (the filter is not a blanket skip)", async () => {
      await makeLeader();
      const stale = new Date(Date.now() - 30 * 60 * 60 * 1000);
      const cronTask = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *", // 每小时，阈值 2h
        lastTriggerTime: stale,
      });
      taskRepo.find.mockResolvedValue([cronTask]);
      const warnSpy = jest.spyOn((service as any).logger, "warn");

      await service.checkMisfires();

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("Misfire detected"),
      );
    });

    // ══════════════════════════════════════════════════════════════════════
    // INCIDENT-2026-10-28（P1-1）：落点对账。判据是「计划落点存在性」而非
    // 「距上次触发的时长」——后者对多点 cron 会随时刻漂移，正是 12:00 真丢点
    // 静默、而 03:00~08:00 误报 59 条的根因。
    // ══════════════════════════════════════════════════════════════════════
    describe("auditMissedFirePoints (P1-1)", () => {
      const runAudit = () =>
        (service as any).auditMissedFirePointsBody() as Promise<void>;

      it("最近落点已过 grace 且未触发即告警（旧判据在多点火点会静默）", async () => {
        await makeLeader();
        // 不能用固定 now（方法内部取 new Date）；也不能写死 "0 8,12,17"：
        // CI 若恰好在 08:00/12:00/17:00 UTC 的 90s grace 内跑，最近落点会
        // 被 grace 跳过，用例偶发失败。改为相对当前时刻 3 分钟前生成一个
        // 单点 cron，落点必然已过 grace，且 lastTriggerTime 在落点之前。
        const now = Date.now();
        const task = makeTask({
          triggerType: TaskTriggerType.CRON,
          cronExpression: `${new Date(now - 3 * 60 * 1000).getMinutes()} ${new Date(now - 3 * 60 * 1000).getHours()} * * *`,
          misfireStrategy: MisfireStrategy.IGNORE,
          // 上次触发早于最近落点 → 漏了
          lastTriggerTime: new Date(now - 20 * 60 * 60 * 1000),
        });
        taskRepo.find.mockResolvedValue([task]);
        const warnSpy = jest.spyOn((service as any).logger, "warn");

        await runAudit();

        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining("Scheduled fire point MISSED"),
        );
        expect(metrics.snapshot.cronSlotsMissed).toBeGreaterThan(0);
      });

      it("最近落点已触发则不告警（避免把正常任务当漏跑）", async () => {
        await makeLeader();
        // lastTriggerTime 晚于最近落点 → 没漏
        const task = makeTask({
          triggerType: TaskTriggerType.CRON,
          cronExpression: "0 * * * *",
          lastTriggerTime: new Date(Date.now() - 60 * 1000), // 1 分钟前
        });
        taskRepo.find.mockResolvedValue([task]);
        const warnSpy = jest.spyOn((service as any).logger, "warn");

        await runAudit();

        expect(warnSpy).not.toHaveBeenCalledWith(
          expect.stringContaining("Scheduled fire point MISSED"),
        );
      });

      it("维护窗口内的落点不算漏跑", async () => {
        await makeLeader();
        const nowMs = Date.now();
        const d = new Date(nowMs);
        const hh = String(d.getHours()).padStart(2, "0");
        const task = makeTask({
          triggerType: TaskTriggerType.CRON,
          cronExpression: "0 * * * *",
          lastTriggerTime: new Date(nowMs - 20 * 60 * 60 * 1000),
          // 覆盖最近落点时刻的维护窗口。
          // 注意 TaskMaintenanceWindows 本身就是数组（util 直接 Array.isArray
          // 判定），不要再包一层 { windows: [...] }。
          // start 每小时 :00 触发、end 每小时 :59 触发 → 落在窗口内。
          maintenanceWindows: [
            {
              start: `${hh} * * * *`,
              end: `${hh} 59 * * * *`,
              description: "test window",
            },
          ] as any,
        });
        taskRepo.find.mockResolvedValue([task]);
        const warnSpy = jest.spyOn((service as any).logger, "warn");

        await runAudit();

        expect(warnSpy).not.toHaveBeenCalledWith(
          expect.stringContaining("Scheduled fire point MISSED"),
        );
      });

      it("非 Leader 不执行对账", async () => {
        // 不调用 makeLeader
        const warnSpy = jest.spyOn((service as any).logger, "debug");
        await service.auditMissedFirePoints();
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining("not the scheduler leader"),
        );
      });

      it("非 cron 任务不参与对账（manual 没有计划落点）", async () => {
        await makeLeader();
        const task = makeTask({
          triggerType: TaskTriggerType.MANUAL,
          cronExpression: null,
          lastTriggerTime: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        });
        taskRepo.find.mockResolvedValue([task]);
        const warnSpy = jest.spyOn((service as any).logger, "warn");

        await runAudit();

        expect(warnSpy).not.toHaveBeenCalledWith(
          expect.stringContaining("Scheduled fire point MISSED"),
        );
      });
    });

    it("should skip tasks without lastTriggerTime", async () => {
      await makeLeader();
      const task = makeTask({ lastTriggerTime: null });
      taskRepo.find.mockResolvedValue([task]);
      await expect(service.checkMisfires()).resolves.not.toThrow();
    });

    it("should fire once for FIRE_ONCE misfire strategy", async () => {
      await makeLeader();
      const oldTime = new Date(Date.now() - 10 * 60 * 1000); // 10 min ago
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        fixedRate: 60,
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime: oldTime,
      });
      taskRepo.find.mockResolvedValue([task]);

      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      taskRepo.findOne.mockResolvedValue(task);
      execRepo.findOne.mockResolvedValue(null);
      const exec = {
        id: "exec-1",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);

      await service.checkMisfires();
      expect(queue.add).toHaveBeenCalled();
    });

    it("should ignore misfire when strategy is IGNORE", async () => {
      await makeLeader();
      const oldTime = new Date(Date.now() - 10 * 60 * 1000);
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        fixedRate: 60,
        misfireStrategy: MisfireStrategy.IGNORE,
        lastTriggerTime: oldTime,
      });
      taskRepo.find.mockResolvedValue([task]);
      await service.checkMisfires();
      expect(queue.add).not.toHaveBeenCalled();
    });

    // E-P2-R3: 旧 checkMisfires 单次 find take:10000——active 超万级时第二页
    // 任务根本不被读取，misfire 补偿静默漏行。本用例第一页给满 ACTIVE_TASK_PAGE_SIZE
    // 行、第二页再给一行，断言 find 按 id keyset 推进被再次调用（旧实现只调一次
    // find，第二页永不到达 → 红）。
    it("E-P2-R3: paginates past the first page instead of taking a fixed 10000 rows", async () => {
      await makeLeader();
      // makeLeader 晋升会触发 NETOPT-3③ 初次 misfire 检查（一次 find），清掉以
      // 只统计本用例显式调用 checkMisfires 的分页推进。
      taskRepo.find.mockClear();
      let page = 0;
      taskRepo.find.mockImplementation(async () => {
        page += 1;
        if (page === 1) {
          return Array.from({ length: ACTIVE_TASK_PAGE_SIZE }, () => ({
            id: "p1",
            lastTriggerTime: null,
          }));
        }
        // 第二页：一行无 lastTriggerTime 的任务（仅验证分页推进，不触发入队）
        return [{ id: "p2", lastTriggerTime: null }];
      });

      await service.checkMisfires();

      expect(taskRepo.find).toHaveBeenCalledTimes(2);
      const secondArgs = taskRepo.find.mock.calls[1][0] as {
        order: { id: "ASC" };
        take: number;
      };
      expect(secondArgs.order).toEqual({ id: "ASC" });
      expect(secondArgs.take).toBe(ACTIVE_TASK_PAGE_SIZE);
    });

    // ── B-1：misfire 阈值按真实周期推导——小时级 cron 不再每 5min tick 误判 ──
    it("B-1: hourly cron with a recent (10min-old) lastTriggerTime is NOT treated as misfired", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *", // 小时级
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime: new Date(Date.now() - 10 * 60 * 1000), // 10min 前
      });
      taskRepo.find.mockResolvedValue([task]);

      await service.checkMisfires();

      // 旧实现阈值恒 2min → gap=10min 误判补偿入队；新阈值 = 2×1h。
      expect(queue.add).not.toHaveBeenCalled();
    });

    it("B-1: hourly cron past 2×period IS compensated (real misfire)", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime: new Date(Date.now() - 3 * 60 * 60 * 1000), // 3h 前
      });
      taskRepo.find.mockResolvedValue([task]);
      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      taskRepo.findOne.mockResolvedValue(task);
      const exec = {
        id: "exec-1",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);

      await service.checkMisfires();

      expect(queue.add).toHaveBeenCalledTimes(1);
    });

    it("B-1: compensation is withheld when no scheduled cron fire point falls inside (lastTriggerTime, now]", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      // lastTriggerTime 在计划触达点之后 30s（本次触发已入队、lastTriggerTime
      // 已推进），但任务配置无法触达的垃圾表达式 → 最近触达反查不到 →
      // 「无法确认错失」→ 不在计划外补偿入队。
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "not-a-cron",
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime: new Date(Date.now() - 10 * 60 * 1000),
      });
      taskRepo.find.mockResolvedValue([task]);

      await service.checkMisfires();

      expect(queue.add).not.toHaveBeenCalled();
    });

    it("B-1: fixed_rate threshold semantics unchanged (2×fixedRate)", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        fixedRate: 60,
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime: new Date(Date.now() - 3 * 60 * 1000), // 3min 前：>2min 阈值
      });
      taskRepo.find.mockResolvedValue([task]);
      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      taskRepo.findOne.mockResolvedValue(task);
      const exec = {
        id: "exec-1",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);

      await service.checkMisfires();

      expect(queue.add).toHaveBeenCalledTimes(1);
    });

    // ── B-6：misfire 补偿对依赖任务补依赖闸 ──
    /**
     * R126-A1（轴1 第二处重复源）：补偿决策基于**分页扫描开始时的快照**。
     *
     * checkMisfiresBody 先把 active 任务整页读进内存（keyset 分页，页大小
     * 1000），再在扫描末尾 Promise.allSettled 入队。判定用的 lastTriggerTime
     * 是快照值；而 cron 任务的去重窗口恒为 TRIGGER_DEDUP_MIN_TTL_MS=1s（与真实
     * 周期解耦，见 computeTriggerDedupTtlMs）。于是「读快照 → 补偿入队」的滞后
     * 一旦超过 1s（万级 active 表的分页扫描远超 1s），一个**其实已经按点正常
     * 触发过**的落点会被再补偿一次：同一落点两次执行，跨实例去重锁也挡不住
     * （锁窗口只有 1s，早已过期）。
     *
     * 修法：补偿决策必须基于**决策时刻**的最新状态——入队前按主键复核一次
     * lastTriggerTime（毫秒级单行读，远小于去重窗口），陈旧快照不得直接兑现。
     */
    it("R126-A1: 快照已陈旧（落点其实已正常触发）时不得再补偿一次", async () => {
      await makeLeader();
      const stale = new Date(Date.now() - 65 * 60 * 1000); // 扫描开始时的快照
      const task = makeTask({
        cronExpression: "*/5 * * * *",
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime: stale,
      });
      taskRepo.find.mockResolvedValue([task]);
      // 决策时刻的最新行：该任务 10s 前刚被定时器正常触发过
      taskRepo.findOne.mockResolvedValue({
        ...task,
        lastTriggerTime: new Date(Date.now() - 10 * 1000),
      });
      // Redis 正常（去重锁能拿到）——否则会因锁不可用而误判为"没派发"
      redisLockService.acquireLock.mockResolvedValue({
        key: `task:trigger:${task.id}`,
        lockId: "l1",
        ttlMs: 1000,
        released: false,
        release: jest.fn().mockResolvedValue(true),
      });
      const exec = {
        id: "exec-x",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);

      await service.checkMisfires();

      expect(queue.add).not.toHaveBeenCalled();
      expect(execRepo.save).not.toHaveBeenCalled();
    });

    // ── R1 阶段 1 · 1-C：窗口内已有执行 ⇒ 视为已覆盖，不补偿 ──
    /**
     * 补上 OPEN-DECISIONS A1 的**真实缺口**。
     *
     * 上面那条 R126-A1 用例覆盖的是「补偿 vs 正常定时触发」（落点其实已被
     * 定时器跑过）——那条**已经**由「按主键复核 lastTriggerTime」修掉了。
     *
     * 本用例覆盖的是**另一条**、此前无任何幂等机制可拦的路径：
     *   ① 服务重启 / 长期无定时触发 ⇒ `lastTriggerTime` 是 2 小时前；
     *   ② 运维**手动**跑一次（`TaskService.trigger` **不写** `lastTriggerTime`）；
     *   ③ 补偿扫描判 `gap > threshold` 成立（lastTriggerTime 仍旧）；
     *   ④ 落点校验也成立（最近 cron 落点确实在 lastTriggerTime 之后）；
     *   ⑤ ⇒ 补偿入队 ⇒ **手动执行 + 补偿执行 = 同一窗口跑两次**。
     *
     * 手动路径与补偿路径不竞争（前者不写 lastTriggerTime、后者走 claim），
     * 所以「查窗口内有无执行」是唯一的根治点：把「有没有人跑过」从
     * **间接推断**（lastTriggerTime）改成**直接事实**（执行记录）。
     */
    it("R1 1-C: 窗口内已有执行（手动触发等任意来源）⇒ 不补偿", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "*/5 * * * *",
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        // 2 小时前：gap > threshold 成立
        lastTriggerTime: new Date(Date.now() - 120 * 60 * 1000),
      });
      taskRepo.find.mockResolvedValue([task]);
      // 决策时刻复核：lastTriggerTime 未被推进（手动触发不写它）
      taskRepo.findOne.mockResolvedValue(task);
      // 窗口内已存在一条执行（手动触发留下的）⇒ 视为已覆盖
      execRepo.count.mockResolvedValueOnce(1);
      redisLockService.acquireLock.mockResolvedValue({
        key: `task:trigger:${task.id}`,
        lockId: "l1",
        ttlMs: 1000,
        released: false,
        release: jest.fn().mockResolvedValue(true),
      });
      const exec = {
        id: "exec-y",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);

      await service.checkMisfires();

      expect(queue.add).not.toHaveBeenCalled();
      expect(execRepo.save).not.toHaveBeenCalled();
    });

    it("R1 1-C: 窗口内无执行 ⇒ 补偿照常进行（既有行为不变）", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "*/5 * * * *",
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime: new Date(Date.now() - 120 * 60 * 1000),
      });
      taskRepo.find.mockResolvedValue([task]);
      taskRepo.findOne.mockResolvedValue(task);
      // 窗口内无执行（两次 count 都返回 0：startTime 有值的、以及 null 的）
      execRepo.count.mockResolvedValue(0);
      redisLockService.acquireLock.mockResolvedValue({
        key: `task:trigger:${task.id}`,
        lockId: "l1",
        ttlMs: 1000,
        released: false,
        release: jest.fn().mockResolvedValue(true),
      });
      const exec = {
        id: "exec-z",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);

      await service.checkMisfires();

      expect(queue.add).toHaveBeenCalledTimes(1);
    });

    it("R1 1-C: startTime 为 null 但建行时刻在窗口内 ⇒ 也算已覆盖", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "*/5 * * * *",
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime: new Date(Date.now() - 120 * 60 * 1000),
      });
      taskRepo.find.mockResolvedValue([task]);
      taskRepo.findOne.mockResolvedValue(task);
      // 第一次 count（有 startTime 的）= 0；第二次（startTime IS NULL，按建行时刻）= 1
      execRepo.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
      redisLockService.acquireLock.mockResolvedValue({
        key: `task:trigger:${task.id}`,
        lockId: "l1",
        ttlMs: 1000,
        released: false,
        release: jest.fn().mockResolvedValue(true),
      });

      await service.checkMisfires();

      expect(queue.add).not.toHaveBeenCalled();
    });

    // ── A6：闸 3 的窗口必须收窄到「最近一个错失落点」，而不是 lastTriggerTime ──
    /**
     * 缺陷：改前闸 3 的窗口起点 = `anchor`（lastTriggerTime），而进入补偿的前提
     * 就是 `now - lastTriggerTime > threshold` ⇒ 窗口天然可长达数天。于是
     * 「停机期间**任意时刻**手工跑过一次」就把真正漏掉的计划落点静默吞掉。
     *
     * 本用例守住收窄后的口径：停机 2 天 + 期间手工执行 1 次（在**落点之前**）
     * + 落点之后无执行 ⇒ **仍必须补偿**。断言窗口起点落在最近一个 cron 落点
     * 附近（而非 2 天前），这是"手工那次不算覆盖"的唯一依据。
     */
    /**
     * A6b：被登记消耗的落点**不算漏跑** ⇒ 补偿不得把它补回来。
     *
     * 不加这一条的话：运维勾选「提前触发并消耗下一个计划点」，到点被跳过；
     * 随后 misfire 补偿扫描看到「这个落点没有执行」⇒ 把它当漏跑补派 ⇒
     * **A6b 的承诺被补偿抵消**（那一拍照跑，且用户毫不知情）。
     */
    it("A6b: 落点已被登记消耗 ⇒ 补偿不把它当漏跑（不补派）", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      // 停机 2 天 ⇒ gap 成立；最近落点 = 最近一个 */5 落点
      const lastTriggerTime = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "*/5 * * * *",
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime,
      });
      taskRepo.find.mockResolvedValue([task]);
      taskRepo.findOne.mockResolvedValue(task);
      // 登记的落点 = 最近一个落点（与补偿算出的 missedFirePoint 同一时刻）
      const missed = (service as any).lastMissedCronFirePoint(
        task,
        lastTriggerTime,
        new Date(),
      ) as Date | null;
      expect(missed).not.toBeNull();
      (task as Task).consumedFirePointAt = missed;
      // 窗口内无执行（没有 count 命中）——补偿本会照常补派
      execRepo.count.mockResolvedValue(0);

      await service.checkMisfires();

      // 补偿**没有**补派（那一拍是「被有意跳过」，不是漏跑）
      expect(queue.add).not.toHaveBeenCalled();
    });

    it("A6: 停机 2 天 + 期间手工执行过（窗口外）+ 落点未执行 ⇒ 仍补偿", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      const lastTriggerTime = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "*/5 * * * *",
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime,
      });
      taskRepo.find.mockResolvedValue([task]);
      taskRepo.findOne.mockResolvedValue(task);
      // 停机期间（2 天前）那次**手工**执行确实存在于 task_executions 里。
      // count mock 改成**时间感知**：按窗口起点判定是否落在窗口内——
      // 改前的窗口起点 = lastTriggerTime（2 天前）⇒ 那次手工执行落在窗口内
      // ⇒ count=1 ⇒ 补偿被静默吞掉（本用例失败）；改后的窗口起点 = 最近
      // 一个落点（5 分钟内）⇒ 手工那次在窗口外 ⇒ count=0 ⇒ 补偿照常。
      const manualExecStart = new Date(
        Date.now() - 2 * 24 * 60 * 60 * 1000 + 1000,
      );
      execRepo.count.mockImplementation(async (opts: any) => {
        const op = opts?.where?.startTime;
        const winStart: Date | undefined =
          op?.value instanceof Date ? op.value : undefined;
        if (!winStart) return 0;
        return manualExecStart.getTime() > winStart.getTime() ? 1 : 0;
      });
      const windowSpy = jest.spyOn(service as any, "hasExecutionInWindow");
      redisLockService.acquireLock.mockResolvedValue({
        key: `task:trigger:${task.id}`,
        lockId: "l1",
        ttlMs: 1000,
        released: false,
        release: jest.fn().mockResolvedValue(true),
      });
      const exec = {
        id: "exec-a6",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);

      await service.checkMisfires();

      // 决策路径的查询次数不变：仍然只查一次窗口（内部 2 次 count）
      expect(windowSpy).toHaveBeenCalledTimes(1);
      expect(execRepo.count).toHaveBeenCalledTimes(2);
      const windowStart = windowSpy.mock.calls[0][1] as Date;
      // 窗口起点是「最近一个错失的 cron 落点」（*/5 ⇒ 5 分钟内），不是 2 天前
      expect(windowStart.getTime()).toBeGreaterThan(
        Date.now() - 5 * 60 * 1000 - 1,
      );
      expect(windowStart.getTime()).toBeLessThanOrEqual(Date.now());
      // 关键是它**排除**了停机期间那次手工执行（此刻之前）
      expect(windowStart.getTime()).toBeGreaterThan(lastTriggerTime.getTime());
      // ⇒ 落点未被覆盖，补偿照常兑现
      expect(queue.add).toHaveBeenCalledTimes(1);
      // 计数查询仍是 2 次（第一道 count=0 落空、第二道 fallback count=0）
      expect(execRepo.count).toHaveBeenCalledTimes(2);
    });

    it("A6: 最近一个落点之后已有执行 ⇒ 不补偿（窗口起点对齐落点）", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "*/5 * * * *",
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      });
      taskRepo.find.mockResolvedValue([task]);
      taskRepo.findOne.mockResolvedValue(task);
      execRepo.count.mockResolvedValue(1);
      const windowSpy = jest.spyOn(service as any, "hasExecutionInWindow");

      await service.checkMisfires();

      const windowStart = windowSpy.mock.calls[0][1] as Date;
      expect(windowStart.getTime()).toBeGreaterThan(
        Date.now() - 5 * 60 * 1000 - 1,
      );
      // 查询次数不变（≤ 2：命中第一道 count 时短路，最多再查 startTime IS NULL 那次）
      expect(execRepo.count.mock.calls.length).toBeLessThanOrEqual(2);
      expect(queue.add).not.toHaveBeenCalled();
    });

    /**
     * A6：抑制（= 吞掉一个计划落点）必须**可见**。debug 升 warn，且按 task
     * 维度节流（`MISFIRE_SUPPRESS_WARN_DEDUP_MS` = 30 分钟）——INCIDENT-2026-10-28
     * 的教训是「告警本身会变成噪声」：同一任务连续两轮 tick 都命中闸 3 时，
     * 只允许出 1 条 warn。
     */
    it("A6: 闸 3 抑制时 warn 只出一次（按 task 去重）且含 taskId/窗口/命中执行", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "*/5 * * * *",
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      });
      taskRepo.find.mockResolvedValue([task]);
      taskRepo.findOne.mockResolvedValue(task);
      execRepo.count.mockResolvedValue(1);
      const windowSpy = jest.spyOn(service as any, "hasExecutionInWindow");
      const warnSpy = jest.spyOn((service as any).logger, "warn");
      execRepo.findOne.mockResolvedValue({
        id: "exec-hit",
        startTime: new Date(Date.now() - 60 * 1000),
        createdAt: new Date(Date.now() - 60 * 1000),
      } as unknown as TaskExecution);

      // 两轮 tick 都命中闸 3（模拟停机恢复后每 5 分钟重复命中）
      await service.checkMisfires();
      await service.checkMisfires();

      const suppressed = warnSpy.mock.calls
        .map((c) => String(c[0]))
        .filter((m) => m.includes("SUPPRESSED"));
      expect(suppressed).toHaveLength(1);
      const windowStart = windowSpy.mock.calls[0][1] as Date;
      expect(suppressed[0]).toContain(`taskId=${task.id}`);
      expect(suppressed[0]).toContain(windowStart.toISOString());
      expect(suppressed[0]).toContain("exec-hit");
      expect(queue.add).not.toHaveBeenCalled();
    });

    /**
     * A6：fixed_rate 没有可枚举的落点表 ⇒ 窗口退回**按网格推算的最近一个
     * 落点**（锚在 lastTriggerTime 上、步长 = 一个真实周期）。这里
     * fixedRate=60s ⇒ 周期 60s ⇒ 窗口起点应落在 now-60s 附近（至多一个
     * 周期宽），而不是 2 天前的 lastTriggerTime。
     */
    it("A6: fixed_rate 退回一个真实周期作窗口起点", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        cronExpression: null,
        fixedRate: 60,
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      });
      taskRepo.find.mockResolvedValue([task]);
      taskRepo.findOne.mockResolvedValue(task);
      execRepo.count.mockResolvedValue(0);
      const windowSpy = jest.spyOn(service as any, "hasExecutionInWindow");
      redisLockService.acquireLock.mockResolvedValue({
        key: `task:trigger:${task.id}`,
        lockId: "l1",
        ttlMs: 1000,
        released: false,
        release: jest.fn().mockResolvedValue(true),
      });
      const exec = {
        id: "exec-fr",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);

      const before = Date.now();
      await service.checkMisfires();
      const after = Date.now();

      const windowStart = windowSpy.mock.calls[0][1] as Date;
      // fixedRate=60s ⇒ threshold = 2 × 周期 ⇒ periodMs = threshold / 2 = 60s。
      const PERIOD_MS = 60_000;

      // 不变式（`misfireExecutionWindowStart` 的语义）：落点 = **严格早于**
      // service 取样时刻 `now` 的最近一个网格点 ⇒ `now - PERIOD_MS ≤ windowStart ≤ now - 1`。
      // 下界是**闭**的：`now` 正好落在网格点上时 k 回退一格 ⇒ 落点恰为
      // `now - PERIOD_MS`（`scheduler.service.ts:1071` 的 `if (… >= now) k -= 1`），
      // 而测试里 lastTriggerTime 与 before 常落在同一毫秒 ⇒ 这是常态而非边角。
      //
      // 为什么原来这条是 flaky（2026-11-04 定位，全量套件下 ~1/4 轮复现）：
      // 旧写法 `ageMs = Date.now() - windowStart` 把**两次独立的墙钟采样**相减——
      // service 内部的 `now` 与断言处的 `Date.now()` 之间隔着整个 `checkMisfires()`
      // 的 await 链 + 事件循环排队。worker 被 CPU 争用（11 个 jest worker 并行跑
      // 456 个套件）时这段间隔从 <1ms 涨到几 ms，`≤60_001` 就红（实测 60_001 →
      // 60_003）。它量的是**进程延迟**，不是窗口语义；加余量只是把阈值往后挪，
      // 延迟一涨照样红（旧注释里"留 1ms 余量"正是这个错误思路的痕迹）。
      //
      // 正确判据：service 的 `now` 必然落在本次调用的 `[before, after]` 里，
      // 于是 `windowStart ∈ [before - PERIOD_MS, after)`——与机器快慢无关。
      // 反证（已实测）：在 `checkMisfires()` 后注入 5ms 延迟，旧断言确定红
      // （60006）；本判据 8/8 轮全绿——因为整个采样窗口一起平移，不变量不受影响。
      expect(windowStart.getTime()).toBeGreaterThanOrEqual(before - PERIOD_MS);
      expect(windowStart.getTime()).toBeLessThan(after);
      expect(execRepo.count).toHaveBeenCalledTimes(2);
    });

    it("B-6: dependency-gated task whose deps are unsatisfied is NOT compensated via misfire", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        fixedRate: 60,
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime: new Date(Date.now() - 10 * 60 * 1000),
        dependencies: { upstream: "task-upstream" },
      });
      taskRepo.find.mockResolvedValue([task]);
      // 依赖闸：上游最新执行 FAILED → 不满足
      execRepo.find.mockResolvedValue([
        { taskId: "task-upstream", status: ExecutionStatus.FAILED },
      ]);

      await service.checkMisfires();

      expect(queue.add).not.toHaveBeenCalled();
      // 跳过计入指标（B-6 skipped 计数器）
      expect(
        metrics.snapshot.misfiresSkippedDependencies,
      ).toBeGreaterThanOrEqual(1);
    });

    it("B-6: dependency-gated task with all deps SUCCESS is still compensated", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        fixedRate: 60,
        misfireStrategy: MisfireStrategy.FIRE_ONCE,
        lastTriggerTime: new Date(Date.now() - 10 * 60 * 1000),
        dependencies: { upstream: "task-upstream" },
      });
      taskRepo.find.mockResolvedValue([task]);
      execRepo.find.mockResolvedValue([
        { taskId: "task-upstream", status: ExecutionStatus.SUCCESS },
      ]);
      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      taskRepo.findOne.mockResolvedValue(task);
      const exec = {
        id: "exec-1",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);

      await service.checkMisfires();

      expect(queue.add).toHaveBeenCalledTimes(1);
    });
  });

  // ── B-1：misfire 阈值推导纯函数 ─────────────────────────────────────────
  describe("computeMisfireThresholdMs / estimateCronPeriodMs (B-1)", () => {
    it("fixed_rate keeps the legacy 2×fixedRate threshold", () => {
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        fixedRate: 30,
      });
      expect(computeMisfireThresholdMs(task)).toBe(60_000);
    });

    it("cron threshold is derived from the expression's real period (hourly → 2h)", () => {
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
      });
      expect(computeMisfireThresholdMs(task)).toBe(2 * 60 * 60 * 1000);
    });

    it("cron threshold scales with a 5-minute expression (→ 10min)", () => {
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "*/5 * * * *",
      });
      expect(computeMisfireThresholdMs(task)).toBe(10 * 60 * 1000);
    });

    it("unparseable cron falls back to the legacy 2min conservative threshold", () => {
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "definitely-not-a-cron",
      });
      expect(computeMisfireThresholdMs(task)).toBe(2 * 60 * 1000);
    });

    it("non-scheduled trigger types fall back to the legacy 2min threshold", () => {
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: null as unknown as string,
      });
      expect(computeMisfireThresholdMs(task)).toBe(2 * 60 * 1000);
    });

    it("estimateCronPeriodMs measures consecutive fire intervals (daily → 24h)", () => {
      const period = computeMisfireThresholdMs(
        makeTask({
          triggerType: TaskTriggerType.CRON,
          cronExpression: "30 2 * * *",
        }),
      );
      // 阈值 = 2×周期 → 周期应落在 24h±小时级（跨午夜/夏令时容忍）
      expect(period).toBeGreaterThan(2 * 23 * 60 * 60 * 1000);
      expect(period).toBeLessThanOrEqual(2 * 25 * 60 * 60 * 1000);
    });
  });

  describe("staleScanWindowMs (E-P1-R1)", () => {
    // E-P1-R1: 旧实现把全部 active 任务的 id/timeout 拉进内存取 min；现改为按
    // timeout 升序取第一行（staleThresholdMs 对 timeout 单调非降）。
    it("picks the shortest-timeout active task via ORDER BY timeout ASC LIMIT 1", async () => {
      taskRepo.findOne.mockResolvedValue({ id: "t-short", timeout: 30 });
      const windowMs = await (service as any).staleScanWindowMs();
      // max(30*2,60)*1000 = 60_000
      expect(windowMs).toBe(60_000);
      expect(taskRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          order: { timeout: "ASC" },
          select: { id: true, timeout: true },
        }),
      );
    });

    it("falls back to the 1h window when no active task has a positive timeout", async () => {
      taskRepo.findOne.mockResolvedValue(null);
      const windowMs = await (service as any).staleScanWindowMs();
      expect(windowMs).toBe(60 * 60 * 1000);
    });
  });

  describe("enqueue", () => {
    it("should return null when lock cannot be acquired", async () => {
      await makeLeader();
      redisLockService.acquireLock.mockResolvedValue(null);
      const task = makeTask();
      const result = await service.enqueue(task, "manual");
      expect(result).toBeNull();
      expect(queue.add).not.toHaveBeenCalled();
    });

    it("should return null when task is no longer active", async () => {
      await makeLeader();
      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      taskRepo.findOne.mockResolvedValue(null);
      const task = makeTask();
      const result = await service.enqueue(task, "manual");
      expect(result).toBeNull();
      // P1: the dedup lock is deliberately NOT released — its TTL is the
      // dedup window across instances.
      expect(lock.release).not.toHaveBeenCalled();
    });

    it("should enqueue task and return execution when all checks pass", async () => {
      await makeLeader();
      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      const task = makeTask({ blockStrategy: BlockStrategy.SERIAL });
      taskRepo.findOne.mockResolvedValue(task);
      const exec = {
        id: "exec-1",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);

      const result = await service.enqueue(task, "manual");
      expect(result).toEqual(exec);
      // R-29（DEEP_REVIEW 0ef3bbe）: 入队载荷瘦身为 { executionId }——不再携带
      // 整行 task（processor 从 DB 按 executionId 重读，载荷里的 task 是死重量）。
      expect(queue.add).toHaveBeenCalledWith(
        "execute",
        { executionId: "exec-1" },
        expect.any(Object),
      );
      // P1: not released on success either — TTL-based dedup, see enqueue.
      expect(lock.release).not.toHaveBeenCalled();
    });

    it("should skip and return null when blockStrategy=DISCARD and task is running", async () => {
      await makeLeader();
      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      const task = makeTask({ blockStrategy: BlockStrategy.DISCARD });
      taskRepo.findOne.mockResolvedValue(task);
      const runningExec = {
        id: "running-1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "host:3002",
        // N-14：与任务默认 params 同参（闸门比较维度=任务+参数）
        params: {},
      } as TaskExecution;
      // N-14：闸门改用 find 拉同参在跑执行
      execRepo.find.mockResolvedValue([runningExec]);

      const result = await service.enqueue(task, "cron");
      expect(result).toBeNull();
      expect(queue.add).not.toHaveBeenCalled();
      expect(dataSource.createQueryBuilder).not.toHaveBeenCalled();
      // P1: not released on skip — TTL-based dedup, see enqueue.
      expect(lock.release).not.toHaveBeenCalled();
    });

    it("should cancel running execution when blockStrategy=COVER_EARLY", async () => {
      await makeLeader();
      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      const task = makeTask({ blockStrategy: BlockStrategy.COVER_EARLY });
      taskRepo.findOne.mockResolvedValue(task);
      const runningExec = {
        id: "running-1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "host:3002",
        errorMessage: null,
        endTime: null,
        params: {},
      } as unknown as TaskExecution;
      execRepo.find.mockResolvedValue([runningExec]);
      const newExec = { id: "exec-2" } as TaskExecution;
      execRepo.create.mockReturnValue(newExec);
      execRepo.save.mockResolvedValue(newExec);
      // R4-P1: the cover transition is a conditional UPDATE ... RETURNING
      execRepo.createQueryBuilder.mockReturnValue(
        makeUpdateQb({
          affected: 1,
          raw: [{ id: "running-1", executorAddress: "host:3002" }],
        }),
      );

      await service.enqueue(task, "cron");
      const coverQb = execRepo.createQueryBuilder.mock.results[0].value;
      expect(coverQb.set).toHaveBeenCalledWith(
        expect.objectContaining({ status: ExecutionStatus.CANCELLED }),
      );
      // A1: 条件 UPDATE 的形状已收口到 task/execution-terminal 单一入口，
      // 门槛常量不再由本调用方抄写（此前是字面量 `[...open]`）。
      // MUTEX-01：open 态门含 WAITING——排队中的执行同样可被 COVER_EARLY 覆盖。
      expect(coverQb.where).toHaveBeenCalledWith(
        '"id" IN (:...ids) AND "status" IN (:...gate)',
        {
          ids: ["running-1"],
          gate: [
            ExecutionStatus.PENDING,
            ExecutionStatus.RUNNING,
            ExecutionStatus.WAITING,
          ],
        },
      );
      expect(coverQb.returning).toHaveBeenCalledWith([
        "id",
        "executorAddress",
        "executorId",
      ]);
      // No blind entity save anymore; slot released exactly once via RETURNING.
      expect(execRepo.save).not.toHaveBeenCalledWith(runningExec);
      expect(dataSource.createQueryBuilder).toHaveBeenCalledTimes(1);
      expect(queue.add).toHaveBeenCalled();
    });

    it("COVER_EARLY must not cover an execution whose callback already finished it (R4-P1)", async () => {
      await makeLeader();
      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      const task = makeTask({ blockStrategy: BlockStrategy.COVER_EARLY });
      taskRepo.findOne.mockResolvedValue(task);
      const runningExec = {
        id: "running-1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "host:3002",
        errorMessage: null,
        endTime: null,
        params: {},
      } as unknown as TaskExecution;
      execRepo.find.mockResolvedValue([runningExec]);
      const newExec = { id: "exec-2" } as TaskExecution;
      execRepo.create.mockReturnValue(newExec);
      execRepo.save.mockResolvedValue(newExec);
      // Concurrent callback already moved the row to SUCCESS: the guarded
      // UPDATE hits nothing (affected=0, no RETURNING rows).
      execRepo.createQueryBuilder.mockReturnValue(
        makeUpdateQb({ affected: 0, raw: [] }),
      );

      await service.enqueue(task, "cron");

      // No slot release — the callback path already released it exactly once.
      expect(dataSource.createQueryBuilder).not.toHaveBeenCalled();
      expect(queue.add).toHaveBeenCalled();
      expect(execRepo.save).not.toHaveBeenCalledWith(runningExec);
      // A4: 该执行不是本次覆盖的赢家（RETURNING 0 行），不补 kill。
      expect(executorService.notifyExecutorKill).not.toHaveBeenCalled();
    });

    // A4（第三轮审计·高）：RUNNING 的被覆盖执行在落 CANCELLED 终态后必须
    // 补 best-effort kill 下发——否则原进程继续跑完，回调被终态门拒收，纯烧
    // 算力且违背 runbook.cancelled 文案。WAITING（无进程可杀）不补。
    it("A4: COVER_EARLY sends a best-effort kill to the executor for a covered RUNNING execution", async () => {
      await makeLeader();
      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      const task = makeTask({ blockStrategy: BlockStrategy.COVER_EARLY });
      taskRepo.findOne.mockResolvedValue(task);
      const runningExec = {
        id: "running-1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "host:3002",
        errorMessage: null,
        endTime: null,
        params: {},
      } as unknown as TaskExecution;
      execRepo.find.mockResolvedValue([runningExec]);
      const newExec = { id: "exec-2" } as TaskExecution;
      execRepo.create.mockReturnValue(newExec);
      execRepo.save.mockResolvedValue(newExec);
      execRepo.createQueryBuilder.mockReturnValue(
        makeUpdateQb({
          affected: 1,
          raw: [{ id: "running-1", executorAddress: "host:3002" }],
        }),
      );

      await service.enqueue(task, "cron");

      expect(executorService.notifyExecutorKill).toHaveBeenCalledWith(
        "running-1",
        "host:3002",
        // P2-3：gate 透传行身份；本夹具行未设 executorId → null（回落 address）。
        null,
      );
      // 终态照常落库、新触发照常入队——kill 只是补充动作。
      const coverQb = execRepo.createQueryBuilder.mock.results[0].value;
      expect(coverQb.set).toHaveBeenCalledWith(
        expect.objectContaining({ status: ExecutionStatus.CANCELLED }),
      );
      expect(queue.add).toHaveBeenCalled();
    });

    // R260（第 260 轮 scheduler 修复）：ADR-017 阶段 3 起 pull 允许同址多行，
    // 按地址冲槽的标量子查询会抛 PG 21000（cardinality_violation）。冲槽是
    // 收尾侧的 best-effort 动作，失败只能 warn——旧实现让异常从
    // hooks.releaseSlot 穿透 gate，把后面的 best-effort notifyKill 一并阻断。
    it("R260: COVER_EARLY still notifies kill (and logs) when slot release fails with PG 21000", async () => {
      await makeLeader();
      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      const task = makeTask({ blockStrategy: BlockStrategy.COVER_EARLY });
      taskRepo.findOne.mockResolvedValue(task);
      const runningExec = {
        id: "running-1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "host:3002",
        errorMessage: null,
        endTime: null,
        params: {},
      } as unknown as TaskExecution;
      execRepo.find.mockResolvedValue([runningExec]);
      const newExec = { id: "exec-2" } as TaskExecution;
      execRepo.create.mockReturnValue(newExec);
      execRepo.save.mockResolvedValue(newExec);
      execRepo.createQueryBuilder.mockReturnValue(
        makeUpdateQb({
          affected: 1,
          raw: [{ id: "running-1", executorAddress: "host:3002" }],
        }),
      );
      // 同址多行的失败形态：地址标量子查询返回多行 → PG 21000。
      const pg21000 = Object.assign(
        new Error("more than one row returned by a subquery"),
        { code: "21000" },
      );
      dataSource.createQueryBuilder.mockReturnValueOnce({
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        execute: jest.fn().mockRejectedValue(pg21000),
      } as any);
      const warnSpy = jest.spyOn((service as any).logger, "warn");

      await expect(service.enqueue(task, "cron")).resolves.not.toBeNull();

      // 红（修前）：releaseSlot 抛断 → gate 在 hooks.releaseSlot 处中断，
      // notifyKill 从未走到、新触发也没入队。
      // 绿（修后）：kill 照常下发、终态照常落库、新触发照常入队，错误只 warn。
      expect(executorService.notifyExecutorKill).toHaveBeenCalledWith(
        "running-1",
        "host:3002",
        null,
      );
      expect(queue.add).toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("more than one row returned by a subquery"),
      );
      warnSpy.mockRestore();
    });

    it("A4: COVER_EARLY still cancels (and enqueues) when the kill notification throws", async () => {
      await makeLeader();
      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      const task = makeTask({ blockStrategy: BlockStrategy.COVER_EARLY });
      taskRepo.findOne.mockResolvedValue(task);
      const runningExec = {
        id: "running-1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "host:3002",
        errorMessage: null,
        endTime: null,
        params: {},
      } as unknown as TaskExecution;
      execRepo.find.mockResolvedValue([runningExec]);
      const newExec = { id: "exec-2" } as TaskExecution;
      execRepo.create.mockReturnValue(newExec);
      execRepo.save.mockResolvedValue(newExec);
      execRepo.createQueryBuilder.mockReturnValue(
        makeUpdateQb({
          affected: 1,
          raw: [{ id: "running-1", executorAddress: "host:3002" }],
        }),
      );
      executorService.notifyExecutorKill.mockRejectedValueOnce(
        new Error("executor unreachable"),
      );

      await expect(service.enqueue(task, "cron")).resolves.not.toBeNull();

      // 下发失败只 warn：终态跃迁已发生、新执行已入队（未被阻塞）。
      expect(executorService.notifyExecutorKill).toHaveBeenCalledWith(
        "running-1",
        "host:3002",
        // P2-3：gate 透传行身份；本夹具行未设 executorId → null（回落 address）。
        null,
      );
      expect(queue.add).toHaveBeenCalled();
    });

    it("A4: COVER_EARLY does not kill a covered WAITING execution (no process to kill)", async () => {
      await makeLeader();
      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      const task = makeTask({ blockStrategy: BlockStrategy.COVER_EARLY });
      taskRepo.findOne.mockResolvedValue(task);
      const waitingExec = {
        id: "waiting-1",
        status: ExecutionStatus.WAITING,
        executorAddress: null,
        errorMessage: "waiting for mutex",
        endTime: null,
      } as unknown as TaskExecution;
      // N-14：闸门改用 find 拉同参在跑执行（params 与任务默认同参）
      execRepo.find.mockResolvedValue([{ ...waitingExec, params: {} }]);
      const newExec = { id: "exec-2" } as TaskExecution;
      execRepo.create.mockReturnValue(newExec);
      execRepo.save.mockResolvedValue(newExec);
      execRepo.createQueryBuilder.mockReturnValue(
        makeUpdateQb({
          affected: 1,
          raw: [{ id: "waiting-1", executorAddress: null }],
        }),
      );

      await service.enqueue(task, "cron");

      // WAITING 直接取消——无进程可杀，kill 通道不被触达。
      expect(executorService.notifyExecutorKill).not.toHaveBeenCalled();
      expect(queue.add).toHaveBeenCalled();
    });

    // FEAT-06: maintenance windows gate scheduled triggers before the dedup
    // lock. Deterministic without fake timers: start "* * * * *" touches the
    // current minute at any real clock; end "* * 31 2 *" (Feb 31) never fires.
    it("should skip the trigger and count maintenance when inside a maintenance window (FEAT-06)", async () => {
      await makeLeader();
      const task = makeTask({
        maintenanceWindows: [
          {
            start: "* * * * *",
            end: "* * 31 2 *",
            description: "release freeze",
          },
        ],
      });
      const lockCallsBefore = redisLockService.acquireLock.mock.calls.length;
      const result = await service.enqueue(task, "cron");
      expect(result).toBeNull();
      expect(queue.add).not.toHaveBeenCalled();
      // 检查在去重锁之前：不消耗本周期去重窗口
      expect(redisLockService.acquireLock.mock.calls.length).toBe(
        lockCallsBefore,
      );
      expect(metrics.snapshot.triggersSkippedMaintenance).toBe(1);
      expect(execRepo.save).not.toHaveBeenCalled();
    });

    it("should trigger normally when outside all maintenance windows (FEAT-06)", async () => {
      await makeLeader();
      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      const task = makeTask({
        // start（2 月 31 日）永不触达 → 窗口视为未开启
        maintenanceWindows: [{ start: "* * 31 2 *", end: "0 4 * * *" }],
      });
      taskRepo.findOne.mockResolvedValue(task);
      const exec = {
        id: "exec-1",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);

      const result = await service.enqueue(task, "cron");
      expect(result).toEqual(exec);
      expect(queue.add).toHaveBeenCalled();
      expect(metrics.snapshot.triggersSkippedMaintenance).toBe(0);
    });

    it("F-3: 入队失败补偿把 PENDING 行置为 NEVER_DISPATCHED（对齐 P0-8 从未派发语义），不再是 UNKNOWN", async () => {
      await makeLeader();
      const lock = { release: jest.fn().mockResolvedValue(undefined) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      const task = makeTask();
      taskRepo.findOne.mockResolvedValue(task);
      const exec = {
        id: "exec-comp",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);
      queue.add.mockRejectedValueOnce(new Error("broker down"));
      execRepo.update.mockResolvedValue({ affected: 1 });

      await service.enqueue(task, "cron");

      // 补偿行从未被派发（queue.add 抛错）——失败原因必须与同 sweep 的
      // PENDING 桶一致（NEVER_DISPATCHED），把排查方向指向「没进队列」
      // 而不是「未知原因、去查不存在的执行日志」。
      expect(execRepo.update).toHaveBeenCalledWith(
        "exec-comp",
        expect.objectContaining({
          status: ExecutionStatus.FAILED,
          endTime: expect.any(Date),
          errorMessage: expect.stringContaining("Failed to enqueue execution"),
          failureReason: ExecutionFailureReason.NEVER_DISPATCHED,
        }),
      );
      expect(metrics.snapshot.triggersFailed).toBe(1);
    });
  });

  describe("reload", () => {
    it("should schedule a cron task for an active CRON task", async () => {
      await makeLeader();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
      });
      taskRepo.find.mockResolvedValue([task]);
      await service.reload();
      const stats = service.getStats();
      expect(stats.activeCronTasks).toBe(1);
    });

    it("should pass timezone option when scheduling cron task on reload", async () => {
      await makeLeader();
      // INCIDENT-2026-10-28：scheduleOne 改用 createTask（不自动 start），
      // 以便先挂 execution:missed 监听再启动。
      const scheduleSpy = jest.spyOn(nodeCron, "createTask");
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
        timezone: "Asia/Shanghai",
      });
      taskRepo.find.mockResolvedValue([task]);
      await service.reload();
      expect(scheduleSpy).toHaveBeenCalledWith(
        "0 * * * *",
        expect.any(Function),
        expect.objectContaining({ timezone: "Asia/Shanghai" }),
      );
      scheduleSpy.mockRestore();
    });

    it("should skip cron task with invalid expression", async () => {
      await makeLeader();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "not-valid-cron",
      });
      taskRepo.find.mockResolvedValue([task]);
      await service.reload();
      const stats = service.getStats();
      expect(stats.activeCronTasks).toBe(0);
    });

    it("should fall back to server timezone when task timezone is invalid", async () => {
      await makeLeader();
      const scheduleSpy = jest.spyOn(nodeCron, "createTask");
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
        timezone: "Not/AZone",
      });
      taskRepo.find.mockResolvedValue([task]);
      await service.reload();
      // getCronOptions 对非法时区返回 undefined，展开后无 timezone 键
      expect(scheduleSpy).toHaveBeenCalledWith(
        "0 * * * *",
        expect.any(Function),
        expect.not.objectContaining({ timezone: expect.anything() }),
      );
      scheduleSpy.mockRestore();
    });

    it("should schedule a fixed_rate task", async () => {
      await makeLeader();
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        fixedRate: 300,
        cronExpression: null,
      });
      taskRepo.find.mockResolvedValue([task]);
      await service.reload();
      const stats = service.getStats();
      expect(stats.activeTimers).toBe(1);
    });

    it("should stop removed tasks on reload", async () => {
      await makeLeader();
      // First reload registers the task
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
      });
      taskRepo.find.mockResolvedValue([task]);
      await service.reload();
      expect(service.getStats().activeCronTasks).toBe(1);

      // Second reload with empty list should stop it
      taskRepo.find.mockResolvedValue([]);
      await service.reload();
      expect(service.getStats().activeCronTasks).toBe(0);
    });

    it("should not register the same task twice when reload and scheduleOne overlap (TASK-003)", async () => {
      await makeLeader();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
      });
      taskRepo.find.mockResolvedValue([task]);

      const reloadPromise = service.reload();
      const schedulePromise = service.scheduleOne(task);
      await Promise.all([reloadPromise, schedulePromise]);

      expect(service.getStats().activeCronTasks).toBe(1);
    });

    it("concurrent reload + scheduleOne for many tasks never double-registers (TASK-003)", async () => {
      await makeLeader();
      const tasks = Array.from({ length: 5 }, (_, i) =>
        makeTask({
          id: `task-${i}`,
          triggerType: TaskTriggerType.CRON,
          cronExpression: "0 * * * *",
        }),
      );
      taskRepo.find.mockResolvedValue(tasks);

      await Promise.all([
        service.reload(),
        ...tasks.map((t) => service.scheduleOne(t)),
        service.reload(),
        ...tasks.map((t) => service.scheduleOne(t)),
      ]);

      expect(service.getStats().activeCronTasks).toBe(5);
    });
  });

  // ── F-1（HA 审计）：注册指纹对账 ────────────────────────────────────────
  // 场景：多实例部署下 task.service 的 update/pause/resume 都是 stop+scheduleOne
  // ——LB 把写请求打到 follower 时 follower 不注册任何定时器，Leader 上的旧
  // 表达式定时器要靠 reload 的指纹对账自愈。
  describe("F-1: trigger fingerprint reconciliation (reloadActiveTasks)", () => {
    /** 让每轮 reload 都是对账轮（reconcileEvery=1），便于测试驱动。 */
    const reconcileEveryRound = () =>
      configService.get.mockImplementation((key: string) =>
        key === "scheduler.reconcileEvery" ? 1 : undefined,
      );

    it("SCHEDULER_RECONCILE_EVERY 默认 5", () => {
      expect(SCHEDULER_RECONCILE_EVERY).toBe(5);
    });

    it("非法 reconcileEvery（0/负数/非整数）回退默认 5——对账是自愈路径，无关闭语义", () => {
      for (const bad of [0, -1, 2.5, NaN, undefined, null, "x"]) {
        configService.get.mockReturnValue(bad as any);
        expect((service as any).resolveReconcileEvery()).toBe(
          SCHEDULER_RECONCILE_EVERY,
        );
      }
      configService.get.mockReturnValue(3);
      expect((service as any).resolveReconcileEvery()).toBe(3);
    });

    it("DB 表达式已改而本地注册是旧的：第 N 轮（默认 5）reload 后按新表达式重排，未到轮次不重排", async () => {
      await makeLeader();
      const oldTask = makeTask({
        id: "task-1",
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
      });
      const drifted = { ...oldTask, cronExpression: "30 * * * *" };
      // tick 1：id 扫描 + In 补拉都返回旧表达式（正常注册）
      taskRepo.find
        .mockResolvedValueOnce([oldTask])
        .mockResolvedValueOnce([oldTask]);
      // 之后的 DB 读一律返回已改表达式
      taskRepo.find.mockResolvedValue([drifted]);
      await service.reload();
      expect(service.getStats().activeCronTasks).toBe(1);

      const scheduleSpy = jest.spyOn(nodeCron, "createTask");
      const scheduleOneSpy = jest.spyOn(service, "scheduleOne");
      // tick 2..4：未到对账轮——即使 DB 已漂移也不动本地注册
      for (let tick = 2; tick <= 4; tick++) {
        await service.reload();
      }
      expect(scheduleOneSpy).not.toHaveBeenCalled();
      expect(scheduleSpy).not.toHaveBeenCalled();

      // tick 5（N % 5 === 0）：对账轮 → 漂移任务按新表达式重排
      await service.reload();
      expect(scheduleOneSpy).toHaveBeenCalledTimes(1);
      expect(scheduleOneSpy.mock.calls[0][0].cronExpression).toBe("30 * * * *");
      expect(scheduleSpy).toHaveBeenCalledWith(
        "30 * * * *",
        expect.any(Function),
        expect.not.objectContaining({ timezone: expect.anything() }),
      );
      scheduleSpy.mockRestore();
    });

    it("对账只重排漂移任务：未漂移任务不被多余 scheduleOne，且指纹收敛后不再重排", async () => {
      await makeLeader();
      reconcileEveryRound();
      const stable = makeTask({
        id: "task-stable",
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
      });
      const drift = makeTask({
        id: "task-drift",
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
      });
      taskRepo.find
        .mockResolvedValueOnce([stable, drift])
        .mockResolvedValueOnce([stable, drift]);
      await service.reload(); // 双任务按旧表达式注册

      const scheduleOneSpy = jest.spyOn(service, "scheduleOne");
      scheduleOneSpy.mockClear();
      // DB：stable 不变；drift 的表达式被改。id 扫描（where 含 status）返回
      // 全量行；对账的 In 整行重取（where 只有 id）只回漂移任务。
      const driftedRow = { ...drift, cronExpression: "15 */2 * * *" };
      taskRepo.find.mockImplementation(async (opts: any) =>
        opts?.where?.status ? [stable, driftedRow] : [driftedRow],
      );

      await service.reload();
      expect(scheduleOneSpy).toHaveBeenCalledTimes(1);
      expect(scheduleOneSpy.mock.calls[0][0].id).toBe("task-drift");
      // 两个任务都保持注册（drift 换了新表达式）
      expect(service.getStats().activeCronTasks).toBe(2);

      // 指纹已随 scheduleOne 同步到 DB 值——下一轮（同为对账轮）不再重排。
      await service.reload();
      expect(scheduleOneSpy).toHaveBeenCalledTimes(1);
    });

    it("triggerType 漂移（cron → fixed_rate）同样被对账重排", async () => {
      await makeLeader();
      reconcileEveryRound();
      const oldTask = makeTask({
        id: "task-1",
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
      });
      taskRepo.find
        .mockResolvedValueOnce([oldTask])
        .mockResolvedValueOnce([oldTask]);
      await service.reload();
      expect(service.getStats().activeCronTasks).toBe(1);

      const asFixedRate = {
        ...oldTask,
        triggerType: TaskTriggerType.FIXED_RATE,
        cronExpression: null,
        fixedRate: 120,
      };
      taskRepo.find.mockResolvedValue([asFixedRate]);
      await service.reload();

      // 旧 cron 注册被 stop，新 fixed_rate timer 注册
      expect(service.getStats().activeCronTasks).toBe(0);
      expect(service.getStats().activeTimers).toBe(1);
    });

    it("对账轮的 id 扫描 select 加宽触发配置列；非对账轮保持 id-only（无额外 DB 查询）", async () => {
      await makeLeader();
      reconcileEveryRound();
      taskRepo.find.mockResolvedValue([]);
      await service.reload();
      // 只看 reload 的 id 扫描调用。C6 之后 checkMisfires / audit 的扫描也带
      // select（判定列投影），故按 reload 扫描的**列集形态**过滤，而不是
      // 「带 select」——否则调度扫描的投影会被误当成本轮的 id 扫描。
      const RELOAD_SCAN_COLUMNS = [
        "id",
        "triggerType",
        "cronExpression",
        "fixedRate",
        "timezone",
      ];
      const idScans = () =>
        taskRepo.find.mock.calls.filter((c: any) => {
          const select = (c[0] ?? {}).select;
          return (
            select != null &&
            Object.keys(select).every((k) => RELOAD_SCAN_COLUMNS.includes(k))
          );
        });
      expect(idScans().length).toBeGreaterThanOrEqual(1);
      expect(idScans()[0][0].select).toEqual({
        id: true,
        triggerType: true,
        cronExpression: true,
        fixedRate: true,
        timezone: true,
      });

      // 恢复默认 N=5：下一 tick 不是对账轮（2 % 5 ≠ 0）→ 回到 id-only 轻扫描
      configService.get.mockReturnValue(undefined);
      await service.reload();
      expect(idScans().length).toBe(2);
      expect(idScans()[1][0].select).toEqual({ id: true });
    });
  });

  describe("taskTriggerFingerprint (F-1)", () => {
    it("同配置同指纹；cron/fixedRate/timezone/triggerType 任一变化即漂移", () => {
      const base = {
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
        timezone: "Asia/Shanghai",
      };
      expect(taskTriggerFingerprint(base)).toBe(
        "cron|0 * * * *||Asia/Shanghai",
      );
      expect(
        taskTriggerFingerprint({ ...base, cronExpression: "30 * * * *" }),
      ).not.toBe(taskTriggerFingerprint(base));
      expect(taskTriggerFingerprint({ ...base, timezone: "UTC" })).not.toBe(
        taskTriggerFingerprint(base),
      );
      expect(
        taskTriggerFingerprint({
          triggerType: TaskTriggerType.FIXED_RATE,
          fixedRate: 60,
        }),
      ).not.toBe(taskTriggerFingerprint(base));
    });

    it("cron/timezone trim 归一；triggerType 分支隔离（注册分支同构）", () => {
      expect(
        taskTriggerFingerprint({
          triggerType: TaskTriggerType.CRON,
          cronExpression: "  0 * * * *  ",
        }),
      ).toBe(
        taskTriggerFingerprint({
          triggerType: TaskTriggerType.CRON,
          cronExpression: "0 * * * *",
        }),
      );
      // fixed_rate 行残留的 cron 字段不参与指纹（scheduleOne 只看 fixedRate）
      expect(
        taskTriggerFingerprint({
          triggerType: TaskTriggerType.FIXED_RATE,
          fixedRate: 30,
          cronExpression: "0 * * * *",
        }),
      ).toBe(
        taskTriggerFingerprint({
          triggerType: TaskTriggerType.FIXED_RATE,
          fixedRate: 30,
          cronExpression: null,
        }),
      );
      expect(
        taskTriggerFingerprint({
          triggerType: TaskTriggerType.FIXED_RATE,
          fixedRate: 30,
        }),
      ).not.toBe(
        taskTriggerFingerprint({
          triggerType: TaskTriggerType.FIXED_RATE,
          fixedRate: 60,
        }),
      );
    });
  });

  // CRON-GUARD（审计 P2，2026-10-17）：定时回调的顶层异常闸门。
  //
  // 缺陷现场：四个 @Cron 方法都是裸 async 体，体内未捕获的 DB 异常会变成
  // **未处理的 Promise rejection**——@nestjs/schedule 不 await cron 返回的
  // Promise，Node 20 默认 `--unhandled-rejections=throw` 直接杀进程。一次
  // 短暂的数据库抖动即可让整个 admin-api 下线。
  describe("CRON-GUARD: 定时回调顶层异常隔离", () => {
    const cronTicks = [
      { name: "checkMisfires", method: "checkMisfires" },
      { name: "recoverStaleExecutions", method: "recoverStaleExecutions" },
      {
        name: "wakeMutexQueuedExecutions",
        method: "wakeMutexQueuedExecutions",
      },
      { name: "reload", method: "reload" },
    ] as const;

    it.each(cronTicks)(
      "$name: DB 抖动（repo 抛错）→ 不向调用方抛（不产生未处理 rejection）",
      async ({ method }) => {
        await makeLeader();
        // 让所有扫描入口的第一个 DB 调用就抛——模拟连接池抖动。
        const boom = new Error("connection pool exhausted");
        taskRepo.find.mockRejectedValue(boom);
        taskRepo.findOne.mockRejectedValue(boom);
        execRepo.find.mockRejectedValue(boom);
        taskRepo.findBy.mockRejectedValue(boom);

        // 关键断言：**resolve**（不是 rejects）——cron 回调不得逃逸异常。
        await expect(
          (service as unknown as Record<string, () => Promise<void>>)[method](),
        ).resolves.toBeUndefined();
      },
    );

    it("异常被记录为 warn（含 tick 名 + 原因），便于排障", async () => {
      await makeLeader();
      taskRepo.find.mockRejectedValue(new Error("deadlock detected"));
      const warnSpy = jest.spyOn(
        (service as unknown as { logger: { warn: (m: string) => void } })
          .logger,
        "warn",
      );

      await service.checkMisfires();

      const messages = warnSpy.mock.calls.map((c) => String(c[0]));
      expect(
        messages.some(
          (m) => m.includes("checkMisfires") && m.includes("deadlock detected"),
        ),
      ).toBe(true);
      warnSpy.mockRestore();
    });

    it("正常路径不受影响（反证：成功扫描不得被吞或误报 warn）", async () => {
      await makeLeader();
      taskRepo.find.mockResolvedValue([]);
      taskRepo.findOne.mockResolvedValue(null);
      execRepo.find.mockResolvedValue([]);
      taskRepo.findBy.mockResolvedValue([]);
      const warnSpy = jest.spyOn(
        (service as unknown as { logger: { warn: (m: string) => void } })
          .logger,
        "warn",
      );

      await expect(service.recoverStaleExecutions()).resolves.toBeUndefined();
      expect(
        warnSpy.mock.calls.some((c) => String(c[0]).includes("Scheduler tick")),
      ).toBe(false);
      warnSpy.mockRestore();
    });

    it("非 Leader 节点仍然短路（不因闸门而多跑扫描）", async () => {
      // 默认非 Leader（makeLeader 未被调用）
      expect(service.getStats().isLeader).toBe(false);
      taskRepo.find.mockClear();
      await service.checkMisfires();
      await service.recoverStaleExecutions();
      await service.reload();
      expect(taskRepo.find).not.toHaveBeenCalled();
    });

    /**
     * R126-A1（轴2）：四个 @Cron 扫描体都没有**重入闸**。
     *
     * @nestjs/schedule 的 cron 回调不 await 返回的 Promise（本 describe 的
     * CRON-GUARD 注释已确认这一点——正因如此才需要异常闸门），因此「上一轮
     * 还没跑完就到了下一个周期点」必然导致两轮扫描并发。guardTick 只 catch
     * 异常，完全不防重叠。后果不是重复**派发**（入队下游有 claim），而是：
     *   · 对万级 active 表并发跑 2 份 keyset 全表扫描（DB 压力 ×2）；
     *   · 并发推进 reloadTickCount → F-1 对账轮次漂移；
     *   · 两份 reload 都判定「该任务未注册」→ 后一份 scheduleOne 先 stop 再
     *     重排刚注册的定时器，相位被重置（短周期 cron 丢一拍）。
     */
    it("R126-A1: 上一轮未结束时重叠触发被丢弃（扫描体不并发跑两份）", async () => {
      await makeLeader();
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const findSpy = jest.fn(() => gate.then(() => [] as Task[]));
      taskRepo.find.mockImplementation(findSpy);

      const first = service.reload();
      const second = service.reload(); // 重叠的第二轮：必须被丢弃
      await Promise.resolve(); // 让第一轮进入扫描体（挂在 taskRepo.find 上）

      expect(findSpy).toHaveBeenCalledTimes(1);

      release();
      await Promise.all([first, second]);
    });
  });

  describe("recoverStaleExecutions (TASK-004 batch update)", () => {
    it("recovers stale RUNNING executions with a single transactional batch UPDATE", async () => {
      await makeLeader();
      const staleExec = {
        id: "exec-stale",
        taskId: "task-1",
        status: ExecutionStatus.RUNNING,
        startTime: new Date(Date.now() - 2 * 60 * 60 * 1000), // 2 hours ago
        executorAddress: "host:3002",
        errorMessage: null,
        endTime: null,
      };
      execRepo.find
        .mockResolvedValueOnce([staleExec]) // RUNNING scan
        .mockResolvedValueOnce([]); // PENDING scan
      taskRepo.find.mockResolvedValue([]); // N5 cutoff probe: no timed tasks
      taskRepo.findBy.mockResolvedValue([]);
      // 事务管理器：UPDATE ... RETURNING 命中该行
      dataSource.transaction.mockImplementation(async (fn: any) =>
        fn({
          query: jest.fn(async () => [[], 1]),
          createQueryBuilder: () =>
            makeUpdateQb({
              affected: 1,
              raw: [{ id: "exec-stale", executorAddress: "host:3002" }],
            }),
        }),
      );

      await service.recoverStaleExecutions();

      // 批量路径：不再逐行 save
      expect(execRepo.save).not.toHaveBeenCalled();
      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      // 仅对 RETURNING 命中的行释放 executor 槽位
      expect(dataSource.createQueryBuilder).toHaveBeenCalledTimes(1);
    });

    it("pages the RUNNING stale scan with a (startTime,id) keyset cursor instead of offset skip (F-2)", async () => {
      // F-2: 旧实现 order {startTime,id} + skip 翻页——本 sweep 自己会把恢复行
      // 移出 RUNNING 谓词（并发回调同理），谓词命中集一变 skip 就漏行。改
      // keyset 游标后：首参 order/take 不变、无 skip；第二页 where 携带
      // (startTime,id) > 第一页最后一行 的 OR 双分支游标。
      await makeLeader();
      const base = Date.now() - 2 * 60 * 60 * 1000;
      const staleRows = Array.from({ length: 1000 }, (_, i) => ({
        id: `exec-page-${i}`,
        taskId: "task-1",
        status: ExecutionStatus.RUNNING,
        startTime: new Date(base + i),
        executorAddress: "host:3002",
        errorMessage: null,
        endTime: null,
      }));
      execRepo.find
        .mockResolvedValueOnce(staleRows) // RUNNING page 1 (full)
        .mockResolvedValueOnce([]) // RUNNING page 2 (empty → break)
        .mockResolvedValueOnce([]); // PENDING scan
      taskRepo.find.mockResolvedValue([]);
      taskRepo.findBy.mockResolvedValue([]);
      dataSource.transaction.mockImplementation(async (fn: any) =>
        fn({
          query: jest.fn(async () => [[], 1]),
          createQueryBuilder: () => makeUpdateQb({ affected: 0, raw: [] }),
        }),
      );

      await service.recoverStaleExecutions();

      expect(execRepo.find).toHaveBeenCalledTimes(3);
      const firstCall = execRepo.find.mock.calls[0][0];
      expect(firstCall.order).toEqual({ startTime: "ASC", id: "ASC" });
      expect(firstCall.take).toBe(1000);
      // 首页无游标、无 skip：谓词就是 status+startTime<cutoff 平面对象。
      expect(firstCall.skip).toBeUndefined();
      expect(firstCall.where.status).toBe(ExecutionStatus.RUNNING);
      expect(firstCall.where.startTime.type).toBe("lessThan");
      const secondCall = execRepo.find.mock.calls[1][0];
      expect(secondCall.take).toBe(1000);
      expect(secondCall.skip).toBeUndefined();
      // 翻页游标 = 第一页最后一行的 (startTime, id)，OR 数组双分支展开。
      const lastRow = staleRows[staleRows.length - 1];
      expect(Array.isArray(secondCall.where)).toBe(true);
      const [branch1, branch2] = secondCall.where;
      expect(branch2.status).toBe(ExecutionStatus.RUNNING);
      expect(branch2.startTime.type).toBe("equal");
      expect(branch2.startTime.value).toEqual(lastRow.startTime);
      expect(branch2.id.type).toBe("moreThan");
      expect(branch2.id.value).toBe(lastRow.id);
      // 分支 1：startTime < cutoff 且 > 游标（And 复合，覆盖游标之后的短页）。
      expect(branch1.startTime.type).toBe("and");
      const andOps = branch1.startTime.value;
      expect(andOps.map((op: any) => op.type)).toEqual([
        "lessThan",
        "moreThan",
      ]);
      expect(andOps[1].value).toEqual(lastRow.startTime);
    });

    it("F-2: rows leaving the RUNNING predicate after page 1 no longer cause skipped rows", async () => {
      // 漏扫回归：内存"DB"实现 find 的 where 谓词（含 keyset 游标 OR 双分支）。
      // 1500 行 RUNNING，第一页 1000 行被取走后立即被并发恢复（离开谓词）——
      // 旧 skip 翻页会在位移后的命中集上跳过第 1001..1500 行；keyset 游标按
      // (startTime,id) 字典序推进，与行翻转无关，第二轮必须扫到剩余 500 行。
      await makeLeader();
      const base = Date.now() - 3 * 60 * 60 * 1000;
      const total = 1500;
      const allRows = Array.from({ length: total }, (_, i) => ({
        id: `exec-f2-${String(i).padStart(5, "0")}`,
        taskId: "task-1",
        status: ExecutionStatus.RUNNING,
        startTime: new Date(base + i * 1000),
        executorAddress: "host:3002",
        errorMessage: null,
        endTime: null,
      }));
      const store = allRows.map((r) => ({ ...r }));
      /**
       * correctness #3（止血）：候选谓词新增了一列跨列 OR——
       * `("isBroadcast" IS NOT TRUE OR "executorAddress" IS NOT NULL)`
       * （实现里由 TypeORM `Raw` 表达，算子 `type === "raw"` 且**整体替换**该键
       * 的条件）。内存 DB 必须按**真实语义**求值：这是测试替身的保真度补齐，
       * **不是**放宽断言——本用例 1500 行全部带 executorAddress，谓词恒真，
       * 断言语义（必须扫完全部 1500 行、恰好两页）逐字不变。算子被改成别的
       * 形态时这里直接抛错（用例转红），而不是静默放行。
       */
      const matchesBroadcastExclusion = (op: any, r: any): boolean => {
        if (op?.type !== "raw") {
          throw new Error(`unexpected isBroadcast operator: ${op?.type}`);
        }
        return r.isBroadcast !== true || r.executorAddress != null;
      };
      const matchesOp = (op: any, v: Date): boolean => {
        switch (op?.type) {
          case "lessThan":
            return v < op.value;
          case "moreThan":
            return v > op.value;
          case "equal":
            return v.getTime() === new Date(op.value).getTime();
          case "and":
            return (op.value as any[]).every((child) => matchesOp(child, v));
          default:
            throw new Error(`unexpected operator: ${op?.type}`);
        }
      };
      let runningPages = 0;
      const scannedIds = new Set<string>();
      execRepo.find.mockImplementation(async (opts: any) => {
        const conditions = Array.isArray(opts?.where)
          ? opts.where
          : [opts?.where];
        // PENDING scan（status=PENDING 平面对象）恒空。
        if (
          !conditions.some((c: any) => c?.status === ExecutionStatus.RUNNING)
        ) {
          return [];
        }
        runningPages += 1;
        const page = store
          .filter(
            (r) =>
              r.status === ExecutionStatus.RUNNING &&
              conditions.some((c: any) =>
                Object.entries(c).every(([k, op]) =>
                  k === "status"
                    ? r.status === op
                    : k === "isBroadcast"
                      ? matchesBroadcastExclusion(op, r)
                      : matchesOp(op, r[k]),
                ),
              ),
          )
          .sort(
            (a, b) =>
              a.startTime.getTime() - b.startTime.getTime() ||
              (a.id < b.id ? -1 : 1),
          )
          .slice(0, opts.take);
        for (const row of page) {
          scannedIds.add(row.id);
          // 第一页取走后模拟并发恢复：这 1000 行离开 RUNNING 谓词。
          if (runningPages === 1) row.status = ExecutionStatus.FAILED;
        }
        return page;
      });
      taskRepo.find.mockResolvedValue([]); // N5 cutoff probe
      taskRepo.findBy.mockResolvedValue([]); // 无任务超时 → recovered 桶
      dataSource.transaction.mockImplementation(async (fn: any) =>
        fn({
          query: jest.fn(async () => [[], 1]),
          createQueryBuilder: () => makeUpdateQb({ affected: 0, raw: [] }),
        }),
      );

      await service.recoverStaleExecutions();

      // 恰好两次 RUNNING 翻页（1000 + 500 短页），PENDING 扫描不算。
      expect(runningPages).toBe(2);
      // 全量 1500 行都必须被扫描过——旧 skip 翻页只扫得到第一页 1000 行。
      expect(scannedIds.size).toBe(total);
      for (const row of allRows) expect(scannedIds.has(row.id)).toBe(true);
    });

    it("issues a single RUNNING scan page when the first page is short (NETOPT-F P2-5)", async () => {
      // 短页 → while 循环 break，不得发起第二次 RUNNING find（只留 PENDING scan）。
      await makeLeader();
      const staleRows = [
        {
          id: "exec-short-1",
          taskId: "task-1",
          status: ExecutionStatus.RUNNING,
          startTime: new Date(Date.now() - 2 * 60 * 60 * 1000),
          executorAddress: "host:3002",
          errorMessage: null,
          endTime: null,
        },
        {
          id: "exec-short-2",
          taskId: "task-1",
          status: ExecutionStatus.RUNNING,
          startTime: new Date(Date.now() - 2 * 60 * 60 * 1000),
          executorAddress: "host:3002",
          errorMessage: null,
          endTime: null,
        },
        {
          id: "exec-short-3",
          taskId: "task-1",
          status: ExecutionStatus.RUNNING,
          startTime: new Date(Date.now() - 2 * 60 * 60 * 1000),
          executorAddress: "host:3002",
          errorMessage: null,
          endTime: null,
        },
      ];
      execRepo.find
        .mockResolvedValueOnce(staleRows) // RUNNING page 1 (short → break)
        .mockResolvedValueOnce([]); // PENDING scan
      taskRepo.find.mockResolvedValue([]);
      taskRepo.findBy.mockResolvedValue([]);
      dataSource.transaction.mockImplementation(async (fn: any) =>
        fn({
          query: jest.fn(async () => [[], 1]),
          createQueryBuilder: () => makeUpdateQb({ affected: 0, raw: [] }),
        }),
      );

      await service.recoverStaleExecutions();

      expect(execRepo.find).toHaveBeenCalledTimes(2);
      // F-2: 首页谓词为平面对象（无游标分支）、无 skip。
      const firstCall = execRepo.find.mock.calls[0][0];
      expect(firstCall.skip).toBeUndefined();
      expect(Array.isArray(firstCall.where)).toBe(false);
      expect(firstCall.where.status).toBe(ExecutionStatus.RUNNING);
    });

    it("stops the RUNNING scan at the 20000 cap (NETOPT-F P2-5)", async () => {
      // while (runningExecs.length < 20000)：每页满 1000 → 恰 20 页后停，
      // 不得无限翻页；F-2 起翻页走 keyset 游标（后续页 where 携带游标分支，
      // 无 skip）——极端膨胀目录一次物化受封顶约束。
      await makeLeader();
      const fullPage = Array.from({ length: 1000 }, (_, i) => ({
        id: `exec-cap-${i}`,
        taskId: "task-1",
        status: ExecutionStatus.RUNNING,
        startTime: new Date(Date.now() - 2 * 60 * 60 * 1000),
        executorAddress: "host:3002",
        errorMessage: null,
        endTime: null,
      }));
      execRepo.find.mockImplementation(async (opts: any) => {
        const conditions = Array.isArray(opts?.where)
          ? opts.where
          : [opts?.where];
        if (
          conditions.some((c: any) => c?.status === ExecutionStatus.RUNNING)
        ) {
          return fullPage;
        }
        return []; // PENDING scan
      });
      taskRepo.find.mockResolvedValue([]);
      taskRepo.findBy.mockResolvedValue([]);
      dataSource.transaction.mockImplementation(async (fn: any) =>
        fn({
          query: jest.fn(async () => [[], 1]),
          createQueryBuilder: () => makeUpdateQb({ affected: 0, raw: [] }),
        }),
      );

      await service.recoverStaleExecutions();

      const runningCalls = execRepo.find.mock.calls.filter((c) => {
        const conditions = Array.isArray(c[0]?.where)
          ? c[0].where
          : [c[0]?.where];
        return conditions.some(
          (cond: any) => cond?.status === ExecutionStatus.RUNNING,
        );
      });
      expect(runningCalls.length).toBe(20);
      // 首页无游标；第 2..20 页 where 是 keyset 游标 OR 双分支，游标值 = 满页
      // 最后一行（mock 恒回同一页，游标推进值相同）。
      expect(runningCalls[0][0].skip).toBeUndefined();
      expect(Array.isArray(runningCalls[0][0].where)).toBe(false);
      const lastRow = fullPage[fullPage.length - 1];
      for (let i = 1; i < runningCalls.length; i++) {
        expect(runningCalls[i][0].skip).toBeUndefined();
        expect(runningCalls[i][0].take).toBe(1000);
        expect(Array.isArray(runningCalls[i][0].where)).toBe(true);
        const branch2 = runningCalls[i][0].where[1];
        expect(branch2.startTime.value).toEqual(lastRow.startTime);
        expect(branch2.id.value).toBe(lastRow.id);
      }
    });

    it("uses per-task timeout bucket with TIMEOUT failure reason in batch UPDATE", async () => {
      await makeLeader();
      const staleExec = {
        id: "exec-timeout",
        taskId: "task-2",
        status: ExecutionStatus.RUNNING,
        startTime: new Date(Date.now() - 20 * 60 * 1000), // 20 min ago (N5: threshold = max(2×300s, 60s) = 10 min)
        executorAddress: "host:3002",
        errorMessage: null,
        endTime: null,
      };
      execRepo.find
        .mockResolvedValueOnce([staleExec])
        .mockResolvedValueOnce([]);
      // N5: the ACTIVE-task cutoff probe must not disturb the RUNNING scan.
      taskRepo.find.mockResolvedValue([]);
      taskRepo.findBy.mockResolvedValue([
        makeTask({ id: "task-2", timeout: 300 }),
      ]);
      const updateQb = makeUpdateQb({
        affected: 1,
        raw: [{ id: "exec-timeout", executorAddress: "host:3002" }],
      });
      dataSource.transaction.mockImplementation(async (fn: any) =>
        fn({
          query: jest.fn(async () => [[], 1]),
          createQueryBuilder: () => updateQb,
        }),
      );

      await service.recoverStaleExecutions();

      // A1: 条件 UPDATE 保留终态保护语义：仅 open 状态可被置 FAILED；
      // 形状统一由 task/execution-terminal 提供（门槛常量不再本处抄写）。
      // MUTEX-01：open 态门扩展为 PENDING/RUNNING/WAITING（排队态同属打开态）。
      // S3-C5：终态门之外追加「不得覆盖更新工作」判据（G-LEASE/G-NEWER/G-OCCUPIED，
      // 三者都在同一条 UPDATE 的 WHERE 里原子求值）——断言 SQL 形状而不只断言语义，
      // 因为「判据是否真的在 WHERE 里」正是本次修复的核心（先读后写会留 TOCTOU 窗口）。
      const [whereSql, whereParams] = updateQb.where.mock.calls[0] as [
        string,
        Record<string, unknown>,
      ];
      expect(whereSql).toContain(
        '"id" IN (:...ids) AND "status" IN (:...gate)',
      );
      // G-LEASE：不存在别的持有者留下的未过期租约
      expect(whereSql).toContain(
        'FROM "execution_finalizations" AS "live_lease"',
      );
      expect(whereSql).toContain(
        '"live_lease"."leaseExpiresAt" > :finalizationNow',
      );
      // G-NEWER：不存在 createdAt >= 本行的更新执行
      expect(whereSql).toContain('FROM "task_executions" AS "newer_run"');
      expect(whereSql).toContain(
        '"newer_run"."createdAt" >= "task_executions"."createdAt"',
      );
      // G-OCCUPIED：同任务没有另一条打开态执行
      expect(whereSql).toContain('FROM "task_executions" AS "open_run"');
      expect(whereSql).toContain('"open_run"."status" IN (:...openStatuses)');
      expect(whereParams).toEqual({
        ids: expect.arrayContaining(["exec-timeout"]),
        gate: [
          ExecutionStatus.PENDING,
          ExecutionStatus.RUNNING,
          ExecutionStatus.WAITING,
        ],
        finalizationNow: expect.any(Date),
        finalizationLeaseOwner: expect.any(String),
        openStatuses: [
          ExecutionStatus.PENDING,
          ExecutionStatus.RUNNING,
          ExecutionStatus.WAITING,
        ],
      });
      expect(updateQb.set).toHaveBeenCalledWith(
        expect.objectContaining({
          status: ExecutionStatus.TIMEOUT,
          failureReason: ExecutionFailureReason.TIMEOUT,
        }),
      );
    });

    it("should NOT touch fresh executions (within task timeout) — no transaction at all", async () => {
      await makeLeader();
      const freshExec = {
        id: "exec-fresh",
        taskId: "task-3",
        status: ExecutionStatus.RUNNING,
        startTime: new Date(Date.now() - 2 * 60 * 1000), // 2 min ago
        executorAddress: "host:3002",
      };
      execRepo.find
        .mockResolvedValueOnce([freshExec])
        .mockResolvedValueOnce([]);
      taskRepo.find.mockResolvedValue([
        makeTask({ id: "task-3", timeout: 600 }),
      ]);
      taskRepo.findBy.mockResolvedValue([
        makeTask({ id: "task-3", timeout: 600 }),
      ]);

      await service.recoverStaleExecutions();

      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(execRepo.save).not.toHaveBeenCalled();
      expect(dataSource.createQueryBuilder).not.toHaveBeenCalled();
    });

    it("sweeps never-dispatched PENDING executions with one conditional batch UPDATE", async () => {
      await makeLeader();
      const stalePending = {
        id: "exec-pending",
        taskId: "task-1",
        status: ExecutionStatus.PENDING,
        createdAt: new Date(Date.now() - 20 * 60 * 1000), // 20 min ago
      };
      execRepo.find
        .mockResolvedValueOnce([]) // RUNNING scan empty
        .mockResolvedValueOnce([stalePending]);
      taskRepo.find.mockResolvedValue([]); // N5 cutoff probe
      const pendingQb = makeUpdateQb({
        affected: 1,
        raw: [{ id: "exec-pending" }],
      });
      execRepo.createQueryBuilder.mockReturnValue(pendingQb);

      await service.recoverStaleExecutions();

      // A1: PENDING 超时回收复用同一入口，仅把门槛收窄为 [PENDING]。
      expect(pendingQb.where).toHaveBeenCalledWith(
        '"id" IN (:...ids) AND "status" IN (:...gate)',
        {
          ids: ["exec-pending"],
          gate: [ExecutionStatus.PENDING],
        },
      );
      expect(pendingQb.set).toHaveBeenCalledWith(
        expect.objectContaining({ status: ExecutionStatus.FAILED }),
      );
    });

    // R-10（DEEP_REVIEW 0ef3bbe）: PENDING sweep 必须下推 SQL 级 cutoff（createdAt
    // < grace cutoff）和 take（批量上限），避免恢复期数万行 PENDING 全量进内存。
    it("R-10: PENDING sweep query carries SQL cutoff (createdAt<grace) and take limit", async () => {
      await makeLeader();
      execRepo.find
        .mockResolvedValueOnce([]) // RUNNING scan empty
        .mockResolvedValueOnce([]); // PENDING scan empty → 单批即停
      taskRepo.find.mockResolvedValue([]); // N5 cutoff probe

      const before = Date.now();
      await service.recoverStaleExecutions();

      // 第二个 find 调用是 PENDING sweep（第一个是 RUNNING scan）
      const pendingFindArgs = execRepo.find.mock.calls[1][0] as {
        where: { status: string; createdAt: { value: Date; type: string } };
        take: number;
      };
      expect(pendingFindArgs.where.status).toBe(ExecutionStatus.PENDING);
      expect(pendingFindArgs.where.createdAt.type).toBe("lessThan");
      // grace = 10 min → cutoff ≈ now - 10min
      const cutoff = pendingFindArgs.where.createdAt.value.getTime();
      expect(cutoff).toBeLessThanOrEqual(before - 9 * 60 * 1000);
      expect(cutoff).toBeGreaterThan(before - 11 * 60 * 1000);
      // take 批量上限
      expect(pendingFindArgs.take).toBeGreaterThan(0);
      expect(pendingFindArgs.take).toBeLessThanOrEqual(1000);
    });

    it("R-10: PENDING sweep loops batches until a partial batch is returned", async () => {
      await makeLeader();
      // 第一批满批（1000 行）→ 继续；第二批 500 行（< 1000）→ 停
      const batch1 = Array.from({ length: 1000 }, (_, i) => ({
        id: `p1-${i}`,
        status: ExecutionStatus.PENDING,
        createdAt: new Date(Date.now() - 30 * 60 * 1000),
      }));
      const batch2 = Array.from({ length: 500 }, (_, i) => ({
        id: `p2-${i}`,
        status: ExecutionStatus.PENDING,
        createdAt: new Date(Date.now() - 30 * 60 * 1000),
      }));
      execRepo.find
        .mockResolvedValueOnce([]) // RUNNING scan
        .mockResolvedValueOnce(batch1) // PENDING batch 1
        .mockResolvedValueOnce(batch2); // PENDING batch 2
      taskRepo.find.mockResolvedValue([]);
      const pendingQb = makeUpdateQb({
        affected: 1500,
        raw: batch1.concat(batch2),
      });
      execRepo.createQueryBuilder.mockReturnValue(pendingQb);

      await service.recoverStaleExecutions();

      // PENDING find 共调用 2 次（RUNNING scan 是第 1 次，不在此列）
      const pendingFindCalls = execRepo.find.mock.calls.slice(1);
      expect(pendingFindCalls.length).toBe(2);
      // 两次都带 take 上限
      for (const call of pendingFindCalls) {
        expect((call[0] as { take: number }).take).toBeGreaterThan(0);
      }
    });

    it("does nothing when no running executions exist", async () => {
      await makeLeader();
      execRepo.find.mockResolvedValue([]);
      taskRepo.find.mockResolvedValue([]); // N5 cutoff probe
      await service.recoverStaleExecutions();
      expect(execRepo.save).not.toHaveBeenCalled();
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it("N5: scans with a cutoff of max(2×taskTimeout, 60s) for short-timeout tasks", async () => {
      await makeLeader();
      execRepo.find
        .mockResolvedValueOnce([]) // RUNNING scan
        .mockResolvedValueOnce([]); // PENDING sweep
      // timeout=10s → per-task threshold max(20s, 60s) = 60s
      // E-P1-R1: staleScanWindowMs 改 findOne(order by timeout ASC LIMIT 1)。
      taskRepo.findOne.mockResolvedValue({ id: "task-1", timeout: 10 });

      const before = Date.now();
      await service.recoverStaleExecutions();

      const runningScan = execRepo.find.mock.calls[0][0] as {
        where: { startTime: { value: Date; type: string } };
      };
      const cutoff = runningScan.where.startTime.value.getTime();
      // cutoff ≈ now - 60s (definitely NOT now - 1h)
      expect(runningScan.where.startTime.type).toBe("lessThan");
      expect(cutoff).toBeGreaterThan(before - 61_000);
      expect(cutoff).toBeLessThanOrEqual(before - 59_000);
    });

    it("N5: keeps the 1h fallback window when no task has a timeout", async () => {
      await makeLeader();
      execRepo.find.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
      // timeout=0（不限时）被 MoreThan(0) 排除 → findOne 返回 null → 1h 兜底。
      taskRepo.findOne.mockResolvedValue(null);

      const before = Date.now();
      await service.recoverStaleExecutions();

      const runningScan = execRepo.find.mock.calls[0][0] as {
        where: { startTime: { value: Date } };
      };
      const cutoff = runningScan.where.startTime.value.getTime();
      expect(cutoff).toBeLessThanOrEqual(before - 59 * 60 * 1000);
      expect(cutoff).toBeGreaterThan(before - 61 * 60 * 1000);
    });

    it("N5: per-row recovery threshold honours max(2×taskTimeout, 60s)", async () => {
      await makeLeader();
      // timeout=10s → threshold 60s. A 2-minute-old RUNNING row must be swept.
      const staleExec = {
        id: "exec-short",
        taskId: "task-1",
        status: ExecutionStatus.RUNNING,
        startTime: new Date(Date.now() - 2 * 60 * 1000),
        executorAddress: "host:3002",
      };
      execRepo.find
        .mockResolvedValueOnce([staleExec])
        .mockResolvedValueOnce([]);
      taskRepo.findOne.mockResolvedValue({ id: "task-1", timeout: 10 });
      taskRepo.findBy.mockResolvedValue([
        makeTask({ id: "task-1", timeout: 10 }),
      ]);
      const updateQb = makeUpdateQb({
        affected: 1,
        raw: [{ id: "exec-short", executorAddress: "host:3002" }],
      });
      dataSource.transaction.mockImplementation(async (fn: any) =>
        fn({
          query: jest.fn(async () => [[], 1]),
          createQueryBuilder: () => updateQb,
        }),
      );

      await service.recoverStaleExecutions();

      expect(updateQb.set).toHaveBeenCalledWith(
        expect.objectContaining({
          status: ExecutionStatus.TIMEOUT,
          failureReason: ExecutionFailureReason.TIMEOUT,
        }),
      );
    });

    it("N5: a row within max(2×taskTimeout, 60s) is left alone (short-timeout grace)", async () => {
      await makeLeader();
      // timeout=60s → threshold 120s. A 1-minute-old row is inside the grace
      // window even though it already exceeds the bare task timeout.
      const runningExec = {
        id: "exec-grace",
        taskId: "task-1",
        status: ExecutionStatus.RUNNING,
        startTime: new Date(Date.now() - 60 * 1000),
        executorAddress: "host:3002",
      };
      execRepo.find
        .mockResolvedValueOnce([runningExec])
        .mockResolvedValueOnce([]);
      taskRepo.find.mockResolvedValue([
        makeTask({ id: "task-1", timeout: 60 }),
      ]);
      taskRepo.findBy.mockResolvedValue([
        makeTask({ id: "task-1", timeout: 60 }),
      ]);

      await service.recoverStaleExecutions();

      expect(dataSource.transaction).not.toHaveBeenCalled();
    });
  });

  // CONSISTENCY-02: stale 恢复的执行器活性探测。timeout=300s → stale 阈值
  // max(2×300,60)=600s（10min），绝对兜底 max(6×300,30min)=30min。
  describe("recoverStaleExecutions liveness probe (CONSISTENCY-02)", () => {
    const mkExec = (ageMin: number, id = "exec-live") => ({
      id,
      taskId: "task-1",
      status: ExecutionStatus.RUNNING,
      startTime: new Date(Date.now() - ageMin * 60 * 1000),
      executorAddress: "host:3002",
      errorMessage: null,
      endTime: null,
    });
    const setupScan = (exec: unknown) => {
      execRepo.find
        .mockResolvedValueOnce([exec]) // RUNNING scan
        .mockResolvedValueOnce([]); // PENDING sweep
      taskRepo.find.mockResolvedValue([
        makeTask({ id: "task-1", timeout: 300 }),
      ]);
      taskRepo.findBy.mockResolvedValue([
        makeTask({ id: "task-1", timeout: 300 }),
      ]);
      dataSource.transaction.mockImplementation(async (fn: any) =>
        fn({
          query: jest.fn(async () => [[], 1]),
          createQueryBuilder: () =>
            makeUpdateQb({
              affected: 1,
              raw: [{ id: (exec as any).id, executorAddress: "host:3002" }],
            }),
        }),
      );
    };
    const reportRunning = (
      rows: Array<{
        // ADR-017 阶段 3：活性探测按**行身份**定位，故夹具必须能给出 id
        // （真实实现 select 了 id/address/status/runningExecutionIds 四列）。
        id?: string;
        address: string;
        status: ExecutorStatus;
        runningExecutionIds: string[] | null;
      }>,
    ) => {
      dataSource.getRepository.mockReturnValue({
        find: jest.fn().mockResolvedValue(rows),
      });
    };

    it("skips recovery when the executor is ONLINE and reports the id as running", async () => {
      await makeLeader();
      const exec = mkExec(20); // 20min > 10min stale, < 30min absolute floor
      setupScan(exec);
      reportRunning([
        {
          address: "host:3002",
          status: ExecutorStatus.ONLINE,
          runningExecutionIds: ["exec-live"],
        },
      ]);

      await service.recoverStaleExecutions();

      // Liveness probe ran, id is alive → no recovery transaction at all.
      expect(dataSource.getRepository).toHaveBeenCalledWith(Executor);
      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(dataSource.createQueryBuilder).not.toHaveBeenCalled();
    });

    it("recovers anyway once the absolute fallback (30min) is exceeded", async () => {
      await makeLeader();
      const exec = mkExec(40); // 40min > 30min absolute floor
      setupScan(exec);
      reportRunning([
        {
          address: "host:3002",
          status: ExecutorStatus.ONLINE,
          runningExecutionIds: ["exec-live"], // still falsely reported
        },
      ]);

      await service.recoverStaleExecutions();

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(dataSource.createQueryBuilder).toHaveBeenCalledTimes(1);
    });

    it("recovers when the executor is OFFLINE despite a stale report", async () => {
      await makeLeader();
      const exec = mkExec(20);
      setupScan(exec);
      reportRunning([
        {
          address: "host:3002",
          status: ExecutorStatus.OFFLINE,
          runningExecutionIds: ["exec-live"],
        },
      ]);

      await service.recoverStaleExecutions();

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    });

    // ADR-017 阶段 3（复查补口）反证：活性探测必须按**行身份**定位执行器。
    // 阶段 3 允许 pull 同址多行并存（ADR-017 §5）——旧实现用
    // `new Map(rows.map(ex => [ex.address, ex]))` 建地址索引，同址多行时**静默
    // 折叠为最后一行**：A 的健康长任务去读 B 的 runningExecutionIds，命中与否
    // 全凭巧合 → A 失去存活宽限被提前恢复成 FAILED。
    //
    // 反证：把 collectRunningLiveness 的定位改回纯地址索引 → 本用例转红。
    describe("ADR-017 阶段 3: liveness probe resolves by row identity", () => {
      it("defers recovery using the row that MATCHES executorId (not a duplicate-address peer)", async () => {
        await makeLeader();
        // 候选执行派发到 row-A，行身份已知。
        const exec = { ...mkExec(20), executorId: "row-a" };
        setupScan(exec);
        // 同址两行：row-B（先出现，ONLINE，但不含该 executionId）与
        // row-A（真正持有该执行，ONLINE，含该 id）。
        // 纯地址索引会折叠成 row-B → 探测判"不在跑" → 恢复（误杀）。
        reportRunning([
          {
            id: "row-b",
            address: "host:3002",
            status: ExecutorStatus.ONLINE,
            runningExecutionIds: ["some-other-exec"],
          },
          {
            id: "row-a",
            address: "host:3002",
            status: ExecutorStatus.ONLINE,
            runningExecutionIds: ["exec-live"],
          },
        ]);

        await service.recoverStaleExecutions();

        // 按行身份命中 row-A → 活性成立 → 不恢复。
        expect(dataSource.transaction).not.toHaveBeenCalled();
      });

      it("legacy row (no executorId) with an AMBIGUOUS duplicate address is NOT deferred", async () => {
        await makeLeader();
        // 存量行无行身份 + 同址两行 → 地址无法指代一行 → 保守不跳过
        // （= 本方法既有的失败方向：宁可恢复一次，也不放大容量误判）。
        const exec = mkExec(20); // 无 executorId
        setupScan(exec);
        reportRunning([
          {
            id: "row-b",
            address: "host:3002",
            status: ExecutorStatus.ONLINE,
            runningExecutionIds: ["exec-live"],
          },
          {
            id: "row-a",
            address: "host:3002",
            status: ExecutorStatus.ONLINE,
            runningExecutionIds: ["exec-live"],
          },
        ]);

        await service.recoverStaleExecutions();

        expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      });

      it("legacy row (no executorId) with a UNIQUE address keeps the original behaviour", async () => {
        await makeLeader();
        const exec = mkExec(20); // 无 executorId，单行部署 = 引入前的现实形态
        setupScan(exec);
        reportRunning([
          {
            id: "row-a",
            address: "host:3002",
            status: ExecutorStatus.ONLINE,
            runningExecutionIds: ["exec-live"],
          },
        ]);

        await service.recoverStaleExecutions();

        // 唯一地址命中 → 活性成立 → 不恢复（与引入前逐字节一致）。
        expect(dataSource.transaction).not.toHaveBeenCalled();
      });
    });

    it("recovers when the executor is ONLINE but the id is not in its report", async () => {
      await makeLeader();
      const exec = mkExec(20);
      setupScan(exec);
      reportRunning([
        {
          address: "host:3002",
          status: ExecutorStatus.ONLINE,
          runningExecutionIds: ["some-other-exec"],
        },
      ]);

      await service.recoverStaleExecutions();

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    });

    it("recovers when the executor never reported the field (null = old executor)", async () => {
      await makeLeader();
      const exec = mkExec(20);
      setupScan(exec);
      reportRunning([
        {
          address: "host:3002",
          status: ExecutorStatus.ONLINE,
          runningExecutionIds: null,
        },
      ]);

      await service.recoverStaleExecutions();

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    });

    it("recovers as before when the liveness lookup throws (probe degrades)", async () => {
      await makeLeader();
      const exec = mkExec(20);
      setupScan(exec);
      dataSource.getRepository.mockImplementation(() => {
        throw new Error("executor table unavailable");
      });

      await service.recoverStaleExecutions();

      // Degrade-to-recover: a failed probe must never silently suspend recovery.
      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    });
  });

  // correctness #4（docs/archive/audits/2026-12-01-optimization/correctness-security.md §4，P2）：
  // stale sweep 的**超时桶**（task 级超时判定 ⇒ 终态 TIMEOUT）绕过
  // `tasks.timeoutAction` —— `notify_only`（"宁可跑完也别杀"）也被下发 kill，
  // 缺省 `kill`（"绝不重试"）也被重排一次。
  //
  // 本组只覆盖超时桶；心跳失联的 stale 桶（task 无 timeout ⇒ FAILED/stale_recovered）
  // 刻意不参与分流，见本组最后一条控制用例。
  //
  // ⚠️ 反证入口：把 `resolveTimeoutBucketAction` 的 notify_only / unknown /
  // default 三档改回 `{ kill: true, retry: true }`（等价于删掉 1c 分流分支），
  // 第 1、3、4 条用例立刻转红（第 2 条是控制用例，改前后都绿）。
  describe("recoverStaleExecutions timeoutAction gating (correctness #4)", () => {
    /** 超时桶夹具：task.timeout=300 ⇒ 行进入 timedOut 桶（终态 TIMEOUT）。 */
    const timeoutExec = (overrides: Record<string, unknown> = {}) => ({
      id: "exec-timeout",
      taskId: "task-1",
      status: ExecutionStatus.RUNNING,
      // 2h 前：> max(2×300s, 60s) 逐行阈值，也 > 1h 扫描兜底窗口。
      startTime: new Date(Date.now() - 2 * 60 * 60 * 1000),
      executorAddress: "host:3002",
      executorId: "executor-1",
      retryCount: 0,
      triggerType: "cron",
      params: {},
      errorMessage: null,
      endTime: null,
      ...overrides,
    });

    /**
     * 扫描 + 事务替身：RUNNING 页返回夹具行、PENDING 回收页恒空；条件 UPDATE 的
     * RETURNING 返回一条 winner（否则 `recoveredRows` 为空，kill/retry 编排压根
     * 不会被触达——那样"未调用 kill"就是假绿）。
     */
    const installSweep = (
      exec: Record<string, unknown>,
      task: Task | null,
    ): { updateQb: ReturnType<typeof makeUpdateQb> } => {
      execRepo.find
        .mockResolvedValueOnce([exec]) // RUNNING 扫描页
        .mockResolvedValueOnce([]); // PENDING 回收页
      taskRepo.find.mockResolvedValue(task ? [task] : []);
      taskRepo.findBy.mockResolvedValue(task ? [task] : []);
      const updateQb = makeUpdateQb({
        affected: 1,
        raw: [{ id: exec.id, executorAddress: exec.executorAddress }],
      });
      dataSource.transaction.mockImplementation(async (fn: any) =>
        fn({
          query: jest.fn(async () => [[], 1]),
          createQueryBuilder: () => updateQb,
        }),
      );
      return { updateQb };
    };

    /** 本 tick 的 warn 全文（断言观测口径时用）。 */
    const warnLog = (spy: jest.SpyInstance): string =>
      spy.mock.calls.map((c) => String(c[0])).join("\n");

    /**
     * 动作分布指标读数：`autoflow_sweep_timeout_action_total{action=…}`。
     * undefined = 该档本 tick 一次都没记（recordRuntime 只在该档有行时才写）。
     */
    const actionMetric = (action: string): number | undefined =>
      getRuntimeCountersSnapshot()
        .get("autoflow_sweep_timeout_action_total")
        ?.get(JSON.stringify({ action }));

    // 计数器是模块级进程内状态（跨 spec 共享）⇒ 每例先清零，避免上一例的 +1
    // 把本例的"恰好记 1"伪装成 2（与 finalization-guard.spec 同款隔离）。
    beforeEach(() => {
      resetRuntimeMetrics();
    });

    it("notify_only: no kill and no re-enqueue for a timeout-bucket recovery", async () => {
      await makeLeader();
      const exec = timeoutExec();
      const task = makeTask({
        id: "task-1",
        timeout: 300,
        maxRetry: 3,
        timeoutAction: "notify_only",
      });
      const { updateQb } = installSweep(exec, task);
      const warnSpy = jest.spyOn((service as any).logger, "warn");

      await service.recoverStaleExecutions();

      // ① 行为：两条下发通道都不得被触达（旧实现两者各 1 次 ⇒ 本断言必红）。
      expect(executorService.notifyExecutorKill).not.toHaveBeenCalled();
      expect(executorService.scheduleRetryAfterRecovery).not.toHaveBeenCalled();
      // 连预算都不该问：notify_only 根本不进 kill/retry 编排。
      expect(executorService.hasRetryBudget).not.toHaveBeenCalled();
      // ② 终态语义不因策略改变（仍是 TIMEOUT + failureReason=TIMEOUT）。
      expect(updateQb.set).toHaveBeenCalledWith(
        expect.objectContaining({
          status: ExecutionStatus.TIMEOUT,
          failureReason: ExecutionFailureReason.TIMEOUT,
        }),
      );
      // ③ 观测：单条 warn 含 taskId/execId（定位到行）+ 聚合指标（分布面）。
      const logged = warnLog(warnSpy);
      expect(logged).toContain("REC-01-timeout-action:notify_only");
      expect(logged).toContain("task=task-1");
      expect(logged).toContain("exec=exec-timeout");
      warnSpy.mockRestore();
      // ④ 聚合面：动作分布指标恰好记 1 行，且该维度值确实登记在
      //    RUNTIME_COUNTERS 的标签闭集里（防写点与登记面漂移）。
      expect(actionMetric("notify_only")).toBe(1);
      expect(
        RUNTIME_COUNTERS.autoflow_sweep_timeout_action_total.labelValueSets.map(
          (s2) => s2.action,
        ),
      ).toContain("notify_only");
    });

    // 控制用例（改前改后都绿）：显式 kill 保留改前行为——kill + 预算内重排。
    it("kill (explicit): kill and re-enqueue exactly once each", async () => {
      await makeLeader();
      const exec = timeoutExec();
      const task = makeTask({
        id: "task-1",
        timeout: 300,
        maxRetry: 3,
        timeoutAction: "kill",
      });
      installSweep(exec, task);

      await service.recoverStaleExecutions();

      expect(executorService.hasRetryBudget).toHaveBeenCalledWith(task, exec);
      expect(executorService.notifyExecutorKill).toHaveBeenCalledTimes(1);
      expect(executorService.notifyExecutorKill).toHaveBeenCalledWith(
        "exec-timeout",
        "host:3002",
        "executor-1",
      );
      expect(executorService.scheduleRetryAfterRecovery).toHaveBeenCalledTimes(
        1,
      );
      expect(executorService.scheduleRetryAfterRecovery).toHaveBeenCalledWith(
        task,
        exec,
        "stale_recovery",
      );
      // kill 必须先于 re-enqueue（既有防双跑语义不变）。
      expect(
        executorService.notifyExecutorKill.mock.invocationCallOrder[0],
      ).toBeLessThan(
        executorService.scheduleRetryAfterRecovery.mock.invocationCallOrder[0],
      );
    });

    it("kill_retry: kill and re-enqueue (contract value, unchanged)", async () => {
      await makeLeader();
      const exec = timeoutExec();
      const task = makeTask({
        id: "task-1",
        timeout: 300,
        maxRetry: 3,
        timeoutAction: "kill_retry",
      });
      installSweep(exec, task);

      await service.recoverStaleExecutions();

      expect(executorService.notifyExecutorKill).toHaveBeenCalledTimes(1);
      expect(executorService.scheduleRetryAfterRecovery).toHaveBeenCalledTimes(
        1,
      );
    });

    it("unknown value: kill once, never re-enqueue (conservative), warns once", async () => {
      await makeLeader();
      const exec = timeoutExec();
      const task = makeTask({
        id: "task-1",
        timeout: 300,
        maxRetry: 3,
        // 脏数据 / 未来新增枚举而 sweep 未跟进：语义未知 ⇒ 保守。
        timeoutAction: "kill-and-dance",
      });
      installSweep(exec, task);
      const warnSpy = jest.spyOn((service as any).logger, "warn");

      await service.recoverStaleExecutions();

      // 旧实现：kill 1 + retry 1 ⇒ retry 断言必红。
      expect(executorService.notifyExecutorKill).toHaveBeenCalledTimes(1);
      expect(executorService.scheduleRetryAfterRecovery).not.toHaveBeenCalled();
      const logged = warnLog(warnSpy);
      expect(logged).toContain("REC-01-timeout-action:unknown");
      expect(logged).toContain("exec=exec-timeout");
      expect(logged).toContain("kill-and-dance");
      warnSpy.mockRestore();
      expect(actionMetric("unknown")).toBe(1);
      // 未知值不重排 ⇒ 不会落 kill 档的计数。
      expect(actionMetric("kill")).toBeUndefined();
    });

    // 控制用例（改前改后都绿，但它**钉住了一条刻意的语义取舍**）：缺省 NULL 与
    // 显式 `kill` 同口径（kill + 预算重排），因为既有 251 条里
    // `broadcast recovery fan-out` 的两条用例已经把「timeout=300 + 未配
    // timeoutAction ⇒ 逐目标 kill + retry」钉成期望。审计 §4 里「缺省 kill 也被
    // 重排」的**默认档**因此是本次的已知残余（见交付风险），本切片收口的是
    // notify_only 与未知值两档。
    it("default (NULL) timeoutAction: stays kill + re-enqueue (documented trade-off)", async () => {
      await makeLeader();
      const exec = timeoutExec();
      const task = makeTask({
        id: "task-1",
        timeout: 300,
        maxRetry: 3,
        timeoutAction: null,
      });
      installSweep(exec, task);

      await service.recoverStaleExecutions();

      expect(executorService.notifyExecutorKill).toHaveBeenCalledTimes(1);
      expect(executorService.scheduleRetryAfterRecovery).toHaveBeenCalledTimes(
        1,
      );
      // 观测仍按 action 分档计数（指标面，不刷日志）。
      expect(actionMetric("default")).toBe(1);
    });

    // 控制用例（requirement：只改超时桶）：心跳失联的 stale 桶与 timeoutAction
    // 无关——即使任务配了 notify_only，该桶照旧 kill + 预算重排。
    it("stale bucket (heartbeat loss) is not gated by timeoutAction", async () => {
      await makeLeader();
      const exec = timeoutExec();
      // timeout=0 ⇒ 不参与 taskTimeouts ⇒ 落 stale 桶（FAILED/stale_recovered）
      const task = makeTask({
        id: "task-1",
        timeout: 0,
        maxRetry: 3,
        timeoutAction: "notify_only",
      });
      const { updateQb } = installSweep(exec, task);

      await service.recoverStaleExecutions();

      expect(updateQb.set).toHaveBeenCalledWith(
        expect.objectContaining({
          status: ExecutionStatus.FAILED,
          failureReason: ExecutionFailureReason.STALE_RECOVERED,
        }),
      );
      expect(executorService.notifyExecutorKill).toHaveBeenCalledTimes(1);
      expect(executorService.scheduleRetryAfterRecovery).toHaveBeenCalledTimes(
        1,
      );
    });
  });

  // correctness-security #3 止血：广播执行行没有执行器身份
  // （`dispatchBroadcast` 全程不写 executorId/executorAddress）⇒
  // `collectRunningLiveness` 在 `if (!addr) continue` 处跳过 ⇒ 机队仍在跑也被判
  // TIMEOUT/FAILED、`notifyExecutorKill` 因地址为空直接 return（零 kill）、
  // 随后按预算再广播一次 ⇒ **真双跑**。
  //
  // 止血：候选集排除「广播且无执行器身份」的行（语义 `isBroadcast = false OR
  // executorAddress IS NOT NULL`）。根治需把扇出目标落到行上
  // （broadcastTargetIds），见 correctness-security #3 / docs/AGENT_HANDOFF.md。
  //
  // 本组用例内存 DB 如实求值候选谓词（含广播行排除项）：
  // ⚠️ 反证入口——把实现里的排除项删掉，「exec-broadcast」行就会回到候选集被
  // 判 TIMEOUT/FAILED，前三条用例全部转红。
  describe("recoverStaleExecutions broadcast stopgap (correctness #3)", () => {
    const mkRow = (overrides: Record<string, unknown> = {}) => ({
      id: "exec-broadcast",
      taskId: "task-1",
      status: ExecutionStatus.RUNNING,
      // 20min > max(2×300s, 60s) = 10min ⇒ 超 stale 阈值（未到绝对兜底）。
      startTime: new Date(Date.now() - 20 * 60 * 1000),
      // 缺省夹具 = 广播行的真实落库形态：isBroadcast=true 且身份列双空。
      isBroadcast: true,
      executorId: null,
      executorAddress: null,
      errorMessage: null,
      endTime: null,
      ...overrides,
    });

    /** startTime 维度的算子求值（lessThan / moreThan / equal / and）。 */
    const matchesTimeOp = (op: any, v: Date): boolean => {
      switch (op?.type) {
        case "lessThan":
          return v < op.value;
        case "moreThan":
          return v > op.value;
        case "equal":
          return v.getTime() === new Date(op.value).getTime();
        case "and":
          return (op.value as any[]).every((child) => matchesTimeOp(child, v));
        default:
          throw new Error(`unexpected time operator: ${op?.type}`);
      }
    };

    /**
     * 广播行排除项求值（correctness #3 根治后**收窄**为「没有目标集合」）：
     *
     * `("isBroadcast" IS NOT TRUE OR "executorAddress" IS NOT NULL
     *   OR ("broadcastTargetIds" IS NOT NULL AND jsonb_typeof(...) = 'array'
     *       AND jsonb_array_length(...) > 0))`
     *
     * - 缺键（实现里没有排除项）⇒ 按"无排除"放行 = 旧行为（反证要暴露的形态）。
     * - 出现别的算子形态 ⇒ 抛错（用例红），不静默放行。
     * - NULL 语义：`isBroadcast` 为 null/undefined 视为非广播（实体契约）；
     *   `broadcastTargetIds` 为 null/非数组/空数组 = 「没有目标集合」。
     */
    const matchesBroadcastExclusion = (op: any, row: any): boolean => {
      if (op === undefined) return true;
      if (op?.type !== "raw") {
        throw new Error(`unexpected isBroadcast operator: ${op?.type}`);
      }
      const hasTargets =
        Array.isArray(row.broadcastTargetIds) &&
        row.broadcastTargetIds.length > 0;
      return (
        row.isBroadcast !== true || row.executorAddress != null || hasTargets
      );
    };

    /** 内存 DB：如实求值 sweep 的候选谓词；PENDING 扫描恒空。 */
    const installFind = (rows: any[]) => {
      execRepo.find.mockImplementation(async (opts: any) => {
        const branches = Array.isArray(opts?.where)
          ? opts.where
          : [opts?.where];
        if (!branches.some((b: any) => b?.status === ExecutionStatus.RUNNING)) {
          // PENDING 桶（未派发回收）——本组用例不覆盖，恒空。
          return [];
        }
        return rows.filter(
          (r) =>
            r.status === ExecutionStatus.RUNNING &&
            branches.some(
              (b: any) =>
                b?.status === ExecutionStatus.RUNNING &&
                matchesTimeOp(b.startTime, r.startTime) &&
                // 游标分支只有 `id: MoreThan(cursor.id)` 一种形态。
                (b.id ? r.id > b.id.value : true) &&
                matchesBroadcastExclusion(b.isBroadcast, r),
            ),
        );
      });
    };

    /** 任务级 timeout=300s：超时桶（TIMEOUT）语义，与 CONSISTENCY-02 同档。 */
    const setupTask = () => {
      // staleScanWindowMs() 只看「最短 timeout」那一行（findOne + ORDER BY）：
      // timeout=300s ⇒ 扫描窗口 max(2×300,60)=10min，故 20min 前的行会进入候选
      // （窗口留在 1h 兜底的话，20min 的行连扫描都进不来，用例就测不到止血）。
      taskRepo.findOne.mockResolvedValue({ id: "task-1", timeout: 300 });
      taskRepo.find.mockResolvedValue([
        makeTask({ id: "task-1", timeout: 300 }),
      ]);
      taskRepo.findBy.mockResolvedValue([
        makeTask({ id: "task-1", timeout: 300 }),
      ]);
    };

    /** 事务替身：记录终态 UPDATE 的 ids 与 patch（断言实际副作用）。 */
    const installTransaction = () => {
      const qb = makeUpdateQb({ affected: 0, raw: [] });
      const manager = {
        query: jest.fn(async () => [[], 1]),
        createQueryBuilder: () => qb,
      };
      dataSource.transaction.mockImplementation(async (fn: any) => fn(manager));
      return qb;
    };

    it("STOPGAP: a broadcast row without executor identity past the stale threshold is NOT judged TIMEOUT/FAILED", async () => {
      await makeLeader();
      // 广播行：isBroadcast=true，executorId/executorAddress 双空（dispatchBroadcast
      // 的真实落库形态）。机队其实仍在跑，但 sweep 探测不到。
      const broadcastRow = mkRow({ id: "exec-broadcast" });
      installFind([broadcastRow]);
      setupTask();
      const qb = installTransaction();
      // 排除计数：本轮有 1 条广播行被挡在候选集外。
      execRepo.count.mockResolvedValue(1);

      await service.recoverStaleExecutions();

      // ① 行为（反证主判据）：该行不进任何回收桶 → 没有终态事务、没有 UPDATE、
      //    没有 kill、没有重试。把实现里的候选排除项删掉 ⇒ 这里立刻变红
      //    （广播行被置 TIMEOUT + 触发 re-enqueue = 真双跑起点）。
      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(qb.where).not.toHaveBeenCalled();
      expect(executorService.notifyExecutorKill).not.toHaveBeenCalled();
      expect(executorService.scheduleRetryAfterRecovery).not.toHaveBeenCalled();
      // ② 形态：候选 WHERE 真的带上了排除项（Raw：整体替换该键条件，跨列 OR，
      //    不会与既有的 status AND startTime 抢优先级）。
      const scanWhere = execRepo.find.mock.calls[0][0].where;
      expect(scanWhere.status).toBe(ExecutionStatus.RUNNING);
      expect(scanWhere.isBroadcast.type).toBe("raw");
      const exclusionSql = scanWhere.isBroadcast.getSql(
        "TaskExecution.isBroadcast",
      );
      expect(exclusionSql).toContain(
        '"TaskExecution"."isBroadcast" IS NOT TRUE',
      );
      expect(exclusionSql).toContain(
        '"TaskExecution"."executorAddress" IS NOT NULL',
      );
      // 根治（迁移 1790000000202）后排除项**收窄**：带目标集合的广播行走逃生口
      // （不再被排除）。`jsonb_typeof` 守卫不可省——`jsonb_array_length` 对服
      // 标量输入直接报错，脏数据会让整个 sweep 查询红掉。
      expect(exclusionSql).toContain(
        '"TaskExecution"."broadcastTargetIds" IS NOT NULL',
      );
      expect(exclusionSql).toContain(
        'jsonb_typeof("TaskExecution"."broadcastTargetIds") = \'array\'',
      );
      expect(exclusionSql).toContain(
        'jsonb_array_length("TaskExecution"."broadcastTargetIds") > 0',
      );
    });

    it("control: a non-broadcast stale row is still judged TIMEOUT (the stopgap does not suspend recovery)", async () => {
      await makeLeader();
      // 同 age 的普通行（非广播 + 有 executorAddress）——必须照常进超时桶。
      const normalRow = mkRow({
        id: "exec-normal",
        isBroadcast: false,
        executorAddress: "host:3002",
      });
      installFind([normalRow]);
      setupTask();
      const qb = installTransaction();
      execRepo.count.mockResolvedValue(0);

      await service.recoverStaleExecutions();

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(qb.where).toHaveBeenCalledTimes(1);
      const [whereSql, params] = qb.where.mock.calls[0];
      expect(whereSql).toContain('"status" IN (:...gate)');
      expect(params.ids).toEqual(["exec-normal"]);
      expect(qb.set.mock.calls[0][0]).toMatchObject({
        status: ExecutionStatus.TIMEOUT,
        failureReason: ExecutionFailureReason.TIMEOUT,
      });
    });

    it("a broadcast row that DOES have an executor address keeps the original recovery path", async () => {
      // 排除项只挡「无身份」的广播行，不是"广播行一律不回收"——
      // 存量修复 / 根治（broadcastTargetIds 落到 executorAddress）后自动回到扫描。
      await makeLeader();
      const broadcastWithAddress = mkRow({
        id: "exec-broadcast-addressed",
        isBroadcast: true,
        executorAddress: "host:3002",
      });
      installFind([broadcastWithAddress]);
      setupTask();
      const qb = installTransaction();
      execRepo.count.mockResolvedValue(0);

      await service.recoverStaleExecutions();

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(qb.where.mock.calls[0][1].ids).toEqual([
        "exec-broadcast-addressed",
      ]);
    });

    it("records how many broadcast rows WITHOUT a target set were excluded (observability)", async () => {
      await makeLeader();
      installFind([]);
      setupTask();
      installTransaction();
      execRepo.count.mockResolvedValue(3);
      const warnSpy = jest.spyOn((service as any).logger, "warn");

      await service.recoverStaleExecutions();

      // 计数查询的谓词必须与排除项**严格互补**（否则两个口径会各自漂移）。
      // 根治后语义 = 「**无目标集合**的广播行数」：除了 status/startTime/
      // isBroadcast=TRUE/executorAddress IS NULL，还必须带上「不是非空数组」
      // 这一支（否则会把已经能进扫描的行算成"被排除"）。
      expect(execRepo.count).toHaveBeenCalledTimes(1);
      const countWhere = execRepo.count.mock.calls[0][0].where;
      expect(countWhere.status).toBe(ExecutionStatus.RUNNING);
      expect(countWhere.isBroadcast).toBe(true);
      expect(countWhere.executorAddress.type).toBe("isNull");
      expect(countWhere.startTime.type).toBe("lessThan");
      expect(countWhere.broadcastTargetIds.type).toBe("raw");
      const countSql = countWhere.broadcastTargetIds.getSql(
        "TaskExecution.broadcastTargetIds",
      );
      expect(countSql).toContain(
        '"TaskExecution"."broadcastTargetIds" IS NULL',
      );
      expect(countSql).toContain("jsonb_array_length");
      // 观测口径：logger（recordRuntime 需先在 metrics/runtime-metrics.ts 注册
      // 计数器，不在本切片写域内）。文案必须点明**新的语义**（无目标集合），
      // 否则运维会把「管不到的广播行」误读成「所有广播行」。
      const warned = warnSpy.mock.calls.map((c) => String(c[0]));
      expect(warned.some((m) => m.includes("REC-01-broadcast: 3"))).toBe(true);
      expect(warned.some((m) => m.includes("correctness-security #3"))).toBe(
        true,
      );
      expect(warned.some((m) => m.includes("NO broadcastTargetIds"))).toBe(
        true,
      );
    });

    it("treats isBroadcast = NULL (pre-migration rows) as non-broadcast — the exclusion must not lose them", async () => {
      // 实体契约：isBroadcast 可空且存量行不回填，"保守按非广播处理"。
      // 若排除项写成 `= false`，NULL 行既不在候选集也不在排除集 ⇒ 永久 RUNNING。
      await makeLeader();
      const legacyRow = mkRow({
        id: "exec-legacy-null-broadcast",
        isBroadcast: null,
        executorAddress: null,
      });
      installFind([legacyRow]);
      setupTask();
      const qb = installTransaction();
      execRepo.count.mockResolvedValue(0);

      await service.recoverStaleExecutions();

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(qb.where.mock.calls[0][1].ids).toEqual([
        "exec-legacy-null-broadcast",
      ]);
    });
  });

  // P2: sweep 重试预算兑现。worker 在 claim 后崩溃的执行只能等 stale sweep
  // 收敛（processor 不再 claim RUNNING），sweep 赢家必须在预算未耗尽时
  // re-enqueue（新 PENDING execution + 入队），且 re-enqueue 前先 best-effort
  // kill 原执行器进程。开关 STALE_RECOVERY_RETRY_ENABLED 默认开。
  // correctness #3 **根治**（阶段 ④）：广播行恢复时的**逐目标**收尾。
  //
  // 反证（旧实现必红）：恢复路径只调一次 `notifyExecutorKill(exec.id, null,
  // null)`（地址为空 ⇒ 内部 `if (!executorAddress) return;` ⇒ **零 kill**），
  // 然后照常 re-enqueue ⇒ 机队上出现同一任务的第二副本（真双跑）。
  describe("recoverStaleExecutions broadcast recovery fan-out (correctness #3 phase ④)", () => {
    const BROADCAST_ID = "exec-broadcast-recover";
    const mkRow = (overrides: Record<string, unknown> = {}) => ({
      id: BROADCAST_ID,
      taskId: "task-1",
      taskName: "broadcast-task",
      status: ExecutionStatus.RUNNING,
      // 2h 前：远超 max(2×300s,60s) 与绝对兜底 max(6×300s,5min) ⇒ 必被恢复。
      startTime: new Date(Date.now() - 2 * 60 * 60 * 1000),
      isBroadcast: true,
      executeMode: "broadcast",
      executorId: null,
      executorAddress: null,
      broadcastTargetIds: ["row-a", "row-b"],
      retryCount: 0,
      triggerType: "cron",
      params: {},
      errorMessage: null,
      endTime: null,
      ...overrides,
    });

    const matchesTimeOp = (op: any, v: Date): boolean => {
      switch (op?.type) {
        case "lessThan":
          return v < op.value;
        case "moreThan":
          return v > op.value;
        case "equal":
          return v.getTime() === new Date(op.value).getTime();
        case "and":
          return (op.value as any[]).every((child) => matchesTimeOp(child, v));
        default:
          throw new Error(`unexpected time operator: ${op?.type}`);
      }
    };

    const matchesExclusion = (op: any, row: any): boolean => {
      if (op?.type !== "raw") {
        throw new Error(`unexpected isBroadcast operator: ${op?.type}`);
      }
      const hasTargets =
        Array.isArray(row.broadcastTargetIds) &&
        row.broadcastTargetIds.length > 0;
      return (
        row.isBroadcast !== true || row.executorAddress != null || hasTargets
      );
    };

    /** 扫描恒只返回给定行（PENDING 桶恒空）。 */
    const setupScan = (row: any, task: Task) => {
      execRepo.find.mockImplementation(async (opts: any) => {
        const branches = Array.isArray(opts?.where)
          ? opts.where
          : [opts?.where];
        if (!branches.some((b: any) => b?.status === ExecutionStatus.RUNNING)) {
          return [];
        }
        return branches.some(
          (b: any) =>
            b?.status === ExecutionStatus.RUNNING &&
            matchesTimeOp(b.startTime, row.startTime) &&
            (b.id ? row.id > b.id.value : true) &&
            matchesExclusion(b.isBroadcast, row),
        )
          ? [row]
          : [];
      });
      taskRepo.findOne.mockResolvedValue({ id: "task-1", timeout: 300 });
      taskRepo.find.mockResolvedValue([task]);
      taskRepo.findBy.mockResolvedValue([task]);
      const updateQb = makeUpdateQb({
        affected: 1,
        raw: [{ id: row.id, executorAddress: null }],
      });
      dataSource.transaction.mockImplementation(async (fn: any) =>
        fn({
          query: jest.fn(async () => [[], 1]),
          createQueryBuilder: () => updateQb,
        }),
      );
      return updateQb;
    };

    /**
     * 执行器快照的**两次**查询替身：① 活性探测（判 defer）；② kill 之后的复探
     * （判"能否重试"）。返回两段的 mock 供断言。
     */
    const reportExecutorsSequence = (
      first: Array<Record<string, unknown>>,
      second: Array<Record<string, unknown>> | Error,
    ) => {
      const find = jest.fn();
      find.mockResolvedValueOnce(first);
      if (second instanceof Error) find.mockRejectedValueOnce(second);
      else find.mockResolvedValueOnce(second);
      dataSource.getRepository.mockReturnValue({ find });
      return find;
    };

    const targetRow = (
      id: string,
      extra: Record<string, unknown> = {},
    ): Record<string, unknown> => ({
      id,
      address: `host-${id}:3002`,
      status: ExecutorStatus.ONLINE,
      runningExecutionIds: [],
      ...extra,
    });

    it("kills EVERY broadcast target and releases EVERY broadcast slot before retry", async () => {
      await makeLeader();
      const row = mkRow();
      setupScan(row, makeTask({ id: "task-1", timeout: 300, maxRetry: 3 }));
      // ① 活性探测：两个目标都不在上报本 executionId（已死）⇒ 不 defer。
      // ② kill 之后的复探：同样都不在上报 ⇒ 允许重试。
      reportExecutorsSequence(
        [targetRow("row-a"), targetRow("row-b")],
        [targetRow("row-a"), targetRow("row-b")],
      );

      await service.recoverStaleExecutions();

      // 逐目标 kill（每个目标带自己的 address + executorId：pull 同址多行也不会
      // 进错队列）。
      expect(executorService.notifyExecutorKill).toHaveBeenCalledTimes(2);
      expect(
        executorService.notifyExecutorKill.mock.calls.map((c: any[]) => c),
      ).toEqual([
        [BROADCAST_ID, "host-row-a:3002", "row-a"],
        [BROADCAST_ID, "host-row-b:3002", "row-b"],
      ]);
      // 逐目标释放**广播占坑**（按 id，不是 runningTaskCount）。
      expect(executorService.releaseBroadcastSlotById).toHaveBeenCalledTimes(2);
      expect(
        executorService.releaseBroadcastSlotById.mock.calls.map(
          (c: any[]) => c[0],
        ),
      ).toEqual(["row-a", "row-b"]);
      // 收尾之后才允许重试，且 kill 必须先于重排。
      expect(executorService.scheduleRetryAfterRecovery).toHaveBeenCalledTimes(
        1,
      );
      expect(
        executorService.notifyExecutorKill.mock.invocationCallOrder[1],
      ).toBeLessThan(
        executorService.scheduleRetryAfterRecovery.mock.invocationCallOrder[0],
      );
    });

    it("suppresses the retry when a target still reports the execution after the kill fan-out", async () => {
      await makeLeader();
      const row = mkRow();
      setupScan(row, makeTask({ id: "task-1", timeout: 300, maxRetry: 3 }));
      // kill 之后 row-b 仍在上报 ⇒ 无法证明已终止 ⇒ 本轮不重派（只释放）。
      reportExecutorsSequence(
        [targetRow("row-a"), targetRow("row-b")],
        [
          targetRow("row-a"),
          targetRow("row-b", { runningExecutionIds: [BROADCAST_ID] }),
        ],
      );
      const warnSpy = jest.spyOn((service as any).logger, "warn");

      await service.recoverStaleExecutions();

      expect(executorService.notifyExecutorKill).toHaveBeenCalledTimes(2);
      // 释放照做（占坑不泄漏）……
      expect(executorService.releaseBroadcastSlotById).toHaveBeenCalledTimes(2);
      // ……但绝不重派（双跑的唯一入口就在这里）。
      expect(executorService.scheduleRetryAfterRecovery).not.toHaveBeenCalled();
      const warned = warnSpy.mock.calls.map((c) => String(c[0]));
      expect(
        warned.some(
          (m) => m.includes("REC-01-broadcast-retry") && m.includes("row-b"),
        ),
      ).toBe(true);
    });

    it("suppresses the retry when the recorded target rows no longer exist", async () => {
      await makeLeader();
      const row = mkRow({ broadcastTargetIds: ["row-gone"] });
      setupScan(row, makeTask({ id: "task-1", timeout: 300, maxRetry: 3 }));
      // 探测：目标行已被删除（空快照）⇒ 不 defer；复探同样为空。
      reportExecutorsSequence([], []);
      const warnSpy = jest.spyOn((service as any).logger, "warn");

      await service.recoverStaleExecutions();

      // 没有可寻路的目标 ⇒ 一个 kill 都发不出去（不是"零 kill 装作成功"）。
      expect(executorService.notifyExecutorKill).not.toHaveBeenCalled();
      expect(executorService.scheduleRetryAfterRecovery).not.toHaveBeenCalled();
      expect(
        warnSpy.mock.calls
          .map((c) => String(c[0]))
          .some((m) => m.includes("none of them resolves")),
      ).toBe(true);
    });

    it("suppresses the retry when the post-kill re-probe degrades", async () => {
      await makeLeader();
      const row = mkRow();
      setupScan(row, makeTask({ id: "task-1", timeout: 300, maxRetry: 3 }));
      reportExecutorsSequence(
        [targetRow("row-a"), targetRow("row-b")],
        new Error("connection terminated"),
      );
      const warnSpy = jest.spyOn((service as any).logger, "warn");

      await service.recoverStaleExecutions();

      expect(executorService.scheduleRetryAfterRecovery).not.toHaveBeenCalled();
      expect(
        warnSpy.mock.calls
          .map((c) => String(c[0]))
          .some((m) => m.includes("liveness re-probe failed")),
      ).toBe(true);
    });

    it("does not release a target slot twice when the callback already claimed the gate", async () => {
      await makeLeader();
      const row = mkRow();
      setupScan(row, makeTask({ id: "task-1", timeout: 300, maxRetry: 3 }));
      reportExecutorsSequence(
        [targetRow("row-a"), targetRow("row-b")],
        [targetRow("row-a"), targetRow("row-b")],
      );
      // 回调已为两个目标抢到 SETNX 闸 ⇒ sweep 不得再减。
      redisLockService.setIfAbsent.mockResolvedValue(false);

      await service.recoverStaleExecutions();

      expect(redisLockService.setIfAbsent).toHaveBeenCalledTimes(2);
      expect(redisLockService.setIfAbsent).toHaveBeenCalledWith(
        // 键模板必须与回调侧**逐字一致**（否则迟到回调会再减一格）。
        `slot-release:${BROADCAST_ID}:host-row-a:3002`,
        10 * 60_000,
      );
      expect(executorService.releaseBroadcastSlotById).not.toHaveBeenCalled();
    });

    it("uses the SAME slot-release key template as the callback collaborator", () => {
      // 两处字面量必须一致——没有类型系统能钉住它，故用源码级契约断言
      // （先例：protocol-version-consistency.spec.ts 读源文本钉三端常量）。
      const keyPattern =
        /slot-release:\$\{executionId\}:\$\{(?:address|targetAddress)\}/;
      const schedulerSrc = fs.readFileSync(
        path.resolve(__dirname, "../scheduler.service.ts"),
        "utf8",
      );
      const callbackSrc = fs.readFileSync(
        path.resolve(
          __dirname,
          "../../task/execution-callback.collaborator.ts",
        ),
        "utf8",
      );
      expect(schedulerSrc).toMatch(keyPattern);
      expect(callbackSrc).toContain("slot-release:${executionId}:${address}");
    });

    it("control: a single (non-broadcast) row keeps the one-shot kill + retry path", async () => {
      await makeLeader();
      const row = mkRow({
        id: "exec-single",
        isBroadcast: false,
        broadcastTargetIds: null as unknown as string[],
        executorAddress: "host:3002",
      });
      setupScan(row, makeTask({ id: "task-1", timeout: 300, maxRetry: 3 }));
      reportExecutorsSequence([], []);

      await service.recoverStaleExecutions();

      expect(executorService.notifyExecutorKill).toHaveBeenCalledTimes(1);
      expect(executorService.notifyExecutorKill).toHaveBeenCalledWith(
        "exec-single",
        "host:3002",
        // 夹具行的 executorId 显式为 null（迁移前存量行形态）⇒ 原样透传，
        // 由 notifyExecutorKill 回落地址寻路并 warn（既有语义，未改）。
        null,
      );
      expect(executorService.releaseBroadcastSlotById).not.toHaveBeenCalled();
      expect(executorService.scheduleRetryAfterRecovery).toHaveBeenCalledTimes(
        1,
      );
    });
  });

  // correctness #3 **根治**（阶段 ③）：广播行按**目标集合**判活性。
  //
  // 反证（旧实现 / 只剩止血时必红）：`collectRunningLiveness` 对两个身份列皆空的
  // 行直接 `continue` ⇒ 机队明明还在 `runningExecutionIds` 里上报该 executionId，
  // 该行仍被判 TIMEOUT/FAILED、kill 空转、随后再广播一次（真双跑）。
  describe("recoverStaleExecutions broadcast target liveness (correctness #3 root fix)", () => {
    const mkRow = (overrides: Record<string, unknown> = {}) => ({
      id: "exec-broadcast",
      taskId: "task-1",
      status: ExecutionStatus.RUNNING,
      // 20min > max(2×300s, 60s) = 10min（超 stale 阈值）；< 绝对兜底 30min。
      startTime: new Date(Date.now() - 20 * 60 * 1000),
      // 广播行的真实落库形态：isBroadcast=true、两个身份列皆空、**有**目标集合。
      isBroadcast: true,
      executorId: null,
      executorAddress: null,
      broadcastTargetIds: ["row-a"],
      errorMessage: null,
      endTime: null,
      ...overrides,
    });

    /** startTime 维度算子求值（lessThan / moreThan / equal / and）。 */
    const matchesTimeOp = (op: any, v: Date): boolean => {
      switch (op?.type) {
        case "lessThan":
          return v < op.value;
        case "moreThan":
          return v > op.value;
        case "equal":
          return v.getTime() === new Date(op.value).getTime();
        case "and":
          return (op.value as any[]).every((child) => matchesTimeOp(child, v));
        default:
          throw new Error(`unexpected time operator: ${op?.type}`);
      }
    };

    /**
     * 候选谓词求值（含**收窄后**的广播排除项）。
     *
     * 判据与实现**同一份语义**：`isBroadcast IS NOT TRUE OR executorAddress IS
     * NOT NULL OR 有目标集合`。缺键 ⇒ 抛错（不静默放行：那会让"排除项被删掉"
     * 变成假绿）。
     */
    const matchesExclusion = (op: any, row: any): boolean => {
      if (op?.type !== "raw") {
        throw new Error(`unexpected isBroadcast operator: ${op?.type}`);
      }
      const hasTargets =
        Array.isArray(row.broadcastTargetIds) &&
        row.broadcastTargetIds.length > 0;
      return (
        row.isBroadcast !== true || row.executorAddress != null || hasTargets
      );
    };

    const installFind = (rows: any[]) => {
      execRepo.find.mockImplementation(async (opts: any) => {
        const branches = Array.isArray(opts?.where)
          ? opts.where
          : [opts?.where];
        if (!branches.some((b: any) => b?.status === ExecutionStatus.RUNNING)) {
          return [];
        }
        return rows.filter(
          (r) =>
            r.status === ExecutionStatus.RUNNING &&
            branches.some(
              (b: any) =>
                b?.status === ExecutionStatus.RUNNING &&
                matchesTimeOp(b.startTime, r.startTime) &&
                (b.id ? r.id > b.id.value : true) &&
                matchesExclusion(b.isBroadcast, r),
            ),
        );
      });
    };

    const setupTask = () => {
      taskRepo.findOne.mockResolvedValue({ id: "task-1", timeout: 300 });
      taskRepo.find.mockResolvedValue([
        makeTask({ id: "task-1", timeout: 300 }),
      ]);
      taskRepo.findBy.mockResolvedValue([
        makeTask({ id: "task-1", timeout: 300 }),
      ]);
    };

    const installTransaction = () => {
      const qb = makeUpdateQb({ affected: 0, raw: [] });
      const manager = {
        query: jest.fn(async () => [[], 1]),
        createQueryBuilder: () => qb,
      };
      dataSource.transaction.mockImplementation(async (fn: any) => fn(manager));
      return qb;
    };

    /** 执行器快照替身（活性探测的 goGetRepository(Executor).find）。 */
    const reportExecutors = (
      rows: Array<{
        id: string;
        address: string;
        status: ExecutorStatus;
        runningExecutionIds: string[] | null;
      }>,
    ) => {
      dataSource.getRepository.mockReturnValue({
        find: jest.fn().mockResolvedValue(rows),
      });
    };

    it("defers a broadcast row whose target executor reports it as running", async () => {
      await makeLeader();
      const row = mkRow();
      installFind([row]);
      setupTask();
      const qb = installTransaction();
      execRepo.count.mockResolvedValue(0);
      // 目标 row-a 在线且明确上报该 executionId。
      reportExecutors([
        {
          id: "row-a",
          address: "host-a:3002",
          status: ExecutorStatus.ONLINE,
          runningExecutionIds: ["exec-broadcast"],
        },
      ]);

      await service.recoverStaleExecutions();

      // ① 行为：没有终态事务、没有 UPDATE、没有 kill、没有重试。
      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(qb.where).not.toHaveBeenCalled();
      expect(executorService.notifyExecutorKill).not.toHaveBeenCalled();
      expect(executorService.scheduleRetryAfterRecovery).not.toHaveBeenCalled();
      // ② 探测确实按**目标 id** 查了执行器（不是按地址、也不是跳过）。
      const probeWhere = (dataSource.getRepository as jest.Mock).mock.results[0]
        .value.find.mock.calls[0][0].where;
      expect(probeWhere).toEqual([{ id: In(["row-a"]) }]);
    });

    it("defers when ANY target is still running (half-killed fleet is still alive)", async () => {
      await makeLeader();
      installFind([mkRow({ broadcastTargetIds: ["row-a", "row-b"] })]);
      setupTask();
      installTransaction();
      execRepo.count.mockResolvedValue(0);
      reportExecutors([
        {
          id: "row-a",
          address: "host-a:3002",
          status: ExecutorStatus.ONLINE,
          runningExecutionIds: [], // 已被杀干净
        },
        {
          id: "row-b",
          address: "host-b:3002",
          status: ExecutorStatus.ONLINE,
          runningExecutionIds: ["exec-broadcast"], // 还在跑
        },
      ]);

      await service.recoverStaleExecutions();

      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it("recovers a broadcast row when NO target reports it as running", async () => {
      await makeLeader();
      installFind([mkRow({ broadcastTargetIds: ["row-a", "row-b"] })]);
      setupTask();
      const qb = installTransaction();
      execRepo.count.mockResolvedValue(0);
      reportExecutors([
        {
          id: "row-a",
          address: "host-a:3002",
          status: ExecutorStatus.ONLINE,
          runningExecutionIds: [],
        },
        {
          id: "row-b",
          address: "host-b:3002",
          status: ExecutorStatus.OFFLINE,
          runningExecutionIds: ["exec-broadcast"],
        },
      ]);

      await service.recoverStaleExecutions();

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(qb.where.mock.calls[0][1].ids).toEqual(["exec-broadcast"]);
    });

    it("recovers when the only target is OFFLINE despite a stale report", async () => {
      await makeLeader();
      installFind([mkRow()]);
      setupTask();
      installTransaction();
      execRepo.count.mockResolvedValue(0);
      reportExecutors([
        {
          id: "row-a",
          address: "host-a:3002",
          status: ExecutorStatus.OFFLINE,
          runningExecutionIds: ["exec-broadcast"],
        },
      ]);

      await service.recoverStaleExecutions();
      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    });

    it("applies the SAME absolute fallback ceiling as single dispatch (6×timeout)", async () => {
      await makeLeader();
      // 40min > max(6×300s=30min, 5min) ⇒ 即使目标谎报仍在跑也强制恢复。
      installFind([
        mkRow({ startTime: new Date(Date.now() - 40 * 60 * 1000) }),
      ]);
      setupTask();
      installTransaction();
      execRepo.count.mockResolvedValue(0);
      reportExecutors([
        {
          id: "row-a",
          address: "host-a:3002",
          status: ExecutorStatus.ONLINE,
          runningExecutionIds: ["exec-broadcast"],
        },
      ]);

      await service.recoverStaleExecutions();
      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    });

    it("keeps the narrowed stopgap for broadcast rows WITHOUT a target set", async () => {
      // 存量广播行（迁移前的派发）与超上限没落集合的行：扇出目标事后无从还原，
      // 放进扫描只会重演双跑（kill 依旧 no-op）⇒ 仍然排除。
      await makeLeader();
      installFind([mkRow({ broadcastTargetIds: null })]);
      setupTask();
      installTransaction();
      execRepo.count.mockResolvedValue(1);

      await service.recoverStaleExecutions();

      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(executorService.notifyExecutorKill).not.toHaveBeenCalled();
    });
  });

  // correctness #3 **根治**（阶段 ①）：迁移 1790000000202 与实体列必须**逐字
  // 一致**（列名 / 类型 / 可空性），且必须零回填、不需要 CONCURRENTLY。
  //
  // 为什么这条断言落在 scheduler spec 里：本切片的写域只含这个 spec 文件，而
  // `broadcastTargetIds` 的**第一读者**就是同文件下方那组 sweep 用例（同文件就近
  // 可见，读者不需要另找一处分片）。`check-index-drift` 不适用：本列没有索引。
  describe("broadcastTargetIds column (migration 1790000000202)", () => {
    const runMigration = async () => {
      const statements: string[] = [];
      const runner = {
        query: jest.fn(async (sql: string) => {
          statements.push(String(sql));
        }),
      };
      const migration = new AddBroadcastTargetIds1790000000202();
      await migration.up(runner as never);
      const upStatements = [...statements];
      statements.length = 0;
      await migration.down(runner as never);
      return { upStatements, downStatements: [...statements] };
    };
    /** 模板字面量里的换行/缩进不是 DDL 语义，比对前统一压成单空格。 */
    const normalize = (sql: string) => sql.replace(/\s+/g, " ").trim();

    it("adds exactly one nullable jsonb column on task_executions, with no backfill", async () => {
      const { upStatements, downStatements } = await runMigration();

      // 单条 ALTER TABLE 单列：迁移对称性守卫按「每条 ALTER TABLE 一个
      // ADD/DROP COLUMN」抽取（多列逗号续写会漏判）。
      expect(upStatements).toHaveLength(1);
      const up = normalize(upStatements[0]);
      expect(up).toContain('ALTER TABLE "task_executions"');
      expect(up).toContain(
        'ADD COLUMN IF NOT EXISTS "broadcastTargetIds" JSONB NULL',
      );
      // 零回填：带 DEFAULT 的 ADD COLUMN 在 PG 11+ 之前会重写全表，而且会给
      // 存量行写一个**假的**目标集合（存量广播行的扇出目标根本没落库）。
      expect(up).not.toMatch(/DEFAULT/i);
      // 不需要 CONCURRENTLY（ADD COLUMN 可空无默认表达式即 catalog-only）；
      // 若这里出现 CONCURRENTLY，说明实现抄了建索引那条路径，
      // `transaction = false` 也会随之变成必需（本迁移刻意不这么写）。
      expect(up.toUpperCase()).not.toContain("CONCURRENTLY");

      // down 与 up 逐列对称（IF EXISTS，回滚重放无副作用）。
      expect(downStatements).toHaveLength(1);
      expect(normalize(downStatements[0])).toContain(
        'DROP COLUMN IF EXISTS "broadcastTargetIds"',
      );
    });

    it("entity declares the same column name/type/nullability as the DDL", () => {
      const declared = getMetadataArgsStorage().columns.filter(
        (c) =>
          c.target === TaskExecution && c.propertyName === "broadcastTargetIds",
      );
      // 列名由属性名推导 ⇒ 与 DDL 的 "broadcastTargetIds" 逐字相同。
      expect(declared).toHaveLength(1);
      expect(declared[0].options.type).toBe("jsonb");
      expect(declared[0].options.nullable).toBe(true);
      expect(declared[0].options.name).toBeUndefined();
    });

    // 阶段 ②：列的**写面**契约（claim 重置 + ownedPatch 落库）。
    //
    // 为什么是源码级断言而不是行为断言：`task.processor.ts` 的 claim/落库在
    // 一个 300+ 行的 handle() 里，起它的全套依赖（BullMQ job + QueryRunner +
    // TaskService）成本远高于收益；而这两处恰恰是"漏一行就静默失效"的形态
    // （列恒为 NULL ⇒ sweep 退回止血、产物面恒 403）。仓库既有先例：
    // `protocol-version-consistency.spec.ts` 的 `readTsCap()` 用源码正则钉三端
    // 常量一致性（同样理由）。
    it("claim resets the column in the SAME atomic UPDATE, and ownedPatch persists it", () => {
      const processorSrc = fs.readFileSync(
        path.resolve(__dirname, "../../task/task.processor.ts"),
        "utf8",
      );
      // ① claim 的原子 UPDATE：与 attemptSeq/executeMode/isBroadcast 同一处重置。
      //    漏了它 ⇒ 重新 claim 的回合会沿用**上一回合**的目标集合。
      const claimBlock = processorSrc.slice(
        processorSrc.indexOf("update(TaskExecution)"),
        processorSrc.indexOf('andWhere("status IN (:...claimable)"'),
      );
      expect(claimBlock).toContain("broadcastTargetIds: null");
      expect(claimBlock).toContain(
        'isBroadcast: task.executeMode === "broadcast"',
      );

      // ② 内存视图同步清空（派发前恒 NULL）。
      expect(processorSrc).toContain("exec.broadcastTargetIds = null;");

      // ③ ownedPatch 与 executorAddress/executorId 同款条件写：undefined 不进
      //    patch（单播/派发失败/超上限的广播行保持 NULL）。
      expect(processorSrc).toMatch(
        /\.\.\.\(exec\.broadcastTargetIds !== undefined\s*\?\s*\{\s*broadcastTargetIds: exec\.broadcastTargetIds,?\s*\}\s*:\s*\{\}\)/,
      );
    });
  });

  describe("recoverStaleExecutions retry-budget fulfilment (P2)", () => {
    const crashExec = (overrides: Record<string, unknown> = {}) => ({
      id: "exec-crash",
      taskId: "task-1",
      status: ExecutionStatus.RUNNING,
      startTime: new Date(Date.now() - 2 * 60 * 60 * 1000), // 2h ago
      executorAddress: "host:3002",
      retryCount: 0,
      triggerType: "cron",
      params: {},
      errorMessage: null,
      endTime: null,
      ...overrides,
    });

    /** 让 timeout=0 的任务落入 recovered 桶（STALE_RECOVERED 标记路径） */
    const setupCrashScan = (
      exec: ReturnType<typeof crashExec>,
      task: Task | null,
      updateResult: { affected: number; raw?: unknown[] } = {
        affected: 1,
        raw: [{ id: "exec-crash", executorAddress: "host:3002" }],
      },
    ) => {
      execRepo.find
        .mockResolvedValueOnce([exec]) // RUNNING scan
        .mockResolvedValueOnce([]); // PENDING sweep
      taskRepo.find.mockResolvedValue([]); // N5 cutoff probe → 1h fallback
      taskRepo.findBy.mockResolvedValue(task ? [task] : []);
      const updateQb = makeUpdateQb(updateResult);
      dataSource.transaction.mockImplementation(async (fn: any) =>
        fn({
          query: jest.fn(async () => [[], 1]),
          createQueryBuilder: () => updateQb,
        }),
      );
      return updateQb;
    };

    it("re-enqueues with a kill notification when the retry budget remains", async () => {
      await makeLeader();
      const exec = crashExec();
      const task = makeTask({ id: "task-1", timeout: 0, maxRetry: 3 });
      setupCrashScan(exec, task);

      await service.recoverStaleExecutions();

      expect(executorService.hasRetryBudget).toHaveBeenCalledWith(task, exec);
      expect(executorService.notifyExecutorKill).toHaveBeenCalledWith(
        "exec-crash",
        "host:3002",
        // P2-3：stale sweep 透传行身份；存量夹具行无 executorId → undefined。
        undefined,
      );
      expect(executorService.scheduleRetryAfterRecovery).toHaveBeenCalledWith(
        task,
        exec,
        "stale_recovery",
      );
      // kill 必须先于 re-enqueue（防原进程与新执行双跑）
      expect(
        executorService.notifyExecutorKill.mock.invocationCallOrder[0],
      ).toBeLessThan(
        executorService.scheduleRetryAfterRecovery.mock.invocationCallOrder[0],
      );
    });

    it("budget exhausted: FAILED only — no kill, no re-enqueue", async () => {
      await makeLeader();
      const exec = crashExec({ retryCount: 2 });
      const task = makeTask({ id: "task-1", timeout: 0, maxRetry: 3 });
      setupCrashScan(exec, task);
      executorService.hasRetryBudget.mockReturnValue(false);

      await service.recoverStaleExecutions();

      expect(executorService.hasRetryBudget).toHaveBeenCalled();
      expect(executorService.notifyExecutorKill).not.toHaveBeenCalled();
      expect(executorService.scheduleRetryAfterRecovery).not.toHaveBeenCalled();
      // 恢复本身照常：条件 UPDATE + 槽位释放
      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(dataSource.createQueryBuilder).toHaveBeenCalledTimes(1);
    });

    it("kill notification failure does not block the re-enqueue", async () => {
      await makeLeader();
      const exec = crashExec();
      const task = makeTask({ id: "task-1", timeout: 0, maxRetry: 3 });
      setupCrashScan(exec, task);
      executorService.notifyExecutorKill.mockRejectedValue(
        new Error("executor offline"),
      );

      await service.recoverStaleExecutions();

      expect(executorService.scheduleRetryAfterRecovery).toHaveBeenCalledWith(
        task,
        exec,
        "stale_recovery",
      );
    });

    it("conditional UPDATE loser (no RETURNING row) never re-enqueues", async () => {
      await makeLeader();
      const exec = crashExec();
      const task = makeTask({ id: "task-1", timeout: 0, maxRetry: 3 });
      // 并发回调已把行写成终态：UPDATE 命中 0 行、RETURNING 为空
      setupCrashScan(exec, task, { affected: 0, raw: [] });

      await service.recoverStaleExecutions();

      expect(executorService.hasRetryBudget).not.toHaveBeenCalled();
      expect(executorService.notifyExecutorKill).not.toHaveBeenCalled();
      expect(executorService.scheduleRetryAfterRecovery).not.toHaveBeenCalled();
      // 输家也不释放槽位（既有语义，回归护栏）
      expect(dataSource.createQueryBuilder).not.toHaveBeenCalled();
    });

    it("switch disabled (STALE_RECOVERY_RETRY_ENABLED=false) keeps old FAILED-only behavior", async () => {
      await makeLeader();
      const exec = crashExec();
      const task = makeTask({ id: "task-1", timeout: 0, maxRetry: 3 });
      setupCrashScan(exec, task);
      configService.get.mockReturnValue(false);

      await service.recoverStaleExecutions();

      expect(configService.get).toHaveBeenCalledWith(
        "scheduler.staleRecoveryRetryEnabled",
      );
      expect(executorService.hasRetryBudget).not.toHaveBeenCalled();
      expect(executorService.notifyExecutorKill).not.toHaveBeenCalled();
      expect(executorService.scheduleRetryAfterRecovery).not.toHaveBeenCalled();
      // 恢复本身照常
      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(dataSource.createQueryBuilder).toHaveBeenCalledTimes(1);
    });

    it("marks sweep-recovered rows with the stale_recovered failureReason", async () => {
      await makeLeader();
      const exec = crashExec();
      const task = makeTask({ id: "task-1", timeout: 0, maxRetry: 3 });
      const updateQb = setupCrashScan(exec, task);

      await service.recoverStaleExecutions();

      expect(updateQb.set).toHaveBeenCalledWith(
        expect.objectContaining({
          status: ExecutionStatus.FAILED,
          failureReason: ExecutionFailureReason.STALE_RECOVERED,
        }),
      );
    });

    it("skips re-enqueue when the task row is gone (deleted task)", async () => {
      await makeLeader();
      const exec = crashExec();
      setupCrashScan(exec, null); // findBy → 任务不存在

      await service.recoverStaleExecutions();

      expect(executorService.hasRetryBudget).not.toHaveBeenCalled();
      expect(executorService.scheduleRetryAfterRecovery).not.toHaveBeenCalled();
      // 槽位释放照常
      expect(dataSource.createQueryBuilder).toHaveBeenCalledTimes(1);
    });

    // REC-01: kill 通知成功但 re-enqueue 自身失败（DB/队列抖动）不得让
    // sweep 整体抛错——恢复主链（条件 UPDATE 落库）必须已完成，失败仅记日志。
    it("re-enqueue failure after a successful kill does not abort the sweep", async () => {
      await makeLeader();
      const exec = crashExec();
      const task = makeTask({ id: "task-1", timeout: 0, maxRetry: 3 });
      setupCrashScan(exec, task);
      executorService.scheduleRetryAfterRecovery.mockRejectedValue(
        new Error("queue unavailable"),
      );

      await expect(service.recoverStaleExecutions()).resolves.toBeUndefined();

      // kill 通知已按预算语义发出
      expect(executorService.hasRetryBudget).toHaveBeenCalledWith(task, exec);
      expect(executorService.notifyExecutorKill).toHaveBeenCalledWith(
        "exec-crash",
        "host:3002",
        // P2-3：stale sweep 透传行身份；存量夹具行无 executorId → undefined。
        undefined,
      );
      // 重试编排失败被吞掉，恢复事务仍已完成
      expect(executorService.scheduleRetryAfterRecovery).toHaveBeenCalled();
      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
    });

    // R-15（DEEP_REVIEW 0ef3bbe）: 大规模恢复时 kill 必须并发批量，不能串行
    // 3s/行阻塞 cron tick。验证多 recovered 行全部发出 kill + retry，且单
    // 个 kill 失败不影响其他行。
    it("R-15: recovered rows are killed and retried in concurrent batches", async () => {
      await makeLeader();
      // 3 个崩溃行 → 同一批内并发 kill+retry
      const execs = [
        crashExec({ id: "exec-a", executorAddress: "host-a:3002" }),
        crashExec({ id: "exec-b", executorAddress: "host-b:3002" }),
        crashExec({ id: "exec-c", executorAddress: "host-c:3002" }),
      ];
      const tasks = execs.map((e) =>
        makeTask({ id: e.taskId, timeout: 0, maxRetry: 3 }),
      );
      execRepo.find
        .mockResolvedValueOnce(execs as any[]) // RUNNING scan
        .mockResolvedValueOnce([]); // PENDING sweep
      taskRepo.find.mockResolvedValue([]);
      taskRepo.findBy.mockResolvedValue(tasks);
      // 条件 UPDATE RETURNING 命中全部 3 行
      const updateQb = makeUpdateQb({
        affected: 3,
        raw: execs.map((e) => ({
          id: e.id,
          executorAddress: e.executorAddress,
        })),
      });
      dataSource.transaction.mockImplementation(async (fn: any) =>
        fn({
          query: jest.fn(async () => [[], 1]),
          createQueryBuilder: () => updateQb,
        }),
      );

      await service.recoverStaleExecutions();

      // 3 行全部发出 kill
      expect(executorService.notifyExecutorKill).toHaveBeenCalledTimes(3);
      // 3 行全部调度 retry
      expect(executorService.scheduleRetryAfterRecovery).toHaveBeenCalledTimes(
        3,
      );
      // 每个 exec 的 kill 都被调用
      for (const e of execs) {
        expect(executorService.notifyExecutorKill).toHaveBeenCalledWith(
          e.id,
          e.executorAddress,
          // P2-3：第三参为行身份（存量夹具行无 executorId → undefined）。
          undefined,
        );
      }
    });

    it("R-15: one executor's kill failure does not block other rows' retry", async () => {
      await makeLeader();
      const execA = crashExec({ id: "exec-a", executorAddress: "host-a:3002" });
      const execB = crashExec({ id: "exec-b", executorAddress: "host-b:3002" });
      const taskA = makeTask({ id: "task-1", timeout: 0, maxRetry: 3 });
      const taskB = makeTask({ id: "task-1", timeout: 0, maxRetry: 3 });
      execRepo.find
        .mockResolvedValueOnce([execA, execB] as any[])
        .mockResolvedValueOnce([]);
      taskRepo.find.mockResolvedValue([]);
      taskRepo.findBy.mockResolvedValue([taskA, taskB]);
      const updateQb = makeUpdateQb({
        affected: 2,
        raw: [
          { id: "exec-a", executorAddress: "host-a:3002" },
          { id: "exec-b", executorAddress: "host-b:3002" },
        ],
      });
      dataSource.transaction.mockImplementation(async (fn: any) =>
        fn({
          query: jest.fn(async () => [[], 1]),
          createQueryBuilder: () => updateQb,
        }),
      );
      // host-a kill 抛错（内部已 catch 仅 warn，但模拟 executorService 抛出）
      executorService.notifyExecutorKill.mockImplementation(
        async (execId: string) => {
          if (execId === "exec-a") throw new Error("offline");
        },
      );

      await service.recoverStaleExecutions();

      // 两行 retry 都被调度（exec-a 的 kill 失败不阻塞其 retry，exec-b 正常）
      expect(executorService.scheduleRetryAfterRecovery).toHaveBeenCalledTimes(
        2,
      );
      expect(executorService.notifyExecutorKill).toHaveBeenCalledTimes(2);
    });
  });

  describe("scheduler observability (R4-§5.5)", () => {
    it("recordTick counts ticks and accumulates duration via reload", async () => {
      await makeLeader();
      taskRepo.find.mockResolvedValue([]);

      const before = metrics.snapshot;
      expect(before.ticks).toBe(0);

      await service.reload();
      await service.reload();

      const snap = metrics.snapshot;
      expect(snap.ticks).toBe(2);
      expect(snap.tickDurationMsTotal).toBeGreaterThanOrEqual(0);
      expect(snap.lastTickDurationMs).toBeGreaterThanOrEqual(0);
      expect(snap.lastTickAt).not.toBeNull();
    });

    it("enqueue claims, skips and failures are counted on the right counters", async () => {
      await makeLeader();
      const lock = { release: jest.fn().mockResolvedValue(undefined) };

      // 1) success → triggersClaimed
      redisLockService.acquireLock.mockResolvedValue(lock);
      const task = makeTask();
      taskRepo.findOne.mockResolvedValue(task);
      const exec = {
        id: "exec-1",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);
      await service.enqueue(task, "cron");
      expect(metrics.snapshot.triggersClaimed).toBe(1);

      // 2) redis lock held → triggersSkippedLockHeld
      redisLockService.acquireLock.mockResolvedValue(null);
      await service.enqueue(task, "cron");
      expect(metrics.snapshot.triggersSkippedLockHeld).toBe(1);

      // 3) task no longer active → triggersSkippedInactive
      redisLockService.acquireLock.mockResolvedValue(lock);
      taskRepo.findOne.mockResolvedValue(null);
      await service.enqueue(task, "cron");
      expect(metrics.snapshot.triggersSkippedInactive).toBe(1);

      // 4) DISCARD with a running execution → triggersSkippedBlockStrategy
      const discardTask = makeTask({ blockStrategy: BlockStrategy.DISCARD });
      redisLockService.acquireLock.mockResolvedValue(lock);
      taskRepo.findOne.mockResolvedValue(discardTask);
      // N-14：闸门改用 find 拉同参在跑执行
      execRepo.find.mockResolvedValue([
        {
          id: "r1",
          status: ExecutionStatus.RUNNING,
          params: {},
        } as unknown as TaskExecution,
      ]);
      await service.enqueue(discardTask, "cron");
      expect(metrics.snapshot.triggersSkippedBlockStrategy).toBe(1);

      // 5) DB claim path losing → triggersSkippedDbClaim
      redisLockService.acquireLock.mockRejectedValue(new Error("redis down"));
      taskRepo.createQueryBuilder.mockReturnValue(
        makeUpdateQb({ affected: 0 }),
      );
      await service.enqueue(discardTask, "cron");
      expect(metrics.snapshot.triggersSkippedDbClaim).toBe(1);

      // R126-A1: DB claim 现是每条路径的判决，上一步的 affected:0 要显式还给
      // 默认的「领取成功」，否则后两步会被 claim 拦在入队之前。
      taskRepo.createQueryBuilder.mockReturnValue(
        makeUpdateQb({ affected: 1 }),
      );

      // 6) queue.add throws → triggersFailed (with PENDING compensation)
      redisLockService.acquireLock.mockResolvedValue(lock);
      taskRepo.findOne.mockResolvedValue(task);
      execRepo.findOne.mockResolvedValue(null);
      queue.add.mockRejectedValueOnce(new Error("broker down"));
      execRepo.update.mockResolvedValue({ affected: 1 });
      await service.enqueue(task, "cron");
      expect(metrics.snapshot.triggersFailed).toBe(1);

      // 7) success again → claimed counts up to 2
      redisLockService.acquireLock.mockResolvedValue(lock);
      taskRepo.findOne.mockResolvedValue(task);
      queue.add.mockResolvedValue({ id: "job-2" });
      await service.enqueue(task, "cron");
      expect(metrics.snapshot.triggersClaimed).toBe(2);
    });

    it("getQueueDepth returns BullMQ job counts", async () => {
      queue.getJobCounts.mockResolvedValue({
        waiting: 3,
        active: 2,
        delayed: 1,
        failed: 4,
        completed: 100,
      });
      const depth = await service.getQueueDepth();
      expect(depth).toEqual({
        waiting: 3,
        active: 2,
        delayed: 1,
        failed: 4,
        completed: 100,
      });
      expect(queue.getJobCounts).toHaveBeenCalledWith(
        "waiting",
        "active",
        "delayed",
        "failed",
        "completed",
      );
    });

    it("getQueueDepth returns nulls instead of throwing when Redis is down", async () => {
      queue.getJobCounts.mockRejectedValue(new Error("redis down"));
      const depth = await service.getQueueDepth();
      expect(depth).toEqual({
        waiting: null,
        active: null,
        delayed: null,
        failed: null,
        completed: null,
      });
    });

    it("getSchedulerMetrics aggregates counters, derived rates and queue depth", async () => {
      await makeLeader();
      taskRepo.find.mockResolvedValue([]);
      await service.reload();

      const snap = await service.getSchedulerMetrics();
      expect(snap.counters.ticks).toBe(1);
      expect(snap.counters.startedAt).toEqual(expect.any(String));
      expect(snap.derived.avgTickDurationMs).toBeGreaterThanOrEqual(0);
      expect(snap.derived.tickRatePerSec).toBeGreaterThanOrEqual(0);
      expect(snap.derived.triggerClaimRatePerSec).toBeGreaterThanOrEqual(0);
      expect(snap.queue).toEqual({
        waiting: 0,
        active: 0,
        delayed: 0,
        failed: 0,
        completed: 0,
      });
    });
  });

  describe("N2: enqueue priority normalization (PG string enum → BullMQ integer)", () => {
    /**
     * N2: tasks.priority lives in a PG string enum ('low'/'normal'/'high'/
     * 'critical'); TypeORM hydrates it as a string. Passing the raw label to
     * BullMQ's priority option makes every scheduled enqueue fail with
     * "Priority should not be float" (80/80 in round-5 e2e). The enqueue
     * boundary must always hand BullMQ a number.
     *
     * A4（第三轮审计）: 归一化之后还要做**方向换算**——BullMQ 的 priority
     * 数值越小越先出队（1=最高），而 DB/UI 语义 4=紧急。入队值恒为
     * toBullPriority(归一化结果) = 5 - dbPriority（CRITICAL(4) → 1）。
     */
    const setupHappyPath = (task: Task) => {
      const lock = { release: jest.fn().mockResolvedValue(true) };
      redisLockService.acquireLock.mockResolvedValue(lock);
      taskRepo.findOne.mockResolvedValue(task);
      const exec = {
        id: "exec-1",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);
      execRepo.findOne.mockResolvedValue(null); // no RUNNING row for DISCARD etc.
      return exec;
    };

    it.each([
      [
        "normal (hydrated PG label, the real-world failing shape)",
        "normal",
        TaskPriority.NORMAL,
      ],
      ["lowercase high label", "high", TaskPriority.HIGH],
      ["UPPERCASE label", "CRITICAL", TaskPriority.CRITICAL],
      ["mixed case label", "Low", TaskPriority.LOW],
      ["numeric 1", 1, TaskPriority.LOW],
      ["numeric 4", 4, TaskPriority.CRITICAL],
      ['integer string "3"', "3", TaskPriority.HIGH],
      ["undefined → NORMAL fallback", undefined, TaskPriority.NORMAL],
      ["null → NORMAL fallback", null, TaskPriority.NORMAL],
      ["unknown garbage → NORMAL fallback", "urgent", TaskPriority.NORMAL],
      ["boolean → NORMAL fallback", true, TaskPriority.NORMAL],
    ])(
      "priority %s is enqueued as a BullMQ-inverted number",
      async (_name: string, raw: unknown, expected: TaskPriority) => {
        await makeLeader();
        const task = makeTask({ priority: raw as unknown as TaskPriority });
        setupHappyPath(task);

        await service.enqueue(task, "cron");

        // R-29: 载荷仅 { executionId }（无 task 整行）
        expect(queue.add).toHaveBeenCalledWith(
          "execute",
          { executionId: "exec-1" },
          // A4: DB 优先级方向倒置——CRITICAL(4) 必须映射为 BullMQ 1（最先
          // 出队）；这里对期望值做同一换算（util 本身的映射表有专属单测）。
          expect.objectContaining({ priority: toBullPriority(expected) }),
        );
        expect(typeof queue.add.mock.calls[0][2].priority).toBe("number");
      },
    );

    it("never forwards a raw string priority to BullMQ even for NaN-ish values", async () => {
      await makeLeader();
      const task = makeTask({
        priority: "whatever" as unknown as TaskPriority,
      });
      setupHappyPath(task);

      await service.enqueue(task, "fixed_rate");

      const opts = queue.add.mock.calls[0][2];
      // A4: fallback 是 NORMAL(2)，入队值再经方向换算 → BullMQ 3。
      expect(opts.priority).toBe(toBullPriority(TaskPriority.NORMAL));
      expect(Number.isInteger(opts.priority)).toBe(true);
    });

    it("A4: inverts direction — DB CRITICAL(4) dequeues first as BullMQ 1, DB LOW(1) last as 4", async () => {
      await makeLeader();
      // 同一时刻入队 4 个不同优先级的触发，断言 BullMQ 收到的 priority 严格
      // 单调：DB 优先级越高 → 数值越小（越先出队）。
      const order: number[] = [];
      for (const priority of [
        TaskPriority.LOW,
        TaskPriority.NORMAL,
        TaskPriority.HIGH,
        TaskPriority.CRITICAL,
      ]) {
        const task = makeTask({ priority });
        setupHappyPath(task);
        await service.enqueue(task, "cron");
        order.push(
          queue.add.mock.calls[queue.add.mock.calls.length - 1][2].priority,
        );
      }
      expect(order).toEqual([4, 3, 2, 1]);
    });
  });

  describe("N6: trigger dedup lock TTL derived from the trigger period", () => {
    const setupHappyPath = (task: Task) => {
      taskRepo.findOne.mockResolvedValue(task);
      const exec = {
        id: "exec-1",
        status: ExecutionStatus.PENDING,
      } as TaskExecution;
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);
    };

    it("fixed_rate 15s task: TTL is the period minus the jitter buffer, NOT max(timeout, period)", async () => {
      await makeLeader();
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        fixedRate: 15,
        timeout: 300,
      });
      setupHappyPath(task);
      redisLockService.acquireLock.mockResolvedValueOnce({
        key: `task:trigger:${task.id}`,
        lockId: "l1",
        ttlMs: 14_500,
        released: false,
        release: jest.fn().mockResolvedValue(true),
      });

      await service.enqueue(task, "fixed_rate");

      expect(redisLockService.acquireLock).toHaveBeenCalledWith(
        `task:trigger:${task.id}`,
        14_500,
        { renew: false },
      );
      expect(queue.add).toHaveBeenCalled();
    });

    it("short-period task with default timeout is no longer suppressed to the timeout (regression)", async () => {
      await makeLeader();
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        fixedRate: 15,
        timeout: 0, // makeTask default timeout=0 already; be explicit
      });
      setupHappyPath(task);
      redisLockService.acquireLock.mockResolvedValueOnce({
        key: `task:trigger:${task.id}`,
        lockId: "l1",
        ttlMs: 14_500,
        released: false,
        release: jest.fn().mockResolvedValue(true),
      });

      await service.enqueue(task, "fixed_rate");

      const ttl = redisLockService.acquireLock.mock.calls.find(
        (c: unknown[]) => c[0] === `task:trigger:${task.id}`,
      )![1] as number;
      // Old behaviour: max(300s, 15s) = 300s. Round-5 residual: exactly 15s
      // left a δ-phase-lag window that skipped the next tick (15s/30s mix).
      // Now: period - jitter buffer.
      expect(ttl).toBe(14_500);
      expect(ttl).toBeLessThan(15_000);
    });

    /**
     * R1 阶段 1 · 1-D：cron 去重窗口改为**按真实周期**推导（此前恒 1s）。
     *
     * 根因：1s 窗口与真实周期解耦 ⇒ Leader 切换后两实例定时器相位差 > 1s 时，
     * 同一 cron 落点会被**双派**（claim 的条件 UPDATE 窗口已过，放行）。
     */
    it("cron task: TTL derived from the real cron period (R1 1-D)", async () => {
      await makeLeader();
      const task = makeTask({
        timeout: 300,
        triggerType: TaskTriggerType.CRON,
        cronExpression: "* * * * *",
      });
      setupHappyPath(task);
      redisLockService.acquireLock.mockResolvedValueOnce({
        key: `task:trigger:${task.id}`,
        lockId: "l1",
        ttlMs: 60_000,
        released: false,
        release: jest.fn().mockResolvedValue(true),
      });

      await service.enqueue(task, "cron");

      const expectedTtl = computeTriggerDedupTtlMs(task);
      // 真实周期推导 ⇒ 不再是 1s 下限
      expect(expectedTtl).toBeGreaterThan(TRIGGER_DEDUP_MIN_TTL_MS);
      expect(redisLockService.acquireLock).toHaveBeenCalledWith(
        `task:trigger:${task.id}`,
        expectedTtl,
        { renew: false },
      );
    });

    it("cron task with unparsable expression → falls back to the 1s lower bound", async () => {
      await makeLeader();
      const task = makeTask({
        timeout: 300,
        triggerType: TaskTriggerType.CRON,
        cronExpression: "not-a-valid-cron",
      });
      setupHappyPath(task);
      redisLockService.acquireLock.mockResolvedValueOnce({
        key: `task:trigger:${task.id}`,
        lockId: "l1",
        ttlMs: 1_000,
        released: false,
        release: jest.fn().mockResolvedValue(true),
      });

      await service.enqueue(task, "cron");

      expect(redisLockService.acquireLock).toHaveBeenCalledWith(
        `task:trigger:${task.id}`,
        1_000,
        { renew: false },
      );
    });

    it("api/manual triggers keep the conservative 5s window", async () => {
      await makeLeader();
      const task = makeTask({ triggerType: TaskTriggerType.API, timeout: 300 });
      setupHappyPath(task);
      redisLockService.acquireLock.mockResolvedValueOnce({
        key: `task:trigger:${task.id}`,
        lockId: "l1",
        ttlMs: 5_000,
        released: false,
        release: jest.fn().mockResolvedValue(true),
      });

      await service.enqueue(task, "manual");

      expect(redisLockService.acquireLock).toHaveBeenCalledWith(
        `task:trigger:${task.id}`,
        5_000,
        { renew: false },
      );
    });

    it("DB claim window mirrors the new TTL (fixed_rate → the period)", async () => {
      await makeLeader();
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        fixedRate: 15,
        timeout: 300,
      });
      setupHappyPath(task);
      redisLockService.acquireLock.mockRejectedValue(new Error("redis down"));
      taskRepo.createQueryBuilder.mockReturnValue(
        makeUpdateQb({ affected: 1 }),
      );

      await service.enqueue(task, "fixed_rate");

      const claimQb = taskRepo.createQueryBuilder.mock.results[0].value;
      const claimArgs = claimQb.where.mock.calls[0][1] as {
        windowStart: Date;
      };
      // claim window = lockTTL = 15s - 500ms buffer → windowStart ≈ now - 14.5s
      const delta = Date.now() - claimArgs.windowStart.getTime();
      expect(delta).toBeGreaterThanOrEqual(14_000);
      expect(delta).toBeLessThanOrEqual(15_000);
      expect(queue.add).toHaveBeenCalled();
    });
  });

  describe("N6 residual: computeTriggerDedupTtlMs period-minus-buffer (round5v2 §2.3)", () => {
    it("fixed_rate 15s → period - 500ms jitter buffer = 14500ms", () => {
      expect(
        computeTriggerDedupTtlMs(
          makeTask({ triggerType: TaskTriggerType.FIXED_RATE, fixedRate: 15 }),
        ),
      ).toBe(14_500);
    });

    it("fixed_rate 60s → 59500ms", () => {
      expect(
        computeTriggerDedupTtlMs(
          makeTask({ triggerType: TaskTriggerType.FIXED_RATE, fixedRate: 60 }),
        ),
      ).toBe(59_500);
    });

    it("fixed_rate 1s: FIX-2.3 短周期档 → clamp(period×0.5, 200, MIN_TTL) = 500ms", () => {
      // FIX-2.3：短周期（≤1.5s）下「周期 - 500ms 抖动缓冲」会被 MIN_TTL=1000ms
      // 下限抵消（TTL==周期 → 相位陷阱回归）。改为按周期比例缩窗：1s 档
      // TTL=500ms，严格小于周期，下一 tick 前锁必已过期。窗口缩短不引入重复
      // 触发：定时器只注册在 Leader 上（同周期仅一次 tick），去重锁只需覆盖
      // 同一次 tick 的跨实例重放（亚秒级），500ms 足够。
      const ttl = computeTriggerDedupTtlMs(
        makeTask({ triggerType: TaskTriggerType.FIXED_RATE, fixedRate: 1 }),
      );
      expect(ttl).toBe(500);
      expect(ttl).toBeLessThan(1_000); // 严格小于周期（相位安全）
      expect(TRIGGER_DEDUP_JITTER_BUFFER_MS).toBeGreaterThan(0);
    });

    it("fixed_rate 1.5s 短周期档边界 → 750ms（clamp 不触上下限）", () => {
      expect(
        computeTriggerDedupTtlMs(
          makeTask({ triggerType: TaskTriggerType.FIXED_RATE, fixedRate: 1.5 }),
        ),
      ).toBe(750);
    });

    it("fixed_rate 2s（短周期档上界之外）→ 周期 - 抖动缓冲 = 1500ms", () => {
      expect(
        computeTriggerDedupTtlMs(
          makeTask({ triggerType: TaskTriggerType.FIXED_RATE, fixedRate: 2 }),
        ),
      ).toBe(1_500);
    });

    /**
     * R1 阶段 1 · 1-D：cron 去重窗口改为**按真实周期**推导。
     *
     * 「0 * * * *」= 每小时一次 ⇒ 周期 60min = 3,600,000ms ⇒
     * 窗口 = 周期 - 500ms 抖动缓冲 = 3,599,500ms。
     *
     * ⚠️ 关键不变式：窗口必须**严格小于周期**——否则下一 tick 落入锁剩余窗口
     * 被 NX 拒绝 ⇒ 该周期被跳过（fixed_rate 分支踩过的「相位陷阱」）。
     */
    it("cron → window derived from the real cron period (R1 1-D)", () => {
      const ttl = computeTriggerDedupTtlMs(
        makeTask({
          triggerType: TaskTriggerType.CRON,
          cronExpression: "0 * * * *",
        }),
      );
      expect(ttl).toBe(3_599_500);
      // 不变式：窗口 < 周期（3,600,000）
      expect(ttl).toBeLessThan(3_600_000);
      // 不再是 1s 下限
      expect(ttl).toBeGreaterThan(TRIGGER_DEDUP_MIN_TTL_MS);
    });

    it("cron with unparsable expression → MIN_TTL lower bound (方向安全回退)", () => {
      expect(
        computeTriggerDedupTtlMs(
          makeTask({
            triggerType: TaskTriggerType.CRON,
            cronExpression: "not-a-valid-cron",
          }),
        ),
      ).toBe(TRIGGER_DEDUP_MIN_TTL_MS);
    });

    /**
     * INCIDENT-2026-11-10（生产漏单事故）回归：**非对称落点的 cron 不得把
     * 「跨夜空档」当成周期**。
     *
     * 缺陷现场：`estimateCronPeriodMs` 旧实现取「最近触达」与「它的上一次
     * 触达」的间隔。对 `0 10,12,14,16,18 * * *`，当天首拍 10:00 的「上一次
     * 触达」是**昨天 18:00** ⇒ 估出 16h（真实日内周期 2h）。这个放大值被
     * 当作 Redis 去重锁 TTL（`renew:false` 且永不 release）⇒ 锁从 10:00
     * 持有到次日 02:00 ⇒ 12/14/16/18 四个落点被 `SET NX` 拒绝，`enqueue`
     * 在 debug 级静默 return（生产 LOG_LEVEL=info 不可见）⇒ 不建 execution
     * 行、lastTriggerTime 不推进；DB claim 窗口同源，二次挡掉。
     *
     * 生产实测：该批锁的初始 TTL = 15.9999h（= 16h − 500ms 抖动缓冲），
     * 与 `0 9,18` 的 14.9999h、`0 10,18` 的 15.9999h、`0 15,17,19,21` 的
     * 17.9999h 一一对应「昨天末拍 → 今天首拍」的跨夜空档。
     *
     * 修复后：周期 = 回看窗口内相邻落点间隔的**最小值**（重复单元），
     * 上述形状全部回到真实日内周期。
     *
     * ⚠️ 这些断言与时区/当前时刻**无关**（min-gap 对落点序列是平移不变的），
     * 因而不会随 CI 运行时刻漂移。
     */
    describe("INCIDENT-2026-11-10: 跨夜空档不得被当成 cron 周期", () => {
      const periodOf = (cronExpression: string) =>
        computeTriggerDedupTtlMs(
          makeTask({
            triggerType: TaskTriggerType.CRON,
            cronExpression,
            timezone: "Asia/Shanghai",
          }),
        ) + TRIGGER_DEDUP_JITTER_BUFFER_MS;

      it("`0 10,12,14,16,18` 的周期是日内 2h（不是跨夜 16h）", () => {
        expect(periodOf("0 10,12,14,16,18 * * *")).toBe(2 * 60 * 60 * 1000);
      });

      it("`0 9,18` 的周期是 9h（不是跨夜 15h/24h）", () => {
        expect(periodOf("0 9,18 * * *")).toBe(9 * 60 * 60 * 1000);
      });

      it("`0 10,18` 的周期是 8h（不是跨夜 16h）", () => {
        expect(periodOf("0 10,18 * * *")).toBe(8 * 60 * 60 * 1000);
      });

      it("`0 10,14,17` 的周期是 3h（不是跨夜 17h）", () => {
        expect(periodOf("0 10,14,17 * * *")).toBe(3 * 60 * 60 * 1000);
      });

      it("`0 15,17,19,21` 的周期是 2h（不是跨夜 18h）", () => {
        expect(periodOf("0 15,17,19,21 * * *")).toBe(2 * 60 * 60 * 1000);
      });

      it("单点日级 `0 9 * * *` 仍是 24h（本来就是安全形状，不得回归）", () => {
        expect(periodOf("0 9 * * *")).toBe(24 * 60 * 60 * 1000);
      });

      it("等间隔多点 `0 8,12,17` 取最小间隔 4h（旧实现给 15h）", () => {
        expect(periodOf("0 8,12,17 * * *")).toBe(4 * 60 * 60 * 1000);
      });

      it("回归不变式：TTL 必须严格小于该任务的**最小**落点间隔", () => {
        // 这正是「下一拍落入锁剩余窗口被 NX 拒绝」的充要条件。
        // 对每个形状，TTL 都应 < 周期（= 最小间隔），留有 500ms 缓冲。
        for (const expr of [
          "0 10,12,14,16,18 * * *",
          "0 9,18 * * *",
          "0 10,18 * * *",
          "0 10,14,17 * * *",
          "0 15,17,19,21 * * *",
          "0 9 * * *",
        ]) {
          const ttl = computeTriggerDedupTtlMs(
            makeTask({
              triggerType: TaskTriggerType.CRON,
              cronExpression: expr,
              timezone: "Asia/Shanghai",
            }),
          );
          const period = periodOf(expr);
          expect(ttl).toBeLessThan(period);
          expect(period - ttl).toBe(TRIGGER_DEDUP_JITTER_BUFFER_MS);
        }
      });
    });

    it("cron with blank expression → MIN_TTL lower bound", () => {
      expect(
        computeTriggerDedupTtlMs(
          makeTask({
            triggerType: TaskTriggerType.CRON,
            cronExpression: "   ",
          }),
        ),
      ).toBe(TRIGGER_DEDUP_MIN_TTL_MS);
    });

    it.each([TaskTriggerType.API, TaskTriggerType.MANUAL])(
      "%s trigger → conservative 5s window",
      (triggerType) => {
        expect(computeTriggerDedupTtlMs(makeTask({ triggerType }))).toBe(5_000);
      },
    );

    it("F-3/F-6: 超长 period（存量行）→ TTL 被 clamp 到 2^31-1 ms（PEXPIRE 上限）", () => {
      // fixedRate=3000000s（DTO @Max(2147483) 封顶前的存量形态）→ periodMs
      // 3e9 超过 int4 毫秒上限；clamp 保证 TTL 恒可安全下发 PEXPIRE / Redis 锁。
      const ttl = computeTriggerDedupTtlMs(
        makeTask({
          triggerType: TaskTriggerType.FIXED_RATE,
          fixedRate: 3_000_000,
        }),
      );
      expect(ttl).toBe(2 ** 31 - 1);
      // 正常周期不受 clamp 影响
      expect(
        computeTriggerDedupTtlMs(
          makeTask({ triggerType: TaskTriggerType.FIXED_RATE, fixedRate: 15 }),
        ),
      ).toBe(14_500);
    });
  });

  describe("scheduleOne", () => {
    it("should stop existing schedule and register new cron task", async () => {
      await makeLeader();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
      });
      await service.scheduleOne(task);
      const stats = service.getStats();
      expect(stats.activeCronTasks).toBe(1);
    });

    it("should pass timezone option when scheduleOne registers cron task", async () => {
      await makeLeader();
      // INCIDENT-2026-10-28：改用 createTask（先挂 execution:missed 再 start）
      const scheduleSpy = jest.spyOn(nodeCron, "createTask");
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
        timezone: "UTC",
      });
      await service.scheduleOne(task);
      expect(scheduleSpy).toHaveBeenCalledWith(
        "0 * * * *",
        expect.any(Function),
        expect.objectContaining({ timezone: "UTC" }),
      );
      scheduleSpy.mockRestore();
    });

    it("should stop existing schedule and register fixed_rate timer", async () => {
      await makeLeader();
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        fixedRate: 60,
        cronExpression: null,
      });
      await service.scheduleOne(task);
      const stats = service.getStats();
      expect(stats.activeTimers).toBe(1);
    });

    it("should not register cron task with invalid expression", async () => {
      await makeLeader();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "bad-expr",
      });
      await service.scheduleOne(task);
      expect(service.getStats().activeCronTasks).toBe(0);
    });

    // E-P1-R4: fixed_rate 分支有 runningTasks re-entry 保护，cron 分支原漏。
    // 旧 cron 回调直接 findOne+enqueue，当上一拍仍在途时会再发一次 DB 查询与
    // 入队竞争。本用例预置 in-flight 标记，回调应短路且不查库——旧实现无此
    // 短路，taskRepo.findOne 仍被调用（红）。
    it("E-P1-R4: cron callback skips when a previous tick is still in flight", async () => {
      await makeLeader();
      const scheduleSpy = jest.spyOn(nodeCron, "createTask");
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
      });
      await service.scheduleOne(task);
      const callback = scheduleSpy.mock.calls[0][1] as (ctx: {
        date: Date;
      }) => Promise<void>;
      // 模拟上一拍仍在途。
      (service as any).runningTasks.set(task.id, true);
      const warnSpy = jest.spyOn((service as any).logger, "warn");

      await callback(cronCtx());

      expect(taskRepo.findOne).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("still running"),
      );
      scheduleSpy.mockRestore();
    });

    // ══════════════════════════════════════════════════════════════════════
    // INCIDENT-2026-10-28（P0-1）：demote 后 cron 回调仍必须走到 enqueue。
    //
    // 这条用例是「防止有人把 isLeader 门禁加回 fire 回调」的**唯一保障**。
    // 事故中 isLeader 直到 12:00:00.91 才恢复，而 12:00:00.000 那一拍
    // isLeader 仍为 false——若在回调入口加 `if (!this.isLeader) return`，
    // 等于把事故原样复现。去重必须交给 enqueue 内部的 claimTaskTrigger。
    // ══════════════════════════════════════════════════════════════════════
    it("a demoted node's cron fire still reaches enqueue (no isLeader gate)", async () => {
      await makeLeader();
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 12 * * *",
      });
      await service.scheduleOne(task);

      // demote：isLeader 变 false，但定时器必须存活
      await loseLeadership();
      expect(service.getStats().isLeader).toBe(false);
      expect(service.getStats().activeCronTasks).toBe(1);

      // 关键：demote 之后**重新注册**的定时器（这正是 12:01 reload 做的事），
      // 其回调必须能走到 enqueue。若有人在回调入口加 `if (!this.isLeader)
      // return`，本用例失败——那等于把事故原样复现（事故中 isLeader 到
      // 12:00:00.91 才恢复，而 12:00:00.000 那一拍仍是 false）。
      // 模拟"重新拿到领导权后由 reload 重建"（事故中 12:01 的 reload）。
      // 注意 scheduleOne 对非 Leader 早退（既有设计），所以必须先恢复 Leader。
      await makeLeader();
      const scheduleSpy = jest.spyOn(nodeCron, "createTask");
      await service.scheduleOne(task);
      expect(scheduleSpy).toHaveBeenCalledTimes(1);
      const callback = scheduleSpy.mock.calls[0][1] as (ctx: {
        date: Date;
      }) => Promise<void>;

      const enqueueSpy = jest.spyOn(service, "enqueue");
      taskRepo.findOne.mockResolvedValue(task);

      await callback(cronCtx());

      // C6：同一拍读到的行作为第 4 参（freshTask）下沉给 enqueue——否则
      // enqueue 的 N8 会再读一次同一行。断言到行身份，不放宽成 anything。
      expect(enqueueSpy).toHaveBeenCalledWith(
        expect.objectContaining({ id: task.id }),
        "cron",
        expect.any(Number),
        expect.objectContaining({ id: task.id }),
      );
      enqueueSpy.mockRestore();
      scheduleSpy.mockRestore();
    });

    // 对照：**在 demote 之前开始、跨过 demote 才恢复**的回调必须放弃。
    // 与上一条合起来界定边界——「demote 之后开始的照常跑，跨越 demote 的放弃」。
    // 注意区分「注册时刻」与「开始时刻」：代际快照取的是后者，否则 P0-1 想保住
    // 的落点（旧定时器在 demote 后正常触发）会被误杀。
    it("a fire that started before demote and resumes after it is abandoned", async () => {
      await makeLeader();
      const scheduleSpy = jest.spyOn(nodeCron, "createTask");
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 12 * * *",
      });
      await service.scheduleOne(task);
      const callback = scheduleSpy.mock.calls[0][1] as (ctx: {
        date: Date;
      }) => Promise<void>;

      // 让 findOne 挂起：回调**已开始**（已取代际快照），但卡在 DB 查询里
      let releaseFindOne!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseFindOne = resolve;
      });
      taskRepo.findOne.mockImplementation(async () => {
        await gate;
        return task;
      });

      const inFlight = callback(cronCtx()); // 回调开始，卡住

      // 此刻 demote（代际号 +1）
      await loseLeadership();

      const enqueueSpy = jest.spyOn(service, "enqueue");
      releaseFindOne(); // 旧回调恢复
      await inFlight;

      expect(enqueueSpy).not.toHaveBeenCalled();
      enqueueSpy.mockRestore();
      scheduleSpy.mockRestore();
    });

    // INCIDENT-2026-10-28 §2.5：卡在旧回调里、demote 之后才恢复的触发，
    // 必须识别自己是上一代并放弃入队（否则与 demote 后的新落点叠加成重复执行）。
    it("a fire in flight across demote is abandoned (generation guard)", async () => {
      await makeLeader();
      const scheduleSpy = jest.spyOn(nodeCron, "createTask");
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 12 * * *",
      });
      await service.scheduleOne(task);

      // 让 findOne 挂起，模拟"回调卡在 DB 查询中"
      let releaseFindOne!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseFindOne = resolve;
      });
      taskRepo.findOne.mockImplementation(async () => {
        await gate;
        return task;
      });

      const callback = scheduleSpy.mock.calls[0][1] as (ctx: {
        date: Date;
      }) => Promise<void>;
      const inFlight = callback(cronCtx()); // 回调进入，卡在 findOne

      // 此刻 demote（代际号 +1）
      await loseLeadership();

      const enqueueSpy = jest.spyOn(service, "enqueue");
      releaseFindOne(); // 旧回调恢复
      await inFlight;

      // 必须放弃，不得入队
      expect(enqueueSpy).not.toHaveBeenCalled();
      enqueueSpy.mockRestore();
      scheduleSpy.mockRestore();
    });

    // INCIDENT-2026-10-28 §3.3：必须用 createTask（不自动 start）而不是
    // schedule（内部同步 start），否则首拍 execution:missed 事件无人接收。
    it("cron registration uses createTask and attaches the missed listener before start", async () => {
      await makeLeader();
      const createSpy = jest.spyOn(nodeCron, "createTask");
      const scheduleSpy = jest.spyOn(nodeCron, "schedule");
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 * * * *",
      });
      await service.scheduleOne(task);

      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(scheduleSpy).not.toHaveBeenCalled();

      // 容错窗口与 suppressMissedWarning 已随注册传入
      const opts = createSpy.mock.calls[0][2] as Record<string, unknown>;
      expect(opts.missedExecutionTolerance).toBeGreaterThanOrEqual(1_000);
      expect(opts.suppressMissedWarning).toBe(true);

      // 监听器已挂上：ScheduledTask 未公开 listenerCount，改探 emitter
      const cronTask = (service as any).cronTasks.get(task.id);
      const emitter = (cronTask as any).emitter;
      expect(emitter.listenerCount("execution:missed")).toBeGreaterThan(0);
      createSpy.mockRestore();
      scheduleSpy.mockRestore();
    });
  });

  // ── MUTEX-01：互斥排队唤醒 sweep ─────────────────────────────────────────
  describe("wakeMutexQueuedExecutions (MUTEX-01)", () => {
    const waitingExec = {
      id: "exec-wait-1",
      taskId: "task-1",
      status: ExecutionStatus.WAITING,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      errorMessage: "排队原因",
    } as unknown as TaskExecution;

    // B-4: sweep 读页与翻转更新都走 execRepo.createQueryBuilder——同一 mock
    // 同时承载 getMany（读页）与 update/set/where/execute（条件翻转）。
    const makeSweepQb = (opts: {
      waiting: TaskExecution[];
      flipAffected?: number;
    }) => {
      const qb: Record<string, jest.Mock> = {
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue(opts.waiting),
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        execute: jest
          .fn()
          .mockResolvedValue({ affected: opts.flipAffected ?? 1 }),
      };
      return qb;
    };

    it("非 Leader 直接跳过（多实例下仅 Leader 唤醒）", async () => {
      await service.wakeMutexQueuedExecutions();
      expect(execRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it("Leader：WAITING 行被条件翻转回 PENDING 并按任务预算重新入队", async () => {
      await makeLeader();
      const sweepQb = makeSweepQb({ waiting: [waitingExec] });
      execRepo.createQueryBuilder.mockReturnValue(sweepQb);
      taskRepo.find.mockResolvedValue([makeTask({ maxRetry: 3 })]);

      await service.wakeMutexQueuedExecutions();

      // 读页谓词：WAITING 等值 + (createdAt,id) keyset 排序（B-4 分页形态）。
      expect(sweepQb.where).toHaveBeenCalledWith(
        "e.status = :waiting",
        expect.objectContaining({ waiting: ExecutionStatus.WAITING }),
      );
      expect(sweepQb.orderBy).toHaveBeenCalledWith("e.createdAt", "ASC");
      expect(sweepQb.addOrderBy).toHaveBeenCalledWith("e.id", "ASC");
      // 条件翻转独占唤醒权：WAITING → PENDING，且清空排队原因。
      expect(sweepQb.set).toHaveBeenCalledWith(
        expect.objectContaining({
          status: ExecutionStatus.PENDING,
          errorMessage: null,
        }),
      );
      // 入队载荷只带 executionId；attempts 用任务完整预算（等待期间未消耗）。
      expect(queue.add).toHaveBeenCalledWith(
        "execute",
        { executionId: "exec-wait-1" },
        expect.objectContaining({ attempts: 3 }),
      );
    });

    it("翻转落空（并发 kill / 重复唤醒）→ 不入队", async () => {
      await makeLeader();
      const sweepQb = makeSweepQb({
        waiting: [waitingExec],
        flipAffected: 0,
      });
      execRepo.createQueryBuilder.mockReturnValue(sweepQb);
      taskRepo.find.mockResolvedValue([makeTask()]);

      await service.wakeMutexQueuedExecutions();

      expect(queue.add).not.toHaveBeenCalled();
    });

    it("入队失败 → 回滚为 WAITING，等待下轮 sweep 再试", async () => {
      await makeLeader();
      const sweepQb = makeSweepQb({ waiting: [waitingExec] });
      execRepo.createQueryBuilder.mockReturnValue(sweepQb);
      taskRepo.find.mockResolvedValue([makeTask()]);
      queue.add.mockRejectedValueOnce(new Error("redis down"));

      await service.wakeMutexQueuedExecutions();

      // 最后一次写是 WAITING 回滚（条件：PENDING → WAITING）。
      const setCalls = execRepo.createQueryBuilder.mock.results
        .map((r: any) => r.value)
        .filter(Boolean)
        .map((qb: any) => qb.set.mock.calls[qb.set.mock.calls.length - 1]?.[0]);
      expect(
        setCalls.some((p: any) => p && p.status === ExecutionStatus.WAITING),
      ).toBe(true);
      expect(queue.add).toHaveBeenCalled();
    });

    // P3 惊群修复：组满时同组其余候选的 dispatch 必然同样失败（每候选一次
    // FOR UPDATE 占坑事务）——单轮内每组只唤醒最早一条作为探针，其余跳过
    //（保持 WAITING，下轮再试）；无组候选不受影响。
    it("同组短路：单轮内每个互斥组只唤醒最早一条，其余同组候选跳过（无组候选照旧）", async () => {
      await makeLeader();
      const makeWaiting = (id: string, groupId: string | null) =>
        ({
          id,
          taskId: "task-1",
          status: ExecutionStatus.WAITING,
          createdAt: new Date("2026-01-01T00:00:00Z"),
          mutexGroupId: groupId,
        }) as unknown as TaskExecution;
      // createdAt ASC：g-A 的两条在前，g-B 一条，无组一条
      const sweepQb = makeSweepQb({
        waiting: [
          makeWaiting("exec-gA-1", "group-A"),
          makeWaiting("exec-gA-2", "group-A"),
          makeWaiting("exec-gB-1", "group-B"),
          makeWaiting("exec-none", null),
        ],
      });
      execRepo.createQueryBuilder.mockReturnValue(sweepQb);
      taskRepo.find.mockResolvedValue([makeTask()]);

      await service.wakeMutexQueuedExecutions();

      const enqueuedIds = queue.add.mock.calls.map(
        (c: any[]) => (c[1] as { executionId: string }).executionId,
      );
      // 组 A 只唤醒探针（最早一条），组 B 与无组候选照常唤醒
      expect(enqueuedIds).toEqual(["exec-gA-1", "exec-gB-1", "exec-none"]);
      expect(enqueuedIds).not.toContain("exec-gA-2");
    });

    // ── B-4：分页唤醒——满页后游标推进，第 201+ 条不再饿死 ──
    it("B-4: 满页后 keyset 游标推进翻页，后续页的 WAITING 行也被唤醒", async () => {
      await makeLeader();
      const makeWaiting = (id: string) =>
        ({
          id,
          taskId: "task-1",
          status: ExecutionStatus.WAITING,
          createdAt: new Date("2026-01-01T00:00:00Z"),
        }) as unknown as TaskExecution;
      const pageOne = Array.from({ length: MUTEX_WAKE_PAGE_SIZE }, (_, i) =>
        makeWaiting(`exec-p1-${i}`),
      );
      const pageTwo = [makeWaiting("exec-p2-first")];
      let page = 0;
      const sweepQb = {
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockImplementation(async () => {
          page += 1;
          return page === 1 ? pageOne : pageTwo;
        }),
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue({ affected: 1 }),
      };
      execRepo.createQueryBuilder.mockReturnValue(sweepQb);
      taskRepo.find.mockResolvedValue([makeTask()]);

      await service.wakeMutexQueuedExecutions();

      // 第二页被读取（旧实现单页 take:200 到此为止）
      expect(sweepQb.getMany).toHaveBeenCalledTimes(2);
      // 第二页请求带游标条件（本页最后一行的 (createdAt, id)）
      expect(sweepQb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining("e.createdAt > :cursorAt"),
        expect.objectContaining({ cursorId: "exec-p1-199" }),
      );
      const enqueuedIds = queue.add.mock.calls.map(
        (c: any[]) => (c[1] as { executionId: string }).executionId,
      );
      expect(enqueuedIds).toContain("exec-p2-first");
      expect(enqueuedIds).toHaveLength(MUTEX_WAKE_PAGE_SIZE + 1);
    });

    it("B-4: 不足满页即收工（不空转第二轮）", async () => {
      await makeLeader();
      const sweepQb = makeSweepQb({ waiting: [waitingExec] });
      execRepo.createQueryBuilder.mockReturnValue(sweepQb);
      taskRepo.find.mockResolvedValue([makeTask()]);

      await service.wakeMutexQueuedExecutions();

      expect(sweepQb.getMany).toHaveBeenCalledTimes(1);
    });

    // ── B-11：非 ACTIVE（PAUSED）任务的排队执行不唤醒，行保持 WAITING ──
    it("B-11: PAUSED 任务的 WAITING 行跳过不动，行保持 WAITING", async () => {
      await makeLeader();
      const pausedExec = {
        id: "exec-paused",
        taskId: "task-paused",
        status: ExecutionStatus.WAITING,
        createdAt: new Date("2026-01-01T00:00:00Z"),
      } as unknown as TaskExecution;
      const activeExec = {
        id: "exec-active",
        taskId: "task-active",
        status: ExecutionStatus.WAITING,
        createdAt: new Date("2026-01-01T00:00:01Z"),
      } as unknown as TaskExecution;
      const sweepQb = makeSweepQb({ waiting: [pausedExec, activeExec] });
      execRepo.createQueryBuilder.mockReturnValue(sweepQb);
      taskRepo.find.mockResolvedValue([
        makeTask({ id: "task-paused", status: TaskStatus.PAUSED }),
        makeTask({ id: "task-active" }),
      ]);

      await service.wakeMutexQueuedExecutions();

      const enqueuedIds = queue.add.mock.calls.map(
        (c: any[]) => (c[1] as { executionId: string }).executionId,
      );
      expect(enqueuedIds).toEqual(["exec-active"]);
      // PAUSED 行未被翻转（翻转 UPDATE 只发生一次——ACTIVE 行那次）。
      expect(sweepQb.update).toHaveBeenCalledTimes(1);
    });

    it("B-11: resume 后任务回到 ACTIVE，其 WAITING 行恢复被正常唤醒", async () => {
      await makeLeader();
      const sweepQb = makeSweepQb({
        waiting: [
          {
            id: "exec-resumable",
            taskId: "task-1",
            status: ExecutionStatus.WAITING,
            createdAt: new Date("2026-01-01T00:00:00Z"),
          } as unknown as TaskExecution,
        ],
      });
      execRepo.createQueryBuilder.mockReturnValue(sweepQb);
      taskRepo.find.mockResolvedValue([makeTask()]); // ACTIVE

      await service.wakeMutexQueuedExecutions();

      expect(queue.add).toHaveBeenCalledWith(
        "execute",
        { executionId: "exec-resumable" },
        expect.anything(),
      );
    });
  });

  // ══════════════════════════════════════════════════════════════════════
  // C6（docs/archive/audits/2026-12-01-optimization/api-perf.md）：调度侧周期扫描把
  // **整行 Task**（`glueSource` 脚本正文 / `runbook` / jsonb 载荷）读进内存
  // ——misfire 两支每 5 分钟各扫一遍 ACTIVE 任务、互斥唤醒每 10 s 扫一遍积压
  // 执行的任务行、每次 cron 触发还把同一行读两次。这些列在判定链上一次都没
  // 被读过，纯属库→进程搬运 + 实体水合。
  //
  // 本组用例按住两条不变式：
  //   ① 每处扫描/派发读都必须带**列投影**，且投影里不得出现 `glueSource`
  //      /`runbook`（扫描侧连 `params` 也不得读——派发前才按 id 单行取）；
  //   ② 同一次 cron / fixed_rate 触发只读一次任务行（读取结果下沉给 enqueue）。
  //
  // 断言用**枚举列名**而不是 import 实现里的常量：常量与实现同源，自证式断言
  // 抓不到「常量被改宽」。漏选判定列会让判定静默走偏（见各列注释），所以这里
  // 逐列钉死。
  // ══════════════════════════════════════════════════════════════════════
  describe("C6: 扫描/派发的列投影", () => {
    type SelectShape = Record<string, unknown> | undefined;

    /** 断言 select 与期望列集**逐列等值**，且绝不包含脚本正文/运行手册。 */
    const expectProjectedSelect = (
      select: SelectShape,
      expectedKeys: string[],
    ) => {
      // 无 select ⇒ 无投影 = 整行水合（C6 修前的形态，必红）
      expect(select).toBeDefined();
      expect(Object.keys(select ?? {}).sort()).toEqual(
        [...expectedKeys].sort(),
      );
      // 报告点名的两个宽列：任何扫描/派发读都不得出现
      expect(Object.keys(select ?? {})).not.toContain("glueSource");
      expect(Object.keys(select ?? {})).not.toContain("runbook");
    };

    const expectPayloadColumns = (select: SelectShape, keys: string[]) => {
      expect(select).toBeDefined();
      expect(Object.keys(select ?? {})).toEqual(expect.arrayContaining(keys));
      expect(Object.keys(select ?? {})).not.toContain("glueSource");
      expect(Object.keys(select ?? {})).not.toContain("runbook");
    };

    const okLock = () => ({
      key: "task:trigger:task-1",
      lockId: "l1",
      ttlMs: 1000,
      released: false,
      release: jest.fn().mockResolvedValue(undefined),
    });

    const primeEnqueueSuccess = () => {
      const exec = { id: "exec-1", status: ExecutionStatus.PENDING };
      execRepo.create.mockReturnValue(exec);
      execRepo.save.mockResolvedValue(exec);
    };

    it("checkMisfires 扫描只取判定列（无 glueSource/runbook/params）", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      taskRepo.find.mockResolvedValue([]);

      await service.checkMisfires();

      expect(taskRepo.find).toHaveBeenCalledTimes(1);
      expectProjectedSelect(
        (taskRepo.find.mock.calls[0][0] as { select?: SelectShape }).select,
        [
          // 游标 + 日志
          "id",
          "name",
          "status",
          // 缺口阈值 computeMisfireThresholdMs / 去重窗口
          "triggerType",
          "cronExpression",
          "fixedRate",
          "timezone",
          // 判据本体
          "lastTriggerTime",
          "misfireStrategy",
          // A6b：登记落点比对
          "consumedFirePointAt",
          // 维护窗口闸
          "maintenanceWindows",
          // B-6：依赖闸
          "dependencies",
          "runOnUpstreamFailure",
        ],
      );
    });

    it("auditMissedFirePoints 扫描只取落点判定列", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      taskRepo.find.mockResolvedValue([]);

      await (service as any).auditMissedFirePointsBody();

      expect(taskRepo.find).toHaveBeenCalledTimes(1);
      expectProjectedSelect(
        (taskRepo.find.mock.calls[0][0] as { select?: SelectShape }).select,
        [
          "id",
          "name",
          "status",
          "triggerType",
          "cronExpression",
          "timezone",
          "lastTriggerTime",
          "maintenanceWindows",
        ],
      );
    });

    it("互斥唤醒的任务行读取只取 id/status/预算/优先级", async () => {
      await makeLeader();
      taskRepo.find.mockClear();
      const sweepQb: Record<string, jest.Mock> = {
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([
          {
            id: "exec-wait-1",
            taskId: "task-1",
            status: ExecutionStatus.WAITING,
            createdAt: new Date("2026-01-01T00:00:00Z"),
          },
        ]),
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue({ affected: 1 }),
      };
      execRepo.createQueryBuilder.mockReturnValue(sweepQb);
      taskRepo.find.mockResolvedValue([makeTask()]);

      await service.wakeMutexQueuedExecutions();

      expect(taskRepo.find).toHaveBeenCalledTimes(1);
      expectProjectedSelect(
        (taskRepo.find.mock.calls[0][0] as { select?: SelectShape }).select,
        ["id", "status", "maxRetry", "priority"],
      );
    });

    it("enqueue 的触发时重读带派发投影（不含 glueSource/runbook）", async () => {
      await makeLeader();
      redisLockService.acquireLock.mockResolvedValue(okLock());
      const task = makeTask();
      taskRepo.findOne.mockResolvedValue(task);
      primeEnqueueSuccess();

      const result = await service.enqueue(task, "manual");

      expect(result).not.toBeNull();
      expect(taskRepo.findOne).toHaveBeenCalledTimes(1);
      const select = (
        taskRepo.findOne.mock.calls[0][0] as { select?: SelectShape }
      ).select;
      expectPayloadColumns(select, [
        "id",
        "name",
        "status",
        "params",
        "currentVersion",
        "maxRetry",
        "retryDelay",
        "priority",
        "blockStrategy",
        "applicationId",
        "triggerType",
        "cronExpression",
        "timezone",
        "maintenanceWindows",
      ]);
    });

    it("单次 cron 触发只读一次任务行（读取结果下沉给 enqueue）", async () => {
      await makeLeader();
      const scheduleSpy = jest.spyOn(nodeCron, "createTask");
      const task = makeTask({
        triggerType: TaskTriggerType.CRON,
        cronExpression: "0 12 * * *",
      });
      await service.scheduleOne(task);
      const callback = scheduleSpy.mock.calls[0][1] as (ctx: {
        date: Date;
      }) => Promise<void>;

      redisLockService.acquireLock.mockResolvedValue(okLock());
      taskRepo.findOne.mockResolvedValue(task);
      primeEnqueueSuccess();
      taskRepo.findOne.mockClear();

      await callback(cronCtx());

      expect(queue.add).toHaveBeenCalledTimes(1);
      // 修前：回调读整行 + enqueue 的 N8 重读整行 = 2 次
      expect(taskRepo.findOne).toHaveBeenCalledTimes(1);
      const select = (
        taskRepo.findOne.mock.calls[0][0] as { select?: SelectShape }
      ).select;
      expectPayloadColumns(select, [
        // 派发载荷：漏选 ⇒ 执行行 params / 版本 / 预算静默变默认值
        "params",
        "currentVersion",
        "maxRetry",
        "retryDelay",
        "priority",
        // A6b 落点消耗判定
        "consumedFirePointAt",
      ]);
      scheduleSpy.mockRestore();
    });

    it("单次 fixed_rate 触发同样只读一次任务行", async () => {
      await makeLeader();
      const setIntervalSpy = jest.spyOn(global, "setInterval");
      const task = makeTask({
        triggerType: TaskTriggerType.FIXED_RATE,
        fixedRate: 60,
        cronExpression: null,
      });
      await service.scheduleOne(task);
      const timerCalls = setIntervalSpy.mock.calls;
      const timerCb = timerCalls[
        timerCalls.length - 1
      ][0] as () => Promise<void>;

      redisLockService.acquireLock.mockResolvedValue(okLock());
      taskRepo.findOne.mockResolvedValue(task);
      primeEnqueueSuccess();
      taskRepo.findOne.mockClear();

      await timerCb();

      expect(queue.add).toHaveBeenCalledTimes(1);
      expect(taskRepo.findOne).toHaveBeenCalledTimes(1);
      const select = (
        taskRepo.findOne.mock.calls[0][0] as { select?: SelectShape }
      ).select;
      expectPayloadColumns(select, [
        "params",
        "currentVersion",
        "maxRetry",
        "retryDelay",
        "priority",
      ]);
      setIntervalSpy.mockRestore();
    });
  });
});
