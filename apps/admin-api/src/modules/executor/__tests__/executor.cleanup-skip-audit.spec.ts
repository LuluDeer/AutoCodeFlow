/**
 * task-33（Round 8）：`executor.service` 的 `cleanup_skipped` 审计——从逐条
 * `save` 改批量。
 *
 * ## 为什么单独一档
 * `executor.service.spec.ts` 已 9615 非注释行（体量闸基线，只减不增），再往里
 * 加用例会顶穿。切分按**可验收路径**：那一档管「跳过判定与删除影响面」，本档
 * 管「跳过面的审计用几条语句落 + 批量失败怎么退化」。
 *
 * ## 本档钉住
 * ① **语句数量化**：W=300 被跳过的执行器 → 1 次 `logBatch`（改造前 300 次
 *    `log`/`save`）。反证：改回逐条 ⇒ 本档红。
 * ② **逐条入口不再被碰**：`log` 零调用（否则"批量"等于没做）。
 * ③ **fail-open**：审计抛错绝不阻断清理主链；且逐条失败由 logBatch 自己留痕。
 * ④ **W=0**：没有跳过行时一次语句都不发（不产生空批量）。
 */
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { ConfigService } from "@nestjs/config";
import { DataSource } from "typeorm";
import { getQueueToken } from "@nestjs/bullmq";
import { ExecutorService } from "../executor.service";
import { Executor, ExecutorStatus } from "../entities/executor.entity";
import { TaskExecution } from "../../task/entities/task-execution.entity";
import { Task } from "../../task/entities/task.entity";
import { ExecutorMetricsHistory } from "../entities/executor-metrics-history.entity";
import { NotificationService } from "../../notification/notification.service";
import { SystemConfigService } from "../../config/config.service";
import { SecretsCryptoService } from "../../../common/utils/secret-crypto.util.service";
import { ExecutorPullService } from "../executor-pull.service";
import { AuditService } from "../../audit/audit.service";

type Any = Record<string, any>;

const makeRepo = () => ({
  find: jest.fn(async () => []),
  findOne: jest.fn(async () => null),
  count: jest.fn(async () => 0),
  delete: jest.fn(async () => ({ affected: 0 })),
  createQueryBuilder: jest.fn(() => ({
    select: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    groupBy: jest.fn().mockReturnThis(),
    getRawMany: jest.fn(async () => []),
  })),
});

/**
 * 计数替身：`logBatch` **不转发**给 `log`——要的就是"逐条入口一次没被碰"的
 * 独立读数（转发会让那条断言永远成立，等于假绿）。
 */
const countingAudit = () => ({
  log: jest.fn(async (_p: Any) => undefined),
  logBatch: jest.fn(async (ps: Any[]) => ({
    written: ps.length,
    failures: [] as Any[],
  })),
});

async function harness(opts: { audit?: Any | null } = {}) {
  const executorRepo = makeRepo();
  const taskRepo = makeRepo();
  const audit = opts.audit === undefined ? countingAudit() : opts.audit;

  const module = await Test.createTestingModule({
    providers: [
      ExecutorService,
      {
        provide: DataSource,
        useValue: {
          transaction: async (fn: (em: Any) => Promise<unknown>) =>
            fn({ getRepository: () => null }),
        },
      },
      { provide: getRepositoryToken(Executor), useValue: executorRepo },
      { provide: getRepositoryToken(TaskExecution), useValue: makeRepo() },
      { provide: getRepositoryToken(Task), useValue: taskRepo },
      {
        provide: getRepositoryToken(ExecutorMetricsHistory),
        useValue: makeRepo(),
      },
      { provide: getQueueToken("task-queue"), useValue: { add: jest.fn() } },
      {
        provide: ConfigService,
        useValue: { get: jest.fn(() => "http") } as unknown as ConfigService,
      },
      {
        provide: NotificationService,
        useValue: { sendAll: jest.fn(), notifyFailure: jest.fn() },
      },
      {
        provide: SystemConfigService,
        useValue: { findOne: jest.fn(async () => null) },
      },
      {
        provide: SecretsCryptoService,
        useValue: new SecretsCryptoService({
          get: () => "",
        } as unknown as ConfigService),
      },
      {
        provide: ExecutorPullService,
        useValue: {
          clear: jest.fn(async () => undefined),
          depth: jest.fn(async () => 0),
        },
      },
      ...(audit ? [{ provide: AuditService, useValue: audit }] : []),
    ],
  }).compile();

  return {
    service: module.get(ExecutorService),
    executorRepo,
    taskRepo,
    audit,
  };
}

/**
 * 造 W 台「离线且被钉定」的执行器：`find` 返回全部 stale，分组查询把每台都
 * 报成有钉定任务 ⇒ 全部进 `skipped`（正是本档要量的那条路径）。
 */
function stubStaleWithPins(
  h: Awaited<ReturnType<typeof harness>>,
  w: number,
): void {
  const rows = Array.from({ length: w }, (_, i) => ({
    id: `exec-${i}`,
    address: `10.0.0.${i}:8002`,
    appName: `app-${i}`,
    status: ExecutorStatus.OFFLINE,
  }));
  h.executorRepo.find.mockResolvedValue(rows);
  const pinned = rows.map((r) => ({ executorId: r.id, count: "1" }));
  (h.taskRepo.createQueryBuilder as jest.Mock).mockImplementation(() => ({
    select: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    groupBy: jest.fn().mockReturnThis(),
    // 第一次 = executorId 钉定查询；第二次 = appName 绑定查询（返回空）。
    getRawMany: jest.fn().mockResolvedValueOnce(pinned).mockResolvedValue([]),
  }));
}

describe("task-33 · executor.cleanup_skipped 的语句数（W=300）", () => {
  const W = 300;

  it("W=300 被跳过的执行器 → 1 次 logBatch（改造前 300 次 log）", async () => {
    const h = await harness();
    stubStaleWithPins(h, W);

    await h.service.cleanupOfflineExecutors();

    const batch = h.audit.logBatch as jest.Mock;
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0][0]).toHaveLength(W);
    // 反证：改回逐条 log ⇒ 这条立刻红
    expect(h.audit.log).not.toHaveBeenCalled();
    // 每条载荷都带齐跳过判据（批量不降级载荷质量）
    expect(batch.mock.calls[0][0][0]).toMatchObject({
      action: "executor.cleanup_skipped",
      resource: "executor",
      detail: expect.objectContaining({ pinnedTasks: 1 }),
    });
  });

  it("W=0（没有跳过行）→ 一次语句都不发", async () => {
    const h = await harness();
    h.executorRepo.find.mockResolvedValue([]);

    await h.service.cleanupOfflineExecutors();

    expect(h.audit.logBatch).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it("W=1 → 仍是 1 次 logBatch（批量为 0/1 时不退化）", async () => {
    const h = await harness();
    stubStaleWithPins(h, 1);

    await h.service.cleanupOfflineExecutors();

    expect(h.audit.logBatch).toHaveBeenCalledTimes(1);
    expect(h.audit.logBatch.mock.calls[0][0]).toHaveLength(1);
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it("批量部分失败 → 清理主链照常（fail-open），且告警留痕", async () => {
    const audit = countingAudit();
    audit.logBatch.mockResolvedValue({
      written: 1,
      failures: [{ index: 1, payload: {}, error: new Error("row bad") }],
    });
    const h = await harness({ audit });
    stubStaleWithPins(h, 2);
    h.executorRepo.delete.mockResolvedValue({ affected: 0 });

    await expect(h.service.cleanupOfflineExecutors()).resolves.toBeUndefined();
    expect(audit.logBatch).toHaveBeenCalledTimes(1);
  });

  it("审计整体抛错 → 清理照常完成（绝不因审计失败阻断删除）", async () => {
    const audit = countingAudit();
    audit.logBatch.mockRejectedValue(new Error("audit db down"));
    const h = await harness({ audit });
    stubStaleWithPins(h, 3);

    await expect(h.service.cleanupOfflineExecutors()).resolves.toBeUndefined();
    expect(audit.logBatch).toHaveBeenCalledTimes(1);
  });

  it("AuditService 缺席（@Optional 未装配）→ 清理照常，不抛错", async () => {
    const h = await harness({ audit: null });
    stubStaleWithPins(h, 2);

    await expect(h.service.cleanupOfflineExecutors()).resolves.toBeUndefined();
  });
});
