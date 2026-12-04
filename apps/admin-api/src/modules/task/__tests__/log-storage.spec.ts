/**
 * C3（`docs/archive/audits/2026-12-01-optimization/api-perf.md`）：**全量日志背填的写放大**。
 *
 * ## 被钉住的事实
 *
 * 改前：`backfillFullLogsFromExecutor` 逐页 `storeLogLines(..., {append})`，
 * S3 模式下每页都是「GET 同一对象 → 内存拼接 → gzip → PUT 同一 key」
 * ⇒ 100 页 = 100 次 PUT、100 次 GET，累计写入量 ∝ P²/2（≈100× 放大）。
 *
 * 改后（过渡解，报告方案 2）：一次背填的累计内容留在**进程内累积器**里
 * （受 `MAX_LOG_BYTES` 帽约束），最后一页之后**一次 PUT** 全量对象。
 * 对象布局/键语义**不变**（仍是 `execution-logs/<id>.log.gz` 单对象）⇒
 * 读侧（`execution-log-read.collaborator.ts` 的 S3 分支）与保留期清理
 * （`s3-log-object-retention.service.ts`）零改动即可继续工作，旧对象照读。
 *
 * ## 本 spec 的四个判据（对应任务书 a/b/c/d）
 *
 * | 用例 | 判据 |
 * |---|---|
 * | a | 10 页背填 ⇒ `putObject` **1** 次（改前 10 次），且中途**零**读回 |
 * | b | 读回（`getExecutionLogs`）与逐页拼接**逐字节一致** |
 * | c | 保留期清理删掉该 execution 的**全部**对象（当前布局 = 1 个分片） |
 * | d | 旧单对象数据仍可读；再次背填原地覆盖同一 key（布局未变） |
 *
 * 环境：`minio` 的 `Client` 被替身化（hermetic，无真实 MinIO）；axios 与 SSR
 * 守卫同样替身化，`S3LogStorage` 走**真实实现**（真 gzip/put/getStream），
 * 只把网络出口换成内存 map。
 */
import { Readable } from "node:stream";
import { gzipSync, gunzipSync } from "node:zlib";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { getQueueToken } from "@nestjs/bullmq";
import { ConfigService } from "@nestjs/config";

import { TaskService } from "../task.service";
import { Task } from "../entities/task.entity";
import {
  TaskExecution,
  ExecutionStatus,
} from "../entities/task-execution.entity";
import { ExecutionLogLine } from "../entities/execution-log-line.entity";
import { TaskVersion } from "../entities/task-version.entity";
import { SchedulerService } from "../../scheduler/scheduler.service";
import { AiService } from "../../ai/ai.service";
import { AiAnalysisService } from "../../ai/ai-analysis.service";
import { ExecutorService } from "../../executor/executor.service";
import { NotificationService } from "../../notification/notification.service";
import { AuditService } from "../../audit/audit.service";
import { SecretsCryptoService } from "../../../common/utils/secret-crypto.util.service";
import { S3LogObjectRetentionService } from "../log-retention/s3-log-object-retention.service";

/** 内存对象存储：key → gzip 字节（模拟 RustFS/MinIO 的桶） */
const objects = new Map<string, Buffer>();

const minioClient = {
  bucketExists: jest.fn(),
  makeBucket: jest.fn(),
  putObject: jest.fn(),
  getObject: jest.fn(),
  removeObject: jest.fn(),
};

jest.mock("minio", () => ({ Client: jest.fn(() => minioClient) }));

// 背填的出站 HTTP：替身化，避免真网络
jest.mock("axios");

// SEC-SSRF-01：回填先过 `assertAndPinExecutorUrl`（真实现会做 DNS）⇒ stub
jest.mock("../../../common/utils/safe-http.util", () => ({
  ...jest.requireActual("../../../common/utils/safe-http.util"),
  assertSafeExecutorUrl: jest
    .fn()
    .mockResolvedValue(new URL("http://fixture:3001/")),
  assertAndPinExecutorUrl: jest
    .fn()
    .mockImplementation(async (raw: string) => ({
      url: new URL(raw),
      pinnedIp: "93.184.216.34",
      pinned: false,
    })),
}));

const makeRepo = () => ({
  create: jest.fn((d) => d),
  save: jest.fn((e) => Promise.resolve(e)),
  findOne: jest.fn(),
  findAndCount: jest.fn().mockResolvedValue([[], 0]),
  find: jest.fn().mockResolvedValue([]),
  count: jest.fn().mockResolvedValue(0),
  delete: jest.fn().mockResolvedValue({ affected: 1 }),
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  createQueryBuilder: jest.fn(),
});

describe("C3 · 全量日志背填的写放大（O(P²) → 单次 PUT）", () => {
  let service: TaskService;
  let execRepo: ReturnType<typeof makeRepo>;
  let logLineRepo: ReturnType<typeof makeRepo>;
  let configGet: jest.Mock;

  const PAGES = 10;
  const PER_PAGE = 2000;
  const allLines = Array.from(
    { length: PAGES * PER_PAGE },
    (_, i) => `line-${i}`,
  );
  const allContent = allLines.join("\n");

  /** 把 axios 换成分页回放：`fromLine` 是**行号**，`limit` 是页大小 */
  const stubExecutorPages = async (): Promise<jest.Mock> => {
    const axios = (await import("axios")).default as unknown as {
      get: jest.Mock;
    };
    axios.get.mockImplementation(
      async (
        _url: string,
        cfg: { params: { fromLine: number; limit: number } },
      ) => {
        const { fromLine, limit } = cfg.params;
        return {
          data: {
            lines: allLines.slice(fromLine, fromLine + limit),
            totalLines: allLines.length,
          },
        };
      },
    );
    return axios.get;
  };

  const backfill = (executionId: string): Promise<boolean> =>
    (
      service as unknown as {
        backfillFullLogsFromExecutor: (
          execution: { id: string },
          executorAddress: string,
        ) => Promise<boolean>;
      }
    ).backfillFullLogsFromExecutor({ id: executionId }, "exec-1:8002");

  beforeEach(async () => {
    jest.clearAllMocks();
    objects.clear();
    minioClient.bucketExists.mockResolvedValue(true);
    minioClient.makeBucket.mockResolvedValue(undefined);
    minioClient.putObject.mockImplementation(
      async (bucket: string, key: string, body: Buffer) => {
        expect(bucket).toBe("test-bucket");
        objects.set(key, Buffer.from(body));
      },
    );
    minioClient.getObject.mockImplementation(async (_bucket, key: string) => {
      const body = objects.get(key);
      if (!body) throw new Error(`NoSuchKey: ${key}`);
      return Readable.from([body]);
    });
    minioClient.removeObject.mockImplementation(
      async (_bucket, key: string) => {
        objects.delete(key);
      },
    );

    execRepo = makeRepo();
    logLineRepo = makeRepo();
    configGet = jest.fn((key: string) => {
      const map: Record<string, unknown> = {
        "logStorage.driver": "s3",
        "logStorage.bucket": "test-bucket",
        "logStorage.endpoint": "minio:9000",
        "logStorage.accessKey": "AK",
        "logStorage.secretKey": "SK",
        "logStorage.useSSL": false,
        "logStorage.region": "",
      };
      return map[key];
    });

    const module = await Test.createTestingModule({
      providers: [
        TaskService,
        { provide: getRepositoryToken(Task), useValue: makeRepo() },
        { provide: getRepositoryToken(TaskExecution), useValue: execRepo },
        {
          provide: getRepositoryToken(ExecutionLogLine),
          useValue: logLineRepo,
        },
        { provide: getRepositoryToken(TaskVersion), useValue: makeRepo() },
        {
          provide: getQueueToken("task-queue"),
          useValue: { add: jest.fn().mockResolvedValue({}) },
        },
        {
          provide: DataSource,
          useValue: {
            transaction: jest.fn(async (fn: (m: unknown) => Promise<void>) =>
              fn({
                delete: jest.fn(async (_t: unknown, criteria: unknown) =>
                  logLineRepo.delete(criteria as never),
                ),
                save: jest.fn(async (_t: unknown, rows: unknown) =>
                  logLineRepo.save(rows as never),
                ),
              }),
            ),
            createQueryBuilder: jest.fn(() => ({
              update: jest.fn().mockReturnThis(),
              set: jest.fn().mockReturnThis(),
              where: jest.fn().mockReturnThis(),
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
        { provide: ConfigService, useValue: { get: configGet } },
        {
          provide: ExecutorService,
          useValue: {
            getExecutorUrl: jest.fn((_a, p) => `http://ex/${p}`),
            getSharedToken: jest.fn().mockResolvedValue(""),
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
        {
          provide: SecretsCryptoService,
          useValue: new SecretsCryptoService({ get: () => "" } as never),
        },
      ],
    }).compile();

    service = module.get(TaskService);
  });

  it("a) 10 页背填 ⇒ putObject 只 1 次（改前 10 次），且不再逐页读回对象", async () => {
    await stubExecutorPages();

    const ok = await backfill("e-backfill");

    expect(ok).toBe(true);
    // 判据 a：一次背填 = 一次对象写入（改前每页一次 = PAGES 次）
    expect(minioClient.putObject).toHaveBeenCalledTimes(1);
    // O(P²) 的**读面**也一并消失：改前每页 append 都要 GET 同一对象
    expect(minioClient.getObject).not.toHaveBeenCalled();

    const [bucket, key, body] = minioClient.putObject.mock.calls[0] as [
      string,
      string,
      Buffer,
    ];
    expect(bucket).toBe("test-bucket");
    // 布局/键语义未变（读侧与保留期清理零改动的前提）
    expect(key).toBe("execution-logs/e-backfill.log.gz");
    expect(gunzipSync(body).toString("utf-8")).toBe(allContent);

    // S3 成功路径：指针指向对象，DB 行不参与
    expect(execRepo.update).toHaveBeenCalledTimes(1);
    expect(execRepo.update).toHaveBeenCalledWith("e-backfill", {
      logStorage: "s3",
      logObjectKey: "execution-logs/e-backfill.log.gz",
    });
    // replace 语义仍在（背填是权威全量，陈旧 DB 行被清掉）
    expect(logLineRepo.delete).toHaveBeenCalledWith({
      executionId: "e-backfill",
    });
    expect(logLineRepo.save).not.toHaveBeenCalled();
  });

  it("b) 读回内容与逐页拼接逐字节一致（分页元数据不变）", async () => {
    await stubExecutorPages();
    await backfill("e-readback");

    execRepo.findOne.mockResolvedValue({
      id: "e-readback",
      status: ExecutionStatus.SUCCESS,
      logStorage: "s3",
      logObjectKey: "execution-logs/e-readback.log.gz",
      startTime: new Date("2026-12-01T00:00:00Z"),
      endTime: new Date("2026-12-01T00:10:00Z"),
      createdAt: new Date("2026-12-01T00:00:00Z"),
    });

    const page = await service.getExecutionLogs("e-readback", 0, 5);
    // 与「逐页拼接」的期望值逐字节一致
    expect(page.lines).toEqual(allLines.slice(0, 5));
    expect(page.lineNumbers).toEqual([0, 1, 2, 3, 4]);
    expect(page.totalLines).toBe(allLines.length);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toBe(5);

    // 末页（跨越第 9/10 页边界）同样连续
    const tail = await service.getExecutionLogs(
      "e-readback",
      allLines.length - 3,
      10,
    );
    expect(tail.lines).toEqual(allLines.slice(-3));
    expect(tail.hasMore).toBe(false);
  });

  it("c) 保留期清理删到该 execution 的全部对象（当前布局 = 1 个分片）", async () => {
    await stubExecutorPages();
    await backfill("e-retain");
    expect(objects.size).toBe(1);

    const retentionRepo = {
      createQueryBuilder: jest.fn(() => {
        const qb = {
          select: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          orderBy: jest.fn().mockReturnThis(),
          take: jest.fn().mockReturnThis(),
          getMany: jest.fn(async () => [
            {
              id: "e-retain",
              logObjectKey: "execution-logs/e-retain.log.gz",
            },
          ]),
        };
        return qb;
      }),
      update: jest.fn(async () => ({ affected: 1 })),
    };
    const retention = new S3LogObjectRetentionService(
      retentionRepo as unknown as import("typeorm").Repository<TaskExecution>,
      { get: configGet } as unknown as ConfigService,
    );

    const removed = await retention.cleanupExpiredObjects(
      new Date("2026-12-02T03:35:00Z"),
    );

    expect(removed).toBe(1);
    // 全部分片（= 该 execution 的全部对象）都被删：桶里一个字节都不剩
    expect(minioClient.removeObject).toHaveBeenCalledWith(
      "test-bucket",
      "execution-logs/e-retain.log.gz",
    );
    expect(objects.size).toBe(0);
    // 指针带守卫清空（防并发误清）
    expect(retentionRepo.update).toHaveBeenCalledWith(
      { id: "e-retain", logObjectKey: "execution-logs/e-retain.log.gz" },
      { logObjectKey: null },
    );
  });

  it("d) 旧单对象数据仍可读；再次背填原地覆盖同一 key（布局未变）", async () => {
    // 旧对象 = 改前实现写出的形态：单 key、gzip、明文按 \n 分行
    const legacyKey = "execution-logs/e-legacy.log.gz";
    objects.set(
      legacyKey,
      gzipSync(Buffer.from("legacy-0\nlegacy-1\nlegacy-2", "utf-8")),
    );
    execRepo.findOne.mockResolvedValue({
      id: "e-legacy",
      status: ExecutionStatus.SUCCESS,
      logStorage: "s3",
      logObjectKey: legacyKey,
      startTime: new Date("2026-11-30T00:00:00Z"),
      endTime: new Date("2026-11-30T00:10:00Z"),
      createdAt: new Date("2026-11-30T00:00:00Z"),
    });

    // 旧对象照读（读侧未改）
    const legacyPage = await service.getExecutionLogs("e-legacy", 0, 10);
    expect(legacyPage.lines).toEqual(["legacy-0", "legacy-1", "legacy-2"]);

    // 同一 execution 再背填：仍是同一个 key（旧对象被原地覆盖，不产生新布局）
    const axios = (await import("axios")).default as unknown as {
      get: jest.Mock;
    };
    axios.get.mockResolvedValue({
      data: { lines: ["new-0", "new-1"], totalLines: 2 },
    });
    const ok = await backfill("e-legacy");

    expect(ok).toBe(true);
    expect(minioClient.putObject).toHaveBeenCalledTimes(1);
    const [bucket, key, body] = minioClient.putObject.mock.calls[0] as [
      string,
      string,
      Buffer,
    ];
    expect(bucket).toBe("test-bucket");
    expect(key).toBe(legacyKey);
    expect(gunzipSync(body).toString("utf-8")).toBe("new-0\nnew-1");
    expect(objects.size).toBe(1);
  });
});
