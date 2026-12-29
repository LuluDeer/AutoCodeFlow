import { defer, lastValueFrom } from "rxjs";
import { AppError } from "../../../common/errors/app-error";
// A2-B：ownership 端点的运行时强制点与证据存储（本文件用它做**拦截器级**回归）。
import { WriteGuardEnforcementInterceptor } from "../../../common/guards/write-guard-enforcement.interceptor";
import { hasOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
import { UserRole } from "../../users/entities/user.entity";
import { TaskService } from "../task.service";
import {
  ExecuteMode,
  TaskPriority,
  TaskRuntime,
  TaskStatus,
  TaskTriggerType,
} from "../entities/task.entity";
import {
  ExecutionStatus,
  type TaskExecution,
} from "../entities/task-execution.entity";
import {
  applyDispatchOverride,
  applyExecutionDispatchOverride,
  parseDispatchOverride,
} from "../execution-dispatch-override";

/**
 * W40-8（r76 X-8）：`POST /tasks/:id/executions/:execId/retry` 的服务层语义。
 *
 * 五条判据（缺一条都会让「钉死任务的一次性改派」退回原形）：
 *
 *   ① 正常改派：写**本次**覆写 + 回 PENDING + 重新入队，且 `tasks.executorId`
 *      （持久 pin）**一个字都不动**——本测试用「给 taskRepo 传空对象（任何写都会
 *      直接 TypeError）+ 断言 SQL 里没有一条碰 tasks」来钉住这条；
 *   ② 目标离线 / 不存在 ⇒ 409，且**零写入、零入队**（改派没发生就不能留下半截状态）；
 *   ③ 执行不属于该任务 ⇒ 404，且查询**带 taskId 谓词**（不泄露别的任务下有哪些执行 id）；
 *   ④ 重复提交（第二次时行已回 PENDING）⇒ **409**，不是「幂等返回上次结果」：
 *      两次提交可能是不同目标执行器，静默成功会让「到底改到了哪台」不可知；
 *      同时 RUNNING 也必须 409（再入队一次就是双派发）；
 *   ⑤ 条件 UPDATE 抢输（并发下已被别人 claim）⇒ 409 并如实报当前状态。
 *
 * 验收级别：单测 / 内存替身（假仓储 + 假 dataSource 只记录 SQL）。真 PG 上的
 * 行锁语义（`UPDATE ... WHERE status IN (...)` 的 affected 计数）、jsonb 落库、
 * BullMQ 实入队**均未**在本文件证明——那属真实进程内集成级。
 */

const TASK_ID = "11111111-1111-4111-8111-111111111111";
const EXEC_ID = "22222222-2222-4222-8222-222222222222";
const PIN_ID = "33333333-3333-4333-8333-333333333333";
const TARGET_ID = "44444444-4444-4444-8444-444444444444";

interface HarnessOptions {
  /** 执行行进入方法时的状态（缺省 failed = 真实故障现场）。 */
  status?: ExecutionStatus;
  /** 任务当前的 pin（null = 未钉定）。 */
  pin?: string | null;
  /** 目标执行器状态（`offline` ⇒ 期望 409）。 */
  targetStatus?: "online" | "offline";
  /** 目标执行器不存在（findOne 抛 EXECUTOR_NOT_FOUND）。 */
  targetMissing?: boolean;
  /** 执行行查不到（= 不属于该任务，走同一个 404）。 */
  execMissing?: boolean;
  /** 条件 UPDATE 命中 0 行，并让这一行在别处变成给定状态（模拟抢输）。 */
  raceTo?: ExecutionStatus;
  /** 入队失败后的补偿写命中 0 行（模拟别人已把这一行推进走）。 */
  restoreMiss?: boolean;
  /** 补偿查询在修改执行行之前失败。 */
  restoreError?: Error;
  /**
   * 不替换 `assertCanOperate` / `assertCanWriteProjectAware`——让**真守卫**跑，
   * 于是 `("task","write")` / `("task","operate")` 证据真的落进 ALS。
   * 拦截器级回归必须用它（否则测的只是"替身被调过"，抓不到假失败 + 真副作用）。
   */
  realGuards?: boolean;
  /** 只把 `assertCanWriteProjectAware` 替成 no-op：坐实"旧写法会 500"的反向控制组。 */
  skipWriteGuard?: boolean;
}

function makeHarness(options: HarnessOptions = {}) {
  const row = {
    id: EXEC_ID,
    taskId: TASK_ID,
    status: options.status ?? ExecutionStatus.FAILED,
    executorId: null as string | null,
    executorAddress: null as string | null,
  };
  const task = {
    id: TASK_ID,
    name: "pinned-task",
    status: TaskStatus.ACTIVE,
    triggerType: TaskTriggerType.MANUAL,
    runtime: TaskRuntime.PYTHON,
    priority: TaskPriority.NORMAL,
    maxRetry: 2,
    retryDelay: 0,
    executeMode: ExecuteMode.SINGLE,
    executorId: options.pin === undefined ? PIN_ID : options.pin,
    ownerUserId: 7,
    projectId: "proj-1",
  };
  /** 记录执行的 SQL（顺序即真实调用顺序）。 */
  const sql: Array<{ text: string; params: unknown[] }> = [];
  const dataSource = {
    query: jest.fn(async (text: string, params: unknown[] = []) => {
      sql.push({ text, params });
      if (/SET status = 'pending'/.test(text)) {
        if (options.raceTo) {
          row.status = options.raceTo;
          return [];
        }
        row.status = ExecutionStatus.PENDING;
        return [{ id: EXEC_ID }];
      }
      if (/SET status = \$2::execution_status_enum/.test(text)) {
        if (options.restoreError) throw options.restoreError;
        if (options.restoreMiss) return [];
        row.status = params[1] as ExecutionStatus;
        return [{ id: EXEC_ID }];
      }
      return [];
    }),
  };
  const execRepo = {
    // 每次读都返回**快照副本**（与 TypeORM 的 findOne 一致）：服务层拿到的
    // `execution` 不该随后续 UPDATE 改变——补偿要还原的是「读时看到的状态」。
    findOne: jest.fn(async () => (options.execMissing ? null : { ...row })),
  };
  const taskQueue = { add: jest.fn(async () => ({ id: "job-1" })) };
  const executorService = {
    findOne: jest.fn(async (id: string) => {
      if (options.targetMissing) throw new AppError("EXECUTOR_NOT_FOUND");
      return { id, status: options.targetStatus ?? "online" };
    }),
  };

  // 位置参数装配与 task-operate-role-unavailable.spec 同款：本切片只用到
  // execRepo(1) / taskQueue(4) / dataSource(5) / executorService(10)。
  const service = new TaskService(
    {} as never, // 0 taskRepo —— 刻意空对象：本端点任何一次任务表写入都会 TypeError
    execRepo as never, // 1 execRepo
    {} as never, // 2 logLineRepo
    {} as never, // 3 versionRepo
    taskQueue as never, // 4 taskQueue
    dataSource as never, // 5 dataSource
    {} as never, // 6 schedulerService
    {} as never, // 7 aiService
    {} as never, // 8 aiAnalysisService
    { get: () => undefined } as never, // 9 configService
    executorService as never, // 10 executorService
    null as never, // 11 eventBus
    {} as never, // 12 secretsCrypto
    null as never, // 13 tracing
    null as never, // 14 reportRepo
    null as never, // 15 projectRepo
    null as never, // 16 projectAccess
    null as never, // 17 audit
    null as never, // 18 redisLockService
    null as never, // 19 notificationService
    null as never, // 20 executionWakeService
    null as never, // 21 artifactIndexRepo
    null as never, // 22 taskModuleSystemConfig
    null as never, // 23 bindings
  );
  // 任务读取与执行类写面守卫各自有独立的 spec（task.service.spec /
  // task-operate-role-unavailable.spec）；这里只替换成**可断言的替身**，
  // 用于证明「本方法确实经过了这两道门」，不复测它们的内部实现。
  const findOne = jest.fn(async () => task);
  const assertCanOperate = jest.fn(async () => undefined);
  const assertCanWriteProjectAware = jest.fn(async () => undefined);
  // 日志替身：让位（命中 0 行）必须**可断言**，同时不再往测试输出里刷 Nest 日志。
  const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  (service as unknown as Record<string, unknown>).logger = logger;
  (service as unknown as Record<string, unknown>).findOne = findOne;
  // 默认替换两道守卫为**可断言替身**（证明「都走了、且 write 在前」）；真守卫
  // 由 realGuards 打开（拦截器级回归需要真落证），skipWriteGuard 则单独把 write
  // 守卫替成 no-op，坐实"修复前会 500"的反向控制组。
  if (!options.realGuards) {
    (service as unknown as Record<string, unknown>).assertCanOperate =
      assertCanOperate;
  }
  if (!options.realGuards || options.skipWriteGuard) {
    (service as unknown as Record<string, unknown>).assertCanWriteProjectAware =
      assertCanWriteProjectAware;
  }

  return {
    service,
    task,
    row,
    sql,
    dataSource,
    execRepo,
    taskQueue,
    executorService,
    findOne,
    assertCanOperate,
    assertCanWriteProjectAware,
    logger,
  };
}

const user = { id: 9, username: "alice", role: UserRole.USER };

/** 端点入参简写：service 现在收一个 call 对象，内部委托给 RetryExecution 协作者。 */
const retry = (
  h: ReturnType<typeof makeHarness>,
  dto: { executorId?: string | null } | null = { executorId: TARGET_ID },
  caller: { id: number; role: UserRole; username?: string | null } = user,
) =>
  h.service.retryExecution({
    taskId: TASK_ID,
    executionId: EXEC_ID,
    dto,
    user: caller,
  });

/**
 * 抓异常而不是 rejects.toThrow：要断言的是 `errorCode` / `params` / HTTP status，不是文案。
 *
 * ⚠️ 不能用 `err instanceof AppError`：AppError 会把原型挂到对应的 NestJS 内置异常类上
 * （`ConflictException` 等，见 app-error.ts 的 STATUS_TO_EXCEPTION 注释），于是
 * `instanceof AppError` 恒为 false。判据改成鸭子类型读 `errorCode`。
 */
const caught = async (promise: Promise<unknown>): Promise<AppError> => {
  try {
    await promise;
  } catch (err: unknown) {
    if (
      err instanceof Error &&
      typeof (err as unknown as { errorCode?: unknown }).errorCode === "string"
    ) {
      return err as unknown as AppError;
    }
    throw err;
  }
  throw new Error("expected the call to reject, but it resolved");
};

describe("W40-8 retryExecution：本次改派不改任务 pin", () => {
  it("正常改派：写本次覆写 + 回 PENDING + 重新入队，tasks.executorId 不动", async () => {
    const h = makeHarness();

    const result = await retry(h, { executorId: TARGET_ID }, user);

    // ① 返回值是落库后的行（= 列表/详情读到的就是它）
    expect(result.status).toBe(ExecutionStatus.PENDING);

    // ② 恰好一条写：条件 UPDATE（状态谓词就是幂等闸 + 防双派发闸）
    expect(h.sql).toHaveLength(1);
    const update = h.sql[0];
    expect(update.text).toContain("UPDATE task_executions");
    expect(update.text).toContain("dispatch_override = $2::jsonb");
    // ADR-026：进 WHERE 的是**读取时刻的状态**（而不是「曾经可改派」的宽集合）
    expect(update.text).toContain(
      "status IS NOT DISTINCT FROM $4::execution_status_enum",
    );
    expect(update.text).toContain("RETURNING id");
    expect(update.params[0]).toBe(EXEC_ID);
    expect(update.params[2]).toBe(TASK_ID);
    // $4 = 读到的状态；它一旦被别的写者改掉，这条 UPDATE 就命中 0 行 ⇒ 让位。
    expect(update.params[3]).toBe(ExecutionStatus.FAILED);

    // ③ 覆写的四要素齐全：来源 / 目标 / 原 executorId / 操作人 / 时间
    const override = JSON.parse(String(update.params[1]));
    expect(override).toMatchObject({
      kind: "retry",
      targetExecutorId: TARGET_ID,
      originalExecutorId: PIN_ID,
      operator: { userId: 9, username: "alice" },
    });
    expect(Number.isNaN(Date.parse(override.requestedAt))).toBe(false);

    // ④ **pin 一个字都不动**：内存对象未改，且没有任何一条 SQL 碰 tasks 表
    expect(h.task.executorId).toBe(PIN_ID);
    expect(h.sql.some((q) => /UPDATE\s+"?tasks"?\b/.test(q.text))).toBe(false);

    // ⑤ 重新入调度：job 载荷与 trigger 同形，重试预算来自任务配置
    expect(h.taskQueue.add).toHaveBeenCalledTimes(1);
    const [jobName, payload, opts] = h.taskQueue.add.mock
      .calls[0] as unknown as [
      string,
      { executionId: string },
      { attempts: number },
    ];
    expect(jobName).toBe("execute");
    expect(payload).toEqual({ executionId: EXEC_ID });
    expect(opts.attempts).toBe(2);

    // ⑥ 三道门都确实经过了（守卫未被绕过），且 **write 守卫在前**——顺序反了
    // 会让「viewer 拒绝口径」先跑，A2-B 的 ownership 证据反而依赖前面的分支。
    expect(h.findOne).toHaveBeenCalledWith(TASK_ID);
    expect(h.assertCanWriteProjectAware).toHaveBeenCalledWith(h.task, user);
    expect(h.assertCanOperate).toHaveBeenCalledWith(h.task, user);
    expect(
      h.assertCanWriteProjectAware.mock.invocationCallOrder[0],
    ).toBeLessThan(h.assertCanOperate.mock.invocationCallOrder[0]);
  });

  it("不传 executorId 时沿用任务当前 pin（= 单纯重派，仍是本次覆写）", async () => {
    const h = makeHarness();
    await retry(h, {}, user);

    const override = JSON.parse(String(h.sql[0].params[1]));
    expect(override.targetExecutorId).toBe(PIN_ID);
    expect(override.originalExecutorId).toBe(PIN_ID);
    expect(h.task.executorId).toBe(PIN_ID);
  });

  it("既没传也未钉定：不编目标，覆写写 NULL（走机队正常派发）", async () => {
    const h = makeHarness({ pin: null });
    await retry(h, {}, user);

    // 显式 NULL 而不是「跳过这一列」：一次按机队重派不得继承上一次改派的目标。
    expect(h.sql[0].params[1]).toBeNull();
    expect(h.task.executorId).toBeNull();
    expect(h.taskQueue.add).toHaveBeenCalledTimes(1);
  });

  it("目标执行器离线 → 409，零写入、零入队（改派没发生就不留半截状态）", async () => {
    const h = makeHarness({ targetStatus: "offline" });

    const err = await caught(retry(h, { executorId: TARGET_ID }, user));

    expect(err.errorCode).toBe("TASK_EXECUTION_RETRY_TARGET_UNAVAILABLE");
    expect(err.params).toMatchObject({ executorId: TARGET_ID });
    expect(h.sql).toHaveLength(0);
    expect(h.taskQueue.add).not.toHaveBeenCalled();
    expect(h.task.executorId).toBe(PIN_ID);
  });

  it("目标执行器不存在（EXECUTOR_NOT_FOUND）→ 同一个 409，不让 404 混淆「执行不存在」", async () => {
    const h = makeHarness({ targetMissing: true });

    const err = await caught(retry(h, { executorId: TARGET_ID }, user));

    expect(err.errorCode).toBe("TASK_EXECUTION_RETRY_TARGET_UNAVAILABLE");
    expect(h.sql).toHaveLength(0);
  });

  it("执行不属于该任务 → 404，且查询带 taskId 谓词（不泄露别人的执行 id）", async () => {
    const h = makeHarness({ execMissing: true });

    const err = await caught(retry(h, { executorId: TARGET_ID }, user));

    expect(err.errorCode).toBe("TASK_EXECUTION_NOT_FOUND");
    expect(h.execRepo.findOne).toHaveBeenCalledWith({
      where: { id: EXEC_ID, taskId: TASK_ID },
    });
    expect(h.sql).toHaveLength(0);
    expect(h.taskQueue.add).not.toHaveBeenCalled();
  });

  it("重复提交：第二次被状态快判拒绝（409，不是幂等 200）", async () => {
    const h = makeHarness();
    await retry(h, { executorId: TARGET_ID }, user);

    const err = await caught(retry(h, { executorId: TARGET_ID }, user));

    // 为什么是 409 而不是「幂等返回上次结果」：两次提交可能换了目标执行器，
    // 静默成功会让「到底改到了哪台」不可知（见 TaskService.retryExecution 头注）。
    expect(err.errorCode).toBe("TASK_EXECUTION_RETRY_CONFLICT");
    expect(err.params).toMatchObject({ status: ExecutionStatus.PENDING });
    // 第二次零写入、零入队：只有第一次那一条 UPDATE 与一次 enqueue。
    expect(h.sql).toHaveLength(1);
    expect(h.taskQueue.add).toHaveBeenCalledTimes(1);
  });

  it("同一 exec 已在跑 → 409（再入队一次就是双派发）", async () => {
    const h = makeHarness({ status: ExecutionStatus.RUNNING });

    const err = await caught(retry(h, { executorId: TARGET_ID }, user));

    expect(err.errorCode).toBe("TASK_EXECUTION_RETRY_CONFLICT");
    expect(err.params).toMatchObject({ status: ExecutionStatus.RUNNING });
    expect(h.sql).toHaveLength(0);
    expect(h.taskQueue.add).not.toHaveBeenCalled();
  });

  it("已成功 / 被人停掉的执行不允许被「重试」复活 → 409", async () => {
    for (const status of [
      ExecutionStatus.SUCCESS,
      ExecutionStatus.KILLED,
      ExecutionStatus.CANCELLED,
      ExecutionStatus.TIMEOUT,
    ]) {
      const h = makeHarness({ status });
      const err = await caught(retry(h, { executorId: TARGET_ID }, user));
      expect(err.errorCode).toBe("TASK_EXECUTION_RETRY_CONFLICT");
      expect(h.sql).toHaveLength(0);
      expect(h.taskQueue.add).not.toHaveBeenCalled();
    }
  });

  it("条件 UPDATE 抢输（并发下已被 claim）→ 409 并如实报当前状态", async () => {
    const h = makeHarness({ raceTo: ExecutionStatus.RUNNING });

    const err = await caught(retry(h, { executorId: TARGET_ID }, user));

    // 不猜、也不把「抢输了」说成「已改派」：重读一行拿到真实状态。
    expect(err.errorCode).toBe("TASK_EXECUTION_RETRY_CONFLICT");
    expect(err.params).toMatchObject({ status: ExecutionStatus.RUNNING });
    expect(h.sql).toHaveLength(1);
    expect(h.taskQueue.add).not.toHaveBeenCalled();
    // 让位必须留痕（ADR-026 决策 3：命中 0 行 warn 让位，不抛 500）
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
  });

  it("广播任务 → 400 TASK_PIN_BROADCAST_EXCLUSIVE（覆写会被 dispatchBroadcast 静默忽略）", async () => {
    const h = makeHarness();
    h.task.executeMode = ExecuteMode.BROADCAST;

    const err = await caught(retry(h, { executorId: TARGET_ID }, user));

    expect(err.errorCode).toBe("TASK_PIN_BROADCAST_EXCLUSIVE");
    expect(h.sql).toHaveLength(0);
    expect(h.taskQueue.add).not.toHaveBeenCalled();
  });

  it("入队失败：状态还原成原值（不留悬挂 PENDING），覆写保留为痕迹，抛 TASK_ENQUEUE_FAILED", async () => {
    const h = makeHarness();
    h.taskQueue.add.mockRejectedValueOnce(new Error("redis down"));

    const err = await caught(retry(h, { executorId: TARGET_ID }, user));

    expect(err.errorCode).toBe("TASK_ENQUEUE_FAILED");
    // 第二条 SQL 是补偿：把刚写成的 pending 还原回读到的 failed。
    expect(h.sql).toHaveLength(2);
    expect(h.sql[1].text).toContain("SET status = $2::execution_status_enum");
    // 补偿也是条件写：只在「仍是我刚写成的 PENDING」时还原（ADR-026）
    expect(h.sql[1].text).toContain(
      "status IS NOT DISTINCT FROM $3::execution_status_enum",
    );
    expect(h.sql[1].params).toEqual([
      EXEC_ID,
      ExecutionStatus.FAILED,
      ExecutionStatus.PENDING,
    ]);
    expect(h.row.status).toBe(ExecutionStatus.FAILED);
    expect(h.task.executorId).toBe(PIN_ID);
  });

  it("入队失败 + 补偿写命中 0 行：warn 让位（不按旧快照盖回别人的新状态）", async () => {
    const h = makeHarness({ restoreMiss: true });
    h.taskQueue.add.mockRejectedValueOnce(new Error("redis down"));

    const err = await caught(retry(h, { executorId: TARGET_ID }, user));

    // 报的是**入队失败**本身（TASK_ENQUEUE_FAILED），不是「条件写冲突」。
    expect(err.errorCode).toBe("TASK_ENQUEUE_FAILED");
    // 补偿发起了（条件写），但命中 0 行 ⇒ 让位 + warn，绝不覆盖别人的新状态。
    expect(h.sql).toHaveLength(2);
    expect(h.logger.warn).toHaveBeenCalled();
    expect(h.task.executorId).toBe(PIN_ID);
  });

  it("入队失败 + 补偿查询抛错：保留原入队错误，告警且执行行仍为 PENDING", async () => {
    const h = makeHarness({ restoreError: new Error("db down") });
    h.taskQueue.add.mockRejectedValueOnce(new Error("redis down"));

    const err = await caught(retry(h, { executorId: TARGET_ID }, user));

    expect(err.errorCode).toBe("TASK_ENQUEUE_FAILED");
    expect(err.params).toEqual({ message: "redis down" });
    expect(h.logger.warn).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /Failed to restore status.*stale PENDING sweep.*db down/,
      ),
    );
    expect(h.taskQueue.add).toHaveBeenCalledTimes(1);
    expect(h.taskQueue.add).toHaveBeenCalledWith(
      "execute",
      { executionId: EXEC_ID },
      expect.any(Object),
    );
    expect(h.sql).toHaveLength(2);
    expect(h.sql[0].text).toContain("UPDATE task_executions");
    expect(h.sql[0].text).toContain("SET status = 'pending'");
    expect(h.sql[1].text).toContain("UPDATE task_executions");
    expect(h.sql[1].text).toContain(
      "status IS NOT DISTINCT FROM $3::execution_status_enum",
    );
    expect(h.sql[1].params).toEqual([
      EXEC_ID,
      ExecutionStatus.FAILED,
      ExecutionStatus.PENDING,
    ]);
    expect(h.row.status).toBe(ExecutionStatus.PENDING);
    expect(h.task.executorId).toBe(PIN_ID);
  });
});

describe("W40-8 覆写形状的纯函数（不依赖 DI）", () => {
  const build = () => ({
    kind: "retry" as const,
    targetExecutorId: TARGET_ID,
    originalExecutorId: PIN_ID,
    operator: { userId: 9, username: "alice" },
    requestedAt: "2026-12-26T00:00:00.000Z",
  });

  it("applyDispatchOverride 只改副本：入参（可能是 TypeORM 托管实体）一个字段都不变", () => {
    const task = { executorId: PIN_ID };
    const patched = applyDispatchOverride(task, build());

    expect(patched).not.toBe(task);
    expect(patched.executorId).toBe(TARGET_ID);
    // 就地改会让下一次 save(task) 把**任务 pin** 改掉——本切片最贵的一类回归。
    expect(task.executorId).toBe(PIN_ID);
  });

  it("parseDispatchOverride 对脏值一律返回 null（派发退回 pin，而不是卡死）", () => {
    expect(parseDispatchOverride(null)).toBeNull();
    expect(parseDispatchOverride({})).toBeNull();
    expect(
      parseDispatchOverride({
        kind: "other",
        targetExecutorId: TARGET_ID,
        requestedAt: "x",
      }),
    ).toBeNull();
    expect(
      parseDispatchOverride({
        kind: "retry",
        targetExecutorId: "not-a-uuid",
        requestedAt: "x",
      }),
    ).toBeNull();
    expect(
      parseDispatchOverride({ kind: "retry", targetExecutorId: TARGET_ID }),
    ).toBeNull();
    expect(parseDispatchOverride("not json")).toBeNull();
    expect(parseDispatchOverride([build()])).toBeNull();
  });

  it("parseDispatchOverride 对合法值逐字段透传（含字符串形态的 jsonb）", () => {
    expect(parseDispatchOverride(build())).toEqual(build());
    expect(parseDispatchOverride(JSON.stringify(build()))).toEqual(build());
  });

  it("派发侧：有覆写 ⇒ 折进副本（入参不变）+ 一条 info 日志，读的就是这一行", async () => {
    // 形参显式声明：否则 jest 推断出的 calls 元组是 []，下标取值会 TS2493。
    const db = {
      query: jest.fn(async (_sql: string, _params?: unknown[]) => [
        { dispatch_override: build() },
      ]),
    };
    const logger = { log: jest.fn(), warn: jest.fn() };
    const task = { executorId: PIN_ID };

    const out = await applyExecutionDispatchOverride(db, task, EXEC_ID, logger);

    expect(out).not.toBe(task);
    expect(out.executorId).toBe(TARGET_ID);
    // 入参（可能是 TypeORM 托管实体）必须原样：就地改会被下一次 save 写进任务表。
    expect(task.executorId).toBe(PIN_ID);
    expect(String(db.query.mock.calls[0][0])).toContain("dispatch_override");
    expect(db.query.mock.calls[0][1]).toEqual([EXEC_ID]);
    expect(logger.log).toHaveBeenCalledTimes(1);
    expect(String(logger.log.mock.calls[0][0])).toContain(TARGET_ID);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("派发侧：无覆写 ⇒ 原样返回同一个对象，且不打任何日志（存量行为零变化）", async () => {
    const db = {
      query: jest.fn(async (_sql: string, _params?: unknown[]) => [
        { dispatch_override: null },
      ]),
    };
    const logger = { log: jest.fn(), warn: jest.fn() };
    const task = { executorId: PIN_ID };

    expect(
      await applyExecutionDispatchOverride(db, task, EXEC_ID, logger),
    ).toBe(task);
    expect(logger.log).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("派发侧：读覆写失败 ⇒ 退回任务 pin 并 warn（旁路信息不许把执行打死）", async () => {
    const db = {
      query: jest.fn(async (_sql: string, _params?: unknown[]) => {
        throw new Error("db down");
      }),
    };
    const logger = { log: jest.fn(), warn: jest.fn() };
    const task = { executorId: PIN_ID };

    expect(
      await applyExecutionDispatchOverride(db, task, EXEC_ID, logger),
    ).toBe(task);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(String(logger.warn.mock.calls[0][0])).toContain("db down");
  });
});
/**
 * A2-B 拦截器级回归（lead 2026-12-26 复核发现）：ownership 端点必须在成功路径上
 * 真的落过 `("task","write")` 证据。
 *
 * ## 这条 bug 的形态（为什么服务层单测抓不到）
 *
 * `TaskService.retryExecution` 起初只调 `assertCanOperate`，它落的是
 * `("task","operate")`（ADR-013：只拒 viewer，不是属主校验）。而
 * `WriteGuardEnforcementInterceptor` 的 `REQUIRED_ASSERTION_KIND` 把 ownership
 * 映射到 **'write'**，查不到就**故意 500**。
 *
 * 于是每一次成功的改派都是：先写库 + 入队（副作用已发生）→ 拦截器判 500 →
 * 客户端看到失败。**假失败 + 真副作用**，最坏的一种。而当时的 spec 直接调
 * service、绕过了拦截器，所以全绿。
 *
 * ## 本块钉住两件事
 *
 * ① 真守卫 + 真拦截器：改派成功，`task:write` 与 `task:operate` 都在作用域内落过；
 * ② 反向控制组：把 `assertCanWriteProjectAware` 替成 no-op（= 修复前的写法）⇒
 *    同一个拦截器立刻 500 `WRITE_GUARD_ASSERTION_MISSING`，而**行已改派、job
 *    已入队**——把「假失败 + 真副作用」这一形态钉成断言。
 *
 * 验收级别：单测 / 内存替身（真拦截器 + 真守卫 + 假仓储）。真实 HTTP 路径仍
 * 需要 e2e；本块证明的是「拦截器的判据与 service 的落证方对齐」。
 */
describe("W40-8 / A2-B：ownership 拦截器在成功路径上必须看到 'write' 证据", () => {
  const ownerUser = { id: 7, username: "alice", role: UserRole.USER };
  const ownershipMeta = { resource: "task", scope: "ownership" as const };

  /** 真拦截器；只把 reflector 与 logger 换成替身（元数据直给，日志不刷屏）。 */
  const makeInterceptor = () => {
    const interceptor = new WriteGuardEnforcementInterceptor({
      getAllAndOverride: () => ownershipMeta,
    } as never);
    (interceptor as unknown as Record<string, unknown>).logger = {
      error: jest.fn(),
      log: jest.fn(),
      warn: jest.fn(),
    };
    return interceptor;
  };

  /** handler / class 的名字只进日志；元数据由上面的 reflector 替身直给。 */
  const makeContext = () => {
    const handler = function retryExecution() {};
    const controller = class TaskController {};
    return {
      getHandler: () => handler,
      getClass: () => controller,
    } as never;
  };

  it("真守卫 + 真拦截器：改派成功，且 ('task','write') 与 ('task','operate') 都落过证", async () => {
    const h = makeHarness({ realGuards: true });
    // 证据必须在作用域**内**读：runOwnershipScope 由拦截器开、随 Observable 结束关闭。
    const observed: string[] = [];
    const next = {
      handle: () =>
        defer(async () => {
          const result = await retry(h, { executorId: TARGET_ID }, ownerUser);
          if (hasOwnershipAssertion("task", "write"))
            observed.push("task:write");
          if (hasOwnershipAssertion("task", "operate"))
            observed.push("task:operate");
          return result;
        }),
    };

    // 拦截器签名是 Observable<unknown>（框架层不知道 handler 返回什么），故在这里收窄。
    const result = (await lastValueFrom(
      makeInterceptor().intercept(makeContext(), next as never),
    )) as TaskExecution;

    expect(result.status).toBe(ExecutionStatus.PENDING);
    expect(observed).toEqual(["task:write", "task:operate"]);
    // 改派成功也**不动** pin（本切片的硬约束，在拦截器路径上再验一次）
    expect(h.task.executorId).toBe(PIN_ID);
    expect(h.taskQueue.add).toHaveBeenCalledTimes(1);
  });

  it("反向控制组：只落 'operate'（修复前的写法）⇒ 拦截器 500，且副作用已经发生", async () => {
    const h = makeHarness({ realGuards: true, skipWriteGuard: true });
    const next = {
      handle: () => defer(() => retry(h, { executorId: TARGET_ID }, ownerUser)),
    };

    const err = await caught(
      lastValueFrom(makeInterceptor().intercept(makeContext(), next as never)),
    );

    expect(err.errorCode).toBe("WRITE_GUARD_ASSERTION_MISSING");
    // 这就是「假失败 + 真副作用」：行已回 PENDING、job 已入队，客户端却拿到 500。
    expect(h.row.status).toBe(ExecutionStatus.PENDING);
    expect(h.taskQueue.add).toHaveBeenCalledTimes(1);
    // 而 pin 仍然没动（副作用里唯一不该发生的那个，确实没发生）
    expect(h.task.executorId).toBe(PIN_ID);
  });
});
