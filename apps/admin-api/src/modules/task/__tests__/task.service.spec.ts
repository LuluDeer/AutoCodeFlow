import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DataSource, QueryFailedError, IsNull, Or, In, Not } from "typeorm";
import { getQueueToken } from "@nestjs/bullmq";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { TaskService } from "../task.service";
// AUTH-02: R-03 接线矩阵需要 ProjectAccessService 在场（项目角色维度）
import { ProjectAccessService } from "../../project/project-access.service";
// TASK-PROJ-01: 归属项目校验需 projects 仓储在场
import { Project } from "../../project/project.entity";
// NF-03: R-03 矩阵的主体角色
import { UserRole } from "../../users/entities/user.entity";
import {
  Task,
  TaskStatus,
  normalizeTaskPriority,
} from "../entities/task.entity";
import {
  TaskExecution,
  ExecutionStatus,
  ExecutionFailureReason,
} from "../entities/task-execution.entity";
import { ExecutionLogLine } from "../entities/execution-log-line.entity";
import { TaskVersion } from "../entities/task-version.entity";
import { SchedulerService } from "../../scheduler/scheduler.service";
import { AiService } from "../../ai/ai.service";
// ARCH-30: AI 分析服务化封装（analyzeExecution 路径 + DI 面）
import { AiAnalysisService } from "../../ai/ai-analysis.service";
import { ConfigService } from "@nestjs/config";
import { ExecutorService } from "../../executor/executor.service";
import { NotificationService } from "../../notification/notification.service";
import { AuditService } from "../../audit/audit.service";
// ARCH-21: 事件总线 mock——handleCallback 终态事件（execution.completed/
// execution.failed）的发布断言打在此桩上；NotificationService 断言已随
// notifyCallbackFailure 迁至 listener 等价 spec（execution-events.listener.spec）。
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import { DOMAIN_EVENTS } from "../../../common/events/domain-events";
// SEC-02: secrets 加密服务（测试默认降级明文；加密/脱敏专项断言另有 spec）
import { SecretsCryptoService } from "../../../common/utils/secret-crypto.util.service";
// OBS-04（001 在途）：TaskService 新增注入的读侧实体（本 spec 仅注册空仓 provider）
import { ExecutionReport } from "../../metrics/entities/execution-report.entity";
// 可观测性补齐轮：运行时计数器模块级快照（埋点断言入口）
import {
  getRuntimeCountersSnapshot,
  getRuntimeGaugesSnapshot,
  resetRuntimeGauges,
  resetRuntimeMetrics,
} from "../../metrics/runtime-metrics-entry";

jest.mock("axios");
// N-14：闸门在 task.service.spec 内按用例打桩（默认 proceed 保持既有触发
// 语义用例逐字节不变）；闸门自身语义由 block-strategy-gate.spec 全量覆盖。
jest.mock("../block-strategy-gate", () => ({
  applyBlockStrategyGate: jest.fn().mockResolvedValue("proceed"),
  // ADR-017 阶段 3：槽位冲销也经本模块（单一事实源）。此处打桩即代表
  // 「冲销已发生」——槽位语义用例改断言**本桩被调用**（及其参数），而不是
  // 断言 dataSource 上的 SQL 链：util 的地址唯一性判定与两阶段形态属其自身
  // 契约，由 block-strategy-gate.spec 全量覆盖（与本文件的分工一致）。
  //
  // 空地址必须**模仿真实 util 的早退 no-op**（`if (!address) return;`）——
  // 否则广播执行的 `winnerAddress=null` 会被记成一次「已释放」，污染
  // 「每执行器恰好一坑」类断言。
  releaseExecutorSlotByAddress: jest
    .fn()
    .mockImplementation(async (_ds: unknown, address?: string | null) => {
      if (!address) return;
    }),
  // R255-P2/D1：按 executors.id 的无歧义冲销（同址多 pull executor 时按地址
  // 冲销会命中 PG 21000）。这里同样模仿真实 util 的空 id 早退。
  releaseExecutorSlotById: jest
    .fn()
    .mockImplementation(async (_ds: unknown, executorId?: string | null) => {
      if (!executorId) return;
    }),
  // R125（ADR-038 步骤 3/4）：广播占坑的释放减的是**独立列**
  // （`broadcastReservedCount`），与单播的 `runningTaskCount` 分开。
  // 这里同样模仿真实 util 的空地址早退。
  releaseBroadcastSlotByAddress: jest
    .fn()
    .mockImplementation(async (_ds: unknown, address?: string | null) => {
      if (!address) return;
    }),
}));
import {
  applyBlockStrategyGate,
  releaseExecutorSlotByAddress,
  releaseExecutorSlotById,
  releaseBroadcastSlotByAddress,
} from "../block-strategy-gate";
const mockedGate = applyBlockStrategyGate as unknown as jest.Mock;
const mockedReleaseSlot = releaseExecutorSlotByAddress as unknown as jest.Mock;
/** R255-P2/D1：kill 命中 executorId 时走的无歧义按 id 冲销入口。 */
const mockedReleaseSlotById = releaseExecutorSlotById as unknown as jest.Mock;
/** R125（ADR-038）：广播占坑释放走**独立列**（`broadcastReservedCount`）。 */
const mockedReleaseBroadcastSlot =
  releaseBroadcastSlotByAddress as unknown as jest.Mock;
// SEC-SSRF-01: backfillFullLogsFromExecutor 现在会先过 assertSafeExecutorUrl。
// 用例使用 fixture 地址（http://executor:3001）——真实守卫会对该主机做 DNS
// 解析并失败，故按 executor.service.spec 的同款做法 stub 掉守卫，避免用例
// 依赖真实 DNS。守卫本身的语义由 ssrf-deny-matrix.spec / safe-http.util.spec
// 以及 executor.service.spec 的 “guard semantics” 组覆盖。
jest.mock("../../../common/utils/safe-http.util", () => ({
  ...jest.requireActual("../../../common/utils/safe-http.util"),
  assertSafeExecutorUrl: jest
    .fn()
    .mockResolvedValue(new URL("http://fixture:3001/")),
  // F-3（SEC-NEW）: 日志回填出站现走 assertAndPinExecutorUrl——按入参原样
  // 返回 pinned:false 目标，避免真实 DNS（fixture 主机名在 CI/本机不可解析）。
  assertAndPinExecutorUrl: jest
    .fn()
    .mockImplementation(async (raw: string) => ({
      url: new URL(raw),
      pinnedIp: "93.184.216.34",
      pinned: false,
    })),
}));

/** 读取运行时计数（模块级单调快照；afterEach 重置保证用例隔离） */
const runtimeCount = (
  name: string,
  labels: Record<string, string> = {},
): number =>
  getRuntimeCountersSnapshot()
    .get(name as never)
    ?.get(JSON.stringify(labels)) ?? 0;

/**
 * `task_executions` 的真实列名（含被列表投影刻意排除的两个重型 text 列）。
 * 提成模块级常量而非内联在 `makeRepo` 里：元数据替身是「仓储像真的一样带
 * metadata」这一前提的载体，与具体用例无关；内联会让工厂函数无谓地长 20+ 行。
 */
const EXECUTION_COLUMN_STUB = [
  "id",
  "taskId",
  "taskName",
  "status",
  "executorAddress",
  "logs",
  "logStorage",
  "logObjectKey",
  "result",
  "params",
  "startTime",
  "endTime",
  "duration",
  "retryCount",
  "errorMessage",
  "failureReason",
  "exitCode",
  "aiAnalysis",
  "artifacts",
  "triggerType",
  "taskVersion",
  "traceId",
  "createdAt",
  "version",
].map((propertyName) => ({ propertyName }));

const makeRepo = (overrides: Record<string, jest.Mock> = {}) => {
  const repo: Record<string, jest.Mock> = {
    create: jest.fn((d) => d),
    save: jest.fn((e) => Promise.resolve(e)),
    // R4（api-runtime-round2 §R4）：取消下游的建行改为**批量 insert**（一次多值
    // INSERT，>500 按 chunk）。替身必须建模这一面，否则
    // `recordCancelledDependentExecutions` 会以 TypeError 落进 best-effort 的
    // catch，用例只会看到「一行都没有」——那会把「写面缺失」伪装成「判定没命中」。
    insert: jest.fn(),
    findOne: jest.fn(),
    findAndCount: jest.fn().mockResolvedValue([[], 0]),
    find: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0),
    delete: jest.fn().mockResolvedValue({ affected: 1 }),
    softDelete: jest.fn().mockResolvedValue({ affected: 1 }),
    // NETOPT-3②: depsFiredAt 完成标记走条件 UPDATE（update(criteria, patch)）。
    // 默认 affected=1（标记已落）；需模拟「标记缺失/失败」的用例自行 override。
    update: jest.fn().mockResolvedValue({ affected: 1 }),
  };
  // R49-A1：列级写（queryBuilder().update().set(patch)）的落点断言入口。
  // 生产代码改成条件列级写后，用例要看的是 **patch 里到底写了哪些列**，
  // 而不是整行 save 的实体快照——后者正是本轮要消灭的对象。
  (
    repo as unknown as { updatePatches: Array<Record<string, unknown>> }
  ).updatePatches = [];
  // PERF-03（本轮体验审查）：执行列表端点改为由 TypeORM 元数据派生读投影
  // （`executionListSelectColumns*` 读 `repo.metadata.columns`），故仓储替身
  // 必须像真实 Repository 一样带 metadata——此前替身缺这一项，一旦生产代码
  // 开始读元数据就 `Cannot read properties of undefined`。
  // 列名取 task_executions 的真实列（含被排除的两个重型 text 列），使替身上的
  // 投影结果与生产一致。
  (repo as unknown as { metadata: unknown }).metadata = {
    columns: EXECUTION_COLUMN_STUB,
  };
  repo.createQueryBuilder = jest.fn(() => {
    let patch: Record<string, unknown> | null = null;
    // Snapshot the most recent findOne result at QB creation time so the
    // conditional update only sees the entity this QB is targeting — not
    // whatever findOne call happens to be last across the test.
    const target = repo.findOne.mock.results.length
      ? repo.findOne.mock.results[repo.findOne.mock.results.length - 1].value
      : null;
    const qb: Record<string, jest.Mock> = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      // FIX-5.3: 排序补 id DESC 决胜键（getAllExecutions 链式 addOrderBy）。
      addOrderBy: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      // FIX-5.4: SSE flush 单轮 flush 行数上限（take(2000)）。
      take: jest.fn().mockReturnThis(),
      // R283：lastStatus 分支的 exists 子查询用 limit(1)（此前替身无此方法）。
      limit: jest.fn().mockReturnThis(),
      // FIX-5.1: getExecutionStats 的全量 GROUP BY status 计数（getRawMany）。
      getRawMany: jest.fn().mockResolvedValue([]),
      // handleCallback / killExecution 的终态 UPDATE 现携带 RETURNING，
      // 需可链式；execute 下方回填 raw 以模拟 PG 的 RETURNING 行。
      returning: jest.fn().mockReturnThis(),
      groupBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
      getRawOne: jest.fn().mockResolvedValue({ maxNum: 0 }),
      update: jest.fn().mockReturnThis(),
      set: jest.fn((p: Record<string, unknown>) => {
        patch = p;
        (
          repo as unknown as { updatePatches: Array<Record<string, unknown>> }
        ).updatePatches.push(p);
        return qb;
      }),
      // Mimic a conditional UPDATE: apply the patch onto the snapshot entity
      // captured above so tests can assert on it, and report affected=0 when
      // the entity was not found or already terminal. Mirrors the production
      // `killExecution` / `handleCallback` semantic where the UPDATE is
      // guarded by `status IN (PENDING, RUNNING)`.
      execute: jest.fn().mockImplementation(async () => {
        const entity = await target;
        if (!entity) return { affected: 0 };
        const status = (entity as { status?: string }).status;
        const TERMINAL = [
          "success",
          "failed",
          "timeout",
          "cancelled",
          "killed",
        ];
        if (status && TERMINAL.includes(status)) {
          return { affected: 0 };
        }
        if (patch) Object.assign(entity, patch);
        // 模拟 UPDATE ... RETURNING ["id","executorAddress"]：回填被更新行的
        // id / executorAddress（取自当前实体快照），供释放槽位/日志回填读取。
        return {
          affected: 1,
          raw: [
            {
              id: (entity as { id?: string }).id,
              executorAddress:
                (entity as { executorAddress?: string | null })
                  .executorAddress ?? null,
            },
          ],
        };
      }),
    };
    return qb;
  });
  return { ...repo, ...overrides };
};

describe("TaskService (__tests__)", () => {
  let service: TaskService;
  let taskRepo: ReturnType<typeof makeRepo>;
  let execRepo: ReturnType<typeof makeRepo>;
  let logLineRepo: ReturnType<typeof makeRepo>;
  let versionRepo: ReturnType<typeof makeRepo>;
  let taskQueue: { add: jest.Mock };
  let dataSource: { transaction: jest.Mock; createQueryBuilder: jest.Mock };
  let releaseSlotExecute: jest.Mock;
  let schedulerService: {
    stop: jest.Mock;
    scheduleOne: jest.Mock;
    getStats: jest.Mock;
  };
  // ARCH-21: 终态事件发布断言入口（DomainEventBus 桩）。
  let eventBus: {
    emit: jest.Mock;
    on: jest.Mock;
    off: jest.Mock;
    listenerCount: jest.Mock;
  };
  // P2: kill 通知实现收敛至 ExecutorService.notifyExecutorKill，TaskService
  // 侧只保留委托（空地址跳过 + 异常兜底），用例断言委托调用。
  let executorServiceMock: {
    getExecutorUrl: jest.Mock;
    getSharedToken: jest.Mock;
    notifyExecutorKill: jest.Mock;
    // CORE-04: kill_retry re-enqueue
    scheduleRetryAfterRecovery: jest.Mock;
    hasRetryBudget: jest.Mock;
  };
  // R-28（DEEP_REVIEW 0ef3bbe）: 依赖触发系统动作审计桩。存量用例不断言该桩；
  // 仅供 R-28 用例断言 audit.log 的系统动作落点（audit 为 @Optional，缺 provider
  // 时为 null 并触发 R-26 warn——此处显式提供以覆盖审计分支）。
  let auditMock: { log: jest.Mock };

  beforeEach(async () => {
    // 可观测性补齐轮：运行时计数是模块级进程内计数，跨用例显式重置
    resetRuntimeMetrics();
    taskRepo = makeRepo();
    execRepo = makeRepo();
    logLineRepo = makeRepo();
    versionRepo = makeRepo();
    taskQueue = { add: jest.fn().mockResolvedValue({}) };
    releaseSlotExecute = jest.fn().mockResolvedValue({ affected: 1 });
    // ADR-017 阶段 3：冲销经共享 util（已模块打桩），跨用例显式清空调用记录
    // ——否则「本次未释放」类断言会被上一个用例的调用污染。
    mockedReleaseSlot.mockClear();
    mockedReleaseSlotById.mockClear();
    dataSource = {
      // R4-P2: storeLogLines now runs delete+insert inside ONE DB transaction.
      // Default the mock executes the callback with a manager delegating to
      // the logLineRepo mocks so existing per-call assertions keep working;
      // tests that need rollback semantics override transaction entirely.
      transaction: jest.fn(async (fn: any) =>
        fn({
          // TASKCORE-TX-01：当前写路径统一从事务 manager 取仓储——
          // runTaskCreateWrite 走 getRepository(Task/TaskVersion)，
          // storeLogLines 走 delete/save/insert。假 manager 必须提供
          // getRepository，且返回与本 spec 断言同一组仓储桩，否则 create
          // 会在 `manager.getRepository is not a function` 处整体失败。
          getRepository: jest.fn((target: unknown) => {
            if (target === Task) return taskRepo;
            if (target === TaskVersion) return versionRepo;
            if (target === TaskExecution) return execRepo;
            if (target === ExecutionLogLine) return logLineRepo;
            return makeRepo();
          }),
          delete: jest.fn(async (target: unknown, criteria: unknown) => {
            // ARTIFACTS-INDEX-47: 索引整替（ExecutionArtifactRow）同经事务
            // manager——委托到 artifactRepo 桩，legacy 断言口径不变。
            if ((target as any)?.name === "ExecutionArtifactRow") {
              const repo = (service as any)["artifactIndexRepo"];
              return repo?.delete(criteria);
            }
            return logLineRepo.delete(criteria as any);
          }),
          save: jest.fn(async (_target: unknown, rows: unknown) =>
            logLineRepo.save(rows as any),
          ),
          // ARTIFACTS-INDEX-47: manager.insert 委托到 artifactRepo.insert。
          insert: jest.fn(async (target: unknown, rows: unknown) => {
            if ((target as any)?.name === "ExecutionArtifactRow") {
              const repo = (service as any)["artifactIndexRepo"];
              return repo?.insert(rows);
            }
            return undefined;
          }),
        }),
      ),
      createQueryBuilder: jest.fn(() => ({
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockReturnThis(),
        execute: releaseSlotExecute,
      })),
    };
    schedulerService = {
      stop: jest.fn(),
      scheduleOne: jest.fn().mockResolvedValue(undefined),
      getStats: jest.fn().mockReturnValue({}),
    };

    const aiService = {
      analyzeFailure: jest.fn().mockResolvedValue(""),
      chat: jest.fn().mockResolvedValue(""),
    };

    eventBus = {
      emit: jest.fn().mockReturnValue(true),
      on: jest.fn(),
      off: jest.fn(),
      listenerCount: jest.fn().mockReturnValue(0),
    };
    executorServiceMock = {
      getExecutorUrl: jest
        .fn()
        .mockImplementation(
          (_addr: string, p: string) => `http://executor:3001/${p}`,
        ),
      // 日志回填 token 现走 DB 优先的 getSharedToken（与 dispatch/push 一致）
      getSharedToken: jest.fn().mockResolvedValue(""),
      notifyExecutorKill: jest.fn().mockResolvedValue(undefined),
      // CORE-04: kill_retry 经 scheduleRetryAfterRecovery re-enqueue
      scheduleRetryAfterRecovery: jest.fn().mockResolvedValue(undefined),
      hasRetryBudget: jest.fn().mockReturnValue(true),
    };
    // R-28: 依赖触发系统动作审计桩（默认 resolve，best-effort 路径）
    auditMock = { log: jest.fn().mockResolvedValue(undefined) };

    const module = await Test.createTestingModule({
      providers: [
        TaskService,
        { provide: getRepositoryToken(Task), useValue: taskRepo },
        { provide: getRepositoryToken(TaskExecution), useValue: execRepo },
        {
          provide: getRepositoryToken(ExecutionLogLine),
          useValue: logLineRepo,
        },
        { provide: getRepositoryToken(TaskVersion), useValue: versionRepo },
        { provide: getQueueToken("task-queue"), useValue: taskQueue },
        { provide: DataSource, useValue: dataSource },
        { provide: SchedulerService, useValue: schedulerService },
        { provide: AiService, useValue: aiService },
        { provide: AiAnalysisService, useValue: aiService },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("") },
        },
        { provide: ExecutorService, useValue: executorServiceMock },
        // ARCH-21: TaskService 不再注入 NotificationService/AuditService
        // （notifyCallbackFailure 已迁 listener）；改为事件总线桩，终态
        // 事件断言打在此处。
        { provide: DomainEventBus, useValue: eventBus },
        // R-28: 依赖触发系统动作审计（@Optional 依赖）——显式提供以覆盖审计分支。
        { provide: AuditService, useValue: auditMock },
        // SEC-02: 默认降级明文（key 空）——既有用例语义零变化
        {
          provide: SecretsCryptoService,
          useValue: new SecretsCryptoService({ get: () => "" } as any),
        },
        // OBS-04（001 在途）：TaskService 新增 ExecutionReport 注入——本 spec
        // 补空仓 provider 兜底（002/CORE-02 提交时工作区共存，147 例用例
        // 因缺 provider 整套红；此 provider 为结构性兜底，不改变任何断言）。
        { provide: getRepositoryToken(ExecutionReport), useValue: {} },
      ],
    }).compile();

    service = module.get(TaskService);
  });

  // FEAT-TRIGGER-FILTER：`?triggerType=` 此前完全不过滤（DTO 已 @IsEnum 承诺），
  // 选「触发方式=Cron」拿到未过滤全量。以下按 where 真过滤行集断言结果集。
  describe("triggerType — 触发方式筛选", () => {
    type Row = Record<string, unknown> & { id: string };
    // where → 行判定：单对象 = AND、数组 = 元素间 OR；认 Not / ILike / And。
    const eq = (row: Row, k: string, raw: unknown): boolean => {
      const t = (raw as { type?: string })?.type;
      const v = t ? (raw as { value: unknown }).value : raw;
      if (k === "status")
        return t === "not" ? row.status !== v : row.status === v;
      if (t === "and") return (v as unknown[]).every((x) => eq(row, k, x));
      if (t === "ilike")
        return String(row[k] ?? "")
          .toLowerCase()
          .includes(String(v).replace(/%/g, "").toLowerCase());
      return row[k] === v;
    };
    const mk = (id: string, tt: string, x: Partial<Row> = {}): Row => ({
      id,
      name: id,
      description: `${id} job`,
      triggerType: tt,
      status: "active",
      runtime: "python",
      projectId: "p1",
      ...x,
    });
    // cron / fixed_rate / manual；后两者与 cron 在 runtime/projectId 上错开。
    const rows = [
      mk("c1", "cron"),
      mk("f1", "fixed_rate"),
      mk("m1", "manual", { runtime: "node", projectId: "p2" }),
    ];
    const list = async (q: object) => {
      taskRepo.findAndCount.mockImplementation(async (o: any) => {
        const ws = Array.isArray(o.where) ? o.where : [o.where ?? {}];
        const f = rows.filter((r) =>
          ws.some((w: Record<string, unknown>) =>
            Object.entries(w).every(([k, raw]) => eq(r, k, raw)),
          ),
        );
        const n = o.skip ?? 0;
        return [f.slice(n, n + (o.take ?? f.length)), f.length];
      });
      const r: any = await service.findAll({
        page: 1,
        pageSize: 10,
        ...q,
      } as any);
      const w =
        taskRepo.findAndCount.mock.calls[
          taskRepo.findAndCount.mock.calls.length - 1
        ][0].where;
      return { ids: r.items.map((t: Row) => t.id), total: r.total, where: w };
    };
    it("① cron 真的过滤：只返回 cron 行，total 也是 1", async () => {
      // 基线先行：不传该参数时三行全在（否则"只剩 c1"可能是空集假绿）
      expect((await list({})).ids.sort()).toEqual(["c1", "f1", "m1"]);
      const r = await list({ triggerType: "cron" });
      expect((r.where as Record<string, unknown>).triggerType).toBe("cron");
      expect(r.ids).toEqual(["c1"]);
      expect(r.total).toBe(1);
    });
    it("② 与 q 组合：OR 两个分支都带 triggerType，描述命中的行不漏出", async () => {
      const r = await list({ triggerType: "cron", q: "job" });
      const ws = r.where as Record<string, unknown>[];
      expect(ws).toHaveLength(2);
      for (const b of ws) expect(b.triggerType).toBe("cron");
      expect(r.ids).toEqual(["c1"]);
    });
    it("③ 与 runtime/projectId 组合取交集；不相交的组合须为空集", async () => {
      const hit = await list({
        triggerType: "cron",
        runtime: "python",
        projectId: "p1",
      });
      expect(hit.ids).toEqual(["c1"]);
      expect((await list({ triggerType: "cron", runtime: "node" })).total).toBe(
        0,
      );
    });
  });

  describe("create", () => {
    // FEAT-RENAME：create() 的服务层名称守卫。DTO 的 @IsTaskName 拦不住
    // **编程式调用方**——最典型的是 application.service 的 manifest.json
    // 自动注册（`name: taskDef.name || taskDef.id` 直接构造对象调 create），
    // 它绕过全局 ValidationPipe。没有本守卫时，manifest 里的坏名字会带
    // 控制字符落库（进日志行/通知标题）或超长 → PG 22001 → 笼统 500。
    describe("FEAT-RENAME — 名称服务层守卫（编程式调用方）", () => {
      it.each([
        ["首尾空白", " 备份 "],
        ["换行", "备份\n注入"],
        ["零宽字符", "备份\u200b"],
        ["超长", "备".repeat(256)],
        ["纯空白", "   "],
      ])("%s → 400 且不落库", async (_label, badName) => {
        taskRepo.save.mockResolvedValue({ id: "1" });
        await expect(service.create({ name: badName } as any)).rejects.toThrow(
          BadRequestException,
        );
        expect(taskRepo.save).not.toHaveBeenCalled();
      });

      it("中文名放行（守卫不是 ASCII 白名单）", async () => {
        const dto = { name: "每日备份" } as any;
        taskRepo.save.mockResolvedValue({ id: "1", ...dto });
        await expect(service.create(dto)).resolves.toHaveProperty("id", "1");
      });
    });

    it("creates and saves a task with no dependencies", async () => {
      const dto = { name: "test-task" } as any;
      taskRepo.save.mockResolvedValue({ id: "1", ...dto });
      const result = await service.create(dto);
      // NF-03: create 注入 ownerUserId（无 user 上下文 → null）；
      // TASKCORE-STATUS-01: 服务层显式落 paused（不依赖 DB DEFAULT）；
      // SEC-02: secrets 在持久化边界统一归一（未携带 → undefined 键）。
      expect(taskRepo.create).toHaveBeenCalledWith({
        ...dto,
        ownerUserId: null,
        status: TaskStatus.PAUSED,
        secrets: undefined,
      });
      expect(taskRepo.save).toHaveBeenCalled();
      expect(result).toHaveProperty("id", "1");
    });

    it("maps timeoutSeconds to legacy timeout on create", async () => {
      const dto = {
        name: "test-task",
        timeoutSeconds: 120,
        timezone: "Asia/Shanghai",
      } as any;
      taskRepo.save.mockImplementation((t: any) =>
        Promise.resolve({ id: "1", ...t }),
      );
      taskRepo.create.mockImplementation((t: any) => t);
      await service.create(dto);
      expect(taskRepo.create).toHaveBeenCalledWith({
        name: "test-task",
        timeout: 120,
        timezone: "Asia/Shanghai",
        ownerUserId: null,
        status: TaskStatus.PAUSED,
        secrets: undefined,
      });
    });

    it("throws on circular self-dependency", async () => {
      // FIX-1.1: 写面先校验 value 是存在的任务 id（find 返回被依赖行），
      // 自依赖（value=自身 id）由其后的环检测拦截。
      taskRepo.find.mockResolvedValue([{ id: "task-a" }]);
      const dto = {
        id: "task-a",
        name: "cycle",
        dependencies: { dep1: "task-a" },
      } as any;
      await expect(service.create(dto)).rejects.toThrow("检测到循环依赖");
    });

    // FIX-1.1（依赖链契约）：value 必须是存在的任务 id——value 是环检测/
    // 依赖满足/扇出匹配的语义位，悬垂 value 会让下游依赖链静默永不触发。
    it("rejects a dependency value that is not an existing task id", async () => {
      taskRepo.find.mockResolvedValue([]); // value 指向的任务不存在
      const dto = {
        name: "orphan-dep",
        dependencies: { upstream: "missing-task-uuid" },
      } as any;
      await expect(service.create(dto)).rejects.toThrow(
        "dependencies 的值必须是已存在的任务 id",
      );
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    it("create accepts dependencies whose values are existing task ids (fan-out contract)", async () => {
      taskRepo.find.mockResolvedValue([{ id: "up-1" }]);
      taskRepo.create.mockImplementation((t: any) => t);
      taskRepo.save.mockImplementation((t: any) =>
        Promise.resolve({ id: "1", ...t }),
      );
      const result = await service.create({
        name: "downstream",
        dependencies: { "upstream-name": "up-1" },
      } as any);
      // value=id 原样落库（key=显示名仅展示用途）
      expect(result.dependencies).toEqual({ "upstream-name": "up-1" });
      // 校验查询按 value 集合发起
      const findArgs = taskRepo.find.mock.calls[0][0];
      expect(findArgs.where.id).toEqual(
        expect.objectContaining({ _value: ["up-1"] }),
      );
    });

    it("update (PATCH) rejects a non-existent dependency value too (整体替换语义)", async () => {
      taskRepo.findOne.mockResolvedValue({
        id: "t1",
        name: "t",
        status: TaskStatus.ACTIVE,
        executorId: null,
        executeMode: "single",
      });
      taskRepo.find.mockResolvedValue([]); // PATCH 带的 value 不存在
      await expect(
        service.update("t1", { dependencies: { up: "ghost-uuid" } } as any),
      ).rejects.toThrow("dependencies 的值必须是已存在的任务 id");
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    // SEC-NEW-2 对齐：git 源在任务**写面**即校验（executor 派发侧只放行
    // https?://|git@|ssh:// 且拒 loopback/私网，此前 admin 不校验 → 创建成功、
    // 派发才 400 的两端不一致）。
    describe("create gitRepo guard (admin 写面)", () => {
      it("拒绝 file:// 方案（executor 派发侧必 400，故创建即拦）", async () => {
        taskRepo.create.mockImplementation((t: any) => t);
        taskRepo.save.mockImplementation((t: any) =>
          Promise.resolve({ id: "1", ...t }),
        );
        await expect(
          service.create({ name: "t", gitRepo: "file:///tmp/repo.git" } as any),
        ).rejects.toThrow();
        expect(taskRepo.save).not.toHaveBeenCalled();
      });
    });

    // W-21: requirements normalization — trim specs, reject option-like and
    // blank entries at create so they 400 instead of burning a queued exec.
    describe("create requirements normalization (W-21)", () => {
      it("trims each requirement spec", async () => {
        taskRepo.create.mockImplementation((t: any) => t);
        taskRepo.save.mockImplementation((t: any) =>
          Promise.resolve({ id: "1", ...t }),
        );
        await service.create({
          name: "t",
          requirements: ["  requests>=2.31  ", " rich==13.7.1 "],
        } as any);
        expect(taskRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            requirements: ["requests>=2.31", "rich==13.7.1"],
          }),
        );
      });

      it("rejects an option-like spec (leading dash)", async () => {
        await expect(
          service.create({
            name: "t",
            requirements: ["--index-url", "http://evil"],
          } as any),
        ).rejects.toThrow(/不允许带选项/);
      });

      it("rejects a blank requirement entry", async () => {
        await expect(
          service.create({ name: "t", requirements: ["  "] } as any),
        ).rejects.toThrow(/任务依赖项不能为空/);
      });
    });

    // R6: 客户端自带已存在 id 时返回 409，而非 PG 主键冲突裸 500
    describe("create with client-supplied id (R6)", () => {
      const UUID = "550e8400-e29b-41d4-a716-446655440000";

      it("throws ConflictException when the id already exists (pre-check)", async () => {
        taskRepo.findOne.mockResolvedValue({ id: UUID, name: "existing" });
        await expect(
          service.create({ id: UUID, name: "t", triggerType: "api" } as any),
        ).rejects.toThrow(ConflictException);
        expect(taskRepo.save).not.toHaveBeenCalled();
      });

      it("pre-check looks up including soft-deleted rows (PK still taken)", async () => {
        taskRepo.findOne.mockResolvedValue(null);
        taskRepo.save.mockImplementation((t: any) => Promise.resolve(t));
        await service.create({
          id: UUID,
          name: "t",
          triggerType: "api",
        } as any);
        expect(taskRepo.findOne).toHaveBeenCalledWith({
          where: { id: UUID },
          withDeleted: true,
        });
      });

      it("maps a PG 23505 unique violation from save to ConflictException (TOCTOU)", async () => {
        taskRepo.findOne.mockResolvedValue(null);
        const driverErr = Object.assign(new Error("duplicate key value"), {
          code: "23505",
        });
        taskRepo.save.mockRejectedValue(
          new QueryFailedError("INSERT INTO tasks ...", [], driverErr),
        );
        await expect(
          service.create({ id: UUID, name: "t", triggerType: "api" } as any),
        ).rejects.toThrow(ConflictException);
      });

      // 技术债 A 组（2026-10-01）：迁移 1790000000050 起 tasks.name 有唯一
      // 索引——预检查窗口外的并发同名创建在 save 处撞 idx_tasks_name_unique，
      // 23505 兜底按约束名分流为点名 409（而非笼统 conflict 文案）。
      it("maps a PG 23505 on idx_tasks_name_unique (concurrent same-name create) to a name-specific ConflictException", async () => {
        taskRepo.findOne.mockResolvedValue(null);
        const driverErr = Object.assign(
          new Error(
            'duplicate key value violates unique constraint "idx_tasks_name_unique"',
          ),
          { code: "23505", constraint: "idx_tasks_name_unique" },
        );
        taskRepo.save.mockRejectedValue(
          new QueryFailedError("INSERT INTO tasks ...", [], driverErr),
        );
        await expect(
          service.create({ name: "dup-name", triggerType: "api" } as any),
        ).rejects.toThrow("任务名「dup-name」已存在");
      });

      it("re-throws non-23505 driver errors unchanged", async () => {
        taskRepo.findOne.mockResolvedValue(null);
        const driverErr = Object.assign(new Error("invalid input syntax"), {
          code: "22P02",
        });
        taskRepo.save.mockRejectedValue(
          new QueryFailedError("INSERT INTO tasks ...", [], driverErr),
        );
        await expect(
          service.create({ id: UUID, name: "t", triggerType: "api" } as any),
        ).rejects.toThrow(QueryFailedError);
      });

      it("creates normally when the id is free", async () => {
        taskRepo.findOne.mockResolvedValue(null);
        taskRepo.save.mockImplementation((t: any) => Promise.resolve(t));
        const result: any = await service.create({
          id: UUID,
          name: "t",
          triggerType: "api",
        } as any);
        expect(result.id).toBe(UUID);
        expect(taskRepo.save).toHaveBeenCalled();
      });
    });
  });

  // R6: executor pinning 与 broadcast 互斥——写入边界（create/update 共用
  // normalizeTaskDto）直接 400，不允许产生"既固定又广播"的歧义任务。
  describe("executorId / broadcast mutual exclusion (R6)", () => {
    const PIN_UUID = "550e8400-e29b-41d4-a716-446655440000";

    it("rejects create with executorId + executeMode=broadcast", async () => {
      await expect(
        service.create({
          name: "t",
          triggerType: "api",
          executorId: PIN_UUID,
          executeMode: "broadcast",
        } as any),
      ).rejects.toThrow(BadRequestException);
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    it("rejects update with executorId + executeMode=broadcast", async () => {
      taskRepo.findOne.mockResolvedValue({
        id: "1",
        name: "old",
        status: TaskStatus.PAUSED,
      });
      await expect(
        service.update("1", {
          executorId: PIN_UUID,
          executeMode: "broadcast",
        } as any),
      ).rejects.toThrow(BadRequestException);
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    // R7 (N17): PATCH 合并路径的两条绕过——请求体只带一个键时，互斥的另一半
    // 来自已有实体，normalizeTaskDto 看不到，必须在合并后的实体态兜底。
    it("rejects PATCH adding executorId onto a broadcast task (merged-state)", async () => {
      taskRepo.findOne.mockResolvedValue({
        id: "1",
        name: "old",
        status: TaskStatus.PAUSED,
        executeMode: "broadcast",
      });
      await expect(
        service.update("1", { executorId: PIN_UUID } as any),
      ).rejects.toThrow(BadRequestException);
      // 消息与 create 路径一致，避免前端/调用方按文案分支时出现两套。
      await expect(
        service.update("1", { executorId: PIN_UUID } as any),
      ).rejects.toThrow(/互斥/);
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    it("rejects PATCH switching a pinned task to broadcast (merged-state)", async () => {
      taskRepo.findOne.mockResolvedValue({
        id: "1",
        name: "old",
        status: TaskStatus.PAUSED,
        executorId: PIN_UUID,
        executeMode: "single",
      });
      await expect(
        service.update("1", { executeMode: "broadcast" } as any),
      ).rejects.toThrow(BadRequestException);
      await expect(
        service.update("1", { executeMode: "broadcast" } as any),
      ).rejects.toThrow(/互斥/);
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    it("accepts PATCH clearing executorId on a broadcast task", async () => {
      // 回归：合并后 executorId 被显式清空（null）时不得误报，broadcast 合法。
      taskRepo.findOne.mockResolvedValue({
        id: "1",
        name: "old",
        status: TaskStatus.PAUSED,
        executorId: PIN_UUID,
        executeMode: "broadcast",
      });
      const result: any = await service.update("1", {
        executorId: null,
      } as any);
      expect(result.executorId).toBeNull();
      // 显式 null = 清空该列（必须真的进 patch，而不是被"保留旧值"吞掉）
      expect(taskWrites()[0]).toHaveProperty("executorId", null);
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    it("accepts executorId with executeMode=single", async () => {
      taskRepo.save.mockImplementation((t: any) => Promise.resolve(t));
      const result: any = await service.create({
        name: "t",
        triggerType: "api",
        executorId: PIN_UUID,
        executeMode: "single",
      } as any);
      expect(result.executorId).toBe(PIN_UUID);
    });
  });

  describe("findOne", () => {
    it("returns task when found", async () => {
      const task = { id: "1", name: "test" };
      taskRepo.findOne.mockResolvedValue(task);
      await expect(service.findOne("1")).resolves.toEqual(task);
    });

    it("throws NotFoundException when not found", async () => {
      taskRepo.findOne.mockResolvedValue(null);
      await expect(service.findOne("missing")).rejects.toThrow(
        NotFoundException,
      );
    });

    it("读面兜底：status=DELETED + deletedAt=NULL 的中间态行在详情读面取不到（404）", async () => {
      // 构造 remove() 两步之间可能残留的中间态：status 已写为 deleted，
      // deletedAt 仍为空——TypeORM 的自动软删过滤此时挡不住它，只能靠
      // 显式 status: Not(DELETED) 兜底。
      const intermediate = {
        id: "intermediate-deleted",
        name: "half-deleted",
        status: TaskStatus.DELETED,
        deletedAt: null,
      };
      // 模拟 Repository.findOne：显式 Not(DELETED) 先排除该行。
      taskRepo.findOne.mockImplementation(async (opts: any) => {
        const op = opts?.where?.status;
        if (
          op &&
          typeof op === "object" &&
          op.type === "not" &&
          op.value === TaskStatus.DELETED
        ) {
          return null;
        }
        return intermediate;
      });

      await expect(service.findOne(intermediate.id)).rejects.toThrow(
        NotFoundException,
      );
      // 详情读面必须始终带 status != DELETED 兜底（不依赖 deletedAt）。
      expect(taskRepo.findOne).toHaveBeenCalledWith({
        where: {
          id: intermediate.id,
          status: expect.objectContaining({
            type: "not",
            value: TaskStatus.DELETED,
          }),
        },
      });
    });
  });

  describe("findAll", () => {
    /**
     * lastStatus 分支（手写 QB 链）的桩装配。此前同一份 27 行桩在多个用例里
     * **逐字复制**——新增一个过滤项就得改 N 处，漏一处即"某个组合下悄悄不过滤"。
     * 收成一处后，谓词断言仍打在各自的 taskQb 上（每个用例拿到独立实例）。
     */
    const stubLastStatusQb = (
      opts: { teQbParams?: Record<string, unknown> } = {},
    ) => {
      const taskQb = {
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([[{ id: "t1" }], 1]),
      };
      taskRepo.createQueryBuilder.mockReturnValue(taskQb);
      const noopSub = (sql: string) => ({
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        setParameters: jest.fn().mockReturnThis(),
        getParameters: jest.fn().mockReturnValue({}),
        getQuery: jest.fn().mockReturnValue(sql),
      });
      const te2Qb = noopSub("SELECT te2.id FROM task_executions te2");
      const teQb = noopSub("SELECT 1 FROM task_executions te");
      if (opts.teQbParams) teQb.getParameters.mockReturnValue(opts.teQbParams);
      execRepo.createQueryBuilder.mockImplementation((alias: string) =>
        alias === "te2" ? te2Qb : teQb,
      );
      return { taskQb, te2Qb, teQb };
    };

    it("returns paginated list", async () => {
      const tasks = [{ id: "1" }, { id: "2" }];
      taskRepo.findAndCount.mockResolvedValue([tasks, 2]);
      const result = await service.findAll({ page: 1, pageSize: 10 });
      expect(result).toHaveProperty("total", 2);
      // R-21（DEFERRED-CROSS-SCOPE）: 双键保留，此处断言 canonical items
      expect(result.items).toHaveLength(2);
    });

    // F-03 / audit-sql-injection 残留反证：sortBy 是唯一由客户端自由提供的
    // 排序键，白名单校验必须挡在 QueryBuilder 装配之前。三种载荷分别覆盖
    // 拼 SQL、原型污染、括号闭合注入；守卫一旦缺失，它们会原样进 order 对象
    // 并被 TypeORM 拼进 ORDER BY。
    it.each(["name; DROP TABLE tasks--", "__proto__", "createdAt) OR 1=1--"])(
      "非法 sortBy=%s → 400(TASK_SORT_FIELD_INVALID)，allowed 含白名单且不进 QB",
      async (sortBy) => {
        // 独立 orderBy 探针：任何进入 QueryBuilder 的分支都会被它记录。
        const orderBy = jest.fn();
        taskRepo.createQueryBuilder.mockReturnValue({ orderBy } as any);

        let caught: unknown;
        try {
          await service.findAll({ page: 1, pageSize: 10, sortBy } as any);
        } catch (err) {
          caught = err;
        }

        // AppError(TASK_SORT_FIELD_INVALID, status=400) 经 STATUS_TO_EXCEPTION
        // 挂到 BadRequestException 原型上 ⇒ instanceof 成立。
        expect(caught).toBeInstanceOf(BadRequestException);
        const err = caught as BadRequestException & {
          errorCode?: string;
          getResponse(): object;
        };
        expect(err.errorCode).toBe("TASK_SORT_FIELD_INVALID");
        const body = err.getResponse() as {
          params?: { sortBy?: string; allowed?: string };
        };
        expect(body.params?.sortBy).toBe(sortBy);
        // allowed 是逗号串（TASK_SORT_WHITELIST.join(", ")）——逐键断言，
        // 既证明合法键列表确实回给调用方，也钉住白名单不被悄悄缩水。
        for (const key of [
          "id",
          "name",
          "status",
          "runtime",
          "runtimeVersion",
          "triggerType",
          "timeout",
          "maxRetry",
          "priority",
          "lastTriggerTime",
          "estimatedDurationSec",
          "createdAt",
          "updatedAt",
        ]) {
          expect(body.params?.allowed).toContain(key);
        }
        // 反证核心：守卫必须在装配查询之前抛错。
        expect(taskRepo.findAndCount).not.toHaveBeenCalled();
        expect(taskRepo.createQueryBuilder).not.toHaveBeenCalled();
        expect(orderBy).not.toHaveBeenCalled();
      },
    );

    it("passes name ILike filter when name param is provided", async () => {
      taskRepo.findAndCount.mockResolvedValue([
        [{ id: "1", name: "my-job" }],
        1,
      ]);
      await service.findAll({ page: 1, pageSize: 10, name: "job" } as any);
      const callArgs = taskRepo.findAndCount.mock.calls[0][0];
      expect(callArgs.where.name).toEqual(
        expect.objectContaining({ _value: "%job%" }),
      );
    });

    // FEAT-TASK-SEARCH：搜索框占位符承诺「搜索任务名、描述」，但此前只过滤
    // name 列——按描述搜索恒为空且不报错（用户完全无从察觉）。q 参数承担
    // name OR description 语义。
    describe("q — 关键字检索（name OR description）", () => {
      it("q 提供时 where 变为数组（两个 OR 分支：name / description）", async () => {
        taskRepo.findAndCount.mockResolvedValue([[{ id: "1" }], 1]);
        await service.findAll({ page: 1, pageSize: 10, q: "备份" } as any);
        const { where } = taskRepo.findAndCount.mock.calls[0][0];
        expect(Array.isArray(where)).toBe(true);
        expect(where).toHaveLength(2);
        expect(where[0].name).toEqual(
          expect.objectContaining({ _value: "%备份%" }),
        );
        expect(where[1].description).toEqual(
          expect.objectContaining({ _value: "%备份%" }),
        );
      });

      it("每个 OR 分支都带上基线条件（否则 runtime/projectId 过滤会被短路）", async () => {
        taskRepo.findAndCount.mockResolvedValue([[{ id: "1" }], 1]);
        await service.findAll({
          page: 1,
          pageSize: 10,
          q: "备份",
          runtime: "python",
        } as any);
        const { where } = taskRepo.findAndCount.mock.calls[0][0];
        for (const branch of where) {
          expect(branch.runtime).toBe("python");
          // DELETED 基线在两侧都在场
          expect(typeof branch.status).toBe("object");
        }
      });

      it("不传 q 时 where 仍是单对象（既有路径逐字节不变）", async () => {
        taskRepo.findAndCount.mockResolvedValue([[{ id: "1" }], 1]);
        await service.findAll({ page: 1, pageSize: 10, name: "job" } as any);
        const { where } = taskRepo.findAndCount.mock.calls[0][0];
        expect(Array.isArray(where)).toBe(false);
        expect(where.description).toBeUndefined();
      });

      // DTO 明文契约：「与 name 同时提供时取交集（AND）」。此前的实现用
      // `{ ...base, name: ILike(q) }` 展开，把 base.name **覆盖**掉——p.name
      // 被静默丢弃、结果集变宽，且与 QB 分支（两条 andWhere 真 AND）对同一
      // 输入给出不同结果。故 name 分支必须用 And() 并列。
      it("name + q 同时给出 → name 条件不被覆盖（And 并列，真交集）", async () => {
        taskRepo.findAndCount.mockResolvedValue([[{ id: "1" }], 1]);
        await service.findAll({
          page: 1,
          pageSize: 10,
          name: "backup",
          q: "对象存储",
        } as any);
        const { where } = taskRepo.findAndCount.mock.calls[0][0];
        expect(Array.isArray(where)).toBe(true);
        // name 分支：两个条件并列（And 包装，非裸 ILike）
        expect(where[0].name).toEqual(
          expect.objectContaining({ _type: "and" }),
        );
        // description 分支同样带 base.name（元素内 AND）——否则该分支会
        // 绕过 name 过滤，交集退化成并集
        expect(where[1].name).toEqual(
          expect.objectContaining({ _value: "%backup%" }),
        );
      });

      it("只给 q 时 name 分支是裸 ILike（零行为变化）", async () => {
        taskRepo.findAndCount.mockResolvedValue([[{ id: "1" }], 1]);
        await service.findAll({ page: 1, pageSize: 10, q: "备份" } as any);
        const { where } = taskRepo.findAndCount.mock.calls[0][0];
        expect(where[0].name).toEqual(
          expect.objectContaining({ _value: "%备份%" }),
        );
      });

      // NETOPT-3⑤ 同源：`_` 在 ILIKE 里是"任意单字符"、`%` 是"任意串"。
      // 不转义会让结果集**静默变宽**——搜 daily_report 命中 dailyXreport，
      // 搜 % 命中全部行。同文件的 getAllExecutions 早已转义，任务列表漏了。
      it("NETOPT-3⑤: name 过滤转义 LIKE 元字符（下划线按字面量匹配）", async () => {
        taskRepo.findAndCount.mockResolvedValue([[{ id: "1" }], 1]);
        await service.findAll({
          page: 1,
          pageSize: 10,
          name: "zhang_san",
        } as any);
        const { where } = taskRepo.findAndCount.mock.calls[0][0];
        expect(where.name).toEqual(
          expect.objectContaining({ _value: "%zhang\\_san%" }),
        );
      });

      it("NETOPT-3⑤: q 的两个分支同样转义元字符", async () => {
        taskRepo.findAndCount.mockResolvedValue([[{ id: "1" }], 1]);
        await service.findAll({ page: 1, pageSize: 10, q: "a%b_c" } as any);
        const { where } = taskRepo.findAndCount.mock.calls[0][0];
        expect(where[0].name).toEqual(
          expect.objectContaining({ _value: "%a\\%b\\_c%" }),
        );
        expect(where[1].description).toEqual(
          expect.objectContaining({ _value: "%a\\%b\\_c%" }),
        );
      });
    });

    it("passes runtime filter when runtime param is provided", async () => {
      taskRepo.findAndCount.mockResolvedValue([[{ id: "1" }], 1]);
      await service.findAll({
        page: 1,
        pageSize: 10,
        runtime: "python",
      } as any);
      const callArgs = taskRepo.findAndCount.mock.calls[0][0];
      expect(callArgs.where.runtime).toBe("python");
    });

    it("excludes DELETED tasks by default", async () => {
      taskRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll({ page: 1, pageSize: 10 });
      const callArgs = taskRepo.findAndCount.mock.calls[0][0];
      // where.status should be a Not() wrapper, not a plain string
      expect(typeof callArgs.where.status).toBe("object");
    });

    // P2-18 回归锚定：不带 lastStatus 的请求必须保持既有 findAndCount 路径
    // （任务行不建 QB），防止 lastStatus 的 EXISTS 子查询分支意外接管默认路径。
    // 注：PERF-LASTEXEC-01 新增的 lastExecution 摘要批量查询会建别名为 "e" 的
    // execRepo QB——那是独立的列表派生投影，不是 lastStatus 的 "te"/"te2"
    // 子查询；原断言「execRepo 零 QB」随该正式产品行为失效，改为按别名钉住
    // 「无 lastStatus 子查询」这一原业务意图。
    it("P2-18 回归锚定：无 lastStatus 时仍走 findAndCount，不建 lastStatus 子查询", async () => {
      taskRepo.findAndCount.mockResolvedValue([[{ id: "1" }], 1]);
      const result = await service.findAll({ page: 1, pageSize: 10 });
      expect(taskRepo.findAndCount).toHaveBeenCalledTimes(1);
      expect(taskRepo.createQueryBuilder).not.toHaveBeenCalled();
      expect(execRepo.createQueryBuilder).not.toHaveBeenCalledWith("te");
      expect(execRepo.createQueryBuilder).not.toHaveBeenCalledWith("te2");
      expect(result).toHaveProperty("total", 1);
    });

    // P2-18: lastStatus 分支的子查询契约。断言用分步 QB 桩（跟随本 spec 的
    // mock-repo 风格）：嵌套形态 EXISTS( SELECT 1 ... te.id = (最近一条子查询))
    // 与最近一条排序（createdAt DESC, id DESC LIMIT 1）由桩返回的 SQL 文本锁定。
    it("P2-18: lastStatus=failed 走 QB 分支且嵌入 EXISTS 关联子查询（findAndCount 不被调用）", async () => {
      // execRepo 被调用两次：te2（最近一条标量子查询）与 te（EXISTS 外层）。
      const { taskQb, te2Qb, teQb } = stubLastStatusQb({
        teQbParams: { lastStatus: "failed" },
      });

      const result = await service.findAll({
        page: 1,
        pageSize: 10,
        lastStatus: "failed",
      } as any);

      // 分支判定：QB 路径生效，findAndCount 零调用
      expect(taskRepo.findAndCount).not.toHaveBeenCalled();
      expect(taskQb.getManyAndCount).toHaveBeenCalledTimes(1);

      // EXISTS 子查询嵌入主查询且携带 lastStatus 参数
      const existsCall = taskQb.andWhere.mock.calls.find(([sql]: [string]) =>
        sql.startsWith("EXISTS ("),
      );
      expect(existsCall).toBeTruthy();
      expect(existsCall![0]).toBe("EXISTS (SELECT 1 FROM task_executions te)");
      expect(existsCall![1]).toEqual({ lastStatus: "failed" });

      // 最近一条子查询（createdAt DESC、tie-break id DESC、LIMIT 1）被嵌入 EXISTS
      expect(teQb.andWhere).toHaveBeenCalledWith(
        `te.id = (${te2Qb.getQuery()})`,
      );
      expect(te2Qb.orderBy).toHaveBeenCalledWith("te2.createdAt", "DESC");
      expect(te2Qb.addOrderBy).toHaveBeenCalledWith("te2.id", "DESC");
      expect(te2Qb.limit).toHaveBeenCalledWith(1);
      expect(te2Qb.where).toHaveBeenCalledWith("te2.taskId = task.id");
      // S8：合成行（G2 为「因上游失败而没跑」的下游补的 cancelled 行）**从未
      // 运行**，不能成为「最新执行」——否则 lastStatus=cancelled 会筛出「上次
      // 其实成功了」的任务。谓词落在取最新行的子查询（te2）上。
      expect(te2Qb.andWhere).toHaveBeenCalledWith("te2.synthetic = false");

      // where 基线：status != DELETED；缺省排序 createdAt DESC + 首页分页
      expect(taskQb.where).toHaveBeenCalledWith("task.status != :__deleted", {
        __deleted: "deleted",
      });
      expect(taskQb.orderBy).toHaveBeenCalledWith("task.createdAt", "DESC");
      // db-8：lastStatus 分支同样走 skip/take，排序必须补 id 决胜键（稳定全序），
      // 否则同一时刻创建的任务分页会重复/漏行。
      expect(taskQb.addOrderBy).toHaveBeenCalledWith("task.id", "DESC");
      expect(taskQb.skip).toHaveBeenCalledWith(0);
      expect(taskQb.take).toHaveBeenCalledWith(10);

      expect(result).toHaveProperty("total", 1);
    });

    it("P2-18: QB 分支逐项镜像其余过滤项（显式 status 覆盖基线 / ILIKE / default 项目 OR 语义 / sortBy）", async () => {
      const { taskQb } = stubLastStatusQb();

      await service.findAll({
        page: 2,
        pageSize: 5,
        lastStatus: "success",
        status: "active",
        name: "备份",
        runtime: "python",
        applicationId: "app-1",
        triggerType: "cron",
        projectId: "default",
        sortBy: "name",
        sortOrder: "asc",
      } as any);

      // 显式 status 精确等值替换 !=deleted 基线（镜像 where.status = p.status）
      expect(taskQb.where).toHaveBeenCalledTimes(1);
      expect(taskQb.where).toHaveBeenCalledWith("task.status = :__status", {
        __status: "active",
      });
      expect(taskQb.andWhere).toHaveBeenCalledWith("task.name ILIKE :__name", {
        __name: "%备份%",
      });
      expect(taskQb.andWhere).toHaveBeenCalledWith(
        "task.runtime = :__runtime",
        { __runtime: "python" },
      );
      // FEAT-TRIGGER-FILTER：本分支不复用 buildTaskListWhere（手写 qb 镜像），
      // 故 triggerType 必须在这里也有一条——漏了就是「lastStatus + 触发方式」
      // 组合静默丢失触发方式过滤。
      expect(taskQb.andWhere).toHaveBeenCalledWith(
        "task.triggerType = :__triggerType",
        { __triggerType: "cron" },
      );
      expect(taskQb.andWhere).toHaveBeenCalledWith(
        "task.applicationId = :__applicationId",
        { __applicationId: "app-1" },
      );
      // AUTH-01 "default"：未分配行 + 默认项目行一起命中
      expect(taskQb.andWhere).toHaveBeenCalledWith(
        "(task.projectId IS NULL OR task.projectId = :__defaultPid)",
        expect.objectContaining({ __defaultPid: expect.any(String) }),
      );
      // F-03 排序映射 + 方向归一 + 分页
      expect(taskQb.orderBy).toHaveBeenCalledWith("task.name", "ASC");
      expect(taskQb.skip).toHaveBeenCalledWith(5);
      expect(taskQb.take).toHaveBeenCalledWith(5);
    });

    describe("软删中间态读面兜底（status=DELETED + deletedAt=NULL 不外泄）", () => {
      it("OFFSET 分支：?status=deleted 不得用精确等值命中中间态行", async () => {
        taskRepo.findAndCount.mockResolvedValue([[], 0]);
        await service.findAll({
          page: 1,
          pageSize: 10,
          status: TaskStatus.DELETED,
        } as any);
        const { where } = taskRepo.findAndCount.mock.calls[0][0];
        // status 是非空列，IsNull() 恒不命中 ⇒ 中间态行进不了结果集与 total
        expect(where.status).toEqual(
          expect.objectContaining({ type: "isNull" }),
        );
      });

      it("lastStatus 分支：显式 status=deleted 走恒假谓词，不得精确等值命中", async () => {
        const { taskQb } = stubLastStatusQb();
        await service.findAll({
          page: 1,
          pageSize: 10,
          lastStatus: "success",
          status: TaskStatus.DELETED,
        } as any);
        expect(taskQb.where).not.toHaveBeenCalledWith(
          "task.status = :__status",
          { __status: TaskStatus.DELETED },
        );
        expect(taskQb.where).toHaveBeenCalledWith(
          "task.status = :__deleted AND task.status != :__deleted",
          { __deleted: TaskStatus.DELETED },
        );
      });
    });

    it("P2-18 沿革：fields=lastStatus（幽灵列）现在直接 400", async () => {
      taskRepo.findAndCount.mockResolvedValue([[], 0]);
      await expect(
        service.findAll({ page: 1, pageSize: 10, fields: "lastStatus" } as any),
      ).rejects.toThrow(BadRequestException);
      // 幽灵列请求不应触达任何查询
      expect(taskRepo.findAndCount).not.toHaveBeenCalled();
    });

    // FEAT-TASK-SEARCH：q 在 QB 分支（lastStatus 路径）必须与 findAndCount
    // 分支逐项镜像——否则"带 lastStatus 筛选时搜索框按描述搜不到"会成为一个
    // 只在特定筛选组合下复现的隐蔽缺陷。
    it("FEAT-TASK-SEARCH: q 在 QB 分支生成带括号的 name OR description", async () => {
      const { taskQb } = stubLastStatusQb();

      await service.findAll({
        page: 1,
        pageSize: 10,
        lastStatus: "failed",
        q: "备份",
      } as any);

      // 括号必须显式：不加会把 OR 右半边提到与前面所有 AND 同级，
      // 使其它筛选被短路（"搜索能用了，但筛选器失效"）。
      expect(taskQb.andWhere).toHaveBeenCalledWith(
        "(task.name ILIKE :__q OR task.description ILIKE :__q)",
        { __q: "%备份%" },
      );
    });

    it("FEAT-TASK-SEARCH: QB 分支的 q 同样转义 LIKE 元字符", async () => {
      const { taskQb } = stubLastStatusQb();

      await service.findAll({
        page: 1,
        pageSize: 10,
        lastStatus: "failed",
        q: "a_b",
      } as any);

      expect(taskQb.andWhere).toHaveBeenCalledWith(
        "(task.name ILIKE :__q OR task.description ILIKE :__q)",
        { __q: "%a\\_b%" },
      );
    });
  });

  // --------------------------------------------------------------------------
  // R49-A1（S2）：写面从"整行 save(快照)"改成"列级条件写"后，用例的观察点
  // 也跟着从 **save 的实体快照** 换成 **patch 里到底写了哪些列**。下面三个
  // 小工具是三组用例（update / updateGlue / R-01 secrets / R-03 守卫）共用
  // 的装配面，避免每条用例各写一套 QB 替身。
  // --------------------------------------------------------------------------
  /** 本次用例里所有列级写的 patch（按发生顺序）。 */
  const taskWrites = (): Array<Record<string, any>> =>
    (taskRepo as unknown as { updatePatches: Array<Record<string, any>> })
      .updatePatches;

  /**
   * 让**列级写**失败（撞唯一索引等）。旧用例把这层挂在 taskRepo.save 上；
   * 写面不再是 save 之后，失败必须从 `queryBuilder().update()...execute()` 抛。
   */
  const failTaskWrite = (err: unknown): void => {
    taskRepo.createQueryBuilder.mockImplementation((() => {
      const qb: any = {
        update: jest.fn(() => qb),
        set: jest.fn(() => qb),
        where: jest.fn(() => qb),
        andWhere: jest.fn(() => qb),
        execute: jest.fn(async () => {
          throw err;
        }),
        getMany: jest.fn(async () => []),
        getRawOne: jest.fn(async () => ({ maxNum: 0 })),
      };
      return qb;
    }) as never);
  };

  /**
   * 依赖别名刷新走 taskRepo 的**读侧** QB（createQueryBuilder("task")）。列级写
   * 之后，同一个 createQueryBuilder 既服务写也服务这次读，故按别名参数分派：
   * 带别名 → 读侧替身（返回给定行）；不带 → 默认（写）替身。
   */
  const givenAliasReadQb = (rows: unknown[]) => {
    // 注意取的是**原实现**（不是 mock 本身）：mockImplementation 会替换同一个
    // mock 的实现，若在这里再调用 taskRepo.createQueryBuilder() 会自递归
    // （RangeError: Maximum call stack size exceeded）。
    const writeQbFactory = taskRepo.createQueryBuilder.getMockImplementation();
    const aliasQb = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(rows),
    };
    taskRepo.createQueryBuilder.mockImplementation(((alias?: string) =>
      alias ? (aliasQb as never) : writeQbFactory!()) as never);
    return aliasQb;
  };

  /** 同上，但读侧 QB 直接抛错（best-effort 用例）。 */
  const givenAliasReadThrows = (err: Error): void => {
    const writeQbFactory = taskRepo.createQueryBuilder.getMockImplementation();
    taskRepo.createQueryBuilder.mockImplementation(((alias?: string) => {
      if (alias) throw err;
      return writeQbFactory!();
    }) as never);
  };

  describe("update", () => {
    it("writes only the DTO columns and re-schedules active tasks", async () => {
      const task = { id: "1", name: "old", status: TaskStatus.ACTIVE };
      taskRepo.findOne.mockResolvedValue(task);
      await service.update("1", { name: "new" } as any);
      // R49-A1：写的是**列级 patch**（name + 库时钟 updatedAt），不是整行快照
      expect(taskWrites()[0]).toMatchObject({ name: "new" });
      expect(taskWrites()[0]).not.toHaveProperty("status");
      expect(taskRepo.save).not.toHaveBeenCalled();
      expect(schedulerService.stop).toHaveBeenCalledWith("1");
      expect(schedulerService.scheduleOne).toHaveBeenCalled();
    });

    it("P2-B-2：fencingToken 存在 ⇒ 列级写追加 resource_lease EXISTS 谓词", async () => {
      const task = { id: "1", name: "old", status: TaskStatus.ACTIVE };
      taskRepo.findOne.mockResolvedValue(task);

      await service.update("1", { name: "new" } as any, null, "42");

      const results = taskRepo.createQueryBuilder.mock.results;
      const qb = results
        .map((r) => r.value as { andWhere: jest.Mock })
        .find((candidate) =>
          candidate.andWhere.mock.calls.some(([sql]) =>
            String(sql).includes('FROM "resource_lease"'),
          ),
        );
      expect(qb).toBeDefined();
      expect(qb!.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('EXISTS (SELECT 1 FROM "resource_lease"'),
        { leaseResourceKey: "task:1", leaseFencingToken: "42" },
      );
    });

    it("P2-B-2：fencingToken 存在且列级写 0 行 ⇒ 409 RESOURCE_LEASE_FENCED", async () => {
      const task = { id: "1", name: "old", status: TaskStatus.ACTIVE };
      taskRepo.findOne.mockResolvedValue(task);
      const qb: Record<string, jest.Mock> = {
        update: jest.fn(() => qb),
        set: jest.fn(() => qb),
        where: jest.fn(() => qb),
        andWhere: jest.fn(() => qb),
        execute: jest.fn(async () => ({ affected: 0 })),
      };
      taskRepo.createQueryBuilder.mockReturnValue(qb as never);

      await expect(
        service.update("1", { name: "new" } as any, null, "42"),
      ).rejects.toMatchObject({ errorCode: "RESOURCE_LEASE_FENCED" });
    });

    // FEAT-RENAME：任务名创建后可修改（此前前端 `disabled={isEdit}` 把改名
    // 彻底锁死，后端其实一直支持）。放开后必须补齐三件事：撞唯一索引的可读
    // 409、以及改名后刷新引用方的依赖显示名 key。
    describe("FEAT-RENAME — 任务改名", () => {
      it("改名成功时落库新名（后端本就支持，此前仅前端禁用）", async () => {
        const task = { id: "1", name: "旧名", status: TaskStatus.ACTIVE };
        taskRepo.findOne.mockResolvedValue(task);
        const saved = await service.update("1", { name: "新名" } as any);
        expect(saved.name).toBe("新名");
        // 只写 name 一列（+ 库时钟）——name 之外一律不碰
        expect(taskWrites()[0]).toMatchObject({ name: "新名" });
        expect(taskWrites()[0]).not.toHaveProperty("status");
        expect(taskRepo.save).not.toHaveBeenCalled();
      });

      it("改名撞 idx_tasks_name_unique → 409，文案点明重名且提示回收站占用", async () => {
        const task = { id: "1", name: "旧名", status: TaskStatus.ACTIVE };
        taskRepo.findOne.mockResolvedValue(task);
        const violation = new QueryFailedError("INSERT", [], new Error("dup"));
        (violation as any).code = "23505";
        (violation as any).constraint = "idx_tasks_name_unique";
        failTaskWrite(violation);

        await expect(
          service.update("1", { name: "已存在的名" } as any),
        ).rejects.toThrow(ConflictException);
        await expect(
          service.update("1", { name: "已存在的名" } as any),
        ).rejects.toThrow(/已存在同名任务/);
      });

      it("撞其它唯一约束时不误报为任务名冲突（透传原错误）", async () => {
        const task = { id: "1", name: "旧名", status: TaskStatus.ACTIVE };
        taskRepo.findOne.mockResolvedValue(task);
        const violation = new QueryFailedError("INSERT", [], new Error("pk"));
        (violation as any).code = "23505";
        (violation as any).constraint = "PK_ tasks_id";
        failTaskWrite(violation);

        await expect(
          service.update("1", { name: "新名" } as any),
        ).rejects.toThrow(QueryFailedError);
      });

      it("改名后刷新引用方 dependencies 的显示名 key（value=id 语义不变）", async () => {
        const task = { id: "up-1", name: "旧名", status: TaskStatus.ACTIVE };
        taskRepo.findOne.mockResolvedValue(task);
        (taskRepo as any).update = jest.fn().mockResolvedValue({ affected: 1 });

        const dependent = {
          id: "down-1",
          name: "下游",
          status: TaskStatus.ACTIVE,
          dependencies: { 旧名: "up-1" },
        };
        // R49-A1：写侧也走 createQueryBuilder，读侧（带别名）单独分派
        const qb = givenAliasReadQb([dependent]);

        await service.update("up-1", { name: "新名" } as any);

        // key 刷新为新名，value（语义位）恒为上游 id。
        // 断言走**列级 update** 而非整行 save——整行回写会把 select:false 的
        // webhookSecret 清成 NULL（本仓已有同型生产故障先例）。
        expect((taskRepo as any).update).toHaveBeenCalledWith(
          { id: "down-1" },
          { dependencies: { 新名: "up-1" } },
        );
        // 粗筛用 jsonb 包含判定，避免全表进内存
        expect(qb.andWhere).toHaveBeenCalledWith(
          "task.dependencies @> :probe",
          { probe: JSON.stringify({ 旧名: "up-1" }) },
        );
      });

      it("名字未变时不做任何依赖别名刷新（零副作用）", async () => {
        const task = { id: "up-1", name: "同名", status: TaskStatus.ACTIVE };
        taskRepo.findOne.mockResolvedValue(task);
        await service.update("up-1", { timeout: 60 } as any);
        // 写侧 QB 无别名；带别名调用只可能来自依赖别名刷新
        expect(taskRepo.createQueryBuilder).not.toHaveBeenCalledWith("task");
      });

      it("新名与既有别名 key 撞车时保留旧 key（宁可显示过时，不丢依赖关系）", async () => {
        const task = { id: "up-1", name: "旧名", status: TaskStatus.ACTIVE };
        taskRepo.findOne.mockResolvedValue(task);
        const updateSpy = jest.fn().mockResolvedValue({ affected: 1 });
        (taskRepo as any).update = updateSpy;

        const dependent = {
          id: "down-1",
          name: "下游",
          status: TaskStatus.ACTIVE,
          // 新名已被另一个 key 占用（指向别的任务）
          dependencies: { 旧名: "up-1", 新名: "other-id" },
        };
        givenAliasReadQb([dependent]);

        await service.update("up-1", { name: "新名" } as any);

        // 两条依赖关系都还在 → 直接跳过该行，不发生任何写
        expect(updateSpy).not.toHaveBeenCalled();
        expect(dependent.dependencies).toEqual({
          旧名: "up-1",
          新名: "other-id",
        });
      });

      it("依赖别名刷新失败不影响改名本身（best-effort）", async () => {
        const task = { id: "up-1", name: "旧名", status: TaskStatus.ACTIVE };
        taskRepo.findOne.mockResolvedValue(task);
        // 只让**读侧**（别名刷新）失败：写侧的列级写必须照常落库
        givenAliasReadThrows(new Error("qb boom"));

        await expect(
          service.update("up-1", { name: "新名" } as any),
        ).resolves.toBeDefined();
      });
    });

    // A4（第三轮审计·中）：乐观锁——expectedUpdatedAt 与行 updatedAt 不符
    // 时 409（信息含「请刷新后重试」），且绝不写库；缺省时行为零变化。
    it("A4: skips the optimistic-lock check when expectedUpdatedAt is absent (backward compat)", async () => {
      const task = {
        id: "1",
        name: "old",
        status: TaskStatus.ACTIVE,
        updatedAt: new Date("2026-10-01T08:00:00.000Z"),
      };
      taskRepo.findOne.mockResolvedValue(task);
      await expect(
        service.update("1", { name: "new" } as any),
      ).resolves.toBeDefined();
      expect(taskWrites()).toHaveLength(1);
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    it("A4: succeeds when expectedUpdatedAt matches the row updatedAt", async () => {
      const task = {
        id: "1",
        name: "old",
        status: TaskStatus.ACTIVE,
        updatedAt: new Date("2026-10-01T08:00:00.000Z"),
      };
      taskRepo.findOne.mockResolvedValue(task);
      await expect(
        service.update("1", {
          name: "new",
          expectedUpdatedAt: "2026-10-01T08:00:00.000Z",
        } as any),
      ).resolves.toBeDefined();
      // 检查字段消费即弃：不落实体、不进 patch。
      expect(taskWrites()[0]).not.toHaveProperty("expectedUpdatedAt");
    });

    it("A4: throws ConflictException (请刷新后重试) and writes nothing on a stale expectedUpdatedAt", async () => {
      const task = {
        id: "1",
        name: "old",
        status: TaskStatus.ACTIVE,
        updatedAt: new Date("2026-10-01T08:00:00.000Z"),
      };
      taskRepo.findOne.mockResolvedValue(task);
      await expect(
        service.update("1", {
          name: "new",
          expectedUpdatedAt: "2026-10-01T07:00:00.000Z",
        } as any),
      ).rejects.toThrow(/请刷新后重试/);
      await expect(
        service.update("1", {
          name: "new",
          expectedUpdatedAt: "2026-10-01T07:00:00.000Z",
        } as any),
      ).rejects.toThrow(ConflictException);
      // 409 必须发生在任何写路径之前。
      expect(taskWrites()).toHaveLength(0);
      expect(taskRepo.save).not.toHaveBeenCalled();
      expect(schedulerService.stop).not.toHaveBeenCalledWith("1");
    });

    it("stops scheduling for non-active tasks after update", async () => {
      const task = { id: "1", name: "old", status: TaskStatus.PAUSED };
      taskRepo.findOne.mockResolvedValue(task);
      await service.update("1", {} as any);
      expect(schedulerService.stop).toHaveBeenCalledWith("1");
      expect(schedulerService.scheduleOne).not.toHaveBeenCalled();
    });

    it("maps timeoutSeconds to timeout on update", async () => {
      const task = {
        id: "1",
        name: "old",
        status: TaskStatus.ACTIVE,
        timeout: 30,
      };
      taskRepo.findOne.mockResolvedValue(task);
      await service.update("1", { timeoutSeconds: 180 } as any);
      // timeoutSeconds 是 DTO 别名：落库只出现 timeout 一列
      expect(taskWrites()[0]).toMatchObject({ timeout: 180 });
      expect(taskWrites()[0]).not.toHaveProperty("timeoutSeconds");
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    it("persists DTO configuration fields, snapshots them, then reloads an active schedule", async () => {
      const task = {
        id: "1",
        name: "old",
        status: TaskStatus.ACTIVE,
        timeout: 30,
        glueSource: "old-source",
      };
      taskRepo.findOne.mockResolvedValue(task);

      await service.update("1", {
        name: "new",
        timeoutSeconds: 180,
        glueSource: "new-source",
      } as any);

      expect(taskWrites()[0]).toMatchObject({
        name: "new",
        timeout: 180,
        glueSource: "new-source",
      });
      expect(versionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: "1",
          snapshot: expect.objectContaining({
            name: "new",
            timeout: 180,
            glueSource: "new-source",
          }),
        }),
      );
      expect(schedulerService.stop).toHaveBeenCalledWith("1");
      expect(schedulerService.scheduleOne).toHaveBeenCalledWith(task);
    });
  });

  describe("updateGlue", () => {
    it("writes exactly the glue columns (R49-A1: 不再整行 save)", async () => {
      const task = {
        id: "1",
        name: "t",
        status: TaskStatus.ACTIVE,
        glueSource: "old",
        glueLanguage: "js",
        secrets: null,
      };
      taskRepo.findOne.mockResolvedValue(task);
      await service.updateGlue("1", "new-source", "python");
      expect(task.glueSource).toBe("new-source");
      expect(task.glueLanguage).toBe("python");
      // 只写这四列 + 库时钟；status/name 等快照列一律不参与
      expect(Object.keys(taskWrites()[0]).sort()).toEqual([
        "codeSource",
        "gitRepo",
        "glueLanguage",
        "glueSource",
        "updatedAt",
      ]);
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    it("skips language update when language is not provided", async () => {
      const task = { id: "1", glueSource: "old", glueLanguage: "js" };
      taskRepo.findOne.mockResolvedValue(task);
      await service.updateGlue("1", "new-source");
      expect(task.glueLanguage).toBe("js");
      // 缺省 = 不写该列（而不是把快照里的旧值写回去）
      expect(taskWrites()[0]).not.toHaveProperty("glueLanguage");
    });

    it("only changes GLUE fields, snapshots them, and does not reload scheduling", async () => {
      const task = {
        id: "1",
        name: "unchanged",
        status: TaskStatus.ACTIVE,
        glueSource: "old",
        glueLanguage: "js",
        timeout: 30,
      };
      taskRepo.findOne.mockResolvedValue(task);
      taskRepo.save.mockImplementation((t: any) => Promise.resolve(t));

      await (service.updateGlue as any)("1", "new-source", "python", {
        name: "ignored",
        timeout: 180,
      });

      expect(task).toEqual(
        expect.objectContaining({
          name: "unchanged",
          timeout: 30,
          glueSource: "new-source",
          glueLanguage: "python",
        }),
      );
      expect(versionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: "1",
          snapshot: expect.objectContaining({
            glueSource: "new-source",
            glueLanguage: "python",
          }),
        }),
      );
      expect(schedulerService.stop).not.toHaveBeenCalled();
      expect(schedulerService.scheduleOne).not.toHaveBeenCalled();
    });

    // ------------------------------------------------------------------------
    // P0（UX-AUDIT-2026-09-21 §P0-1）：空脚本写入必须被拒绝。
    //
    // 前端漏回填是触发器，**真正不可逆的是这里没有任何校验**：`t.glueSource =
    // source` 空串照收，同时还把 codeSource 改成 glue、gitRepo 置 null。写入后
    // 任务进入一个自相矛盾的状态——声明"代码来源是 glue"但没有代码，而执行器
    // 侧 `if (glueSource)` 对空串为假 → 整个 glue 分支被跳过 → 任务静默改用
    // entrypoint（main.py/index.js）执行，用户的内联脚本既没跑、也找不回来。
    //
    // 控制器端点（task.controller.ts:517）收的是裸内联类型、无 class-validator
    // DTO，故 CLI/MCP/curl 同样能把脚本清空——防线只能设在 service 层。
    // ------------------------------------------------------------------------
    it("拒绝空脚本（前端漏回填/CLI 误传都不得清空用户代码）", async () => {
      const task = {
        id: "1",
        glueSource: "print('real')",
        glueLanguage: "python",
        gitRepo: "git@github.com:acme/repo.git",
      };
      taskRepo.findOne.mockResolvedValue(task);
      taskRepo.save.mockImplementation((t: any) => Promise.resolve(t));

      await expect(service.updateGlue("1", "")).rejects.toThrow(/不能为空/);
      // 反证核心：拒绝必须发生在任何赋值之前——脚本与来源都保持原样
      expect(task.glueSource).toBe("print('real')");
      expect(task.gitRepo).toBe("git@github.com:acme/repo.git");
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    it("拒绝纯空白脚本（只输入空格/换行同样无代码，不得覆盖）", async () => {
      const task = {
        id: "1",
        glueSource: "print('real')",
        glueLanguage: "python",
      };
      taskRepo.findOne.mockResolvedValue(task);
      taskRepo.save.mockImplementation((t: any) => Promise.resolve(t));

      await expect(service.updateGlue("1", "   \n\t  ")).rejects.toThrow(
        /不能为空/,
      );
      expect(task.glueSource).toBe("print('real')");
      expect(taskRepo.save).not.toHaveBeenCalled();
    });
  });

  // ==========================================================================
  // R-01（P0）：写路径掩码回写回归。findOne 返回的脱敏副本（{"KEY":"******"}）
  // 一旦被 save 回库，真实 secrets 被字面量掩码不可逆覆盖——任何不带 secrets
  // 的 PATCH / updateGlue / rollback 都会触发。修复后写路径一律走 findByIdRaw
  //（RAW 行），响应面再经 maskSecretsForResponse 统一脱敏。
  // 有效性前提：SEC-02 降级桩下 maskForResponse 与 key 无关、仍产出掩码
  //（maskSecretsObject 是纯形状变换）——因此旧实现（findOne → save）在下列
  // 「落库值 == RAW 原值」断言下必红。
  // ==========================================================================
  describe("R-01: 写路径 RAW 取数（脱敏副本不得回写库）", () => {
    const RAW_SECRETS = { API_KEY: "raw-cipher-or-plain-value" };
    const MASKED = { API_KEY: "******" };
    /** 多键场景的读面掩码（SEC-02 续的掩码回传用例）。 */
    const MASKED_FEISHU = {
      FEISHU_APP_ID: "******",
      FEISHU_APP_SECRET: "******",
    };

    /**
     * R49-A1（S2）：写面改成**列级条件写**后，R-01 的问题从"整行回写时掩码
     * 覆盖了真实凭据"变成更结构化的形态——**不带 secrets 的 PATCH 根本不会把
     * secrets 列放进 patch**。于是这里盯的不再是 save 的入参实体，而是 patch
     * 里有没有 secrets 这一列、有的话值是什么（"落库要写的列值"）。
     */
    it("update：PATCH 不带 secrets → 该列不进 patch（掩码回写在结构上不复存在），响应仍脱敏", async () => {
      const task = {
        id: "1",
        name: "old",
        status: TaskStatus.PAUSED,
        secrets: { ...RAW_SECRETS },
      };
      taskRepo.findOne.mockResolvedValue(task);

      const result: any = await service.update("1", { name: "new" } as any);

      expect(taskWrites()).toHaveLength(1);
      // 不带就不写：该列连"写回同一值"的机会都没有（比"写了但值对"更强）
      expect(taskWrites()[0]).not.toHaveProperty("secrets");
      expect(taskWrites()[0]).toMatchObject({ name: "new" });
      expect(taskRepo.save).not.toHaveBeenCalled();
      // 响应面契约保持：HTTP 返回体仍是掩码形态（明文/密文不外泄）
      expect(result.secrets).toEqual(MASKED);
    });

    it("update：PATCH 显式带 secrets → 新值生效（降级桩明文透传落库）", async () => {
      const task = {
        id: "1",
        name: "old",
        status: TaskStatus.PAUSED,
        secrets: { ...RAW_SECRETS },
      };
      taskRepo.findOne.mockResolvedValue(task);

      const result: any = await service.update("1", {
        secrets: { API_KEY: "brand-new-value" },
      } as any);

      expect(taskWrites()[0].secrets).toEqual({ API_KEY: "brand-new-value" });
      expect(taskWrites()[0].secrets).not.toEqual(RAW_SECRETS);
      expect(result.secrets).toEqual(MASKED);
    });

    it("updateGlue：只改 GLUE 字段 → secrets 列不进 patch（非掩码）", async () => {
      const task = {
        id: "1",
        name: "t",
        glueSource: "old",
        secrets: { ...RAW_SECRETS },
      };
      taskRepo.findOne.mockResolvedValue(task);

      const result: any = await service.updateGlue("1", "new-source", "python");

      expect(taskWrites()).toHaveLength(1);
      expect(taskWrites()[0].glueSource).toBe("new-source");
      // 本方法不碰 secrets：不含该列 = 库里真实值原样保留（不可能是掩码）
      expect(taskWrites()[0]).not.toHaveProperty("secrets");
      expect(result.secrets).toEqual(MASKED);
    });

    // R63-A1（ADR-026 规则 4）：写面从 `manager.save(Task, task)`（整行回写）改成
    // 单列条件写。R-01 的结论不变、且更彻底：写面不再消费实体，掩码副本**结构上**
    // 无从落库（此前靠"取数是 RAW"这一个前提兜着）。
    it("rollback：只写 gitCommit 一列（不再整行 save）→ secrets 列永不参与写入", async () => {
      const task = {
        id: "1",
        name: "test",
        gitCommit: "old-sha",
        params: {},
        secrets: { ...RAW_SECRETS },
      };
      taskRepo.findOne.mockResolvedValue(task);
      const updates: Array<{
        criteria: Record<string, any>;
        patch: Record<string, any>;
      }> = [];
      const persisted: Array<Record<string, any>> = [];
      dataSource.transaction.mockImplementation((fn: any) =>
        fn({
          // R63-A1: 任务行 = 列级条件写（update）；执行行 = save(create(...))
          update: jest.fn(async (_t: unknown, criteria: any, patch: any) => {
            updates.push({ criteria, patch });
            return { affected: 1 };
          }),
          save: jest.fn(async (...args: any[]) => {
            const row = args[args.length - 1];
            if (row && typeof row === "object") {
              persisted.push(JSON.parse(JSON.stringify(row)));
            }
            return row;
          }),
          create: jest.fn().mockReturnValue({ id: "rb-exec" }),
        }),
      );

      await service.rollback("1", { gitCommit: "new-sha" });

      expect(updates).toHaveLength(1);
      expect(updates[0].patch).toEqual({ gitCommit: "new-sha" });
      expect(updates[0].criteria).toMatchObject({ id: "1" });
      // 事务里只有一次 save：插入执行行
      expect(persisted).toHaveLength(1);
      expect(persisted[0].id).toBe("rb-exec");
      // secrets 列（无论 RAW 还是掩码）都不在 patch 里
      expect(updates[0].patch).not.toHaveProperty("secrets");
    });

    // ------------------------------------------------------------------------
    // SEC-02 续（生产故障）：PATCH 的**逐键合并**。
    //
    // R-01 拦住的是"服务端自己把读面副本写回库"；本条拦的是**客户端**把读面
    // 掩码回传：控制台必须显示既有键（否则用户以为平台没生效而反复重配），看到
    // 的就是 `******`——整体替换语义下，用户"只改超时"的保存会把掩码当真实凭据
    // 落库，真实值不可逆损毁，而 UI 上键还在、任务报「缺少飞书凭证」（本故障）。
    // ------------------------------------------------------------------------
    it("update：PATCH 回传读面掩码 → 库里真实值原样保留（不落掩码）", async () => {
      const task = {
        id: "1",
        name: "old",
        status: TaskStatus.PAUSED,
        secrets: { FEISHU_APP_ID: "cli_real", FEISHU_APP_SECRET: "sec_real" },
      };
      taskRepo.findOne.mockResolvedValue(task);

      // 客户端把 GET 拿到的掩码对象一字不改地 PATCH 回来
      const result: any = await service.update("1", {
        name: "new",
        secrets: { FEISHU_APP_ID: "******", FEISHU_APP_SECRET: "******" },
      } as any);

      expect(taskWrites()[0].secrets).toEqual({
        FEISHU_APP_ID: "cli_real",
        FEISHU_APP_SECRET: "sec_real",
      });
      expect(Object.values(taskWrites()[0].secrets)).not.toContain("******");
      expect(result.secrets).toEqual(MASKED_FEISHU);
    });

    it("update：只提交一个新键 → 既有凭据不被删掉（键缺省 = 保留）", async () => {
      const task = {
        id: "1",
        name: "old",
        status: TaskStatus.PAUSED,
        secrets: { FEISHU_APP_ID: "cli_real" },
      };
      taskRepo.findOne.mockResolvedValue(task);

      await service.update("1", {
        secrets: { NEW_TOKEN: "brand-new" },
      } as any);

      expect(taskWrites()[0].secrets).toEqual({
        FEISHU_APP_ID: "cli_real",
        NEW_TOKEN: "brand-new",
      });
    });

    it("update：叶子 null → 删除该键；显式整体 null → 清空全部", async () => {
      const task = {
        id: "1",
        name: "old",
        status: TaskStatus.PAUSED,
        secrets: { A: "a", B: "b" },
      };
      taskRepo.findOne.mockResolvedValue(task);

      await service.update("1", { secrets: { A: null } } as any);
      expect(taskWrites()[0].secrets).toEqual({ B: "b" });

      taskRepo.findOne.mockResolvedValue({
        ...task,
        secrets: { A: "a", B: "b" },
      });
      await service.update("1", { secrets: null } as any);
      expect(taskWrites()[1].secrets).toBeNull();
    });
  });

  describe("pause", () => {
    it("marks task as paused and stops scheduler", async () => {
      const task = { id: "1", status: TaskStatus.ACTIVE };
      taskRepo.findOne.mockResolvedValue(task);
      taskRepo.save.mockResolvedValue({ ...task, status: TaskStatus.PAUSED });
      const result = await service.pause("1");
      expect(schedulerService.stop).toHaveBeenCalledWith("1");
      expect(result.status).toBe(TaskStatus.PAUSED);
    });

    it("throws if task is already paused", async () => {
      const task = { id: "1", status: TaskStatus.PAUSED };
      taskRepo.findOne.mockResolvedValue(task);
      await expect(service.pause("1")).rejects.toThrow(BadRequestException);
      expect(schedulerService.stop).not.toHaveBeenCalled();
    });
  });

  describe("resume", () => {
    it("marks task as active and re-schedules", async () => {
      const task = { id: "1", status: TaskStatus.PAUSED };
      taskRepo.findOne.mockResolvedValue(task);
      taskRepo.save.mockResolvedValue({ ...task, status: TaskStatus.ACTIVE });
      const result = await service.resume("1");
      expect(schedulerService.scheduleOne).toHaveBeenCalled();
      expect(result.status).toBe(TaskStatus.ACTIVE);
    });

    it("throws if task is not paused", async () => {
      const task = { id: "1", status: TaskStatus.ACTIVE };
      taskRepo.findOne.mockResolvedValue(task);
      await expect(service.resume("1")).rejects.toThrow(BadRequestException);
      expect(schedulerService.scheduleOne).not.toHaveBeenCalled();
    });
  });

  describe("remove", () => {
    it("soft-deletes task and stops scheduler", async () => {
      const task = { id: "1", status: TaskStatus.ACTIVE };
      taskRepo.findOne.mockResolvedValue(task);
      taskRepo.save.mockResolvedValue({ ...task, status: TaskStatus.DELETED });
      const result = await service.remove("1");
      expect(schedulerService.stop).toHaveBeenCalledWith("1");
      expect(result).toEqual({ deleted: true });
    });

    it("writes the TypeORM soft-delete column on removal (DB-001)", async () => {
      const task = {
        id: "1",
        name: "t",
        timeout: 30,
        status: TaskStatus.ACTIVE,
        deletedAt: null,
      };
      taskRepo.findOne.mockResolvedValue(task);
      await service.remove("1");
      // status='deleted'（业务标记）与 deletedAt（@DeleteDateColumn）并存：
      // raw query 依赖 status，TypeORM find 依赖 deletedAt
      //
      // R49-A1：第一步是**条件状态写**（只写 status 一列，不是整行 save），
      // 第二步才是独立的 softDelete。
      expect(Object.keys(taskWrites()[0]).sort()).toEqual([
        "status",
        "updatedAt",
      ]);
      expect(taskWrites()[0].status).toBe(TaskStatus.DELETED);
      expect(taskRepo.save).not.toHaveBeenCalled();
      expect(taskRepo.softDelete).toHaveBeenCalledWith("1");
    });

    it("SOFTDEL-TX-01: 两步走同一事务；softDelete 抛错⇒整事务回滚，status 不是 DELETED", async () => {
      const task = {
        id: "tx-1",
        name: "t",
        status: TaskStatus.ACTIVE,
        deletedAt: null,
      };
      taskRepo.findOne.mockResolvedValue(task);

      // 模拟 DB 事务语义：写先落到 working 副本，仅回调正常返回才提交到
      // committed；任一步抛错则 working 被丢弃（= rollback）。
      const committed: Record<string, any> = { ...task };
      let working: Record<string, any> = { ...committed };
      let statusWrites = 0;
      let softDeleteWrites = 0;
      const txTaskRepo = {
        createQueryBuilder: jest.fn(() => {
          let patch: Record<string, unknown> | null = null;
          const qb: Record<string, jest.Mock> = {
            update: jest.fn().mockReturnThis(),
            set: jest.fn((p: Record<string, unknown>) => {
              patch = p;
              return qb;
            }),
            where: jest.fn().mockReturnThis(),
            andWhere: jest.fn().mockReturnThis(),
            execute: jest.fn(async () => {
              statusWrites += 1;
              if (patch) Object.assign(working, patch);
              return { affected: 1 };
            }),
          };
          return qb;
        }),
        softDelete: jest.fn(async () => {
          softDeleteWrites += 1;
          working.deletedAt = new Date("2026-12-05T00:00:00.000Z");
          throw new Error("soft-delete boom (tx)");
        }),
      };
      let txEntered = false;
      dataSource.transaction.mockImplementation(async (fn: any) => {
        txEntered = true;
        working = { ...committed };
        try {
          const out = await fn({
            getRepository: jest.fn((target: unknown) =>
              target === Task ? txTaskRepo : makeRepo(),
            ),
          });
          Object.assign(committed, working); // commit 点：抛错走不到这里
          return out;
        } catch (err) {
          throw err; // rollback：working 丢弃，committed 原样保留
        }
      });

      await expect(service.remove("tx-1")).rejects.toThrow(
        "soft-delete boom (tx)",
      );

      // 边界证据：确实进了事务，且两步都打在事务 manager 的仓储上
      expect(txEntered).toBe(true);
      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(statusWrites).toBe(1);
      expect(softDeleteWrites).toBe(1);
      expect(taskRepo.softDelete).not.toHaveBeenCalled();
      expect(taskRepo.createQueryBuilder).not.toHaveBeenCalled();
      // 反证：整事务回滚，status 未写成 DELETED，deletedAt 也未被软删
      expect(committed.status).toBe(TaskStatus.ACTIVE);
      expect(committed.deletedAt).toBeNull();
      // 真事务里不再发补偿写（回滚交给 DB），否则会多一次 status UPDATE
      expect(txTaskRepo.createQueryBuilder).toHaveBeenCalledTimes(1);
    });
  });

  describe("trigger", () => {
    it("creates execution record and enqueues job", async () => {
      const task = {
        id: "1",
        name: "test",
        params: {},
        maxRetry: 3,
        retryDelay: 5,
        currentVersion: "v1",
        status: TaskStatus.ACTIVE,
      };
      const exec = { id: "exec-1", status: ExecutionStatus.PENDING };
      taskRepo.findOne.mockResolvedValue(task);
      dataSource.transaction.mockImplementation((fn: any) =>
        fn({
          create: jest.fn().mockReturnValue(exec),
          save: jest.fn().mockResolvedValue(exec),
        }),
      );
      const result = await service.trigger("1", {});
      expect(taskQueue.add).toHaveBeenCalledWith(
        "execute",
        { executionId: "exec-1" },
        // N2: enqueue options now always carry a normalized numeric priority
        // A4: 再经方向换算（BullMQ 越小越先出队）——默认 NORMAL(2) → 3
        // CORE-02: delay 带 ±20% 抖动——断言落在 [4000, 6000] 区间
        {
          attempts: 3,
          backoff: {
            type: "exponential",
            delay: expect.any(Number),
          },
          priority: 3,
        },
      );
      const opts = taskQueue.add.mock.calls[0][2];
      expect(opts.backoff.delay).toBeGreaterThanOrEqual(4_000);
      expect(opts.backoff.delay).toBeLessThanOrEqual(6_000);
      expect(Number.isInteger(opts.backoff.delay)).toBe(true);
      expect(result).toEqual(exec);
    });

    it("uses dto.params when provided", async () => {
      const task = {
        id: "1",
        name: "test",
        params: {},
        maxRetry: 3,
        retryDelay: 15,
        currentVersion: "v1",
        status: TaskStatus.ACTIVE,
      };
      const exec = {
        id: "exec-2",
        status: ExecutionStatus.PENDING,
        params: { override: true },
      };
      taskRepo.findOne.mockResolvedValue(task);
      dataSource.transaction.mockImplementation((fn: any) =>
        fn({
          create: jest.fn().mockReturnValue(exec),
          save: jest.fn().mockResolvedValue(exec),
        }),
      );
      await service.trigger("1", { params: { override: true } });
      expect(taskQueue.add).toHaveBeenCalled();
    });

    it("N-14: discard 闸门命中（同参在跑）→ 409 且不创建执行行", async () => {
      const task = {
        id: "1",
        name: "test",
        params: {},
        blockStrategy: "discard",
        status: TaskStatus.ACTIVE,
      };
      taskRepo.findOne.mockResolvedValue(task);
      mockedGate.mockResolvedValueOnce("skip");
      await expect(service.trigger("1", {})).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(dataSource.transaction).not.toHaveBeenCalled();
      expect(taskQueue.add).not.toHaveBeenCalled();
    });

    it("N-14: 闸门比较维度=生效参数（dto.params 覆盖后传入），hooks 带 kill/槽位出口", async () => {
      const task = {
        id: "1",
        name: "test",
        params: { orderId: "A" },
        blockStrategy: "cover_early",
        maxRetry: 1,
        retryDelay: 0,
        currentVersion: "v1",
        status: TaskStatus.ACTIVE,
      };
      const exec = { id: "exec-9", status: ExecutionStatus.PENDING };
      taskRepo.findOne.mockResolvedValue(task);
      const managerCreate = jest.fn().mockReturnValue(exec);
      dataSource.transaction.mockImplementation((fn: any) =>
        fn({ create: managerCreate, save: jest.fn().mockResolvedValue(exec) }),
      );
      mockedGate.mockResolvedValueOnce("proceed");
      await service.trigger("1", { params: { orderId: "B" } });
      const lastGateCall =
        mockedGate.mock.calls[mockedGate.mock.calls.length - 1];
      const [calledTask, calledParams, , hooks] = lastGateCall;
      // 异参触发：闸门拿到的是本次生效参数（B），任务维度带出 blockStrategy
      expect(calledParams).toEqual({ orderId: "B" });
      expect(calledTask.blockStrategy).toBe("cover_early");
      expect(hooks.notifyKill).toBeInstanceOf(Function);
      expect(hooks.releaseSlot).toBeInstanceOf(Function);
      // 行 params 与闸门比较同源
      expect(managerCreate.mock.calls[0][1].params).toEqual({ orderId: "B" });
    });

    it("N2: normalizes a hydrated PG string priority before queue.add", async () => {
      // Real-world shape from round-5 e2e: TypeORM hydrates the PG enum as
      // the string label 'normal'; BullMQ rejects non-integer priorities.
      const task = {
        id: "1",
        name: "test",
        params: {},
        maxRetry: 3,
        retryDelay: 5,
        priority: "normal",
        currentVersion: "v1",
        status: TaskStatus.ACTIVE,
      };
      const exec = { id: "exec-1", status: ExecutionStatus.PENDING };
      taskRepo.findOne.mockResolvedValue(task);
      dataSource.transaction.mockImplementation((fn: any) =>
        fn({
          create: jest.fn().mockReturnValue(exec),
          save: jest.fn().mockResolvedValue(exec),
        }),
      );

      await service.trigger("1", {});

      expect(taskQueue.add).toHaveBeenCalledWith(
        "execute",
        { executionId: "exec-1" },
        // A4: 'normal' 先归一化为 NORMAL(2)，再方向换算为 BullMQ 3。
        expect.objectContaining({ priority: 3 }),
      );
      expect(
        typeof (taskQueue.add.mock.calls[0][2] as { priority: number })
          .priority,
      ).toBe("number");
    });

    // ── 技术债 A 组（2026-10-01）·按原版本重放 ────────────────────────────
    it("REPLAY-PINNED: pins the requested version — exec.taskVersion records it and the job carries pinnedVersionId", async () => {
      const task = {
        id: "1",
        name: "test",
        params: {},
        maxRetry: 1,
        retryDelay: 0,
        currentVersion: "v3",
        status: TaskStatus.ACTIVE,
      };
      const exec = { id: "exec-1", status: ExecutionStatus.PENDING };
      taskRepo.findOne.mockResolvedValue(task);
      versionRepo.findOne.mockResolvedValue({
        id: "ver-9",
        taskId: "1",
        version: "v2",
        snapshot: { gitCommit: "abc123" },
      });
      let created: Record<string, unknown> | null = null;
      dataSource.transaction.mockImplementation((fn: any) =>
        fn({
          create: jest.fn((_cls: unknown, data: Record<string, unknown>) => {
            created = data;
            return exec;
          }),
          save: jest.fn().mockResolvedValue(exec),
        }),
      );

      await service.trigger("1", { version: 2 });

      // 定位的是 (taskId, v2)——「存在」与「属于该任务」由 where 一并保证
      expect(versionRepo.findOne).toHaveBeenCalledWith({
        where: { taskId: "1", version: "v2" },
      });
      // 执行记录 taskVersion 记钉定版本号（非 currentVersion "v3"）
      expect(created).not.toBeNull();
      expect(created!["taskVersion"]).toBe("v2");
      // job 数据携带版本行 id → processor 据此以快照覆盖派发载荷
      expect(taskQueue.add).toHaveBeenCalledWith(
        "execute",
        { executionId: "exec-1", pinnedVersionId: "ver-9" },
        expect.objectContaining({ attempts: 1 }),
      );
    });

    it("REPLAY-PINNED: returns 404 when the pinned version does not exist (no execution row, no enqueue)", async () => {
      const task = {
        id: "1",
        name: "test",
        params: {},
        maxRetry: 1,
        retryDelay: 0,
        currentVersion: "v3",
        status: TaskStatus.ACTIVE,
      };
      taskRepo.findOne.mockResolvedValue(task);
      versionRepo.findOne.mockResolvedValue(null);

      await expect(
        service.trigger("1", { version: 99 }),
      ).rejects.toBeInstanceOf(NotFoundException);
      // 校验前置于落库与入队——404 路径零副作用
      expect(taskQueue.add).not.toHaveBeenCalled();
    });

    it("REPLAY-PINNED: keeps legacy behavior when version is omitted (no version lookup, exact legacy job payload)", async () => {
      const task = {
        id: "1",
        name: "test",
        params: {},
        maxRetry: 1,
        retryDelay: 0,
        currentVersion: "v3",
        status: TaskStatus.ACTIVE,
      };
      const exec = { id: "exec-1", status: ExecutionStatus.PENDING };
      taskRepo.findOne.mockResolvedValue(task);
      dataSource.transaction.mockImplementation((fn: any) =>
        fn({
          create: jest.fn().mockReturnValue(exec),
          save: jest.fn().mockResolvedValue(exec),
        }),
      );

      await service.trigger("1", {});

      expect(versionRepo.findOne).not.toHaveBeenCalled();
      // 载荷与旧实现逐字节一致（既有用例的精确匹配断言同样钉住这一形态）
      expect(taskQueue.add).toHaveBeenCalledWith(
        "execute",
        { executionId: "exec-1" },
        expect.objectContaining({ attempts: 1 }),
      );
    });
  });

  describe("normalizeTaskPriority (N2)", () => {
    it("maps PG string labels case-insensitively to the numeric enum", () => {
      expect(normalizeTaskPriority("low")).toBe(1);
      expect(normalizeTaskPriority("normal")).toBe(2);
      expect(normalizeTaskPriority("NORMAL")).toBe(2);
      expect(normalizeTaskPriority("High")).toBe(3);
      expect(normalizeTaskPriority("critical")).toBe(4);
    });

    it("maps numeric and integer-string shapes to the numeric enum", () => {
      expect(normalizeTaskPriority(1)).toBe(1);
      expect(normalizeTaskPriority(4)).toBe(4);
      expect(normalizeTaskPriority("3")).toBe(3);
    });

    it("falls back to NORMAL(2) for unknown/missing/invalid values", () => {
      expect(normalizeTaskPriority(undefined)).toBe(2);
      expect(normalizeTaskPriority(null)).toBe(2);
      expect(normalizeTaskPriority(0)).toBe(2);
      expect(normalizeTaskPriority(99)).toBe(2);
      expect(normalizeTaskPriority("urgent")).toBe(2);
      expect(normalizeTaskPriority("")).toBe(2);
      expect(normalizeTaskPriority(true)).toBe(2);
      expect(Number.isInteger(normalizeTaskPriority("bogus"))).toBe(true);
    });
  });

  describe("getExecution", () => {
    it("returns execution when found", async () => {
      const exec = { id: "exec-1", status: ExecutionStatus.SUCCESS };
      execRepo.findOne.mockResolvedValue(exec);
      await expect(service.getExecution("exec-1")).resolves.toEqual(exec);
    });

    it("throws NotFoundException when not found", async () => {
      execRepo.findOne.mockResolvedValue(null);
      await expect(service.getExecution("missing")).rejects.toThrow(
        NotFoundException,
      );
    });

    it("constrains a task-scoped lookup by execution and task IDs", async () => {
      const exec = {
        id: "exec-1",
        taskId: "task-1",
        status: ExecutionStatus.SUCCESS,
      };
      execRepo.findOne.mockResolvedValue(exec);

      await expect(service.getExecution("exec-1", "task-1")).resolves.toEqual(
        exec,
      );
      expect(execRepo.findOne).toHaveBeenCalledWith({
        where: { id: "exec-1", taskId: "task-1" },
      });
    });

    it("returns NotFoundException when an execution belongs to another task", async () => {
      execRepo.findOne.mockResolvedValue(null);
      await expect(
        service.getExecution("exec-1", "other-task"),
      ).rejects.toThrow(NotFoundException);
      expect(execRepo.findOne).toHaveBeenCalledWith({
        where: { id: "exec-1", taskId: "other-task" },
      });
    });
  });

  describe("getAllExecutions", () => {
    it("returns paginated executions without filters", async () => {
      const execs = [
        { id: "e1", taskId: "t1", taskName: "Task One" },
        { id: "e2", taskId: "t1", taskName: "Task One" },
      ];
      const qbMock = {
        leftJoin: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        // PERF-03：getAllExecutions 现调用 .select(投影列)。
        select: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        // FIX-5.3: id DESC 决胜键
        addOrderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([execs, 2]),
        getRawAndEntities: jest.fn(),
        getCount: jest.fn(),
      };
      execRepo.createQueryBuilder.mockReturnValue(qbMock as any);
      const result = await service.getAllExecutions({ page: 1, pageSize: 10 });
      expect(result).toHaveProperty("total", 2);
      // R-21（DEFERRED-CROSS-SCOPE）: 双键保留，此处断言 canonical items
      expect(result.items).toHaveLength(2);
      // DB-003: 页查询只执行一次 getManyAndCount（不再 getRawAndEntities/getCount 双份开销）
      expect(qbMock.getManyAndCount).toHaveBeenCalledTimes(1);
      expect(qbMock.getRawAndEntities).not.toHaveBeenCalled();
      expect(qbMock.getCount).not.toHaveBeenCalled();
      // 行已有 taskName 时无 join、无回填查询
      expect(qbMock.leftJoin).not.toHaveBeenCalled();
      expect(taskRepo.find).not.toHaveBeenCalled();
    });

    it("backfills missing taskName with one batched query (DB-003)", async () => {
      const execs = [
        { id: "e1", taskId: "t1", taskName: null },
        { id: "e2", taskId: "t1", taskName: null },
        { id: "e3", taskId: "t2", taskName: "inline-name" },
      ];
      const qbMock = {
        // PERF-03：getAllExecutions 现调用 .select(投影列)，替身需支持链式。
        select: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        // FIX-5.3: id DESC 决胜键
        addOrderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([execs, 3]),
      };
      execRepo.createQueryBuilder.mockReturnValue(qbMock as any);
      taskRepo.find.mockResolvedValue([{ id: "t1", name: "Task One" }]);
      const result = await service.getAllExecutions({ page: 1, pageSize: 10 });
      // 一次批量 IN 查询补齐缺失的 taskName
      expect(taskRepo.find).toHaveBeenCalledTimes(1);
      const findArgs = taskRepo.find.mock.calls[0][0];
      expect(findArgs.select).toEqual({ id: true, name: true });
      expect(findArgs.where.id).toEqual(
        expect.objectContaining({ _value: ["t1"] }),
      );
      expect(result.items[0].taskName).toBe("Task One");
      expect(result.items[1].taskName).toBe("Task One");
      // 行自身已有 taskName 的不做回填覆盖
      expect(result.items[2].taskName).toBe("inline-name");
    });

    it("applies status and taskId filters", async () => {
      const qbMock = {
        leftJoin: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        // FIX-5.3: id DESC 决胜键
        addOrderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
      };
      execRepo.createQueryBuilder.mockReturnValue(qbMock as any);
      const result = await service.getAllExecutions({
        page: 1,
        pageSize: 10,
        status: "success",
        taskId: "task-1",
      });
      expect(result.total).toBe(0);
      // andWhere should have been called for status and taskId filters
      expect(qbMock.andWhere).toHaveBeenCalledWith(
        expect.stringContaining("status"),
        expect.objectContaining({ status: "success" }),
      );
      expect(qbMock.andWhere).toHaveBeenCalledWith(
        expect.stringContaining("taskId"),
        expect.objectContaining({ taskId: "task-1" }),
      );
    });

    it("applies taskName and executorAddress filters (taskName keeps the join for matching)", async () => {
      const qbMock = {
        leftJoin: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        // FIX-5.3: id DESC 决胜键
        addOrderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
      };
      execRepo.createQueryBuilder.mockReturnValue(qbMock as any);
      taskRepo.find.mockResolvedValue([]);

      await service.getAllExecutions({
        page: 1,
        pageSize: 10,
        taskName: "daily",
        executorAddress: "10.0.0.1",
      });

      expect(qbMock.andWhere).toHaveBeenCalledWith(
        expect.stringContaining("taskName"),
        expect.objectContaining({ taskName: "%daily%" }),
      );
      expect(qbMock.andWhere).toHaveBeenCalledWith(
        expect.stringContaining("executorAddress"),
        expect.objectContaining({ executorAddress: "%10.0.0.1%" }),
      );
      // 仅 taskName 过滤需要 join tasks 表
      expect(qbMock.leftJoin).toHaveBeenCalledWith(
        "tasks",
        "t",
        "t.id = e.taskId",
      );
    });

    // NETOPT-3⑤（API-09 第三落点）：getAllExecutions 的 taskName /
    // executorAddress 两个 ILIKE 此前直接 `%${input}%` 裸插值——ILIKE 里
    // `_` = 任意单字符、`%` = 任意字符：搜 `zhang_san` 会命中 `zhangXsan`、
    // 搜 `%` 命中全部行。搜索结果静默变宽，运维会据错误结果集得出错误
    // 结论。修法与审计面同款：escapeLikePattern 转义后按字面量匹配。
    it("NETOPT-3⑤: escapes LIKE metacharacters in taskName/executorAddress filters (no wildcard semantics)", async () => {
      const andWhere = jest.fn().mockReturnThis();
      const qbMock = {
        leftJoin: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        // FIX-5.3: id DESC 决胜键
        addOrderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        andWhere,
        getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
      };
      execRepo.createQueryBuilder.mockReturnValue(qbMock as any);

      await service.getAllExecutions({
        page: 1,
        pageSize: 10,
        taskName: "zhang_san",
        executorAddress: "10.0.0.%host_1",
      });

      expect(andWhere).toHaveBeenCalledWith(
        expect.stringContaining("taskName ILIKE"),
        expect.objectContaining({ taskName: "%zhang\\_san%" }),
      );
      expect(andWhere).toHaveBeenCalledWith(
        expect.stringContaining("executorAddress ILIKE"),
        expect.objectContaining({ executorAddress: "%10.0.0.\\%host\\_1%" }),
      );
      // 正常搜索词不被误伤（无元字符时原样透传）
      await service.getAllExecutions({
        page: 1,
        pageSize: 10,
        taskName: "nightly",
      });
      expect(andWhere).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ taskName: "%nightly%" }),
      );
    });

    it("NETOPT-3⑤: source guard — no bare `%${...}%` interpolation on the two ILIKE filters", () => {
      // 2026-11-04（T2-B4 第一刀）：`taskName`/`executorAddress` 两个 ILIKE 位已随
      // 「执行记录读面」搬进 `execution-read.collaborator.ts`，而本守卫仍只读
      // `task.service.ts` ⇒ 四字段只剩 `name`/`q` 有牙（判据空转）。
      // **并且它本来就是恒真的**：负向正则只搜「未修复的裸形态」，而代码早已改成
      // `escapeLikePattern(...)` ⇒ 恒无命中 ⇒ 看起来在查、实际查不到任何东西。
      // ⇒ 改多文件拼接 + **补正向断言**（少一个字段立刻红；把 escapeLikePattern
      //   误删回去也红）。删掉任一文件读取 ⇒ 该文件字段变"查不到" ⇒ 红，别简化掉。
      const FIELDS = ["taskName", "executorAddress", "name", "q"] as const;
      const BARE = /`%\$\{p\.(taskName|executorAddress|name|q)\}%`/g;
      const ESCAPED =
        /escapeLikePattern\(p\.(taskName|executorAddress|name|q)\)/g;
      const strip = (f: string) =>
        readFileSync(f, "utf-8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/^\s*\/\/.*$/gm, "");
      const src = ["task.service.ts", "execution-read.collaborator.ts"]
        .map((f) => strip(join(__dirname, "..", f)))
        .join("\n");
      // 负向：不得出现裸插值形态（缺陷形态）。
      expect(
        [...src.matchAll(BARE)]
          .map((m) => m[0])
          .filter((x) => !x.includes("escapeLikePattern(")),
      ).toEqual([]);
      // 正向：四个 ILIKE 位都必须以 escapeLikePattern(p.<field>) 形态存在。
      expect(
        [...new Set([...src.matchAll(ESCAPED)].map((m) => m[1]))].sort(),
      ).toEqual([...FIELDS].sort());
      // 有齿：负向正则命中旧写法 / 正向正则命中已修形态。
      expect([..."`%${p.taskName}%`".matchAll(BARE)].length).toBe(1);
      expect(
        [..."`%${escapeLikePattern(p.name)}%`".matchAll(ESCAPED)].length,
      ).toBe(1);
    });
  });

  describe("checkCircularDependency depth limit (TASK-007)", () => {
    /** 构造一条长依赖链：task-i 依赖 task-(i+1)，由 taskRepo.findOne 提供 */
    const setupDeepChain = (depth: number) => {
      taskRepo.findOne.mockImplementation(({ where }: any) => {
        const id = where?.id as string;
        if (!id?.startsWith("task-")) return Promise.resolve(null);
        const n = parseInt(id.slice(5), 10);
        if (Number.isNaN(n)) return Promise.resolve(null);
        return Promise.resolve({
          id,
          dependencies: n < depth ? { dep: `task-${n + 1}` } : {},
        });
      });
    };

    it("accepts a dependency chain within the depth limit", async () => {
      // 链长 63 < 64，不应抛错（模拟 60 层足够验证，避免无谓的findOne次数）
      setupDeepChain(60);
      // FIX-1.1: 写面先校验 value 是存在的任务 id（find 返回被依赖行）
      taskRepo.find.mockResolvedValue([{ id: "task-1" }]);
      const dto = {
        // R6 后 create 会先按 id 查重（withDeleted），链 mock 只对
        // "task-*" 返回行——用 UUID 形态的新任务 id 表示"主键未被占用"
        id: "550e8400-e29b-41d4-a716-446655440000",
        name: "deep-but-ok",
        dependencies: { dep: "task-1" },
      } as any;
      taskRepo.save.mockImplementation((t: any) => Promise.resolve(t));
      taskRepo.create.mockImplementation((t: any) => t);
      await expect(service.create(dto)).resolves.toBeDefined();
    });

    it("rejects an over-deep dependency chain with 'dependency chain too deep'", async () => {
      // 链长 200 >> 64：必须在有限深度截断，防止 N+1 DoS
      setupDeepChain(200);
      // FIX-1.1: value 存在性校验先行放行（find 返回被依赖行）
      taskRepo.find.mockResolvedValue([{ id: "task-1" }]);
      const dto = {
        id: "task-0",
        name: "too-deep",
        dependencies: { dep: "task-1" },
      } as any;
      await expect(service.create(dto)).rejects.toThrow("依赖链层级过深");
      // 截断生效：数据库查询次数远小于链长（深度上限 64 + 自检若干）
      expect(taskRepo.findOne.mock.calls.length).toBeLessThan(120);
    });

    it("rejects a wide dependency fan-out exceeding the visited-node cap", async () => {
      // 扇出 100 个互不相同的直接依赖：visited 集合超限即拒绝
      taskRepo.findOne.mockResolvedValue({ id: "x", dependencies: {} });
      const dependencies: Record<string, string> = {};
      for (let i = 0; i < 100; i++) dependencies[`k${i}`] = `dep-task-${i}`;
      // FIX-1.1: value 存在性校验按 In(values) 批查放行全部 100 个 id
      taskRepo.find.mockResolvedValue(
        Object.values(dependencies).map((id) => ({ id })),
      );
      const dto = { id: "task-0", name: "too-wide", dependencies } as any;
      await expect(service.create(dto)).rejects.toThrow("依赖链层级过深");
    });

    it("still detects a genuine cycle quickly", async () => {
      taskRepo.findOne.mockImplementation(({ where }: any) => {
        const id = where?.id as string;
        // a -> b -> c -> b（环）
        if (id === "task-b")
          return Promise.resolve({ id, dependencies: { dep: "task-c" } });
        if (id === "task-c")
          return Promise.resolve({ id, dependencies: { dep: "task-b" } });
        return Promise.resolve(null);
      });
      // FIX-1.1: value 存在性校验先行放行
      taskRepo.find.mockResolvedValue([{ id: "task-b" }]);
      const dto = {
        id: "task-a",
        name: "cycle",
        dependencies: { dep: "task-b" },
      } as any;
      await expect(service.create(dto)).rejects.toThrow("检测到循环依赖");
    });
  });

  describe("SSE log stream concurrency limits (TASK-008)", () => {
    const flushableExec = { id: "exec-1", status: ExecutionStatus.SUCCESS };

    it("allows up to the per-execution limit and rejects the (N+1)th with 503", async () => {
      execRepo.findOne.mockResolvedValue(flushableExec);

      const releases = [
        service.acquireSseSlot("exec-1"),
        service.acquireSseSlot("exec-1"),
        service.acquireSseSlot("exec-1"),
        service.acquireSseSlot("exec-1"),
      ];
      // 默认单 execution 上限 4：第 5 个必须被拒绝
      expect(() => service.acquireSseSlot("exec-1")).toThrow(
        ServiceUnavailableException,
      );

      // 释放后可再次占用
      releases[0]();
      const again = service.acquireSseSlot("exec-1");
      expect(typeof again).toBe("function");
      releases.slice(1).forEach((r) => r());
      again();
    });

    it("rejects streams beyond the global limit with 503", async () => {
      execRepo.findOne.mockResolvedValue(flushableExec);
      const releases: Array<() => void> = [];
      // 全局上限默认 64：占满 64 个不同 execution 的连接
      for (let i = 0; i < 64; i++) {
        releases.push(service.acquireSseSlot(`exec-${i}`));
      }
      expect(() => service.acquireSseSlot("exec-x")).toThrow(
        ServiceUnavailableException,
      );
      // 释放一个后可再占用
      releases[0]();
      const r = service.acquireSseSlot("exec-x");
      r();
      releases.slice(1).forEach((rel) => rel());
    });

    // 可观测性补齐轮：拒绝计数只在超限抛 503 路径记录，成功占用不计数。
    it("counts rejected streams to autoflow_sse_streams_rejected_total", () => {
      const releases: Array<() => void> = [
        service.acquireSseSlot("exec-cnt"),
        service.acquireSseSlot("exec-cnt"),
        service.acquireSseSlot("exec-cnt"),
        service.acquireSseSlot("exec-cnt"),
      ];
      expect(runtimeCount("autoflow_sse_streams_rejected_total")).toBe(0);
      expect(() => service.acquireSseSlot("exec-cnt")).toThrow(
        ServiceUnavailableException,
      );
      expect(runtimeCount("autoflow_sse_streams_rejected_total")).toBe(1);
      releases.forEach((rel) => rel());
    });

    // BUG-05：活跃流 gauge（瞬时值）——占用/释放两点同步写快照。
    it("tracks autoflow_sse_streams_active/limit gauges across acquire and release", () => {
      resetRuntimeGauges();
      const gauge = (name: string): number =>
        getRuntimeGaugesSnapshot().get(name as never) ?? 0;

      const r1 = service.acquireSseSlot("exec-g1");
      const r2 = service.acquireSseSlot("exec-g2");
      expect(gauge("autoflow_sse_streams_active")).toBe(2);
      expect(gauge("autoflow_sse_streams_limit")).toBe(64);

      r1();
      expect(gauge("autoflow_sse_streams_active")).toBe(1);
      r2();
      expect(gauge("autoflow_sse_streams_active")).toBe(0);
      resetRuntimeGauges();
    });

    // OBS3-03（第 3 轮观测审计）：从未开过日志流的副本也必须有 limit series，
    // 否则容量告警 Σ(active)/Σ(limit) 的分母缺副本、占用率被放大。
    it("OBS3-03: publishes active/limit gauges at module init (no stream opened)", () => {
      resetRuntimeGauges();
      const gauge = (name: string): number =>
        getRuntimeGaugesSnapshot().get(name as never) ?? 0;

      service.onModuleInit();

      expect(gauge("autoflow_sse_streams_limit")).toBe(64);
      expect(gauge("autoflow_sse_streams_active")).toBe(0);
      resetRuntimeGauges();
    });

    it("releases the slot when the stream ends normally", async () => {
      execRepo.findOne.mockResolvedValue(flushableExec);
      const send = jest.fn();
      const done = jest.fn();
      const controller = new AbortController();
      await service.streamExecutionLogs(
        "exec-1",
        send,
        done,
        controller.signal,
      );
      expect(done).toHaveBeenCalled();
      // 终态 flush 后计数应已归零：可再次满额占用
      const releases = [
        service.acquireSseSlot("exec-1"),
        service.acquireSseSlot("exec-1"),
        service.acquireSseSlot("exec-1"),
        service.acquireSseSlot("exec-1"),
      ];
      releases.forEach((r) => r());
      expect(() => service.acquireSseSlot("exec-1")).not.toThrow();
    });

    it("releases the slot when the stream aborts mid-poll", async () => {
      execRepo.findOne.mockResolvedValue({
        id: "exec-1",
        status: ExecutionStatus.RUNNING,
      });
      logLineRepo.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        // FIX-5.4: flush 链新增 take(2000) 单轮上限
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([]),
      } as any);
      const send = jest.fn();
      const done = jest.fn();
      const controller = new AbortController();
      const promise = service.streamExecutionLogs(
        "exec-1",
        send,
        done,
        controller.signal,
      );
      controller.abort();
      await promise;
      expect(done).toHaveBeenCalled();
      expect(() => service.acquireSseSlot("exec-1")).not.toThrow();
    });

    it("releases the slot when the stream throws", async () => {
      execRepo.findOne.mockRejectedValue(new Error("db down"));
      const send = jest.fn();
      const done = jest.fn();
      const controller = new AbortController();
      // flush() 内 findOne 抛错 → streamExecutionLogs 向上抛，但 finally 必须释放
      await expect(
        service.streamExecutionLogs("exec-1", send, done, controller.signal),
      ).rejects.toThrow("db down");
      expect(() => service.acquireSseSlot("exec-1")).not.toThrow();
    });
  });

  // rt-7：日志流轮询（flush）每次 findOne 此前取整行 task_executions——含
  // logs（text，回调上限 512KB）/result/params（jsonb）/aiAnalysis，而这些列
  // flush() 一个都不读。64 条并发流 × 1/5s~1/1s = 13-64 次/秒出库 + 进程内
  // 驻留。改为列级投影后单次返回 <200B。本用例钉死白名单本身（有人加回整行
  // 或漏掉 startTime 都会被这条用例抓到）。
  describe("rt-7: 日志流 flush 的 findOne 列级投影", () => {
    it("flush() 的 findOne 只投影白名单列，且不含 logs/result/params/aiAnalysis", async () => {
      execRepo.findOne.mockResolvedValue({
        id: "exec-1",
        status: ExecutionStatus.SUCCESS,
        taskId: "task-1",
        logStorage: "db",
        logObjectKey: null,
        startTime: new Date(),
      });
      logLineRepo.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([]),
      } as any);

      const controller = new AbortController();
      await service.streamExecutionLogs(
        "exec-1",
        jest.fn(),
        jest.fn(),
        controller.signal,
      );

      expect(execRepo.findOne).toHaveBeenCalled();
      const args = execRepo.findOne.mock.calls[0][0] as {
        where?: { id?: string };
        select?: Record<string, boolean>;
      };
      // where 语义不变（仍按执行 id 定位）
      expect(args.where).toEqual({ id: "exec-1" });
      // 必须显式投影——没有 select 就是回退到整行 SELECT
      expect(args.select).toBeDefined();
      const keys = Object.keys(args.select ?? {}).sort();
      // 白名单 = flush() 真正读到的列：status/taskId/logStorage/logObjectKey
      // + maybeNotifyTimeoutWarning 依存的 id（SETNX 锁键）/startTime（elapsed）
      expect(keys).toEqual([
        "id",
        "logObjectKey",
        "logStorage",
        "startTime",
        "status",
        "taskId",
      ]);
      // 负向断言：重型列一个都不许出现
      for (const heavy of [
        "logs",
        "result",
        "params",
        "artifacts",
        "aiAnalysis",
        "secrets",
      ]) {
        expect(keys).not.toContain(heavy);
      }
    });

    it("投影但仍保留超时预警所需的 startTime/id（漏选会让预警静默失效）", async () => {
      // 行为面佐证：预警判据 `if (!exec.startTime) return` 全靠这一列。
      // 这里用「投影后的行（含 startTime）」验证调用链没被投影打断。
      execRepo.findOne.mockResolvedValue({
        id: "exec-2",
        status: ExecutionStatus.RUNNING,
        taskId: "task-2",
        logStorage: "db",
        logObjectKey: null,
        startTime: new Date(Date.now() - 60_000),
      });
      // flush() 的预警观察点要求「非终态 + taskId + 任务行可查」三者齐备，
      // 故任务行必须可查（否则 `if (warnTaskCache.task)` 直接跳过，测不到）。
      taskRepo.findOne.mockResolvedValue({
        id: "task-2",
        name: "job",
        timeout: 60_000,
        timeoutWarnRatio: 0.5,
      });
      logLineRepo.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([]),
      } as any);
      const warnSpy = jest
        .spyOn(service as any, "maybeNotifyTimeoutWarning")
        .mockResolvedValue(undefined);

      const controller = new AbortController();
      const promise = service.streamExecutionLogs(
        "exec-2",
        jest.fn(),
        jest.fn(),
        controller.signal,
      );
      await new Promise((r) => setImmediate(r));
      controller.abort();
      await promise;

      // taskId 也在白名单里 → 任务行回查与预警判定照常发生
      expect(warnSpy).toHaveBeenCalled();
      const projected = warnSpy.mock.calls[0][0] as {
        id: string;
        startTime: Date;
      };
      expect(projected.id).toBe("exec-2");
      expect(projected.startTime).toBeInstanceOf(Date);
      warnSpy.mockRestore();
    });
  });

  // QA3: SSE idle keep-alive — nginx proxy_read_timeout (default 60s) reaps
  // a stream that writes nothing for >60s (S3-backed executions stay silent
  // until terminal). The service must emit an SSE comment frame when idle
  // and must NOT emit one while data frames are still flowing.
  describe("SSE idle heartbeat (QA3)", () => {
    const runningExec = { id: "exec-1", status: ExecutionStatus.RUNNING };

    const mockNoLines = () => {
      logLineRepo.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        // FIX-5.4: flush 链新增 take(2000) 单轮上限
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([]),
      } as any);
    };

    it("writes one ping after the idle interval, and stops once the connection closes", async () => {
      execRepo.findOne.mockResolvedValue(runningExec);
      mockNoLines();

      // Simulate a long-idle window: the service reads lastWriteAt/start at
      // loop entry (first reads = 0), then every later read reports 20s —
      // past IDLE_PING_INTERVAL (15s).
      const nowSpy = jest
        .spyOn(Date, "now")
        .mockReturnValueOnce(0) // lastWriteAt init
        .mockReturnValueOnce(0) // start
        .mockReturnValue(20_000); // loop + idle-check reads
      const ping = jest.fn();
      const send = jest.fn();
      const done = jest.fn();
      const controller = new AbortController();

      const promise = service.streamExecutionLogs(
        "exec-1",
        send,
        done,
        controller.signal,
        undefined,
        ping,
      );
      // Let one loop iteration (flush → idle ping check → poll sleep) run,
      // then close the connection so the loop exits on the next check.
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      controller.abort();
      await promise;

      expect(ping).toHaveBeenCalledTimes(1);
      // The ping resets the idle clock: while the loop kept running (still
      // pre-abort) no second ping fires within the same window.
      expect(ping).not.toHaveBeenCalledTimes(2);
      // After the connection closed, the loop is gone — no further pings fire
      // even though the mocked clock still reports a fully idle stream.
      await new Promise((r) => setTimeout(r, 20));
      expect(ping).toHaveBeenCalledTimes(1);
      // No data frame was ever sent for a line-less stream.
      expect(send).not.toHaveBeenCalled();
      expect(done).toHaveBeenCalled();
      nowSpy.mockRestore();
    });

    it("does not write a ping when new lines keep flowing", async () => {
      execRepo.findOne.mockResolvedValue(runningExec);
      logLineRepo.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        // FIX-5.4: flush 链新增 take(2000) 单轮上限
        take: jest.fn().mockReturnThis(),
        getMany: jest
          .fn()
          .mockResolvedValue([{ lineNumber: 0, content: "line0" }]),
      } as any);

      // Every Date.now() call returns the same value: each write() refreshes
      // lastWriteAt, so elapsed idle time never crosses the 15s threshold.
      const nowSpy = jest.spyOn(Date, "now").mockReturnValue(1_000_000);
      const ping = jest.fn();
      const send = jest.fn();
      const done = jest.fn();
      const controller = new AbortController();

      const promise = service.streamExecutionLogs(
        "exec-1",
        send,
        done,
        controller.signal,
        undefined,
        ping,
      );
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      controller.abort();
      await promise;

      expect(send).toHaveBeenCalled();
      expect(ping).not.toHaveBeenCalled();
      nowSpy.mockRestore();
    });

    it("never pings when no ping sink is provided (backward compatible)", async () => {
      execRepo.findOne.mockResolvedValue(runningExec);
      mockNoLines();
      const nowSpy = jest.spyOn(Date, "now").mockReturnValue(20_000);
      const send = jest.fn();
      const done = jest.fn();
      const controller = new AbortController();

      // No 6th argument — legacy callers (and existing specs) keep working.
      const promise = service.streamExecutionLogs(
        "exec-1",
        send,
        done,
        controller.signal,
      );
      await new Promise((r) => setImmediate(r));
      controller.abort();
      await promise;

      expect(send).not.toHaveBeenCalled();
      expect(done).toHaveBeenCalled();
      nowSpy.mockRestore();
    });
  });

  describe("getExecutionLogs", () => {
    it("throws NotFoundException when execution does not exist", async () => {
      execRepo.findOne.mockResolvedValue(null);
      await expect(service.getExecutionLogs("missing-exec")).rejects.toThrow(
        NotFoundException,
      );
    });

    it("returns lines, totalLines and hasMore", async () => {
      execRepo.findOne.mockResolvedValue({ id: "exec-1" });
      logLineRepo.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([
          { lineNumber: 0, content: "line0" },
          { lineNumber: 1, content: "line1" },
        ]),
        getRawOne: jest.fn().mockResolvedValue({ maxNum: 0 }),
      } as any);
      logLineRepo.count.mockResolvedValue(5);
      const result = await service.getExecutionLogs("exec-1", 0);
      expect(result.lines).toEqual(["line0", "line1"]);
      expect(result.totalLines).toBe(5);
      // LOG-CURSOR-01：hasMore 由「多取 1 行是否命中」判定；本桩固定返回
      // 2 行且默认 limit=500，故无后续行（不再用 totalLines 减游标推断）。
      expect(result.hasMore).toBe(false);
      expect(result.lineNumbers).toEqual([0, 1]);
      expect(result.nextCursor).toBe(2);
    });

    it("hasMore is false when all lines are returned", async () => {
      execRepo.findOne.mockResolvedValue({ id: "exec-1" });
      logLineRepo.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest
          .fn()
          .mockResolvedValue([{ lineNumber: 0, content: "only-line" }]),
        getRawOne: jest.fn().mockResolvedValue({ maxNum: 0 }),
      } as any);
      logLineRepo.count.mockResolvedValue(1);
      const result = await service.getExecutionLogs("exec-1", 0);
      expect(result.hasMore).toBe(false);
    });
  });

  describe("rollback", () => {
    it("updates gitCommit and enqueues rollback execution", async () => {
      const task = {
        id: "1",
        name: "test",
        gitCommit: "old-sha",
        params: {},
        maxRetry: 2,
        retryDelay: 7,
        status: TaskStatus.ACTIVE,
      };
      const exec = { id: "rb-exec", status: ExecutionStatus.PENDING };
      taskRepo.findOne.mockResolvedValue(task);
      dataSource.transaction.mockImplementation((fn: any) =>
        fn({
          // R63-A1: 任务行改列级条件写；事务里只剩执行行的一次 save（插入）
          update: jest.fn().mockResolvedValue({ affected: 1 }),
          save: jest.fn().mockResolvedValue(exec),
          create: jest.fn().mockReturnValue(exec),
        }),
      );
      const result = await service.rollback("1", { gitCommit: "new-sha" });
      expect(result.rolledBackFrom).toBe("old-sha");
      expect(result.rolledBackTo).toBe("new-sha");
      expect(taskQueue.add).toHaveBeenCalledWith(
        "execute",
        { executionId: "rb-exec" },
        // CORE-02: delay 带 ±20% 抖动——断言落在 [5600, 8400] 区间
        // A4: 默认 NORMAL(2) 方向换算为 BullMQ 3
        {
          attempts: 2,
          backoff: { type: "exponential", delay: expect.any(Number) },
          priority: 3,
        },
      );
      const rollbackOpts = taskQueue.add.mock.calls[0][2];
      expect(rollbackOpts.backoff.delay).toBeGreaterThanOrEqual(5_600);
      expect(rollbackOpts.backoff.delay).toBeLessThanOrEqual(8_400);
    });

    it("re-schedules active task after rollback", async () => {
      const task = {
        id: "1",
        name: "test",
        gitCommit: "old-sha",
        params: {},
        maxRetry: 2,
        retryDelay: 15,
        status: TaskStatus.ACTIVE,
      };

      const exec = { id: "rb-exec" };
      taskRepo.findOne.mockResolvedValue(task);
      dataSource.transaction.mockImplementation((fn: any) =>
        fn({
          update: jest.fn().mockResolvedValue({ affected: 1 }),
          save: jest.fn().mockResolvedValue(exec),
          create: jest.fn().mockReturnValue(exec),
        }),
      );
      await service.rollback("1", { gitCommit: "new-sha" });
      expect(schedulerService.scheduleOne).toHaveBeenCalled();
    });
  });

  describe("handleCallback", () => {
    // R261 边界：零地址（WAITING/广播 winner 行）早退——不查 util、不 warn。
    it("R261 boundary: zero address early-returns without touching the util or warning", async () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      try {
        await expect(
          (service as any).releaseExecutorSlot(null),
        ).resolves.toBeUndefined();
        await expect(
          (service as any).releaseExecutorSlot(undefined),
        ).resolves.toBeUndefined();
        expect(mockedReleaseSlot).not.toHaveBeenCalled();
        expect(mockedReleaseSlotById).not.toHaveBeenCalled();
        expect(warnSpy).not.toHaveBeenCalledWith(
          expect.stringContaining("Failed to release executor slot"),
        );
      } finally {
        warnSpy.mockRestore();
      }
    });

    // F-11（并行改动）：execution 查询从逐条 findOne 改为批量
    // find({ where: { id: In(ids) } })。各用例仍按旧习惯用
    // findOne.mockResolvedValue(exec) 装配单条 execution——这里把 find 桥接
    // 到 findOne 的当前装配值（调用时读取），使所有用例意图原样保留；个别
    // 直接 mock find 的用例（如依赖扇出组）在用例内自行覆盖。
    beforeEach(() => {
      execRepo.find.mockImplementation(async (opts?: any) => {
        const impl = (execRepo.findOne as jest.Mock).getMockImplementation();
        const one = impl ? await impl(opts ?? {}) : null;
        return one == null ? [] : [one];
      });
    });

    it("marks execution as SUCCESS and saves", async () => {
      const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "" };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      const result = await service.handleCallback([
        { executionId: "e1", status: "success", durationMs: 100 },
      ]);
      expect(exec.status).toBe(ExecutionStatus.SUCCESS);
      expect(result[0].success).toBe(true);
    });

    // R261（真栈阻断）：通用 wrapper `releaseExecutorSlot` 的无 id 分支直接 await
    // 按地址冲销 ⇒ 同址多 pull executor 时 PG 21000 冒泡，ExecutionCallback 的
    // release→emitTerminalEvent/notify 链断（旧实现本用例必红：success:false、0 emit）。
    // 修后 wrapper 只 warn，调用方继续、终态事件照常发布；block-strategy-gate
    // 的保守失败语义不动（仍由 util 抛出，其它调用点照旧）。
    it("R261: generic-wrapper address release failure (PG 21000) is best-effort — terminal notify still runs", async () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      const pg21000 = Object.assign(
        new Error(
          "more than one row returned by a subquery used as an expression",
        ),
        { code: "21000" },
      );
      mockedReleaseSlot.mockRejectedValueOnce(pg21000);
      const exec = {
        id: "e-r261",
        taskId: "t-r261",
        taskName: "r261-task",
        status: ExecutionStatus.RUNNING,
        executorAddress: "10.0.0.9:8002",
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);
      taskRepo.findOne.mockResolvedValue({
        id: "t-r261",
        alarmEmail: "ops@example.com",
      });

      try {
        const result = await service.handleCallback([
          {
            executionId: "e-r261",
            status: "failed",
            errorMessage: "boom",
            executorAddress: "10.0.0.9:8002",
          },
        ]);
        expect(result[0].success).toBe(true);
        // 关键：旧实现在这里断链，终态事件 0 次（红）；修后照常发布（绿）。
        expect(eventBus.emit).toHaveBeenCalledWith(
          DOMAIN_EVENTS.EXECUTION_FAILED,
          expect.objectContaining({ executionId: "e-r261" }),
        );
        expect(mockedReleaseSlot).toHaveBeenCalledWith(
          expect.anything(),
          "10.0.0.9:8002",
        );
        // 无 executorId ⇒ 按地址回退，绝不走按 id 的无歧义冲销。
        expect(mockedReleaseSlotById).not.toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining("Failed to release executor slot"),
        );
      } finally {
        warnSpy.mockRestore();
      }
    });

    // F-11（本轮审计）: 批量回调走一次 find({ id: In(ids) }) + Map——单条回调
    // 保持 findOne（零行为变化，见上方用例），≥2 条才升级批量；每条独立处理
    // 语义不变（Map 命中 → 处理；Map 缺失 → not_found）。
    it("F-11: batch callbacks resolve via a single find(In) lookup and process every row", async () => {
      const execA = {
        id: "e-a",
        status: ExecutionStatus.RUNNING,
        taskId: "t-a",
        logs: "",
      };
      const execB = {
        id: "e-b",
        status: ExecutionStatus.RUNNING,
        taskId: "t-b",
        logs: "",
      };
      execRepo.find.mockResolvedValue([execA, execB]);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      const result = await service.handleCallback([
        { executionId: "e-a", status: "success", durationMs: 10 },
        { executionId: "e-b", status: "success", durationMs: 20 },
        // 第三条第缺失 id：批量 Map 必须把它判为 not_found（证明逐条解析
        // 确实由批量查询结果驱动，而非对每条回调重新查库）。
        { executionId: "e-missing", status: "success", durationMs: 30 },
      ]);
      // 恰一次批量查询（而非 3 次 findOne），条件为 In(全部 id)。
      expect(execRepo.find).toHaveBeenCalledWith({
        where: { id: In(["e-a", "e-b", "e-missing"]) },
      });
      expect(result).toHaveLength(3);
      expect(result[0].success).toBe(true);
      expect(result[1].success).toBe(true);
      expect(result[2]).toEqual({
        executionId: "e-missing",
        success: false,
        error: "Execution not found",
      });
    });

    // NETOPT-1⑥: 批量回调内循环级的 task 查询（广播判定 / CORE-04 超时动作）
    // 由逐条 findOne 升级为一次 In() 批查建 Map——N 条回调 × 2 个查点最坏
    // 2N 条查询收敛为 1 条。
    it("NETOPT-1⑥: batch callbacks resolve task rows via a single find(In) Map, no per-row findOne", async () => {
      // executorAddress 置 null 触发循环内的广播判定 task 查点
      const execA = {
        id: "e-a",
        status: ExecutionStatus.RUNNING,
        taskId: "t-a",
        executorAddress: null,
        logs: "",
      };
      const execB = {
        id: "e-b",
        status: ExecutionStatus.RUNNING,
        taskId: "t-a", // 同一任务两条执行：taskId 需去重
        executorAddress: null,
        logs: "",
      };
      execRepo.find.mockResolvedValue([execA, execB]);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      taskRepo.find.mockResolvedValue([{ id: "t-a", executeMode: undefined }]);

      const result = await service.handleCallback([
        { executionId: "e-a", status: "success", durationMs: 10 },
        { executionId: "e-b", status: "success", durationMs: 20 },
      ]);

      expect(result.every((r: any) => r.success)).toBe(true);
      // 恰一次批查（In 去重后的 taskId 集合），而非逐条 findOne
      expect(taskRepo.find).toHaveBeenCalledWith({
        where: { id: In(["t-a"]) },
      });
      expect(taskRepo.findOne).not.toHaveBeenCalled();
    });

    // R-06（DEEP_REVIEW 0ef3bbe）: 广播执行的占坑释放。广播 dispatch 对每个目标
    // 执行器 runningTaskCount +1，但执行行 executorAddress 恒为 null——winner 分支
    // 的 releaseExecutorSlot(winnerAddress=null) 早退 no-op。钉住：按任务
    // executeMode 判定广播后，首个回调（winner）按其上报地址释放一坑，其余执行器
    // 的重复回调（affected=0）也按各自上报地址释放自己的那坑，N 个执行器回调恰好 -N。
    it("R-06: broadcast execution releases one slot per reporting executor across winner + duplicate callbacks", async () => {
      const exec = {
        id: "e-b",
        status: ExecutionStatus.RUNNING,
        executorAddress: null, // 广播执行：库中执行器地址恒为 null
        taskId: "task-b",
        logs: "",
        // R-06 快照口径：广播判定取**执行行快照**（isBroadcast），
        // 不再读 task.executeMode 当前值——任务执行途中改模式不致漏冲销。
        isBroadcast: true,
      };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      taskRepo.findOne.mockResolvedValue({
        id: "task-b",
        executeMode: "broadcast",
      });
      releaseSlotExecute.mockClear();
      mockedReleaseSlot.mockClear();
      mockedReleaseBroadcastSlot.mockClear();

      // 回调 1：hostA 命中终态 UPDATE（winner），释放 hostA 的坑
      await service.handleCallback([
        {
          executionId: "e-b",
          status: "success",
          executorAddress: "hostA:1",
          durationMs: 10,
        },
      ]);
      // 回调 2：hostB 已被 hostA 终态化（affected=0 重复回调），仍按 hostB 地址释放
      await service.handleCallback([
        {
          executionId: "e-b",
          status: "success",
          executorAddress: "hostB:2",
          durationMs: 20,
        },
      ]);

      // ADR-017 阶段 3：冲销经共享 util（block-strategy-gate，本文件已模块打桩）。
      // 收集传给 util 的**非空**地址——空地址是真实 util 的早退 no-op（广播
      // winner 恒为 null），不计入「释放了几坑」。断言「每执行器恰好一坑」。
      const releasedAddrs = mockedReleaseBroadcastSlot.mock.calls
        .map((c) => c[1] as string | null | undefined)
        .filter((a): a is string => Boolean(a));
      expect(releasedAddrs).toContain("hostA:1");
      expect(releasedAddrs).toContain("hostB:2");
      expect(releasedAddrs.length).toBe(2); // 每执行器恰好一坑，不多不少
    });

    // R125（ADR-038 步骤 4）：**端到端对账（N≥3）**。
    //
    // 广播扇出对 N 台各 `broadcastReservedCount` +1（ADR-038 步骤 3 落地），
    // 释放由回调按 `cb.executorAddress` **逐台**做（N 次回调 ⇒ −N）。
    // 本用例把两半拼起来做账：**每台 +1 一次、−1 一次 ⇒ 回到 0**，
    // 且**两列之和**在派发前后平衡（单播列不被广播污染）。
    it("R125: N=3 广播 ⇒ 每台各 +1；N 次回调（含重复回调）后每台回到 0 且两列之和平衡", async () => {
      const exec = {
        id: "e-b3",
        status: ExecutionStatus.RUNNING,
        executorAddress: null, // 广播执行：库中地址恒 null
        taskId: "task-b3",
        logs: "",
        // R-06 快照口径：isBroadcast 落在执行行（防止任务后续改模式漏减坑）。
        isBroadcast: true,
      };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      taskRepo.findOne.mockResolvedValue({
        id: "task-b3",
        executeMode: "broadcast",
      });
      mockedReleaseSlot.mockClear();
      mockedReleaseBroadcastSlot.mockClear();

      // ── 账本：模拟 executors 表上两列的真实增减（+1 来自 dispatch，−1 来自回调） ──
      const ledger = new Map<string, { unicast: number; broadcast: number }>([
        ["hostA:1", { unicast: 0, broadcast: 0 }],
        ["hostB:2", { unicast: 0, broadcast: 0 }],
        ["hostC:3", { unicast: 0, broadcast: 0 }],
      ]);
      const sumBefore = [...ledger.values()].reduce(
        (a, v) => a + v.unicast + v.broadcast,
        0,
      );
      // ① 广播扇出：每台 broadcast +1（单播列**不动**）
      for (const v of ledger.values()) v.broadcast += 1;

      // ② N=3 次回调：hostA 为 winner，hostB/hostC 为「已终态」的重复回调分支
      for (const addr of ["hostA:1", "hostB:2", "hostC:3"]) {
        await service.handleCallback([
          {
            executionId: "e-b3",
            status: "success",
            executorAddress: addr,
            durationMs: 1,
          },
        ]);
      }
      // ③ 把「回调实际释放了哪些地址」回放到账本（每台 −1）
      const released = mockedReleaseBroadcastSlot.mock.calls
        .map((c) => c[1] as string | null | undefined)
        .filter((a): a is string => Boolean(a));
      for (const addr of released) {
        const row = ledger.get(addr);
        if (row) row.broadcast = Math.max(row.broadcast - 1, 0);
      }

      // 每台恰好释放一次（重复回调不得多减 —— R-06 一次性闸不被绕过）
      expect(released.sort()).toEqual(["hostA:1", "hostB:2", "hostC:3"]);
      // 每台回到 0；**单播列全程未被广播碰过**
      for (const [addr, v] of ledger) {
        expect({ addr, broadcast: v.broadcast, unicast: v.unicast }).toEqual({
          addr,
          broadcast: 0,
          unicast: 0,
        });
      }
      // 平衡式：∑(before) + N − N == ∑(after)
      const sumAfter = [...ledger.values()].reduce(
        (a, v) => a + v.unicast + v.broadcast,
        0,
      );
      expect(sumAfter).toBe(sumBefore);
    });

    // 第 6 轮审计 P2：同一条回调重试不能把同一台执行器冲销两次。
    it("P2: duplicate callback retry does not release the same executor slot twice", async () => {
      const exec = {
        id: "e-b2",
        status: ExecutionStatus.RUNNING,
        executorAddress: null,
        taskId: "task-b2",
        logs: "",
        // R-06 快照口径：一次性闸同样按执行行 isBroadcast 判定。
        isBroadcast: true,
      };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      taskRepo.findOne.mockResolvedValue({
        id: "task-b2",
        executeMode: "broadcast",
      });
      // 一次性闸：同一 (execId, address) 第一次 true、之后 false。
      const seen = new Set<string>();
      (service as unknown as { redisLockService: unknown }).redisLockService = {
        setIfAbsent: jest.fn(async (key: string) => {
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }),
      };
      releaseSlotExecute.mockClear();
      mockedReleaseBroadcastSlot.mockClear();

      await service.handleCallback([
        { executionId: "e-b2", status: "success", executorAddress: "hostA:1" },
      ]);
      for (let i = 0; i < 2; i += 1) {
        await service.handleCallback([
          {
            executionId: "e-b2",
            status: "success",
            executorAddress: "hostB:2",
          },
        ]);
      }

      const releasedAddrs = mockedReleaseBroadcastSlot.mock.calls
        .map((c) => c[1] as string | null | undefined)
        .filter((a): a is string => Boolean(a));
      expect(releasedAddrs.filter((a) => a === "hostB:2")).toHaveLength(1);
      expect(releasedAddrs).toContain("hostA:1");
      (service as unknown as { redisLockService: unknown }).redisLockService =
        undefined;
    });

    it("R-06: single-cast execution is NOT double-released (winner release unchanged)", async () => {
      const exec = {
        id: "e-s",
        status: ExecutionStatus.RUNNING,
        executorAddress: "hostS:9",
        taskId: "task-s",
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      taskRepo.findOne.mockResolvedValue({
        id: "task-s",
        executeMode: "single",
      });
      releaseSlotExecute.mockClear();
      mockedReleaseSlot.mockClear();

      await service.handleCallback([
        {
          executionId: "e-s",
          status: "success",
          executorAddress: "hostS:9",
          durationMs: 10,
        },
      ]);

      // 单播仅 winner 释放一次；executorAddress 非空 → 不进广播分支
      expect(mockedReleaseSlot.mock.calls.map((c) => c[1])).toEqual([
        "hostS:9",
      ]);
    });

    it("marks execution as FAILED and stores errorMessage", async () => {
      const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "" };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      const result = await service.handleCallback([
        { executionId: "e1", status: "failed", errorMessage: "OOM" },
      ]);
      expect(exec.status).toBe(ExecutionStatus.FAILED);
      expect((exec as any).errorMessage).toBe("OOM");
      expect((exec as any).failureReason).toBe(ExecutionFailureReason.UNKNOWN);
      expect(result[0].success).toBe(true);
    });

    it("uses explicit callback failureReason when provided", async () => {
      const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "" };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      await service.handleCallback([
        {
          executionId: "e1",
          status: "failed",
          errorMessage: "executor offline",
          failureReason: ExecutionFailureReason.EXECUTOR_OFFLINE,
        },
      ]);
      expect((exec as any).failureReason).toBe(
        ExecutionFailureReason.EXECUTOR_OFFLINE,
      );
    });

    it("infers timeout callbacks as TIMEOUT status", async () => {
      const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "" };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      await service.handleCallback([
        {
          executionId: "e1",
          status: "failed",
          errorMessage: "Execution timed out",
        },
      ]);
      expect(exec.status).toBe(ExecutionStatus.TIMEOUT);
      expect((exec as any).failureReason).toBe(ExecutionFailureReason.TIMEOUT);
    });

    // 失败归因已收敛到协议生成物（classifyFailure）：`npm install` /
    // `pip install` 这类**依赖安装**失败现在有细粒度专属码
    // DEPENDENCY_INSTALL_FAILED，不再落旧宽口径 PACKAGE_FETCH_FAILED
    //（见 failure-patterns.spec.ts 的 dep-npm-install-failed 向量）。
    // 保留「从日志文案推断出依赖/包类失败、不是 SCRIPT_ERROR」这一原意图。
    it("infers dependency install failures from dependency logs", async () => {
      const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "" };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      await service.handleCallback([
        {
          executionId: "e1",
          status: "failed",
          logs: "npm install failed: cannot find module",
        },
      ]);
      expect((exec as any).failureReason).toBe(
        ExecutionFailureReason.DEPENDENCY_INSTALL_FAILED,
      );
      expect((exec as any).failureReason).not.toBe(
        ExecutionFailureReason.SCRIPT_ERROR,
      );
    });

    it("preserves existing error message when callback only includes logs", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        logs: "",
        errorMessage: "executor dispatch failed",
      };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      await service.handleCallback([
        {
          executionId: "e1",
          status: "failed",
          logs: "Traceback: runtime error",
        },
      ]);
      expect((exec as any).errorMessage).toBe("executor dispatch failed");
      expect((exec as any).failureReason).toBe(
        ExecutionFailureReason.SCRIPT_ERROR,
      );
    });

    it("infers script errors from non-zero exit code", async () => {
      const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "" };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      await service.handleCallback([
        { executionId: "e1", status: "failed", exitCode: 1 },
      ]);
      expect((exec as any).failureReason).toBe(
        ExecutionFailureReason.SCRIPT_ERROR,
      );
    });

    it("saves log lines when logs are provided", async () => {
      const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "" };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      logLineRepo.save.mockResolvedValue({});
      await service.handleCallback([
        { executionId: "e1", status: "success", logs: "line0\nline1" },
      ]);
      expect(logLineRepo.save).toHaveBeenCalledTimes(1);
    });

    it("backfills full logs from executor when node-style truncation marker is present", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "exec-1:8002",
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      const axios = (await import("axios")).default;
      (axios.get as jest.Mock).mockClear();
      (axios.get as jest.Mock).mockResolvedValue({
        data: { lines: ["full-0", "full-1", "full-2"] },
      });
      await service.handleCallback([
        {
          executionId: "e1",
          status: "success",
          executorAddress: "exec-1:8002",
          logs: "head\n... [logs truncated, original length 50000 chars] ...\ntail",
        },
      ]);
      expect(axios.get).toHaveBeenCalledWith(
        "http://executor:3001/api/logs/e1",
        expect.objectContaining({
          headers: {},
          params: { fromLine: 0, limit: 2000 },
        }),
      );
      expect(logLineRepo.delete).toHaveBeenCalledWith({ executionId: "e1" });
      expect(logLineRepo.create).toHaveBeenCalledWith({
        executionId: "e1",
        lineNumber: 1,
        content: "full-1",
        level: null,
      });
    });

    it("falls back to truncated logs when backfill fails (python-style marker)", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "exec-1:8002",
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      const axios = (await import("axios")).default;
      (axios.get as jest.Mock).mockClear();
      (axios.get as jest.Mock).mockRejectedValue(new Error("ECONNREFUSED"));
      await service.handleCallback([
        {
          executionId: "e1",
          status: "failed",
          executorAddress: "exec-1:8002",
          logs: "head\n...[truncated, total 50000 chars]...\ntail",
        },
      ]);
      expect(logLineRepo.create).toHaveBeenCalledWith({
        executionId: "e1",
        lineNumber: 0,
        content: "head",
        level: null,
      });
    });

    it("paginates backfill when executor caps page size (python-style)", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "exec-1:8002",
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      const axios = (await import("axios")).default;
      (axios.get as jest.Mock).mockClear();
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({
          data: { lines: ["l0", "l1"], totalLines: 5, hasMore: true },
        })
        .mockResolvedValueOnce({
          data: { lines: ["l2", "l3", "l4"], totalLines: 5, hasMore: false },
        });
      await service.handleCallback([
        {
          executionId: "e1",
          status: "success",
          executorAddress: "exec-1:8002",
          logs: "...[truncated, total 50000 chars]...",
        },
      ]);
      expect(axios.get).toHaveBeenCalledTimes(2);
      expect((axios.get as jest.Mock).mock.calls[0][1].params).toEqual({
        fromLine: 0,
        limit: 2000,
      });
      expect((axios.get as jest.Mock).mock.calls[1][1].params).toEqual({
        fromLine: 2,
        limit: 2000,
      });
      expect(logLineRepo.create).toHaveBeenCalledWith({
        executionId: "e1",
        lineNumber: 4,
        content: "l4",
        level: null,
      });
    });

    it("R4-P1: multi-page backfill appends — every page survives, delete runs once (page 0 only)", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "exec-1:8002",
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      const axios = (await import("axios")).default;
      (axios.get as jest.Mock).mockClear();
      // Three pages of 2 lines each (executor caps page size below PAGE_LIMIT)
      (axios.get as jest.Mock)
        .mockResolvedValueOnce({
          data: { lines: ["p0-a", "p0-b"], totalLines: 6, hasMore: true },
        })
        .mockResolvedValueOnce({
          data: { lines: ["p1-a", "p1-b"], totalLines: 6, hasMore: true },
        })
        .mockResolvedValueOnce({
          data: { lines: ["p2-a", "p2-b"], totalLines: 6, hasMore: false },
        });

      await service.handleCallback([
        {
          executionId: "e1",
          status: "success",
          executorAddress: "exec-1:8002",
          logs: "...[truncated, total 50000 chars]...",
        },
      ]);

      expect(axios.get).toHaveBeenCalledTimes(3);
      // Replace semantics only on the FIRST page; pages 1-2 must not delete
      // the rows persisted by earlier pages.
      expect(logLineRepo.delete).toHaveBeenCalledTimes(1);
      expect(logLineRepo.delete).toHaveBeenCalledWith({ executionId: "e1" });
      // All 6 lines persisted exactly once, with absolute line numbers.
      const created = logLineRepo.create.mock.calls.map((c: any) => c[0]);
      expect(created).toEqual([
        { executionId: "e1", lineNumber: 0, content: "p0-a", level: null },
        { executionId: "e1", lineNumber: 1, content: "p0-b", level: null },
        { executionId: "e1", lineNumber: 2, content: "p1-a", level: null },
        { executionId: "e1", lineNumber: 3, content: "p1-b", level: null },
        { executionId: "e1", lineNumber: 4, content: "p2-a", level: null },
        { executionId: "e1", lineNumber: 5, content: "p2-b", level: null },
      ]);
      expect(logLineRepo.save).toHaveBeenCalledTimes(3);
    });

    it("R4-P1: single-page backfill keeps replace semantics (stale rows cleared)", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "exec-1:8002",
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      const axios = (await import("axios")).default;
      (axios.get as jest.Mock).mockClear();
      (axios.get as jest.Mock).mockResolvedValue({
        data: { lines: ["only-0", "only-1"], totalLines: 2 },
      });

      await service.handleCallback([
        {
          executionId: "e1",
          status: "success",
          executorAddress: "exec-1:8002",
          logs: "...[truncated, total 50000 chars]...",
        },
      ]);

      expect(axios.get).toHaveBeenCalledTimes(1);
      expect(logLineRepo.delete).toHaveBeenCalledTimes(1);
      const created = logLineRepo.create.mock.calls.map((c: any) => c[0]);
      expect(created).toEqual([
        { executionId: "e1", lineNumber: 0, content: "only-0", level: null },
        { executionId: "e1", lineNumber: 1, content: "only-1", level: null },
      ]);
    });

    it("does not call the executor for logs without truncation marker", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "exec-1:8002",
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      const axios = (await import("axios")).default;
      (axios.get as jest.Mock).mockClear();
      await service.handleCallback([
        {
          executionId: "e1",
          status: "success",
          executorAddress: "exec-1:8002",
          logs: "line0\nline1",
        },
      ]);
      expect(axios.get).not.toHaveBeenCalled();
      expect(logLineRepo.create).toHaveBeenCalledWith({
        executionId: "e1",
        lineNumber: 0,
        content: "line0",
        level: null,
      });
    });

    it("records error for unknown executionId without throwing", async () => {
      execRepo.findOne.mockResolvedValue(null);
      const result = await service.handleCallback([
        { executionId: "ghost", status: "success" },
      ]);
      expect(result[0].success).toBe(false);
      expect(result[0].error).toMatch(/not found/i);
    });

    // 可观测性补齐轮（改动1+2）：handleCallback 的运行时计数埋点
    // （业务结果分类 / 执行结果终态）与回调原始 exitCode 入库溯源。
    describe("runtime metrics & exitCode persistence", () => {
      it("counts winner callback as accepted + execution result by final status", async () => {
        const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "" };
        execRepo.findOne.mockResolvedValue(exec);
        await service.handleCallback([
          { executionId: "e1", status: "success", durationMs: 5 },
        ]);
        expect(
          runtimeCount("autoflow_callback_business_total", {
            result: "accepted",
          }),
        ).toBe(1);
        expect(
          runtimeCount("autoflow_execution_result_total", {
            status: "success",
          }),
        ).toBe(1);
        expect(
          runtimeCount("autoflow_execution_result_total", { status: "failed" }),
        ).toBe(0);
      });

      it("counts timeout terminal status distinctly", async () => {
        const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "" };
        execRepo.findOne.mockResolvedValue(exec);
        await service.handleCallback([
          {
            executionId: "e1",
            status: "failed",
            errorMessage: "Execution timed out",
          },
        ]);
        expect(
          runtimeCount("autoflow_execution_result_total", {
            status: "timeout",
          }),
        ).toBe(1);
      });

      it("counts duplicate callbacks without recording execution results", async () => {
        const exec = { id: "e1", status: ExecutionStatus.SUCCESS, logs: "" };
        execRepo.findOne.mockResolvedValue(exec);
        const result = await service.handleCallback([
          { executionId: "e1", status: "success" },
        ]);
        expect(result[0].success).toBe(true);
        expect(
          runtimeCount("autoflow_callback_business_total", {
            result: "duplicate",
          }),
        ).toBe(1);
        expect(
          runtimeCount("autoflow_callback_business_total", {
            result: "accepted",
          }),
        ).toBe(0);
        expect(
          runtimeCount("autoflow_execution_result_total", {
            status: "success",
          }),
        ).toBe(0);
      });

      it("counts not_found callbacks", async () => {
        execRepo.findOne.mockResolvedValue(null);
        await service.handleCallback([
          { executionId: "ghost", status: "success" },
        ]);
        expect(
          runtimeCount("autoflow_callback_business_total", {
            result: "not_found",
          }),
        ).toBe(1);
      });

      // R-16（DEEP_REVIEW 0ef3bbe）：未派发（PENDING + executorAddress=null）
      // 的 execution 回报终态必须被拒绝——派发落库前窗口防状态篡改。
      it("R-16: rejects terminal callback for a not-yet-dispatched (PENDING) execution", async () => {
        const exec = {
          id: "e-pending",
          status: ExecutionStatus.PENDING,
          executorAddress: null,
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        const result = await service.handleCallback([
          {
            executionId: "e-pending",
            status: "success",
            executorAddress: "attacker:9999",
          },
        ]);
        expect(result[0].success).toBe(false);
        expect(result[0].error).toMatch(/not been dispatched yet/i);
        // 终态 UPDATE 不得执行（状态保持 PENDING）
        expect(exec.status).toBe(ExecutionStatus.PENDING);
        expect(
          runtimeCount("autoflow_callback_business_total", {
            result: "not_dispatched",
          }),
        ).toBe(1);
      });

      // B-7（调度域审计）：守卫扩展到 WAITING——排队（互斥/部署约束）执行
      // 从未派发（executorAddress 恒 null），却同属打开态：旧守卫只挡
      // PENDING，持共享执行器凭据者可把别家排队中的执行写成终态。
      it("B-7: rejects terminal callback for a queued (WAITING) execution with no dispatched executor", async () => {
        const exec = {
          id: "e-waiting",
          status: ExecutionStatus.WAITING,
          executorAddress: null,
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        const result = await service.handleCallback([
          {
            executionId: "e-waiting",
            status: "success",
            executorAddress: "attacker:9999",
          },
        ]);
        expect(result[0].success).toBe(false);
        expect(result[0].error).toMatch(/not been dispatched yet/i);
        // 行保持 WAITING（排队态不被写坏；resume/唤醒后可正常派发）
        expect(exec.status).toBe(ExecutionStatus.WAITING);
        expect(
          runtimeCount("autoflow_callback_business_total", {
            result: "not_dispatched",
          }),
        ).toBe(1);
      });

      it("splits address mismatch vs missing callback address", async () => {
        const exec = {
          id: "e1",
          status: ExecutionStatus.RUNNING,
          executorAddress: "executor-a:8002",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        await service.handleCallback([
          { executionId: "e1", status: "success", executorAddress: "other:1" },
        ]);
        expect(
          runtimeCount("autoflow_callback_business_total", {
            result: "address_mismatch",
          }),
        ).toBe(1);
        await service.handleCallback([
          { executionId: "e1", status: "success" },
        ]);
        expect(
          runtimeCount("autoflow_callback_business_total", {
            result: "address_mismatch_missing_address",
          }),
        ).toBe(1);
      });

      it("counts error only when the post-transition path throws", async () => {
        const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "x" };
        execRepo.findOne.mockResolvedValue(exec);
        logLineRepo.delete.mockRejectedValue(new Error("db exploded"));
        const result = await service.handleCallback([
          { executionId: "e1", status: "success", logs: "a\nb" },
        ]);
        expect(result[0].success).toBe(false);
        expect(
          runtimeCount("autoflow_callback_business_total", { result: "error" }),
        ).toBe(1);
        // winner 语义不变：终态 UPDATE 已命中 → accepted 与执行结果各计一次
        expect(
          runtimeCount("autoflow_callback_business_total", {
            result: "accepted",
          }),
        ).toBe(1);
        expect(
          runtimeCount("autoflow_execution_result_total", {
            status: "success",
          }),
        ).toBe(1);
      });

      it("persists integer exitCode on the terminal update", async () => {
        const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "" };
        execRepo.findOne.mockResolvedValue(exec);
        await service.handleCallback([
          {
            executionId: "e1",
            status: "failed",
            exitCode: 42,
            errorMessage: "boom",
          },
        ]);
        expect((exec as any).exitCode).toBe(42);
      });

      it("tolerates non-integer exitCode without overwriting stored value", async () => {
        const exec = {
          id: "e1",
          status: ExecutionStatus.RUNNING,
          logs: "",
          exitCode: 7,
        };
        execRepo.findOne.mockResolvedValue(exec);
        const result = await service.handleCallback([
          {
            executionId: "e1",
            status: "failed",
            exitCode: 1.5,
            errorMessage: "boom",
          },
        ]);
        expect(result[0].success).toBe(true);
        expect((exec as any).exitCode).toBe(7);
      });

      it("leaves exitCode untouched when callback omits it", async () => {
        const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "" };
        execRepo.findOne.mockResolvedValue(exec);
        await service.handleCallback([
          { executionId: "e1", status: "success" },
        ]);
        expect("exitCode" in exec).toBe(false);
      });
    });

    describe("dependency fan-out (R4-P0: moved from TaskProcessor to handleCallback)", () => {
      // R7 task-31①: taskRepo QB 服务「依赖扫描 + 批量 claim」两处；
      // execRepo.createQueryBuilder("dep") 服务批读依赖闸，其余别名回落默认 QB。
      const setupDownstream = (
        downstream: Record<string, unknown> | Record<string, unknown>[] | null,
        depExecutions: Array<Record<string, unknown>>,
        claimAffected: number[] = [1],
      ) => {
        const downstreamTasks = Array.isArray(downstream)
          ? downstream
          : downstream
            ? [downstream]
            : [];
        const downstreamTask = downstreamTasks[0] ?? null;
        // claimAffected 按序消费：[1, 0] = 先到的扇出赢、后到的输。
        let claimCalls = 0;
        let claimIds: string[] = [];
        const depQb = {
          select: jest.fn().mockReturnThis(),
          where: jest.fn((_sql?: string, params?: Record<string, unknown>) => {
            // 一条语句抢一批 id：从 where 参数取本批 ids，供 execute 模拟 RETURNING。
            if (Array.isArray(params?.ids)) {
              claimIds = [...(params.ids as string[])];
            }
            return depQb;
          }),
          andWhere: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue(downstreamTasks),
          update: jest.fn().mockReturnThis(),
          set: jest.fn().mockReturnThis(),
          returning: jest.fn().mockReturnThis(),
          execute: jest.fn().mockImplementation(async () => {
            const affected =
              claimCalls < claimAffected.length
                ? claimAffected[claimCalls]
                : (claimAffected[claimAffected.length - 1] ?? 0);
            claimCalls += 1;
            const winners = claimIds.slice(0, affected);
            claimIds = [];
            return { affected, raw: winners.map((id) => ({ id })) };
          }),
        };
        taskRepo.createQueryBuilder.mockImplementation(() => depQb as any);
        const defaultExecQbFactory =
          execRepo.createQueryBuilder.getMockImplementation();
        const gateQb = {
          select: jest.fn().mockReturnThis(),
          distinctOn: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          orderBy: jest.fn().mockReturnThis(),
          addOrderBy: jest.fn().mockReturnThis(),
          getMany: jest.fn(async () => depExecutions),
        };
        execRepo.createQueryBuilder.mockImplementation(((alias?: string) =>
          alias === "dep"
            ? (gateQb as any)
            : defaultExecQbFactory
              ? defaultExecQbFactory(alias)
              : ({} as any)) as never);
        // find：handleCallback 的 where.id 批量查（桥接 findOne 装配）走默认；
        // where.taskId 的旧历史扫描仅剩批内兄弟依赖路径使用。
        execRepo.find.mockImplementation(async (opts?: any) => {
          if (opts?.where?.taskId) return depExecutions as any;
          const impl = (execRepo.findOne as jest.Mock).getMockImplementation();
          const one = impl ? await impl(opts ?? {}) : null;
          return one == null ? [] : [one];
        });
        // NETOPT-4②: prevLastTriggerTime 循环外批读（taskRepo.find +
        // In(...)）。按 where.id 形状分发——扇出路径仅此一处用 taskRepo.find，
        // 回滚语义（下游原值）与旧 findOne mock 同源：downstreamTask 缺
        // lastTriggerTime → 恢复 NULL。
        taskRepo.find.mockImplementation(async (opts?: any) => {
          if (opts?.where?.id !== undefined) {
            return downstreamTask ? [downstreamTask as any] : [];
          }
          return [] as any;
        });
        if (downstreamTask) {
          taskRepo.findOne.mockResolvedValue(downstreamTask as any);
          dataSource.transaction.mockImplementation((fn: any) =>
            fn({
              create: jest
                .fn()
                .mockReturnValue({ id: "down-exec-1", status: "pending" }),
              save: jest
                .fn()
                .mockResolvedValue({ id: "down-exec-1", status: "pending" }),
            }),
          );
        }
        return depQb;
      };

      // G6：失败边——FAILED 回调也要扇出，但**只**触发声明了
      // runOnUpstreamFailure 的下游；未声明者保持「失败不触发」。
      it("G6: 失败回调只触发声明失败边的下游", async () => {
        const exec = {
          id: "e-dep-f",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        setupDownstream(
          {
            id: "t-compensate",
            dependencies: { up: "t-upstream" },
            runOnUpstreamFailure: true,
          },
          [{ taskId: "t-upstream", status: ExecutionStatus.FAILED }],
        );
        taskQueue.add.mockResolvedValue({});

        const result = await service.handleCallback([
          {
            executionId: "e-dep-f",
            status: "failed",
            errorMessage: "boom",
          },
        ]);

        expect(result[0].success).toBe(true);
        expect(taskQueue.add).toHaveBeenCalledWith(
          "execute",
          { executionId: expect.any(String) },
          expect.objectContaining({ attempts: expect.any(Number) }),
        );
      });

      it("G6: 未声明失败边的下游在 FAILED 回调时不被触发", async () => {
        const exec = {
          id: "e-dep-f2",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        setupDownstream({ id: "t-plain", dependencies: { up: "t-upstream" } }, [
          { taskId: "t-upstream", status: ExecutionStatus.FAILED },
        ]);

        await service.handleCallback([
          {
            executionId: "e-dep-f2",
            status: "failed",
            errorMessage: "boom",
          },
        ]);

        expect(taskQueue.add).not.toHaveBeenCalled();
      });

      // ── G2（S7 §2 G2 · 对照 Hatchet `initial_state='CANCELLED'`）──
      // 缺陷：上游失败时，**未声明**失败边的下游以前「连行都不建」，`list_executions`
      // 里查不到「它因为这个原因没跑」，运维只能靠推断。现在补一条**终态 cancelled**
      // 行：只落行、不触发，并把「哪个上游的什么失败」写进 errorMessage。
      describe("G2: 上游失败为未声明失败边的下游落 CANCELLED 行", () => {
        // R4：取消下游的建行走**批量 insert**（不再逐行 save）。替身从 insert 的
        // chunk 参数展开读行，且**只认 insert**——若哪天退回逐行 save，本组用例
        // 立刻红（这正是 R4 的反证面：旧实现 W 次 save，现 ≤ceil(W/500) 次 insert）。
        const cancelledRows = () =>
          execRepo.insert.mock.calls
            .flatMap((call) => (call[0] as any[]) ?? [])
            .filter((row: any) => row?.status === ExecutionStatus.CANCELLED);

        it("G2-①: 未声明失败边的下游在上游 FAILED 时建一条 cancelled 行（errorMessage 含上游 id 与原因）", async () => {
          const exec = {
            id: "e-g2-1",
            status: ExecutionStatus.RUNNING,
            taskId: "t-upstream",
            logs: "",
          };
          // 两次 findOne：handleCallback 读回调行（无 select 投影）；
          // loadUpstreamContext 读上游上下文（带 select）。按 select 有无分发。
          execRepo.findOne.mockImplementation(async (opts?: any) =>
            opts?.select
              ? {
                  id: "e-g2-1",
                  status: ExecutionStatus.FAILED,
                  errorMessage: "compile failed: missing semicolon",
                  failureReason: "script_error",
                  exitCode: 2,
                }
              : exec,
          );
          setupDownstream(
            {
              id: "t-plain",
              name: "report",
              dependencies: { up: "t-upstream" },
            },
            [{ taskId: "t-upstream", status: ExecutionStatus.FAILED }],
          );

          await service.handleCallback([
            {
              executionId: "e-g2-1",
              status: "failed",
              errorMessage: "boom",
            },
          ]);

          const rows = cancelledRows();
          expect(rows).toHaveLength(1);
          // R4：单个下游 = 一次 insert、零次逐行 save（往返数 = 1，不是 W）。
          expect(execRepo.insert).toHaveBeenCalledTimes(1);
          expect(rows[0]).toMatchObject({
            taskId: "t-plain",
            taskName: "report",
            status: ExecutionStatus.CANCELLED,
            // 与真正被扇出触发的行同源：不新造 triggerType 取值（避免三端枚举漂移）
            triggerType: "dependency",
            // G2-风险 1（迁移 1790000000091）：这行是**为可见性合成**的，不是一次
            // 真实尝试——必须打上 synthetic=true，否则它会顶替该下游的「最新执行」，
            // 让孙节点读到 cancelled 而**静默不触发**。
            synthetic: true,
          });
          // 领先的一维（失败原因传递）不许丢：上游执行 id + 上游任务 id + 原始
          // errorMessage + failureReason/exitCode 全在。
          expect(rows[0].errorMessage).toContain("e-g2-1");
          expect(rows[0].errorMessage).toContain("t-upstream");
          expect(rows[0].errorMessage).toContain(
            "compile failed: missing semicolon",
          );
          expect(rows[0].errorMessage).toContain("failureReason=script_error");
          expect(rows[0].errorMessage).toContain("exitCode=2");
          // 只建行、不执行
          expect(taskQueue.add).not.toHaveBeenCalled();
        });

        it("G2-②: 声明了失败边的下游照旧被触发（既有语义未放宽），且不落 cancelled 行", async () => {
          const exec = {
            id: "e-g2-2",
            status: ExecutionStatus.RUNNING,
            taskId: "t-upstream",
            logs: "",
          };
          execRepo.findOne.mockResolvedValue(exec);
          setupDownstream(
            {
              id: "t-compensate",
              name: "rollback",
              dependencies: { up: "t-upstream" },
              runOnUpstreamFailure: true,
            },
            [{ taskId: "t-upstream", status: ExecutionStatus.FAILED }],
          );
          taskQueue.add.mockResolvedValue({});

          await service.handleCallback([
            {
              executionId: "e-g2-2",
              status: "failed",
              errorMessage: "boom",
            },
          ]);

          // 迁移 0079 的补偿/清理链：声明失败边的下游**照旧被执行**
          expect(taskQueue.add).toHaveBeenCalledWith(
            "execute",
            { executionId: expect.any(String) },
            expect.objectContaining({ attempts: expect.any(Number) }),
          );
          // 它与「没跑」是互补的两个群体，不能同时被取消
          expect(cancelledRows()).toHaveLength(0);
        });

        it("G2-③: 上游 SUCCESS + 声明了失败边 ⇒ 正常触发，不被误取消", async () => {
          const exec = {
            id: "e-g2-3",
            status: ExecutionStatus.RUNNING,
            taskId: "t-upstream",
            logs: "",
          };
          execRepo.findOne.mockResolvedValue(exec);
          setupDownstream(
            {
              id: "t-compensate",
              name: "rollback",
              dependencies: { up: "t-upstream" },
              runOnUpstreamFailure: true,
            },
            [{ taskId: "t-upstream", status: ExecutionStatus.SUCCESS }],
          );
          taskQueue.add.mockResolvedValue({});

          await service.handleCallback([
            { executionId: "e-g2-3", status: "success" },
          ]);

          expect(taskQueue.add).toHaveBeenCalledWith(
            "execute",
            { executionId: expect.any(String) },
            expect.objectContaining({ attempts: expect.any(Number) }),
          );
          // 成功边一律不进「取消」分支（cancelledDependents 只在非 SUCCESS 时非空）
          expect(cancelledRows()).toHaveLength(0);
        });

        it("G2-④: cancelled 行不触发它自己的下游（不进队列、不发依赖 claim）", async () => {
          const exec = {
            id: "e-g2-4",
            status: ExecutionStatus.RUNNING,
            taskId: "t-upstream",
            logs: "",
          };
          execRepo.findOne.mockResolvedValue(exec);
          const depQb = setupDownstream(
            {
              id: "t-plain",
              name: "report",
              dependencies: { up: "t-upstream" },
            },
            [{ taskId: "t-upstream", status: ExecutionStatus.FAILED }],
          );

          await service.handleCallback([
            {
              executionId: "e-g2-4",
              status: "failed",
              errorMessage: "boom",
            },
          ]);

          expect(cancelledRows()).toHaveLength(1);
          // 不入队 = 它的下游不会被这一次失败引爆
          expect(taskQueue.add).not.toHaveBeenCalled();
          // 连依赖触发的短窗 claim（条件 UPDATE）都没发——证明它根本没走 trigger 路径
          expect(depQb.update).not.toHaveBeenCalled();
        });

        it("G2-⑤: 该下游另有在途执行（人工/调度触发）时不补 cancelled 行（不撒谎、也不压它的 latest）", async () => {
          const exec = {
            id: "e-g2-5",
            status: ExecutionStatus.RUNNING,
            taskId: "t-upstream",
            logs: "",
          };
          execRepo.findOne.mockResolvedValue(exec);
          setupDownstream(
            {
              id: "t-plain",
              name: "report",
              dependencies: { up: "t-upstream" },
            },
            [{ taskId: "t-upstream", status: ExecutionStatus.FAILED }],
          );
          // 在途判定查询（带 select 投影）返回一条 RUNNING 行；checkDependencies
          // 的历史扫描（无 select）继续返回 setupDownstream 的默认值。
          execRepo.find.mockImplementation(async (opts?: any) => {
            if (opts?.select?.status) {
              return [
                { taskId: "t-plain", status: ExecutionStatus.RUNNING },
              ] as any;
            }
            return [{ taskId: "t-upstream", status: ExecutionStatus.FAILED }];
          });

          await service.handleCallback([
            {
              executionId: "e-g2-5",
              status: "failed",
              errorMessage: "boom",
            },
          ]);

          expect(cancelledRows()).toHaveLength(0);
        });
      });

      // ── G2-风险 1（迁移 1790000000091）：synthetic 行不进「最新执行」查询 ──
      // 扇出路径有**两处**「每个依赖的最新执行」读：① 依赖闸门
      // （areDependenciesSatisfied，本测试里 checkDependencies 触发）；
      // ② 别名哨兵（下游 params 声明 `$upstream("别名")` 时批量取）。
      // 两处都必须带 `synthetic = false`——否则 G2 的合成 cancelled 行会从其中
      // 一条后门重新成为「最新执行」，孙节点随之静默不触发。
      it("G2-风险 1: 扇出路径的每一条「依赖最新执行」查询都带 synthetic=false（闸门 + 别名哨兵同口径）", async () => {
        const exec = {
          id: "e-g2-risk1",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        // 下游声明了别名哨兵 → 别名那条「最新执行」查询也会发；依赖满足 → 会被触发。
        setupDownstream(
          {
            id: "t-alias",
            name: "report",
            dependencies: { up: "t-upstream" },
            params: { q: '$upstream("up").result' },
          },
          [{ taskId: "t-upstream", status: ExecutionStatus.SUCCESS }],
        );
        taskQueue.add.mockResolvedValue({});

        await service.handleCallback([
          { executionId: "e-g2-risk1", status: "success" },
        ]);

        // R7 task-31①：闸门已从逐任务 execRepo.find 改为一条 DISTINCT ON 批读
        // （execRepo.createQueryBuilder("dep")），synthetic 谓词落在 andWhere 上；
        // 别名哨兵那条仍是 execRepo.find（按依赖 id 集合取行）。
        const gateCall = execRepo.createQueryBuilder.mock.calls
          .map((args, i) => ({
            alias: args[0],
            qb: execRepo.createQueryBuilder.mock.results[i]?.value,
          }))
          .find((entry) => entry.alias === "dep");
        expect(gateCall).toBeTruthy();
        expect(gateCall!.qb.andWhere).toHaveBeenCalledWith(
          "dep.synthetic = false",
        );
        const aliasQueries = execRepo.find.mock.calls
          .map((call) => call[0] as any)
          .filter((opts) => opts?.where?.taskId !== undefined);
        expect(aliasQueries.length).toBeGreaterThanOrEqual(1);
        for (const opts of aliasQueries) {
          expect(opts.where.synthetic).toBe(false);
        }
        // 方向性：确实触发了下游（否则「查询发了」这件事本身没有意义）
        expect(taskQueue.add).toHaveBeenCalled();
      });

      it("triggers a dependent task when a SUCCESS callback lands and all deps are satisfied", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        const depQb = setupDownstream(
          { id: "t-downstream", dependencies: { up: "t-upstream" } },
          [{ taskId: "t-upstream", status: ExecutionStatus.SUCCESS }],
        );
        taskQueue.add.mockResolvedValue({});

        const result = await service.handleCallback([
          { executionId: "e-dep", status: "success" },
        ]);

        expect(result[0].success).toBe(true);
        expect(taskQueue.add).toHaveBeenCalledWith(
          "execute",
          { executionId: expect.any(String) },
          expect.objectContaining({ attempts: expect.any(Number) }),
        );
        // NETOPT-1③: 依赖扫描只投影 id+dependencies+params（FEAT-21 哨兵
        // 注入读 params；checkDependencies 读 dependencies、claim/trigger/audit 读 id）
        expect(depQb.select).toHaveBeenCalledWith([
          "t.id",
          // G2：CANCELLED 行要带 taskName（`task_executions.taskName` NOT NULL，
          // 执行列表按它显示「哪个任务没跑」）
          "t.name",
          "t.dependencies",
          "t.params",
          // G6：失败边筛选需要该列
          "t.runOnUpstreamFailure",
        ]);
        // B-3: 过滤下推 SQL——jsonb_typeof 守卫 + 值投影数组包含（吃迁移
        // 1790000000053 的 GIN 索引），上游 id 作为探针参数传入。
        expect(depQb.andWhere).toHaveBeenCalledWith(
          "jsonb_typeof(t.dependencies) = 'object'",
        );
        expect(depQb.andWhere).toHaveBeenCalledWith(
          expect.stringContaining("jsonb_path_query_array(t.dependencies"),
          { depProbe: JSON.stringify(["t-upstream"]) },
        );
      });

      // NETOPT-3②: 扇出全部成功 → 在上游执行行落 depsFiredAt 完成标记
      //（条件 UPDATE：depsFiredAt IS NULL → now，幂等）。重复回调据此
      // 判定"扇出已确认完成"，不再重放。
      it("NETOPT-3②: marks depsFiredAt on the upstream execution after a fully successful fan-out", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        setupDownstream(
          { id: "t-downstream", dependencies: { up: "t-upstream" } },
          [{ taskId: "t-upstream", status: ExecutionStatus.SUCCESS }],
        );
        taskQueue.add.mockResolvedValue({});

        await service.handleCallback([
          { executionId: "e-dep", status: "success" },
        ]);

        expect(execRepo.update).toHaveBeenCalledWith(
          expect.objectContaining({ id: "e-dep", depsFiredAt: IsNull() }),
          expect.objectContaining({ depsFiredAt: expect.any(Date) }),
        );
      });

      it("NETOPT-3②: marks depsFiredAt even when no dependent task exists (vacuous fan-out success)", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        setupDownstream(null, []);
        taskQueue.add.mockResolvedValue({});

        await service.handleCallback([
          { executionId: "e-dep", status: "success" },
        ]);

        expect(execRepo.update).toHaveBeenCalledWith(
          expect.objectContaining({ id: "e-dep", depsFiredAt: IsNull() }),
          expect.objectContaining({ depsFiredAt: expect.any(Date) }),
        );
        expect(taskQueue.add).not.toHaveBeenCalled();
      });

      // NETOPT-3②: 扇出 trigger 失败（入队失败）→ ① 不落 depsFiredAt
      //（重复回调可重放）；② claim 回滚——lastTriggerTime 恢复原值
      //（CAS 钉住 claimedAt），缩小"窗口内重放被吸收"的不可重试窗口。
      it("NETOPT-3②: on trigger failure, depsFiredAt is NOT marked and the claim is rolled back (CAS on claimedAt)", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        const depQb = setupDownstream(
          { id: "t-downstream", dependencies: { up: "t-upstream" } },
          [{ taskId: "t-upstream", status: ExecutionStatus.SUCCESS }],
        );
        // trigger() 内部 taskQueue.add 抛错 → trigger 补偿终态后 rethrow
        taskQueue.add.mockRejectedValue(new Error("redis down"));
        execRepo.update = jest.fn().mockResolvedValue({ affected: 1 });

        const result = await service.handleCallback([
          { executionId: "e-dep", status: "success" },
        ]);

        // 现语义不变：扇出是 best-effort，回调 item 保持 success
        expect(result[0].success).toBe(true);
        // ① 不落完成标记（重复回调遇 NULL 重放）
        expect(execRepo.update).not.toHaveBeenCalled();
        // ② claim 回滚：CAS WHERE 钉住本次 claimedAt + set 回原值
        //（fixture 下游任务无 lastTriggerTime → 恢复 NULL）
        expect(depQb.where).toHaveBeenCalledWith(
          expect.stringContaining('"lastTriggerTime" = :claimedAt'),
          expect.objectContaining({ claimedAt: expect.any(Date) }),
        );
        expect(depQb.set).toHaveBeenCalledWith({ lastTriggerTime: null });
      });

      it("N-14: discard 闸门拒绝下游触发 → claim 回滚但不计扇出失败（warn 降级 + 可重放）", async () => {
        const exec = {
          id: "e-dep-gate",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        const depQb = setupDownstream(
          {
            id: "t-downstream",
            dependencies: { up: "t-upstream" },
            blockStrategy: "discard",
          },
          [{ taskId: "t-upstream", status: ExecutionStatus.SUCCESS }],
        );
        // 下一次闸门调用（下游触发）命中 discard → trigger 抛 409
        mockedGate.mockResolvedValueOnce("skip");
        execRepo.update = jest.fn().mockResolvedValue({ affected: 1 });

        const result = await service.handleCallback([
          { executionId: "e-dep-gate", status: "success" },
        ]);

        // 扇出主链无故障：回调 item 保持 success
        expect(result[0].success).toBe(true);
        // 有意的抑制不计扇出失败 → depsFiredAt 照常落标记
        expect(execRepo.update).toHaveBeenCalled();
        // claim 仍回滚（与失败路径一致，保住重放安全性）
        expect(depQb.set).toHaveBeenCalledWith({ lastTriggerTime: null });
      });

      it("NETOPT-3②: one failing downstream does not starve the remaining dependents (per-task failure isolation)", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        // 两个下游都满足依赖且都赢得 claim；第一个 trigger 入队失败、第二个成功
        const downstreamA = {
          id: "t-down-a",
          dependencies: { up: "t-upstream" },
        };
        const downstreamB = {
          id: "t-down-b",
          dependencies: { up: "t-upstream" },
        };
        // 两个下游都过闸、都赢得 claim（claimAffected=[2] ⇒ 整批 2 个赢家）。
        setupDownstream(
          [downstreamA, downstreamB],
          [{ taskId: "t-upstream", status: ExecutionStatus.SUCCESS }],
          [2],
        );
        taskRepo.findOne.mockResolvedValue(downstreamA as any);
        // trigger() 经 dataSource.transaction 落 PENDING 行——默认事务 manager
        // 只服务 logLineRepo（无 create），需按 setupDownstream 同款覆盖。
        dataSource.transaction.mockImplementation((fn: any) =>
          fn({
            create: jest
              .fn()
              .mockReturnValue({ id: "down-exec-1", status: "pending" }),
            save: jest
              .fn()
              .mockResolvedValue({ id: "down-exec-1", status: "pending" }),
          }),
        );
        taskQueue.add
          .mockRejectedValueOnce(new Error("redis down"))
          .mockResolvedValueOnce({});
        execRepo.update = jest.fn().mockResolvedValue({ affected: 1 });

        const result = await service.handleCallback([
          { executionId: "e-dep", status: "success" },
        ]);

        expect(result[0].success).toBe(true);
        // 旧实现外层 catch 一断全断：第一个下游 trigger 失败后第二个永远
        // 等不到触发。新实现逐任务隔离——第二个下游仍被触发。
        expect(taskQueue.add).toHaveBeenCalledTimes(2);
        // 部分失败 → 不落完成标记（重放判据保留）
        expect(execRepo.update).not.toHaveBeenCalled();
      });

      // R-28（DEEP_REVIEW 0ef3bbe）: 依赖触发的两条系统性缺口回归——
      // ① execution.triggerType 旧实现经 this.trigger(task.id, {}) 误记为
      //    "manual"，应为 "dependency"（下游据此区分手动/依赖来源）；
      // ② 依赖触发无 user 主体、绕过控制器审计，须补系统动作审计。
      it("R-28: 依赖触发落库 triggerType='dependency' 并写系统审计", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        const depQb = setupDownstream(
          { id: "t-downstream", dependencies: { up: "t-upstream" } },
          [{ taskId: "t-upstream", status: ExecutionStatus.SUCCESS }],
        );
        taskQueue.add.mockResolvedValue({});

        // 捕获依赖触发链路落库的执行行（trigger() 经 transaction.manager.create）
        const created: Array<Record<string, unknown>> = [];
        dataSource.transaction.mockImplementation((fn: any) =>
          fn({
            create: jest.fn((_entity: unknown, payload: unknown) => {
              created.push(payload as Record<string, unknown>);
              return { id: "down-exec-1", status: "pending" };
            }),
            save: jest
              .fn()
              .mockResolvedValue({ id: "down-exec-1", status: "pending" }),
          }),
        );

        await service.handleCallback([
          { executionId: "e-dep", status: "success" },
        ]);

        // 依赖确实被触发（claim + 入队）
        expect(depQb.update).toHaveBeenCalled();
        expect(taskQueue.add).toHaveBeenCalledTimes(1);
        // ① triggerType 记为 dependency（旧实现为 manual）
        expect(created.some((p) => p.triggerType === "dependency")).toBe(true);
        expect(created.every((p) => p.triggerType !== "manual")).toBe(true);
        // ② 系统动作审计写入（无 user 主体 → username=system:dependency）
        expect(auditMock.log).toHaveBeenCalledWith(
          expect.objectContaining({
            username: "system:dependency",
            action: "task.trigger_dependency",
            resource: "task",
            resourceId: "t-downstream",
            detail: expect.objectContaining({
              triggerType: "dependency",
              upstreamTaskId: "t-upstream",
            }),
          }),
        );
      });

      it("R4-P3: claims the downstream via a short-window conditional UPDATE on lastTriggerTime before triggering", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        const depQb = setupDownstream(
          { id: "t-downstream", dependencies: { up: "t-upstream" } },
          [{ taskId: "t-upstream", status: ExecutionStatus.SUCCESS }],
        );
        taskQueue.add.mockResolvedValue({});

        await service.handleCallback([
          { executionId: "e-dep", status: "success" },
        ]);

        // The claim ran a conditional UPDATE guarded by the dedup window.
        expect(depQb.update).toHaveBeenCalled();
        expect(depQb.set).toHaveBeenCalledWith(
          expect.objectContaining({ lastTriggerTime: expect.any(Date) }),
        );
        expect(depQb.where).toHaveBeenCalledWith(
          expect.stringContaining('"lastTriggerTime"'),
          expect.objectContaining({ windowStart: expect.any(Date) }),
        );
        expect(taskQueue.add).toHaveBeenCalledTimes(1);
      });

      it("R4-P3: two concurrent SUCCESS callbacks for two upstreams trigger the downstream exactly once", async () => {
        const downstream = {
          id: "t-downstream",
          dependencies: { a: "t-up-a", b: "t-up-b" },
        };
        execRepo.findOne
          .mockResolvedValueOnce({
            id: "e-a",
            status: ExecutionStatus.RUNNING,
            taskId: "t-up-a",
            logs: "",
          })
          .mockResolvedValueOnce({
            id: "e-b",
            status: ExecutionStatus.RUNNING,
            taskId: "t-up-b",
            logs: "",
          });
        // Both fan-outs pass checkDependencies (both upstreams SUCCESS) — the
        // short-window DB claim then serializes them: first wins, second loses.
        setupDownstream(
          downstream,
          [
            { taskId: "t-up-a", status: ExecutionStatus.SUCCESS },
            { taskId: "t-up-b", status: ExecutionStatus.SUCCESS },
          ],
          [1, 0],
        );

        await Promise.all([
          service.handleCallback([{ executionId: "e-a", status: "success" }]),
          service.handleCallback([{ executionId: "e-b", status: "success" }]),
        ]);

        // Exactly ONE downstream execution enqueued across both fan-outs.
        expect(taskQueue.add).toHaveBeenCalledTimes(1);
        expect(taskQueue.add).toHaveBeenCalledWith(
          "execute",
          { executionId: "down-exec-1" },
          expect.objectContaining({ attempts: expect.any(Number) }),
        );
      });

      it("R4-P3: a fan-out that loses the claim skips the downstream trigger without enqueueing", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        setupDownstream(
          { id: "t-downstream", dependencies: { up: "t-upstream" } },
          [{ taskId: "t-upstream", status: ExecutionStatus.SUCCESS }],
          [0],
        );

        const result = await service.handleCallback([
          { executionId: "e-dep", status: "success" },
        ]);

        expect(result[0].success).toBe(true);
        expect(taskQueue.add).not.toHaveBeenCalled();
      });

      it("does not trigger the downstream task when its other dependencies are not yet satisfied", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        setupDownstream(
          {
            id: "t-downstream",
            dependencies: { up: "t-upstream", other: "t-other" },
          },
          // latest execution of t-other FAILED → deps unmet
          [
            { taskId: "t-upstream", status: ExecutionStatus.SUCCESS },
            { taskId: "t-other", status: ExecutionStatus.FAILED },
          ],
        );

        await service.handleCallback([
          { executionId: "e-dep", status: "success" },
        ]);

        expect(taskQueue.add).not.toHaveBeenCalled();
      });

      it("does not trigger dependents on a FAILED callback", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        setupDownstream(
          { id: "t-downstream", dependencies: { up: "t-upstream" } },
          [{ taskId: "t-upstream", status: ExecutionStatus.FAILED }],
        );

        await service.handleCallback([
          { executionId: "e-dep", status: "failed" },
        ]);

        expect(taskQueue.add).not.toHaveBeenCalled();
      });

      // NETOPT-3②: 幂等语义收敛到 depsFiredAt 标记——重复回调只在
      // 「SUCCESS 终态 + 标记为空」时重放扇出；已标记（扇出已确认完成）
      // 的行不再重放。
      it("is idempotent: a duplicate (already terminal, depsFiredAt marked) success callback must not re-trigger dependents", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.SUCCESS,
          taskId: "t-upstream",
          logs: "",
          depsFiredAt: new Date(),
        };
        execRepo.findOne.mockResolvedValue(exec);
        setupDownstream(
          { id: "t-downstream", dependencies: { up: "t-upstream" } },
          [{ taskId: "t-upstream", status: ExecutionStatus.SUCCESS }],
        );

        const result = await service.handleCallback([
          { executionId: "e-dep", status: "success" },
        ]);

        // makeRepo QB returns affected=0 for already-terminal rows, which is
        // the production duplicate-callback path: no slot release, no fan-out.
        expect(result[0].success).toBe(true);
        expect(mockedReleaseSlot).not.toHaveBeenCalled();
        expect(taskQueue.add).not.toHaveBeenCalled();
      });

      // NETOPT-3②: 丢失补偿重放——winner 扇出前崩溃（执行器整批重发落
      // affected=0）或扇出 trigger 失败后，depsFiredAt 留 NULL；重复回调
      // 读到 SUCCESS + NULL 标记必须重放扇出。
      it("replays the dependency fan-out on a duplicate success callback when depsFiredAt is still NULL", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.SUCCESS,
          taskId: "t-upstream",
          logs: "",
          depsFiredAt: null,
        };
        execRepo.findOne.mockResolvedValue(exec);
        setupDownstream(
          { id: "t-downstream", dependencies: { up: "t-upstream" } },
          [{ taskId: "t-upstream", status: ExecutionStatus.SUCCESS }],
        );
        taskQueue.add.mockResolvedValue({});

        const result = await service.handleCallback([
          { executionId: "e-dep", status: "success" },
        ]);

        expect(result[0].success).toBe(true);
        // 扇出重放确实发生了（claim + 下游入队 + 完成标记回填）
        expect(taskQueue.add).toHaveBeenCalledTimes(1);
        expect(taskQueue.add).toHaveBeenCalledWith(
          "execute",
          { executionId: "down-exec-1" },
          expect.objectContaining({ attempts: expect.any(Number) }),
        );
        expect(execRepo.update).toHaveBeenCalledWith(
          expect.objectContaining({ id: "e-dep", depsFiredAt: IsNull() }),
          expect.objectContaining({ depsFiredAt: expect.any(Date) }),
        );
      });

      it("NETOPT-3②: a duplicate callback whose execution has no taskId must not attempt a replay", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.SUCCESS,
          taskId: null,
          logs: "",
          depsFiredAt: null,
        };
        execRepo.findOne.mockResolvedValue(exec);
        // 无下游可重放：扇出扫描不发生（taskId 缺失直接短路）
        const scanQb = setupDownstream(
          { id: "t-downstream", dependencies: {} },
          [],
        );
        await service.handleCallback([
          { executionId: "e-dep", status: "success" },
        ]);
        expect(scanQb.getMany).not.toHaveBeenCalled();
      });

      it("fan-out errors do not fail the callback result (best-effort)", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        taskRepo.createQueryBuilder.mockImplementation(() => {
          throw new Error("dependency scan exploded");
        });

        const result = await service.handleCallback([
          { executionId: "e-dep", status: "success" },
        ]);

        expect(result[0].success).toBe(true);
      });

      it("fan-out claim failure inside trigger does not fail the callback (best-effort)", async () => {
        const exec = {
          id: "e-dep",
          status: ExecutionStatus.RUNNING,
          taskId: "t-upstream",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        setupDownstream(
          { id: "t-downstream", dependencies: { up: "t-upstream" } },
          [{ taskId: "t-upstream", status: ExecutionStatus.SUCCESS }],
        );
        // Downstream trigger creates the execution, then enqueue fails —
        // trigger() compensates and throws; the callback must stay success.
        taskQueue.add.mockRejectedValue(new Error("redis down"));
        execRepo.update = jest.fn().mockResolvedValue({ affected: 1 });

        const result = await service.handleCallback([
          { executionId: "e-dep", status: "success" },
        ]);

        expect(result[0].success).toBe(true);
      });
    });

    describe("storeLogLines transactionality (R4-P2)", () => {
      const callbackWithLogs = (logs: string) => [
        { executionId: "e1", status: "success" as const, logs },
      ];

      it("wraps delete + chunked inserts in ONE DB transaction (replace mode)", async () => {
        const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "" };
        execRepo.findOne.mockResolvedValue(exec);
        logLineRepo.save.mockResolvedValue({});
        await service.handleCallback(callbackWithLogs("l0\nl1\nl2"));

        expect(dataSource.transaction).toHaveBeenCalledTimes(1);
        // The delete runs through the transaction manager, not the repo.
        expect(logLineRepo.delete).toHaveBeenCalledWith({ executionId: "e1" });
      });

      it("rolls back on a mid-insert failure so the pre-existing rows survive", async () => {
        const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "" };
        execRepo.findOne.mockResolvedValue(exec);
        // Emulate DB transaction semantics: writes are staged and become
        // visible only at commit; a mid-insert failure aborts the callback
        // so the delete inside the transaction is rolled back too.
        const committed = ["old-0", "old-1"]; // pre-existing rows
        dataSource.transaction.mockImplementation(async (fn: any) => {
          const staged: string[] = [];
          let cleared = false;
          const manager = {
            delete: jest.fn(async () => {
              cleared = true;
            }),
            save: jest.fn(async (_t: unknown, rows: any[]) => {
              if (rows.some((r) => r.content === "boom")) {
                throw new Error("insert failed: connection reset");
              }
              staged.push(...rows.map((r) => r.content));
            }),
          };
          await fn(manager);
          // commit point — only reached when nothing threw
          if (cleared) committed.length = 0;
          committed.push(...staged);
        });

        const result = await service.handleCallback(
          callbackWithLogs("new-0\nboom\nnew-2"),
        );

        expect(result[0].success).toBe(false);
        expect(result[0].error).toMatch(/connection reset/);
        // Rollback: the pre-existing rows are untouched — the in-transaction
        // delete never became visible.
        expect(committed).toEqual(["old-0", "old-1"]);
      });

      // 巡查·静默吞错收口：s3GetExistingLog 的 catch 必须可见（warn）——
      // 它承接「对象不存在（正常）」与「S3 故障/超量（异常）」两类结局，
      // bare catch 会把 BUG-06 内容并集的 existing 静默置空，fallback 落库
      // 的日志缺前几页且零痕迹。
      it("s3GetExistingLog: S3 读异常 → warn 一次且返回 null（best-effort 语义不变）", async () => {
        const warnSpy = jest
          .spyOn((service as any).logger, "warn")
          .mockImplementation(() => undefined);
        const failingS3 = {
          objectKey: (id: string) => `execution-logs/${id}.log.gz`,
          get: jest.fn().mockRejectedValue(new Error("S3 read timeout")),
        } as never;
        const out = await (service as any)["s3GetExistingLog"](
          failingS3,
          "e-s3",
        );
        expect(out).toBeNull();
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining("S3 existing log read failed"),
        );
        warnSpy.mockRestore();
      });

      it("append mode (backfill page 2+) skips the delete but still commits atomically", async () => {
        const exec = {
          id: "e1",
          status: ExecutionStatus.RUNNING,
          executorAddress: "exec-1:8002",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        const axios = (await import("axios")).default;
        (axios.get as jest.Mock).mockClear();
        (axios.get as jest.Mock)
          .mockResolvedValueOnce({
            data: { lines: ["p0-a", "p0-b"], totalLines: 4, hasMore: true },
          })
          .mockResolvedValueOnce({
            data: { lines: ["p1-a", "p1-b"], totalLines: 4, hasMore: false },
          });
        logLineRepo.save.mockResolvedValue({});

        await service.handleCallback([
          {
            executionId: "e1",
            status: "success",
            executorAddress: "exec-1:8002",
            logs: "...[truncated, total 50000 chars]...",
          },
        ]);

        // Two transactional stores (page 0 replace + page 1 append).
        expect(dataSource.transaction).toHaveBeenCalledTimes(2);
        // Replace delete only inside the first transaction.
        expect(logLineRepo.delete).toHaveBeenCalledTimes(1);
        // All four lines persisted across the two transactions.
        const created = logLineRepo.create.mock.calls.map((c: any) => c[0]);
        expect(created).toEqual([
          { executionId: "e1", lineNumber: 0, content: "p0-a", level: null },
          { executionId: "e1", lineNumber: 1, content: "p0-b", level: null },
          { executionId: "e1", lineNumber: 2, content: "p1-a", level: null },
          { executionId: "e1", lineNumber: 3, content: "p1-b", level: null },
        ]);
      });
    });

    it("rejects callback when executorAddress does not match the execution", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "executor-a:8002",
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);

      const result = await service.handleCallback([
        {
          executionId: "e1",
          status: "success",
          executorAddress: "executor-b:8002",
        },
      ]);

      expect(result[0]).toEqual({
        executionId: "e1",
        success: false,
        error: "Executor address mismatch",
      });
      expect(exec.status).toBe(ExecutionStatus.RUNNING);
      expect(execRepo.save).not.toHaveBeenCalled();
      expect(mockedReleaseSlot).not.toHaveBeenCalled();
    });

    // ADR-017 阶段 3（复查补口）反证：回调闸必须以**凭据所属行**为准，而非
    // 地址字符串。阶段 3 允许 pull 同址多行并存（ADR-017 §5）——两台自报同一
    // 地址时「地址相等」恒成立，纯地址判据拦不住串台（迁移 1790000000055 的
    // 类注释已把这条列为待修面）。
    //
    // 反证：删掉 handleCallback 里的 credentialExecutorId 判定 → 本用例转红
    // （会因地址相等而放行）。
    it("ADR-017: rejects callback whose credential belongs to a DIFFERENT row at the SAME address", async () => {
      // 执行派发到了 row-A（同址 10.0.0.9:3002，但行身份不同）。
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "10.0.0.9:3002",
        executorId: "row-a",
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);

      const result = await service.handleCallback(
        [
          {
            executionId: "e1",
            status: "success",
            executorAddress: "10.0.0.9:3002",
          },
        ],
        // 服务端推导：presented 凭据属于 row-b（同址另一台）。
        new Map([["10.0.0.9:3002", "row-b"]]),
      );

      expect(result[0]).toEqual({
        executionId: "e1",
        success: false,
        error: "Executor identity mismatch",
      });
      // 未终态化、未释放槽位（拒绝发生在终态跃迁之前）。
      expect(exec.status).toBe(ExecutionStatus.RUNNING);
      expect(execRepo.save).not.toHaveBeenCalled();
      expect(mockedReleaseSlot).not.toHaveBeenCalled();
    });

    it("ADR-017: accepts callback when the credential row MATCHES the dispatched row", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "10.0.0.9:3002",
        executorId: "row-a",
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);

      const result = await service.handleCallback(
        [
          {
            executionId: "e1",
            status: "success",
            executorAddress: "10.0.0.9:3002",
          },
        ],
        new Map([["10.0.0.9:3002", "row-a"]]),
      );

      expect(result[0]).toEqual({ executionId: "e1", success: true });
    });

    // ── ADR-017 阶段 3 / 协议 v6（方案 C）：行身份三级阶梯的第一级 ──────────
    // 指纹**独立于令牌类型**，故「共享令牌 + 同址多行」这一组合也能拿到行
    // 身份——这正是本方案补的缺口（shared token 不绑定任何行，第二级拿不到）。
    describe("ADR-017 v6: callback fingerprint row identity (tier 1)", () => {
      const FP_A = "a".repeat(64);

      it("rejects when the FINGERPRINT row differs from the dispatched row (shared-token case: no credential tier)", async () => {
        const exec = {
          id: "e1",
          status: ExecutionStatus.RUNNING,
          executorAddress: "10.0.0.9:3002",
          executorId: "row-a",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);

        const result = await service.handleCallback(
          [
            {
              executionId: "e1",
              status: "success",
              executorAddress: "10.0.0.9:3002",
              deviceFingerprint: FP_A,
            },
          ],
          // 共享令牌路径：凭据不绑定任何行 → 第二级为 null（复现缺口场景）。
          new Map([["10.0.0.9:3002", null]]),
          // 第一级：该指纹解析到 row-b（同址另一台）。
          new Map([["e1", "row-b"]]),
        );

        expect(result[0]).toEqual({
          executionId: "e1",
          success: false,
          error: "Executor identity mismatch",
        });
        expect(exec.status).toBe(ExecutionStatus.RUNNING);
        expect(mockedReleaseSlot).not.toHaveBeenCalled();
      });

      it("accepts when the FINGERPRINT row matches the dispatched row", async () => {
        const exec = {
          id: "e1",
          status: ExecutionStatus.RUNNING,
          executorAddress: "10.0.0.9:3002",
          executorId: "row-a",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);

        const result = await service.handleCallback(
          [
            {
              executionId: "e1",
              status: "success",
              executorAddress: "10.0.0.9:3002",
              deviceFingerprint: FP_A,
            },
          ],
          new Map([["10.0.0.9:3002", null]]),
          new Map([["e1", "row-a"]]),
        );

        expect(result[0]).toEqual({ executionId: "e1", success: true });
      });

      it("fingerprint tier OUTRANKS the credential tier (v6 executor reporting its own row)", async () => {
        // 构造一个只有指纹能判对的场景：凭据归属行解析失败（null），而指纹
        // 命中正确行 → 必须放行（若误用地址判据，同址相等也会放行，故本用例
        // 断言的是「指纹先于凭据被采纳」且无异常）。
        const exec = {
          id: "e1",
          status: ExecutionStatus.RUNNING,
          executorAddress: "10.0.0.9:3002",
          executorId: "row-a",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);

        const result = await service.handleCallback(
          [
            {
              executionId: "e1",
              status: "success",
              executorAddress: "10.0.0.9:3002",
              deviceFingerprint: FP_A,
            },
          ],
          new Map([["10.0.0.9:3002", "row-b"]]), // 凭据说 row-b（会误判）
          new Map([["e1", "row-a"]]), // 指纹说 row-a（正确）
        );

        // 指纹优先 → 采纳正确行 → 放行。
        expect(result[0]).toEqual({ executionId: "e1", success: true });
      });

      it("absent fingerprint (legacy v5 executor) falls back to the credential tier unchanged", async () => {
        const exec = {
          id: "e1",
          status: ExecutionStatus.RUNNING,
          executorAddress: "10.0.0.9:3002",
          executorId: "row-a",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);

        const result = await service.handleCallback(
          [
            {
              executionId: "e1",
              status: "success",
              executorAddress: "10.0.0.9:3002",
            },
          ],
          new Map([["10.0.0.9:3002", null]]),
          new Map(), // 无指纹条目
        );

        expect(result[0]).toEqual({ executionId: "e1", success: true });
      });

      // 反证（本轮实测发现并修掉的自身缺陷）：指纹必须**按 executionId 分键**。
      // 同批次里可以有两个同址但不同行的执行（ADR-017 §5，pull 同址多行并存），
      // 各自上报自己的指纹。若按 address 分键（且落在批次去重守卫之后），只有
      // 第一条会被解析，第二条被拿第一条的行去判定 → **误拒合法回调**。
      //
      // 反证：把 task.service 的取值改回 `?.get(cb.executorAddress)`（或把控制器
      // 的 set 改回按 addr 分键）→ 第二条（e2）转红为 identity mismatch。
      it("keys the fingerprint tier by executionId, not address (two same-address rows in ONE batch)", async () => {
        const ADDR = "10.0.0.9:3002";
        const FP_A = "a".repeat(64);
        const FP_B = "b".repeat(64);
        const execA = {
          id: "e1",
          status: ExecutionStatus.RUNNING,
          executorAddress: ADDR,
          executorId: "row-a",
          logs: "",
        };
        const execB = {
          id: "e2",
          status: ExecutionStatus.RUNNING,
          executorAddress: ADDR,
          executorId: "row-b",
          logs: "",
        };
        execRepo.find.mockResolvedValue([execA, execB]);

        const result = await service.handleCallback(
          [
            {
              executionId: "e1",
              status: "success",
              executorAddress: ADDR,
              deviceFingerprint: FP_A,
            },
            {
              executionId: "e2",
              status: "success",
              executorAddress: ADDR,
              deviceFingerprint: FP_B,
            },
          ],
          new Map([[ADDR, null]]),
          new Map([
            ["e1", "row-a"],
            ["e2", "row-b"],
          ]),
        );

        expect(result).toEqual([
          { executionId: "e1", success: true },
          { executionId: "e2", success: true },
        ]);
      });
    });

    it("ADR-017: shared-token path (no credential row) falls back to the address gate unchanged", async () => {
      // 共享令牌不绑定任何行 → 映射值为 null → 行身份判据不参与，
      // 保留原有地址相等判据（行为与引入前逐字节一致）。
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "10.0.0.9:3002",
        executorId: "row-a",
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);

      const result = await service.handleCallback(
        [
          {
            executionId: "e1",
            status: "success",
            executorAddress: "10.0.0.9:3002",
          },
        ],
        new Map([["10.0.0.9:3002", null]]),
      );

      expect(result[0]).toEqual({ executionId: "e1", success: true });
    });

    // ARCH-21: 执行器回调真实终态发布领域事件（原「改动1」告警直调解耦；
    // 通知语义等价性在 listener spec 断言，此处只验事件发布与主链无感）。
    describe("execution terminal domain events (ARCH-21)", () => {
      it("emits execution.failed on a FAILED callback with full listener payload", async () => {
        const exec = {
          id: "e1",
          taskId: "t1",
          taskName: "nightly-etl",
          status: ExecutionStatus.RUNNING,
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        taskRepo.findOne.mockResolvedValue({
          id: "t1",
          alarmEmail: "ops@example.com",
          alarmChannels: ["email", "slack"],
        });

        const result = await service.handleCallback([
          {
            executionId: "e1",
            status: "failed",
            errorMessage: "Traceback: divide by zero",
          },
        ]);

        expect(result[0].success).toBe(true);
        expect(eventBus.emit).toHaveBeenCalledTimes(1);
        const [event, payload] = eventBus.emit.mock.calls[0];
        expect(event).toBe(DOMAIN_EVENTS.EXECUTION_FAILED);
        expect(payload).toEqual(
          expect.objectContaining({
            executionId: "e1",
            taskId: "t1",
            taskName: "nightly-etl",
            status: "failed",
            // 推断分类与旧告警摘要同源（inferFailureReason：Traceback→script_error）
            failureReason: "script_error",
            errorMessage: "Traceback: divide by zero",
            aiAnalysis: null,
          }),
        );
        expect(typeof payload.finishedAt).toBe("string");
        expect(Number.isFinite(Date.parse(payload.finishedAt))).toBe(true);
        expect(typeof payload.durationMs).toBe("number");
        // 红线：主链不再触达 NotificationService（本 describe 全程无该桩）。
      });

      it("emits execution.failed with status timeout on a TIMEOUT callback", async () => {
        const exec = {
          id: "e1",
          taskId: "t1",
          taskName: "job",
          status: ExecutionStatus.RUNNING,
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        taskRepo.findOne.mockResolvedValue(null);

        await service.handleCallback([
          {
            executionId: "e1",
            status: "failed",
            errorMessage: "Execution timed out",
          },
        ]);

        expect(exec.status).toBe(ExecutionStatus.TIMEOUT);
        expect(eventBus.emit).toHaveBeenCalledTimes(1);
        const [event, payload] = eventBus.emit.mock.calls[0];
        expect(event).toBe(DOMAIN_EVENTS.EXECUTION_FAILED);
        expect(payload.status).toBe("timeout");
        expect(payload.failureReason).toBe("timeout");
      });

      it("emits execution.completed on a SUCCESS callback (and NOT execution.failed)", async () => {
        const exec = {
          id: "e1",
          taskId: "t1",
          taskName: "job",
          status: ExecutionStatus.RUNNING,
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);

        await service.handleCallback([
          { executionId: "e1", status: "success" },
        ]);

        expect(eventBus.emit).toHaveBeenCalledTimes(1);
        const [event, payload] = eventBus.emit.mock.calls[0];
        expect(event).toBe(DOMAIN_EVENTS.EXECUTION_COMPLETED);
        expect(payload.status).toBe("success");
        expect(payload.failureReason).toBeNull();
      });

      it("BUG-21: publishTerminalEventForDispatch 复用同一 payload 构造（派发失败终态也走领域事件）", () => {
        const exec = {
          id: "e9",
          taskId: "t9",
          taskName: "dispatch-failed-job",
          status: ExecutionStatus.FAILED,
          failureReason: ExecutionFailureReason.EXECUTOR_OFFLINE,
          errorMessage:
            "No online executors match the requested group/tags/runtime",
          logs: "stack line",
          startTime: new Date(Date.now() - 1500),
          endTime: undefined,
          duration: undefined,
        } as never;

        service.publishTerminalEventForDispatch(exec, {
          errorMessage: "No online executors available",
          logs: "stack line",
        });

        expect(eventBus.emit).toHaveBeenCalledTimes(1);
        const [event, payload] = eventBus.emit.mock.calls[0];
        // FAILED → execution.failed（SUCCESS→completed 映射由既有用例覆盖）
        expect(event).toBe(DOMAIN_EVENTS.EXECUTION_FAILED);
        expect(payload.executionId).toBe("e9");
        expect(payload.failureReason).toBe(
          ExecutionFailureReason.EXECUTOR_OFFLINE,
        );
        expect(payload.errorMessage).toContain("No online executors");
        // duration 缺失时按 startTime→finishedAt 计算（不为 null/NaN）
        expect(typeof payload.durationMs).toBe("number");
        expect(Number.isFinite(payload.durationMs as number)).toBe(true);
        expect(typeof payload.finishedAt).toBe("string");
      });

      // rt-3：终态事件载荷只带派生 logHead（首行，硬切 500）——此前携带回调
      // 原始 logs（DTO 上限 512_000 字符）。该载荷会被（a）序列化后 PUBLISH 到
      // Redis（逐副本一份），（b）每条 /executions/stream 连接各自再
      // JSON.stringify 一遍写 socket，而唯一消费方只取首行做告警回退。
      it("rt-3: 512KB 回调 logs 不进事件载荷——只留 ≤500 字符的首行 logHead", async () => {
        const exec = {
          id: "e1",
          taskId: "t1",
          taskName: "nightly-etl",
          status: ExecutionStatus.RUNNING,
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
        logLineRepo.save.mockResolvedValue({});

        const head = "E: connect ECONNREFUSED 10.0.0.9:5432";
        const bigLogs = `${head}\n${"y".repeat(512 * 1024)}`;
        // 前置：确实是 512KB 级别的载荷（否则本用例测不到放大面）
        expect(bigLogs.length).toBeGreaterThan(500 * 1024);

        await service.handleCallback([
          { executionId: "e1", status: "success", logs: bigLogs },
        ]);

        expect(eventBus.emit).toHaveBeenCalledTimes(1);
        const [event, payload] = eventBus.emit.mock.calls[0];
        expect(event).toBe(DOMAIN_EVENTS.EXECUTION_COMPLETED);
        // 新契约：字段**完全不存在**（不是空串/不是截断版——事件只传事实+句柄）
        expect(payload).not.toHaveProperty("logs");
        expect(Object.keys(payload)).toContain("logHead");
        expect(payload.logHead).toBe(head);
        expect(payload.logHead.length).toBeLessThanOrEqual(500);

        // 载荷量级：从 ~512KB 降到 <1KB（Redis 广播 × 副本数、
        // SSE × 连接数两处放大同时消失）。
        const serialized = JSON.stringify(payload);
        expect(serialized.length).toBeLessThan(1024);
        expect(serialized.length).toBeLessThan(bigLogs.length / 500);
      });

      it("rt-3: logHead 边界——首行超 500 硬切；首行遇 CRLF 只取首行且不带尾随 \\r", async () => {
        const stubExec = (id: string) => ({
          id,
          taskId: "t1",
          taskName: "job",
          status: ExecutionStatus.RUNNING,
          logs: "",
        });

        // ① 首行 800 字符（其后仍有内容）→ 硬切 500，不带第二行
        execRepo.findOne.mockResolvedValue(stubExec("e1"));
        execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
        logLineRepo.save.mockResolvedValue({});
        await service.handleCallback([
          {
            executionId: "e1",
            status: "failed",
            logs: `${"x".repeat(800)}\nsecond line`,
          },
        ]);
        const first = eventBus.emit.mock.calls[0][1] as { logHead: string };
        expect(first.logHead.length).toBe(500);
        expect(first.logHead).toBe("x".repeat(500));

        // ② Windows 换行：首行 "boom line"，尾随 \r 必须被剥掉（旧实现
        // `logs.split("\n")[0]` 会把 \r 留进告警摘要）
        eventBus.emit.mockClear();
        execRepo.findOne.mockResolvedValue(stubExec("e2"));
        await service.handleCallback([
          {
            executionId: "e2",
            status: "failed",
            logs: "boom line\r\nmore detail",
          },
        ]);
        const second = eventBus.emit.mock.calls[0][1] as { logHead: string };
        expect(second.logHead).toBe("boom line");
        expect(second.logHead).not.toContain("\r");
        expect(second.logHead).not.toContain("more detail");
      });

      it("BUG-21: eventBus 缺席（@Optional）时静默跳过，不抛", () => {
        const svc = new TaskService(
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          null as never,
          null as never,
          null as never,
          null as never,
          null as never,
          // TASK-PROJ-01: Project 仓储（@Optional）
          null as never,
          // R-28: 新增 @Optional audit 构造参数
          null as never,
        );
        expect(() =>
          svc.publishTerminalEventForDispatch(
            { id: "e1", status: ExecutionStatus.FAILED } as never,
            { errorMessage: "x" },
          ),
        ).not.toThrow();
      });

      it("does NOT emit on a rejected callback (address mismatch / not found) or a duplicate winner", async () => {
        const exec = {
          id: "e1",
          taskId: "t1",
          taskName: "job",
          status: ExecutionStatus.RUNNING,
          executorAddress: "addr-1",
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);

        // 地址不符：UPDATE 前即拒绝——不 emit。
        await service.handleCallback([
          {
            executionId: "e1",
            status: "success",
            executorAddress: "other:9",
          },
        ]);
        expect(eventBus.emit).not.toHaveBeenCalled();

        // 首个 winner 回调：emit 一次。
        await service.handleCallback([
          { executionId: "e1", status: "success", executorAddress: "addr-1" },
        ]);
        expect(eventBus.emit).toHaveBeenCalledTimes(1);

        // 重复回调（行已终态，affected=0 分支）：不再 emit——保证
        // 「每个终态恰好一个事件」与旧「每个失败执行一次告警」不变量一致。
        exec.status = ExecutionStatus.SUCCESS;
        await service.handleCallback([
          { executionId: "e1", status: "success", executorAddress: "addr-1" },
        ]);
        expect(eventBus.emit).toHaveBeenCalledTimes(1);
      });

      // CORE-04: 超时终态落定后的动作兑现——kill_retry re-enqueue /
      // notify_only 显式 no-op / 缺省 kill 无追加动作 / re-enqueue 失败
      // fail-open（终态已落定）。均断言在唯一 winner 分支恰好一次。
      describe("timeout action (CORE-04)", () => {
        const timeoutExec = (extra: Record<string, unknown> = {}) => ({
          id: "e1",
          taskId: "t1",
          taskName: "job",
          status: ExecutionStatus.RUNNING,
          logs: "",
          ...extra,
        });
        const timeoutCb = {
          executionId: "e1",
          status: "failed" as const,
          failureReason: ExecutionFailureReason.TIMEOUT,
          errorMessage: "Task timeout after 60s",
        };

        it("kill_retry: re-enqueues via scheduleRetryAfterRecovery with the timeout_retry trigger", async () => {
          const exec = timeoutExec();
          execRepo.findOne.mockResolvedValue(exec);
          taskRepo.findOne.mockResolvedValue({
            id: "t1",
            name: "job",
            timeoutAction: "kill_retry",
            maxRetry: 3,
          });

          await service.handleCallback([timeoutCb]);

          expect(execRepo.createQueryBuilder).toHaveBeenCalled();
          expect(exec.status).toBe(ExecutionStatus.TIMEOUT);
          expect(
            executorServiceMock.scheduleRetryAfterRecovery,
          ).toHaveBeenCalledTimes(1);
          expect(
            executorServiceMock.scheduleRetryAfterRecovery,
          ).toHaveBeenCalledWith(
            expect.objectContaining({ id: "t1", timeoutAction: "kill_retry" }),
            exec,
            "timeout_retry",
          );
        });

        it("notify_only: no re-enqueue, terminal TIMEOUT preserved, failure event still emitted once", async () => {
          const exec = timeoutExec();
          execRepo.findOne.mockResolvedValue(exec);
          taskRepo.findOne.mockResolvedValue({
            id: "t1",
            name: "job",
            timeoutAction: "notify_only",
          });

          const result = await service.handleCallback([timeoutCb]);

          expect(result[0].success).toBe(true);
          expect(exec.status).toBe(ExecutionStatus.TIMEOUT);
          expect(
            executorServiceMock.scheduleRetryAfterRecovery,
          ).not.toHaveBeenCalled();
          // ARCH-21: 原「失败告警恰好一次」不变量以事件形式保持——
          // execution.failed 在 TIMEOUT 终态 winner 上恰好 emit 一次。
          expect(eventBus.emit).toHaveBeenCalledTimes(1);
          expect(eventBus.emit.mock.calls[0][0]).toBe(
            DOMAIN_EVENTS.EXECUTION_FAILED,
          );
        });

        it("default kill (null action): no re-enqueue (existing behavior)", async () => {
          execRepo.findOne.mockResolvedValue(timeoutExec());
          taskRepo.findOne.mockResolvedValue({
            id: "t1",
            name: "job",
            timeoutAction: null,
          });

          await service.handleCallback([timeoutCb]);

          expect(
            executorServiceMock.scheduleRetryAfterRecovery,
          ).not.toHaveBeenCalled();
        });

        it("kill_retry is fail-open: a throwing re-enqueue still reports callback success", async () => {
          jest.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
          const exec = timeoutExec();
          execRepo.findOne.mockResolvedValue(exec);
          taskRepo.findOne.mockResolvedValue({
            id: "t1",
            name: "job",
            timeoutAction: "kill_retry",
          });
          executorServiceMock.scheduleRetryAfterRecovery.mockRejectedValue(
            new Error("redis down"),
          );

          const result = await service.handleCallback([timeoutCb]);

          expect(result[0].success).toBe(true);
          expect(exec.status).toBe(ExecutionStatus.TIMEOUT);
        });

        it("duplicate (already terminal) callback does not re-enqueue twice", async () => {
          // 首个 findOne 是读执行行（RUNNING），QB execute 模拟并发回调已写
          // TIMEOUT 终态——重跑一次 handleCallback 前把行置为终态，affected=0
          // 分支提前返回，scheduleRetryAfterRecovery 不得再次触发。
          const exec = timeoutExec();
          execRepo.findOne.mockResolvedValue(exec);
          taskRepo.findOne.mockResolvedValue({
            id: "t1",
            name: "job",
            timeoutAction: "kill_retry",
          });
          await service.handleCallback([timeoutCb]);
          expect(
            executorServiceMock.scheduleRetryAfterRecovery,
          ).toHaveBeenCalledTimes(1);
          // 第二次回调：行已是终态（makeRepo 的 QB execute 对 TERMINAL 状态
          // 返回 affected=0），不得再 re-enqueue。
          exec.status = ExecutionStatus.TIMEOUT;
          await service.handleCallback([timeoutCb]);
          expect(
            executorServiceMock.scheduleRetryAfterRecovery,
          ).toHaveBeenCalledTimes(1);
        });
      });

      // ARCH-21 fail-open 组合证明：
      // ① 总线级（domain-event-bus.service.spec）：监听器抛错/reject → emit
      //    不外抛、其余监听器照常收派发；
      // ② 主链级（本例）：即便 emit 意外抛错（模拟总线故障），handleCallback
      //    结果与终态落库都不受影响（emitTerminalEvent 第二道保险丝）；
      // ③ 通知失败写 NOTIFICATION_FAILED 审计的兜底语义随迁移进
      //    listener 等价 spec（execution-events.listener.spec.ts）断言。
      it("is fail-open: a throwing event bus emit cannot change the callback result", async () => {
        const exec = {
          id: "e1",
          taskId: "t1",
          taskName: "job",
          status: ExecutionStatus.RUNNING,
          logs: "",
        };
        execRepo.findOne.mockResolvedValue(exec);
        taskRepo.findOne.mockResolvedValue(null);
        eventBus.emit.mockImplementation(() => {
          throw new Error("bus exploded");
        });

        const result = await service.handleCallback([
          { executionId: "e1", status: "failed", errorMessage: "boom" },
        ]);

        expect(result[0].success).toBe(true);
        expect(exec.status).toBe(ExecutionStatus.FAILED);
      });
    });

    // 改动3: winner 日志落库失败后，重试回调补写日志的闭环。
    it("persists logs on a retried callback when the first storeLogLines attempt failed (改动3)", async () => {
      const makeExec = () => ({
        id: "e1",
        status: ExecutionStatus.RUNNING,
        logStorage: null,
        logObjectKey: null,
      });
      const exec = makeExec();
      execRepo.findOne.mockResolvedValue(exec);
      // storeLogLines' DB write throws → winner catch returns success:false.
      const realTx = dataSource.transaction;
      dataSource.transaction.mockRejectedValueOnce(new Error("db blip"));

      const first = await service.handleCallback([
        { executionId: "e1", status: "success", logs: "l0\nl1" },
      ]);
      expect(first[0].success).toBe(false);

      // Executor retries the whole batch: execution is already SUCCESS →
      // affected=0 branch. The fresh re-read still shows logs unwritten, so the
      // duplicate-callback path must persist them.
      execRepo.findOne.mockImplementation(async () => makeExec());
      dataSource.transaction = realTx;

      const second = await service.handleCallback([
        { executionId: "e1", status: "success", logs: "l0\nl1" },
      ]);

      expect(second[0].success).toBe(true);
      expect(logLineRepo.create).toHaveBeenCalled();
      expect(logLineRepo.save).toHaveBeenCalled();
    });

    it("does NOT re-persist logs on a duplicate callback once storage pointer exists (改动3 idempotent)", async () => {
      const persisted = () => ({
        id: "e1",
        status: ExecutionStatus.SUCCESS,
        logStorage: "db",
        logObjectKey: null,
      });
      execRepo.findOne.mockResolvedValue(persisted());

      const result = await service.handleCallback([
        { executionId: "e1", status: "success", logs: "l0\nl1" },
      ]);

      expect(result[0].success).toBe(true);
      expect(logLineRepo.save).not.toHaveBeenCalled();
    });

    // RT-LOG: 实时流已落行时，回调里的**截断**日志不得把它整体覆盖——
    // 否则用户看到的终态日志比执行过程中更少，实时流白做。
    describe("RT-LOG: truncated callback logs must not clobber streamed lines", () => {
      const TRUNCATED = "head\n...[truncated, total 99999 chars]...\ntail";

      const callbackWith = (logs: string) => [
        { executionId: "e1", status: "success" as const, logs },
      ];

      it("keeps streamed lines when the callback logs carry a truncation marker", async () => {
        execRepo.findOne.mockResolvedValue({
          id: "e1",
          status: ExecutionStatus.RUNNING,
          logStorage: null,
          logObjectKey: null,
        });
        // 实时流已经落了 120 行。
        logLineRepo.count.mockResolvedValue(120);
        // 截断日志会走 S3/执行器回填——让它失败，落到"是否覆盖"的判定上。
        jest
          .spyOn(service as any, "backfillFullLogsFromExecutor")
          .mockResolvedValue(false);

        await service.handleCallback(callbackWith(TRUNCATED));

        expect(logLineRepo.count).toHaveBeenCalledWith({
          where: { executionId: "e1" },
        });
        // 关键断言：既有的流式行不得被 delete+replace 掉。
        expect(logLineRepo.delete).not.toHaveBeenCalledWith({
          executionId: "e1",
        });
      });

      it("still replaces when the callback logs are NOT truncated (authoritative full logs)", async () => {
        execRepo.findOne.mockResolvedValue({
          id: "e1",
          status: ExecutionStatus.RUNNING,
          logStorage: null,
          logObjectKey: null,
        });
        logLineRepo.count.mockResolvedValue(120);

        await service.handleCallback(callbackWith("full-0\nfull-1"));

        expect(logLineRepo.delete).toHaveBeenCalledWith({
          executionId: "e1",
        });
        expect(logLineRepo.create).toHaveBeenCalledWith({
          executionId: "e1",
          lineNumber: 0,
          content: "full-0",
          level: null,
        });
      });

      it("still writes truncated logs when nothing was streamed (no data to lose)", async () => {
        execRepo.findOne.mockResolvedValue({
          id: "e1",
          status: ExecutionStatus.RUNNING,
          logStorage: null,
          logObjectKey: null,
        });
        logLineRepo.count.mockResolvedValue(0);
        jest
          .spyOn(service as any, "backfillFullLogsFromExecutor")
          .mockResolvedValue(false);

        await service.handleCallback(callbackWith(TRUNCATED));

        expect(logLineRepo.create).toHaveBeenCalledWith({
          executionId: "e1",
          lineNumber: 0,
          content: "head",
          level: null,
        });
      });
    });

    // 改动4: 快照 executorAddress 为 null、库中实际有地址时仍按库值释放槽位。
    it("releases the slot using the RETURNING executorAddress when the pre-callback snapshot is null (改动4)", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: null,
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);
      // 模拟 dispatch 已把地址落库、但请求前快照尚未刷新：UPDATE ... RETURNING
      // 返回库中实际地址。
      execRepo.createQueryBuilder.mockReturnValue({
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        returning: jest.fn().mockReturnThis(),
        execute: jest.fn().mockResolvedValue({
          affected: 1,
          raw: [{ id: "e1", executorAddress: "10.0.0.9:8002" }],
        }),
      } as any);

      // ADR-017 阶段 3：冲销经共享 util（本文件已模块打桩）。本用例关心的是
      // RETURNING 拿到的**库中实际地址**被用作定位参数（快照为 null 时不能
      // no-op）。util 自身的两阶段形态由 block-strategy-gate.spec 覆盖。
      mockedReleaseSlot.mockClear();

      const result = await service.handleCallback([
        { executionId: "e1", status: "success", durationMs: 100 },
      ]);

      expect(result[0].success).toBe(true);
      // 快照为 null，本会 no-op；RETURNING 让释放落到库中实际地址。
      expect(mockedReleaseSlot.mock.calls.map((c) => c[1])).toEqual([
        "10.0.0.9:8002",
      ]);
    });

    // R31-B2（回调终态幂等性审计）：**乱序回调**——终态不可逆。
    //
    // 既有用例只覆盖「同状态重放」（duplicate 同一条回调再来一次），没有覆盖
    // 「不同状态的后到者」：先到 failure 把行写成 FAILED，随后（执行器重试
    // 乱序 / 两个来源各报一次）到达的 success 若被当作正常终态写，就会把
    // FAILED 覆盖成 SUCCESS——执行历史与告警结论被静默改写。
    //
    // 守卫是 transitionToTerminal 的 status IN (OPEN_EXECUTION_STATUSES)
    // 门槛（execution-terminal.ts:156-169）+ handleCallback 的
    // if (!updated.affected) continue（task.service.ts:5111）。本用例钉住
    // 三件事：① 终态不被翻转；② 输家零副作用（不二次 emit / 不二次释放槽位）；
    // ③ 对执行器仍返回 success——否则 at-least-once 投递会被当成失败无限重试。
    it("R31-B2: an out-of-order late success cannot overwrite an earlier FAILED terminal state", async () => {
      const exec = {
        id: "e1",
        taskId: "t1",
        taskName: "job",
        status: ExecutionStatus.RUNNING,
        executorAddress: "host-a:1",
        failureReason: null as ExecutionFailureReason | null,
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);

      // 先到：失败 → winner，落 FAILED 并释放一次槽位 + emit 一次。
      const first = await service.handleCallback([
        {
          executionId: "e1",
          status: "failed",
          errorMessage: "boom",
          executorAddress: "host-a:1",
        },
      ]);
      expect(first[0].success).toBe(true);
      expect(exec.status).toBe(ExecutionStatus.FAILED);
      const failureReasonAfterFirst = exec.failureReason;
      const emitsAfterFirst = eventBus.emit.mock.calls.length;
      expect(emitsAfterFirst).toBe(1);

      // 后到：success（乱序）——必须被终态门挡下。
      mockedReleaseSlot.mockClear();
      const second = await service.handleCallback([
        {
          executionId: "e1",
          status: "success",
          durationMs: 5,
          executorAddress: "host-a:1",
        },
      ]);

      // ① 终态未被覆盖：仍是 FAILED，失败分类原样保留。
      expect(exec.status).toBe(ExecutionStatus.FAILED);
      expect(exec.failureReason).toBe(failureReasonAfterFirst);
      // ② 输家零副作用：不二次 emit、不二次释放槽位。
      expect(eventBus.emit.mock.calls.length).toBe(emitsAfterFirst);
      expect(mockedReleaseSlot).not.toHaveBeenCalled();
      // ③ 仍回报 success（幂等确认，让执行器停止重试）。
      expect(second[0].success).toBe(true);
    });

    // R31-B2（回调终态幂等性审计）：**与 sweep 竞争**——scheduler 的僵尸执行
    // 回收（recoverStaleExecutionsBody）与回调同时终态同一行时，两路径写的是
    // 同一条 UPDATE ... WHERE status IN (open)（execution-terminal.ts:161-169），
    // PG 行锁把二者串行化，输家 affected=0 直接短路。没有 read-then-write 窗口，
    // 因此也不存在「后到者把一个已收敛的判定覆盖掉」。
    //
    // 本用例钉住输家侧的完整零副作用契约：sweep 先赢（STALE_RECOVERED）后，
    // 迟到的 timeout 回调**不得**释放槽位（会二次 -1）、不得兑现 kill_retry
    // 重试（会二次入队）、不得 emit，且 sweep 的分类必须原样保留。
    it("R31-B2: a callback arriving after the stale sweep already terminalized the row is a no-op loser", async () => {
      const exec = {
        id: "e1",
        taskId: "t1",
        taskName: "job",
        // sweep 先赢：行已被 recoverStaleExecutionsBody 写成终态。
        status: ExecutionStatus.FAILED,
        failureReason: ExecutionFailureReason.STALE_RECOVERED,
        executorAddress: "host-a:1",
        logs: "",
      };
      execRepo.findOne.mockResolvedValue(exec);
      taskRepo.findOne.mockResolvedValue({
        id: "t1",
        name: "job",
        // 若迟到的回调被误当 winner，下面两个副作用都会发生。
        timeoutAction: "kill_retry",
        maxRetry: 3,
      });

      const res = await service.handleCallback([
        {
          executionId: "e1",
          status: "failed",
          failureReason: ExecutionFailureReason.TIMEOUT,
          executorAddress: "host-a:1",
        },
      ]);

      // sweep 的判定不被迟到的 timeout 分类覆盖。
      expect(exec.status).toBe(ExecutionStatus.FAILED);
      expect(exec.failureReason).toBe(ExecutionFailureReason.STALE_RECOVERED);
      // 输家零副作用：不二次释放槽位、不二次入队重试、不二次 emit。
      expect(mockedReleaseSlot).not.toHaveBeenCalled();
      expect(
        executorServiceMock.scheduleRetryAfterRecovery,
      ).not.toHaveBeenCalled();
      expect(eventBus.emit).not.toHaveBeenCalled();
      // 仍回报 success（幂等确认）。
      expect(res[0].success).toBe(true);
    });

    // ARTIFACTS-INDEX-46（部署模型评审 §4.6）：产物清单双轨写——jsonb 列与
    // execution_artifacts 索引表在终态回调 winner 分支同写。repo 桩直接替换
    // 可选注入位（生产由 TaskModule forFeature 提供）。
    describe("ARTIFACTS-INDEX-46 产物索引双轨写", () => {
      let artifactRepo: {
        delete: jest.Mock;
        create: jest.Mock;
        insert: jest.Mock;
      };

      beforeEach(() => {
        artifactRepo = {
          delete: jest.fn().mockResolvedValue({ affected: 0 }),
          create: jest.fn((x: unknown) => x),
          insert: jest.fn().mockResolvedValue(undefined),
        };
        // @ts-expect-error: 测试直接替换可选注入位（生产由 TaskModule 提供）
        service["artifactIndexRepo"] = artifactRepo;
      });

      const mkExec = () => ({
        id: "exec-art-1",
        taskId: "task-art-1",
        taskName: "artifact-job",
        status: ExecutionStatus.RUNNING,
        executorAddress: "host-a:1",
        logs: "",
      });

      it("winner 回调带非空清单 → jsonb patch 与索引表整替同步写（先 delete 后 insert）", async () => {
        const exec = mkExec();
        execRepo.findOne.mockResolvedValue(exec);
        taskRepo.findOne.mockResolvedValue({
          id: "task-art-1",
          applicationId: "app-1",
        });
        const manifest = [
          { name: "a.csv", size: 10, sha256: "0".repeat(64) },
          { name: "b.log", size: 20, sha256: "1".repeat(64) },
        ];
        const res = await service.handleCallback([
          {
            executionId: "exec-art-1",
            status: "success",
            executorAddress: "host-a:1",
            artifacts: manifest,
          },
        ]);
        expect(res[0].success).toBe(true);
        // jsonb 侧：终态 patch 携带整列清单（既有行为，双轨之一）。
        const patches = (
          execRepo as unknown as {
            updatePatches: Array<Record<string, unknown>>;
          }
        ).updatePatches;
        expect(patches.some((p) => p.artifacts === manifest)).toBe(true);
        // 索引表侧：按执行整替（delete + insert），行带 taskId/appId 快照。
        expect(artifactRepo.delete).toHaveBeenCalledWith({
          executionId: "exec-art-1",
        });
        expect(artifactRepo.insert).toHaveBeenCalledTimes(1);
        const rows = artifactRepo.insert.mock.calls[0][0];
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({
          executionId: "exec-art-1",
          taskId: "task-art-1",
          applicationId: "app-1",
          name: "a.csv",
          size: 10,
        });
      });

      it("缺省/空清单 → 双侧都不写（jsonb 不覆盖旧值，索引表不动）", async () => {
        const exec = mkExec();
        execRepo.findOne.mockResolvedValue(exec);
        const res1 = await service.handleCallback([
          {
            executionId: "exec-art-1",
            status: "success",
            executorAddress: "host-a:1",
          },
        ]);
        expect(res1[0].success).toBe(true);
        expect(artifactRepo.delete).not.toHaveBeenCalled();
        expect(artifactRepo.insert).not.toHaveBeenCalled();
        const patches = (
          execRepo as unknown as {
            updatePatches: Array<Record<string, unknown>>;
          }
        ).updatePatches;
        expect(patches.some((p) => "artifacts" in p)).toBe(false);
      });

      it("重复回调（已终态，affected=0）→ 不重放索引写（winner 语义）", async () => {
        const exec = { ...mkExec(), status: ExecutionStatus.SUCCESS };
        execRepo.findOne.mockResolvedValue(exec);
        await service.handleCallback([
          {
            executionId: "exec-art-1",
            status: "success",
            executorAddress: "host-a:1",
            artifacts: [{ name: "a.csv", size: 1, sha256: "f" }],
          },
        ]);
        expect(artifactRepo.delete).not.toHaveBeenCalled();
        expect(artifactRepo.insert).not.toHaveBeenCalled();
      });

      it("索引写失败 → best-effort 只 warn，主链照常成功（jsonb 不受影响）", async () => {
        const exec = mkExec();
        execRepo.findOne.mockResolvedValue(exec);
        artifactRepo.delete.mockRejectedValue(new Error("db down"));
        const warnSpy = jest
          .spyOn(
            (service as unknown as { logger: { warn: jest.Mock } }).logger,
            "warn",
          )
          .mockImplementation(() => undefined);
        const res = await service.handleCallback([
          {
            executionId: "exec-art-1",
            status: "success",
            executorAddress: "host-a:1",
            artifacts: [{ name: "a.csv", size: 1, sha256: "f" }],
          },
        ]);
        expect(res[0].success).toBe(true);
        expect(warnSpy).toHaveBeenCalled();
        warnSpy.mockRestore();
      });

      it("任务行已删 → applicationId 快照 null（按任务/执行维度仍完整）", async () => {
        const exec = mkExec();
        execRepo.findOne.mockResolvedValue(exec);
        taskRepo.findOne.mockResolvedValue(null);
        await service.handleCallback([
          {
            executionId: "exec-art-1",
            status: "success",
            executorAddress: "host-a:1",
            artifacts: [{ name: "a.csv", size: 1, sha256: "f" }],
          },
        ]);
        const rows = artifactRepo.insert.mock.calls[0][0];
        expect(rows[0].applicationId).toBeNull();
      });

      // ARTIFACTS-INDEX-47（服务层质量巡查·事务边界）：整替的 delete+insert
      // 必须同事务。winner 语义保证同一执行至多整替一次——insert 失败时
      // 不存在「下次上报补写」，旧行为（先 delete 后 insert、无事务）会把
      // 索引行清空且永久丢失（jsonb 主轨在、GET /artifacts 对该执行恒空）。
      it("ARTIFACTS-INDEX-47: 索引整替走同一事务；insert 失败 = 整体没写（原子）", async () => {
        const exec = mkExec();
        execRepo.findOne.mockResolvedValue(exec);
        taskRepo.findOne.mockResolvedValue({
          id: "task-art-1",
          applicationId: "app-1",
        });
        // 事务替身：manager 委托到 artifactRepo 桩；insert 抛错时事务
        // 回滚——用「staged 只在成功路径落账」模拟真实 ROLLBACK 语义。
        const committedDeletes: unknown[] = [];
        const committedInserts: unknown[] = [];
        const realTransaction = dataSource.transaction;
        dataSource.transaction.mockImplementationOnce(async (fn: any) => {
          const staged = { deletes: [] as unknown[], inserts: [] as unknown[] };
          const manager = {
            delete: async (_t: unknown, criteria: unknown) => {
              staged.deletes.push(criteria);
            },
            insert: async (_t: unknown, _rows: unknown) => {
              throw new Error("connection reset mid-insert");
            },
          };
          try {
            await fn(manager);
            committedDeletes.push(...staged.deletes);
            committedInserts.push(...staged.inserts);
          } catch (err) {
            // ROLLBACK：staged 丢弃，任何一面都不落账。
            throw err;
          }
        });

        const res = await service.handleCallback([
          {
            executionId: "exec-art-1",
            status: "success",
            executorAddress: "host-a:1",
            artifacts: [{ name: "a.csv", size: 10, sha256: "0".repeat(64) }],
          },
        ]);

        // best-effort：主链照常成功（jsonb 不受影响），只 warn。
        expect(res[0].success).toBe(true);
        // 原子性：delete 已进入事务但回滚——最终没有任何一面落账。
        expect(committedDeletes).toHaveLength(0);
        expect(committedInserts).toHaveLength(0);
        // repo 桩（事务外路径）不再被触碰：整替完全收进事务。
        expect(artifactRepo.delete).not.toHaveBeenCalled();
        expect(artifactRepo.insert).not.toHaveBeenCalled();
        void realTransaction;
      });
    });
  });

  describe("saveVersion", () => {
    it("creates a new version snapshot", async () => {
      const task = { id: "t1", name: "task", gitCommit: "sha1" };
      taskRepo.findOne.mockResolvedValue(task);
      versionRepo.find.mockResolvedValue([]);
      versionRepo.save.mockImplementation((v: any) =>
        Promise.resolve({ id: "v1", ...v }),
      );
      const result = await service.saveVersion("t1", "user", "initial");
      expect(result.version).toBe("v1");
      expect(versionRepo.create).toHaveBeenCalled();
    });

    // W-21: the snapshot must carry requirements, or a version rollback would
    // silently drop the dependency set the rolled-back task needs.
    it("snapshot includes requirements (W-21)", async () => {
      const task = {
        id: "t1",
        name: "task",
        requirements: ["requests>=2.31"],
      };
      taskRepo.findOne.mockResolvedValue(task);
      versionRepo.find.mockResolvedValue([]);
      versionRepo.save.mockImplementation((v: any) =>
        Promise.resolve({ id: "v1", ...v }),
      );
      await service.saveVersion("t1", "user", "with-deps");
      const arg = versionRepo.create.mock.calls[0][0];
      expect(arg.snapshot.requirements).toEqual(["requests>=2.31"]);
    });

    it("throws NotFoundException when task not found", async () => {
      taskRepo.findOne.mockResolvedValue(null);
      await expect(service.saveVersion("missing")).rejects.toThrow(
        NotFoundException,
      );
    });

    // B-10（调度域审计）：并发 PATCH 的 MAX+1 竞态使败者在任务已保存、调度
    // 已重排后收到 23505 → 裸 500。快照少一条可接受（主流程已成功）——
    // 降级 warn 返回 null，不回 500。
    it("B-10: concurrent (taskId, version) unique violation degrades to warn + null, never a 500", async () => {
      const task = { id: "t1", name: "task" };
      taskRepo.findOne.mockResolvedValue(task);
      versionRepo.find.mockResolvedValue([]);
      const uniqueViolation = Object.assign(
        new QueryFailedError(
          "INSERT INTO task_versions",
          [],
          new Error("duplicate key value violates unique constraint"),
        ),
        { code: "23505", constraint: "ux_task_versions_taskId_version" },
      );
      versionRepo.save.mockRejectedValue(uniqueViolation);

      await expect(service.saveVersion("t1", "user", "race")).resolves.toBe(
        null,
      );
    });

    it("B-10: non-unique-violation errors still propagate (only the race is swallowed)", async () => {
      const task = { id: "t1", name: "task" };
      taskRepo.findOne.mockResolvedValue(task);
      versionRepo.find.mockResolvedValue([]);
      versionRepo.save.mockRejectedValue(new Error("db connection lost"));

      await expect(service.saveVersion("t1")).rejects.toThrow(
        "db connection lost",
      );
    });

    /**
     * VER-DIFF-01（本轮审计）：快照此前漏了 maintenanceWindows / runbook
     * （两者都经 create-task.dto 用户可写）。因 compareVersions 的键集合完全
     * 派生自快照本身（`new Set([...Object.keys(v1.snapshot), ...])`），**不在
     * 快照里的字段永远不可能出现在差异里** —— 用户改了维护窗口或 runbook，
     * 对比两版却显示"无差异"。
     */
    it("快照含 maintenanceWindows / runbook（否则版本对比永远看不到这两项改动）", async () => {
      const task = {
        id: "t1",
        name: "task",
        maintenanceWindows: [
          { start: "0 2 * * *", end: "0 4 * * *", timezone: "UTC" },
        ],
        runbook: "## 排障\n先看日志",
      };
      taskRepo.findOne.mockResolvedValue(task);
      versionRepo.find.mockResolvedValue([]);
      versionRepo.save.mockImplementation((v: any) =>
        Promise.resolve({ id: "v1", ...v }),
      );

      await service.saveVersion("t1", "user", "with-windows");

      const snapshot = versionRepo.create.mock.calls[0][0].snapshot;
      expect(snapshot.maintenanceWindows).toEqual(task.maintenanceWindows);
      expect(snapshot.runbook).toBe("## 排障\n先看日志");
    });

    it("快照刻意**不含** secrets（版本端点原样回传 snapshot，脱敏只挂在 task 读路径）", async () => {
      const task = {
        id: "t1",
        name: "task",
        secrets: { API_KEY: "enc:v1:deadbeef" },
      };
      taskRepo.findOne.mockResolvedValue(task);
      versionRepo.find.mockResolvedValue([]);
      versionRepo.save.mockImplementation((v: any) =>
        Promise.resolve({ id: "v1", ...v }),
      );

      await service.saveVersion("t1", "user", "with-secrets");

      const snapshot = versionRepo.create.mock.calls[0][0].snapshot;
      expect(snapshot).not.toHaveProperty("secrets");
      expect(JSON.stringify(snapshot)).not.toContain("deadbeef");
    });

    // A3（第二轮审计）：快照补键——dependencies / deploymentPolicy /
    // executorAffinityTags / executorAntiAffinityTags / executorId /
    // executorAppName / executorGroup / executorTags / projectId /
    // alarmEmail / alarmChannels 均为用户可编辑列，此前漏键的双重后果：
    // 改动在 compareVersions 里不可见（键集合派生自快照）+ 回滚不恢复
    // （Object.assign 缺键保留现值）。
    it("快照含依赖链/部署约束/执行器亲和/告警配置等 11 个补键（A3）", async () => {
      const task = {
        id: "t1",
        name: "task",
        dependencies: { "dep-a": "task-a-id" },
        deploymentPolicy: "PINNED",
        executorAffinityTags: ["gpu"],
        executorAntiAffinityTags: ["spot"],
        executorId: "exec-1",
        executorAppName: "alpha",
        executorGroup: "cn-east",
        executorTags: ["docker"],
        projectId: "proj-1",
        alarmEmail: "ops@example.com",
        alarmChannels: ["email", "feishu"],
      };
      taskRepo.findOne.mockResolvedValue(task);
      versionRepo.find.mockResolvedValue([]);
      versionRepo.save.mockImplementation((v: any) =>
        Promise.resolve({ id: "v1", ...v }),
      );

      await service.saveVersion("t1", "user", "with-deploy-constraints");

      const snapshot = versionRepo.create.mock.calls[0][0].snapshot;
      expect(snapshot.dependencies).toEqual(task.dependencies);
      expect(snapshot.deploymentPolicy).toBe("PINNED");
      expect(snapshot.executorAffinityTags).toEqual(["gpu"]);
      expect(snapshot.executorAntiAffinityTags).toEqual(["spot"]);
      expect(snapshot.executorId).toBe("exec-1");
      expect(snapshot.executorAppName).toBe("alpha");
      expect(snapshot.executorGroup).toBe("cn-east");
      expect(snapshot.executorTags).toEqual(["docker"]);
      expect(snapshot.projectId).toBe("proj-1");
      expect(snapshot.alarmEmail).toBe("ops@example.com");
      expect(snapshot.alarmChannels).toEqual(["email", "feishu"]);
    });
  });

  describe("rollbackToVersion", () => {
    it("applies version snapshot to task and records the rollback result", async () => {
      const version = {
        id: "v1",
        taskId: "t1",
        version: "v1",
        snapshot: { name: "snapshot-name", timeout: 60 },
      };
      const task = { id: "t1", name: "current", timeout: 30 };
      versionRepo.findOne.mockResolvedValue(version);
      taskRepo.findOne.mockResolvedValue(task);
      taskRepo.save.mockImplementation((t: any) => Promise.resolve(t));
      const result = await service.rollbackToVersion("t1", "v1");
      expect(result.name).toBe("snapshot-name");
      expect(result.timeout).toBe(60);
      expect(versionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          taskId: "t1",
          snapshot: expect.objectContaining({
            name: "snapshot-name",
            timeout: 60,
          }),
        }),
      );
    });

    // FEAT-RENAME：快照含 name，故回滚会把任务名一起还原。改名放开后这条
    // 路径必须与 update() 补齐同样的两件事，否则它是绕过新约束的旁路。
    describe("FEAT-RENAME — 回滚还原任务名", () => {
      it("回滚还原的名字撞唯一索引 → 可读 409（而非笼统冲突）", async () => {
        const version = {
          id: "v1",
          taskId: "t1",
          version: "v3",
          snapshot: { name: "已被占用的名" },
        };
        versionRepo.findOne.mockResolvedValue(version);
        taskRepo.findOne.mockResolvedValue({ id: "t1", name: "current" });
        const violation = new QueryFailedError("UPDATE", [], new Error("dup"));
        (violation as any).code = "23505";
        (violation as any).constraint = "idx_tasks_name_unique";
        // R63-A1: 写面不再是 save —— 唯一索引冲突从列级写的 execute() 抛
        failTaskWrite(violation);

        await expect(service.rollbackToVersion("t1", "v1")).rejects.toThrow(
          ConflictException,
        );
        await expect(service.rollbackToVersion("t1", "v1")).rejects.toThrow(
          /无法回滚到版本 v3/,
        );
      });

      it("撞其它唯一约束时不误报为任务名冲突（透传原错误）", async () => {
        const version = {
          id: "v1",
          taskId: "t1",
          version: "v1",
          snapshot: { name: "x" },
        };
        versionRepo.findOne.mockResolvedValue(version);
        taskRepo.findOne.mockResolvedValue({ id: "t1", name: "current" });
        const violation = new QueryFailedError("UPDATE", [], new Error("pk"));
        (violation as any).code = "23505";
        (violation as any).constraint = "PK_ tasks_id";
        failTaskWrite(violation);

        await expect(service.rollbackToVersion("t1", "v1")).rejects.toThrow(
          QueryFailedError,
        );
      });

      it("回滚改变任务名后刷新引用方的依赖显示名 key", async () => {
        const version = {
          id: "v1",
          taskId: "up-1",
          version: "v1",
          snapshot: { name: "旧版名" },
        };
        versionRepo.findOne.mockResolvedValue(version);
        taskRepo.findOne.mockResolvedValue({ id: "up-1", name: "当前名" });
        taskRepo.save.mockImplementation((t: any) => Promise.resolve(t));
        const updateSpy = jest.fn().mockResolvedValue({ affected: 1 });
        (taskRepo as any).update = updateSpy;

        const dependent = {
          id: "down-1",
          dependencies: { 当前名: "up-1" },
        };
        // R63-A1: 列级写也走同一个 createQueryBuilder —— 按别名参数分派：
        // 带别名 → 依赖读侧替身；不带 → 默认（写）替身
        givenAliasReadQb([dependent]);

        await service.rollbackToVersion("up-1", "v1");

        expect(updateSpy).toHaveBeenCalledWith(
          { id: "down-1" },
          { dependencies: { 旧版名: "up-1" } },
        );
      });

      it("回滚未改变任务名时不做依赖别名刷新（零副作用）", async () => {
        const version = {
          id: "v1",
          taskId: "t1",
          version: "v1",
          snapshot: { name: "同名", timeout: 60 },
        };
        versionRepo.findOne.mockResolvedValue(version);
        taskRepo.findOne.mockResolvedValue({ id: "t1", name: "同名" });
        taskRepo.save.mockImplementation((t: any) => Promise.resolve(t));

        await service.rollbackToVersion("t1", "v1");

        // R63-A1: 列级写本身会走 createQueryBuilder —— "零副作用"的观察点
        // 换成依赖别名刷新那条写路径（taskRepo.update）没被调用
        expect(taskRepo.update).not.toHaveBeenCalled();
        expect(taskWrites()).toHaveLength(1);
      });
    });

    // B-2（调度域审计）：回滚整体覆盖 triggerType/cronExpression/fixedRate
    // 快照，必须与 update() 对齐重排调度——否则旧定时器按旧表达式继续触发。
    it("B-2: reschedules an ACTIVE task after rollback (stop + scheduleOne, mirroring update())", async () => {
      const version = {
        id: "v1",
        taskId: "t1",
        version: "v1",
        snapshot: {
          triggerType: "fixed_rate",
          fixedRate: 30,
          cronExpression: null,
        },
      };
      versionRepo.findOne.mockResolvedValue(version);
      taskRepo.findOne.mockResolvedValue({
        id: "t1",
        status: TaskStatus.ACTIVE,
        triggerType: "cron",
        cronExpression: "0 * * * *",
      });
      taskRepo.save.mockImplementation((t: any) => Promise.resolve(t));
      await service.rollbackToVersion("t1", "v1");
      // 旧定时器先停，再按快照配置重建
      expect(schedulerService.stop).toHaveBeenCalledWith("t1");
      expect(schedulerService.scheduleOne).toHaveBeenCalledTimes(1);
      const scheduled = schedulerService.scheduleOne.mock.calls[0][0] as Record<
        string,
        unknown
      >;
      expect(scheduled.triggerType).toBe("fixed_rate");
      expect(scheduled.fixedRate).toBe(30);
    });

    it("B-2: non-ACTIVE task gets its stale timer stopped but is not re-registered", async () => {
      const version = {
        id: "v1",
        taskId: "t1",
        version: "v1",
        snapshot: { name: "x" },
      };
      versionRepo.findOne.mockResolvedValue(version);
      taskRepo.findOne.mockResolvedValue({
        id: "t1",
        status: TaskStatus.PAUSED,
      });
      taskRepo.save.mockImplementation((t: any) => Promise.resolve(t));
      await service.rollbackToVersion("t1", "v1");
      expect(schedulerService.stop).toHaveBeenCalledWith("t1");
      expect(schedulerService.scheduleOne).not.toHaveBeenCalled();
    });

    it("throws NotFoundException when version not found", async () => {
      versionRepo.findOne.mockResolvedValue(null);
      await expect(
        service.rollbackToVersion("t1", "missing-v"),
      ).rejects.toThrow(NotFoundException);
    });

    // A3（第二轮审计）：端到端链路——改依赖链后 saveVersion 落新快照，
    // compareVersions 能看到 dependencies 差异（旧实现永远"无差异"），
    // rollbackToVersion 恢复旧依赖链。
    it("依赖链改动在版本对比可见，回滚后恢复旧依赖链（A3）", async () => {
      const oldSnapshot = { name: "n", dependencies: { "dep-a": "task-a" } };
      // ① saveVersion：当前任务依赖链已改为 dep-b → 新快照必须带新链
      taskRepo.findOne.mockResolvedValue({
        id: "t1",
        name: "n",
        dependencies: { "dep-b": "task-b" },
      });
      versionRepo.find.mockResolvedValue([]);
      versionRepo.save.mockImplementation((v: any) =>
        Promise.resolve({ id: "v2", ...v }),
      );
      await service.saveVersion("t1", "user", "dep changed");
      const newSnapshot = versionRepo.create.mock.calls[0][0].snapshot;
      expect(newSnapshot.dependencies).toEqual({ "dep-b": "task-b" });

      // ② compareVersions：依赖链差异可见（SOFTDEL-READ-GUARD: 先过任务可见性）
      taskRepo.findOne.mockResolvedValue({ id: "t1" });
      versionRepo.findOne
        .mockResolvedValueOnce({
          id: "v1",
          version: "v1",
          snapshot: oldSnapshot,
        })
        .mockResolvedValueOnce({
          id: "v2",
          version: "v2",
          snapshot: newSnapshot,
        });
      const diff = await service.compareVersions("t1", "v1", "v2");
      expect(diff.dependencies).toEqual({
        old: { "dep-a": "task-a" },
        new: { "dep-b": "task-b" },
      });

      // ③ rollbackToVersion：恢复旧依赖链
      versionRepo.findOne.mockResolvedValueOnce({
        id: "v1",
        version: "v1",
        snapshot: oldSnapshot,
      });
      taskRepo.findOne.mockResolvedValue({
        id: "t1",
        name: "n",
        dependencies: { "dep-b": "task-b" },
      });
      taskRepo.save.mockImplementation((t: any) => Promise.resolve(t));
      const rolled = await service.rollbackToVersion("t1", "v1");
      expect(rolled.dependencies).toEqual({ "dep-a": "task-a" });
    });
  });

  describe("compareVersions", () => {
    it("returns diff for changed fields only", async () => {
      const v1 = {
        id: "v1",
        taskId: "t1",
        version: "v1",
        snapshot: { name: "old", timeout: 30 },
      };
      const v2 = {
        id: "v2",
        taskId: "t1",
        version: "v2",
        snapshot: { name: "new", timeout: 30 },
      };
      versionRepo.findOne.mockResolvedValueOnce(v1).mockResolvedValueOnce(v2);
      // SOFTDEL-READ-GUARD: 读面先校验任务可见性
      taskRepo.findOne.mockResolvedValue({ id: "t1" });
      const diff = await service.compareVersions("t1", "v1", "v2");
      expect(diff).toHaveProperty("name");
      expect(diff.name).toEqual({ old: "old", new: "new" });
      expect(diff).not.toHaveProperty("timeout");
    });

    it("returns empty diff when snapshots are identical", async () => {
      const snap = { name: "same", timeout: 60 };
      const v1 = { id: "v1", taskId: "t1", version: "v1", snapshot: snap };
      const v2 = {
        id: "v2",
        taskId: "t1",
        version: "v2",
        snapshot: { ...snap },
      };
      versionRepo.findOne.mockResolvedValueOnce(v1).mockResolvedValueOnce(v2);
      taskRepo.findOne.mockResolvedValue({ id: "t1" });
      const diff = await service.compareVersions("t1", "v1", "v2");
      expect(Object.keys(diff)).toHaveLength(0);
    });

    it("SOFTDEL-READ-GUARD: 已软删任务的版本对比不可读（404，且版本仓储未被查询）", async () => {
      taskRepo.findOne.mockResolvedValue(null);
      await expect(
        service.compareVersions("t1", "v1", "v2"),
      ).rejects.toMatchObject({ errorCode: "TASK_NOT_FOUND" });
      expect(versionRepo.findOne).not.toHaveBeenCalled();
    });
  });

  describe("getSchedulerStats", () => {
    it("delegates to schedulerService.getStats()", () => {
      schedulerService.getStats.mockReturnValue({ active: 3 });
      expect(service.getSchedulerStats()).toEqual({ active: 3 });
    });
  });

  // A2-B: killExecution / analyzeExecution 现对 execution 所属 task 做属主校验
  // （此前完全不校验）。这里统一提供「有属主」的装配，避免把属主校验噪音散进
  // 每条既有用例——越权分支另有专项 spec。
  const ADMIN_USER = { id: 1, role: UserRole.ADMIN };
  const OWNED_TASK = { id: "t1", ownerUserId: 1, projectId: null };
  const givenOwnedExecution = (exec: Record<string, unknown>) => {
    exec.taskId = "t1";
    execRepo.findOne.mockResolvedValue(exec);
    taskRepo.findOne.mockResolvedValue(OWNED_TASK);
  };
  describe("killExecution", () => {
    it("marks a RUNNING execution as KILLED and saves", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        startTime: new Date(Date.now() - 5000),
      };
      givenOwnedExecution(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      const result = await service.killExecution("e1", ADMIN_USER);
      expect(exec.status).toBe(ExecutionStatus.KILLED);
      expect((exec as any).failureReason).toBe(ExecutionFailureReason.KILLED);
      expect(exec).toHaveProperty("endTime");
      expect(result.success).toBe(true);
    });

    it("marks a PENDING execution as KILLED", async () => {
      const exec = { id: "e2", status: ExecutionStatus.PENDING };
      givenOwnedExecution(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      const result = await service.killExecution("e2", ADMIN_USER);
      expect(exec.status).toBe(ExecutionStatus.KILLED);
      expect(result.success).toBe(true);
    });

    // 第二轮审计（A4 · 指标漏报）：手动终止此前不记录
    // autoflow_execution_result_total（记录点只在回调 winner 路径，已下沉
    // transitionToTerminal 统一入口）。kill 命中后 killed 计数 +1；已终态
    // 再 kill（affected=0）不计数。
    it("records killed in execution result metrics after a successful kill (A4)", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        startTime: new Date(Date.now() - 5000),
      };
      givenOwnedExecution(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      await service.killExecution("e1", ADMIN_USER);
      expect(
        runtimeCount("autoflow_execution_result_total", { status: "killed" }),
      ).toBe(1);
    });

    it("does not record killed metric when the kill hits no row (A4)", async () => {
      const exec = { id: "e3", status: ExecutionStatus.SUCCESS };
      givenOwnedExecution(exec);
      await expect(service.killExecution("e3", ADMIN_USER)).rejects.toThrow(
        BadRequestException,
      );
      expect(
        runtimeCount("autoflow_execution_result_total", { status: "killed" }),
      ).toBe(0);
    });

    it("throws NotFoundException when execution does not exist", async () => {
      execRepo.findOne.mockResolvedValue(null);
      await expect(service.killExecution("ghost", ADMIN_USER)).rejects.toThrow(
        NotFoundException,
      );
    });

    it("throws BadRequestException when execution is already in terminal state", async () => {
      const exec = { id: "e3", status: ExecutionStatus.SUCCESS };
      givenOwnedExecution(exec);
      await expect(service.killExecution("e3", ADMIN_USER)).rejects.toThrow(
        BadRequestException,
      );
    });

    // 改动5: kill 命中后通知执行器终止进程（best-effort）。
    // P2: HTTP 实现已收敛至 ExecutorService.notifyExecutorKill（scheduler
    // stale sweep 共用），本组用例断言 TaskService 侧的委托与调用点契约；
    // 真实 HTTP 行为（URL/头/超时/吞异常）在 executor.service.spec 覆盖。
    it("delegates the kill notification to ExecutorService after a successful kill (改动5)", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "10.0.0.9:8002",
        startTime: new Date(Date.now() - 1000),
      };
      givenOwnedExecution(exec);

      const result = await service.killExecution("e1", ADMIN_USER);

      expect(result.success).toBe(true);
      expect(executorServiceMock.notifyExecutorKill).toHaveBeenCalledWith(
        "e1",
        "10.0.0.9:8002",
        // P2-3：本夹具的行没有 executorId（存量行形态）——第三参 undefined，
        // 上层回落 address 寻路并 warn。
        undefined,
      );
    });

    // P2-3（2026-10-26 第三轮审计）：kill 透传执行行的 executorId（行身份）——
    // pull 同址多行时 kill 必须按行寻路，仅按 address 会进别行命令队列而静默
    // miss（stale sweep 防双跑的关键防线）。存量行（无 executorId）走上一条
    // 用例的形态：第三参 undefined，上层回落 address 寻路 + warn。
    it("P2-3: kill notification passes the execution's executorId through (改动5 + P2-3)", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "10.0.0.9:8002",
        executorId: "row-b",
        startTime: new Date(Date.now() - 1000),
      };
      givenOwnedExecution(exec);

      await service.killExecution("e1", ADMIN_USER);

      expect(executorServiceMock.notifyExecutorKill).toHaveBeenCalledWith(
        "e1",
        "10.0.0.9:8002",
        "row-b",
      );
    });

    it("P2-3: kill notification prefers RETURNING executorId over findOne snapshot", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "10.0.0.9:8002",
        // 快照尚未落库（dispatch 窗口）：旧实现会把 null 传给执行器服务。
        executorId: null,
        startTime: new Date(Date.now() - 1000),
      };
      givenOwnedExecution(exec);

      // 模拟 transitionToTerminal 的 RETURNING 命中行（库中实际行身份）。
      const qb: Record<string, jest.Mock> = {};
      qb.update = jest.fn(() => qb);
      qb.set = jest.fn(() => qb);
      qb.where = jest.fn(() => qb);
      qb.returning = jest.fn(() => qb);
      qb.execute = jest.fn().mockResolvedValue({
        affected: 1,
        raw: [
          {
            id: "e1",
            executorAddress: "10.0.0.9:8002",
            executorId: "row-b",
          },
        ],
      });
      execRepo.createQueryBuilder.mockReturnValueOnce(qb as never);

      await service.killExecution("e1", ADMIN_USER);

      expect(executorServiceMock.notifyExecutorKill).toHaveBeenCalledWith(
        "e1",
        "10.0.0.9:8002",
        "row-b",
      );
    });

    it("P2-3: kill notification falls back to snapshot executorId when RETURNING row has none", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "10.0.0.9:8002",
        executorId: "snapshot-row",
        startTime: new Date(Date.now() - 1000),
      };
      givenOwnedExecution(exec);

      const qb: Record<string, jest.Mock> = {};
      qb.update = jest.fn(() => qb);
      qb.set = jest.fn(() => qb);
      qb.where = jest.fn(() => qb);
      qb.returning = jest.fn(() => qb);
      qb.execute = jest.fn().mockResolvedValue({
        affected: 1,
        raw: [
          {
            id: "e1",
            executorAddress: "10.0.0.9:8002",
            executorId: null,
          },
        ],
      });
      execRepo.createQueryBuilder.mockReturnValueOnce(qb as never);

      await service.killExecution("e1", ADMIN_USER);

      expect(executorServiceMock.notifyExecutorKill).toHaveBeenCalledWith(
        "e1",
        "10.0.0.9:8002",
        "snapshot-row",
      );
    });

    // R255-P2/D1（第 255 轮真栈缺陷）：同址多 pull executor 共用 executorAddress，
    // 按地址冲销会命中 block-strategy-gate.ts 标量子查询多行 → PG 21000，且发生在
    // notifyExecutorKill 之前 ⇒ DB 已 killed、事件已发，但 audit（controller 后续）
    // 与 kill 命令入队都没发生。killExecution 必须优先用 transitionToTerminal 的
    // RETURNING executorId（再退快照），按 id 无歧义冲销；只有存量行（无 executorId）
    // 才回退按地址。旧实现只按地址 ⇒ 本用例必红。
    it("R255-P2/D1: releases the slot by RETURNING executorId (unambiguous) before notifying, never by address when id exists", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "10.0.0.9:8002",
        // 快照尚未落库（dispatch 窗口）：无 executorId，库中行身份来自 RETURNING。
        executorId: null,
        startTime: new Date(Date.now() - 1000),
      };
      givenOwnedExecution(exec);

      // 模拟 transitionToTerminal 的 RETURNING 命中行（库中实际行身份）。
      const qb: Record<string, jest.Mock> = {};
      qb.update = jest.fn(() => qb);
      qb.set = jest.fn(() => qb);
      qb.where = jest.fn(() => qb);
      qb.returning = jest.fn(() => qb);
      qb.execute = jest.fn().mockResolvedValue({
        affected: 1,
        raw: [
          {
            id: "e1",
            executorAddress: "10.0.0.9:8002",
            executorId: "row-b",
          },
        ],
      });
      execRepo.createQueryBuilder.mockReturnValueOnce(qb as never);

      await service.killExecution("e1", ADMIN_USER);

      // 有 executorId ⇒ 走按 id 无歧义冲销，绝不按地址（同址多行会 PG 21000）。
      expect(mockedReleaseSlotById).toHaveBeenCalledWith(
        expect.anything(),
        "row-b",
      );
      expect(mockedReleaseSlot).not.toHaveBeenCalled();
      // 槽位释放成功后通知仍被调用，且顺序在释放之后（未被异常吞掉/跳过）。
      expect(executorServiceMock.notifyExecutorKill).toHaveBeenCalledWith(
        "e1",
        "10.0.0.9:8002",
        "row-b",
      );
      expect(mockedReleaseSlotById.mock.invocationCallOrder[0]).toBeLessThan(
        executorServiceMock.notifyExecutorKill.mock.invocationCallOrder[0],
      );
    });

    // R255-P2/D1 边界：存量行（无 executorId）必须仍回退按地址冲销——保留
    // 「地址多行时按地址冲销保守失败（PG 21000）」语义，不动 block-strategy-gate。
    it("R255-P2/D1: legacy rows without executorId still fall back to release by address", async () => {
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "10.0.0.9:8002",
        executorId: null,
        startTime: new Date(Date.now() - 1000),
      };
      givenOwnedExecution(exec);

      await service.killExecution("e1", ADMIN_USER);

      expect(mockedReleaseSlot).toHaveBeenCalledWith(
        expect.anything(),
        "10.0.0.9:8002",
      );
      expect(mockedReleaseSlotById).not.toHaveBeenCalled();
    });

    // R256-P2/D1-A（真栈 D1-legacy）：executorId 全程为 null，同址两 pull
    // executor 共用 executorAddress ⇒ releaseExecutorSlotByAddress 的标量子查询
    // 多行命中 PG 21000。旧实现在 notify 之前 await 释放，异常直接冒泡 ⇒ API 500，
    // DB 已 killed 但 audit/notify/kill 命令全缺。修后按 best-effort 只 warn，
    // notify 照常执行、API 返回 success；block-strategy-gate 自身的保守失败语义
    // 不动（仍由该 util 抛出，其它调用点照旧）。
    it("R256-P2/D1-A: address release failure (PG 21000) is best-effort — notify still runs, no 500", async () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      const pg21000 = Object.assign(
        new Error(
          "more than one row returned by a subquery used as an expression",
        ),
        { code: "21000" },
      );
      mockedReleaseSlot.mockRejectedValueOnce(pg21000);
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "10.0.0.9:8002",
        executorId: null,
        startTime: new Date(Date.now() - 1000),
      };
      givenOwnedExecution(exec);

      try {
        const result = await service.killExecution("e1", ADMIN_USER);
        expect(result).toEqual({
          success: true,
          message: "Execution marked as terminated",
          // Wave 100（迁移 1790000000465）：结构化取消归因随 kill 结果返回；
          // ADMIN_USER 夹具无 username ⇒ cancelledBy=null，原因恒为 admin_kill。
          cancelledBy: null,
          cancelReason: "admin_kill",
        });
        expect(mockedReleaseSlot).toHaveBeenCalledWith(
          expect.anything(),
          "10.0.0.9:8002",
        );
        expect(mockedReleaseSlotById).not.toHaveBeenCalled();
        // 关键：释放失败没有阻断后续通知（旧实现在这里 500，本断言必红）。
        expect(executorServiceMock.notifyExecutorKill).toHaveBeenCalledWith(
          "e1",
          "10.0.0.9:8002",
          null,
        );
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining("Failed to release executor slot"),
        );
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("still returns success and releases the slot when the kill notification fails (改动5 fail-safe)", async () => {
      jest.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
      executorServiceMock.notifyExecutorKill.mockRejectedValue(
        new Error("ECONNREFUSED"),
      );
      const exec = {
        id: "e1",
        status: ExecutionStatus.RUNNING,
        executorAddress: "10.0.0.9:8002",
        startTime: new Date(Date.now() - 1000),
      };
      givenOwnedExecution(exec);

      const result = await service.killExecution("e1", ADMIN_USER);

      expect(result.success).toBe(true);
      // 地址已释放（DB 侧），通知失败不回滚。ADR-017 阶段 3：冲销经共享 util
      // （本文件已模块打桩），断言其被调用即代表槽位已释放。
      expect(mockedReleaseSlot).toHaveBeenCalledWith(
        expect.anything(),
        "10.0.0.9:8002",
      );
      jest.restoreAllMocks();
    });

    it("skips the kill notification when the executor address is unavailable (改动5)", async () => {
      const exec = { id: "e1", status: ExecutionStatus.RUNNING };
      givenOwnedExecution(exec);

      const result = await service.killExecution("e1", ADMIN_USER);

      expect(result.success).toBe(true);
      expect(executorServiceMock.notifyExecutorKill).not.toHaveBeenCalled();
    });

    // FEAT-18: KILLED 终态落库后发布 execution.killed 领域事件（ARCH-21 预留
    // 补发）。载荷形状对齐 execution.failed 的 ExecutionTerminalEventPayload。
    it("emits execution.killed with terminal payload after a successful kill (FEAT-18)", async () => {
      const exec = {
        id: "e1",
        taskId: "t1",
        taskName: "nightly-etl",
        status: ExecutionStatus.RUNNING,
        executorAddress: "10.0.0.9:8002",
        startTime: new Date(Date.now() - 5000),
        aiAnalysis: null,
      };
      givenOwnedExecution(exec);

      await service.killExecution("e1", ADMIN_USER);

      expect(eventBus.emit).toHaveBeenCalledTimes(1);
      const [eventName, payload] = eventBus.emit.mock.calls[0];
      expect(eventName).toBe(DOMAIN_EVENTS.EXECUTION_KILLED);
      expect(payload).toEqual(
        expect.objectContaining({
          executionId: "e1",
          taskId: "t1",
          taskName: "nightly-etl",
          status: "killed",
          failureReason: ExecutionFailureReason.KILLED,
          errorMessage: "管理员手动终止",
          finishedAt: expect.any(String),
        }),
      );
      expect(typeof payload.durationMs).toBe("number");
    });

    it("does NOT emit execution.killed when the kill hits no row (terminal state)", async () => {
      const exec = { id: "e3", status: ExecutionStatus.SUCCESS };
      givenOwnedExecution(exec);
      await expect(service.killExecution("e3", ADMIN_USER)).rejects.toThrow(
        BadRequestException,
      );
      expect(eventBus.emit).not.toHaveBeenCalled();
    });

    it("still kills successfully when the event bus is absent (@Optional fail-open, FEAT-18)", async () => {
      const moduleRef = await Test.createTestingModule({
        providers: [
          TaskService,
          { provide: getRepositoryToken(Task), useValue: taskRepo },
          { provide: getRepositoryToken(TaskExecution), useValue: execRepo },
          {
            provide: getRepositoryToken(ExecutionLogLine),
            useValue: logLineRepo,
          },
          { provide: getRepositoryToken(TaskVersion), useValue: versionRepo },
          { provide: getQueueToken("task-queue"), useValue: taskQueue },
          { provide: DataSource, useValue: dataSource },
          { provide: SchedulerService, useValue: schedulerService },
          {
            provide: AiService,
            useValue: { analyzeFailure: jest.fn().mockResolvedValue("") },
          },
          {
            provide: AiAnalysisService,
            useValue: { analyzeFailure: jest.fn().mockResolvedValue("") },
          },
          {
            provide: ConfigService,
            useValue: { get: jest.fn().mockReturnValue("") },
          },
          { provide: ExecutorService, useValue: executorServiceMock },
          // eventBus 缺席（@Optional → null）——主链行为不变，仅事件不发。
          {
            provide: SecretsCryptoService,
            useValue: new SecretsCryptoService({ get: () => "" } as any),
          },
          { provide: getRepositoryToken(ExecutionReport), useValue: {} },
        ],
      }).compile();
      const buslessService = moduleRef.get(TaskService);

      const exec = {
        id: "e1",
        taskId: "t1",
        taskName: "nightly-etl",
        status: ExecutionStatus.RUNNING,
        startTime: new Date(Date.now() - 5000),
      };
      givenOwnedExecution(exec);

      const result = await buslessService.killExecution("e1", ADMIN_USER);
      expect(result.success).toBe(true);
    });
  });

  // A2-B（DEEP_REVIEW 0ef3bbe §七）：这三个写面此前**完全不做属主校验**
  // （任何登录用户可终止/分析他人任务的执行、可拉取他人任务历史做 AI 排期建议），
  // 而它们的 @WriteGuard 声明是 ownership。以下是越权分支的专项断言——删掉
  // service 里的 assertCanWrite* 调用会立刻转红。
  describe("A2-B: 执行写面属主校验（killExecution / analyzeExecution / suggestSchedule）", () => {
    const intruder = { id: 8, role: UserRole.USER };
    const ownerUser = { id: 7, role: UserRole.USER };
    const adminUser = { id: 1, role: UserRole.ADMIN };

    const givenTask = (ownerUserId: number | null) =>
      taskRepo.findOne.mockResolvedValue({
        id: "t1",
        ownerUserId,
        projectId: null,
      });

    const givenExec = (extra: Record<string, unknown> = {}) =>
      execRepo.findOne.mockResolvedValue({
        id: "e1",
        taskId: "t1",
        status: ExecutionStatus.RUNNING,
        ...extra,
      });

    it("killExecution：非属主 → 403（不再任意登录用户可终止）", async () => {
      givenTask(7);
      givenExec();
      await expect(service.killExecution("e1", intruder)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it("killExecution：属主本人 / ADMIN → 放行", async () => {
      givenTask(7);
      givenExec();
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      await expect(
        service.killExecution("e1", ownerUser),
      ).resolves.toMatchObject({ success: true });

      givenTask(7);
      givenExec({ id: "e2" });
      await expect(
        service.killExecution("e2", adminUser),
      ).resolves.toMatchObject({ success: true });
    });

    it("killExecution：execution 无 taskId → 403（拿不到归属不退化成放行）", async () => {
      execRepo.findOne.mockResolvedValue({
        id: "e1",
        status: ExecutionStatus.RUNNING,
      });
      await expect(service.killExecution("e1", adminUser)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it("analyzeExecution：非属主 → 403", async () => {
      givenTask(7);
      execRepo.findOne.mockResolvedValue({
        id: "exec-1",
        taskId: "t1",
        taskName: "job",
      });
      await expect(
        service.analyzeExecution("exec-1", intruder),
      ).rejects.toThrow(ForbiddenException);
      // R46-A1: 写面已从整行 save 改为单列 UPDATE——越权时两者都不得发生
      expect(execRepo.save).not.toHaveBeenCalled();
      expect(execRepo.update).not.toHaveBeenCalled();
    });

    it("analyzeExecution：属主本人 → 放行并落 AI 分析", async () => {
      givenTask(7);
      const exec: Record<string, any> = {
        id: "exec-1",
        taskId: "t1",
        taskName: "job",
        aiAnalysis: null,
      };
      execRepo.findOne.mockResolvedValue(exec);
      // R46-A1: 落库从「整行 save」改为「单列条件写」（ADR-026 规则 4），
      // 替身按真实语义只回填被写的那一列。
      execRepo.update.mockImplementation(async (_c: any, patch: any) => {
        Object.assign(exec, patch);
        return { affected: 1 };
      });
      const r = await service.analyzeExecution("exec-1", ownerUser);
      // 落库即已走完 AI 分析（桩默认返回空串，不断言具体文案）
      expect(execRepo.update).toHaveBeenCalledWith(
        { id: "exec-1" },
        { aiAnalysis: "" },
      );
      expect(execRepo.save).not.toHaveBeenCalled();
      expect(r.aiAnalysis).toBe("");
    });

    it("suggestSchedule：非属主 → 403", async () => {
      givenTask(7);
      await expect(service.suggestSchedule("t1", intruder)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it("suggestSchedule：user 缺失（API-Key 主体）→ 403（保守默认）", async () => {
      givenTask(7);
      await expect(service.suggestSchedule("t1")).rejects.toThrow(
        ForbiddenException,
      );
    });

    it("suggestSchedule：ADMIN → 通过属主闸门（不因授权被拒）", async () => {
      givenTask(7);
      execRepo.find.mockResolvedValue([]);
      // AI 桩未提供 suggestSchedule，故只断言「没被授权拦下」——属主闸门之后
      // 的失败与本 spec 无关（AI 分支由 ai.service.spec 覆盖）。
      const err = await service
        .suggestSchedule("t1", adminUser)
        .then(() => null)
        .catch((e: unknown) => e);
      expect(err).not.toBeInstanceOf(ForbiddenException);
    });
  });
  describe("getExecutionStats", () => {
    // FIX-5.1: 全量口径需要 GROUP BY status 计数（getRawMany）——替身按
    // 「select/addSelect/where/groupBy/getRawMany」最小链式提供。
    const mockStatusCounts = (
      rows: Array<{ status: string; count: string }>,
    ) => {
      execRepo.createQueryBuilder = jest.fn(
        () =>
          ({
            select: jest.fn().mockReturnThis(),
            addSelect: jest.fn().mockReturnThis(),
            where: jest.fn().mockReturnThis(),
            // S8：统计口径 = 真实尝试，GROUP BY 链上带 `e.synthetic = false`
            // （合成行从未运行，不得计入执行次数/成功率分母）。
            andWhere: jest.fn().mockReturnThis(),
            groupBy: jest.fn().mockReturnThis(),
            getRawMany: jest.fn().mockResolvedValue(rows),
          }) as any,
      );
    };

    it("computes successRate and avgDuration from recent executions", async () => {
      const executions = [
        { status: ExecutionStatus.SUCCESS, duration: 200 },
        { status: ExecutionStatus.SUCCESS, duration: 400 },
        { status: ExecutionStatus.FAILED, duration: null },
      ];
      execRepo.find.mockResolvedValue(executions);
      execRepo.count.mockResolvedValue(10);
      // 全量口径：10 次中 5 成功、4 失败、1 超时（失败口径 = FAILED+TIMEOUT）
      mockStatusCounts([
        { status: "success", count: "5" },
        { status: "failed", count: "4" },
        { status: "timeout", count: "1" },
      ]);
      const result = await service.getExecutionStats("t1");
      // successRate 语义自 FIX-5.1 起为全量口径（5/10），近窗成功率单列
      expect(result.successRate).toBe(50);
      expect(result.recentSuccessRate).toBeCloseTo(66.7, 0);
      expect(result.succeeded).toBe(5);
      expect(result.failed).toBe(5); // failed 4 + timeout 1
      expect(result.avgDuration).toBe(300);
      expect(result.totalRuns).toBe(10);
    });

    it("FIX-5.2: recentExecutions 读投影排除 logs/aiAnalysis/result 大列", async () => {
      execRepo.find.mockResolvedValue([]);
      execRepo.count.mockResolvedValue(0);
      mockStatusCounts([]);
      await service.getExecutionStats("t1");
      const findArgs = execRepo.find.mock.calls[0][0];
      expect(findArgs.select).toBeDefined();
      expect(findArgs.select).toHaveProperty("status");
      expect(findArgs.select).toHaveProperty("duration");
      expect(findArgs.select).not.toHaveProperty("logs");
      expect(findArgs.select).not.toHaveProperty("aiAnalysis");
      expect(findArgs.select).not.toHaveProperty("result");
    });

    it("FIX-5.1: successRate 用全量计数——近窗全成 + 历史失败时两口径分离", async () => {
      execRepo.find.mockResolvedValue([
        { status: ExecutionStatus.SUCCESS, duration: 100 },
      ]);
      execRepo.count.mockResolvedValue(10);
      mockStatusCounts([
        { status: "success", count: "6" },
        { status: "failed", count: "4" },
      ]);
      const result = await service.getExecutionStats("t1");
      // 旧实现（totalRuns×(1−rate) 派生失败数）会把这里算成「失败 0 次」
      expect(result.successRate).toBe(60);
      expect(result.recentSuccessRate).toBe(100);
      expect(result.succeeded).toBe(6);
      expect(result.failed).toBe(4);
    });

    it("returns zero successRate and avgDuration when no recent executions", async () => {
      execRepo.find.mockResolvedValue([]);
      execRepo.count.mockResolvedValue(0);
      mockStatusCounts([]);
      const result = await service.getExecutionStats("t1");
      expect(result.successRate).toBe(0);
      expect(result.recentSuccessRate).toBe(0);
      expect(result.succeeded).toBe(0);
      expect(result.failed).toBe(0);
      expect(result.avgDuration).toBe(0);
    });
  });

  describe("getVersions", () => {
    it("returns versions for a task ordered by createdAt DESC", async () => {
      const versions = [
        { id: "v2", taskId: "t1" },
        { id: "v1", taskId: "t1" },
      ];
      versionRepo.find.mockResolvedValue(versions);
      // SOFTDEL-READ-GUARD: 读面先校验任务可见性
      taskRepo.findOne.mockResolvedValue({ id: "t1" });
      const result = await service.getVersions("t1");
      expect(result).toEqual(versions);
      expect(taskRepo.findOne).toHaveBeenCalledWith({
        where: { id: "t1", status: Not(TaskStatus.DELETED) },
      });
      expect(versionRepo.find).toHaveBeenCalledWith({
        where: { taskId: "t1" },
        order: { createdAt: "DESC" },
        // O-7: 版本历史有界拉取（最近 100 条）
        take: 100,
      });
    });

    it("SOFTDEL-READ-GUARD: 已软删任务的版本列表不可读（404，且版本仓储未被查询）", async () => {
      // findByIdRaw 的 findOne 判据含 status != DELETED + Repository 自动排除
      // deletedAt ⇒ 已软删行命中 0（此处以 null 模拟），必须 404。
      taskRepo.findOne.mockResolvedValue(null);
      await expect(service.getVersions("t1")).rejects.toMatchObject({
        errorCode: "TASK_NOT_FOUND",
      });
      expect(versionRepo.find).not.toHaveBeenCalled();
    });
  });

  describe("getVersion", () => {
    it("returns the version when found", async () => {
      const version = { id: "v1", taskId: "t1" };
      versionRepo.findOne.mockResolvedValue(version);
      await expect(service.getVersion("t1", "v1")).resolves.toEqual(version);
    });

    it("throws NotFoundException when version is not found", async () => {
      versionRepo.findOne.mockResolvedValue(null);
      await expect(service.getVersion("t1", "missing")).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // VER-DIFF-02（本轮审计）：此处的 describe("deleteVersion") 随该方法的**删除**
  // 一并移除——它覆盖的是一个全仓无调用方、controller 也无路由的死方法，且该
  // 方法还是本服务唯一不带归属守卫的变更方法（潜在陷阱：将来接一条
  // DELETE /tasks/:id/versions/:versionId 就会让任意已登录用户删掉别人任务的版本
  // 历史）。删死代码同时消除陷阱，比为一个没有消费方的方法发明「无 user 内部
  // 调用」语义更诚实。若日后确需删除版本，请带 user 参数接线并复用
  // assertCanWriteProjectAware，再补对应用例。
});

// ============================================================================
// R-03（P1）：updateGlue / rollback / rollbackToVersion 写面归属守卫接线矩阵。
// 守卫函数本身已在 task-owner-guard.spec.ts 隔离验证；本组钉住「service 方法
// 确实调用了守卫」（修复前三个配置/代码写面完全绕过 NF-03/AUTH-02）。
// 装配含 ProjectAccessService 桩——覆盖项目角色维度（属主兼任项目 viewer →
// rollback 403，证明 assertCanOperate 亦被接线）。
// ============================================================================
describe("R-03: updateGlue/rollback/rollbackToVersion 归属守卫接线", () => {
  let service: TaskService;
  let taskRepo: ReturnType<typeof makeRepo>;
  let versionRepo: ReturnType<typeof makeRepo>;
  let taskQueue: { add: jest.Mock };
  let dataSource: { transaction: jest.Mock };
  let schedulerService: { stop: jest.Mock; scheduleOne: jest.Mock };
  let access: { hasProjectRole: jest.Mock; resolveRole: jest.Mock };

  const admin = { id: 1, role: UserRole.ADMIN };
  const owner = { id: 7, role: UserRole.USER };
  const other = { id: 8, role: UserRole.USER };

  /** NF-03 语义下的属主行（owner=7，挂在项目 p1 下） */
  const ownedRow = (overrides: Record<string, unknown> = {}) => ({
    id: "t1",
    name: "t",
    ownerUserId: 7,
    projectId: "p1",
    ...overrides,
  });

  beforeEach(async () => {
    resetRuntimeMetrics();
    taskRepo = makeRepo();
    versionRepo = makeRepo();
    taskQueue = { add: jest.fn().mockResolvedValue({}) };
    dataSource = {
      transaction: jest.fn(async (fn: any) =>
        fn({
          save: jest.fn(async (...args: any[]) =>
            args.length >= 2 ? args[1] : args[0],
          ),
          create: jest.fn().mockReturnValue({ id: "rb-exec" }),
        }),
      ),
    };
    schedulerService = {
      stop: jest.fn(),
      scheduleOne: jest.fn().mockResolvedValue(undefined),
    };
    access = {
      hasProjectRole: jest.fn().mockResolvedValue(false),
      resolveRole: jest.fn().mockResolvedValue(null),
    };

    const module = await Test.createTestingModule({
      providers: [
        TaskService,
        { provide: getRepositoryToken(Task), useValue: taskRepo },
        { provide: getRepositoryToken(TaskExecution), useValue: makeRepo() },
        {
          provide: getRepositoryToken(ExecutionLogLine),
          useValue: makeRepo(),
        },
        { provide: getRepositoryToken(TaskVersion), useValue: versionRepo },
        { provide: getQueueToken("task-queue"), useValue: taskQueue },
        { provide: DataSource, useValue: dataSource },
        { provide: SchedulerService, useValue: schedulerService },
        {
          provide: AiService,
          useValue: { analyzeFailure: jest.fn(), chat: jest.fn() },
        },
        {
          provide: AiAnalysisService,
          useValue: { analyzeFailure: jest.fn(), chat: jest.fn() },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("") },
        },
        { provide: ExecutorService, useValue: {} },
        {
          provide: DomainEventBus,
          useValue: {
            emit: jest.fn(),
            on: jest.fn(),
            off: jest.fn(),
            listenerCount: jest.fn().mockReturnValue(0),
          },
        },
        // SEC-02: 降级明文桩（与主 harness 口径一致）
        {
          provide: SecretsCryptoService,
          useValue: new SecretsCryptoService({ get: () => "" } as any),
        },
        { provide: getRepositoryToken(ExecutionReport), useValue: {} },
        // AUTH-02: 项目角色桩（主 harness 缺席 → null 旁路；此处必须在场）
        { provide: ProjectAccessService, useValue: access },
      ],
    }).compile();

    service = module.get(TaskService);
  });

  it("updateGlue：ADMIN 全量放行 → 列级写落库", async () => {
    taskRepo.findOne.mockResolvedValue(ownedRow({ glueSource: "old" }));
    await expect(
      service.updateGlue("t1", "new-source", "python", admin),
    ).resolves.toMatchObject({ glueSource: "new-source" });
    // R49-A1：落库 = 一次列级条件写（不是整行 save）
    expect(
      (taskRepo as unknown as { updatePatches: unknown[] }).updatePatches,
    ).toHaveLength(1);
    expect(taskRepo.save).not.toHaveBeenCalled();
  });

  it("updateGlue：属主放行 → 列级写落库", async () => {
    taskRepo.findOne.mockResolvedValue(ownedRow({ glueSource: "old" }));
    await expect(
      service.updateGlue("t1", "new-source", undefined, owner),
    ).resolves.toBeDefined();
    expect(
      (taskRepo as unknown as { updatePatches: unknown[] }).updatePatches,
    ).toHaveLength(1);
    expect(taskRepo.save).not.toHaveBeenCalled();
  });

  it("updateGlue：其他用户 → 403，且不落库", async () => {
    taskRepo.findOne.mockResolvedValue(ownedRow({ glueSource: "old" }));
    await expect(
      service.updateGlue("t1", "evil-source", undefined, other),
    ).rejects.toThrow(ForbiddenException);
    expect(
      (taskRepo as unknown as { updatePatches: unknown[] }).updatePatches,
    ).toHaveLength(0);
    expect(taskRepo.save).not.toHaveBeenCalled();
  });

  it("rollback：其他用户 → 403，事务与入队都不发生", async () => {
    taskRepo.findOne.mockResolvedValue(ownedRow({ gitCommit: "old-sha" }));
    await expect(
      service.rollback("t1", { gitCommit: "evil-sha" }, other),
    ).rejects.toThrow(ForbiddenException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(taskQueue.add).not.toHaveBeenCalled();
  });

  it("rollbackToVersion：其他用户 → 403 不落库；ADMIN 放行且快照生效", async () => {
    const version = {
      id: "v1",
      taskId: "t1",
      version: "v1",
      snapshot: { name: "snapshot-name" },
    };
    versionRepo.findOne.mockResolvedValue(version);
    taskRepo.findOne.mockResolvedValue(ownedRow({ name: "current" }));
    taskRepo.save.mockImplementation((t: any) => Promise.resolve(t));

    await expect(service.rollbackToVersion("t1", "v1", other)).rejects.toThrow(
      ForbiddenException,
    );
    expect(taskRepo.save).not.toHaveBeenCalled();

    await expect(
      service.rollbackToVersion("t1", "v1", admin),
    ).resolves.toMatchObject({ name: "snapshot-name" });
    // R63-A1: 落库 = 一次列级条件写（不是整行 save）
    expect(
      (taskRepo as unknown as { updatePatches: unknown[] }).updatePatches,
    ).toHaveLength(1);
    expect(taskRepo.save).not.toHaveBeenCalled();
  });

  it("rollback：属主兼任项目 viewer → 403（assertCanOperate 接线生效）", async () => {
    taskRepo.findOne.mockResolvedValue(ownedRow({ gitCommit: "old-sha" }));
    access.resolveRole.mockResolvedValue("viewer");
    await expect(
      service.rollback("t1", { gitCommit: "new-sha" }, owner),
    ).rejects.toThrow(/viewer/);
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(taskQueue.add).not.toHaveBeenCalled();
  });
});

// ============================================================================
// OBS-03: 执行日志结构化检索（level 列）
//   - 写入抽取：storeLogLines 为每行推断 level 并落库（推断不到 → null）
//   - 查询过滤：getExecutionLogs 的 level 参数在 SQL 层下推
//   - 分页协调：level 过滤时 totalLines/hasMore 按过滤后行集计算
//   - 兼容：无 level 参数时行为与引入前完全一致
// ============================================================================

/** makeLogQb：构造 getExecutionLogs 可链式 qb mock（含 skip/take） */
function makeLogQb(rows: unknown[]) {
  return {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    getMany: jest.fn().mockResolvedValue(rows),
    getRawOne: jest.fn().mockResolvedValue({ maxNum: 0 }),
  } as any;
}

/**
 * TASK-SCOPE-01（本轮审计）：执行类写面（trigger/pause/resume）的归属口径开关。
 *
 * 背景：这三个端点是**唯一不做归属校验的写面**（update/delete 早就要求属主或
 * ADMIN），"执行你的任务"此前对任何已登录用户开放——能 list 到任务的人就能触发
 * 别人的生产任务（备份/部署/清理），也能 pause/resume 掉别人的定时任务。
 * ADR-013 明确登记为「既有宽松语义，需产品拍板后才收紧」。
 *
 * 本组钉住**两档语义**：
 *   - 默认 `any`：零行为变化（既有宽松语义），只保留 viewer 拒绝；
 *   - `owner`：仅 ADMIN / 属主 / 项目 editor 及以上。
 * 做成开关而非硬改，是因为这是行为变更——硬改会让依赖"我能跑同事任务"的团队
 * 全体撞 403。
 */
describe("TASK-SCOPE-01: assertCanOperate 归属口径开关", () => {
  let service: TaskService;
  let access: { hasProjectRole: jest.Mock; resolveRole: jest.Mock };
  let configGet: jest.Mock;

  const admin = { id: 1, role: UserRole.ADMIN };
  const owner = { id: 7, role: UserRole.USER };
  const other = { id: 8, role: UserRole.USER };
  const ownedRow = { ownerUserId: 7, projectId: "p1" };

  /** 以指定的 taskScope.operate 取值装配 service。 */
  async function build(operateScope: string | undefined) {
    access = {
      hasProjectRole: jest.fn().mockResolvedValue(false),
      resolveRole: jest.fn().mockResolvedValue(null),
    };
    configGet = jest.fn((key: string) =>
      key === "taskScope.operate" ? operateScope : "",
    );
    const module = await Test.createTestingModule({
      providers: [
        TaskService,
        { provide: getRepositoryToken(Task), useValue: makeRepo() },
        { provide: getRepositoryToken(TaskExecution), useValue: makeRepo() },
        { provide: getRepositoryToken(ExecutionLogLine), useValue: makeRepo() },
        { provide: getRepositoryToken(TaskVersion), useValue: makeRepo() },
        { provide: getQueueToken("task-queue"), useValue: { add: jest.fn() } },
        { provide: DataSource, useValue: { transaction: jest.fn() } },
        {
          provide: SchedulerService,
          useValue: { stop: jest.fn(), scheduleOne: jest.fn() },
        },
        {
          provide: AiService,
          useValue: { analyzeFailure: jest.fn(), chat: jest.fn() },
        },
        {
          provide: AiAnalysisService,
          useValue: { analyzeFailure: jest.fn(), chat: jest.fn() },
        },
        { provide: ConfigService, useValue: { get: configGet } },
        { provide: ExecutorService, useValue: {} },
        {
          provide: DomainEventBus,
          useValue: {
            emit: jest.fn(),
            on: jest.fn(),
            off: jest.fn(),
            listenerCount: jest.fn().mockReturnValue(0),
          },
        },
        // SEC-02: 降级明文桩（与主 harness 口径一致）
        {
          provide: SecretsCryptoService,
          useValue: new SecretsCryptoService({ get: () => "" } as any),
        },
        { provide: getRepositoryToken(ExecutionReport), useValue: {} },
        { provide: ProjectAccessService, useValue: access },
      ],
    }).compile();
    service = module.get(TaskService);
  }

  // 审计 E-P1-S1：默认值已从 `any` 翻为 `owner`。生产未设置 TASK_OPERATE_SCOPE
  // 时，configuration.ts 现在返回 "owner"（见 configuration.ts taskScope.operate）。
  // 本组用 build("owner") 钉住「新默认」的安全属性——这是本次翻转的核心回归：
  // 旧默认下非属主非成员会穿透放行（assertCanOperate 仅拒 viewer），现在必须 403。
  describe("生产默认（未配置 TASK_OPERATE_SCOPE → owner）：收紧", () => {
    beforeEach(async () => await build("owner"));

    it("非成员（非属主、非项目成员）trigger 任意任务被 403", async () => {
      await expect(service.assertCanOperate(ownedRow, other)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it("属主本人仍可操作", async () => {
      await expect(
        service.assertCanOperate(ownedRow, owner),
      ).resolves.toBeUndefined();
    });

    it("项目 editor 仍可操作（同项目成员可跑彼此任务）", async () => {
      access.resolveRole.mockResolvedValue("editor");
      await expect(
        service.assertCanOperate(ownedRow, other),
      ).resolves.toBeUndefined();
    });

    it("ADMIN 放行", async () => {
      await expect(
        service.assertCanOperate(ownedRow, admin),
      ).resolves.toBeUndefined();
    });

    it("项目 admin 放行", async () => {
      access.resolveRole.mockResolvedValue("admin");
      await expect(
        service.assertCanOperate(ownedRow, other),
      ).resolves.toBeUndefined();
    });

    it("项目 viewer 被拒（AUTH-02 硬约束，与开关无关）", async () => {
      access.resolveRole.mockResolvedValue("viewer");
      await expect(service.assertCanOperate(ownedRow, other)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it("拒绝文案指向 TASK_OPERATE_SCOPE=owner", async () => {
      await expect(service.assertCanOperate(ownedRow, other)).rejects.toThrow(
        /TASK_OPERATE_SCOPE=owner/,
      );
    });
  });

  // 旧宽松语义现在只能由运维显式 TASK_OPERATE_SCOPE=any 触发（opt-out）。
  // 本组用 build("any") 保留对该显式档的回归覆盖——证明回退开关仍可用。
  describe("显式 opt-out `any`：旧宽松语义（仅运维显式关闭收紧）", () => {
    beforeEach(async () => await build("any"));

    it("非属主普通用户仍可操作（显式 any 档既有语义）", async () => {
      await expect(
        service.assertCanOperate(ownedRow, other),
      ).resolves.toBeUndefined();
    });

    it("缺省 user（内部/API-Key 机器面）仍放行", async () => {
      await expect(
        service.assertCanOperate(ownedRow, undefined),
      ).resolves.toBeUndefined();
    });

    it("非成员（resolveRole 返回 null）在显式 any 档仍放行", async () => {
      access.resolveRole.mockResolvedValue(null);
      await expect(
        service.assertCanOperate(ownedRow, other),
      ).resolves.toBeUndefined();
    });

    it("仍拒绝项目 viewer（AUTH-02 硬约束，与开关无关）", async () => {
      access.resolveRole.mockResolvedValue("viewer");
      await expect(service.assertCanOperate(ownedRow, other)).rejects.toThrow(
        ForbiddenException,
      );
    });
  });
});

/**
 * TASK-PROJ-01（本轮审计）：任务归属项目的写入校验。
 *
 * 背景：`tasks.projectId` 由迁移 1790000000008 建立并回填了**存量**任务，但该迁移
 * 注释写明「新建任务在 DTO 未接 projectId 前一律落 NULL」——收尾项一直没做。于是
 * 新建任务永远 NULL，而 project-access.service 把 NULL 按 DEFAULT_PROJECT_ID 判定，
 * 「项目隔离」对所有新任务都塌缩到默认项目、形同虚设。
 *
 * 本组钉住「补上 projectId 之后」的三条边界：
 *   - 不传 = 未分配，零影响（纯增量）；
 *   - 传了但项目不存在 → 400（而不是让 FK 违例冒成 500）；
 *   - 传了但无权 → 403（否则谁都能把任务塞进/捞出别人的项目）。
 */
describe("TASK-PROJ-01: 归属项目写入校验", () => {
  let service: TaskService;
  let projectRepo: { findOne: jest.Mock };
  let access: { hasProjectRole: jest.Mock; resolveRole: jest.Mock };

  const admin = { id: 1, role: UserRole.ADMIN };
  const member = { id: 7, role: UserRole.USER };
  const outsider = { id: 8, role: UserRole.USER };
  const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

  /** 直接驱动私有校验（避免走完整 create 链路的大量无关桩）。 */
  const call = (projectId: unknown, user: unknown) =>
    (
      service as unknown as {
        assertCanAssignProject: (p: unknown, u: unknown) => Promise<void>;
      }
    ).assertCanAssignProject(projectId, user);

  async function build(opts: { projectRepo?: unknown; access?: unknown } = {}) {
    projectRepo = { findOne: jest.fn().mockResolvedValue({ id: PROJECT_ID }) };
    access = {
      hasProjectRole: jest.fn().mockResolvedValue(false),
      resolveRole: jest.fn().mockResolvedValue(null),
    };
    const module = await Test.createTestingModule({
      providers: [
        TaskService,
        { provide: getRepositoryToken(Task), useValue: makeRepo() },
        { provide: getRepositoryToken(TaskExecution), useValue: makeRepo() },
        { provide: getRepositoryToken(ExecutionLogLine), useValue: makeRepo() },
        { provide: getRepositoryToken(TaskVersion), useValue: makeRepo() },
        { provide: getQueueToken("task-queue"), useValue: { add: jest.fn() } },
        { provide: DataSource, useValue: { transaction: jest.fn() } },
        {
          provide: SchedulerService,
          useValue: { stop: jest.fn(), scheduleOne: jest.fn() },
        },
        {
          provide: AiService,
          useValue: { analyzeFailure: jest.fn(), chat: jest.fn() },
        },
        {
          provide: AiAnalysisService,
          useValue: { analyzeFailure: jest.fn(), chat: jest.fn() },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("") },
        },
        { provide: ExecutorService, useValue: {} },
        {
          provide: DomainEventBus,
          useValue: {
            emit: jest.fn(),
            on: jest.fn(),
            off: jest.fn(),
            listenerCount: jest.fn().mockReturnValue(0),
          },
        },
        {
          provide: SecretsCryptoService,
          useValue: new SecretsCryptoService({ get: () => "" } as any),
        },
        { provide: getRepositoryToken(ExecutionReport), useValue: {} },
        {
          provide: getRepositoryToken(Project),
          useValue: opts.projectRepo ?? projectRepo,
        },
        { provide: ProjectAccessService, useValue: opts.access ?? access },
      ],
    }).compile();
    service = module.get(TaskService);
  }

  it("省略 projectId → 放行（未分配语义，既有调用方零影响）", async () => {
    await build();
    await expect(call(undefined, outsider)).resolves.toBeUndefined();
  });

  it("显式 null → 放行（= 未分配，可把任务移出项目）", async () => {
    await build();
    await expect(call(null, member)).resolves.toBeUndefined();
  });

  it("项目不存在 → 400（早失败，不让 FK 违例冒成 500）", async () => {
    projectRepo = { findOne: jest.fn().mockResolvedValue(null) };
    await build({ projectRepo });
    await expect(call(PROJECT_ID, admin)).rejects.toThrow(BadRequestException);
  });

  it("ADMIN 可任意指派", async () => {
    await build();
    await expect(call(PROJECT_ID, admin)).resolves.toBeUndefined();
  });

  it("项目 editor 可指派", async () => {
    await build();
    access.resolveRole.mockResolvedValue("editor");
    await expect(call(PROJECT_ID, member)).resolves.toBeUndefined();
  });

  it("项目 admin 可指派", async () => {
    await build();
    access.resolveRole.mockResolvedValue("admin");
    await expect(call(PROJECT_ID, member)).resolves.toBeUndefined();
  });

  it("非成员被拒（否则谁都能把任务塞进别人的项目）", async () => {
    await build();
    access.resolveRole.mockResolvedValue(null);
    await expect(call(PROJECT_ID, outsider)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it("viewer 被拒（只读席位不得改归属）", async () => {
    await build();
    access.resolveRole.mockResolvedValue("viewer");
    await expect(call(PROJECT_ID, outsider)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it("无用户主体且非 ADMIN → 拒（不 fail-open）", async () => {
    await build();
    await expect(call(PROJECT_ID, undefined)).rejects.toThrow(
      ForbiddenException,
    );
  });
});

describe("OBS-03: execution log level（写入抽取）", () => {
  let service: TaskService;
  let execRepo: ReturnType<typeof makeRepo>;
  let logLineRepo: ReturnType<typeof makeRepo>;

  beforeEach(async () => {
    resetRuntimeMetrics();
    const taskRepo = makeRepo();
    execRepo = makeRepo();
    logLineRepo = makeRepo();
    const versionRepo = makeRepo();
    const releaseSlotExecute = jest.fn().mockResolvedValue({ affected: 1 });
    const dataSource = {
      transaction: jest.fn(async (fn: any) =>
        fn({
          delete: jest.fn(async (_t: unknown, c: unknown) =>
            logLineRepo.delete(c as any),
          ),
          save: jest.fn(async (_t: unknown, rows: unknown) =>
            logLineRepo.save(rows as any),
          ),
        }),
      ),
      createQueryBuilder: jest.fn(() => ({
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockReturnThis(),
        execute: releaseSlotExecute,
      })),
    };

    const module = await Test.createTestingModule({
      providers: [
        TaskService,
        { provide: getRepositoryToken(Task), useValue: taskRepo },
        { provide: getRepositoryToken(TaskExecution), useValue: execRepo },
        {
          provide: getRepositoryToken(ExecutionLogLine),
          useValue: logLineRepo,
        },
        { provide: getRepositoryToken(TaskVersion), useValue: versionRepo },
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
        {
          provide: AiService,
          useValue: { analyzeFailure: jest.fn(), chat: jest.fn() },
        },
        {
          provide: AiAnalysisService,
          useValue: { analyzeFailure: jest.fn().mockResolvedValue("") },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("") },
        },
        {
          provide: ExecutorService,
          useValue: {
            getExecutorUrl: jest.fn(
              (_a: string, p: string) => `http://executor:3001/${p}`,
            ),
            getSharedToken: jest.fn().mockResolvedValue(""),
            notifyExecutorKill: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: NotificationService,
          useValue: {
            notifyFailureWithConfig: jest.fn().mockResolvedValue(undefined),
            notifyFailure: jest.fn().mockResolvedValue(undefined),
            sendAll: jest.fn().mockResolvedValue(undefined),
          },
        },
        { provide: AuditService, useValue: { log: jest.fn() } },
        // SEC-02: 默认降级明文（key 空）——既有用例语义零变化
        {
          provide: SecretsCryptoService,
          useValue: new SecretsCryptoService({ get: () => "" } as any),
        },
      ],
    }).compile();

    service = module.get(TaskService);
  });

  it("storeLogLines 按行推断 level 落库（括号/无括号/时间戳/未知形态）", async () => {
    const exec = { id: "e1", status: ExecutionStatus.RUNNING, logs: "" };
    execRepo.findOne.mockResolvedValue(exec);
    // F-11：handleCallback 已改批量 find（该用例位于 handleCallback describe 之外，
    // 没有 beforeEach 桥接，这里显式补上）
    execRepo.find.mockImplementation(async () => [exec]);
    execRepo.save.mockImplementation((e: any) => Promise.resolve(e));
    await service.handleCallback([
      {
        executionId: "e1",
        status: "success",
        logs: "[ERROR] boom\nplain text\nerror: lower\n2024-01-01 10:00:00 [WARN] careful",
      },
    ]);
    expect(logLineRepo.create).toHaveBeenCalledWith({
      executionId: "e1",
      lineNumber: 0,
      content: "[ERROR] boom",
      level: "ERROR",
    });
    expect(logLineRepo.create).toHaveBeenCalledWith({
      executionId: "e1",
      lineNumber: 1,
      content: "plain text",
      level: null,
    });
    expect(logLineRepo.create).toHaveBeenCalledWith({
      executionId: "e1",
      lineNumber: 2,
      content: "error: lower",
      level: "ERROR",
    });
    expect(logLineRepo.create).toHaveBeenCalledWith({
      executionId: "e1",
      lineNumber: 3,
      content: "2024-01-01 10:00:00 [WARN] careful",
      level: "WARN",
    });
  });
});

describe("OBS-03: getExecutionLogs level 过滤与分页协调", () => {
  let service: TaskService;
  let execRepo: ReturnType<typeof makeRepo>;
  let logLineRepo: ReturnType<typeof makeRepo>;

  beforeEach(async () => {
    resetRuntimeMetrics();
    const taskRepo = makeRepo();
    execRepo = makeRepo();
    logLineRepo = makeRepo();
    const versionRepo = makeRepo();

    const module = await Test.createTestingModule({
      providers: [
        TaskService,
        { provide: getRepositoryToken(Task), useValue: taskRepo },
        { provide: getRepositoryToken(TaskExecution), useValue: execRepo },
        {
          provide: getRepositoryToken(ExecutionLogLine),
          useValue: logLineRepo,
        },
        { provide: getRepositoryToken(TaskVersion), useValue: versionRepo },
        { provide: getQueueToken("task-queue"), useValue: { add: jest.fn() } },
        {
          provide: DataSource,
          useValue: {
            transaction: jest.fn(),
            createQueryBuilder: jest.fn(() => ({
              update: jest.fn().mockReturnThis(),
              set: jest.fn().mockReturnThis(),
              where: jest.fn().mockReturnThis(),
              returning: jest.fn().mockReturnThis(),
              execute: jest.fn().mockResolvedValue({ affected: 1 }),
            })),
          },
        },
        {
          provide: SchedulerService,
          useValue: {
            stop: jest.fn(),
            scheduleOne: jest.fn(),
            getStats: jest.fn(),
          },
        },
        {
          provide: AiService,
          useValue: { analyzeFailure: jest.fn(), chat: jest.fn() },
        },
        {
          provide: AiAnalysisService,
          useValue: { analyzeFailure: jest.fn().mockResolvedValue("") },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("") },
        },
        {
          provide: ExecutorService,
          useValue: {
            getExecutorUrl: jest.fn(
              (_a: string, p: string) => `http://executor:3001/${p}`,
            ),
            getSharedToken: jest.fn().mockResolvedValue(""),
            notifyExecutorKill: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: NotificationService,
          useValue: {
            notifyFailureWithConfig: jest.fn().mockResolvedValue(undefined),
            notifyFailure: jest.fn().mockResolvedValue(undefined),
            sendAll: jest.fn().mockResolvedValue(undefined),
          },
        },
        { provide: AuditService, useValue: { log: jest.fn() } },
        // SEC-02: 默认降级明文（key 空）——既有用例语义零变化
        {
          provide: SecretsCryptoService,
          useValue: new SecretsCryptoService({ get: () => "" } as any),
        },
      ],
    }).compile();

    service = module.get(TaskService);
  });

  it("无 level 参数：保持既有行为（行号游标 + 全量 count），不触碰 skip", async () => {
    execRepo.findOne.mockResolvedValue({ id: "exec-1" });
    const qb = makeLogQb([{ lineNumber: 0, content: "line0" }]);
    logLineRepo.createQueryBuilder.mockReturnValue(qb);
    logLineRepo.count.mockResolvedValue(5);

    const result = await service.getExecutionLogs("exec-1", 2, 100);

    expect(qb.andWhere).toHaveBeenCalledWith("l.lineNumber >= :from", {
      from: 2,
    });
    // P1（第 6 轮）：分区键范围必须下推——否则 execution_log_lines 的日分区
    // 全部各扫一遍（默认保留 30 天 = ×31）。
    expect(qb.andWhere).toHaveBeenCalledWith(
      "l.createdAt >= :logSince AND l.createdAt <= :logUntil",
      expect.objectContaining({
        logSince: expect.any(Date),
        logUntil: expect.any(Date),
      }),
    );
    expect(qb.andWhere).not.toHaveBeenCalledWith("l.level = :level", {
      level: expect.anything(),
    });
    expect(qb.skip).not.toHaveBeenCalled();
    expect(logLineRepo.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ executionId: "exec-1" }),
    });
    // R284-LOGPURGE-01 / LOG-CURSOR-01：响应带 logsPurged/logsPurgedAt，
    // 分页元数据改为统一 ExecutionLogPage 形状（lineNumbers + nextCursor）；
    // hasMore 由「多取 1 行」判定（本桩只返回 1 行且 limit=100 ⇒ false），
    // 不再由 totalLines 减法推断——这是正式 product 行为变化。
    expect(result).toEqual({
      lines: ["line0"],
      lineNumbers: [0],
      totalLines: 5,
      hasMore: false,
      nextCursor: 1,
      logsPurged: false,
      logsPurgedAt: null,
    });
  });

  it("level 参数：SQL 层下推等值过滤 + 行号游标续页（不再用 OFFSET）", async () => {
    execRepo.findOne.mockResolvedValue({ id: "exec-1" });
    const qb = makeLogQb([{ lineNumber: 7, content: "[ERROR] boom" }]);
    logLineRepo.createQueryBuilder.mockReturnValue(qb);
    logLineRepo.count.mockResolvedValue(9);

    const result = await service.getExecutionLogs("exec-1", 2, 100, "ERROR");

    expect(qb.andWhere).toHaveBeenCalledWith("l.level = :level", {
      level: "ERROR",
    });
    // LOG-CURSOR-01：level 模式下 fromLine 仍是**行号游标**，与无过滤路径
    // 及 S3 路径同口径；原断言要求走 skip/OFFSET 已随正式契约失效。
    expect(qb.andWhere).toHaveBeenCalledWith("l.lineNumber >= :from", {
      from: 2,
    });
    expect(qb.skip).not.toHaveBeenCalled();
    // totalLines 按 level 过滤后计数（分页元数据描述过滤行集）
    expect(logLineRepo.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ executionId: "exec-1", level: "ERROR" }),
    });
    // R284-LOGPURGE-01：响应多带 logsPurged/logsPurgedAt（有行 ⇒ false/null），
    // hasMore 由「多取 1 行」判定；nextCursor = 最后真实行号 + 1。
    expect(result).toEqual({
      lines: ["[ERROR] boom"],
      lineNumbers: [7],
      totalLines: 9,
      hasMore: false,
      nextCursor: 8,
      logsPurged: false,
      logsPurgedAt: null,
    });
  });

  it("level 参数：最后一页 hasMore=false 与过滤 totalLines 协调", async () => {
    execRepo.findOne.mockResolvedValue({ id: "exec-1" });
    const qb = makeLogQb([
      { lineNumber: 7, content: "[ERROR] a" },
      { lineNumber: 11, content: "[ERROR] b" },
    ]);
    logLineRepo.createQueryBuilder.mockReturnValue(qb);
    logLineRepo.count.mockResolvedValue(2);

    const result = await service.getExecutionLogs("exec-1", 0, 100, "ERROR");

    expect(result.hasMore).toBe(false); // 0 + 2 < 2 为假
    expect(result.totalLines).toBe(2);
    expect(result.lines).toEqual(["[ERROR] a", "[ERROR] b"]);
  });

  it("level=undefined 与显式 null 等价：都走无过滤路径（编程式调用兜底）", async () => {
    execRepo.findOne.mockResolvedValue({ id: "exec-1" });
    const qb = makeLogQb([]);
    logLineRepo.createQueryBuilder.mockReturnValue(qb);
    logLineRepo.count.mockResolvedValue(3);

    await service.getExecutionLogs("exec-1", 0, 100, null);

    expect(qb.andWhere).toHaveBeenCalledWith("l.lineNumber >= :from", {
      from: 0,
    });
    expect(qb.skip).not.toHaveBeenCalled();
    expect(logLineRepo.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ executionId: "exec-1" }),
    });
  });
});

// ============================================================================
// QA-02 第二阶段（branches 冲 75）：task.service 剩余分支定向补测。
// 范围：findAll/getAllExecutions 过滤分支、suggestSchedule 统计分支、
// getExecutionStats 空/满矩阵、update 超时策略归一化、SSE 槽位配置解析、
// saveVersion maxNum 分支、rollback enqueue 失败补偿。
// 全部断言具体行为，无凑数弱断言。
// ============================================================================

describe("TaskService — QA-02 phase 2 branch gaps", () => {
  let service: TaskService;
  let taskRepo: ReturnType<typeof makeRepo>;
  let execRepo: ReturnType<typeof makeRepo>;
  let logLineRepo: ReturnType<typeof makeRepo>;
  let versionRepo: ReturnType<typeof makeRepo>;
  let taskQueue: { add: jest.Mock };
  let dataSource: { transaction: jest.Mock; createQueryBuilder: jest.Mock };
  let aiService: {
    analyzeFailure: jest.Mock;
    chat: jest.Mock;
    suggestSchedule: jest.Mock;
  };

  beforeEach(async () => {
    resetRuntimeMetrics();
    taskRepo = makeRepo();
    execRepo = makeRepo();
    // makeRepo 基础键不含 update——rollback 的 enqueue 失败补偿走 execRepo.update
    execRepo.update = jest.fn().mockResolvedValue({ affected: 1 });
    logLineRepo = makeRepo();
    versionRepo = makeRepo();
    taskQueue = { add: jest.fn().mockResolvedValue({}) };
    const releaseSlotExecute = jest.fn().mockResolvedValue({ affected: 1 });
    dataSource = {
      transaction: jest.fn(async (fn: any) =>
        fn({
          // TASKCORE-TX-01：runTaskCreateWrite 从事务 manager 取仓储。
          getRepository: jest.fn((target: unknown) => {
            if (target === Task) return taskRepo;
            if (target === TaskVersion) return versionRepo;
            if (target === TaskExecution) return execRepo;
            if (target === ExecutionLogLine) return logLineRepo;
            return makeRepo();
          }),
          delete: jest.fn(async (_t: unknown, c: unknown) =>
            logLineRepo.delete(c as any),
          ),
          create: jest.fn((d: any) => d),
          save: jest.fn(async (_t: unknown, rows: unknown) =>
            logLineRepo.save(rows as any),
          ),
        }),
      ),
      createQueryBuilder: jest.fn(() => ({
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        returning: jest.fn().mockReturnThis(),
        execute: releaseSlotExecute,
      })),
    };
    aiService = {
      analyzeFailure: jest.fn().mockResolvedValue(""),
      chat: jest.fn().mockResolvedValue(""),
      suggestSchedule: jest.fn().mockResolvedValue({
        suggestedCron: "0 3 * * *",
        reasoning: "AI suggestion",
        fallback: false,
      }),
    };

    const module = await Test.createTestingModule({
      providers: [
        TaskService,
        { provide: getRepositoryToken(Task), useValue: taskRepo },
        { provide: getRepositoryToken(TaskExecution), useValue: execRepo },
        {
          provide: getRepositoryToken(ExecutionLogLine),
          useValue: logLineRepo,
        },
        { provide: getRepositoryToken(TaskVersion), useValue: versionRepo },
        { provide: getQueueToken("task-queue"), useValue: taskQueue },
        { provide: DataSource, useValue: dataSource },
        {
          provide: SchedulerService,
          useValue: {
            stop: jest.fn(),
            scheduleOne: jest.fn(),
            getStats: jest.fn().mockReturnValue({}),
          },
        },
        { provide: AiService, useValue: aiService },
        { provide: AiAnalysisService, useValue: aiService },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue("") },
        },
        {
          provide: ExecutorService,
          useValue: {
            getExecutorUrl: jest.fn(
              (_a: string, p: string) => `http://executor:3001/${p}`,
            ),
            getSharedToken: jest.fn().mockResolvedValue(""),
            notifyExecutorKill: jest.fn().mockResolvedValue(undefined),
            scheduleRetryAfterRecovery: jest.fn().mockResolvedValue(undefined),
          },
        },
        { provide: DomainEventBus, useValue: { emit: jest.fn() } },
        {
          provide: SecretsCryptoService,
          useValue: new SecretsCryptoService({ get: () => "" } as any),
        },
        { provide: getRepositoryToken(ExecutionReport), useValue: {} },
      ],
    }).compile();

    service = module.get(TaskService);
  });

  describe("findAll — filter matrix", () => {
    it("combines status/name/runtime/applicationId into the where clause", async () => {
      taskRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll({
        status: "active",
        name: "backup",
        runtime: "python",
        applicationId: "app-1",
        page: 2,
        pageSize: 20,
      } as any);
      const arg = taskRepo.findAndCount.mock.calls[0][0];
      expect(arg.where).toEqual({
        status: "active",
        name: expect.anything(), // ILike
        runtime: "python",
        applicationId: "app-1",
      });
      expect(arg.skip).toBe(20);
      expect(arg.take).toBe(20);
    });

    it("omits absent filters from the where clause", async () => {
      taskRepo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll({ page: 1, pageSize: 10 } as any);
      const arg = taskRepo.findAndCount.mock.calls[0][0];
      expect(Object.keys(arg.where)).toEqual(["status"]);
    });

    // AUTH-01: projectId 过滤——"default" 映射为 Or(IsNull, In([默认项目]))，
    // 具体 uuid 精确匹配；不传时 projectId 不出现在 where。
    describe("projectId filter (AUTH-01)", () => {
      const DEFAULT_UUID = "00000000-0000-0000-0000-000000000001";

      it("projectId='default' → Or(IsNull(), In([默认项目]))", async () => {
        taskRepo.findAndCount.mockResolvedValue([[], 0]);
        await service.findAll({
          page: 1,
          pageSize: 10,
          projectId: "default",
        } as any);
        const arg = taskRepo.findAndCount.mock.calls[0][0];
        expect(arg.where.projectId).toEqual(Or(IsNull(), In([DEFAULT_UUID])));
      });

      it("具体 uuid → 精确等值过滤", async () => {
        taskRepo.findAndCount.mockResolvedValue([[], 0]);
        const pid = "33333333-3333-4333-8333-333333333333";
        await service.findAll({
          page: 1,
          pageSize: 10,
          projectId: pid,
        } as any);
        const arg = taskRepo.findAndCount.mock.calls[0][0];
        expect(arg.where.projectId).toBe(pid);
      });

      it("不传 projectId → where 不含 projectId 键", async () => {
        taskRepo.findAndCount.mockResolvedValue([[], 0]);
        await service.findAll({ page: 1, pageSize: 10 } as any);
        const arg = taskRepo.findAndCount.mock.calls[0][0];
        expect(arg.where).not.toHaveProperty("projectId");
      });
    });
  });

  describe("getAllExecutions — time-range filters and taskName coalescing", () => {
    const makeQb = (rows: unknown[]) => ({
      leftJoin: jest.fn().mockReturnThis(),
      // PERF-03：getAllExecutions 现调用 .select(投影列)。
      select: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      // FIX-5.3: id DESC 决胜键
      addOrderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getManyAndCount: jest.fn().mockResolvedValue([rows, rows.length]),
    });

    it("applies startTime/endTime range filters to the query", async () => {
      const qb = makeQb([]);
      execRepo.createQueryBuilder.mockReturnValue(qb as any);
      await service.getAllExecutions({
        page: 1,
        pageSize: 10,
        startTime: "2026-09-01T00:00:00Z",
        endTime: "2026-09-02T00:00:00Z",
      } as any);
      const called = qb.andWhere.mock.calls.map((c: unknown[]) => c[0]);
      expect(called).toContain("e.createdAt >= :startTime");
      expect(called).toContain("e.createdAt <= :endTime");
    });

    it("keeps a missing taskName as null when no task row backfills it", async () => {
      const qb = makeQb([{ id: "e1", taskId: "t1", taskName: null }]);
      execRepo.createQueryBuilder.mockReturnValue(qb as any);
      taskRepo.find.mockResolvedValue([]);
      const result = await service.getAllExecutions({
        page: 1,
        pageSize: 10,
      } as any);
      expect(result.items[0].taskName).toBeNull();
      // 回填批量查询确实发起（missingIds 非空分支；In() 包装为 FindOperator）
      expect(taskRepo.find).toHaveBeenCalledTimes(1);
      expect(taskRepo.find).toHaveBeenCalledWith(
        expect.objectContaining({ select: { id: true, name: true } }),
      );
    });

    it("prefers the row's own taskName over the backfilled map value", async () => {
      const qb = makeQb([{ id: "e1", taskId: "t1", taskName: "Own Name" }]);
      execRepo.createQueryBuilder.mockReturnValue(qb as any);
      const result = await service.getAllExecutions({
        page: 1,
        pageSize: 10,
      } as any);
      expect(result.items[0].taskName).toBe("Own Name");
      expect(taskRepo.find).not.toHaveBeenCalled();
    });
  });

  describe("suggestSchedule — statistics branches", () => {
    it("computes success/failure counts, avg and p95 durations, and best hours", async () => {
      taskRepo.findOne.mockResolvedValue({
        id: "t1",
        name: "job",
        cronExpression: "0 1 * * *",
      });
      const mk = (
        status: string,
        duration: number | null,
        createdAt: Date,
      ) => ({ id: `e-${Math.random()}`, status, duration, createdAt });
      execRepo.find.mockResolvedValue([
        mk("success", 100, new Date("2026-09-01T03:10:00Z")),
        mk("success", 300, new Date("2026-09-02T03:20:00Z")),
        mk("failed", 900, new Date("2026-09-03T07:00:00Z")),
        mk("timeout", null, new Date("2026-09-04T07:30:00Z")),
        mk("running", null, new Date("2026-09-05T09:00:00Z")),
      ]);

      await service.suggestSchedule("t1");

      const stats = aiService.suggestSchedule.mock.calls[0][2];
      expect(stats.total).toBe(5);
      expect(stats.successes).toBe(2);
      expect(stats.failures).toBe(2); // failed + timeout
      expect(stats.avgDurationMs).toBe(Math.round((100 + 300 + 900) / 3));
      // p95 over sorted durations [100,300,900] → index floor(3*0.95)=2 → 900
      expect(stats.p95DurationMs).toBe(900);
      expect(stats.bestHoursUtc).toContain(3);
      expect(aiService.suggestSchedule.mock.calls[0][1]).toBe("0 1 * * *");
    });

    it("returns zeroed stats and a fallback cron when the task has no executions", async () => {
      taskRepo.findOne.mockResolvedValue({
        id: "t1",
        name: "empty-job",
        cronExpression: null,
      });
      execRepo.find.mockResolvedValue([]);

      await service.suggestSchedule("t1");

      const stats = aiService.suggestSchedule.mock.calls[0][2];
      expect(stats).toEqual({
        total: 0,
        successes: 0,
        failures: 0,
        avgDurationMs: 0,
        p95DurationMs: 0,
        bestHoursUtc: expect.any(Array),
      });
      expect(stats.bestHoursUtc).toHaveLength(3);
      // currentCron null → 透传 null
      expect(aiService.suggestSchedule.mock.calls[0][1]).toBeNull();
    });

    it("throws NotFoundException when the task does not exist", async () => {
      taskRepo.findOne.mockResolvedValue(null);
      await expect(service.suggestSchedule("ghost")).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe("getExecutionStats — success-rate branches", () => {
    // FIX-5.1: 全量口径的 GROUP BY status 计数替身（同主 describe）。
    const mockStatusCounts = (
      rows: Array<{ status: string; count: string }>,
    ) => {
      execRepo.createQueryBuilder = jest.fn(
        () =>
          ({
            select: jest.fn().mockReturnThis(),
            addSelect: jest.fn().mockReturnThis(),
            where: jest.fn().mockReturnThis(),
            // S8：统计口径 = 真实尝试，GROUP BY 链上带 `e.synthetic = false`
            // （合成行从未运行，不得计入执行次数/成功率分母）。
            andWhere: jest.fn().mockReturnThis(),
            groupBy: jest.fn().mockReturnThis(),
            getRawMany: jest.fn().mockResolvedValue(rows),
          }) as any,
      );
    };

    it("reports 0% success rate and avg duration when no recent run succeeded", async () => {
      execRepo.find.mockResolvedValue([
        { id: "e1", status: ExecutionStatus.FAILED, duration: 250 },
        { id: "e2", status: ExecutionStatus.TIMEOUT, duration: 750 },
      ]);
      execRepo.count.mockResolvedValue(4);
      mockStatusCounts([
        { status: "failed", count: "3" },
        { status: "timeout", count: "1" },
      ]);

      const stats = await service.getExecutionStats("t1");
      expect(stats.totalRuns).toBe(4);
      expect(stats.successRate).toBe(0);
      expect(stats.succeeded).toBe(0);
      // 失败口径 = FAILED + TIMEOUT
      expect(stats.failed).toBe(4);
      expect(stats.avgDuration).toBe(500); // round(250+750)/2
    });

    it("reports a partial success rate with one-decimal rounding", async () => {
      execRepo.find.mockResolvedValue([
        { id: "e1", status: ExecutionStatus.SUCCESS, duration: 100 },
        { id: "e2", status: ExecutionStatus.FAILED, duration: null },
        { id: "e3", status: ExecutionStatus.SUCCESS, duration: 300 },
      ]);
      execRepo.count.mockResolvedValue(3);
      mockStatusCounts([
        { status: "success", count: "2" },
        { status: "failed", count: "1" },
      ]);

      const stats = await service.getExecutionStats("t1");
      expect(stats.successRate).toBe(66.7); // round(2/3*1000)/10
      expect(stats.succeeded).toBe(2);
      expect(stats.failed).toBe(1);
      expect(stats.avgDuration).toBe(200);
    });

    it("reports 0% with zero avg when nothing ran", async () => {
      execRepo.find.mockResolvedValue([]);
      execRepo.count.mockResolvedValue(0);
      mockStatusCounts([]);

      const stats = await service.getExecutionStats("t1");
      expect(stats.totalRuns).toBe(0);
      expect(stats.successRate).toBe(0);
      expect(stats.avgDuration).toBe(0);
    });
  });

  describe("update — timeout policy normalization branches (CORE-04 runtime guard)", () => {
    it("maps timeoutSeconds → timeout and normalizes an explicit null timeoutAction", async () => {
      const existing = { id: "t1", name: "job", status: TaskStatus.PAUSED };
      taskRepo.findOne.mockResolvedValue(existing);

      await service.update("t1", {
        timeoutSeconds: 42,
        timeoutAction: null,
        timeoutWarnRatio: 120 as unknown as number, // 运行态防线：越界归 null
      } as any);

      // 本 describe 不在主 harness 作用域内，直接读列级写的记录
      const patch = (
        taskRepo as unknown as { updatePatches: Array<Record<string, any>> }
      ).updatePatches[0];
      expect(patch.timeout).toBe(42);
      expect(patch.timeoutSeconds).toBeUndefined();
      expect(patch.timeoutAction).toBeNull();
      expect(patch.timeoutWarnRatio).toBeNull();
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    it("keeps a valid timeoutAction untouched and clamps warn ratio inside 0-90", async () => {
      const existing = { id: "t1", name: "job", status: TaskStatus.PAUSED };
      taskRepo.findOne.mockResolvedValue(existing);

      await service.update("t1", {
        timeoutAction: "kill_retry",
        timeoutWarnRatio: 75,
      } as any);

      const patch = (
        taskRepo as unknown as { updatePatches: Array<Record<string, any>> }
      ).updatePatches[0];
      expect(patch.timeoutAction).toBe("kill_retry");
      expect(patch.timeoutWarnRatio).toBe(75);
    });
  });

  describe("SSE slot config getters (TASK-008 runtime parsing)", () => {
    it("accepts a string-form numeric config value for per-execution and global limits", async () => {
      const configGet = jest.fn((key: string) => {
        if (key === "sse.maxStreamsPerExecution") return "2";
        if (key === "sse.maxStreamsGlobal") return "3";
        return "";
      });
      // 重新装配仅改 config 的服务
      const module = await Test.createTestingModule({
        providers: [
          TaskService,
          { provide: getRepositoryToken(Task), useValue: makeRepo() },
          { provide: getRepositoryToken(TaskExecution), useValue: makeRepo() },
          {
            provide: getRepositoryToken(ExecutionLogLine),
            useValue: makeRepo(),
          },
          { provide: getRepositoryToken(TaskVersion), useValue: makeRepo() },
          { provide: getQueueToken("task-queue"), useValue: taskQueue },
          { provide: DataSource, useValue: dataSource },
          {
            provide: SchedulerService,
            useValue: {
              stop: jest.fn(),
              scheduleOne: jest.fn(),
              getStats: jest.fn(),
            },
          },
          { provide: AiService, useValue: aiService },
          { provide: AiAnalysisService, useValue: aiService },
          { provide: ConfigService, useValue: { get: configGet } },
          {
            provide: ExecutorService,
            useValue: { getSharedToken: jest.fn().mockResolvedValue("") },
          },
          { provide: DomainEventBus, useValue: { emit: jest.fn() } },
          {
            provide: SecretsCryptoService,
            useValue: new SecretsCryptoService({ get: () => "" } as any),
          },
          { provide: getRepositoryToken(ExecutionReport), useValue: {} },
        ],
      }).compile();
      const svc = module.get(TaskService);

      const r1 = svc.acquireSseSlot("exec-1");
      const r2 = svc.acquireSseSlot("exec-1");
      // "2" 解析成功 → 上限 2：第 3 个 per-execution 拒绝
      expect(() => svc.acquireSseSlot("exec-1")).toThrow(
        ServiceUnavailableException,
      );
      r1();
      r2();
      // 全局上限 3：占满 3 个不同 exec
      const g1 = svc.acquireSseSlot("a");
      const g2 = svc.acquireSseSlot("b");
      const g3 = svc.acquireSseSlot("c");
      expect(() => svc.acquireSseSlot("d")).toThrow(
        ServiceUnavailableException,
      );
      g1();
      g2();
      g3();
    });
  });

  describe("saveVersion / rollback — numbering and compensation branches", () => {
    it("saveVersion uses MAX+1 numbering and starts at v1 for a fresh task", async () => {
      taskRepo.findOne.mockResolvedValue({
        id: "t1",
        name: "job",
        description: "d",
      });
      const qb = versionRepo.createQueryBuilder();
      qb.getRawOne.mockResolvedValue({ maxNum: 0 });
      versionRepo.createQueryBuilder.mockReturnValue(qb);
      versionRepo.create.mockImplementation((d: any) => d);
      versionRepo.save.mockImplementation((v: any) => Promise.resolve(v));

      const version = await service.saveVersion("t1", "admin");
      expect(version.version).toBe("v1");
      expect(version.createdBy).toBe("admin");
    });

    it("saveVersion throws NotFoundException when the task is gone", async () => {
      taskRepo.findOne.mockResolvedValue(null);
      await expect(service.saveVersion("ghost")).rejects.toThrow(
        NotFoundException,
      );
    });

    it("rollback compensates the PENDING row when the queue is down", async () => {
      taskRepo.findOne.mockResolvedValue({
        id: "t1",
        name: "job",
        gitCommit: "old",
        status: TaskStatus.ACTIVE,
      });
      // rollback 的事务形态：manager.save(Task, task) → manager.create →
      // manager.save(create 结果) 返回执行行。
      dataSource.transaction.mockImplementation(async (fn: any) =>
        fn({
          // R63-A1: 任务行改列级条件写
          update: jest.fn().mockResolvedValue({ affected: 1 }),
          save: jest.fn(async (_t: unknown, e: unknown) =>
            (e as { id?: string })?.id
              ? e
              : { id: "rb-exec-1", status: "pending" },
          ),
          create: jest
            .fn()
            .mockReturnValue({ id: "rb-exec-1", status: "pending" }),
        }),
      );
      taskQueue.add.mockRejectedValue(new Error("queue down"));

      await expect(
        service.rollback("t1", { gitCommit: "abc123" }),
      ).rejects.toThrow("任务入队失败：queue down");

      // 补偿：PENDING 行被写为 FAILED。A1: 补偿走 transitionOneToTerminal
      // （createQueryBuilder 链），不再经 execRepo.update。断言条件 UPDATE 的
      // patch 携带 FAILED。
      const qb = (execRepo.createQueryBuilder as jest.Mock).mock.results[0]
        .value;
      const patch = qb.set.mock.calls[0][0];
      expect(patch.status).toBe(ExecutionStatus.FAILED);
    });
  });

  describe("analyzeExecution / getExecution — lookup branches", () => {
    // A2-B: analyzeExecution 现对 execution 所属 task 做属主校验（同 killExecution）
    const ADMIN_USER = { id: 1, role: UserRole.ADMIN };
    const givenOwnedExecution = (exec: Record<string, unknown>) => {
      exec.taskId = "t1";
      execRepo.findOne.mockResolvedValue(exec);
      taskRepo.findOne.mockResolvedValue({
        id: "t1",
        ownerUserId: 1,
        projectId: null,
      });
    };
    it("getExecution constrains by taskId when provided", async () => {
      execRepo.findOne.mockResolvedValue(null);
      await expect(service.getExecution("exec-1", "task-1")).rejects.toThrow(
        NotFoundException,
      );
      expect(execRepo.findOne).toHaveBeenCalledWith({
        where: { id: "exec-1", taskId: "task-1" },
      });
    });

    it("analyzeExecution feeds errorMessage+logs to the AI and persists the analysis", async () => {
      const exec = {
        id: "exec-1",
        taskName: "job",
        errorMessage: "boom",
        logs: "trace",
        aiAnalysis: null as string | null,
      };
      givenOwnedExecution(exec);
      aiService.analyzeFailure.mockResolvedValue("AI: fix it");
      // R46-A1: 单列条件写（不再整行 save）；替身只回填 aiAnalysis
      execRepo.update.mockImplementation(async (_c: any, patch: any) => {
        Object.assign(exec, patch);
        return { affected: 1 };
      });

      const result = await service.analyzeExecution("exec-1", ADMIN_USER);
      // FIX-6.2: 第三参为结构化上下文（failureReason/exitCode/runbook）——
      // exec 无 taskId → taskRow=null，三字段逐项退化为 null（旧行为兼容）。
      expect(aiService.analyzeFailure).toHaveBeenCalledWith(
        { name: "job", runtime: "unknown" },
        "boom\ntrace",
        { failureReason: null, exitCode: null, runbook: null },
      );
      expect(result.aiAnalysis).toBe("AI: fix it");
    });

    it("analyzeExecution falls back to a placeholder when no logs exist", async () => {
      const exec = { id: "exec-1", taskName: "job", aiAnalysis: null };
      givenOwnedExecution(exec);
      execRepo.save.mockImplementation((e: any) => Promise.resolve(e));

      await service.analyzeExecution("exec-1", ADMIN_USER);
      expect(aiService.analyzeFailure).toHaveBeenCalledWith(
        expect.anything(),
        "(no logs)",
        { failureReason: null, exitCode: null, runbook: null },
      );
    });
  });

  // ── 2026-10-25 后端审计修复轮（F-1/F-2/F-4/F-10）────────────────────────
  describe("F-4: create 响应脱敏（SEC-02 红线，写路径最后一个漏点）", () => {
    it("create 带 secrets → 响应叶子值全 ******，落库值保持真实", async () => {
      taskRepo.findOne.mockResolvedValue(null); // R6 预检：id 未占用
      taskRepo.save.mockImplementation((t: any) =>
        Promise.resolve({ id: "1", ...t }),
      );

      const result: any = await service.create({
        name: "with-secrets",
        triggerType: "api",
        secrets: { API_TOKEN: "sk-live-abc", DB_PASSWORD: "hunter2" },
      } as any);

      // 响应面：每个叶子都是掩码（与 findOne/update/pause/resume/updateGlue 同契约）
      expect(result.secrets).toEqual({
        API_TOKEN: "******",
        DB_PASSWORD: "******",
      });
      expect(JSON.stringify(result)).not.toContain("sk-live-abc");
      // 落库面：save 收到的仍是真实值（降级桩明文透传）
      const savedRow = taskRepo.save.mock.calls[0][0] as Record<
        string,
        unknown
      >;
      expect(savedRow["secrets"]).toEqual({
        API_TOKEN: "sk-live-abc",
        DB_PASSWORD: "hunter2",
      });
    });

    it("create 不带 secrets → 响应无 secrets 键（掩码函数透传 undefined）", async () => {
      taskRepo.findOne.mockResolvedValue(null);
      taskRepo.save.mockImplementation((t: any) =>
        Promise.resolve({ id: "2", ...t }),
      );

      const result: any = await service.create({
        name: "no-secrets",
        triggerType: "api",
      } as any);
      expect(result.secrets).toBeUndefined();
    });
  });

  describe("F-1: PATCH 请求体不可重写任务主键 id", () => {
    // makeRepo 的列级写落点（update describe 内的 taskWrites 同款，本 describe
    // 在外层作用域，故就地定义）。
    const taskWritePatches = (): Array<Record<string, any>> =>
      (taskRepo as unknown as { updatePatches: Array<Record<string, any>> })
        .updatePatches;

    it("PATCH body 带 id → 列级 patch 不含 id，响应与库内主键不变", async () => {
      const task = {
        id: "real-id",
        name: "old",
        status: TaskStatus.PAUSED,
        executorId: null,
        executeMode: "single",
      };
      taskRepo.findOne.mockResolvedValue(task);

      const result: any = await service.update("real-id", {
        id: "attacker-chosen-id",
        name: "new",
      } as any);

      // 列级写不含主键（UPDATE ... SET 里没有 id）
      expect(taskWritePatches()).toHaveLength(1);
      expect(taskWritePatches()[0]).not.toHaveProperty("id");
      expect(taskWritePatches()[0]).toMatchObject({ name: "new" });
      // 内存实体与响应的主键都未被改写
      expect(task.id).toBe("real-id");
      expect(result.id).toBe("real-id");
    });
  });

  describe("F-2: update 补环/自依赖检测（dependencies 整体替换语义）", () => {
    const UUID_A = "2509e892-cb1c-4746-9505-2dfe932ebf33";
    const UUID_B = "fe2b2e65-56aa-4fb1-8f11-34e1ff902335";
    const taskWritePatches = (): Array<Record<string, any>> =>
      (taskRepo as unknown as { updatePatches: Array<Record<string, any>> })
        .updatePatches;

    it("自依赖 PATCH（value=自身 id）→ 400 检测到循环依赖", async () => {
      taskRepo.findOne.mockResolvedValue({
        id: UUID_A,
        name: "A",
        status: TaskStatus.ACTIVE,
        executorId: null,
        executeMode: "single",
      });
      taskRepo.find.mockResolvedValue([{ id: UUID_A }]); // value 存在

      await expect(
        service.update(UUID_A, { dependencies: { self: UUID_A } } as any),
      ).rejects.toThrow("检测到循环依赖");
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    it("A↔B 双环 PATCH → 400（沿 DB 里的现存映射检出环）", async () => {
      // findByIdRaw → A；环检测沿 value 走 → B（B 仍依赖 A）
      taskRepo.findOne
        .mockResolvedValueOnce({
          id: UUID_A,
          name: "A",
          status: TaskStatus.ACTIVE,
          executorId: null,
          executeMode: "single",
        })
        .mockResolvedValueOnce({
          id: UUID_B,
          name: "B",
          dependencies: { a: UUID_A },
        });
      taskRepo.find.mockResolvedValue([{ id: UUID_B }]); // value 存在

      await expect(
        service.update(UUID_A, { dependencies: { b: UUID_B } } as any),
      ).rejects.toThrow("检测到循环依赖");
      expect(taskRepo.save).not.toHaveBeenCalled();
    });

    it("无环的正常 PATCH → 照常落库（dependencies 进列级 patch）", async () => {
      // 按查询条件分派：findByIdRaw / 回读 → A（含新映射）；环检测沿 value
      // 查 UUID_B → B 行（不依赖任何任务，无环）。
      taskRepo.findOne.mockImplementation(async (crit: any) => {
        if (crit?.where?.id === UUID_B) {
          return { id: UUID_B, name: "B", dependencies: {} };
        }
        return {
          id: UUID_A,
          name: "A",
          status: TaskStatus.ACTIVE,
          executorId: null,
          executeMode: "single",
          dependencies: { b: UUID_B },
        };
      });
      taskRepo.find.mockResolvedValue([{ id: UUID_B }]);

      const result: any = await service.update(UUID_A, {
        dependencies: { b: UUID_B },
      } as any);
      expect(taskWritePatches()[0].dependencies).toEqual({ b: UUID_B });
      expect(result.dependencies).toEqual({ b: UUID_B });
    });

    it("F-5 服务层兜底：非字符串 value（编程式调用方）→ 400 VALIDATION，不触 In([...]) 查询", async () => {
      taskRepo.findOne.mockResolvedValue({
        id: UUID_A,
        name: "A",
        status: TaskStatus.ACTIVE,
        executorId: null,
        executeMode: "single",
      });

      await expect(
        service.update(UUID_A, {
          dependencies: { bad: 123 } as unknown as Record<string, string>,
        } as any),
      ).rejects.toThrow(/依赖值必须是任务 id/);
      // 关键：非字符串值绝不进 uuid 列查询（否则 PG 42883 裸 500）
      expect(taskRepo.find).not.toHaveBeenCalled();
    });
  });

  describe("F-10: PAUSED 任务手动触发成功（语义钉死：暂停只停调度）", () => {
    it("trigger on a PAUSED task creates the execution and enqueues", async () => {
      const task = {
        id: "1",
        name: "paused-task",
        params: {},
        maxRetry: 1,
        retryDelay: 0,
        currentVersion: "v1",
        status: TaskStatus.PAUSED, // 关键：暂停态
      };
      const exec = { id: "exec-paused-1", status: ExecutionStatus.PENDING };
      taskRepo.findOne.mockResolvedValue(task);
      dataSource.transaction.mockImplementation((fn: any) =>
        fn({
          create: jest.fn().mockReturnValue(exec),
          save: jest.fn().mockResolvedValue(exec),
        }),
      );

      const result = await service.trigger("1", {});
      expect(result).toEqual(exec);
      expect(taskQueue.add).toHaveBeenCalledWith(
        "execute",
        { executionId: "exec-paused-1" },
        expect.anything(),
      );
    });
  });
});

// R-26（DEEP_REVIEW 0ef3bbe）: @Optional 关键依赖缺失时的静默降级可观测性。
// 生产装配下 DomainEventBus / AuditService 由 @Global 模块恒提供；仅单测/降级
// 装配可能缺失。构造器对缺失项各 warn 一次，使「终态事件不发」「依赖触发审计
// 不写」这两条静默降级路径在日志面可见——不改变任何业务行为。
describe("R-26: @Optional 关键依赖缺失可观测性（TaskService）", () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  const buildService = (opts: {
    eventBus: unknown;
    audit: unknown;
  }): TaskService =>
    new TaskService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      opts.eventBus as never, // eventBus（@Optional）
      {} as never, // secretsCrypto
      null as never, // tracing（@Optional）
      null as never, // reportRepo（@Optional）
      null as never, // projectRepo（@Optional，TASK-PROJ-01）
      null as never, // projectAccess（@Optional）
      opts.audit as never, // audit（@Optional）
    );

  const r26Messages = (): string[] =>
    warnSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((m) => m.includes("R-26"));

  it("eventBus/audit 缺失时各 warn 一次，且不抛", () => {
    expect(() => buildService({ eventBus: null, audit: null })).not.toThrow();
    const msgs = r26Messages();
    expect(msgs).toHaveLength(2);
    expect(msgs.some((m) => m.includes("DomainEventBus"))).toBe(true);
    expect(msgs.some((m) => m.includes("AuditService"))).toBe(true);
  });

  it("依赖齐备时不产生任何 R-26 warn", () => {
    buildService({ eventBus: { emit: jest.fn() }, audit: { log: jest.fn() } });
    expect(r26Messages()).toHaveLength(0);
  });
});
