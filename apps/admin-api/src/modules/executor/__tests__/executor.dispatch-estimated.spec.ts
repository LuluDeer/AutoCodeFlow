/**
 * CORE-05: dispatch / selectLeastLoaded 消费新 loadScore 的集成断言——
 * estimatedDurationsByExecutor 取数契约、长任务倾向空闲执行器、查询失败降级。
 * 复用 executor.service.spec 的 mock repo 结构（mk / makeRepo 同形态）。
 */
import { Test } from "@nestjs/testing";
import { getQueueToken } from "@nestjs/bullmq";
import { getRepositoryToken } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { ExecutorService } from "../executor.service";
import { Executor, ExecutorStatus } from "../entities/executor.entity";
import { ExecutorMetricsHistory } from "../entities/executor-metrics-history.entity";
import { Task } from "../../task/entities/task.entity";
import {
  TaskExecution,
  ExecutionStatus,
} from "../../task/entities/task-execution.entity";
import { ConfigService } from "@nestjs/config";
import { NotificationService } from "../../notification/notification.service";
import { SystemConfigService } from "../../config/config.service";
import { SecretsCryptoService } from "../../../common/utils/secret-crypto.util.service";
import axios from "axios";

jest.mock("axios");
jest.mock("../../../common/utils/safe-http.util", () => ({
  ...jest.requireActual("../../../common/utils/safe-http.util"),
  assertSafeExecutorUrl: jest
    .fn()
    .mockResolvedValue(new URL("http://fixture:3002/")),
  // F-3（SEC-NEW）: dispatch 现走 assertAndPinExecutorUrl——按入参原样返回
  // pinned:false 目标。
  assertAndPinExecutorUrl: jest
    .fn()
    .mockImplementation(async (raw: string) => ({
      url: new URL(raw),
      pinnedIp: "93.184.216.34",
      pinned: false,
    })),
}));
const mockedAxios = axios as jest.Mocked<typeof axios>;

const mk = (over: Partial<Executor> = {}): Executor =>
  ({
    id: "e-" + Math.random().toString(36).slice(2, 8),
    appName: "ex",
    address: "127.0.0.1:3105",
    status: ExecutorStatus.ONLINE,
    runningTaskCount: 0,
    version: 1,
    ...over,
  }) as Executor;

describe("ExecutorService CORE-05（estimatedDurationSec 参与调度评分）", () => {
  let service: ExecutorService;
  let executorRepo: Record<string, jest.Mock>;
  let execRepo: Record<string, jest.Mock>;
  let taskRepo: Record<string, jest.Mock>;

  const execution = { id: "exec-1", params: {} } as unknown as TaskExecution;

  beforeEach(async () => {
    executorRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      createQueryBuilder: jest.fn(() => ({
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue({ affected: 1 }),
      })),
    };
    execRepo = {
      find: jest.fn().mockResolvedValue([]),
    };
    taskRepo = {
      find: jest.fn().mockResolvedValue([]),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        ExecutorService,
        // R3-B：applyReportedAppVersions 整替事务的 DataSource 替身（直通回调）。
        {
          provide: DataSource,
          useValue: {
            transaction: async (fn: any) => fn({ getRepository: () => null }),
            query: jest.fn().mockResolvedValue([]),
          },
        },
        { provide: getRepositoryToken(Executor), useValue: executorRepo },
        {
          provide: getRepositoryToken(TaskExecution),
          useValue: execRepo,
        },
        { provide: getRepositoryToken(Task), useValue: taskRepo },
        {
          provide: getRepositoryToken(ExecutorMetricsHistory),
          useValue: { find: jest.fn().mockResolvedValue([]) },
        },
        { provide: getQueueToken("task-queue"), useValue: {} },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        { provide: NotificationService, useValue: {} },
        { provide: SystemConfigService, useValue: {} },
        {
          provide: SecretsCryptoService,
          useValue: { decryptForDispatch: jest.fn() },
        },
      ],
    }).compile();
    service = moduleRef.get(ExecutorService);
    jest.spyOn(service["logger"], "error").mockImplementation(() => undefined);
    jest.spyOn(service["logger"], "log").mockImplementation(() => undefined);
    jest.spyOn(service["logger"], "warn").mockImplementation(() => undefined);
    mockedAxios.post.mockClear();
    mockedAxios.post.mockResolvedValue({ data: {}, status: 200 });
  });

  it("selectLeastLoaded：跑长任务的执行器被让位——数值更满但只有短任务的执行器胜出", async () => {
    executorRepo.find.mockResolvedValue([
      mk({
        id: "e-long",
        address: "long:3105",
        runningTaskCount: 3,
        maxConcurrentTasks: 10,
      }),
      mk({
        id: "e-short",
        address: "short:3105",
        runningTaskCount: 4,
        maxConcurrentTasks: 10,
      }),
    ]);
    execRepo.find.mockResolvedValue([
      // e-long 的 RUNNING 行 → 关联任务预估 3600s
      { executorAddress: "long:3105", taskId: "t1" },
      // e-short 的 RUNNING 行 → 关联任务预估 60s
      { executorAddress: "short:3105", taskId: "t2" },
    ]);
    taskRepo.find.mockResolvedValue([
      { id: "t1", estimatedDurationSec: 3600 },
      { id: "t2", estimatedDurationSec: 60 },
    ]);

    const chosen = await service.selectLeastLoaded();
    expect(chosen.id).toBe("e-short");
  });

  it("estimatedDurationsByExecutor 取数契约：按地址批量查 RUNNING 行、去重 taskId 批量查任务表", async () => {
    executorRepo.find.mockResolvedValue([
      mk({ id: "e1", address: "a:1", runningTaskCount: 2 }),
      mk({ id: "e2", address: "a:2", runningTaskCount: 3 }),
    ]);
    execRepo.find.mockResolvedValue([
      { executorAddress: "a:1", taskId: "t1" },
      { executorAddress: "a:1", taskId: "t1" },
      { executorAddress: "a:2", taskId: "t2" },
    ]);
    taskRepo.find.mockResolvedValue([
      { id: "t1", estimatedDurationSec: 120 },
      { id: "t2", estimatedDurationSec: null },
    ]);

    await service.selectLeastLoaded();
    expect(execRepo.find).toHaveBeenCalledTimes(1);
    const execArg = execRepo.find.mock.calls[0][0];
    // ADR-017 阶段 3（决策 §7）：样本按**行身份**归组，故必须一并取出
    // executorId（同址多行并存时按地址归组会把两台的样本混成一池）。
    expect(execArg.select).toEqual({
      executorAddress: true,
      executorId: true,
      taskId: true,
    });
    expect(execArg.where.status).toBe(ExecutionStatus.RUNNING);
    expect(execArg.where.executorAddress.value).toEqual(
      expect.arrayContaining(["a:1", "a:2"]),
    );
    expect(taskRepo.find).toHaveBeenCalledTimes(1);
    const taskArg = taskRepo.find.mock.calls[0][0];
    expect(taskArg.select).toEqual({ id: true, estimatedDurationSec: true });
    expect(taskArg.where.id.value).toEqual(
      expect.arrayContaining(["t1", "t2"]),
    );
  });

  // ADR-017 阶段 3（决策 §7）反证：估时样本必须按**行身份**归组。
  // 阶段 3 起 pull 同址多行并存（ADR-017 §5）——纯按地址归组会把两台的 RUNNING
  // 执行混成一池，于是两台的 longTaskPenalty 同向偏移（评分对长任务失去区分度）。
  //
  // 反证：把 estimatedDurationsByExecutor 的归组改回纯 executorAddress（并把
  // forExecutor 只读地址支）→ 本用例转红（乙台会看到甲台的长任务样本）。
  it("estimatedDurationsByExecutor：同址两行的样本池互不污染（按行身份归组）", async () => {
    executorRepo.find.mockResolvedValue([
      mk({ id: "row-a", address: "same:3105", runningTaskCount: 1 }),
      mk({ id: "row-b", address: "same:3105", runningTaskCount: 1 }),
    ]);
    // 同址两行：row-a 跑长任务(t-long)，row-b 跑短任务(t-short)。
    execRepo.find.mockResolvedValue([
      { executorAddress: "same:3105", executorId: "row-a", taskId: "t-long" },
      { executorAddress: "same:3105", executorId: "row-b", taskId: "t-short" },
    ]);
    taskRepo.find.mockResolvedValue([
      { id: "t-long", estimatedDurationSec: 3600 },
      { id: "t-short", estimatedDurationSec: 1 },
    ]);

    // 直接断言取值器：两行必须各自只拿到自己的样本。
    const index = await (service as any).estimatedDurationsByExecutor([
      { id: "row-a", address: "same:3105", runningTaskCount: 1 },
      { id: "row-b", address: "same:3105", runningTaskCount: 1 },
    ]);
    expect(index.forExecutor({ id: "row-a", address: "same:3105" })).toEqual([
      3600,
    ]);
    expect(index.forExecutor({ id: "row-b", address: "same:3105" })).toEqual([
      1,
    ]);
  });

  it("estimatedDurationsByExecutor：存量行（无 executorId）按地址回落，仍能被取到", async () => {
    executorRepo.find.mockResolvedValue([
      mk({ id: "legacy-row", address: "old:3105", runningTaskCount: 1 }),
    ]);
    // 存量执行行没有行身份（迁移 0055 刻意不回填）。
    execRepo.find.mockResolvedValue([
      { executorAddress: "old:3105", executorId: null, taskId: "t-old" },
    ]);
    taskRepo.find.mockResolvedValue([
      { id: "t-old", estimatedDurationSec: 300 },
    ]);

    const index = await (service as any).estimatedDurationsByExecutor([
      { id: "legacy-row", address: "old:3105", runningTaskCount: 1 },
    ]);
    // 地址支必须仍被合并——否则存量执行器的估时恒空、评分静默变钝。
    expect(
      index.forExecutor({ id: "legacy-row", address: "old:3105" }),
    ).toEqual([300]);
  });

  it("估时查询抛错时降级：选主照常返回（评分为旧公式，不中断调度）", async () => {
    executorRepo.find.mockResolvedValue([
      mk({ id: "e1", runningTaskCount: 5, maxConcurrentTasks: 10 }),
      mk({ id: "e2", runningTaskCount: 1, maxConcurrentTasks: 10 }),
    ]);
    execRepo.find.mockRejectedValue(new Error("db down"));

    const chosen = await service.selectLeastLoaded();
    expect(chosen.id).toBe("e2");
  });

  it("runningTaskCount=0 的执行器不做估时查询（无运行任务即无惩罚项）", async () => {
    executorRepo.find.mockResolvedValue([
      mk({
        id: "e-idle",
        address: "idle:3105",
        runningTaskCount: 0,
        maxConcurrentTasks: 10,
      }),
      mk({
        id: "e-none",
        address: "busy:3105",
        runningTaskCount: 1,
        maxConcurrentTasks: 10,
      }),
    ]);
    execRepo.find.mockResolvedValue([
      { executorAddress: "busy:3105", taskId: "t9" },
    ]);
    taskRepo.find.mockResolvedValue([{ id: "t9", estimatedDurationSec: 3600 }]);

    const chosen = await service.selectLeastLoaded();
    // e-idle：load 0 + 惩罚 0 = 0；e-none：load 0.1 + 惩罚 0.1 = 0.2
    expect(chosen.id).toBe("e-idle");
    expect(execRepo.find).toHaveBeenCalledTimes(1);
  });

  it("dispatch：长任务倾向空闲执行器（同 CPU/内存、load 差距小于惩罚差距时让位）", async () => {
    executorRepo.find.mockResolvedValue([
      mk({
        id: "e-long",
        address: "long:3105",
        runningTaskCount: 2,
        maxConcurrentTasks: 10,
        cpuUsage: 0,
        memUsage: 0,
      }),
      mk({
        id: "e-short",
        address: "short:3105",
        runningTaskCount: 3,
        maxConcurrentTasks: 10,
        cpuUsage: 0,
        memUsage: 0,
      }),
    ]);
    execRepo.find.mockResolvedValue([
      { executorAddress: "long:3105", taskId: "t1" },
      { executorAddress: "short:3105", taskId: "t2" },
    ]);
    taskRepo.find.mockResolvedValue([
      { id: "t1", estimatedDurationSec: 7200 },
      { id: "t2", estimatedDurationSec: 30 },
    ]);

    await service.dispatch(
      { id: "task-1", name: "t", timeout: 10 } as unknown as Task,
      execution,
    );
    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    const calledUrl = String(mockedAxios.post.mock.calls[0][0]);
    expect(calledUrl).toContain("short:3105");
  });

  it("dispatch：全舰队无估时数据（空 RUNNING 行）时选择与旧公式同序", async () => {
    executorRepo.find.mockResolvedValue([
      mk({
        id: "e-a",
        address: "a:3101",
        runningTaskCount: 1,
        maxConcurrentTasks: 10,
        cpuUsage: 10,
        memUsage: 10,
      }),
      mk({
        id: "e-b",
        address: "b:3102",
        runningTaskCount: 4,
        maxConcurrentTasks: 10,
        cpuUsage: 90,
        memUsage: 90,
      }),
    ]);
    execRepo.find.mockResolvedValue([]);

    await service.dispatch(
      { id: "task-1", name: "t", timeout: 10 } as unknown as Task,
      execution,
    );
    const calledUrl = String(mockedAxios.post.mock.calls[0][0]);
    expect(calledUrl).toContain("a:3101");
  });

  it("dispatch：乐观锁槽位占用成功后新评分不再影响本轮（首个胜者直接锁定）", async () => {
    executorRepo.find.mockResolvedValue([
      mk({
        id: "e-win",
        address: "w:1",
        runningTaskCount: 0,
        maxConcurrentTasks: 10,
      }),
    ]);
    execRepo.find.mockResolvedValue([]);

    await service.dispatch(
      { id: "task-1", name: "t", timeout: 10 } as unknown as Task,
      execution,
    );
    // 槽位原子 UPDATE 走 repo.createQueryBuilder().update(...).execute()
    const qbCalls = executorRepo.createQueryBuilder.mock.calls.length;
    expect(qbCalls).toBeGreaterThanOrEqual(1);
    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
  });

  // -----------------------------------------------------------------------
  // D-1（R1 审计 F-13）：pinned 执行器**满载**时必须保留 pinned 语义
  //
  // 修复前：pinned 分支把 candidates 收窄为 [pinned]（const 作用域在 if 内），
  // 占坑全落空的统一出口在 if 之外、拿不到 pinned ⇒ 只能抛
  // `NO_DISPATCHABLE_EXECUTOR`（文案「所有候选执行器都已离线或达到容量上限」）。
  // 而 pinning 的候选池只有 1 台 ⇒ 用户会误判**整个机队**不可用。
  //
  // 本用例钉住两件事：
  //   ① 抛的是**专属码**（不是通用码）；
  //   ② 文案**点明** pinned 目标与容量，且不再声称「所有候选」。
  // -----------------------------------------------------------------------
  it("D-1：pinned 执行器满载 ⇒ 抛 PINNED_EXECUTOR_AT_CAPACITY（不退化成通用文案）", async () => {
    const pinnedAtCapacity = mk({
      id: "e-pinned",
      appName: "pinned-app",
      address: "pinned:3105",
      runningTaskCount: 5,
      maxConcurrentTasks: 5, // 恰好满载
      status: ExecutorStatus.ONLINE,
    });
    executorRepo.findOne.mockResolvedValue(pinnedAtCapacity);
    // 占坑必然失败（affected=0 ⇒ claim 返回 unavailable）⇒ 走统一落空出口
    executorRepo.createQueryBuilder.mockImplementation(() => ({
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 0 }),
    }));

    let caught: any = null;
    try {
      await service.dispatch(
        {
          id: "task-pinned",
          name: "pinned 满载任务",
          timeout: 10,
          executorId: "e-pinned",
        } as unknown as Task,
        execution,
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeTruthy();
    // ① 专属码——不是 NO_DISPATCHABLE_EXECUTOR
    expect(caught.errorCode).toBe("PINNED_EXECUTOR_AT_CAPACITY");
    // ② 文案点明 pinned 目标与容量
    const msg = String(caught.message ?? "");
    expect(msg).toContain("pinned-app");
    expect(msg).toContain("5/5");
    // ③ 不得再声称「所有候选执行器都已离线或达到容量上限」（那是通用码的文案）
    expect(msg).not.toContain("所有候选执行器");
    // ④ R178：「我钉的那台满了」是**暂时性容量问题** ⇒ 503（可重试），不是 500
    expect(caught.getStatus()).toBe(503);
    // 且未发起任何派发 HTTP（失败发生在派发之前）
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });
});
