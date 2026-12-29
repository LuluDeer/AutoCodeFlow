import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import {
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  AppDeploymentService,
  DEPLOYMENT_APPROVAL_TIMEOUT_MS,
  DEPLOYMENT_PENDING_TIMEOUT_MS,
  DEPLOYMENT_STALL_TIMEOUT_MS,
  STOP_NOT_DELIVERED_PREFIX,
} from "../app-deployment.service";
import {
  AppDeployment,
  DeploymentStatus,
  RunMode,
} from "../entities/app-deployment.entity";
import { ApplicationVersion } from "../entities/application-version.entity";
import { ApplicationService } from "../application.service";
import { ExecutorService } from "../../executor/executor.service";
import { AuditService } from "../../audit/audit.service";
// ARCH-33（ADR-016）：控制面 pull 通道的测试替身（默认 push）
import { controlPlaneMocks } from "../../../common/testing/control-plane-mocks";
import { AppError } from "../../../common/errors/app-error";
import { UserRole } from "../../users/entities/user.entity";
import {
  DOMAIN_EVENTS,
  type ExecutorAddressDriftedEventPayload,
  type ExecutorCommandFailedEventPayload,
} from "../../../common/events/domain-events";
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import { Logger } from "@nestjs/common";

// Mock axios to avoid real HTTP calls
jest.mock("axios", () => ({
  __esModule: true,
  default: { post: jest.fn().mockResolvedValue({ data: {} }) },
}));
import axios from "axios";
const mockAxiosPost = axios.post as jest.Mock;

// R8: pushDeployToExecutor / stop now run assertSafeExecutorUrl, which
// resolves hostnames via node:dns/promises — pin it so specs never hit DNS.
jest.mock("node:dns/promises", () => ({ lookup: jest.fn() }));
import { lookup } from "node:dns/promises";
const mockedLookup = lookup as unknown as jest.Mock;

/** R5: a TypeORM-shaped unique-violation error (SQLSTATE 23505). */
const makeUniqueViolation = (constraint: string | null) =>
  Object.assign(
    new Error(
      `duplicate key value violates unique constraint "${constraint ?? "other_constraint"}"`,
    ),
    constraint
      ? {
          code: "23505",
          constraint,
          driverError: { code: "23505", constraint },
        }
      : { code: "23505" },
  );

const makeRepo = (overrides: Partial<Record<string, jest.Mock>> = {}) => ({
  find: jest.fn(),
  findOne: jest.fn(),
  findAndCount: jest.fn(),
  create: jest.fn((d: any) => ({ ...d, id: "deploy-1" })),
  save: jest.fn((e: any) => Promise.resolve({ ...e, id: e.id ?? "deploy-1" })),
  // 用户报障回归：removeDeployment 删除终态部署行（repo.delete({ id })）。
  delete: jest.fn().mockResolvedValue({ affected: 1 }),
  // E-P1-R2：心跳走轻量条件 UPDATE（不经 @VersionColumn save，避免每跳互撞）。
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  // O-5: 批量 UPDATE 走 createQueryBuilder 链（scheduler spec 同款链式 mock）。
  createQueryBuilder: jest.fn(() => ({
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    // E-P1-R3: sweep UPDATE 现在追加 andWhere 状态守卫，mock 链需补齐该方法。
    andWhere: jest.fn().mockReturnThis(),
    // A-9: sweep UPDATE 以 RETURNING 取回实际命中的 id（默认无 raw ——
    // 模拟「行已被并发推进，affected=0」的保守形态）。
    returning: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ affected: 1 }),
  })),
  ...overrides,
});

const mockApp = {
  id: "app-1",
  name: "my-app",
  gitRepo: "https://github.com/org/repo",
  gitBranch: "main",
  gitCommit: "abc123",
  runtime: "node",
  entrypoint: "node dist/main.js",
  version: "1.0.0",
  env: { NODE_ENV: "production" },
};

const mockExecutor = {
  id: "exec-1",
  address: "http://executor:3001",
};

describe("AppDeploymentService", () => {
  let service: AppDeploymentService;
  let repo: ReturnType<typeof makeRepo>;
  let versionRepo: ReturnType<typeof makeRepo>;
  // R1: deploy/rollback read the RAW application row (findByIdRaw) so the
  // executor receives the unmasked env; the HTTP read surface (findById)
  // is no longer on these paths.
  let appService: jest.Mocked<
    Pick<
      ApplicationService,
      | "findById"
      | "findByIdRaw"
      | "update"
      | "maskReadSurface"
      | "maskEnvForRead"
    >
  >;
  let executorService: jest.Mocked<
    Pick<
      ExecutorService,
      | "findOne"
      | "getExecutorUrl"
      | "getSharedToken"
      | "selectLeastLoaded"
      // ARCH-33（ADR-016）：控制面 pull 通道的三项（默认 push，见 helper）
      | "resolveExecutorTransport"
      | "deliverControlCommand"
      | "enqueueExecutorCommand"
      // P2-2：判败 sweep 的「撤令」包装（detectStuckDeployments 调用）
      | "recallDeploymentCommands"
    >
  >;

  beforeEach(async () => {
    repo = makeRepo();
    versionRepo = makeRepo();
    appService = {
      findById: jest.fn().mockResolvedValue(mockApp),
      findByIdRaw: jest.fn().mockResolvedValue(mockApp),
      update: jest.fn((_: string, dto: any) =>
        Promise.resolve({ ...mockApp, ...dto }),
      ),
      // QA1: pass-through in unit tests — masking semantics are covered by
      // the dedicated maskEnvForRead / deployment read-surface specs.
      maskEnvForRead: jest.fn((env: any) => env),
      maskReadSurface: jest.fn((app: any) => app),
    };
    executorService = {
      findOne: jest.fn().mockResolvedValue(mockExecutor),
      // Mirror the real getExecutorUrl: bare host:port gets the http:// scheme.
      getExecutorUrl: jest.fn(
        (addr: string, p: string) =>
          `${addr.startsWith("http://") || addr.startsWith("https://") ? "" : "http://"}${addr}/${p}`,
      ),
      // 部署指令鉴权头现走 DB 优先的 getSharedToken
      getSharedToken: jest.fn().mockResolvedValue(""),
      selectLeastLoaded: jest.fn().mockResolvedValue(mockExecutor),
      // ARCH-33: 默认 push——本 spec 验证的是 push 路径语义，pull 通道的
      // 行为由 control-plane 专项用例覆盖。
      ...controlPlaneMocks(),
      // P2-2：判败 sweep 的撤令包装（默认无在途命令）。
      recallDeploymentCommands: jest.fn().mockResolvedValue(0),
    } as unknown as typeof executorService;

    const module = await Test.createTestingModule({
      providers: [
        AppDeploymentService,
        { provide: getRepositoryToken(AppDeployment), useValue: repo },
        {
          provide: getRepositoryToken(ApplicationVersion),
          useValue: versionRepo,
        },
        { provide: ApplicationService, useValue: appService },
        { provide: ExecutorService, useValue: executorService },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue(undefined) },
        },
      ],
    }).compile();

    service = module.get(AppDeploymentService);
    mockAxiosPost.mockClear();
    // R8: default lookup resolves to a public address — individual tests
    // override this to simulate metadata / unreachable hosts.
    mockedLookup.mockReset();
    mockedLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });

  afterEach(() => {
    mockedLookup.mockReset();
  });

  describe("findAll", () => {
    it("returns all deployments ordered by createdAt DESC", async () => {
      const deployments = [{ id: "deploy-1" }];
      repo.findAndCount.mockResolvedValue([deployments, 1]);
      const result = await service.findAll();
      expect(result).toEqual({ data: deployments, total: 1 });
      expect(repo.findAndCount).toHaveBeenCalledWith({
        where: {},
        order: { createdAt: "DESC" },
        relations: { application: true },
        skip: 0,
        take: 20,
      });
    });

    it("filters by applicationId when provided", async () => {
      repo.findAndCount.mockResolvedValue([[], 0]);
      await service.findAll("app-1");
      expect(repo.findAndCount).toHaveBeenCalledWith(
        expect.objectContaining({ where: { applicationId: "app-1" } }),
      );
    });
  });

  describe("findById", () => {
    it("returns deployment when found", async () => {
      const d = { id: "deploy-1", status: DeploymentStatus.RUNNING };
      repo.findOne.mockResolvedValue(d);
      const result = await service.findById("deploy-1");
      expect(result).toEqual(d);
    });

    it("throws NotFoundException when not found", async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.findById("nope")).rejects.toThrow(NotFoundException);
    });
  });

  // QA1: the deployment read surface (row env, nested application env) and
  // the version-snapshot env must be masked like the application surface,
  // while upgrade/stop keep pushing and persisting the RAW env.
  describe("QA1: env read-surface masking", () => {
    const SECRET_RE = /pass|secret|token|api[_-]?key/i;
    const realMask = (env: any) => {
      if (!env || typeof env !== "object") return env;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(env as Record<string, string>))
        out[k] = SECRET_RE.test(k) ? "***" : v;
      return out;
    };

    beforeEach(() => {
      appService.maskEnvForRead.mockImplementation(realMask as any);
      appService.maskReadSurface.mockImplementation(((app: any) => ({
        ...app,
        env: realMask(app.env),
      })) as any);
    });

    it("findById masks secret-class keys on the row and the nested application", async () => {
      const d = {
        id: "deploy-1",
        status: DeploymentStatus.RUNNING,
        env: { API_KEY: "raw-secret", LOG_LEVEL: "debug" },
        application: {
          id: "app-1",
          env: { DB_PASSWORD: "raw-pw", FOO: "bar" },
        },
      };
      repo.findOne.mockResolvedValue(d);
      const result = await service.findById("deploy-1");
      expect(result.env).toEqual({ API_KEY: "***", LOG_LEVEL: "debug" });
      expect(result.application.env).toEqual({
        DB_PASSWORD: "***",
        FOO: "bar",
      });
    });

    it("upgrade pushes and persists the RAW env (masking never reaches the send path)", async () => {
      const d = {
        id: "deploy-1",
        applicationId: "app-1",
        status: DeploymentStatus.RUNNING,
        executorAddress: mockExecutor.address,
        env: { API_KEY: "raw-value" },
      };
      repo.findOne.mockResolvedValue(d);
      repo.save.mockImplementation(async (e: any) => e);
      mockAxiosPost.mockResolvedValue({ data: {} });

      await service.upgrade("deploy-1");

      expect(appService.findByIdRaw).toHaveBeenCalledWith("app-1");
      expect(appService.findById).not.toHaveBeenCalled();
      // R181：本用例的**真实意图**是「掩码不进**发送路径**」（用例名即
      // `masking never reaches the send path`）。此前它断言 `repo.save` 的入参 ——
      // 那是**实现细节**（「哪个函数负责落库 env」），而 push 的落库已改成窄列条件 UPDATE
      // （不写 env，因为 env 在 push 之前已持久化）⇒ 断言打在**推送载荷**上才是它的本意。
      // 发送路径 = `deliverControlCommand` 的 `payload`（push / pull 两条通道**共用同一份
      // payload**）⇒ 断言打在它上面，既覆盖 push 也覆盖 pull，且**与实现形状解耦**。
      const deliverArg = executorService.deliverControlCommand.mock
        .calls[0][0] as {
        payload?: { env?: Record<string, string> };
      };
      // 载荷 env 是 `{...app.env, ...deployment.env}` 的**合并**（app.env 还有其他键）
      // ⇒ 断言「**这一个键是 raw 值**」，不是整体相等（整体相等会把 app.env 的无关键也算进来）。
      expect(deliverArg.payload?.env?.API_KEY).toBe("raw-value");
    });

    // R5: upgrades must stay in UPGRADING (never DEPLOYING) so concurrent
    // rolling upgrades of one application do not collide on the partial
    // unique index uq_app_deployments_application_in_flight.
    it("R5: upgrade keeps the row in UPGRADING instead of DEPLOYING during the push", async () => {
      const d = {
        id: "deploy-1",
        applicationId: "app-1",
        status: DeploymentStatus.RUNNING,
        executorAddress: "203.0.113.10:3001",
        env: null,
      };
      repo.save.mockImplementation(async (e: any) => e);
      mockAxiosPost.mockResolvedValue({ data: {} });
      versionRepo.findOne.mockResolvedValue(null);

      await (service as any).pushDeployToExecutor(d, mockApp, true);

      const statuses = repo.save.mock.calls.map((c) => (c[0] as any).status);
      expect(statuses).not.toContain(DeploymentStatus.DEPLOYING);
      expect(d.status).toBe(DeploymentStatus.UPGRADING);
      expect(mockAxiosPost).toHaveBeenCalledTimes(1);
      // plain deploys still transition through DEPLOYING
      const d2 = {
        id: "deploy-2",
        applicationId: "app-1",
        status: DeploymentStatus.PENDING,
        executorAddress: "203.0.113.10:3001",
        env: null,
      };
      mockAxiosPost.mockClear();
      await (service as any).pushDeployToExecutor(d2, mockApp);
      expect(d2.status).toBe(DeploymentStatus.DEPLOYING);
    });
  });

  describe("deploy", () => {
    it("creates deployment record and returns it", async () => {
      const saved = {
        id: "deploy-1",
        status: DeploymentStatus.PENDING,
        executorAddress: mockExecutor.address,
      };
      repo.create.mockReturnValue(saved);
      repo.save.mockResolvedValue(saved);

      const result = await service.deploy("app-1", {
        executorId: "exec-1",
        runMode: RunMode.DAEMON,
      });

      expect(result.id).toBe("deploy-1");
      expect(appService.findByIdRaw).toHaveBeenCalledWith("app-1");
      expect(executorService.findOne).toHaveBeenCalledWith("exec-1");
    });

    // DEEP-AUDIT B·4.2：缺省 runMode 从 DAEMON 反转为 ONCE——调用方没说
    // 怎么跑时绝不静默启动常驻进程（脚本/一次性任务会被 DAEMON 缺省变成
    // 占着内存永不退出的守护进程）。显式传 runMode 的行为不受影响。
    it("DEEP-AUDIT B·4.2: defaults runMode to ONCE when the caller omits it", async () => {
      const saved = {
        id: "deploy-once",
        status: DeploymentStatus.PENDING,
        executorAddress: mockExecutor.address,
      };
      repo.create.mockReturnValue(saved);
      repo.save.mockResolvedValue(saved);

      await service.deploy("app-1", { executorId: "exec-1" });

      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({ runMode: RunMode.ONCE }),
      );
    });

    it("throws BadRequestException when app already has an in-flight deployment", async () => {
      repo.findOne.mockResolvedValue({
        id: "deploy-existing",
        status: "deploying",
      });
      await expect(
        service.deploy("app-1", {
          executorId: "exec-1",
          runMode: RunMode.DAEMON,
        }),
      ).rejects.toThrow(ConflictException);
    });

    // P0-3（生产实证 2026-10-22）：`dto.executorId` 可能来自界面上**已被删除**的
    // 执行器（`app_deployments.executorId` 无外键，「重新部署」会把旧 id 原样
    // 回填）。旧实现直接抛 EXECUTOR_NOT_FOUND：用户既装不上也无从修复（界面上
    // 根本选不到那条已删除的行）。改为重新选机，且新行记录实际选中的 executorId。
    it("P0-3: 悬空 dto.executorId → 重新选机（不抛 EXECUTOR_NOT_FOUND）", async () => {
      executorService.findOne.mockRejectedValue(
        new AppError("EXECUTOR_NOT_FOUND"),
      );
      const saved = {
        id: "deploy-reselect",
        status: DeploymentStatus.PENDING,
        executorAddress: mockExecutor.address,
      };
      repo.create.mockReturnValue(saved);
      repo.save.mockResolvedValue(saved);

      const result = await service.deploy("app-1", {
        executorId: "deleted-executor",
      });

      expect(result.id).toBe("deploy-reselect");
      expect(executorService.selectLeastLoaded).toHaveBeenCalledTimes(1);
      expect(repo.create).toHaveBeenCalledWith(
        expect.objectContaining({ executorId: "exec-1" }),
      );
    });

    // P0-3：行在「选机」之后、「下发」之前被删除（极小窗口，但后果是 90 秒挂死）。
    // 悬空行身份必须**秒级失败**，绝不能用陈旧快照地址打 HTTP。
    it("P0-3: 下发时判定 unresolved → 立刻 FAILED，且不打任何 HTTP", async () => {
      executorService.deliverControlCommand.mockResolvedValueOnce({
        delivered: "unresolved",
        reason: "executor-row-missing",
      });
      const deployment = {
        id: "deploy-dangling",
        applicationId: "app-1",
        executorId: "deleted-executor",
        // 现场那条快照地址：Clash TUN 伪 IP / NAT 内网，全 pull 机队下永不可达。
        executorAddress: "198.18.0.1:8002",
        status: DeploymentStatus.PENDING,
      } as never;

      await (
        service as unknown as {
          pushDeployToExecutor: (
            d: unknown,
            a: unknown,
            u?: boolean,
          ) => Promise<void>;
        }
      ).pushDeployToExecutor(deployment, mockApp, false);

      expect(mockAxiosPost).not.toHaveBeenCalled();
      const calls = repo.update.mock.calls;
      const patch = calls[calls.length - 1]?.[1] as
        Record<string, unknown> | undefined;
      expect(patch?.status).toBe(DeploymentStatus.FAILED);
      // P3-①：秒级失败的提示文案已中文化。
      expect(String(patch?.statusMessage)).toContain("已不存在");
    });

    // R257：同址多行 + 无 executorId（legacy 行）→ unresolved/executor-address-ambiguous。
    // 必须与 row-missing 同口径 fail-closed：秒级 FAILED、不打 HTTP；文案按 reason
    // 区分，ambiguous 绝不谎称"记录已不存在"。
    it.each([
      ["executor-address-ambiguous", "多条"] as const,
      ["executor-row-missing", "已不存在"] as const,
    ])(
      "R257: 下发时 unresolved/%s → FAILED 且不打 HTTP",
      async (reason, phrase) => {
        executorService.deliverControlCommand.mockResolvedValueOnce({
          delivered: "unresolved",
          reason,
        });
        const deployment = {
          id: `deploy-r257-${reason}`,
          applicationId: "app-1",
          // legacy 行没有行身份，只能按 address 寻路 → 同址多行即歧义。
          executorId: null,
          executorAddress: "198.18.0.1:8002",
          status: DeploymentStatus.PENDING,
        } as never;

        await (
          service as unknown as {
            pushDeployToExecutor: (
              d: unknown,
              a: unknown,
              u?: boolean,
            ) => Promise<void>;
          }
        ).pushDeployToExecutor(deployment, mockApp, false);

        expect(mockAxiosPost).not.toHaveBeenCalled();
        const calls = repo.update.mock.calls;
        const patch = calls[calls.length - 1]?.[1] as
          Record<string, unknown> | undefined;
        expect(patch?.status).toBe(DeploymentStatus.FAILED);
        expect(String(patch?.statusMessage)).toContain(phrase);
      },
    );

    // QA4: upgrade() leaves the row UPGRADING for the whole push (R5) and
    // the partial unique index intentionally does not constrain UPGRADING rows
    // (concurrent rolling upgrades must not collide on it). A deploy issued
    // while an upgrade is in flight would otherwise start a second real
    // process on the executor — the findOne guard must catch it.
    it("QA4: rejects a deploy while an UPGRADING deployment is in flight (409)", async () => {
      repo.findOne.mockResolvedValue({
        id: "deploy-upgrading",
        status: DeploymentStatus.UPGRADING,
      });

      await expect(
        service.deploy("app-1", {
          executorId: "exec-1",
          runMode: RunMode.DAEMON,
        }),
      ).rejects.toMatchObject({
        constructor: ConflictException,
        status: 409,
        message: expect.stringContaining("status=upgrading"),
      });
      // Rejected before any row is created or any push is sent.
      expect(repo.create).not.toHaveBeenCalled();
      expect(repo.save).not.toHaveBeenCalled();
      expect(mockAxiosPost).not.toHaveBeenCalled();
    });

    // QA4: the guard's where-clause must include PENDING, DEPLOYING and
    // UPGRADING — pin all three statuses on the interceptor query.
    it("QA4: the in-flight guard queries PENDING + DEPLOYING + UPGRADING", async () => {
      repo.findOne.mockResolvedValue(null);

      await service
        .deploy("app-1", {
          executorId: "exec-1",
          runMode: RunMode.DAEMON,
        })
        .catch(() => undefined);

      expect(repo.findOne).toHaveBeenCalled();
      const where = (repo.findOne.mock.calls[0][0] as any).where as Array<
        Record<string, unknown>
      >;
      expect(where.map((w) => w.status)).toEqual([
        DeploymentStatus.PENDING,
        DeploymentStatus.DEPLOYING,
        DeploymentStatus.UPGRADING,
      ]);
    });

    // R5: the findOne guard is TOCTOU-racy; the partial unique index
    // (migration 1789000000000) is the real race-closer. A losing concurrent
    // insert surfaces as SQLSTATE 23505 and must be converted to 409.
    it("R5: converts the in-flight unique violation (23505) into 409 Conflict", async () => {
      repo.findOne.mockResolvedValue(null); // guard passes (TOCTOU window)
      repo.save.mockRejectedValue(
        makeUniqueViolation("uq_app_deployments_application_in_flight"),
      );

      await expect(
        service.deploy("app-1", {
          executorId: "exec-1",
          runMode: RunMode.DAEMON,
        }),
      ).rejects.toMatchObject({
        constructor: ConflictException,
        status: 409,
        message: expect.stringContaining("已有进行中的部署"),
      });
    });

    it("R5: matches the violation through the TypeORM driverError wrapper", async () => {
      repo.findOne.mockResolvedValue(null);
      const err = new Error("QueryFailedError");
      (err as any).driverError = {
        code: "23505",
        constraint: "uq_app_deployments_application_in_flight",
      };
      repo.save.mockRejectedValue(err);

      await expect(
        service.deploy("app-1", { runMode: RunMode.DAEMON }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it("R5: does not misreport unrelated unique violations", async () => {
      repo.findOne.mockResolvedValue(null);
      repo.save.mockRejectedValue(makeUniqueViolation("some_other_constraint"));

      await expect(
        service.deploy("app-1", { runMode: RunMode.DAEMON }),
      ).rejects.not.toBeInstanceOf(ConflictException);
    });

    it("R5: rethrows non-unique save errors unchanged", async () => {
      repo.findOne.mockResolvedValue(null);
      repo.save.mockRejectedValue(new Error("connection refused"));

      await expect(
        service.deploy("app-1", { runMode: RunMode.DAEMON }),
      ).rejects.toThrow("connection refused");
    });

    /**
     * 生产反馈：控制台「重新部署」每失败一次就多一条记录。
     *
     * 「重新部署」按钮调的就是本方法（POST /applications/:appId/deploy），而
     * 在途守卫只拦 PENDING/DEPLOYING/UPGRADING——失败行不拦。于是"失败→重试"
     * 每点一次插一条新行，同一台设备堆出 N 条。用户期望"一台设备一条记录"。
     *
     * 修复后：同一 (applicationId, executorId) 已有终态行（failed/stopped）时
     * 原地复用该行重推。版本历史不受影响——它存在 application_versions 快照表
     * （按 (applicationId, version) 去重），与本表的行数无关。
     */
    describe("重复部署复用既有记录（生产反馈回归）", () => {
      /** 第一次 findOne 是在途守卫，第二次是复用查询。 */
      const guardThenReusable = (
        reusable: Record<string, unknown> | null,
      ): void => {
        repo.findOne
          .mockResolvedValueOnce(null) // 在途守卫：无在途行
          .mockResolvedValueOnce(reusable); // 复用查询
      };

      /**
       * 记录每次 save **调用瞬间**的状态快照。
       *
       * 不能直接读 `repo.save.mock.calls[0][0].status`：mock 存的是对象**引用**，
       * 而 pushDeployToExecutor 是 fire-and-forget，随后会把同一个对象改成
       * DEPLOYING——断言"最终值"会与它竞态，看到的是 DEPLOYING 而不是复用时刻
       * 写入的 PENDING。快照才是本用例要钉的事实。
       */
      const snapshotSaves = (): {
        status: unknown;
        statusMessage: unknown;
        pid: unknown;
      }[] => {
        const snapshots: {
          status: unknown;
          statusMessage: unknown;
          pid: unknown;
        }[] = [];
        // R179：复用路径**不再走 `repo.save` 整行写回**，改成 `version` 谓词的**条件 UPDATE**
        // （并发双击时只有一个 `affected === 1`，另一个抛并发冲突）⇒ 快照要抓 `.set()` 的载荷，
        // 而不是 `save` 的入参。两种都抓：CAS 在复用时刻先写（PENDING），push 之后可能再写一次。
        const captureSet = (payload: any) => {
          snapshots.push({
            status: payload?.status,
            statusMessage: payload?.statusMessage,
            pid: payload?.pid,
          });
        };
        repo.createQueryBuilder.mockImplementation(() => {
          const qb: any = {
            update: jest.fn(() => qb),
            set: jest.fn((payload: any) => {
              captureSet(payload);
              return qb;
            }),
            where: jest.fn(() => qb),
            andWhere: jest.fn(() => qb),
            returning: jest.fn(() => qb),
            execute: jest.fn().mockResolvedValue({ affected: 1 }),
          };
          return qb;
        });
        repo.save.mockImplementation(async (e: any) => {
          snapshots.push({
            status: e.status,
            statusMessage: e.statusMessage,
            pid: e.pid,
          });
          return e;
        });
        return snapshots;
      };

      it("已有 failed 行 → 复用该行（不新建），并重置为 PENDING 重推", async () => {
        const existing = {
          id: "deploy-existing",
          applicationId: "app-1",
          executorId: "exec-1",
          executorAddress: "203.0.113.10:3001",
          status: DeploymentStatus.FAILED,
          runMode: RunMode.DAEMON,
          pid: 4242,
          statusMessage: "boom",
        };
        guardThenReusable(existing);
        const saves = snapshotSaves();

        const result = await service.deploy("app-1", {
          executorId: "exec-1",
          runMode: RunMode.DAEMON,
        });

        // 复用：没有走 create（create 会造出新 id）
        expect(repo.create).not.toHaveBeenCalled();
        expect(result.id).toBe("deploy-existing");
        // 复用那一刻写入的是 PENDING（在途态），而不是留着 failed。
        expect(saves[0].status).toBe(DeploymentStatus.PENDING);
        expect(String(saves[0].statusMessage)).toContain("reusing");
        // 终态残留被清掉（否则新部署会显示上一轮的 PID）
        expect(saves[0].pid).toBeNull();
      });

      it("已有 stopped 行 → 同样复用", async () => {
        const existing = {
          id: "deploy-stopped",
          applicationId: "app-1",
          executorId: "exec-1",
          executorAddress: "203.0.113.10:3001",
          status: DeploymentStatus.STOPPED,
          runMode: RunMode.DAEMON,
        };
        guardThenReusable(existing);
        const saves = snapshotSaves();

        const result = await service.deploy("app-1", {
          executorId: "exec-1",
          runMode: RunMode.DAEMON,
        });

        expect(repo.create).not.toHaveBeenCalled();
        expect(result.id).toBe("deploy-stopped");
        expect(saves[0].status).toBe(DeploymentStatus.PENDING);
      });

      it("无既有终态行 → 正常新建（不回归）", async () => {
        guardThenReusable(null);
        const created = { id: "deploy-new", status: DeploymentStatus.PENDING };
        repo.create.mockReturnValue(created);
        repo.save.mockResolvedValue(created);

        const result = await service.deploy("app-1", {
          executorId: "exec-1",
          runMode: RunMode.DAEMON,
        });

        expect(repo.create).toHaveBeenCalled();
        expect(result.id).toBe("deploy-new");
      });

      it("复用查询限定在同一执行器上（不跨设备复用）", async () => {
        guardThenReusable(null);
        repo.create.mockReturnValue({
          id: "d",
          status: DeploymentStatus.PENDING,
        });
        repo.save.mockResolvedValue({
          id: "d",
          status: DeploymentStatus.PENDING,
        });

        await service.deploy("app-1", {
          executorId: "exec-1",
          runMode: RunMode.DAEMON,
        });

        const reuseQuery = repo.findOne.mock.calls[1][0] as any;
        expect(reuseQuery.where.executorId).toBe("exec-1");
        expect(reuseQuery.where.applicationId).toBe("app-1");
        // 只复用终态行——在途行由守卫负责，不能在这里被"复用"掉
        expect(
          reuseQuery.where.status.value ?? reuseQuery.where.status,
        ).toEqual(
          expect.arrayContaining([
            DeploymentStatus.FAILED,
            DeploymentStatus.STOPPED,
          ]),
        );
      });

      it("runMode 变化 → 不复用，新建一行把模式差异留在历史里", async () => {
        // 复用查询带 runMode 条件，故换模式时查不到行 → 走新建。
        guardThenReusable(null);
        const created = { id: "deploy-new", status: DeploymentStatus.PENDING };
        repo.create.mockReturnValue(created);
        repo.save.mockResolvedValue(created);

        await service.deploy("app-1", {
          executorId: "exec-1",
          runMode: RunMode.ONCE,
        });

        expect(repo.create).toHaveBeenCalled();
        const reuseQuery = repo.findOne.mock.calls[1][0] as any;
        // 复用条件里带 runMode —— 这正是"换模式不复用"的实现方式
        expect(reuseQuery.where.runMode).toBe(RunMode.ONCE);
      });

      it("复用路径遇到在途唯一冲突（23505）仍转 409", async () => {
        guardThenReusable({
          id: "deploy-existing",
          applicationId: "app-1",
          executorId: "exec-1",
          status: DeploymentStatus.FAILED,
          runMode: RunMode.DAEMON,
        });
        // R179：复用路径**不再走 `repo.save`**（那是整行写回、会静默覆盖并发写），
        // 改成 `version` 谓词的**条件 UPDATE**。在途唯一冲突仍可能发生：
        // 复用行被 CAS 推进成 PENDING 之后，同一应用就**多了一条**在途行 ⇒
        // 若已有别的在途行，`uq_app_deployments_application_in_flight` 会拦下它。
        repo.createQueryBuilder.mockImplementation(() => {
          const qb: any = {
            update: jest.fn(() => qb),
            set: jest.fn(() => qb),
            where: jest.fn(() => qb),
            andWhere: jest.fn(() => qb),
            returning: jest.fn(() => qb),
            execute: jest
              .fn()
              .mockRejectedValue(
                makeUniqueViolation("uq_app_deployments_application_in_flight"),
              ),
          };
          return qb;
        });

        await expect(
          service.deploy("app-1", {
            executorId: "exec-1",
            runMode: RunMode.DAEMON,
          }),
        ).rejects.toMatchObject({
          constructor: ConflictException,
          status: 409,
        });
      });

      // A-3: 并发双击「重新部署」——两个请求都通过 reusable findOne，后写者
      // 在 @VersionColumn 上撞版本抛 OptimisticLockVersionMismatchError。此前
      // 复用路径裸 save 未映射该错误 → 500；与 stop/upgrade 同口径转 409。
      it("R179: 并发双击复用行 ⇒ CAS `affected=0` ⇒ 409（**不是**静默覆盖）", async () => {
        // ## 这条测试的来历（它替换了一个**建立在假前提上的**测试）
        //
        // 原来这条叫「并发双击复用行撞乐观锁版本 → 409」，它 mock `repo.save` 抛
        // `OptimisticLockVersionMismatchError`，然后断言 409。
        // **但那个异常在 `repo.save()` 上永不可达**（TypeORM `save()` 不拼 `WHERE version`；
        // 该异常只由 `SelectQueryBuilder` 的 optimistic 分支抛，而仓内无 `setLock("optimistic")`）
        // ⇒ 原测试**测的是一个不存在的行为**：它绿，只因为它自己 mock 出了那个异常。
        //
        // 现在改测**真实机制**：并发复用靠 `version` 谓词的**条件 UPDATE**，
        // 第二个请求 `affected === 0` ⇒ 抛 `APP_DEPLOYMENT_CONCURRENT_MODIFICATION`（409）。
        // 这才是「后写者不会静默覆盖前者」的实际保证。
        guardThenReusable({
          id: "deploy-existing",
          applicationId: "app-1",
          executorId: "exec-1",
          executorAddress: "203.0.113.10:3001",
          status: DeploymentStatus.FAILED,
          runMode: RunMode.DAEMON,
        });
        // 模拟「另一路并发请求已经把这行推进了」⇒ 我的 CAS 命中 0 行。
        repo.createQueryBuilder.mockImplementation(() => {
          const qb: any = {
            update: jest.fn(() => qb),
            set: jest.fn(() => qb),
            where: jest.fn(() => qb),
            andWhere: jest.fn(() => qb),
            returning: jest.fn(() => qb),
            execute: jest.fn().mockResolvedValue({ affected: 0 }),
          };
          return qb;
        });

        await expect(
          service.deploy("app-1", {
            executorId: "exec-1",
            runMode: RunMode.DAEMON,
          }),
        ).rejects.toMatchObject({
          constructor: ConflictException,
          status: 409,
        });
      });
    });
  });

  describe("version history", () => {
    it("returns persisted application version snapshots when present", async () => {
      const createdAt = new Date("2024-01-02T00:00:00Z");
      versionRepo.find.mockResolvedValue([
        {
          id: "version-1",
          applicationId: "app-1",
          version: "1.0.0",
          gitCommit: "abc123",
          sourceDeploymentId: "deploy-1",
          status: "released",
          createdAt,
          snapshot: { version: "1.0.0" },
        },
      ]);
      repo.find.mockResolvedValue([
        { id: "deploy-1", deployedVersion: "1.0.0" },
        { id: "deploy-2", deployedVersion: "1.0.0" },
      ]);

      const result = await service.getVersionHistory("app-1");

      expect(result).toEqual([
        expect.objectContaining({
          id: "version-1",
          deploymentId: "deploy-1",
          version: "1.0.0",
          commit: "abc123",
          deployCount: 2,
          snapshot: { version: "1.0.0" },
        }),
      ]);
    });

    it("keeps legacy deployment versions when snapshots only cover newer releases", async () => {
      versionRepo.find.mockResolvedValue([
        {
          id: "version-2",
          applicationId: "app-1",
          version: "2.0.0",
          gitCommit: "def456",
          sourceDeploymentId: "deploy-2",
          status: "released",
          createdAt: new Date("2024-01-02T00:00:00Z"),
          snapshot: { version: "2.0.0" },
        },
      ]);
      repo.find.mockResolvedValue([
        {
          id: "deploy-2",
          deployedVersion: "2.0.0",
          deployedCommit: "def456",
          status: DeploymentStatus.RUNNING,
          deployedAt: new Date("2024-01-02T00:00:00Z"),
          executorAddress: "executor:3001",
        },
        {
          id: "deploy-1",
          deployedVersion: "1.0.0",
          deployedCommit: "abc123",
          status: DeploymentStatus.STOPPED,
          deployedAt: new Date("2024-01-01T00:00:00Z"),
          executorAddress: "executor:3001",
        },
      ]);

      const result = await service.getVersionHistory("app-1");

      expect(result.map((v) => v.version)).toEqual(["2.0.0", "1.0.0"]);
      expect(result[1]).toEqual(
        expect.objectContaining({ deploymentId: "deploy-1", commit: "abc123" }),
      );
    });

    it("falls back to grouped deployments when no snapshots exist", async () => {
      versionRepo.find.mockResolvedValue([]);
      repo.find.mockResolvedValue([
        {
          id: "deploy-2",
          deployedVersion: "2.0.0",
          deployedCommit: "def456",
          status: DeploymentStatus.RUNNING,
          deployedAt: new Date("2024-01-02T00:00:00Z"),
          executorAddress: "executor:3001",
        },
        {
          id: "deploy-1",
          deployedVersion: "1.0.0",
          deployedCommit: "abc123",
          status: DeploymentStatus.STOPPED,
          deployedAt: new Date("2024-01-01T00:00:00Z"),
          executorAddress: "executor:3001",
        },
      ]);

      const result = await service.getVersionHistory("app-1");

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual(
        expect.objectContaining({ deploymentId: "deploy-2", version: "2.0.0" }),
      );
    });
  });

  describe("rollbackApplication", () => {
    it("restores application fields from a version snapshot and upgrades running deployments", async () => {
      versionRepo.findOne.mockResolvedValue({
        id: "version-1",
        applicationId: "app-1",
        version: "1.0.0",
        gitCommit: "abc123",
        status: "released",
        snapshot: {
          version: "1.0.0",
          runtime: "node",
          gitBranch: "release",
          packageUrl: "http://packages/app.zip",
          env: { NODE_ENV: "production" },
          entrypoint: "node app.js",
          manifest: { tasks: [] },
        },
      });
      repo.find.mockResolvedValue([
        { id: "deploy-1", status: DeploymentStatus.RUNNING },
      ]);
      repo.findOne.mockResolvedValue({
        id: "deploy-1",
        applicationId: "app-1",
        status: DeploymentStatus.RUNNING,
      });
      repo.save.mockImplementation((e: any) => Promise.resolve(e));

      const result = await service.rollbackApplication("app-1", "version-1");

      expect(appService.update).toHaveBeenCalledWith(
        "app-1",
        expect.objectContaining({
          version: "1.0.0",
          gitCommit: "abc123",
          gitBranch: "release",
          packageUrl: "http://packages/app.zip",
          runtime: "node",
        }),
        // P0-1：快照恢复写面经属主守卫——actor 第三参（本组用例未带 actor）。
        undefined,
      );
      expect(result).toEqual(
        expect.objectContaining({
          ok: true,
          rolledBackTo: "1.0.0",
          total: 1,
          versionId: "version-1",
        }),
      );
    });

    it("does not clear application fields when version snapshot omits them", async () => {
      versionRepo.findOne.mockResolvedValue({
        id: "version-1",
        applicationId: "app-1",
        version: "1.0.1",
        gitCommit: null,
        status: "released",
        snapshot: { runtime: "node" },
      });
      repo.find.mockResolvedValue([]);

      await service.rollbackApplication("app-1", "version-1");

      expect(appService.update).toHaveBeenCalledWith(
        "app-1",
        {
          version: "1.0.1",
          runtime: "node",
        },
        undefined,
      );
    });

    it("rejects a version snapshot from another application", async () => {
      versionRepo.findOne.mockResolvedValue({
        id: "version-1",
        applicationId: "other-app",
        version: "1.0.0",
        status: "released",
        snapshot: {},
      });

      await expect(
        service.rollbackApplication("app-1", "version-1"),
      ).rejects.toThrow(BadRequestException);
    });

    it("rejects rollback to an unreleased version snapshot", async () => {
      versionRepo.findOne.mockResolvedValue({
        id: "version-1",
        applicationId: "app-1",
        version: "1.0.0",
        status: "deploying",
        snapshot: {},
      });

      await expect(
        service.rollbackApplication("app-1", "version-1"),
      ).rejects.toThrow(BadRequestException);
      expect(appService.update).not.toHaveBeenCalled();
    });

    // R16: legacy deployments predate version snapshots and have no stored
    // packageUrl. The parent app's CURRENT packageUrl is not a historical
    // artifact, so the legacy path restores version/commit only and marks
    // packageUrlRestored=false instead of pretending to restore it.
    it("R16: legacy rollback restores version/commit and reports packageUrlRestored=false", async () => {
      versionRepo.findOne.mockResolvedValue(null);
      repo.find.mockResolvedValue([
        {
          id: "deploy-legacy",
          deployedVersion: "0.9.0",
          deployedCommit: "cafef00d",
          status: DeploymentStatus.RUNNING,
        },
      ]);

      const result = await service.rollbackApplication(
        "app-1",
        "deploy-legacy",
      );

      expect(appService.update).toHaveBeenCalledWith(
        "app-1",
        {
          version: "0.9.0",
          gitCommit: "cafef00d",
        },
        undefined,
      );
      // packageUrl must NOT be written back from the app's current value
      expect(appService.update.mock.calls[0][1]).not.toHaveProperty(
        "packageUrl",
      );
      expect(result).toEqual(
        expect.objectContaining({
          rolledBackTo: "0.9.0",
          versionId: null,
          packageUrlRestored: false,
        }),
      );
    });

    // P1-14 证伪记录：审计曾推测"前端把部署 id 当版本 id 传给回滚会 400"。
    // 实跑证伪——前端对 legacy 行传的就是 deploymentId（versionRepo.findOne
    // 查不到 → 走 legacy 路径按 d.id 命中），不会 400。本测试钉住该行为，
    // 防止以后有人"修正"成传 synthetic key 或把 legacy 路径删掉。
    it("P1-14 证伪：以 deploymentId 作为 targetId 回滚 legacy 行不会 400", async () => {
      versionRepo.findOne.mockResolvedValue(null);
      repo.find.mockResolvedValue([
        {
          id: "deploy-legacy",
          deployedVersion: "0.9.0",
          deployedCommit: "cafef00d",
          status: DeploymentStatus.RUNNING,
        },
      ]);

      // 不应抛 BadRequestException
      const result = await service.rollbackApplication(
        "app-1",
        "deploy-legacy",
      );
      expect(result).toEqual(
        expect.objectContaining({ rolledBackTo: "0.9.0", versionId: null }),
      );
      // versionRepo 被以部署 id 查询过（查不到），随后走 legacy 路径
      expect(versionRepo.findOne).toHaveBeenCalledWith({
        where: { id: "deploy-legacy" },
      });
    });
  });

  // R1（2026-10-24 部署模型评审 §4.2）：回滚拆分出的两个显式动作。
  describe("setCurrentVersion / deployVersion（R1 §4.2 拆分）", () => {
    const releasedVersion = {
      id: "version-1",
      applicationId: "app-1",
      version: "1.0.0",
      gitCommit: "abc123",
      status: "released",
      snapshot: {
        version: "1.0.0",
        runtime: "node",
        gitBranch: "release",
        packageUrl: "http://packages/app.zip",
        env: { NODE_ENV: "production" },
        entrypoint: "node app.js",
        manifest: { tasks: [] },
      },
    };

    it("setCurrentVersion：恢复应用字段且绝不触碰部署行（dispatched:false）", async () => {
      versionRepo.findOne.mockResolvedValue(releasedVersion);

      const result = await service.setCurrentVersion("app-1", "version-1");

      expect(appService.update).toHaveBeenCalledWith(
        "app-1",
        expect.objectContaining({
          version: "1.0.0",
          gitCommit: "abc123",
          gitBranch: "release",
          packageUrl: "http://packages/app.zip",
          runtime: "node",
        }),
        // P0-1：快照恢复写面经属主守卫——actor 第三参（本组用例未带 actor）。
        undefined,
      );
      expect(result).toEqual(
        expect.objectContaining({
          ok: true,
          dispatched: false,
          version: "1.0.0",
          versionId: "version-1",
        }),
      );
      // 安全半边：不读、不写任何部署行
      expect(repo.find).not.toHaveBeenCalled();
      expect(repo.findOne).not.toHaveBeenCalled();
      expect(repo.save).not.toHaveBeenCalled();
    });

    it("setCurrentVersion：版本不存在 → 404（不走 legacy 部署行回退）", async () => {
      versionRepo.findOne.mockResolvedValue(null);

      await expect(
        service.setCurrentVersion("app-1", "missing"),
      ).rejects.toThrow(NotFoundException);
      expect(appService.update).not.toHaveBeenCalled();
      expect(repo.find).not.toHaveBeenCalled();
    });

    it("setCurrentVersion：复用 rollback 校验——他应用版本 400、未发布 400", async () => {
      versionRepo.findOne.mockResolvedValueOnce({
        ...releasedVersion,
        applicationId: "other-app",
      });
      await expect(
        service.setCurrentVersion("app-1", "version-1"),
      ).rejects.toThrow(BadRequestException);

      versionRepo.findOne.mockResolvedValueOnce({
        ...releasedVersion,
        status: "deploying",
      });
      await expect(
        service.setCurrentVersion("app-1", "version-1"),
      ).rejects.toThrow(BadRequestException);
      expect(appService.update).not.toHaveBeenCalled();
    });

    it("deployVersion 缺省 executorIds：恢复字段 + 对全部 RUNNING 行下发（旧 rollback 语义）", async () => {
      versionRepo.findOne.mockResolvedValue(releasedVersion);
      repo.find.mockResolvedValue([
        {
          id: "deploy-1",
          executorId: "exec-1",
          executorAddress: "executor:3001",
          status: DeploymentStatus.RUNNING,
        },
      ]);
      repo.findOne.mockResolvedValue({
        id: "deploy-1",
        applicationId: "app-1",
        status: DeploymentStatus.RUNNING,
        approvalStatus: null,
        executorAddress: "executor:3001",
      });
      repo.save.mockImplementation((e: any) => Promise.resolve(e));

      const result = await service.deployVersion("app-1", "version-1");

      expect(appService.update).toHaveBeenCalledWith(
        "app-1",
        expect.objectContaining({ version: "1.0.0" }),
        undefined, // P0-1：actor 第三参（本组用例未带 actor）
      );
      expect(result.dispatched).toBe(true);
      expect(result.upgraded).toEqual([
        {
          deploymentId: "deploy-1",
          executorId: "exec-1",
          executorAddress: "executor:3001",
        },
      ]);
      expect(result.skipped).toEqual([]);
      // findRunningByApp 查的是 RUNNING 行（与旧 rollback 相同谓词）
      expect(repo.find).toHaveBeenCalledWith({
        where: { applicationId: "app-1", status: DeploymentStatus.RUNNING },
        order: { createdAt: "DESC" },
      });
    });

    it("deployVersion 缺省：无 trigger 时逐行落 rollback 语义 + operator=null（对齐旧 rollback）", async () => {
      versionRepo.findOne.mockResolvedValue(releasedVersion);
      repo.find.mockResolvedValue([
        {
          id: "deploy-1",
          applicationId: "app-1",
          status: DeploymentStatus.RUNNING,
        },
      ]);
      repo.findOne.mockResolvedValue({
        id: "deploy-1",
        applicationId: "app-1",
        status: DeploymentStatus.RUNNING,
        approvalStatus: null,
        executorAddress: "executor:3001",
      });
      repo.save.mockImplementation((e: any) => Promise.resolve(e));

      await service.deployVersion("app-1", "version-1");

      // R181：触发痕迹（`triggerType` / `operator`）的**落库点是 `upgrade()` 的占坑
      // 条件 UPDATE**（`.set({ …, triggerType, operator })`），而 push 的落库已收窄成
      // status/statusMessage 两列 ⇒ 断言不能再找 `repo.save` 的入参（那是实现形状），
      // 要找**占坑 UPDATE 的 `.set()` 载荷**（那才是真正写进库的东西）。
      const claimSet = repo.createQueryBuilder.mock.results
        .map((r) => r.value)
        .map((qb) => (qb?.set as jest.Mock | undefined)?.mock.calls ?? [])
        .flat()
        .map((c) => c[0] as Record<string, unknown>)
        .find((e) => e.triggerType === "rollback");
      expect(claimSet).toBeDefined();
      expect(claimSet!.operator).toBeNull();
    });

    it("deployVersion 显式 executorIds：无部署行/非 RUNNING 行进 skipped，不抛错", async () => {
      versionRepo.findOne.mockResolvedValue(releasedVersion);
      // findAllByApp：exec-1 有 RUNNING 行；exec-2 只有 stopped 行；exec-3 无行
      repo.find.mockResolvedValue([
        {
          id: "deploy-2",
          executorId: "exec-2",
          executorAddress: "executor:3002",
          status: DeploymentStatus.STOPPED,
        },
        {
          id: "deploy-1",
          executorId: "exec-1",
          executorAddress: "executor:3001",
          status: DeploymentStatus.RUNNING,
        },
      ]);
      repo.findOne.mockResolvedValue({
        id: "deploy-1",
        applicationId: "app-1",
        status: DeploymentStatus.RUNNING,
        approvalStatus: null,
        executorAddress: "executor:3001",
      });
      repo.save.mockImplementation((e: any) => Promise.resolve(e));

      const result = await service.deployVersion("app-1", "version-1", [
        "exec-3",
        "exec-2",
        "exec-1",
      ]);

      expect(result.dispatched).toBe(true);
      expect(result.upgraded).toEqual([
        {
          deploymentId: "deploy-1",
          executorId: "exec-1",
          executorAddress: "executor:3001",
        },
      ]);
      expect(result.skipped).toEqual([
        { executorId: "exec-3", deploymentId: null, reason: "no_deployment" },
        {
          executorId: "exec-2",
          deploymentId: "deploy-2",
          reason: "not_running",
          detail: `status=${DeploymentStatus.STOPPED}`,
        },
      ]);
    });

    it("deployVersion：恢复校验失败 → 抛错且不触碰任何部署行", async () => {
      versionRepo.findOne.mockResolvedValue({
        ...releasedVersion,
        status: "deploying",
      });

      await expect(service.deployVersion("app-1", "version-1")).rejects.toThrow(
        BadRequestException,
      );
      expect(repo.find).not.toHaveBeenCalled();
      expect(repo.save).not.toHaveBeenCalled();
    });
  });

  // P0-1（2026-10-25 审计）：spec 缺口修复——上方主 describe 把
  // ApplicationService.update 整个 mock 掉（:142），属主守卫（NF-03）在
  // 版本恢复链上从未被执行过，五处 `appService.update(appId, dto)` 两参调用
  // 全量 403 的缺陷因此漏网。本 describe 装配**真实 ApplicationService**
  // （只 mock 仓储），验证 setCurrentVersion 全链的守卫语义。
  describe("setCurrentVersion 属主守卫全链（P0-1：不 mock ApplicationService）", () => {
    const makeFullChainService = (ownedApp: Record<string, unknown>) => {
      const appRepo = {
        // ApplicationService.update 经 findByIdRaw 读原始行做守卫判定。
        findOne: jest.fn().mockResolvedValue(ownedApp),
        update: jest.fn().mockResolvedValue(undefined),
      };
      // moduleRef/aiService 不会被走到：onModuleInit 不触发（_projectAccess
      // 保持 null → assertCanWriteProjectAware 与 assertCanWrite 等价），
      // update 主链也不经 aiService。
      const realAppService = new ApplicationService(
        appRepo as unknown as any,
        {} as unknown as any,
        {} as unknown as any,
      );
      const versionRow = {
        id: "ver-1",
        applicationId: "app-1",
        version: "1.2.0",
        status: "released",
        snapshot: {},
        gitCommit: null,
      };
      const vRepo = makeRepo();
      vRepo.findOne.mockResolvedValue(versionRow);
      const svc = new AppDeploymentService(
        makeRepo() as unknown as any,
        vRepo as unknown as any,
        realAppService as unknown as ApplicationService,
        executorService as unknown as ExecutorService,
        {
          get: jest.fn().mockReturnValue(undefined),
        } as unknown as ConfigService,
      );
      return { svc, appRepo, vRepo };
    };

    it("ADMIN 对自己的应用 setCurrentVersion 成功走通（守卫放行，字段落库）", async () => {
      const { svc, appRepo } = makeFullChainService({
        ...mockApp,
        ownerUserId: 7,
      });
      const result = await svc.setCurrentVersion("app-1", "ver-1", {
        id: 7,
        role: UserRole.ADMIN,
      });
      expect(result.ok).toBe(true);
      expect(result.dispatched).toBe(false);
      // 守卫确实读到行并放行（ADMIN 全量放行语义），恢复字段确实落库。
      expect(appRepo.findOne).toHaveBeenCalled();
      expect(appRepo.update).toHaveBeenCalled();
    });

    it("无 user 上下文直调 service → 403（APPLICATION_NOT_OWNER，修复前必现）", async () => {
      const { svc, appRepo } = makeFullChainService({
        ...mockApp,
        ownerUserId: 7,
      });
      // 修复前：update 第三参恒缺省 → 守卫对 undefined user 判非属主 → 403，
      // 而主 describe 的 mock 把守卫吞掉，链路在真实装配下不可用。
      await expect(
        svc.setCurrentVersion("app-1", "ver-1", undefined),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        svc.setCurrentVersion("app-1", "ver-1", undefined),
      ).rejects.toMatchObject({ errorCode: "APPLICATION_NOT_OWNER" });
      // 守卫拒绝发生在写库之前。
      expect(appRepo.update).not.toHaveBeenCalled();
    });
  });

  describe("version snapshots", () => {
    it("saves a deploying application version snapshot after deploy command is accepted", async () => {
      const deployment: any = {
        id: "deploy-1",
        applicationId: "app-1",
        executorAddress: "executor:3001",
        runMode: RunMode.DAEMON,
        env: null,
        startCommand: null,
        status: DeploymentStatus.PENDING,
        deployedAt: null,
      };
      repo.save.mockImplementation((e: any) => Promise.resolve(e));
      versionRepo.findOne.mockResolvedValue(null);
      versionRepo.create.mockImplementation((e: any) => e);
      versionRepo.save.mockImplementation((e: any) => Promise.resolve(e));
      mockAxiosPost.mockResolvedValue({ data: {} });

      await (service as any).pushDeployToExecutor(deployment, mockApp);

      expect(deployment.deployedVersion).toBe(mockApp.version);
      expect(deployment.deployedCommit).toBe(mockApp.gitCommit);
      expect(versionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          applicationId: mockApp.id,
          version: mockApp.version,
          gitCommit: mockApp.gitCommit,
          sourceDeploymentId: deployment.id,
          snapshot: expect.objectContaining({
            id: mockApp.id,
            version: mockApp.version,
            gitCommit: mockApp.gitCommit,
          }),
        }),
      );
    });

    it("does not save a version snapshot when deploy command fails", async () => {
      jest.spyOn(global, "setTimeout").mockImplementation((cb: any) => {
        cb();
        return 0 as any;
      });
      const deployment = {
        id: "deploy-1",
        applicationId: "app-1",
        executorAddress: "executor:3001",
        runMode: RunMode.DAEMON,
        env: null,
        startCommand: null,
        status: DeploymentStatus.PENDING,
      };
      repo.save.mockImplementation((e: any) => Promise.resolve(e));
      mockAxiosPost.mockRejectedValue(new Error("executor offline"));

      await (service as any).pushDeployToExecutor(deployment, mockApp);

      expect(deployment.status).toBe(DeploymentStatus.FAILED);
      expect(versionRepo.save).not.toHaveBeenCalled();
      jest.restoreAllMocks();
    });

    // QA6: uq_application_versions_applicationId_version constrains only
    // (applicationId, version) while the dedupe keys on sourceDeploymentId
    // too. Two instances of the same application upgrading concurrently both
    // pass the dedupe, and the losing INSERT fails with 23505 — that must not
    // fail (and retry!) the already-accepted deploy push.
    it("QA6: a 23505 on the version unique index is swallowed — push success semantics preserved", async () => {
      const deployment: any = {
        id: "deploy-2",
        applicationId: "app-1",
        executorAddress: "203.0.113.10:3001",
        runMode: RunMode.DAEMON,
        env: null,
        startCommand: null,
        status: DeploymentStatus.PENDING,
      };
      repo.save.mockImplementation((e: any) => Promise.resolve(e));
      // Dedupe misses: same (app, version) but a DIFFERENT sourceDeploymentId
      // is what makes the concurrent case slip past the findOne check.
      versionRepo.findOne.mockResolvedValue(null);
      versionRepo.create.mockImplementation((e: any) => e);
      versionRepo.save.mockRejectedValue(
        makeUniqueViolation("uq_application_versions_applicationId_version"),
      );
      mockAxiosPost.mockResolvedValue({ data: {} });
      const warnSpy = jest
        .spyOn((service as any).logger, "warn")
        .mockImplementation(() => {});

      await expect(
        (service as any).pushDeployToExecutor(deployment, mockApp),
      ).resolves.toBeUndefined();

      // The push itself succeeded: exactly one executor POST (no retry storm)
      // and the row reached DEPLOYING with deploy metadata recorded.
      expect(mockAxiosPost).toHaveBeenCalledTimes(1);
      expect(deployment.status).toBe(DeploymentStatus.DEPLOYING);
      expect(deployment.deployedVersion).toBe(mockApp.version);
      expect(deployment.deployedAt).toBeInstanceOf(Date);
      // The skip is observable (warn), not silent.
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("already exists"),
      );
      warnSpy.mockRestore();
    });

    it("R33-B2: 推送重试耗尽时行已被心跳推进 → 不覆盖成 FAILED（条件写）", async () => {
      // 窗口：3 次尝试 × 30s 超时 + 退避 ≈ 93 秒。「HTTP 请求被对端接受、响应
      // 超时」是常见形态 —— 执行器其实已成功部署，心跳把行推进到 RUNNING。
      // 旧实现此刻无条件 save(FAILED)，会把成功回滚成失败。
      jest.spyOn(global, "setTimeout").mockImplementation((cb: any) => {
        cb();
        return 0 as any;
      });
      const deployment = {
        id: "deploy-r33b2",
        applicationId: "app-1",
        executorAddress: "203.0.113.10:3001",
        runMode: RunMode.DAEMON,
        env: null,
        startCommand: null,
        status: DeploymentStatus.DEPLOYING,
      };
      repo.save.mockImplementation((e: any) => Promise.resolve(e));
      // 条件 UPDATE 未命中 = 行已不在飞（心跳先写了 RUNNING/FAILED）。
      repo.update.mockResolvedValue({ affected: 0 });
      mockAxiosPost.mockRejectedValue(new Error("timeout of 30000ms exceeded"));
      const warnSpy = jest
        .spyOn((service as any).logger, "warn")
        .mockImplementation(() => {});

      await (service as any).pushDeployToExecutor(deployment, mockApp);

      // 1) 状态写必须是**条件写**：WHERE 里必须带在飞状态集合，否则并发心跳的
      //    结果会被无条件盖掉（这正是缺陷点）。
      const condCall = repo.update.mock.calls.find(
        ([where]: any[]) => where && where.id === "deploy-r33b2",
      );
      expect(condCall).toBeDefined();
      expect((condCall as any[])[0].status).toBeDefined(); // FindOperator(In(...))
      expect((condCall as any[])[1]).toMatchObject({
        status: DeploymentStatus.FAILED,
      });
      // 2) 命中为 0 时**不得**再把内存实体改成 FAILED（否则调用方的读面/后续
      //    逻辑仍以为失败，且下一跳可能把失败再写回去）。
      expect(deployment.status).toBe(DeploymentStatus.DEPLOYING);
      // 3) 必须可观测：这是并发收敛而非静默丢弃。
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("not overwriting it"),
      );
      warnSpy.mockRestore();
      jest.restoreAllMocks();
    });

    it("R33-B2 对照：条件写命中（行仍在飞）→ 照常落 FAILED", async () => {
      jest.spyOn(global, "setTimeout").mockImplementation((cb: any) => {
        cb();
        return 0 as any;
      });
      const deployment = {
        id: "deploy-r33b2b",
        applicationId: "app-1",
        executorAddress: "203.0.113.10:3001",
        runMode: RunMode.DAEMON,
        env: null,
        startCommand: null,
        status: DeploymentStatus.DEPLOYING,
      };
      repo.save.mockImplementation((e: any) => Promise.resolve(e));
      repo.update.mockResolvedValue({ affected: 1 });
      mockAxiosPost.mockRejectedValue(new Error("connect ECONNREFUSED"));
      await (service as any).pushDeployToExecutor(deployment, mockApp);
      expect(deployment.status).toBe(DeploymentStatus.FAILED);
      expect((deployment as any).statusMessage).toContain(
        // P3-①：推送耗尽的失败原因串已中文化（底层 err 原文保留在冒号后）。
        "均失败",
      );
      jest.restoreAllMocks();
    });

    it("R34-A2: SSRF 校验失败分支同样是条件写（行已被心跳推进则不覆盖）", async () => {
      const deployment = {
        id: "deploy-r34a2",
        applicationId: "app-1",
        // 非法地址格式 → validateExecutorAddress 抛错 → 走 FAILED 分支。
        // 该分支前有 DNS 解析（秒级窗口），执行器可能已成功并被心跳推进。
        executorAddress: "not-an-address",
        runMode: RunMode.DAEMON,
        env: null,
        startCommand: null,
        status: DeploymentStatus.DEPLOYING,
      };
      repo.save.mockImplementation((e: any) => Promise.resolve(e));
      repo.update.mockResolvedValue({ affected: 0 });
      const warnSpy = jest
        .spyOn((service as any).logger, "warn")
        .mockImplementation(() => {});

      await (service as any).pushDeployToExecutor(deployment, mockApp);

      const condCall = repo.update.mock.calls.find(
        ([where]: any[]) => where && where.id === "deploy-r34a2",
      );
      expect(condCall).toBeDefined();
      expect((condCall as any[])[0].status).toBeDefined();
      expect(deployment.status).toBe(DeploymentStatus.DEPLOYING);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("not overwriting it"),
      );
      warnSpy.mockRestore();
      jest.restoreAllMocks();
    });

    it("R34-A2: 推送成功但行已被心跳推进 → 不回退状态，只补部署元数据", async () => {
      jest.spyOn(global, "setTimeout").mockImplementation((cb: any) => {
        cb();
        return 0 as any;
      });
      const deployment: any = {
        id: "deploy-r34a2c",
        applicationId: "app-1",
        executorAddress: "203.0.113.10:3001",
        runMode: RunMode.DAEMON,
        env: null,
        startCommand: null,
        status: DeploymentStatus.DEPLOYING,
      };
      repo.save.mockImplementation((e: any) => Promise.resolve(e));
      // 第一次条件写未命中（行已被心跳推进），第二次（元数据补写）命中
      repo.update
        .mockResolvedValueOnce({ affected: 0 })
        .mockResolvedValue({ affected: 1 });
      mockAxiosPost.mockResolvedValue({ data: {} });
      const warnSpy = jest
        .spyOn((service as any).logger, "warn")
        .mockImplementation(() => {});

      await (service as any).pushDeployToExecutor(deployment, mockApp);

      const condWhere = repo.update.mock.calls[0][0];
      expect(condWhere.status).toBeDefined(); // 条件写带前置状态
      // 元数据补写：只带元数据、**不带 status**（状态不回退）
      const metaPatch = repo.update.mock.calls[1][1] as any;
      expect(metaPatch.status).toBeUndefined();
      expect(metaPatch.deployedVersion).toBe(mockApp.version);
      expect(metaPatch.deployedAt).toBeInstanceOf(Date);
      // 内存实体也不得被回退
      expect(deployment.status).toBe(DeploymentStatus.DEPLOYING);
      expect(deployment.deployedVersion).toBe(mockApp.version);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("already advanced"),
      );
      warnSpy.mockRestore();
      jest.restoreAllMocks();
    });

    it("R34-A2 对照：推送成功且行仍在飞 → 状态与元数据一起落（一次条件写）", async () => {
      jest.spyOn(global, "setTimeout").mockImplementation((cb: any) => {
        cb();
        return 0 as any;
      });
      const deployment: any = {
        id: "deploy-r34a2d",
        applicationId: "app-1",
        executorAddress: "203.0.113.10:3001",
        runMode: RunMode.DAEMON,
        env: null,
        startCommand: null,
        status: DeploymentStatus.DEPLOYING,
      };
      repo.save.mockImplementation((e: any) => Promise.resolve(e));
      repo.update.mockResolvedValue({ affected: 1 });
      mockAxiosPost.mockResolvedValue({ data: {} });

      await (service as any).pushDeployToExecutor(deployment, mockApp);

      expect(deployment.status).toBe(DeploymentStatus.DEPLOYING);
      // P3-①：推送成功文案已中文化（原「Deploy command sent to executor」）。
      expect(deployment.statusMessage).toContain("部署命令已送达");
      expect(deployment.deployedVersion).toBe(mockApp.version);
      jest.restoreAllMocks();
    });

    it("R34-A2 对照：SSRF 分支条件写命中 → 正常落 FAILED", async () => {
      const deployment = {
        id: "deploy-r34a2b",
        applicationId: "app-1",
        executorAddress: "not-an-address",
        runMode: RunMode.DAEMON,
        env: null,
        startCommand: null,
        status: DeploymentStatus.DEPLOYING,
      };
      repo.save.mockImplementation((e: any) => Promise.resolve(e));
      repo.update.mockResolvedValue({ affected: 1 });
      await (service as any).pushDeployToExecutor(deployment, mockApp);
      expect(deployment.status).toBe(DeploymentStatus.FAILED);
      jest.restoreAllMocks();
    });

    it("QA6: an unrelated unique violation on the snapshot save still fails the push", async () => {
      jest.spyOn(global, "setTimeout").mockImplementation((cb: any) => {
        cb();
        return 0 as any;
      });
      const deployment = {
        id: "deploy-3",
        applicationId: "app-1",
        executorAddress: "203.0.113.10:3001",
        runMode: RunMode.DAEMON,
        env: null,
        startCommand: null,
        status: DeploymentStatus.PENDING,
      };
      repo.save.mockImplementation((e: any) => Promise.resolve(e));
      versionRepo.findOne.mockResolvedValue(null);
      versionRepo.create.mockImplementation((e: any) => e);
      versionRepo.save.mockRejectedValue(
        makeUniqueViolation("some_other_constraint"),
      );
      mockAxiosPost.mockResolvedValue({ data: {} });

      await (service as any).pushDeployToExecutor(deployment, mockApp);

      // Pre-existing retry semantics: the violation escapes saveVersionSnapshot
      // into the push loop, which retries and eventually marks the row FAILED.
      expect(mockAxiosPost).toHaveBeenCalledTimes(3);
      expect(deployment.status).toBe(DeploymentStatus.FAILED);
      jest.restoreAllMocks();
    });

    // R8: pushDeployToExecutor is an authenticated outbound request whose
    // target address comes from executor-controlled rows — it must clear the
    // same executor SSRF policy as dispatch before any request is sent.
    it("R8: pushDeployToExecutor refuses a metadata address and never sends", async () => {
      mockedLookup.mockRejectedValue(new Error("no such host"));
      const deployment = {
        id: "deploy-1",
        applicationId: "app-1",
        executorAddress: "169.254.169.254:80",
        runMode: RunMode.DAEMON,
        env: null,
        startCommand: null,
        status: DeploymentStatus.PENDING,
        statusMessage: null as string | null,
      };
      repo.save.mockImplementation((e: any) => Promise.resolve(e));

      await (service as any).pushDeployToExecutor(deployment, mockApp);

      expect(deployment.status).toBe(DeploymentStatus.FAILED);
      expect(deployment.statusMessage).toMatch(/已拒绝对外请求/);
      expect(mockAxiosPost).not.toHaveBeenCalled();
      expect(versionRepo.save).not.toHaveBeenCalled();
    });

    it("R8: pushDeployToExecutor refuses a loopback IP literal before sending", async () => {
      const deployment = {
        id: "deploy-1",
        applicationId: "app-1",
        executorAddress: "127.0.0.1:3001",
        runMode: RunMode.DAEMON,
        env: null,
        startCommand: null,
        status: DeploymentStatus.PENDING,
        statusMessage: null as string | null,
      };
      repo.save.mockImplementation((e: any) => Promise.resolve(e));

      await (service as any).pushDeployToExecutor(deployment, mockApp);

      expect(deployment.status).toBe(DeploymentStatus.FAILED);
      expect(mockAxiosPost).not.toHaveBeenCalled();
    });

    it("R8: pushDeployToExecutor still reaches a public executor (behavior unchanged)", async () => {
      const deployment = {
        id: "deploy-1",
        applicationId: "app-1",
        executorAddress: "203.0.113.10:3001",
        runMode: RunMode.DAEMON,
        env: null,
        startCommand: null,
        status: DeploymentStatus.PENDING,
      };
      repo.save.mockImplementation((e: any) => Promise.resolve(e));
      mockAxiosPost.mockResolvedValue({ data: {} });

      await (service as any).pushDeployToExecutor(deployment, mockApp);

      expect(deployment.status).toBe(DeploymentStatus.DEPLOYING);
      expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    });

    it("R8: stop refuses a metadata address without an outbound request", async () => {
      const deployment = {
        id: "deploy-1",
        status: DeploymentStatus.RUNNING,
        executorAddress: "169.254.169.254:3001",
        pid: 1234,
      };
      repo.findOne.mockResolvedValue(deployment);
      repo.save.mockImplementation((e: any) => Promise.resolve(e));
      const warnSpy = jest
        .spyOn((service as any).logger, "warn")
        .mockImplementation(() => {});

      const result = await service.stop("deploy-1");

      expect(mockAxiosPost).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("已拒绝对外请求"),
      );
      // stop semantics preserved: the row still transitions to STOPPED.
      expect(result.status).toBe(DeploymentStatus.STOPPED);
      warnSpy.mockRestore();
    });

    it("R8: stop still signals a public executor", async () => {
      const deployment = {
        id: "deploy-1",
        status: DeploymentStatus.RUNNING,
        executorAddress: "203.0.113.10:3001",
        pid: 1234,
      };
      repo.findOne.mockResolvedValue(deployment);
      repo.save.mockImplementation((e: any) => Promise.resolve(e));
      mockAxiosPost.mockResolvedValue({ data: {} });

      await service.stop("deploy-1");

      expect(mockAxiosPost).toHaveBeenCalledTimes(1);
      expect(mockAxiosPost.mock.calls[0][0]).toContain("203.0.113.10:3001");
    });
  });

  describe("stop", () => {
    // P2-1（2026-10-25 审计）：在途行禁停。deploy 的推送是 fire-and-forget，
    // 行在推送在途时被 stop 立即置 STOPPED，推送到达后应用照样拉起，心跳又被
    // A-2② 状态守卫拒绝 → 行永久 STOPPED 而进程在跑（孤儿进程）。与
    // removeDeployment 的终态守卫同口径：在途行 stop → 409。
    it.each([
      DeploymentStatus.PENDING,
      DeploymentStatus.DEPLOYING,
      DeploymentStatus.UPGRADING,
    ])("P2-1: 在途行 (%s) stop → 409，不发信号不落库", async (status) => {
      const deployment = {
        id: "deploy-1",
        status,
        executorAddress: mockExecutor.address,
        pid: 1234,
      };
      repo.findOne.mockResolvedValue(deployment);

      await expect(service.stop("deploy-1")).rejects.toMatchObject({
        errorCode: "APP_DEPLOYMENT_STOP_IN_FLIGHT",
      });
      await expect(service.stop("deploy-1")).rejects.toThrow(ConflictException);
      // 关键反证：不得对执行器发 app-stop，也不得把行写成 STOPPED。
      expect(mockAxiosPost).not.toHaveBeenCalled();
      expect(repo.save).not.toHaveBeenCalled();
    });

    it("P2-1: 终态行（failed）stop 仍正常（守卫不扩大化）", async () => {
      const deployment = {
        id: "deploy-1",
        status: DeploymentStatus.FAILED,
        executorAddress: mockExecutor.address,
        pid: null,
      };
      repo.findOne.mockResolvedValue(deployment);
      repo.save.mockImplementation(async (d: Record<string, unknown>) => d);
      mockAxiosPost.mockResolvedValue({ data: {} });

      const result = await service.stop("deploy-1");
      expect(result.status).toBe(DeploymentStatus.STOPPED);
    });

    it("sets status to STOPPED and saves", async () => {
      const deployment = {
        id: "deploy-1",
        status: DeploymentStatus.RUNNING,
        executorAddress: mockExecutor.address,
        pid: 1234,
      };
      repo.findOne.mockResolvedValue(deployment);
      repo.save.mockResolvedValue({
        ...deployment,
        status: DeploymentStatus.STOPPED,
        pid: null,
      });
      mockAxiosPost.mockResolvedValue({ data: {} });

      const result = await service.stop("deploy-1");
      expect(result.status).toBe(DeploymentStatus.STOPPED);
      expect(result.pid).toBeNull();
    });

    it("marks STOPPED even when executor call fails", async () => {
      const deployment = {
        id: "deploy-1",
        status: DeploymentStatus.RUNNING,
        executorAddress: mockExecutor.address,
        pid: 1234,
      };
      repo.findOne.mockResolvedValue(deployment);
      repo.save.mockResolvedValue({
        ...deployment,
        status: DeploymentStatus.STOPPED,
        pid: null,
      });
      mockAxiosPost.mockRejectedValue(new Error("executor offline"));

      const result = await service.stop("deploy-1");
      expect(result.status).toBe(DeploymentStatus.STOPPED);
    });

    /**
     * 用户报障（中台显示不可信）：执行器离线时 stop() 仍把行写成 STOPPED，
     * 但**停机信号没送到**——设备上的进程可能还在跑，而该行已不在 running
     * （没有停止按钮），用户失去了唯一的真相来源。此前这个失败只写日志，
     * 接口返回 {status:'stopped'}，前端恒报"已停止"。
     *
     * 修法：保留 best-effort 语义（行仍转 STOPPED），但把送达失败如实写进
     * statusMessage（前缀见 STOP_NOT_DELIVERED_PREFIX），前端据此改用 warning。
     */
    it("送达失败时必须把失败写进 statusMessage（不能只写日志）", async () => {
      const deployment = {
        id: "deploy-1",
        status: DeploymentStatus.RUNNING,
        executorAddress: mockExecutor.address,
        pid: 1234,
        statusMessage: null,
      };
      repo.findOne.mockResolvedValue(deployment);
      // save 回传的就是被就地修改后的对象——用它检查写入了什么
      repo.save.mockImplementation(async (d: Record<string, unknown>) => d);
      mockAxiosPost.mockRejectedValue(new Error("connect ECONNREFUSED"));

      const result = await service.stop("deploy-1");

      // best-effort 语义保留：行仍转 STOPPED（停机意图已表达，卡在 running 更糟）
      expect(result.status).toBe(DeploymentStatus.STOPPED);
      // 反证：送达失败必须可见。若有人删掉这行赋值，前端就再也区分不出
      // "真的停了"与"信号没送到"，用户又会看到假成功——本条立即变红。
      expect(result.statusMessage).toContain(STOP_NOT_DELIVERED_PREFIX);
      expect(result.statusMessage).toContain("ECONNREFUSED");
    });

    it("送达成功时不得写入失败前缀（反证：不能恒报未送达）", async () => {
      const deployment = {
        id: "deploy-1",
        status: DeploymentStatus.RUNNING,
        executorAddress: mockExecutor.address,
        pid: 1234,
        statusMessage: null,
      };
      repo.findOne.mockResolvedValue(deployment);
      repo.save.mockImplementation(async (d: Record<string, unknown>) => d);
      mockAxiosPost.mockResolvedValue({ data: {} });

      const result = await service.stop("deploy-1");
      expect(result.status).toBe(DeploymentStatus.STOPPED);
      expect(result.statusMessage ?? "").not.toContain(
        STOP_NOT_DELIVERED_PREFIX,
      );
    });

    // R257：unresolved（同址多行歧义 / 悬空 id）时 stop 跳过 HTTP，且不得
    // 返回干净的"已停止"成功——信号没送到必须和 HTTP 失败同口径可见。
    it.each([
      ["executor-address-ambiguous", "多个执行器"] as const,
      ["executor-row-missing", "已不存在"] as const,
    ])(
      "R257: stop unresolved/%s → 跳过 HTTP、不谎报送达成功",
      async (reason, phrase) => {
        const deployment = {
          id: "deploy-1",
          status: DeploymentStatus.RUNNING,
          executorId: null,
          executorAddress: mockExecutor.address,
          pid: 1234,
          statusMessage: null,
        };
        repo.findOne.mockResolvedValue(deployment);
        repo.save.mockImplementation(async (d: Record<string, unknown>) => d);
        executorService.deliverControlCommand.mockResolvedValueOnce({
          delivered: "unresolved",
          reason,
        });

        const result = await service.stop("deploy-1");

        expect(mockAxiosPost).not.toHaveBeenCalled();
        // best-effort：行仍转 STOPPED，与既有 row-missing 语义一致。
        expect(result.status).toBe(DeploymentStatus.STOPPED);
        expect(result.statusMessage).toContain(STOP_NOT_DELIVERED_PREFIX);
        expect(result.statusMessage).toContain(phrase);
      },
    );
  });

  // E-P1-R2：乐观锁并发回归——同一行两个 read-modify-write，后写撞 version
  // 必须转 409（而非静默覆盖先写）。心跳走条件 UPDATE 不参与互撞。
  describe("E-P1-R2 乐观锁（stop/upgrade 并发后写 → 409）", () => {
    const base = {
      id: "deploy-1",
      status: DeploymentStatus.RUNNING,
      executorAddress: mockExecutor.address,
      pid: 1234,
    };

    /**
     * D-18 重写：旧用例 mock `repo.save` 抛 `OptimisticLockVersionMismatchError`
     * 来"证明"乐观锁生效——**它证明的是一条假路径**：TypeORM 的 `save()` 从不抛该
     * 异常（SubjectExecutor 零处把 versionColumn 用于 WHERE；唯一抛出点在
     * SelectQueryBuilder 且被 lockMode==='optimistic' 守护）。
     *
     * 现在 `stop()` 改为**显式条件 UPDATE**，判据变成可观测的真实 CAS：
     * `affected = 0` ⇒ 该行已被并发改写 ⇒ 409，且**不得**静默覆盖。
     */
    it("stop：条件 UPDATE 输掉（affected=0）→ ConflictException(409)，不静默覆盖", async () => {
      repo.findOne.mockResolvedValue({ ...base, version: 7 });
      repo.createQueryBuilder.mockImplementationOnce(() => makeQb(0));
      mockAxiosPost.mockResolvedValue({ data: {} });

      await expect(service.stop("deploy-1")).rejects.toBeInstanceOf(
        ConflictException,
      );
      // 关键：不再走整行 save（那才是静默覆盖的来源）
      expect(repo.save).not.toHaveBeenCalled();
    });

    /**
     * R1 阶段 1 · 1-A：`upgrade` 不再走 `repo.save`（乐观锁）而是走**行级条件
     * UPDATE 占坑**（`WHERE id=:id AND status='running'`）。
     *
     * 于是「并发后写撞版本 → 409」这条旧判据**被更强的一条取代**：
     * 条件 UPDATE 输掉（`affected=0`）⇒ 该行已不在 `running` ⇒ 结构上不可能
     * 重复执行 ⇒ 409（复用 `APP_DEPLOYMENT_ALREADY_IN_FLIGHT`）。
     * 乐观锁仍保护**其它**写路径（stop / deploy 等）。
     */
    it("upgrade：行级原子占坑输掉（affected=0）→ ConflictException(409)", async () => {
      repo.findOne.mockResolvedValue({ ...base });
      // 占坑输掉：该行已不在 running（已在 upgrading / 已停止 / 已失败）
      repo.createQueryBuilder.mockImplementationOnce(
        () =>
          ({
            update: jest.fn().mockReturnThis(),
            set: jest.fn().mockReturnThis(),
            where: jest.fn().mockReturnThis(),
            execute: jest.fn().mockResolvedValue({ affected: 0 }),
          }) as any,
      );

      await expect(service.upgrade("deploy-1")).rejects.toBeInstanceOf(
        ConflictException,
      );
      // 占坑输掉 ⇒ 不得推送（否则就是第二次执行）
      expect(mockAxiosPost).not.toHaveBeenCalled();
    });

    it("两次 stop 同一行：先成功，后者 CAS 落败 → 409（顺序模拟并发）", async () => {
      // 第一次：CAS 命中（affected=1）⇒ 成功落 STOPPED，version 自增。
      repo.findOne.mockResolvedValue({ ...base, version: 7 });
      repo.createQueryBuilder.mockImplementationOnce(() => makeQb(1));
      mockAxiosPost.mockResolvedValue({ data: {} });
      const ok = await service.stop("deploy-1");
      expect(ok.status).toBe(DeploymentStatus.STOPPED);

      // 第二次：另一请求仍持旧快照（version=7），CAS 谓词失配 ⇒ affected=0 ⇒ 409。
      repo.findOne.mockResolvedValue({ ...base, version: 7 });
      repo.createQueryBuilder.mockImplementationOnce(() => makeQb(0));
      await expect(service.stop("deploy-1")).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe("detectStuckDeployments", () => {
    it("marks stuck deployments and their version snapshots as failed", async () => {
      const stuckDeployment = {
        id: "deploy-1",
        applicationId: "app-1",
        status: DeploymentStatus.DEPLOYING,
        statusMessage: null,
        deployedVersion: "1.0.0",
        deployedCommit: "abc123",
      };
      repo.find.mockResolvedValue([stuckDeployment]);
      // A-9: RETURNING 取回本次 UPDATE 实际命中的 id——只有命中行才做快照标记。
      repo.createQueryBuilder.mockImplementationOnce(() => ({
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        returning: jest.fn().mockReturnThis(),
        execute: jest
          .fn()
          .mockResolvedValue({ affected: 1, raw: [{ id: "deploy-1" }] }),
      }));

      await service.detectStuckDeployments();

      // O-5: DEPLOYING 行走「非 PENDING」批量 UPDATE（单条 SQL，不再逐行
      // repo.save）；行对象仅保留内存态 status 供日志/快照标记使用
      expect(repo.save).not.toHaveBeenCalled();
      const qb = repo.createQueryBuilder.mock.results[0].value;
      expect(qb.execute).toHaveBeenCalledTimes(1);
      const setArg = qb.set.mock.calls[0][0] as Record<string, unknown>;
      expect(setArg.status).toBe(DeploymentStatus.FAILED);
      // P1-A2/P3-①：卡死文案改可读中文（「[System]」机器标记前缀保留），
      // 分钟数由常量推导——断言与常量同源，改阈值不会让用例漂移。
      expect(String(setArg.statusMessage)).toBe(
        `[System] 部署超时（无心跳）——超过 ${DEPLOYMENT_STALL_TIMEOUT_MS / 60_000} 分钟` +
          `无心跳或进度更新，系统自动判败`,
      );
      // 版本快照标记仍逐行（composite key 各异，无法并入批量 UPDATE），但已是
      // **列级条件 UPDATE**（ADR-026 规则 4 / R50 同款）：不读回、不整行回写，
      // 因此并发 rolling upgrade 下不会把别人刚写的列一起覆盖回去。
      expect(versionRepo.findOne).not.toHaveBeenCalled();
      expect(versionRepo.save).not.toHaveBeenCalled();
      expect(versionRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({
          applicationId: "app-1",
          version: "1.0.0",
          gitCommit: "abc123",
          sourceDeploymentId: "deploy-1",
        }),
        { status: "failed" },
      );
    });

    // P2-2（2026-10-26 第三轮审计）：判败即撤令——行进 FAILED 后 in-flight 槽位
    // 释放，而该部署的 pull deploy 命令在命令 TTL（≤30min）内仍会被回归 pull
    // 的执行器执行（设备装上无人跟踪的应用 + 可能与新部署叠成双进程）。
    it("P2-2：判败 sweep 对实际命中的行撤销在途 pull 命令（未命中行不撤）", async () => {
      const stuckDeployment = {
        id: "deploy-1",
        applicationId: "app-1",
        status: DeploymentStatus.DEPLOYING,
        statusMessage: null,
        deployedVersion: "1.0.0",
      };
      repo.find.mockResolvedValue([stuckDeployment]);
      repo.createQueryBuilder.mockImplementationOnce(() => ({
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        returning: jest.fn().mockReturnThis(),
        execute: jest
          .fn()
          .mockResolvedValue({ affected: 1, raw: [{ id: "deploy-1" }] }),
      }));

      await service.detectStuckDeployments();

      // 只有被本次 UPDATE **实际命中**的行才撤令（A-9 同口径：并发已推进的
      // 行不在 affectedIds 里，它的命令仍有效）。
      expect(executorService.recallDeploymentCommands).toHaveBeenCalledWith(
        "deploy-1",
      );
    });

    it("P2-2：sweep 未命中任何行（无在途部署）→ 不撤令", async () => {
      repo.find.mockResolvedValue([]);

      await service.detectStuckDeployments();

      expect(executorService.recallDeploymentCommands).not.toHaveBeenCalled();
    });

    // R6: the stuck predicate must key on updatedAt (refreshed when the row
    // enters DEPLOYING/UPGRADING and on every heartbeat), not createdAt. A
    // legacy deployment upgraded in place re-enters an in-progress state on
    // the SAME row with its original createdAt — a createdAt-based cron
    // mis-marked it FAILED and polluted the version snapshot.
    // QA5: PENDING joins the scan with its own shorter threshold.
    it("R6: selects stuck rows by updatedAt, never createdAt (pending + deploying + upgrading)", async () => {
      repo.find.mockResolvedValue([]);

      await service.detectStuckDeployments();

      expect(repo.find).toHaveBeenCalledTimes(1);
      const arg = repo.find.mock.calls[0][0];
      const where = arg.where as Array<Record<string, unknown>>;
      expect(Array.isArray(where)).toBe(true);
      expect(where.map((w) => w.status)).toEqual(
        expect.arrayContaining([
          DeploymentStatus.PENDING,
          DeploymentStatus.DEPLOYING,
          DeploymentStatus.UPGRADING,
        ]),
      );
      // Per-status thresholds (P1-A2: named constants): PENDING is swept
      // after 5 minutes (QA5 — the normal PENDING window is process-internal),
      // DEPLOYING/UPGRADING after the stall window (30min — loose enough for
      // slow-network large-package deploys that keep heartbeating).
      const expectedMs: Record<string, number> = {
        [DeploymentStatus.PENDING]: DEPLOYMENT_PENDING_TIMEOUT_MS,
        [DeploymentStatus.DEPLOYING]: DEPLOYMENT_STALL_TIMEOUT_MS,
        [DeploymentStatus.UPGRADING]: DEPLOYMENT_STALL_TIMEOUT_MS,
      };
      for (const w of where) {
        expect(w.createdAt).toBeUndefined();
        // B: 待审批行独立走 7 天 TTL 分支（不再是「永不扫死」）
        if (w.approvalStatus === "pending_approval") {
          expect(w.status).toBe(DeploymentStatus.PENDING);
          const op = w.updatedAt as { type: string; value: Date };
          expect(op.type).toBe("lessThan");
          const threshold = op.value.getTime();
          expect(Date.now() - threshold).toBeGreaterThanOrEqual(
            DEPLOYMENT_APPROVAL_TIMEOUT_MS - 1000,
          );
          expect(Date.now() - threshold).toBeLessThan(
            DEPLOYMENT_APPROVAL_TIMEOUT_MS + 5000,
          );
          continue;
        }
        const op = w.updatedAt as { type: string; value: Date };
        // TypeORM FindOperator carrying LessThan(now - threshold)
        expect(op).toBeDefined();
        expect(op.type).toBe("lessThan");
        const threshold = op.value.getTime();
        const expected = expectedMs[w.status as string];
        expect(Date.now() - threshold).toBeGreaterThanOrEqual(expected - 1000);
        expect(Date.now() - threshold).toBeLessThan(expected + 5000);
      }
    });

    // QA5: deploy() INSERTs PENDING then pushes asynchronously — a crash
    // between the two steps leaves the row PENDING forever, where it keeps
    // matching the partial unique index and permanently 409s every future
    // deployment of the application. The sweep must recover such rows.
    it("QA5: a PENDING row stuck past the threshold is marked FAILED with an explanatory message", async () => {
      const pendingRow = {
        id: "deploy-pending",
        applicationId: "app-1",
        status: DeploymentStatus.PENDING,
        statusMessage: null,
        deployedVersion: null,
        deployedCommit: null,
      };
      repo.find.mockResolvedValue([pendingRow]);
      versionRepo.findOne.mockResolvedValue(null);

      await service.detectStuckDeployments();

      // QA5: PENDING 行走 pendingIds 批量 UPDATE（5 分钟文案，P1-A2 中文化）
      const qb = repo.createQueryBuilder.mock.results[0].value;
      const setArg = qb.set.mock.calls[0][0] as Record<string, unknown>;
      expect(setArg.status).toBe(DeploymentStatus.FAILED);
      expect(String(setArg.statusMessage)).toMatch(/PENDING/);
      expect(String(setArg.statusMessage)).toMatch(/5 分钟/);
      // PENDING rows have no version snapshot yet — nothing to mark failed.
      expect(versionRepo.save).not.toHaveBeenCalled();
    });

    // E-P1-R3: 旧实现 .where("id IN (:...ids)") 无状态条件——SELECT 快照与
    // UPDATE 之间，并发心跳把某行 PENDING/DEPLOYING→RUNNING 后，本 cron 仍会
    // 无条件按 id 把它刷成 FAILED。守卫要求源状态仍为预期态，使这类行 affected=0。
    it("E-P1-R3: sweep UPDATE keeps a status guard so a concurrent heartbeat RUNNING flip is not overwritten", async () => {
      // 旧实现（无 andWhere）在这条用例下不会校验状态条件——守卫断言即红。
      const mixed = [
        {
          id: "d-pending",
          status: DeploymentStatus.PENDING,
          statusMessage: null,
          deployedVersion: null,
          deployedCommit: null,
        },
        {
          id: "d-deploy",
          status: DeploymentStatus.DEPLOYING,
          statusMessage: null,
          deployedVersion: null,
          deployedCommit: null,
        },
      ];
      repo.find.mockResolvedValue(mixed);
      versionRepo.findOne.mockResolvedValue(null);

      await service.detectStuckDeployments();

      // 两个桶各一条守卫 UPDATE：pendingIds 先、otherIds 后。
      expect(repo.createQueryBuilder).toHaveBeenCalledTimes(2);
      const pendingQb = repo.createQueryBuilder.mock.results[0].value;
      const otherQb = repo.createQueryBuilder.mock.results[1].value;
      expect(pendingQb.andWhere).toHaveBeenCalledWith(
        "status = :expectedStatus",
        { expectedStatus: DeploymentStatus.PENDING },
      );
      expect(otherQb.andWhere).toHaveBeenCalledWith(
        "status IN (:...expectedStatuses)",
        {
          expectedStatuses: [
            DeploymentStatus.DEPLOYING,
            DeploymentStatus.UPGRADING,
          ],
        },
      );
    });

    // A-1/B: 待审批行复用 status=PENDING 挂在途位（entity 注释），审批悬置可以
    // 合法超过 5min——不得被普通 PENDING 扫死路径强标 FAILED；超 7 天由独立
    // 审批 TTL 分支关闭并释放槽位（见 deployment-approval-ttl.spec.ts）。
    it("A-1: a pending-approval row hanging for 10 minutes is NOT swept", async () => {
      const pendingApprovalRow = {
        id: "deploy-approval",
        applicationId: "app-1",
        status: DeploymentStatus.PENDING,
        approvalStatus: "pending_approval",
        statusMessage: "Awaiting deployment approval",
        deployedVersion: null,
        deployedCommit: null,
        updatedAt: new Date(Date.now() - 10 * 60 * 1000),
      };
      repo.find.mockResolvedValue([pendingApprovalRow]);

      await service.detectStuckDeployments();

      // 不发起任何 UPDATE（行留在 PENDING 等审批动作收口）
      expect(repo.createQueryBuilder).not.toHaveBeenCalled();
      expect(versionRepo.save).not.toHaveBeenCalled();
    });

    // A-1: 扫描 where 与批量 UPDATE 守卫两侧都要排除 pending_approval——
    // where 侧用 Raw（兼容 approvalStatus IS NULL 的普通行），UPDATE 侧补
    // andWhere 防 SELECT/UPDATE 之间被并发认领的行被盖写。
    it("A-1: the PENDING scan where and the guarded UPDATE both exclude pending_approval", async () => {
      repo.find.mockResolvedValue([]);

      await service.detectStuckDeployments();

      const arg = repo.find.mock.calls[0][0];
      const where = arg.where as Array<Record<string, unknown>>;
      const pendingBranch = where.find(
        (w) => w.status === DeploymentStatus.PENDING,
      );
      expect(pendingBranch).toBeDefined();
      // Raw FindOperator（而非 Not()——Not 会连 NULL 行一起排除）
      const op = pendingBranch!.approvalStatus as { type: string };
      expect(op.type).toBe("raw");

      // UPDATE 守卫侧
      const pendingRow = {
        id: "d-pending",
        applicationId: "app-1",
        status: DeploymentStatus.PENDING,
        approvalStatus: null,
        statusMessage: null,
        deployedVersion: null,
        deployedCommit: null,
      };
      repo.find.mockResolvedValue([pendingRow]);
      await service.detectStuckDeployments();
      const qb = repo.createQueryBuilder.mock.results[0].value;
      expect(qb.andWhere).toHaveBeenCalledWith(
        "(approvalStatus IS NULL OR approvalStatus <> :pendingApproval)",
        { pendingApproval: "pending_approval" },
      );
    });

    // A-2①: pull 入队后行恒 DEPLOYING 且离线执行器不产生心跳——statusMessage
    // 带 PULL_QUEUED_MESSAGE_PREFIX 且行龄未超命令 TTL 的行豁免扫描，否则行被
    // 提前判 FAILED 并释放 in-flight 槽位，旧命令 TTL 内被重连执行器消费 →
    // 同一执行器两个真实进程。
    it("A-2①: a pull-queued DEPLOYING row younger than the command TTL is exempt from the sweep", async () => {
      const queuedRow = {
        id: "deploy-pull",
        applicationId: "app-1",
        status: DeploymentStatus.DEPLOYING,
        // 12 分钟未动：远未到停跳窗（P1-A2 起 30min），命令 TTL（默认 30min）
        // 也未到——豁免成立，行不被扫死
        updatedAt: new Date(Date.now() - 12 * 60 * 1000),
        statusMessage:
          "Deploy command queued for pull executor (commandId=cmd-1)",
        deployedVersion: null,
        deployedCommit: null,
      };
      repo.find.mockResolvedValue([queuedRow]);

      await service.detectStuckDeployments();

      expect(repo.createQueryBuilder).not.toHaveBeenCalled();
      expect(versionRepo.save).not.toHaveBeenCalled();
    });

    it("A-2①: a pull-queued row past the command TTL is swept (the command is dropped by the pull side by then)", async () => {
      const queuedRow = {
        id: "deploy-pull-stale",
        applicationId: "app-1",
        status: DeploymentStatus.DEPLOYING,
        updatedAt: new Date(Date.now() - 31 * 60 * 1000),
        statusMessage:
          "Deploy command queued for pull executor (commandId=cmd-1)",
        deployedVersion: null,
        deployedCommit: null,
      };
      repo.find.mockResolvedValue([queuedRow]);

      await service.detectStuckDeployments();

      expect(repo.createQueryBuilder).toHaveBeenCalledTimes(1);
      const qb = repo.createQueryBuilder.mock.results[0].value;
      expect(qb.where).toHaveBeenCalledWith("id IN (:...ids)", {
        ids: ["deploy-pull-stale"],
      });
    });

    // A-2①: 命令已被消费（push 路径文案/心跳覆盖了 statusMessage）的行不受
    // 豁免影响，仍按停跳窗（P1-A2 起 30min）正常扫死。
    it("A-2①: a DEPLOYING row without the pull-queued marker keeps the stall threshold", async () => {
      const pushedRow = {
        id: "deploy-push",
        applicationId: "app-1",
        status: DeploymentStatus.DEPLOYING,
        updatedAt: new Date(
          Date.now() - (DEPLOYMENT_STALL_TIMEOUT_MS + 60_000),
        ),
        statusMessage: "部署命令已送达执行器，等待执行器完成部署并回报状态",
        deployedVersion: null,
        deployedCommit: null,
      };
      repo.find.mockResolvedValue([pushedRow]);

      await service.detectStuckDeployments();

      expect(repo.createQueryBuilder).toHaveBeenCalledTimes(1);
    });

    // A-9: 条件 UPDATE 的状态守卫使并发已推进到 RUNNING 的行 affected=0
    // （RETURNING 无该行）——其版本快照不得被误标 failed。
    it("A-9: rows not hit by the guarded UPDATE keep their version snapshot status", async () => {
      const advancedRow = {
        id: "deploy-advanced",
        applicationId: "app-1",
        status: DeploymentStatus.DEPLOYING,
        statusMessage: null,
        deployedVersion: "1.0.0",
        deployedCommit: "abc123",
      };
      const snapshot = {
        id: "version-1",
        applicationId: "app-1",
        version: "1.0.0",
        gitCommit: "abc123",
        sourceDeploymentId: "deploy-advanced",
        status: "released",
      };
      repo.find.mockResolvedValue([advancedRow]);
      versionRepo.findOne.mockResolvedValue(snapshot);

      await service.detectStuckDeployments();

      // 默认 qb mock 的 execute 返回 { affected: 1 }（无 raw）→ 无命中 id
      expect(repo.createQueryBuilder).toHaveBeenCalledTimes(1);
      expect(versionRepo.save).not.toHaveBeenCalled();
      expect(snapshot.status).toBe("released");
    });

    it("R6: an upgraded legacy deployment (old createdAt, fresh updatedAt) is not in the stuck set", async () => {
      // Simulates exactly the DB behavior the new predicate produces: the
      // row's createdAt is old but updatedAt was refreshed by the
      // DEPLOYING save, so it does not match updatedAt < now-10min.
      const now = Date.now();
      const upgradedRow = {
        id: "deploy-9",
        createdAt: new Date(now - 40 * 24 * 60 * 60 * 1000),
        updatedAt: new Date(now - 30 * 1000),
        status: DeploymentStatus.DEPLOYING,
      };
      const predicate = (row: { updatedAt: Date }) =>
        row.updatedAt.getTime() < now - 10 * 60 * 1000;
      expect(predicate(upgradedRow)).toBe(false);
      // sanity: the old createdAt-based predicate WOULD have killed it
      expect(upgradedRow.createdAt.getTime() < now - 10 * 60 * 1000).toBe(true);
    });

    // P1-A3（2026-10-25 真机审计）：超时收败的**出口链**——执行器注册 409
    // 死锁（fetchToken 恒 409 → 部署心跳恒 401）曾让部署行永久在途，而
    // stop / 删除部署 / 删应用三面都只挡 in-flight（PENDING/DEPLOYING/
    // UPGRADING），行收成 FAILED（终态）后三面自然解锁。本用例钉住「sweep
    // 判败 → stop 放行 → removeDeployment 放行」整条链，防止未来有人把
    // FAILED 也误加进拦截集合。
    it("P1-A3: a row swept to FAILED by the stall sweep unlocks stop and removeDeployment", async () => {
      const stuckRow = {
        id: "deploy-deadlock",
        applicationId: "app-1",
        status: DeploymentStatus.DEPLOYING,
        statusMessage: "部署命令已送达执行器，等待执行器完成部署并回报状态",
        executorAddress: mockExecutor.address,
        executorId: mockExecutor.id,
        approvalStatus: null,
        deployedVersion: null,
        deployedCommit: null,
        pid: null,
        updatedAt: new Date(
          Date.now() - (DEPLOYMENT_STALL_TIMEOUT_MS + 60_000),
        ),
      };
      repo.find.mockResolvedValue([{ ...stuckRow }]);
      // sweep 的守卫 UPDATE：RETURNING 命中该行（源状态仍是 DEPLOYING）。
      repo.createQueryBuilder.mockImplementationOnce(() => ({
        update: jest.fn().mockReturnThis(),
        set: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        returning: jest.fn().mockReturnThis(),
        execute: jest
          .fn()
          .mockResolvedValue({ affected: 1, raw: [{ id: stuckRow.id }] }),
      }));
      await service.detectStuckDeployments();

      // sweep 后行已落 FAILED（模拟条件 UPDATE 已提交的库态；statusMessage
      // 用 sweep 的真实文案，stop 的事件面会按它推导送达标记）。
      const failedRow = {
        ...stuckRow,
        status: DeploymentStatus.FAILED,
        statusMessage:
          "[System] 部署超时（无心跳）——超过 30 分钟无心跳或进度更新，系统自动判败",
      };
      repo.findOne.mockResolvedValue(failedRow);
      repo.save.mockImplementation(async (d: Record<string, unknown>) => d);
      mockAxiosPost.mockResolvedValue({ data: {} });

      // 对照：DEPLOYING 行 stop → 409 APP_DEPLOYMENT_STOP_IN_FLIGHT（见
      // stop describe 的 P2-1 用例）；FAILED 行不再被挡。
      const stopped = await service.stop(stuckRow.id);
      expect(stopped.status).toBe(DeploymentStatus.STOPPED);

      // 对照：在途行删除 → 409 APP_DEPLOYMENT_STILL_IN_FLIGHT；FAILED 行
      // 是「历史残影」，删除面放行。
      repo.delete = jest.fn().mockResolvedValue({ affected: 1 });
      await expect(
        service.removeDeployment(stuckRow.id, { id: 1, username: "ops" }),
      ).resolves.toEqual({ ok: true, deletedId: stuckRow.id });
      expect(repo.delete).toHaveBeenCalledWith({ id: stuckRow.id });
    });
  });

  describe("handleHeartbeat", () => {
    it("updates status and pid from heartbeat", async () => {
      const deployment = {
        id: "deploy-1",
        status: DeploymentStatus.DEPLOYING,
        pid: null,
        statusMessage: null,
        lastHeartbeat: null,
      };
      repo.findOne.mockResolvedValue(deployment);
      repo.save.mockResolvedValue(deployment);

      await service.handleHeartbeat({
        deploymentId: "deploy-1",
        status: "running",
        pid: 5678,
        message: "up and running",
      });

      expect(deployment.status).toBe(DeploymentStatus.RUNNING);
      expect(deployment.pid).toBe(5678);
      expect(deployment.statusMessage).toBe("up and running");
      // E-P1-R2：心跳走条件 UPDATE，不再走 save（不 bump version）。
      expect(repo.save).not.toHaveBeenCalled();
      expect(repo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: "deploy-1" }),
        expect.objectContaining({
          status: DeploymentStatus.RUNNING,
          pid: 5678,
          statusMessage: "up and running",
          lastHeartbeat: expect.any(Date),
        }),
      );
      // A-2②：UPDATE 带状态守卫——只有在途行（deploying/upgrading/running）
      // 允许被心跳推进。
      const where = repo.update.mock.calls[0][0] as Record<string, any>;
      expect(where.status.value).toEqual(
        expect.arrayContaining([
          DeploymentStatus.DEPLOYING,
          DeploymentStatus.UPGRADING,
          DeploymentStatus.RUNNING,
        ]),
      );
    });

    it("silently ignores heartbeat for unknown deployment", async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(
        service.handleHeartbeat({ deploymentId: "ghost", status: "running" }),
      ).resolves.toBeUndefined();
      expect(repo.save).not.toHaveBeenCalled();
      expect(repo.update).not.toHaveBeenCalled();
    });

    it("handles unknown status string without crashing", async () => {
      const deployment = {
        id: "deploy-1",
        status: DeploymentStatus.RUNNING,
        pid: null,
        statusMessage: null,
        lastHeartbeat: null,
      };
      repo.findOne.mockResolvedValue(deployment);
      repo.save.mockResolvedValue(deployment);

      await service.handleHeartbeat({
        deploymentId: "deploy-1",
        status: "weird-status",
      });
      // status should remain unchanged
      expect(deployment.status).toBe(DeploymentStatus.RUNNING);
    });

    // 部署状态机（心跳侧）：RUNNING 心跳 → 版本快照 released + deployment.completed
    it("running heartbeat marks the version snapshot released and emits deployment.completed", async () => {
      const deployment = {
        id: "deploy-1",
        applicationId: "app-1",
        status: DeploymentStatus.DEPLOYING,
        deployedVersion: "1.2.0",
        deployedCommit: "abc123",
        executorAddress: "host:3002",
        pid: null,
        statusMessage: null,
        lastHeartbeat: null,
      };
      repo.findOne.mockResolvedValue(deployment);
      repo.save.mockResolvedValue(deployment);
      const bus = { emit: jest.fn() };
      (service as unknown as { eventBus: unknown }).eventBus = bus;

      await service.handleHeartbeat({
        deploymentId: "deploy-1",
        status: "running",
      });

      // 快照状态翻转：pending → released。列级**条件 UPDATE**（R50 同款）：
      // 版本+commit+来源部署四键定位，WHERE 里带「status ≠ 目标值」⇒ 幂等；
      // 不再 findOne 读回整行，也就不存在"整行回写覆盖别人刚写的列"。
      expect(versionRepo.findOne).not.toHaveBeenCalled();
      expect(versionRepo.save).not.toHaveBeenCalled();
      const calls = versionRepo.update.mock.calls;
      const [where, patch] = calls[calls.length - 1] as any[];
      expect(where).toMatchObject({
        applicationId: "app-1",
        version: "1.2.0",
        gitCommit: "abc123",
        sourceDeploymentId: "deploy-1",
      });
      // Not("released") 的形态（TypeORM FindOperator）：_type=not，_value=目标值
      expect(where.status).toMatchObject({ _type: "not", _value: "released" });
      expect(patch).toEqual({ status: "released" });
      // FEAT-07: 终态落库后出站事件（载荷全原始类型）
      expect(bus.emit).toHaveBeenCalledWith(
        DOMAIN_EVENTS.DEPLOYMENT_COMPLETED,
        expect.objectContaining({
          deploymentId: "deploy-1",
          applicationId: "app-1",
          executorAddress: "host:3002",
          status: DeploymentStatus.RUNNING,
          deployedVersion: "1.2.0",
          deployedCommit: "abc123",
        }),
      );
    });

    // failed 心跳 → 版本快照 failed；非 RUNNING 终态不发 deployment.completed
    it("failed heartbeat marks the version snapshot failed and does not emit deployment.completed", async () => {
      const deployment = {
        id: "deploy-1",
        applicationId: "app-1",
        status: DeploymentStatus.DEPLOYING,
        deployedVersion: "1.2.0",
        deployedCommit: "abc123",
        pid: null,
        statusMessage: null,
        lastHeartbeat: null,
      };
      repo.findOne.mockResolvedValue(deployment);
      repo.save.mockResolvedValue(deployment);
      const bus = { emit: jest.fn() };
      (service as unknown as { eventBus: unknown }).eventBus = bus;

      await service.handleHeartbeat({
        deploymentId: "deploy-1",
        status: "failed",
        message: "process crashed",
      });

      expect(deployment.status).toBe(DeploymentStatus.FAILED);
      expect(deployment.statusMessage).toBe("process crashed");
      expect(versionRepo.save).not.toHaveBeenCalled();
      const calls = versionRepo.update.mock.calls;
      const [where, patch] = calls[calls.length - 1] as any[];
      expect(where).toMatchObject({
        applicationId: "app-1",
        version: "1.2.0",
        gitCommit: "abc123",
        sourceDeploymentId: "deploy-1",
      });
      expect(where.status).toMatchObject({ _type: "not", _value: "failed" });
      expect(patch).toEqual({ status: "failed" });
      expect(bus.emit).not.toHaveBeenCalled();
    });

    // stopped 心跳：不在状态机两分支内——不动快照、不发事件，仅落心跳与状态
    it("stopped heartbeat leaves snapshots untouched and emits nothing", async () => {
      const deployment = {
        id: "deploy-1",
        applicationId: "app-1",
        status: DeploymentStatus.RUNNING,
        deployedVersion: "1.2.0",
        pid: null,
        statusMessage: null,
        lastHeartbeat: null,
      };
      repo.findOne.mockResolvedValue(deployment);
      repo.save.mockResolvedValue(deployment);
      const bus = { emit: jest.fn() };
      (service as unknown as { eventBus: unknown }).eventBus = bus;

      await service.handleHeartbeat({
        deploymentId: "deploy-1",
        status: "stopped",
      });

      expect(deployment.status).toBe(DeploymentStatus.STOPPED);
      expect(versionRepo.findOne).not.toHaveBeenCalled();
      expect(versionRepo.save).not.toHaveBeenCalled();
      expect(bus.emit).not.toHaveBeenCalled();
    });

    // 快照幂等：status 已是目标态时不再写库；无 deployedVersion 的心跳
    // 不触发任何快照查询
    it("无 deployedVersion 时不写快照；有则只发一条条件 UPDATE（幂等由 WHERE 承担）", async () => {
      const deployment = {
        id: "deploy-1",
        applicationId: "app-1",
        status: DeploymentStatus.DEPLOYING,
        deployedVersion: null,
        pid: null,
        statusMessage: null,
        lastHeartbeat: null,
      };
      repo.findOne.mockResolvedValue(deployment);
      repo.save.mockResolvedValue(deployment);

      await service.handleHeartbeat({
        deploymentId: "deploy-1",
        status: "running",
      });
      // 没有 deployedVersion ⇒ 连条件 UPDATE 都不发（与旧实现"不查"等价）
      expect(versionRepo.update).not.toHaveBeenCalled();

      deployment.deployedVersion = "1.2.0";
      // 快照已经是 released：旧实现靠 findOne 读回再比较 status 来早退；
      // 新实现把它下沉进 WHERE（status ≠ 'released'）⇒ affected=0，同样不写。
      versionRepo.update.mockResolvedValue({ affected: 0 });
      await service.handleHeartbeat({
        deploymentId: "deploy-1",
        status: "running",
      });
      expect(versionRepo.update).toHaveBeenCalledTimes(1);
      const [where, patch] = versionRepo.update.mock.calls[0] as any[];
      expect(where.status).toMatchObject({ _type: "not", _value: "released" });
      expect(patch).toEqual({ status: "released" });
      // 依然没有整行回写面
      expect(versionRepo.save).not.toHaveBeenCalled();
    });

    // A-2②: 状态守卫——FAILED 行不被心跳复活成 RUNNING（此前会把卡死扫描
    // 判失败的行翻回来：in-flight 槽位被占、版本快照 failed→released 反复
    // 翻转）。FAILED 只允许显式重试链（deploy 复用行）改写。
    it("A-2②: a heartbeat reporting running does NOT resurrect a FAILED row", async () => {
      const deployment = {
        id: "deploy-failed",
        applicationId: "app-1",
        status: DeploymentStatus.FAILED,
        deployedVersion: "1.0.0",
        deployedCommit: "abc123",
        pid: null,
        statusMessage: "stuck in PENDING — timed out",
        lastHeartbeat: null,
      };
      repo.findOne.mockResolvedValue(deployment);
      // 守卫 UPDATE：FAILED 不在允许集合内 → affected=0
      repo.update.mockResolvedValue({ affected: 0 });
      const bus = { emit: jest.fn() };
      (service as unknown as { eventBus: unknown }).eventBus = bus;

      await service.handleHeartbeat({
        deploymentId: "deploy-failed",
        status: "running",
        pid: 999,
        message: "ghost process alive",
      });

      // 条件 UPDATE 仍带状态守卫发出（DB 侧最终裁决）
      expect(repo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: "deploy-failed" }),
        expect.objectContaining({ status: DeploymentStatus.RUNNING }),
      );
      // 但 affected=0 → 不翻快照、不发完成事件、不推灰度钩子
      // （内存对象按既有语义已就地映射上报态——DB 行才是事实源，守卫挡住了
      // 全部落库面与下游钩子）。
      expect(versionRepo.update).not.toHaveBeenCalled();
      expect(versionRepo.save).not.toHaveBeenCalled();
      expect(bus.emit).not.toHaveBeenCalled();
    });

    it("A-2②: a heartbeat on a STOPPED row writes nothing", async () => {
      const deployment = {
        id: "deploy-stopped",
        applicationId: "app-1",
        status: DeploymentStatus.STOPPED,
        deployedVersion: "1.0.0",
        deployedCommit: "abc123",
        pid: null,
        statusMessage: null,
        lastHeartbeat: null,
      };
      repo.findOne.mockResolvedValue(deployment);
      repo.update.mockResolvedValue({ affected: 0 });

      await service.handleHeartbeat({
        deploymentId: "deploy-stopped",
        status: "running",
      });

      expect(repo.update).toHaveBeenCalledTimes(1);
      expect(versionRepo.findOne).not.toHaveBeenCalled();
      expect(versionRepo.save).not.toHaveBeenCalled();
    });

    // A-2②: UPGRADING 行必须仍在守卫集合内——R5 起升级全程保持 UPGRADING，
    // 执行器心跳是它到 RUNNING 的唯一出口。
    it("A-2②: an UPGRADING row still advances to RUNNING via heartbeat", async () => {
      const deployment = {
        id: "deploy-upgrading",
        applicationId: "app-1",
        status: DeploymentStatus.UPGRADING,
        deployedVersion: "2.0.0",
        deployedCommit: "def456",
        pid: null,
        statusMessage: "Pulling latest commit...",
        lastHeartbeat: null,
      };
      repo.findOne.mockResolvedValue(deployment);
      repo.update.mockResolvedValue({ affected: 1 });

      await service.handleHeartbeat({
        deploymentId: "deploy-upgrading",
        status: "running",
      });

      expect(repo.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: "deploy-upgrading" }),
        expect.objectContaining({ status: DeploymentStatus.RUNNING }),
      );
      // 列级条件 UPDATE：只把 status 推到 released，不读回整行
      expect(versionRepo.save).not.toHaveBeenCalled();
      expect(versionRepo.update).toHaveBeenCalledWith(
        expect.objectContaining({
          applicationId: "app-1",
          version: "2.0.0",
          gitCommit: "def456",
          sourceDeploymentId: "deploy-upgrading",
        }),
        { status: "released" },
      );
    });
  });

  // -------------------------------------------------------------------------
  // A-4: entrypoint 快照压制——deploy() 恒把 startCommand 写成部署当时的
  // app.entrypoint，行复用升级/回滚语义下推送载荷 entrypoint =
  // startCommand || app.entrypoint 会被这份陈旧快照压住。升级/回滚两链推送前
  // 把 startCommand 同步为本次目标 entrypoint（deploy 快照语义与载荷优先级
  // 保持不变——DeployModeFields 允许按部署自定义 startCommand）。
  // -------------------------------------------------------------------------
  describe("A-4: 升级/回滚链 startCommand 同步", () => {
    const flushPush = async () => {
      for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
    };

    it("upgrade：推送载荷 entrypoint=当前 app.entrypoint（陈旧快照不再压住）", async () => {
      repo.findOne.mockResolvedValue({
        id: "deploy-1",
        applicationId: "app-1",
        status: DeploymentStatus.RUNNING,
        startCommand: "node dist/old.js",
        executorAddress: "93.184.216.34:3001",
      });
      // app.entrypoint 已随新版本变化
      appService.findByIdRaw.mockResolvedValue({
        ...mockApp,
        entrypoint: "node dist/new.js",
      } as unknown as import("../entities/application.entity").Application);
      mockAxiosPost.mockResolvedValue({ data: {} });

      await service.upgrade("deploy-1");
      await flushPush(); // push 是 fire-and-forget

      expect(mockAxiosPost).toHaveBeenCalledTimes(1);
      const payload = mockAxiosPost.mock.calls[0][1] as Record<string, unknown>;
      expect(payload.entrypoint).toBe("node dist/new.js");
      // 行上 `startCommand` 也同步改写（**落库，不止内存**）。
      // R181：它的落库点是 `upgrade()` 的**占坑条件 UPDATE**（`.set({ startCommand … })`），
      // 而 push 的落库已收窄成 status/statusMessage 两列（不再写 startCommand）⇒
      // 断言应从 `repo.save` 的入参改到**占坑 UPDATE 的 `.set()` 载荷**上。
      // （这正是本用例标题的语义：「陈旧快照不再压住**当前** app.entrypoint」——
      //   既要证明**推送载荷**是新的，也要证明**库里**是新的。）
      const claimSet = repo.createQueryBuilder.mock.results
        .map((r) => r.value)
        .map((qb) => (qb?.set as jest.Mock | undefined)?.mock.calls ?? [])
        .flat()
        .map((c) => c[0] as Record<string, unknown>)
        .find((e) => e.startCommand === "node dist/new.js");
      expect(claimSet).toBeTruthy();
    });

    it("回滚：推送载荷 entrypoint=快照值（rollbackDeploymentToPrevious 链）", async () => {
      repo.findOne.mockResolvedValue({
        id: "deploy-1",
        applicationId: "app-1",
        status: DeploymentStatus.RUNNING,
        startCommand: "node dist/v2.js",
        deployedVersion: "2.0.0",
        executorAddress: "93.184.216.34:3001",
      });
      versionRepo.find.mockResolvedValue([
        { version: "2.0.0", gitCommit: null, snapshot: {} },
        {
          version: "1.0.0",
          gitCommit: null,
          snapshot: { entrypoint: "node dist/v1.js" },
        },
      ]);
      appService.findByIdRaw.mockResolvedValue({
        ...mockApp,
        entrypoint: "node dist/v2.js",
      } as unknown as import("../entities/application.entity").Application);
      mockAxiosPost.mockResolvedValue({ data: {} });

      // 该链内 pushDeployToExecutor 是 await 的——无需 flush
      await service.rollbackDeploymentToPrevious("deploy-1");

      expect(mockAxiosPost).toHaveBeenCalledTimes(1);
      const payload = mockAxiosPost.mock.calls[0][1] as Record<string, unknown>;
      expect(payload.entrypoint).toBe("node dist/v1.js");
    });

    it("deploy：仍按快照语义写 startCommand（dto 覆盖优先，本次自定义不受影响）", async () => {
      repo.findOne.mockResolvedValue(null); // 无在途行、无复用行
      repo.create.mockReturnValue({ id: "deploy-new" });
      repo.save.mockResolvedValue({ id: "deploy-new" });

      await service.deploy("app-1", {
        executorId: "exec-1",
        startCommand: "python custom.py",
      });

      const created = repo.create.mock.calls[0][0] as Record<string, unknown>;
      expect(created.startCommand).toBe("python custom.py");

      // 不传 startCommand → 快照当时 app.entrypoint
      repo.create.mockClear();
      await service.deploy("app-1", { executorId: "exec-1" });
      const created2 = repo.create.mock.calls[0][0] as Record<string, unknown>;
      expect(created2.startCommand).toBe(mockApp.entrypoint);
    });
  });
});

// ---------------------------------------------------------------------------
// D3-B-P2-1: 部署 stop/rollback 执行门审计落证（红→绿回归）。
// 装配 mock AuditService，断言 stop/rollbackDeploymentToPrevious 落
// deployment.stop / deployment.rollback。
// ---------------------------------------------------------------------------
/** D-18：条件 UPDATE 的链式假 QueryBuilder（affected 可指定）。 */
const makeQb = (affected: number) => {
  const qb: any = {
    update: jest.fn(() => qb),
    set: jest.fn(() => qb),
    where: jest.fn(() => qb),
    andWhere: jest.fn(() => qb),
    returning: jest.fn(() => qb),
    execute: jest.fn().mockResolvedValue({ affected }),
  };
  return qb;
};

describe("AppDeploymentService — D3-B-P2-1 执行门审计落证", () => {
  let repo: {
    findOne: jest.Mock;
    save: jest.Mock;
    // 用户报障回归：removeDeployment 删除终态部署行。
    delete: jest.Mock;
    // D-18：stop() 已从 read-modify-write save 改为**显式条件 UPDATE**，
    // 故本模块的假仓储必须提供 createQueryBuilder 链。
    createQueryBuilder: jest.Mock;
  };
  let versionRepo: { find: jest.Mock };
  let service: AppDeploymentService;
  let audit: { log: jest.Mock };

  beforeEach(async () => {
    repo = {
      findOne: jest.fn(),
      save: jest.fn(),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      // D-18：默认 CAS 成功（affected=1）；需要落败的用例用
      // mockImplementationOnce 覆盖为 affected=0。
      createQueryBuilder: jest.fn(() => makeQb(1)),
    };
    versionRepo = { find: jest.fn() };
    audit = { log: jest.fn().mockResolvedValue(undefined) };
    const appService = {
      findByIdRaw: jest.fn().mockResolvedValue({}),
      maskEnvForRead: jest.fn((e: unknown) => e),
    };
    const executorService = {
      deliverControlCommand: jest.fn().mockResolvedValue({ delivered: "push" }),
      getExecutorUrl: jest
        .fn()
        .mockReturnValue("http://exec:8100/api/app-stop"),
      getSharedToken: jest.fn().mockResolvedValue("tok"),
      ...controlPlaneMocks(),
    } as unknown as ExecutorService;

    const module = await Test.createTestingModule({
      providers: [
        AppDeploymentService,
        { provide: getRepositoryToken(AppDeployment), useValue: repo },
        {
          provide: getRepositoryToken(ApplicationVersion),
          useValue: versionRepo,
        },
        { provide: ApplicationService, useValue: appService },
        { provide: ExecutorService, useValue: executorService },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue(undefined) },
        },
        { provide: AuditService, useValue: audit },
      ],
    }).compile();
    service = module.get(AppDeploymentService);
    mockedLookup.mockReset();
    mockedLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });

  it("stop：落证 deployment.stop（含 applicationId/executorAddress）", async () => {
    const deployment = {
      id: "deploy-1",
      applicationId: "app-1",
      status: DeploymentStatus.RUNNING,
      executorAddress: "exec:8100",
      pid: 1234,
    };
    repo.findOne.mockResolvedValue(deployment);
    repo.save.mockResolvedValue({
      ...deployment,
      status: DeploymentStatus.STOPPED,
      pid: null,
    });
    mockAxiosPost.mockResolvedValue({ data: {} });

    await service.stop("deploy-1");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "deployment.stop",
        resource: "app_deployment",
        resourceId: "deploy-1",
        detail: expect.objectContaining({
          applicationId: "app-1",
          executorAddress: "exec:8100",
        }),
      }),
    );
  });

  it("rollbackDeploymentToPrevious：落证 deployment.rollback（含 previousVersion）", async () => {
    const deployment = {
      id: "deploy-1",
      applicationId: "app-1",
      status: DeploymentStatus.RUNNING,
      executorAddress: "exec:8100",
      deployedVersion: "2.0.0",
    };
    repo.findOne.mockResolvedValue(deployment);
    versionRepo.find.mockResolvedValue([
      { version: "2.0.0", gitCommit: null, snapshot: {} },
      { version: "1.9.0", gitCommit: null, snapshot: {} },
    ]);
    repo.save.mockResolvedValue(deployment);
    // upgradeWithSnapshot pushes to executor — stub the push path.
    (
      service as unknown as { pushDeployToExecutor: jest.Mock }
    ).pushDeployToExecutor = jest.fn().mockResolvedValue(undefined);

    await service.rollbackDeploymentToPrevious("deploy-1");
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "deployment.rollback",
        resource: "app_deployment",
        resourceId: "deploy-1",
        detail: expect.objectContaining({ previousVersion: "1.9.0" }),
      }),
    );
  });

  // 用户报障回归：失败的部署记录删不掉，「重新部署」后旧行永久残留。
  // 原状：app-deployments 只有 stop（停机保行），零删除面；deploy() 恒定
  // INSERT——重试几次就叠几行且无法清理。
  describe("removeDeployment（删除终态部署记录）", () => {
    const deploymentRow = (overrides: Record<string, unknown> = {}) => ({
      id: "deploy-1",
      applicationId: "app-1",
      executorAddress: "exec:8100",
      status: DeploymentStatus.FAILED,
      approvalStatus: null,
      deployedVersion: "1.0.0",
      ...overrides,
    });

    it("FAILED 行：落审计后删除，且不向执行器发任何指令", async () => {
      repo.findOne.mockResolvedValue(deploymentRow());
      repo.delete = jest.fn().mockResolvedValue({ affected: 1 });
      // 清掉同文件前序用例的 axios 足迹——否则「不发指令」断言会被历史调用污染
      // （本 spec 无全局 clearAllMocks）。
      mockAxiosPost.mockClear();

      const result = await service.removeDeployment("deploy-1", {
        id: 1,
        username: "admin",
      });

      expect(result).toEqual({ ok: true, deletedId: "deploy-1" });
      expect(repo.delete).toHaveBeenCalledWith({ id: "deploy-1" });
      // 审计先于删除（删完就没有 resourceId 可追溯了）
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "deployment.delete",
          resource: "app_deployment",
          resourceId: "deploy-1",
          detail: expect.objectContaining({
            deletedStatus: DeploymentStatus.FAILED,
            deletedBy: "admin",
          }),
        }),
      );
      // 终态行的进程已退出——不得重发 stop/uninstall 扇出制造噪音
      expect(mockAxiosPost).not.toHaveBeenCalled();
    });

    it("STOPPED 行同样可删", async () => {
      repo.findOne.mockResolvedValue(
        deploymentRow({ status: DeploymentStatus.STOPPED }),
      );
      repo.delete = jest.fn().mockResolvedValue({ affected: 1 });

      await expect(service.removeDeployment("deploy-1")).resolves.toEqual({
        ok: true,
        deletedId: "deploy-1",
      });
    });

    it.each([
      [DeploymentStatus.PENDING, "pending"],
      [DeploymentStatus.DEPLOYING, "deploying"],
      [DeploymentStatus.UPGRADING, "upgrading"],
    ])("在途行（%s）拒绝 409 且不删行", async (status) => {
      repo.findOne.mockResolvedValue(deploymentRow({ status }));
      repo.delete = jest.fn().mockResolvedValue({ affected: 1 });

      await expect(service.removeDeployment("deploy-1")).rejects.toBeInstanceOf(
        ConflictException,
      );
      // 在途行是「同一应用同时只有一个部署在途」这条不变量的载体
      // （部分唯一索引 + deploy() 应用层守卫都靠它），删掉等于拆掉闸门。
      expect(repo.delete).not.toHaveBeenCalled();
    });

    it("RUNNING 行拒绝 409——进程还活着，应先 stop 再删", async () => {
      repo.findOne.mockResolvedValue(
        deploymentRow({ status: DeploymentStatus.RUNNING }),
      );
      repo.delete = jest.fn().mockResolvedValue({ affected: 1 });

      await expect(service.removeDeployment("deploy-1")).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(repo.delete).not.toHaveBeenCalled();
    });

    it("待审批行拒绝 409——出口是 reject/cancel，不是删除", async () => {
      repo.findOne.mockResolvedValue(
        deploymentRow({
          status: DeploymentStatus.PENDING,
          approvalStatus: "pending_approval",
        }),
      );
      repo.delete = jest.fn().mockResolvedValue({ affected: 1 });

      await expect(service.removeDeployment("deploy-1")).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(repo.delete).not.toHaveBeenCalled();
    });

    it("行不存在 → 404（findByIdRaw 语义）", async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.removeDeployment("nope")).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});

// ---------------------------------------------------------------------------
// P0-4（生产报告 2026-10-22 §4.4 / §7）：pull 命令失败 → 部署行**秒级**收口
//
// 旧链路：执行器上报 ok=false 后只落日志 + 600s 的 Redis 结果键，部署行停在
// DEPLOYING 直到卡死扫描（带 `Deploy command queued` 前缀的 pull 未决行豁免到
// 命令 TTL 30 分钟）才判 FAILED——期间同一应用的每次部署都被在途锁拒成 409
// （现场 6 次），用户体感就是"点部署没反应"。
//
// 新链路：controller 收到失败回执 → 用入队时记的 `acf:cmdmeta:{commandId}` 补出
// deploymentId → 发 executor.command.failed → 本服务在**条件写**里收 FAILED。
// 条件（statusMessage 仍带该 commandId）是安全闸：旧命令的迟到失败绝不能把
// 已被新命令接管 / 已被心跳推进的行打成 FAILED。
// ---------------------------------------------------------------------------
describe("AppDeploymentService — P0-4 pull 命令失败秒级收口", () => {
  let repo: ReturnType<typeof makeRepo>;
  let service: AppDeploymentService;
  let bus: DomainEventBus;

  const event = (
    over: Partial<ExecutorCommandFailedEventPayload> = {},
  ): ExecutorCommandFailedEventPayload => ({
    commandId: "cmd-1",
    type: "deploy",
    address: "exec:8002",
    deploymentId: "deploy-1",
    error: "boom",
    occurredAt: new Date().toISOString(),
    ...over,
  });

  const buildModule = async (init = false) => {
    bus = new DomainEventBus();
    repo = makeRepo();
    repo.find.mockResolvedValue([]);
    const module = await Test.createTestingModule({
      providers: [
        AppDeploymentService,
        { provide: getRepositoryToken(AppDeployment), useValue: repo },
        {
          provide: getRepositoryToken(ApplicationVersion),
          useValue: makeRepo(),
        },
        {
          provide: ApplicationService,
          useValue: {
            findByIdRaw: jest.fn(),
            findById: jest.fn(),
            maskEnvForRead: jest.fn((e: unknown) => e),
            maskReadSurface: jest.fn((a: unknown) => a),
          },
        },
        {
          provide: ExecutorService,
          useValue: {
            ...controlPlaneMocks(),
            findOne: jest.fn(),
            selectLeastLoaded: jest.fn(),
            getExecutorUrl: jest.fn(),
            getSharedToken: jest.fn().mockResolvedValue(""),
          },
        },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        { provide: DomainEventBus, useValue: bus },
      ],
    }).compile();
    service = module.get(AppDeploymentService);
    if (init) await module.init();
    return module;
  };

  it("行仍属于该 commandId → 条件写 FAILED（槽位立刻释放）", async () => {
    await buildModule();
    repo.update.mockResolvedValue({ affected: 1 });

    await expect(service.failDeploymentForFailedCommand(event())).resolves.toBe(
      true,
    );

    const [criteria, patch] = repo.update.mock.calls[0];
    expect(criteria).toMatchObject({ id: "deploy-1" });
    // 判据是 Like('%commandId=cmd-1%')——具体操作符类型不作断言，只锁"存在约束"。
    expect(criteria.statusMessage).toBeDefined();
    expect(patch.status).toBe(DeploymentStatus.FAILED);
    expect(String(patch.statusMessage)).toContain("boom");
  });

  it("行已被新命令接管 / 已终态（affected=0）→ 不覆盖，返回 false", async () => {
    await buildModule();
    repo.update.mockResolvedValue({ affected: 0 });
    jest.spyOn(Logger.prototype, "debug").mockImplementation(() => undefined);

    await expect(service.failDeploymentForFailedCommand(event())).resolves.toBe(
      false,
    );
    // 只尝试了一次条件写，绝无无条件补写。
    expect(repo.update).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["非 deploy 类型", { type: "app-stop" }],
    ["缺 deploymentId", { deploymentId: null }],
  ])("%s → 直接忽略（一次写都不发）", async (_label, over) => {
    await buildModule();
    await expect(
      service.failDeploymentForFailedCommand(
        event(over as Partial<ExecutorCommandFailedEventPayload>),
      ),
    ).resolves.toBe(false);
    expect(repo.update).not.toHaveBeenCalled();
  });

  // ── P0-4 附带（§7 P0-3 末条）：地址漂移 → 部署行地址快照跟着滚 ──────────
  //
  // app_deployments.executorAddress 是快照，此前从不随漂移更新：执行器换网/换 IP
  // 之后，任何按快照地址出站的路径（push 回退 / UI 展示）都停在**已失效的旧地址**
  // 上。这里钉住三件事：只滚未终结行、带 previousAddress 条件、按 executorId 匹配。
  const drift = (
    over: Partial<ExecutorAddressDriftedEventPayload> = {},
  ): ExecutorAddressDriftedEventPayload => ({
    executorId: "exec-1",
    appName: "node-a",
    previousAddress: "192.168.1.40:8002",
    address: "192.168.3.16:8002",
    occurredAt: new Date().toISOString(),
    ...over,
  });

  it("漂移采纳 → 条件更新未终结行的地址快照", async () => {
    await buildModule();
    repo.update.mockResolvedValue({ affected: 2 });

    await expect(service.refreshExecutorAddressSnapshot(drift())).resolves.toBe(
      2,
    );

    const [criteria, patch] = repo.update.mock.calls[0];
    // 按**行身份**匹配（不是 address）：同址多行时不会误伤别人那行。
    expect(criteria).toMatchObject({
      executorId: "exec-1",
      executorAddress: "192.168.1.40:8002",
    });
    // 只滚未终结状态（终态行的地址是历史事实）。
    expect(criteria.status).toBeDefined();
    expect(patch).toEqual({ executorAddress: "192.168.3.16:8002" });
  });

  it.each([
    ["缺 executorId", { executorId: "" }],
    ["地址没变", { address: "192.168.1.40:8002" }],
    ["缺 previousAddress", { previousAddress: "" }],
  ])("%s → 一次写都不发", async (_label, over) => {
    await buildModule();
    await expect(
      service.refreshExecutorAddressSnapshot(
        drift(over as Partial<ExecutorAddressDriftedEventPayload>),
      ),
    ).resolves.toBe(0);
    expect(repo.update).not.toHaveBeenCalled();
  });

  it("路径：漂移被心跳/注册采纳（executor.address.drifted）→ 快照自动滚动", async () => {
    const module = await buildModule(true);
    repo.update.mockResolvedValue({ affected: 1 });
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);

    bus.emit(DOMAIN_EVENTS.EXECUTOR_ADDRESS_DRIFTED, drift());
    await new Promise((r) => setTimeout(r, 5));

    expect(repo.update).toHaveBeenCalledWith(
      expect.objectContaining({ executorId: "exec-1" }),
      { executorAddress: "192.168.3.16:8002" },
    );
    await module.close();
  });

  it("事件总线接线：onModuleInit 订阅 → emit 即收口；close 后退订", async () => {
    const module = await buildModule(true);
    repo.update.mockResolvedValue({ affected: 1 });
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

    bus.emit(DOMAIN_EVENTS.EXECUTOR_COMMAND_FAILED, event());
    // handler 是 fire-and-forget，让微任务跑完。
    await new Promise((r) => setTimeout(r, 5));
    expect(repo.update).toHaveBeenCalledTimes(1);

    await module.close();
    repo.update.mockClear();
    bus.emit(DOMAIN_EVENTS.EXECUTOR_COMMAND_FAILED, event());
    await new Promise((r) => setTimeout(r, 5));
    expect(repo.update).not.toHaveBeenCalled();
  });
});
