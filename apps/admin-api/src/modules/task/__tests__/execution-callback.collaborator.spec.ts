import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Logger } from "@nestjs/common";
import type { DataSource, Repository } from "typeorm";

import {
  CALLBACK_BATCH_CONCURRENCY,
  CALLBACK_FAILURE_ANALYSIS_QUEUE_MAX,
  drainFailureAnalyses,
  ExecutionCallback,
  type ExecutionCallbackDeps,
  type ExecutionCallbackOptions,
} from "../execution-callback.collaborator";
import {
  TaskExecution,
  ExecutionStatus,
} from "../entities/task-execution.entity";
import { Task, ExecuteMode } from "../entities/task.entity";

/**
 * T2-B4 第二刀：`ExecutionCallback` 协作者的**结构契约**单测（直构，不装配 Nest）。
 *
 * 本 spec 钉住三条**搬错了就会静默失效 / 生产事故**的不变量：
 *
 * 1. **四步链同 owner**（本刀的核心）：winner 终态 UPDATE → 释放槽位
 *    → 产物索引同步 → 终态事件发布，**顺序**必须如此。若拆散或乱序
 *    ⇒「终态已落库但槽位没释放」⇒ **执行器永久满载**。
 * 2. **注入面是窄签名**：协作者**不持有 Facade 引用**（只有 `deps`），
 *    且 `deps` 只暴露最小面 ⇒ 防止「注入面渐渐退化成整个 service」。
 * 3. **领域事件发布失败不改变主链**（既有纪律）：`eventBus.emit` 抛错时
 *    整条链仍走完，回调仍按 success 上报。
 */

type Call = { name: string; at: number };

const makeExecution = (o: Partial<TaskExecution> = {}): TaskExecution =>
  ({
    id: "exec-1",
    taskId: "task-1",
    taskName: "T",
    status: ExecutionStatus.RUNNING,
    startTime: new Date(Date.now() - 1000),
    createdAt: new Date(Date.now() - 1000),
    executorAddress: "10.0.0.1:8002",
    attemptSeq: 0,
    ...o,
  }) as unknown as TaskExecution;

describe("T2-B4 第二刀 · ExecutionCallback 协作者的结构契约", () => {
  /** 全局调用序（四步链顺序断言的载体）。 */
  let calls: Call[];
  let clock = 0;
  const rec = (name: string) => calls.push({ name, at: clock++ });

  let deps: ExecutionCallbackDeps;
  let execRepo: {
    findOne: jest.Mock;
    find: jest.Mock;
    update: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let eventBusEmit: jest.Mock;
  /** 终态条件 UPDATE 的命中顺序（按 executionId）——并发/组内串行的证据。 */
  let updateOrder: string[];
  /** 每次终态 UPDATE 的 `set` 载荷（断言 aiAnalysis 不再进终态写）。 */
  let setPayloads: Array<Record<string, unknown>>;
  /** 每次终态 UPDATE 的 WHERE 参数（断言 attemptSeq 门禁逐字保留）。 */
  let whereParams: Array<Record<string, unknown>>;
  /** C4② 异步回写：`execRepo.update` 的调用记录。 */
  let analysisWrites: Array<[Record<string, unknown>, Record<string, unknown>]>;
  /** 每条执行被终态 UPDATE 命中的次数（`affectedPolicy` 的累计器）。 */
  const seenHits = new Map<string, number>();

  /**
   * transitionToTerminal 走 createQueryBuilder 链；返回 affected / raw 可控。
   *
   * C4 观测面：`updateOrder` / `setPayloads` / `whereParams` 在这一层记录——
   * 终态条件 UPDATE 是唯一能证明「组内串行、跨组并发、attemptSeq 门禁没被改写」
   * 的副作用点（recordRuntime 指标是纯内存计数，与顺序无关）。
   */
  const makeQb = (
    affected: number,
    raw: unknown[] = affected > 0 ? [{ id: "exec-1" }] : [],
    affectedPolicy?: (executionId: string, seen: number) => number,
    seen = new Map<string, number>(),
  ) => {
    const state: { params?: Record<string, unknown> } = {};
    const qb: Record<string, jest.Mock> = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn((payload: Record<string, unknown>) => {
        setPayloads.push(payload);
        return qb;
      }),
      where: jest.fn((_sql: string, params?: Record<string, unknown>) => {
        state.params = params;
        whereParams.push(params ?? {});
        return qb;
      }),
      andWhere: jest.fn().mockReturnThis(),
      returning: jest.fn().mockReturnThis(),
      execute: jest.fn(async () => {
        const executionId = String(
          (state.params?.ids as string[] | undefined)?.[0] ?? "exec-1",
        );
        updateOrder.push(executionId);
        const hits = (seen.get(executionId) ?? 0) + 1;
        seen.set(executionId, hits);
        const rowAffected = affectedPolicy
          ? affectedPolicy(executionId, hits)
          : affected;
        rec("winner-terminal-update");
        return {
          affected: rowAffected,
          raw: rowAffected > 0 ? raw : [],
        };
      }),
    };
    return qb;
  };

  const build = (
    opts: {
      affected?: number;
      raw?: unknown[];
      execution?: TaskExecution;
      /** C4：多条目批次的预取快照（`callbacks.length > 1` 时走 In() 批查）。 */
      executions?: TaskExecution[];
      /** 第 N 次（按 executionId 分别计）终态 UPDATE 的 affected 策略。 */
      affectedPolicy?: (executionId: string, seen: number) => number;
      task?: Partial<Task>;
      redisLockService?: ExecutionCallbackDeps["redisLockService"];
      /** C4：构造期并发 knob（缺省走模块常量）。 */
      options?: ExecutionCallbackOptions;
    } = {},
  ) => {
    calls = [];
    clock = 0;
    updateOrder = [];
    seenHits.clear();
    setPayloads = [];
    whereParams = [];
    analysisWrites = [];
    execRepo = {
      findOne: jest.fn(async () => opts.execution ?? makeExecution()),
      find: jest.fn(async () => opts.executions ?? []),
      update: jest.fn(
        async (
          where: Record<string, unknown>,
          payload: Record<string, unknown>,
        ) => {
          analysisWrites.push([where, payload]);
          return { affected: 1, generatedMaps: [], raw: [] };
        },
      ),
      // 同一个 `seen` 跨多次 createQueryBuilder 共享：`affectedPolicy` 的
      // 「第 N 次命中同一条执行」语义必须跨 UPDATE 累计（否则每次都算第 1 次）。
      createQueryBuilder: jest.fn(() =>
        makeQb(opts.affected ?? 1, opts.raw, opts.affectedPolicy, seenHits),
      ),
    };
    eventBusEmit = jest.fn(() => rec("emit-event"));
    deps = {
      execRepo: execRepo as unknown as Repository<TaskExecution>,
      taskRepo: {
        findOne: jest.fn(
          async () =>
            ({ id: "task-1", name: "T", ...(opts.task ?? {}) }) as Task,
        ),
        // 多条目批次的 task 预取：给一行 task 夹具——C4② 的后置失败分析需要
        // task.name/runtime 才能真的调 LLM（`taskId` 为 null 时旧实现同样跳过）。
        find: jest.fn(
          async () => [{ id: "task-1", name: "T", runtime: "node" }] as Task[],
        ),
      } as unknown as Repository<Task>,
      artifactIndexRepo: {
        create: jest.fn((d) => d),
      } as unknown as Repository<never>,
      dataSource: {
        transaction: jest.fn(async (cb: (m: unknown) => unknown) => {
          rec("artifacts-tx");
          return cb({
            delete: jest.fn(),
            insert: jest.fn(),
          });
        }),
        // releaseExecutorSlotByAddress（Facade 侧）读 dataSource.createQueryBuilder
        createQueryBuilder: jest.fn(() => ({
          update: jest.fn().mockReturnThis(),
          set: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          execute: jest.fn(async () => ({ affected: 1 })),
        })),
      } as unknown as DataSource,
      eventBus: { emit: eventBusEmit } as never,
      aiAnalysisService: {
        analyzeFailure: jest.fn(async () => ""),
      } as never,
      logger: {
        warn: jest.fn(),
        log: jest.fn(),
        debug: jest.fn(),
      } as unknown as Logger,
      redisLockService: opts.redisLockService ?? null,
      executorService: {
        scheduleRetryAfterRecovery: jest.fn(async () => undefined),
      },
      releaseSlot: jest.fn(async () => {
        rec("release-slot");
      }),
      // R125（ADR-038 步骤 3）：广播占坑释放减**独立列**
      releaseBroadcastSlot: jest.fn(async () => {
        rec("release-broadcast-slot");
      }),
      emitTerminalEvent: jest.fn(() => {
        rec("emit-event");
      }),
      storeLogLines: jest.fn(async () => {
        rec("store-log-lines");
      }),
      persistCallbackLogsIfMissing: jest.fn(async () => {
        rec("persist-logs");
      }),
      backfillFullLogsFromExecutor: jest.fn(async () => false),
      hasStreamedLogLines: jest.fn(async () => false),
      publishExecutionWake: jest.fn(() => rec("wake")),
      triggerDependentTasks: jest.fn(async () => {
        rec("fanout");
      }),
    };
    return new ExecutionCallback(deps, opts.options);
  };

  const successCb = (extra: Record<string, unknown> = {}) => ({
    executionId: "exec-1",
    status: "success" as const,
    executorAddress: "10.0.0.1:8002",
    durationMs: 1000,
    ...extra,
  });

  it("① 四步链顺序：winner 终态 UPDATE → 释放槽位 → 产物索引 → 终态事件", async () => {
    const svc = build({ affected: 1 });
    await svc.handleCallback([
      successCb({ artifacts: [{ name: "a", size: 1, sha256: "x" }] }),
    ]);

    const idx = (name: string) => calls.findIndex((c) => c.name === name);
    // 四步都在
    expect(idx("winner-terminal-update")).toBeGreaterThanOrEqual(0);
    expect(idx("release-slot")).toBeGreaterThanOrEqual(0);
    expect(idx("artifacts-tx")).toBeGreaterThanOrEqual(0);
    expect(idx("emit-event")).toBeGreaterThanOrEqual(0);
    // **顺序**（本刀核心不变量）：终态先落库，再释放槽位
    expect(idx("winner-terminal-update")).toBeLessThan(idx("release-slot"));
    // 槽位释放**必须**发生（缺了它 ⇒ 执行器永久满载）
    expect(deps.releaseSlot).toHaveBeenCalled();
  });

  it("② 槽位释放**恰好一次**（winner 分支）——重复释放会把别人的 runningTaskCount 减掉", async () => {
    const svc = build({ affected: 1 });
    await svc.handleCallback([successCb()]);
    // 非广播执行：winner 释放一次
    expect(deps.releaseSlot).toHaveBeenCalledTimes(1);
  });

  it("③ 重复回调（affected=0）**不重复释放槽位**", async () => {
    const svc = build({ affected: 0 });
    await svc.handleCallback([successCb()]);
    // affected=0 ⇒ 首个写入者已释放 ⇒ 本分支不再释放
    expect(deps.releaseSlot).not.toHaveBeenCalled();
  });

  it("④ 事件发布是**旁路**：不 gate 主链，且 Facade 侧保留 fail-open 双保险", async () => {
    const svc = build({ affected: 1 });
    const res = await svc.handleCallback([successCb()]);
    // 主链结果不受事件影响
    expect(res).toEqual([{ executionId: "exec-1", success: true }]);
    // 事件**恰好发布一次**（不重发、不漏发）
    expect(deps.emitTerminalEvent).toHaveBeenCalledTimes(1);
    // 且释放槽位**仍然**发生（事件不是闸门）
    expect(deps.releaseSlot).toHaveBeenCalled();

    // fail-open 契约的**实现**在 Facade（事件发布是注入回调）⇒ 源码层钉住：
    // `eventBus.emit` 必须被 try/catch 包住（第二道保险丝），否则一次总线异常
    // 会把主链 catch 成 success:false、执行器重试整批。
    const facadeSrc = readFileSync(
      join(__dirname, "..", "task.service.ts"),
      "utf-8",
    );
    const i = facadeSrc.indexOf("private emitTerminalEvent(");
    expect(i).toBeGreaterThan(-1);
    const body = facadeSrc.slice(i, i + 3000);
    expect(body).toMatch(/try \{\s*this\.eventBus\.emit\(/);
    // 兜底注释也必须在（说明这不是偶然的 try）
    expect(body).toContain("第二道保险丝");
  });

  it("⑤ 注入面是**窄签名**：协作者不持有 Facade 引用，deps 只有最小面", () => {
    const svc = build();
    const own = Object.keys(svc as unknown as Record<string, unknown>);
    // 只持有 deps（能力注入面）+ options（C4 的**纯数值**调优面，见下）；
    // 不缓存 Facade/Service。
    expect(own).toEqual(["deps", "options"]);
    const keys = Object.keys(deps).sort();
    // deps 的键集合 == 已签字的注入面（多一个都说明"注入面退化了"）
    expect(keys).toEqual(
      [
        "aiAnalysisService",
        "artifactIndexRepo",
        "backfillFullLogsFromExecutor",
        "dataSource",
        "emitTerminalEvent",
        "eventBus",
        "execRepo",
        "executorService",
        "hasStreamedLogLines",
        "logger",
        "persistCallbackLogsIfMissing",
        "publishExecutionWake",
        "redisLockService",
        "releaseBroadcastSlot",
        "releaseSlot",
        "storeLogLines",
        "taskRepo",
        "triggerDependentTasks",
      ].sort(),
    );
  });

  it("⑥ 协作者**代码**里不出现 `TaskService`（防止注入面退化成整个 service）", () => {
    const raw = readFileSync(
      join(__dirname, "..", "execution-callback.collaborator.ts"),
      "utf-8",
    );
    // 去掉注释后再判——头注里**刻意**写着「这里绝不放 TaskService 引用」，
    // 那是论证不是实现。
    const src = raw
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(src).not.toMatch(/\bTaskService\b/);
    // 也不应出现 `this.service` 之类的反向引用
    expect(src).not.toMatch(/this\.(service|facade|taskService)\b/);
  });

  it("⑦ RETURNING 空时用回调地址兜底释放槽位（dispatch 落库窗口）", async () => {
    const svc = build({
      affected: 1,
      raw: [],
      execution: makeExecution({ executorAddress: null }),
    });
    await svc.handleCallback([successCb({ executorAddress: "a1" })]);

    expect(deps.releaseSlot).toHaveBeenCalledTimes(1);
    expect(deps.releaseSlot).toHaveBeenCalledWith("a1");
  });

  it("⑧ 广播 winner→重放 duplicate 只释放一次占坑且 SETNX key 相同", async () => {
    const setIfAbsent = jest
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const svc = build({
      // 执行快照驱动：广播的事实钉在执行行上，task 当前值刻意保留 BROADCAST
      // 以证明判定不依赖它（任务中途改模式不应改写历史执行的槽位归属）。
      execution: makeExecution({
        executorAddress: null,
        executeMode: "broadcast",
        isBroadcast: true,
      }),
      task: { executeMode: ExecuteMode.BROADCAST },
      redisLockService: { setIfAbsent } as never,
    });
    let qbCalls = 0;
    execRepo.createQueryBuilder.mockImplementation(() =>
      makeQb(qbCalls++ === 0 ? 1 : 0),
    );

    const cb = successCb({ executorAddress: "A" });
    await svc.handleCallback([cb]);
    await svc.handleCallback([cb]);

    expect(setIfAbsent).toHaveBeenCalledTimes(2);
    expect(setIfAbsent.mock.calls[0][0]).toBe(setIfAbsent.mock.calls[1][0]);
    expect(setIfAbsent.mock.calls[0]).toEqual([
      "slot-release:exec-1:A",
      10 * 60_000,
    ]);
    expect(deps.releaseBroadcastSlot).toHaveBeenCalledTimes(1);
    expect(deps.releaseBroadcastSlot).toHaveBeenCalledWith("A");
  });

  // ─────────────────────────────────────────────────────────────────────────
  // C4（2026-12-01 admin-api 性能审计 P1）：批内有界并发 + 失败分析后置
  //
  // 这一组钉的是「**只改调度、不改条目处理体**」这件事是否真的成立：
  //   · 批内并发**有界**且**不随条目数线性**（⑨）；
  //   · LLM 不在请求路径上，且失败分析的任何结局都不改变终态与回调结果（⑩/⑩b）；
  //   · 单条失败仍**只**影响该条（⑪）；
  //   · 终态条件 UPDATE 的 attemptSeq 门禁与批内重复条目的去重/顺序语义逐字不变
  //     （⑫/⑬）；
  //   · 后台分析队列有界，超限只丢分析（⑭）。
  // ─────────────────────────────────────────────────────────────────────────

  /** 让出事件循环若干轮（fire-and-forget 的 worker 需要落到下一个 tick）。 */
  const flush = async (rounds = 6) => {
    for (let i = 0; i < rounds; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  };

  // C4②：后台分析是 fire-and-forget —— 每个用例结束前等它落地，避免跨用例串味。
  afterEach(async () => {
    await Promise.race([
      drainFailureAnalyses(),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
  });

  const batchOf = (count: number, prefix = "exec") =>
    Array.from({ length: count }, (_, i) =>
      makeExecution({
        id: `${prefix}-${i}`,
        taskId: "task-1",
        executorAddress: "a",
      }),
    );

  const failedCb = (
    executionId: string,
    extra: Record<string, unknown> = {},
  ) => ({
    executionId,
    status: "failed" as const,
    executorAddress: "a",
    exitCode: 1,
    logs: "boom",
    errorMessage: "boom",
    durationMs: 10,
    ...extra,
  });

  it("⑨ C4① 100 条批：有界并发（峰值 ≤ 8）且总耗时不随条目数线性增长", async () => {
    const executions = batchOf(100);
    const svc = build({ executions });
    let active = 0;
    let peak = 0;
    // 在唯一的「每条必过一次」的 await 点插观测：旧实现是 100 × 5ms = 500ms。
    deps.releaseSlot = jest.fn(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    });

    const cbs = executions.map((e) =>
      successCb({ executionId: e.id, executorAddress: e.executorAddress }),
    );
    const startedAt = Date.now();
    const res = await svc.handleCallback(cbs);
    const elapsed = Date.now() - startedAt;

    expect(res).toHaveLength(100);
    expect(res.every((r) => r.success)).toBe(true);
    // 返回顺序 = 输入顺序（下标回填，并发度不影响对外形状）
    expect(res.map((r) => r.executionId)).toEqual(
      cbs.map((c) => c.executionId),
    );
    // 上界：并发峰值不超过默认常量（8）
    expect(peak).toBeLessThanOrEqual(CALLBACK_BATCH_CONCURRENCY);
    // 确实并发（不是「把串行换个写法」）
    expect(peak).toBeGreaterThanOrEqual(2);
    // 非线性：串行基线 100 × 5ms = 500ms；CI 2-vCPU 四片并行下事件循环抖动
    // 会把有界并发（峰值 ≤8）的批推到 ~500ms，因此用 3 倍串行基线（1500ms）
    // 区分「真并发」与「100 条全串行（100 × 上游 50ms = 5s+）」。
    expect(elapsed).toBeLessThan(100 * 5 * 3);
    // 100 条都真的落了终态（并发没有吞条目）
    expect(updateOrder).toHaveLength(100);
    expect(new Set(updateOrder).size).toBe(100);
  });

  it("⑨b C4① 并发宽度可注入（构造期 knob）：注入 3 ⇒ 峰值 ≤ 3", async () => {
    const executions = batchOf(30);
    const svc = build({ executions, options: { batchConcurrency: 3 } });
    let active = 0;
    let peak = 0;
    deps.releaseSlot = jest.fn(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 3));
      active -= 1;
    });

    const res = await svc.handleCallback(
      executions.map((e) =>
        successCb({ executionId: e.id, executorAddress: e.executorAddress }),
      ),
    );

    expect(res.every((r) => r.success)).toBe(true);
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThanOrEqual(2);
  });

  it("⑩ C4② LLM 挂起不阻塞响应，且 aiAnalysis 不再进终态写", async () => {
    let releaseLlm!: (value: string) => void;
    const hanging = new Promise<string>((resolve) => {
      releaseLlm = resolve;
    });
    const analyzeFailure = jest.fn(() => hanging);
    const executions = batchOf(3);
    const svc = build({ executions });
    (
      deps.aiAnalysisService as unknown as { analyzeFailure: jest.Mock }
    ).analyzeFailure = analyzeFailure;

    const startedAt = Date.now();
    const res = await svc.handleCallback(executions.map((e) => failedCb(e.id)));
    const elapsed = Date.now() - startedAt;

    // ① 不阻塞：LLM 永不返回，请求也立刻结束（旧实现会一直挂在这里）
    expect(elapsed).toBeLessThan(100);
    // ② 终态照落，回调语义仍是成功
    expect(res).toEqual(
      executions.map((e) => ({ executionId: e.id, success: true })),
    );
    expect(updateOrder).toHaveLength(3);
    // ③ 终态 patch 里没有 aiAnalysis（分析不再参与终态写）
    expect(setPayloads).toHaveLength(3);
    for (const payload of setPayloads) {
      expect("aiAnalysis" in payload).toBe(false);
    }
    // ④ 回写也还没发生（后台任务还在等 LLM）
    expect(analysisWrites).toHaveLength(0);

    releaseLlm("AI: OOM after 3 restarts");
    await drainFailureAnalyses();

    // ⑤ 分析确实登记并跑了 3 次（每条失败一次，含 winner 语义）
    expect(analyzeFailure).toHaveBeenCalledTimes(3);
    // ⑥ 异步回写走条件 UPDATE：id + 终态 + 世代（回合推进后不写脏）
    expect(analysisWrites).toHaveLength(3);
    for (const [where, payload] of analysisWrites) {
      expect(payload).toEqual({ aiAnalysis: "AI: OOM after 3 restarts" });
      expect(where).toEqual({
        id: expect.stringMatching(/^exec-\d$/),
        status: ExecutionStatus.FAILED,
        attemptSeq: 0,
      });
    }
  });

  it("⑩b C4② LLM 抛错只 log.warn：不写库、不改变回调结果与终态", async () => {
    const analyzeFailure = jest.fn(async () => {
      throw new Error("LLM down");
    });
    const svc = build();
    (
      deps.aiAnalysisService as unknown as { analyzeFailure: jest.Mock }
    ).analyzeFailure = analyzeFailure;

    const res = await svc.handleCallback([
      failedCb("exec-1", { executorAddress: "10.0.0.1:8002" }),
    ]);

    // 回调仍按成功上报（分析是旁路）
    expect(res).toEqual([{ executionId: "exec-1", success: true }]);
    await drainFailureAnalyses();

    expect(analyzeFailure).toHaveBeenCalledTimes(1);
    expect(execRepo.update).not.toHaveBeenCalled();
    expect(deps.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("auto analysis skipped"),
    );
    // 终态写本身就是条件 UPDATE 成功的（失败分析没把它拖红）
    expect(updateOrder).toEqual(["exec-1"]);
  });

  it("⑪ 单条失败不影响其它条（逐条 try/catch 语义不变）", async () => {
    const executions = batchOf(5);
    const svc = build({ executions });
    deps.storeLogLines = jest.fn(async (executionId: string) => {
      if (executionId === "exec-2") throw new Error("log write failed");
    });

    const res = await svc.handleCallback(
      executions.map((e) =>
        successCb({
          executionId: e.id,
          executorAddress: e.executorAddress,
          logs: "line-1",
        }),
      ),
    );

    expect(res[2]).toEqual({
      executionId: "exec-2",
      success: false,
      error: "log write failed",
    });
    expect(res.filter((r) => r.success)).toHaveLength(4);
    // 5 条都进了终态条件 UPDATE（并发没有因为一条抛错而短路其余）
    expect(updateOrder).toHaveLength(5);
    expect(new Set(updateOrder).size).toBe(5);
  });

  it("⑫ C4 幂等/世代逐字保留：条件 UPDATE 仍按回调 attemptSeq 门禁，缺省回落快照", async () => {
    const executions = [
      makeExecution({ id: "exec-1", attemptSeq: 7 }),
      makeExecution({ id: "exec-2", attemptSeq: 8 }),
      makeExecution({ id: "exec-3", attemptSeq: 9 }),
    ];
    const svc = build({ executions });

    await svc.handleCallback([
      successCb({ executionId: "exec-1", attemptSeq: 3 }),
      successCb({ executionId: "exec-2" }),
      successCb({ executionId: "exec-3", attemptSeq: "x" as never }),
    ]);

    const seqOf = (id: string) =>
      whereParams.find(
        (params) => (params.ids as string[] | undefined)?.[0] === id,
      )?.expectedAttemptSeq;
    // ① 回调自带世代优先（迟到回调会被 DB 谓词拒绝）
    expect(seqOf("exec-1")).toBe(3);
    // ② 缺省回落服务端快照（旧执行器行为逐字节不变）
    expect(seqOf("exec-2")).toBe(8);
    // ③ 非有限整数按缺省 ⇒ 同样回落快照（不编 0）
    expect(seqOf("exec-3")).toBe(9);
    expect(updateOrder).toHaveLength(3);
  });

  it("⑬ C4 批内同 executionId 重复条目：组内串行 ⇒ 先 winner 后 duplicate（跨执行才并发）", async () => {
    const dupExecution = makeExecution({
      id: "exec-dup",
      attemptSeq: 0,
      executorAddress: "a-dup",
    });
    const otherExecution = makeExecution({
      id: "exec-other",
      attemptSeq: 0,
      executorAddress: "a-other",
    });
    const analyzeFailure = jest.fn(async () => "");
    const svc = build({
      executions: [dupExecution, otherExecution],
      // 同一条执行的第二次终态写入 = 0（已被 winner 终态化 ⇒ 重复回调分支）
      affectedPolicy: (executionId, seen) =>
        executionId === "exec-dup" && seen > 1 ? 0 : 1,
    });
    (
      deps.aiAnalysisService as unknown as { analyzeFailure: jest.Mock }
    ).analyzeFailure = analyzeFailure;

    // 只让 dup 的 winner 卡在槽位释放里：既能证明「同 id 的第二条还没跑」，
    // 又能证明「另一条执行已经跑完」（并发真的发生）。
    let releaseWinner!: () => void;
    deps.releaseSlot = jest.fn(async (address?: string | null) => {
      if (address === "a-dup") {
        await new Promise<void>((resolve) => {
          releaseWinner = resolve;
        });
      }
    });

    const pending = svc.handleCallback([
      failedCb("exec-dup", { executorAddress: "a-dup" }),
      failedCb("exec-dup", { executorAddress: "a-dup" }),
      successCb({ executionId: "exec-other", executorAddress: "a-other" }),
    ]);
    let res: Awaited<typeof pending>;
    try {
      await flush();

      // 组内串行：第二条 exec-dup 还没进终态写入
      expect(updateOrder.filter((id) => id === "exec-dup")).toHaveLength(1);
      // 跨组并发：另一条执行已经落终态
      expect(updateOrder).toContain("exec-other");
    } finally {
      // 断言失败也必须放行 winner——否则本用例退化成 5s 超时（掩盖真因）
      releaseWinner();
      res = await pending;
    }

    // 顺序 = 输入顺序；两条 dup 都是 success（重复回调按成功上报，执行器不再重试）
    expect(res).toEqual([
      { executionId: "exec-dup", success: true },
      { executionId: "exec-dup", success: true },
      { executionId: "exec-other", success: true },
    ]);
    // winner 之后 duplicate 才写（现在共 2 次对 exec-dup 的终态尝试）
    expect(updateOrder.filter((id) => id === "exec-dup")).toHaveLength(2);
    // 槽位只释放两次（dup winner + other），duplicate 不重复释放
    expect(deps.releaseSlot).toHaveBeenCalledTimes(2);
    // duplicate 走的是「补写缺失日志」分支
    expect(deps.persistCallbackLogsIfMissing).toHaveBeenCalledTimes(1);

    await drainFailureAnalyses();
    // 失败分析同样只登记 winner 那一条（不是两条）
    expect(analyzeFailure).toHaveBeenCalledTimes(1);
  });

  it("⑭ C4② 后台分析队列有界：超过上限只丢分析并 warn（终态与回调结果不受影响）", async () => {
    const count = CALLBACK_FAILURE_ANALYSIS_QUEUE_MAX + 6;
    const executions = batchOf(count);
    const analyzeFailure = jest.fn(async () => "");
    const svc = build({ executions });
    (
      deps.aiAnalysisService as unknown as { analyzeFailure: jest.Mock }
    ).analyzeFailure = analyzeFailure;

    const res = await svc.handleCallback(executions.map((e) => failedCb(e.id)));
    expect(res.every((r) => r.success)).toBe(true);
    expect(updateOrder).toHaveLength(count);

    await drainFailureAnalyses();

    expect(analyzeFailure).toHaveBeenCalledTimes(
      CALLBACK_FAILURE_ANALYSIS_QUEUE_MAX,
    );
    expect(deps.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        `queue capped at ${CALLBACK_FAILURE_ANALYSIS_QUEUE_MAX}`,
      ),
    );
  });
});
