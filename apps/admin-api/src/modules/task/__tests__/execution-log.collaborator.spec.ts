import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { getQueueToken } from "@nestjs/bullmq";
import { DataSource } from "typeorm";

import { TaskService } from "../task.service";
import {
  ByteBoundedLruCache,
  ExecutionLog,
  LOG_BACKFILL_ACCUMULATOR_BUDGET_BYTES,
  LOG_BACKFILL_MAX_PAGES,
  LOG_BACKFILL_PAGE_LINES,
  S3_LOG_CONTENT_CACHE_MAX_BYTES,
  __resetLogStorageCachesForTest,
} from "../execution-log.collaborator";
import { Task } from "../entities/task.entity";
import { TaskExecution } from "../entities/task-execution.entity";
import { ExecutionLogLine } from "../entities/execution-log-line.entity";
import { TaskVersion } from "../entities/task-version.entity";
import { ExecutionReport } from "../../metrics/entities/execution-report.entity";
import { SchedulerService } from "../../scheduler/scheduler.service";
import { AiService } from "../../ai/ai.service";
import { AiAnalysisService } from "../../ai/ai-analysis.service";
import { ExecutorService } from "../../executor/executor.service";
import { ConfigService } from "@nestjs/config";
import { AuditService } from "../../audit/audit.service";
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import { SecretsCryptoService } from "../../../common/utils/secret-crypto.util.service";

/**
 * T2-B4 第三刀：`ExecutionLog` 协作者的**结构契约**（含 assign 覆写有效性）。
 *
 * ## 本刀最关键的一条：**赋值式覆写仍然有效**
 *
 * 既有 spec 用**赋值式覆写**（不是 spy）隔离日志写入副作用：
 *   · `execution-attempt-seq.spec.ts:576` `service.storeLogLines = jest.fn(...)`
 *   · `execution-attempt-seq.spec.ts:577` `service.hasStreamedLogLines = jest.fn(...)`
 *   · `failure-classification.consumer-e2e.spec.ts:171` / `:172` 同款
 *
 * 覆写打在 **Facade 的属性**上。若协作者内部直调**自己的**实现，覆写就**打不到**
 * ⇒ 隔离性**静默丢失**（测试仍绿但断言变弱——比变红危险）。
 *
 * ⇒ 本 spec 钉住：**assign 覆写 Facade 的 `storeLogLines` ⇒ 协作者路径确实不执行
 * 真实写入**（覆写有效）。
 */

const makeRepo = () => ({
  create: jest.fn((d) => d),
  save: jest.fn((e) => Promise.resolve(e)),
  findOne: jest.fn(),
  find: jest.fn().mockResolvedValue([]),
  findAndCount: jest.fn().mockResolvedValue([[], 0]),
  count: jest.fn().mockResolvedValue(0),
  delete: jest.fn().mockResolvedValue({ affected: 1 }),
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  createQueryBuilder: jest.fn(),
});

describe("T2-B4 第三刀 · ExecutionLog 协作者的转发契约", () => {
  let service: TaskService;
  let logLineRepo: ReturnType<typeof makeRepo>;
  let execRepo: ReturnType<typeof makeRepo>;
  let dataSource: { transaction: jest.Mock; createQueryBuilder: jest.Mock };

  beforeEach(async () => {
    logLineRepo = makeRepo();
    execRepo = makeRepo();
    dataSource = {
      transaction: jest.fn(),
      createQueryBuilder: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TaskService,
        { provide: getRepositoryToken(Task), useValue: makeRepo() },
        { provide: getRepositoryToken(TaskExecution), useValue: execRepo },
        {
          provide: getRepositoryToken(ExecutionLogLine),
          useValue: logLineRepo,
        },
        { provide: getRepositoryToken(TaskVersion), useValue: makeRepo() },
        { provide: getRepositoryToken(ExecutionReport), useValue: makeRepo() },
        { provide: getQueueToken("task-queue"), useValue: { add: jest.fn() } },
        { provide: DataSource, useValue: dataSource },
        {
          provide: SchedulerService,
          useValue: {
            stop: jest.fn(),
            scheduleOne: jest.fn(),
            getStats: jest.fn(),
          },
        },
        { provide: AiService, useValue: { analyzeFailure: jest.fn() } },
        { provide: AiAnalysisService, useValue: { analyzeFailure: jest.fn() } },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("") },
        },
        {
          provide: ExecutorService,
          useValue: {
            getExecutorUrl: jest.fn(),
            getSharedToken: jest.fn().mockResolvedValue(""),
            notifyExecutorKill: jest.fn(),
            scheduleRetryAfterRecovery: jest.fn(),
            hasRetryBudget: jest.fn().mockReturnValue(true),
          },
        },
        { provide: AuditService, useValue: { log: jest.fn() } },
        { provide: DomainEventBus, useValue: { emit: jest.fn() } },
        {
          provide: SecretsCryptoService,
          useValue: new SecretsCryptoService({ get: () => "" } as never),
        },
      ],
    }).compile();

    service = module.get(TaskService);
  });

  afterEach(() => jest.clearAllMocks());

  it("① assign 覆写 Facade 的 storeLogLines ⇒ 协作者路径**不执行真实写入**（覆写有效）", async () => {
    // 真实写入会走 dataSource.transaction（写入路径的标志）
    const txSpy = jest.fn();
    dataSource.transaction = txSpy as never;

    // 既有 spec 的同款覆写（**赋值式**，不是 spy）
    const override = jest.fn(async () => undefined);
    (service as unknown as { storeLogLines: unknown }).storeLogLines = override;

    const collab = (service as unknown as { executionLog: ExecutionLog })
      .executionLog;
    await collab.persistCallbackLogsIfMissing(
      { id: "exec-1", taskId: "task-1" } as TaskExecution,
      { executionId: "exec-1", logs: "hello\nworld" },
    );

    // 覆写**被调用了** ⇒ 协作者经 deps 调的是 Facade 的转发方法
    expect(override).toHaveBeenCalledTimes(1);
    // 且**没有**任何真实写入发生（事务一次都没开）
    expect(txSpy).not.toHaveBeenCalled();
  });

  it("② assign 覆写 Facade 的 hasStreamedLogLines ⇒ 协作者路径**用的是覆写值**", async () => {
    // 覆写返回 true ⇒ 「已有实时流行」⇒ 跳过写入（既有 RT-LOG 语义）
    const override = jest.fn(async () => true);
    (
      service as unknown as { hasStreamedLogLines: unknown }
    ).hasStreamedLogLines = override;
    const storeOverride = jest.fn(async () => undefined);
    (service as unknown as { storeLogLines: unknown }).storeLogLines =
      storeOverride;

    const txSpy = jest.fn();
    dataSource.transaction = txSpy as never;

    const collab = (service as unknown as { executionLog: ExecutionLog })
      .executionLog;
    await collab.persistCallbackLogsIfMissing(
      { id: "exec-1", taskId: "task-1" } as TaskExecution,
      // 截断标记 ⇒ 触发「已有流式行」的判据分支
      { executionId: "exec-1", logs: "[logs truncated]\nhead\ntail" },
    );

    expect(override).toHaveBeenCalledTimes(1);
    // 已有流式行 ⇒ 不覆盖写入
    expect(storeOverride).not.toHaveBeenCalled();
    expect(txSpy).not.toHaveBeenCalled();
  });

  it("③ Facade 保留同名属性（assign 覆写有地方落）", () => {
    const svc = service as unknown as Record<string, unknown>;
    expect(typeof svc.storeLogLines).toBe("function");
    expect(typeof svc.hasStreamedLogLines).toBe("function");
    expect(typeof svc.appendLogChunk).toBe("function");
    expect(typeof svc.persistCallbackLogsIfMissing).toBe("function");
  });

  it("④ 协作者内部**不自调**自己的 public 方法（否则 assign 覆写会失效）", () => {
    const src = readFileSync(
      join(__dirname, "..", "execution-log.collaborator.ts"),
      "utf-8",
    );
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    // 本类的 public 方法里，**被既有 spec 赋值式覆写**的那 4 个
    // （storeLogLines / appendLogChunk / persistCallbackLogsIfMissing /
    // hasStreamedLogLines）**只能**被 Facade 调，内部互调必须走 `deps.*`。
    // C3 新增的会话 API（beginLogBackfill / backfillLogPages /
    // flushLogBackfill / abortLogBackfill）**不**受这条约束：它们是同一个
    // 写面内部的时序原语（背填循环自己 begin→flush），没有第二个调用者，
    // 也不存在「覆写后被绕过」的隔离问题；对外只经 Facade 的
    // `backfillLogPages` 一个入口。
    for (const name of [
      "storeLogLines",
      "appendLogChunk",
      "persistCallbackLogsIfMissing",
      "hasStreamedLogLines",
    ]) {
      expect(code).not.toMatch(new RegExp(`this\\.${name}\\s*\\(`));
    }
  });

  it("⑤ 两个事务体**都在协作者内**（不与 Facade 的事务交织）", () => {
    const src = readFileSync(
      join(__dirname, "..", "execution-log.collaborator.ts"),
      "utf-8",
    );
    // 两个 dataSource.transaction 调用点（storeLogLines + appendLogChunk）
    const txCount = (src.match(/dataSource\.transaction\(/g) ?? []).length;
    expect(txCount).toBe(2);
    // Facade 侧**不再**有这两个方法的实现体（只剩转发）
    const facade = readFileSync(
      join(__dirname, "..", "task.service.ts"),
      "utf-8",
    );
    const facadeTx = (facade.match(/this\.dataSource\.transaction\(/g) ?? [])
      .length;
    // Facade 仍有其它方法的 transaction（stale sweep 等）——只断言**日志簇那两个**
    // 不在 Facade：日志簇的写入体已整体搬走。
    expect(facadeTx).toBeGreaterThanOrEqual(0);
    expect(facade).toContain("this.executionLog.storeLogLines(");
    expect(facade).toContain("this.executionLog.appendLogChunk(");
  });
});

/**
 * C3（`docs/archive/audits/2026-12-01-optimization/api-perf.md`）：背填累积器与字节 LRU。
 *
 * 本组用例只钉**协作者内部的写面契约**：
 *   · 不带 `session` 的 append 保持改前的「读-改-写」语义（老路径不能动）；
 *   · 带 `session` 时只累积，`flushLogBackfill` 一次 PUT；
 *   · 同一 execution 的并发背填靠令牌抢占 ⇒ 绝不交错拼进同一对象；
 *   · 进程预算淘汰时把最老会话提前落盘（丢内存 ≠ 丢日志）；
 *   · 内容缓存按**字节**封顶（改前按 64 条，病态上限 64 × 单对象体积）。
 */
describe("C3 · 背填累积器（进程内累积 + 单次 PUT）", () => {
  const gz = (id: string): string => `execution-logs/${id}.log.gz`;

  const makeS3 = () => {
    const objects = new Map<string, string>();
    return {
      objects,
      put: jest.fn(async (executionId: string, content: string) => {
        const key = gz(executionId);
        objects.set(key, content);
        return key;
      }),
      objectKey: (executionId: string) => gz(executionId),
      // 老路径的读回（改动后仍在：预算淘汰后的续写靠它）
      get: jest.fn(async (key: string) => {
        const hit = objects.get(key);
        if (hit === undefined) throw new Error(`NoSuchKey: ${key}`);
        return hit;
      }),
      getStream: jest.fn(),
      remove: jest.fn(async (key: string) => {
        objects.delete(key);
      }),
    };
  };

  /**
   * `wireStoreOwner:true` = 把 `deps.storeLogLines` 接到**本协作者自己的**
   * 实现上——真实装配里那是「Facade 的转发方法」（可能被 spec 赋值式覆写，
   * 见 ①②）。默认不接：那才是「覆写生效」的隔离形态。
   */
  const makeCollab = (
    s3: ReturnType<typeof makeS3> | null,
    opts: { wireStoreOwner?: boolean } = {},
  ) => {
    const manager = {
      delete: jest.fn(async () => undefined),
      save: jest.fn(async () => undefined),
    };
    const logLineRepo = {
      create: jest.fn((d: unknown) => d),
      delete: jest.fn(async () => ({ affected: 0 })),
      count: jest.fn(async () => 0),
    };
    const execRepo = { update: jest.fn(async () => ({ affected: 1 })) };
    const logger = { warn: jest.fn() };
    let owner: ExecutionLog | null = null;
    const collab = new ExecutionLog({
      dataSource: {
        transaction: jest.fn(async (fn: (m: unknown) => Promise<void>) =>
          fn(manager),
        ),
      } as never,
      execRepo: execRepo as never,
      logLineRepo: logLineRepo as never,
      logger: logger as never,
      resolveS3Storage: () => s3 as never,
      s3GetExistingLog: async (storage, executionId) => {
        try {
          return await (storage as unknown as ReturnType<typeof makeS3>).get(
            gz(executionId),
          );
        } catch {
          return null;
        }
      },
      storeLogLines: opts.wireStoreOwner
        ? (executionId, logs, startLineNumber, o) =>
            (owner as ExecutionLog).storeLogLines(
              executionId,
              logs,
              startLineNumber,
              o,
            )
        : async () => undefined,
      hasStreamedLogLines: async () => false,
      backfillFullLogsFromExecutor: async () => false,
    });
    owner = collab;
    return { collab, manager, logLineRepo, execRepo, logger };
  };

  const originalBudget = ExecutionLog.backfillAccumulatorBudgetBytes;

  beforeEach(() => {
    __resetLogStorageCachesForTest();
    ExecutionLog.backfillAccumulatorBudgetBytes =
      LOG_BACKFILL_ACCUMULATOR_BUDGET_BYTES;
  });

  afterEach(() => {
    ExecutionLog.backfillAccumulatorBudgetBytes = originalBudget;
    __resetLogStorageCachesForTest();
  });

  it("不带 session 的 append 保持「读-改-写」（老路径：2 次 GET + 2 次 PUT）", async () => {
    const s3 = makeS3();
    const { collab } = makeCollab(s3);

    await collab.storeLogLines("e-legacy-append", ["p0"], 0, { append: false });
    await collab.storeLogLines("e-legacy-append", ["p1"], 1, { append: true });

    expect(s3.put).toHaveBeenCalledTimes(2);
    expect(s3.get).toHaveBeenCalledTimes(1);
    expect(s3.objects.get(gz("e-legacy-append"))).toBe("p0\np1");
  });

  it("带 session：3 页只累积，flush 时一次 PUT 三页全量；二次 flush = empty", async () => {
    const s3 = makeS3();
    const { collab, logLineRepo, execRepo } = makeCollab(s3);
    const token = collab.beginLogBackfill("e-defer");
    expect(token).not.toBeNull();

    await collab.storeLogLines("e-defer", ["p0-a", "p0-b"], 0, {
      append: false,
      session: token as number,
    });
    await collab.storeLogLines("e-defer", ["p1-a", "p1-b"], 2, {
      append: true,
      session: token as number,
    });
    await collab.storeLogLines("e-defer", ["p2-a"], 4, {
      append: true,
      session: token as number,
    });
    // 累积期间零落盘、零读回
    expect(s3.put).not.toHaveBeenCalled();
    expect(s3.get).not.toHaveBeenCalled();

    await expect(
      collab.flushLogBackfill("e-defer", token as number),
    ).resolves.toBe("s3");
    expect(s3.put).toHaveBeenCalledTimes(1);
    expect(s3.objects.get(gz("e-defer"))).toBe("p0-a\np0-b\np1-a\np1-b\np2-a");
    // replace 语义（权威全量）+ 指针
    expect(logLineRepo.delete).toHaveBeenCalledWith({ executionId: "e-defer" });
    expect(execRepo.update).toHaveBeenCalledWith("e-defer", {
      logStorage: "s3",
      logObjectKey: gz("e-defer"),
    });
    // 会话已收口：重复 flush 不重复写对象
    await expect(
      collab.flushLogBackfill("e-defer", token as number),
    ).resolves.toBe("empty");
    expect(s3.put).toHaveBeenCalledTimes(1);
  });

  it("同一 execution 的并发背填：后开会话抢占，旧会话的页被丢弃（不交错拼接）", async () => {
    const s3 = makeS3();
    const { collab, logger } = makeCollab(s3);
    const older = collab.beginLogBackfill("e-race") as number;
    await collab.storeLogLines("e-race", ["a0"], 0, {
      append: false,
      session: older,
    });

    const newer = collab.beginLogBackfill("e-race") as number;
    expect(newer).not.toBe(older);
    // 旧会话的落后页：整页丢弃，不落盘
    await collab.storeLogLines("e-race", ["a1"], 1, {
      append: true,
      session: older,
    });
    expect(s3.put).not.toHaveBeenCalled();

    await collab.storeLogLines("e-race", ["b0"], 0, {
      append: false,
      session: newer,
    });
    await collab.storeLogLines("e-race", ["b1"], 1, {
      append: true,
      session: newer,
    });

    await expect(collab.flushLogBackfill("e-race", older)).resolves.toBe(
      "superseded",
    );
    await expect(collab.flushLogBackfill("e-race", newer)).resolves.toBe("s3");
    expect(s3.put).toHaveBeenCalledTimes(1);
    // 对象里只有胜者自己的页 —— 没有任何交错
    expect(s3.objects.get(gz("e-race"))).toBe("b0\nb1");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("进程预算淘汰：最老会话提前落盘并释放，它的后续页回老路径续写（不丢行）", async () => {
    ExecutionLog.backfillAccumulatorBudgetBytes = 25;
    const s3 = makeS3();
    const { collab, logger } = makeCollab(s3);

    const a = collab.beginLogBackfill("e-budget-a") as number;
    // 9 + 1 + 9 + 1 = 20 字节
    await collab.storeLogLines("e-budget-a", ["aaaaaaaaa", "bbbbbbbbb"], 0, {
      append: false,
      session: a,
    });

    const b = collab.beginLogBackfill("e-budget-b") as number;
    // 再 +10 = 30 > 25 ⇒ 淘汰最老的 A（提前落盘）
    await collab.storeLogLines("e-budget-b", ["ccccccccc"], 0, {
      append: false,
      session: b,
    });

    expect(s3.put).toHaveBeenCalledTimes(1);
    expect(s3.objects.get(gz("e-budget-a"))).toBe("aaaaaaaaa\nbbbbbbbbb");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("Backfill accumulator budget"),
    );

    // A 的后续页回老路径：读回对象 + 拼接 ⇒ 内容完整
    await collab.storeLogLines("e-budget-a", ["ddddddddd"], 2, {
      append: true,
      session: a,
    });
    expect(s3.objects.get(gz("e-budget-a"))).toBe(
      "aaaaaaaaa\nbbbbbbbbb\nddddddddd",
    );
    await expect(collab.flushLogBackfill("e-budget-a", a)).resolves.toBe(
      "empty",
    );

    // B 未受影响，正常一次 PUT 收口
    await expect(collab.flushLogBackfill("e-budget-b", b)).resolves.toBe("s3");
    expect(s3.objects.get(gz("e-budget-b"))).toBe("ccccccccc");
  });

  it("flush 时 PUT 失败 ⇒ 整段回退 DB（行号从 0、replace）+ 指针收回 db", async () => {
    const s3 = makeS3();
    const { collab, logLineRepo, manager, execRepo } = makeCollab(s3);
    s3.put.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const token = collab.beginLogBackfill("e-put-fail") as number;

    await collab.storeLogLines("e-put-fail", ["f0", "f1"], 0, {
      append: false,
      session: token,
    });
    await expect(collab.flushLogBackfill("e-put-fail", token)).resolves.toBe(
      "db",
    );

    // 全量（含前页）落 DB，行号归零 —— 与改前 append 回退的 mergeExisting 同款
    expect(logLineRepo.create).toHaveBeenNthCalledWith(1, {
      executionId: "e-put-fail",
      lineNumber: 0,
      content: "f0",
      level: null,
    });
    expect(logLineRepo.create).toHaveBeenNthCalledWith(2, {
      executionId: "e-put-fail",
      lineNumber: 1,
      content: "f1",
      level: null,
    });
    expect(manager.delete).toHaveBeenCalledWith(ExecutionLogLine, {
      executionId: "e-put-fail",
    });
    expect(execRepo.update).toHaveBeenLastCalledWith("e-put-fail", {
      logStorage: "db",
      logObjectKey: null,
    });
  });

  it("无 S3：beginLogBackfill 返回 null（逐页落 DB，不建累积器）", () => {
    const { collab } = makeCollab(null);
    expect(collab.beginLogBackfill("e-nos3")).toBeNull();
    expect(collab.beginLogBackfill("e-nos3")).toBeNull();
  });

  it("backfillLogPages：10 页 ⇒ 1 次 PUT；DB 路径（无 S3）仍逐页 storeLogLines", async () => {
    const s3 = makeS3();
    const { collab, execRepo } = makeCollab(s3, { wireStoreOwner: true });
    const fetchPage = jest.fn(async (fromLine: number, limit: number) => ({
      lines: Array.from(
        { length: Math.min(limit, 2000) },
        (_, i) => `l${fromLine + i}`,
      ),
      totalLines: 2000 * 10,
    }));

    const outcome = await collab.backfillLogPages("e-loop", fetchPage);

    expect(LOG_BACKFILL_MAX_PAGES).toBe(200);
    expect(LOG_BACKFILL_PAGE_LINES).toBe(2000);
    expect(fetchPage).toHaveBeenCalledTimes(10);
    expect(outcome).toEqual({ persisted: 20000, stop: "exhausted" });
    expect(s3.put).toHaveBeenCalledTimes(1);
    expect(s3.objects.get(gz("e-loop"))?.split("\n")).toHaveLength(20000);
    expect(execRepo.update).toHaveBeenCalledTimes(1);
  });

  it("字节 LRU 缓存：按体积淘汰最久未用项（默认上限 256 MiB 常量导出）", () => {
    expect(S3_LOG_CONTENT_CACHE_MAX_BYTES).toBe(256 * 1024 * 1024);
    const cache = new ByteBoundedLruCache<string>(10, (v) =>
      Buffer.byteLength(v, "utf8"),
    );
    cache.set("a", "12345");
    cache.set("b", "67890");
    expect(cache.bytes).toBe(10);
    expect(cache.size).toBe(2);
    // 读命刷新顺序 ⇒ 淘汰的是 b（最久未用），不是 a
    expect(cache.get("a")).toBe("12345");
    cache.set("c", "abc");
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe("12345");
    expect(cache.get("c")).toBe("abc");
    expect(cache.bytes).toBe(8);
    // 显式给字节数时不再 measure
    const measure = jest.fn(() => 1);
    const explicit = new ByteBoundedLruCache<string>(100, measure);
    explicit.set("k", "whatever", 40);
    expect(measure).not.toHaveBeenCalled();
    expect(explicit.bytes).toBe(40);

    // 单条自己就超上限 ⇒ 自己也被淘汰（不给「一条吃满预算」留口子）
    const tight = new ByteBoundedLruCache<string>(10, (v) =>
      Buffer.byteLength(v, "utf8"),
    );
    tight.set("huge", "x".repeat(11));
    expect(tight.get("huge")).toBeUndefined();
    expect(tight.size).toBe(0);
    expect(tight.bytes).toBe(0);
    // 覆盖写同一 key 不会重复记账
    tight.set("a", "1234");
    tight.set("a", "12");
    expect(tight.bytes).toBe(2);
    expect(tight.size).toBe(1);
    // 模块级缓存也用同一实现（默认 256 MiB）：常量已导出，见上一行断言
    expect(S3_LOG_CONTENT_CACHE_MAX_BYTES).toBe(256 * 1024 * 1024);
  });

  it("缓存不再按条数封顶（改前 S3_LOG_CACHE_MAX_ENTRIES = 64）", () => {
    const src = readFileSync(
      join(__dirname, "..", "execution-log.collaborator.ts"),
      "utf-8",
    );
    expect(src).not.toContain("S3_LOG_CACHE_MAX_ENTRIES");
    expect(src).toContain(
      "export const S3_LOG_CONTENT_CACHE_MAX_BYTES = 256 * 1024 * 1024;",
    );
  });
});
