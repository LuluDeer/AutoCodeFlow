import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { ConflictException, ForbiddenException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { AppDeploymentService } from "../app-deployment.service";
import {
  AppDeployment,
  DeploymentStatus,
  DeploymentApprovalStatus,
} from "../entities/app-deployment.entity";
import { ApplicationVersion } from "../entities/application-version.entity";
import { ApplicationService } from "../application.service";
import { ExecutorService } from "../../executor/executor.service";
// ARCH-33（ADR-016）：控制面 pull 通道的测试替身（默认 push）
import { controlPlaneMocks } from "../../../common/testing/control-plane-mocks";
import { AuditService } from "../../audit/audit.service";

// Mock axios to avoid real HTTP calls (same as app-deployment.service.spec).
jest.mock("axios", () => ({
  __esModule: true,
  default: { post: jest.fn().mockResolvedValue({ data: {} }) },
}));
import axios from "axios";
const mockAxiosPost = axios.post as jest.Mock;
// R8: pushDeployToExecutor runs assertSafeExecutorUrl (node:dns/promises).
jest.mock("node:dns/promises", () => ({ lookup: jest.fn() }));
import { lookup } from "node:dns/promises";
const mockedLookup = lookup as unknown as jest.Mock;

const flush = () => new Promise((r) => setTimeout(r, 0));

const makeRepo = (overrides: Partial<Record<string, jest.Mock>> = {}) => ({
  find: jest.fn(),
  findOne: jest.fn(),
  findAndCount: jest.fn().mockResolvedValue([[], 0]),
  create: jest.fn((d: any) => ({ ...d, id: d.id ?? "deploy-1" })),
  save: jest.fn((e: any) => Promise.resolve({ ...e, id: e.id ?? "deploy-1" })),
  update: jest.fn().mockResolvedValue({ affected: 1 }),
  // R181：`pushDeployToExecutor` 的落库已从整行 `save()` 改成**窄列条件 UPDATE**
  // （`status`/`statusMessage`/`version`，`affected===0` ⇒ 409）。本 mock 原先**缺**
  // `createQueryBuilder` ⇒ 调用即 `TypeError`，被 push 的 `.catch()` 吞掉
  // ⇒ 表现为「`mockAxiosPost` 从未被调用」这种**与真实原因无关**的失败。
  createQueryBuilder: jest.fn(() => {
    const qb: any = {
      update: jest.fn(() => qb),
      set: jest.fn(() => qb),
      where: jest.fn(() => qb),
      andWhere: jest.fn(() => qb),
      returning: jest.fn(() => qb),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    return qb;
  }),
  ...overrides,
});

const requester = { id: 1, name: "alice" };
const approver = { id: 2, name: "bob" };

const makeApp = (approvalRequired: boolean) => ({
  id: "app-1",
  name: "my-app",
  gitRepo: "https://github.com/org/repo",
  gitBranch: "main",
  runtime: "node",
  entrypoint: "node dist/main.js",
  version: "1.0.0",
  env: { NODE_ENV: "production" },
  approvalRequired,
});

const makePendingRow = (overrides: Record<string, any> = {}) => ({
  id: "deploy-1",
  applicationId: "app-1",
  executorId: "exec-1",
  executorAddress: "executor:3001",
  runMode: "daemon",
  status: DeploymentStatus.PENDING,
  approvalStatus: DeploymentApprovalStatus.PENDING_APPROVAL,
  approvalMeta: {
    requestedBy: requester.id,
    requestedByName: requester.name,
    requestedAt: "2026-09-08T00:00:00.000Z",
  },
  statusMessage: "Awaiting deployment approval",
  ...overrides,
});

describe("AppDeploymentService — DEP-04 审批流", () => {
  let service: AppDeploymentService;
  let repo: ReturnType<typeof makeRepo>;
  let appService: any;
  let executorService: any;
  let audit: { log: jest.Mock };

  beforeEach(async () => {
    repo = makeRepo();
    appService = {
      findById: jest.fn(),
      findByIdRaw: jest.fn().mockResolvedValue(makeApp(true)),
      update: jest.fn(),
      maskEnvForRead: jest.fn((env: any) => env),
      maskReadSurface: jest.fn((app: any) => app),
    };
    executorService = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: "exec-1", address: "executor:3001" }),
      // Mirror the real getExecutorUrl: bare host:port gets the http:// scheme.
      getExecutorUrl: jest.fn(
        (addr: string, p: string) =>
          `${addr.startsWith("http://") || addr.startsWith("https://") ? "" : "http://"}${addr}/${p}`,
      ),
      getSharedToken: jest.fn().mockResolvedValue(""),
      selectLeastLoaded: jest
        .fn()
        .mockResolvedValue({ id: "exec-1", address: "executor:3001" }),
      // ARCH-33（ADR-016）：默认 push（本 spec 验证 push 路径语义）
      ...controlPlaneMocks(),
    } as unknown as typeof executorService;
    audit = { log: jest.fn().mockResolvedValue(undefined) };

    const module = await Test.createTestingModule({
      providers: [
        AppDeploymentService,
        { provide: getRepositoryToken(AppDeployment), useValue: repo },
        {
          provide: getRepositoryToken(ApplicationVersion),
          useValue: makeRepo(),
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
    mockAxiosPost.mockClear();
    mockedLookup.mockReset();
    mockedLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  });

  afterEach(async () => {
    // fire-and-forget 推送链排空，避免跨用例悬挂 promise
    await flush();
    await flush();
  });

  describe("deploy() 审批门控", () => {
    it("approvalRequired=true：冻结为 pending_approval 行且不派发（无 axios push）", async () => {
      appService.findByIdRaw.mockResolvedValue(makeApp(true));

      const result = await service.deploy("app-1", {}, requester);
      await flush();

      expect(result.approvalStatus).toBe(
        DeploymentApprovalStatus.PENDING_APPROVAL,
      );
      expect(result.status).toBe(DeploymentStatus.PENDING);
      expect(result.approvalMeta.requestedBy).toBe(requester.id);
      expect(result.approvalMeta.requestedByName).toBe(requester.name);
      // 行只写一次（冻结），推送链零触发。
      expect(repo.save).toHaveBeenCalledTimes(1);
      expect(repo.save.mock.calls[0][0].statusMessage).toBe(
        "Awaiting deployment approval",
      );
      expect(mockAxiosPost).not.toHaveBeenCalled();
    });

    it("approvalRequired=false：既有直派行为零变化（无 approvalStatus，推送链触发）", async () => {
      appService.findByIdRaw.mockResolvedValue(makeApp(false));

      const result = await service.deploy("app-1", {}, requester);
      await flush();

      expect(result.approvalStatus).toBeUndefined();
      expect(repo.create).toHaveBeenCalledWith(
        expect.not.objectContaining({ approvalStatus: expect.anything() }),
      );
      expect(mockAxiosPost).toHaveBeenCalled();
    });

    it("待审批行占用 in-flight 名额：guard 命中时 409", async () => {
      appService.findByIdRaw.mockResolvedValue(makeApp(true));
      repo.findOne.mockResolvedValue(makePendingRow());
      await expect(service.deploy("app-1", {}, approver)).rejects.toThrow(
        ConflictException,
      );
    });
  });

  /**
   * Agent 侧 fail-closed 前置（2026-11-01 实施轮）。
   *
   * 判据：`intent.forceApproval=true` ⇒ 即使应用**没开** `approvalRequired`，
   * 本次部署也冻结成 pending_approval 行、零派发（等另一位管理员批）。
   *
   * 三条不变式（本组用例钉住）：
   *   ① 人工路径（不传 intent）行为**逐字节不变**——应用开了走既有冻结，
   *      没开照旧直派；
   *   ② 应用**已开**开关 + forceApproval ⇒ 走**同一条**既有路径
   *      （approvalMeta/事件 detail 与人工路径一致）；
   *   ③ 应用**没开**开关 + forceApproval ⇒ 冻结（这是本轮新增的门）。
   */
  describe("deploy() · Agent 侧 fail-closed 前置（forceApproval）", () => {
    it("应用未开审批 + forceApproval=true ⇒ 冻结为 pending_approval、零派发", async () => {
      appService.findByIdRaw.mockResolvedValue(makeApp(false));

      const result = await service.deploy("app-1", {}, undefined, undefined, {
        forceApproval: true,
      });
      await flush();

      expect(result.approvalStatus).toBe(
        DeploymentApprovalStatus.PENDING_APPROVAL,
      );
      expect(result.status).toBe(DeploymentStatus.PENDING);
      expect(result.approvalMeta.requestedBy).toBeNull();
      expect(repo.save).toHaveBeenCalledTimes(1);
      expect(mockAxiosPost).not.toHaveBeenCalled();
    });

    it("应用未开审批 + 不传 intent（人工路径）⇒ 仍直派，行为零变化", async () => {
      appService.findByIdRaw.mockResolvedValue(makeApp(false));

      const result = await service.deploy("app-1", {}, requester);
      await flush();

      expect(result.approvalStatus).toBeUndefined();
      expect(repo.create).toHaveBeenCalledWith(
        expect.not.objectContaining({ approvalStatus: expect.anything() }),
      );
      expect(mockAxiosPost).toHaveBeenCalled();
    });

    it("应用已开审批 + forceApproval=true ⇒ 既有 pending_approval 路径（行为不变）", async () => {
      appService.findByIdRaw.mockResolvedValue(makeApp(true));

      const result = await service.deploy("app-1", {}, requester, undefined, {
        forceApproval: true,
      });
      await flush();

      expect(result.approvalStatus).toBe(
        DeploymentApprovalStatus.PENDING_APPROVAL,
      );
      // 提交者痕迹与人工路径同形（forceApproval 不改审批元数据语义）
      expect(result.approvalMeta.requestedBy).toBe(requester.id);
      expect(result.approvalMeta.requestedByName).toBe(requester.name);
      expect(result.statusMessage).toBe("Awaiting deployment approval");
      expect(mockAxiosPost).not.toHaveBeenCalled();
    });

    it("应用已开审批 + 不传 intent ⇒ 人工路径逐字节不变（对照组）", async () => {
      appService.findByIdRaw.mockResolvedValue(makeApp(true));

      const result = await service.deploy("app-1", {}, requester);
      await flush();

      expect(result.approvalStatus).toBe(
        DeploymentApprovalStatus.PENDING_APPROVAL,
      );
      expect(result.approvalMeta.requestedBy).toBe(requester.id);
      expect(result.statusMessage).toBe("Awaiting deployment approval");
      expect(mockAxiosPost).not.toHaveBeenCalled();
    });

    it("forceApproval=false ⇒ 等价于不传（人工语义），应用没开就直派", async () => {
      appService.findByIdRaw.mockResolvedValue(makeApp(false));

      const result = await service.deploy("app-1", {}, requester, undefined, {
        forceApproval: false,
      });
      await flush();

      expect(result.approvalStatus).toBeUndefined();
      expect(mockAxiosPost).toHaveBeenCalled();
    });
  });

  describe("approve()", () => {
    it("第二人放行：原子认领 UPDATE + 转入 APPROVED + 推送链触发", async () => {
      repo.findOne.mockResolvedValue(makePendingRow());

      const result = await service.approveDeployment("deploy-1", approver);
      await flush();

      expect(result.approvalStatus).toBe(DeploymentApprovalStatus.APPROVED);
      expect(result.approvalMeta.actedBy).toBe(approver.id);
      expect(result.approvalMeta.actedByName).toBe(approver.name);
      expect(repo.update).toHaveBeenCalledWith(
        {
          id: "deploy-1",
          approvalStatus: DeploymentApprovalStatus.PENDING_APPROVAL,
        },
        expect.objectContaining({
          approvalStatus: DeploymentApprovalStatus.APPROVED,
        }),
      );
      // 推送链真实触发（fire-and-forget 落 DEPLOYING + 对执行器发请求）
      expect(mockAxiosPost).toHaveBeenCalled();
    });

    it("第二人规则：提交者本人 approve → 403 且零写入", async () => {
      repo.findOne.mockResolvedValue(makePendingRow());

      await expect(
        service.approveDeployment("deploy-1", requester),
      ).rejects.toThrow(ForbiddenException);
      expect(repo.update).not.toHaveBeenCalled();
    });

    it("非待审批行 approve → 409", async () => {
      repo.findOne.mockResolvedValue(
        makePendingRow({ approvalStatus: DeploymentApprovalStatus.APPROVED }),
      );
      await expect(
        service.approveDeployment("deploy-1", approver),
      ).rejects.toThrow(ConflictException);
    });

    it("并发双审批：原子认领 affected=0 → 409（仅首者生效）", async () => {
      repo.findOne.mockResolvedValue(makePendingRow());
      repo.update.mockResolvedValueOnce({ affected: 0 });

      await expect(
        service.approveDeployment("deploy-1", approver),
      ).rejects.toThrow(ConflictException);
    });

    it("approve 走审计（deployment.approve, app_deployment 资源, 提交人入 detail）", async () => {
      repo.findOne.mockResolvedValue(makePendingRow());

      await service.approveDeployment("deploy-1", approver);

      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "deployment.approve",
          resource: "app_deployment",
          resourceId: "deploy-1",
          userId: approver.id,
          username: approver.name,
          detail: expect.objectContaining({ applicationId: "app-1" }),
        }),
      );
    });
  });

  describe("reject()", () => {
    it("拒绝：终态 FAILED（离开 in-flight）+ reason 双落（meta+statusMessage）", async () => {
      repo.findOne.mockResolvedValue(makePendingRow());

      const result = await service.rejectDeployment(
        "deploy-1",
        approver,
        "未走变更评审",
      );

      expect(result.approvalStatus).toBe(DeploymentApprovalStatus.REJECTED);
      expect(result.status).toBe(DeploymentStatus.FAILED);
      expect(result.approvalMeta.reason).toBe("未走变更评审");
      expect(result.statusMessage).toContain("未走变更评审");
      expect(repo.update).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          approvalStatus: DeploymentApprovalStatus.REJECTED,
          status: DeploymentStatus.FAILED,
        }),
      );
      expect(mockAxiosPost).not.toHaveBeenCalled();
    });

    it("第二人规则：提交者本人 reject → 403", async () => {
      repo.findOne.mockResolvedValue(makePendingRow());

      await expect(
        service.rejectDeployment("deploy-1", requester, "self"),
      ).rejects.toThrow(ForbiddenException);
    });

    it("reject 走审计（deployment.reject, reason 进 detail）", async () => {
      repo.findOne.mockResolvedValue(makePendingRow());

      await service.rejectDeployment("deploy-1", approver, "no-change-window");

      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "deployment.reject",
          detail: expect.objectContaining({ reason: "no-change-window" }),
        }),
      );
    });
  });

  describe("cancel()", () => {
    it("提交者本人撤回：CANCELLED + FAILED 终态", async () => {
      repo.findOne.mockResolvedValue(makePendingRow());

      const result = await service.cancelDeployment("deploy-1", requester);

      expect(result.approvalStatus).toBe(DeploymentApprovalStatus.CANCELLED);
      expect(result.status).toBe(DeploymentStatus.FAILED);
      expect(mockAxiosPost).not.toHaveBeenCalled();
    });

    it("非提交者 cancel → 403（其他管理员想否决走 reject）", async () => {
      repo.findOne.mockResolvedValue(makePendingRow());

      await expect(
        service.cancelDeployment("deploy-1", approver),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe("审计降级与脏数据容错", () => {
    it("AuditService 故障不阻断审批主链（fail-open warn）", async () => {
      repo.findOne.mockResolvedValue(makePendingRow());
      audit.log.mockRejectedValueOnce(new Error("audit down"));

      const result = await service.approveDeployment("deploy-1", approver);
      expect(result.approvalStatus).toBe(DeploymentApprovalStatus.APPROVED);
    });

    it("requestedBy 缺失（脏数据）：R16 起 fail-closed 拒绝（不再放行自批自）", async () => {
      repo.findOne.mockResolvedValue(makePendingRow({ approvalMeta: {} }));

      await expect(
        service.approveDeployment("deploy-1", approver),
      ).rejects.toThrow(ForbiddenException);
      expect(repo.update).not.toHaveBeenCalled();
    });
  });

  describe("Agent 发起的待审批行（approverKind 透传）", () => {
    const agentRow = () =>
      makePendingRow({
        approvalMeta: { requestedBy: null, requestedByName: "agent" },
      });

    it("controller 传 approverKind='admin' ⇒ approve 成功，落 agentInitiated 留痕", async () => {
      repo.findOne.mockResolvedValue(agentRow());

      const result = await service.approveDeployment(
        "deploy-1",
        approver,
        undefined,
        undefined,
        "admin",
      );
      await flush();

      expect(result.approvalStatus).toBe(DeploymentApprovalStatus.APPROVED);
      expect(result.approvalMeta.agentInitiated).toBe(true);
      expect(result.approvalMeta.approverKind).toBe("admin");
      expect(repo.update).toHaveBeenCalledWith(
        {
          id: "deploy-1",
          approvalStatus: DeploymentApprovalStatus.PENDING_APPROVAL,
        },
        expect.objectContaining({
          approvalStatus: DeploymentApprovalStatus.APPROVED,
          approvalMeta: expect.objectContaining({ agentInitiated: true }),
        }),
      );
    });

    it("设备属主 approverKind='owner' 审批 Agent 行 ⇒ 403（无主体不可自批自）", async () => {
      repo.findOne.mockResolvedValue(agentRow());

      await expect(
        service.approveDeployment(
          "deploy-1",
          approver,
          undefined,
          undefined,
          "owner",
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(repo.update).not.toHaveBeenCalled();
    });

    it("不传 approverKind（内部直调）⇒ 仍 403（R16 fail-closed 保留）", async () => {
      repo.findOne.mockResolvedValue(agentRow());

      await expect(
        service.approveDeployment("deploy-1", approver),
      ).rejects.toThrow(ForbiddenException);
      expect(repo.update).not.toHaveBeenCalled();
    });

    it("approverKind='admin' ⇒ reject 成功；'owner' ⇒ 403", async () => {
      repo.findOne.mockResolvedValue(agentRow());
      const rejected = await service.rejectDeployment(
        "deploy-1",
        approver,
        "agent mistake",
        "admin",
      );
      expect(rejected.approvalStatus).toBe(DeploymentApprovalStatus.REJECTED);
      expect(rejected.approvalMeta.agentInitiated).toBe(true);
      expect(rejected.approvalMeta.approverKind).toBe("admin");

      repo.findOne.mockResolvedValue(agentRow());
      await expect(
        service.rejectDeployment("deploy-1", approver, "no", "owner"),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
