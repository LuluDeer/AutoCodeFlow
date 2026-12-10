import axios from "axios";
import {
  UnauthorizedException,
  ServiceUnavailableException,
  BadGatewayException,
  NotFoundException,
  Logger,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { INestApplication, ExecutionContext } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { APP_GUARD } from "@nestjs/core";
import request from "supertest";
import { ExecutorService } from "../executor.service";
// ARCH-33（ADR-016）：控制面 pull 通道的测试替身（默认 push）
import { controlPlaneMocks } from "../../../common/testing/control-plane-mocks";
import { SystemConfigService } from "../../config/config.service";
import { JwtAuthGuard } from "../../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../../common/guards/roles.guard";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createHash } from "crypto";
import { EventEmitter } from "node:events";
import { ExecutorController } from "../executor.controller";
import {
  executorBindingServiceProvider,
  appDeploymentRepositoryProvider,
} from "../../../../test/helpers/executor-binding.mock";
import { ExecutorStatus, ExecutorType } from "../entities/executor.entity";
import {
  INSTALL_SCRIPT,
  repoInstallScriptOrNull,
} from "../install-script.content";
import { ROLES_KEY } from "../../../common/decorators/roles.decorator";
import { IS_PUBLIC_KEY } from "../../../common/decorators/public.decorator";
// BUG-01：401 重签重试可观测计数（模块级进程内计数表，与渲染侧同实例），
// 专项用例围绕 autoflow_push_auth_retry_total 的两条 result 标签展开。
import {
  getRuntimeCountersSnapshot,
  resetRuntimeMetrics,
} from "../../metrics/runtime-metrics-entry";

jest.mock("axios");
// F-3: reload-config now consults the SSRF layer before posting; stub it here
// (this spec covers URL forwarding, not SSRF policy — see the security spec).
jest.mock("../../../common/utils/safe-http.util", () => ({
  ...jest.requireActual("../../../common/utils/safe-http.util"),
  assertSafeExecutorUrl: jest
    .fn()
    .mockResolvedValue(new URL("http://fixture:8001/")),
  // F-3（SEC-NEW）: reload-config 现走 assertAndPinExecutorUrl——按入参原样
  // 返回 pinned:false 目标（URL 断言不受影响）。
  assertAndPinExecutorUrl: jest
    .fn()
    .mockImplementation(async (raw: string) => ({
      url: new URL(raw),
      pinnedIp: "93.184.216.34",
      pinned: false,
    })),
}));

describe("ExecutorController", () => {
  const mockedAxios = axios as jest.Mocked<typeof axios>;

  afterEach(() => {
    jest.clearAllMocks();
  });

  it("forwards all admin API URL hot-reload fields to executor", async () => {
    const svc = {
      // ARCH-33（ADR-016）：默认 push（本组用例验证 push 路径语义）
      ...controlPlaneMocks(),
      findOne: jest.fn().mockResolvedValue({
        id: "executor-1",
        address: "executor.local:8001",
        appName: "executor-node",
        executorStartupId: "startup-1",
        status: ExecutorStatus.ONLINE,
        type: ExecutorType.PYTHON,
      }),
      // R11: reload-config reuses the executor's CURRENT token via the
      // idempotent issueToken() — never rotateToken() (a fresh secret the
      // executor has never seen would 401 the inbound push).
      issueToken: jest
        .fn()
        .mockResolvedValue({ token: "issued-token", tokenHash: "hash-1" }),
      rotateToken: jest.fn(),
      getExecutorUrl: jest
        .fn()
        .mockReturnValue("http://executor.local:8001/api/config/reload"),
    };
    const controller = new ExecutorController(
      svc as any,
      {} as ConfigService,
      {} as any,
    );
    mockedAxios.post.mockResolvedValue({ data: { success: true } });

    const body = {
      maxConcurrentTasks: 4,
      taskTimeoutSeconds: 120,
      heartbeatIntervalSeconds: 15,
      adminApiUrl: "http://admin-api:3105/api",
      adminApiUrlInternal: "http://admin-api.internal:3105/api",
      adminApiUrlExternal: "https://admin.example.com/api",
    };

    await expect(
      controller.reloadConfig("executor-1", { role: "admin" } as any, body),
    ).resolves.toEqual({
      success: true,
    });
    expect(svc.findOne).toHaveBeenCalledWith("executor-1");
    expect(svc.issueToken).toHaveBeenCalledWith({
      address: "executor.local:8001",
      appName: "executor-node",
      startupId: "startup-1",
    });
    expect(svc.rotateToken).not.toHaveBeenCalled();
    expect(svc.getExecutorUrl).toHaveBeenCalledWith(
      "executor.local:8001",
      "api/config/reload",
    );
    expect(mockedAxios.post).toHaveBeenCalledWith(
      "http://executor.local:8001/api/config/reload",
      body,
      {
        headers: { Authorization: "Bearer issued-token" },
        timeout: 10_000,
        // F-3（SEC-NEW）: R3 parity——首跳是唯一经 SSRF 校验的地址。
        maxRedirects: 0,
      },
    );
  });

  // R257（控制面 ambiguous 审计）：同址多行 + 无 executorId（legacy 行）时
  // resolveExecutorTransport → unresolved/executor-address-ambiguous。
  // 配置重载必须秒级失败：沿用 row-missing 的稳定错误码，但把 reason 透出到
  // errorCode 载荷里以便和"记录不存在"区分；绝不能拿快照地址发 HTTP push。
  it.each(["executor-address-ambiguous", "executor-row-missing"] as const)(
    "R257: reloadConfig unresolved/%s → 稳定失败、不发 HTTP",
    async (reason) => {
      const svc = {
        ...controlPlaneMocks(),
        findOne: jest.fn().mockResolvedValue({
          id: "executor-1",
          address: "executor.local:8001",
          appName: "executor-node",
          status: ExecutorStatus.ONLINE,
        }),
        issueToken: jest.fn().mockResolvedValue({ token: "t", tokenHash: "h" }),
        getExecutorUrl: jest
          .fn()
          .mockReturnValue("http://executor.local:8001/api/config/reload"),
      };
      svc.deliverControlCommand.mockResolvedValueOnce({
        delivered: "unresolved",
        reason,
      });
      const controller = new ExecutorController(
        svc as any,
        {} as ConfigService,
        {} as any,
      );

      const err = await controller
        .reloadConfig("executor-1", { role: "admin" } as any, {})
        .catch((e) => e);

      expect(err).toBeInstanceOf(NotFoundException);
      expect(err.errorCode).toBe("EXECUTOR_NOT_FOUND");
      // 稳定原因码：ambiguous 不再伪装成"记录不存在"。
      expect(err.params).toMatchObject({ reason });
      expect(mockedAxios.post).not.toHaveBeenCalled();
    },
  );

  // R11: legacy rows (no executorStartupId) / cold issuance cache can make
  // issueToken() rotate for real, so the first push still 401s. The handler
  // re-issues and retries EXACTLY ONCE.
  it("re-issues the token and retries once when the push is rejected 401", async () => {
    const svc = {
      // ARCH-33（ADR-016）：默认 push（本组用例验证 push 路径语义）
      ...controlPlaneMocks(),
      findOne: jest.fn().mockResolvedValue({
        id: "executor-1",
        address: "executor.local:8001",
        appName: "executor-node",
        executorStartupId: null, // legacy row
        status: ExecutorStatus.ONLINE,
      }),
      issueToken: jest
        .fn()
        .mockResolvedValueOnce({ token: "first-token", tokenHash: "h1" })
        .mockResolvedValueOnce({ token: "second-token", tokenHash: "h2" }),
      getExecutorUrl: jest
        .fn()
        .mockReturnValue("http://executor.local:8001/api/config/reload"),
    };
    const controller = new ExecutorController(
      svc as any,
      {} as ConfigService,
      {} as any,
    );
    const unauthorized = Object.assign(new Error("Request failed"), {
      response: {
        status: 401,
        data: { error: "Invalid or missing executor token" },
      },
    });
    mockedAxios.post
      .mockRejectedValueOnce(unauthorized)
      .mockResolvedValueOnce({ data: { success: true } });

    await expect(
      controller.reloadConfig("executor-1", { role: "admin" } as any, {}),
    ).resolves.toEqual({
      success: true,
    });
    expect(svc.issueToken).toHaveBeenCalledTimes(2);
    expect(mockedAxios.post).toHaveBeenCalledTimes(2);
    expect(mockedAxios.post).toHaveBeenLastCalledWith(
      "http://executor.local:8001/api/config/reload",
      {},
      {
        headers: { Authorization: "Bearer second-token" },
        timeout: 10_000,
        // A-3: 重签重试与首发请求同配置——SSRF 安全配置（maxRedirects: 0 +
        // pinCfg）必须保留。本 spec 的守卫桩返回 pinned:false → pinCfg 为空。
        maxRedirects: 0,
      },
    );
  });

  it("throws the fixed error when the 401 retry also fails (no error echo, no third attempt)", async () => {
    const svc = {
      // ARCH-33（ADR-016）：默认 push（本组用例验证 push 路径语义）
      ...controlPlaneMocks(),
      findOne: jest.fn().mockResolvedValue({
        id: "executor-1",
        address: "executor.local:8001",
        appName: "executor-node",
        executorStartupId: null,
        status: ExecutorStatus.ONLINE,
      }),
      issueToken: jest.fn().mockResolvedValue({ token: "t", tokenHash: "h" }),
      getExecutorUrl: jest
        .fn()
        .mockReturnValue("http://executor.local:8001/api/config/reload"),
    };
    const controller = new ExecutorController(
      svc as any,
      {} as ConfigService,
      {} as any,
    );
    const unauthorized = Object.assign(new Error("Request failed"), {
      response: {
        status: 401,
        data: { error: "Invalid or missing executor token" },
      },
    });
    mockedAxios.post.mockRejectedValue(unauthorized);

    // BUG-01 (b): 重签重试后仍 401 → 精确文案：执行器地址 + "重签重试后仍 401"
    // 语义 + 建议动作（等待一个心跳自愈 / rotate-token）。
    //
    // 体验审查（本轮）：类型由 UnauthorizedException 改为 BadGatewayException
    // ——这里的 401 来自**执行器拒收我们的推送**，不是管理员会话失效。回 401
    // 会让 admin-web 拦截器 logout() + 跳登录页（见下方专项 describe）。
    const err = await controller
      .reloadConfig("executor-1", { role: "admin" } as any, {})
      .catch((e) => e);
    expect(err).toBeInstanceOf(BadGatewayException);
    expect(err.getStatus()).toBe(502);
    expect(err.message).toContain("重签令牌重试后仍以 401 拒收配置推送");
    expect(err.message).toContain("rotate-token");
    // F-8: 仍不回显 axios 错误文本
    expect(err.message).not.toContain("Invalid or missing executor token");
    expect(err.message).not.toContain("Request failed");
    // exactly one auth retry: two posts, two issuances — never a third
    expect(mockedAxios.post).toHaveBeenCalledTimes(2);
    expect(svc.issueToken).toHaveBeenCalledTimes(2);
  });

  it("does not retry on non-401 failures (connect/timeout stay single-shot)", async () => {
    const svc = {
      // ARCH-33（ADR-016）：默认 push（本组用例验证 push 路径语义）
      ...controlPlaneMocks(),
      findOne: jest.fn().mockResolvedValue({
        id: "executor-1",
        address: "executor.local:8001",
        appName: "executor-node",
        executorStartupId: "startup-1",
        status: ExecutorStatus.ONLINE,
      }),
      issueToken: jest.fn().mockResolvedValue({ token: "t", tokenHash: "h" }),
      getExecutorUrl: jest
        .fn()
        .mockReturnValue("http://executor.local:8001/api/config/reload"),
    };
    const controller = new ExecutorController(
      svc as any,
      {} as ConfigService,
      {} as any,
    );
    mockedAxios.post.mockRejectedValue(
      new Error("connect ECONNREFUSED 10.0.0.9:8001"),
    );

    await expect(
      controller.reloadConfig("executor-1", { role: "admin" } as any, {}),
    ).rejects.toThrow("无法触达执行器");
    expect(mockedAxios.post).toHaveBeenCalledTimes(1);
    expect(svc.issueToken).toHaveBeenCalledTimes(1);
  });

  // 体验审查（本轮）：reload-config 的三条失败路径**都不得用 401**。
  //
  // 401 在 admin-web 的 axios 拦截器里等于「会话失效」——先试刷新令牌，失败
  // 即 logout() + 跳登录页（api/client.ts:124-138）。而这三种失败的真实语义
  // 分别是「执行器离线」「投递不到执行器」「执行器拒收推送」，没有一种是
  // 管理员会话的问题。用 401 的后果是：管理员在离线执行器上点一次「推送
  // 配置」，整个会话被清空并踢到登录页，提示「登录状态已过期」。
  describe("reload-config 失败不得回 401（防前端登出）", () => {
    const onlineSvc = () => ({
      findOne: jest.fn().mockResolvedValue({
        id: "executor-1",
        address: "executor.local:8001",
        appName: "executor-node",
        executorStartupId: "startup-1",
        status: ExecutorStatus.ONLINE,
      }),
      issueToken: jest.fn().mockResolvedValue({ token: "t", tokenHash: "h" }),
      getExecutorUrl: jest
        .fn()
        .mockReturnValue("http://executor.local:8001/api/config/reload"),
      // ARCH-33（ADR-016）：默认 push（本组用例验证 push 路径的失败语义）
      ...controlPlaneMocks(),
    });

    it("执行器离线 → 503（不是 401）", async () => {
      const svc = {
        findOne: jest.fn().mockResolvedValue({
          id: "executor-1",
          address: "executor.local:8001",
          appName: "executor-node",
          executorStartupId: null,
          status: ExecutorStatus.OFFLINE,
        }),
      };
      const controller = new ExecutorController(
        svc as any,
        {} as ConfigService,
        {} as any,
      );

      const err = await controller
        .reloadConfig("executor-1", { role: "admin" } as any, {})
        .catch((e) => e);
      expect(err).toBeInstanceOf(ServiceUnavailableException);
      expect(err.getStatus()).toBe(503);
      // 守卫：绝不能是 401（那会让前端登出）
      expect(err.getStatus()).not.toBe(401);
      // 未离线的分支不应签发 token 或发起推送
      expect(svc.findOne).toHaveBeenCalledTimes(1);
      expect(mockedAxios.post).not.toHaveBeenCalled();
    });

    it("投递失败（非 401）→ 503（不是 401）", async () => {
      const svc = onlineSvc();
      const controller = new ExecutorController(
        svc as any,
        {} as ConfigService,
        {} as any,
      );
      mockedAxios.post.mockRejectedValue(
        new Error("connect ECONNREFUSED 10.0.0.9:8001"),
      );

      const err = await controller
        .reloadConfig("executor-1", { role: "admin" } as any, {})
        .catch((e) => e);
      expect(err).toBeInstanceOf(ServiceUnavailableException);
      expect(err.getStatus()).toBe(503);
      expect(err.getStatus()).not.toBe(401);
    });

    it("重签重试后仍被拒 → 502（不是 401）", async () => {
      const svc = onlineSvc();
      const controller = new ExecutorController(
        svc as any,
        {} as ConfigService,
        {} as any,
      );
      mockedAxios.post.mockRejectedValue(
        Object.assign(new Error("Request failed"), {
          response: {
            status: 401,
            data: { error: "Invalid or missing executor token" },
          },
        }),
      );

      const err = await controller
        .reloadConfig("executor-1", { role: "admin" } as any, {})
        .catch((e) => e);
      expect(err).toBeInstanceOf(BadGatewayException);
      expect(err.getStatus()).toBe(502);
      expect(err.getStatus()).not.toBe(401);
    });
  });

  // BUG-01（N51 收口）：401 重签重试的可观测性与双 401 文案区分。
  // recordRuntime 的计数表是模块级单例（与渲染侧共享同一实例），进/出本
  // describe 各显式重置一次，防跨用例/跨文件串扰；计数断言直接读快照，
  // 与 prometheus-metrics.service.spec 的渲染测试互补。
  describe("reload-config 401 retry observability (BUG-01)", () => {
    beforeEach(() => {
      resetRuntimeMetrics();
      // 静默 BUG-01 新增的 warn/fx 日志，保持测试输出干净
      jest.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
      resetRuntimeMetrics();
      jest.restoreAllMocks();
    });

    const retryCount = (result: "reissued_success" | "still_unauthorized") =>
      getRuntimeCountersSnapshot()
        .get("autoflow_push_auth_retry_total")
        ?.get(JSON.stringify({ result })) ?? 0;

    const makeOnlineExecutor = (overrides: Record<string, unknown> = {}) => ({
      id: "executor-1",
      address: "executor.local:8001",
      appName: "executor-node",
      executorStartupId: null, // legacy row → 首发 401 的冷缓存形态
      status: ExecutorStatus.ONLINE,
      ...overrides,
    });

    const unauthorized = () =>
      Object.assign(new Error("Request failed"), {
        response: {
          status: 401,
          data: { error: "Invalid or missing executor token" },
        },
      });

    // a) 首发 401 → 重签成功 → 重试 2xx：响应 success，issueToken 被重签调用，
    //    计数 reissued_success +1。
    it("re-issues once after a first-attempt 401 and succeeds on the retry (a)", async () => {
      const svc = {
        // ARCH-33（ADR-016）：默认 push（本组用例验证 push 路径语义）
        ...controlPlaneMocks(),
        findOne: jest.fn().mockResolvedValue(makeOnlineExecutor()),
        issueToken: jest
          .fn()
          .mockResolvedValueOnce({ token: "first-token", tokenHash: "h1" })
          .mockResolvedValueOnce({ token: "second-token", tokenHash: "h2" }),
        getExecutorUrl: jest
          .fn()
          .mockReturnValue("http://executor.local:8001/api/config/reload"),
      };
      const controller = new ExecutorController(
        svc as any,
        {} as ConfigService,
        {} as any,
      );
      mockedAxios.post
        .mockRejectedValueOnce(unauthorized())
        .mockResolvedValueOnce({ data: { success: true } });

      await expect(
        controller.reloadConfig("executor-1", { role: "admin" } as any, {}),
      ).resolves.toEqual({
        success: true,
      });
      // 首发 + 重签共两次签发，重试请求携带重签 token
      expect(svc.issueToken).toHaveBeenCalledTimes(2);
      expect(mockedAxios.post).toHaveBeenLastCalledWith(
        "http://executor.local:8001/api/config/reload",
        {},
        {
          headers: { Authorization: "Bearer second-token" },
          timeout: 10_000,
          // A-3: 重签重试与首发请求同配置（maxRedirects: 0 + pinCfg；
          // 本 spec 守卫桩 pinned:false → pinCfg 为空）。
          maxRedirects: 0,
        },
      );
      expect(retryCount("reissued_success")).toBe(1);
      expect(retryCount("still_unauthorized")).toBe(0);
    });

    // b) 首发 401 → 重签后仍 401：错误文案含执行器地址与"重签重试后"语义，
    //    建议动作齐全；计数 still_unauthorized +1。
    it("surfaces the precise still-401 message after the retry also fails with 401 (b)", async () => {
      const svc = {
        // ARCH-33（ADR-016）：默认 push（本组用例验证 push 路径语义）
        ...controlPlaneMocks(),
        findOne: jest.fn().mockResolvedValue(makeOnlineExecutor()),
        issueToken: jest.fn().mockResolvedValue({ token: "t", tokenHash: "h" }),
        getExecutorUrl: jest
          .fn()
          .mockReturnValue("http://executor.local:8001/api/config/reload"),
      };
      const controller = new ExecutorController(
        svc as any,
        {} as ConfigService,
        {} as any,
      );
      mockedAxios.post.mockRejectedValue(unauthorized());

      const err = await controller
        .reloadConfig("executor-1", { role: "admin" } as any, {})
        .catch((e) => e);
      // 体验审查：502（BadGateway），不是 401——避免前端把它当会话失效登出。
      expect(err).toBeInstanceOf(BadGatewayException);
      expect(err.getStatus()).toBe(502);
      expect(err.message).toContain("executor.local:8001");
      expect(err.message).toContain("重签令牌重试后仍以 401 拒收配置推送");
      expect(err.message).toContain("一个心跳");
      expect(err.message).toContain("rotate-token");
      expect(retryCount("still_unauthorized")).toBe(1);
      expect(retryCount("reissued_success")).toBe(0);
    });

    // c) 非 401 失败不触发重签（connect/timeout 保持单发），也不产生任何
    //    重试计数——只有真正的 401 裁定才进 metric。
    it("keeps non-401 failures single-shot and leaves the retry counter untouched (c)", async () => {
      const svc = {
        // ARCH-33（ADR-016）：默认 push（本组用例验证 push 路径语义）
        ...controlPlaneMocks(),
        findOne: jest.fn().mockResolvedValue(makeOnlineExecutor()),
        issueToken: jest.fn().mockResolvedValue({ token: "t", tokenHash: "h" }),
        getExecutorUrl: jest
          .fn()
          .mockReturnValue("http://executor.local:8001/api/config/reload"),
      };
      const controller = new ExecutorController(
        svc as any,
        {} as ConfigService,
        {} as any,
      );
      mockedAxios.post.mockRejectedValue(new Error("connect ECONNREFUSED"));

      await expect(
        controller.reloadConfig("executor-1", { role: "admin" } as any, {}),
      ).rejects.toThrow("无法触达执行器");
      expect(svc.issueToken).toHaveBeenCalledTimes(1);
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      expect(retryCount("reissued_success")).toBe(0);
      expect(retryCount("still_unauthorized")).toBe(0);
    });

    // c) 补充：首发 2xx 的正常路径完全不触碰重签与计数。
    it("does not re-issue or count anything when the first push succeeds (c)", async () => {
      const svc = {
        // ARCH-33（ADR-016）：默认 push（本组用例验证 push 路径语义）
        ...controlPlaneMocks(),
        findOne: jest.fn().mockResolvedValue(makeOnlineExecutor()),
        issueToken: jest.fn().mockResolvedValue({ token: "t", tokenHash: "h" }),
        getExecutorUrl: jest
          .fn()
          .mockReturnValue("http://executor.local:8001/api/config/reload"),
      };
      const controller = new ExecutorController(
        svc as any,
        {} as ConfigService,
        {} as any,
      );
      mockedAxios.post.mockResolvedValue({ data: { success: true } });

      await expect(
        controller.reloadConfig("executor-1", { role: "admin" } as any, {}),
      ).resolves.toEqual({
        success: true,
      });
      expect(svc.issueToken).toHaveBeenCalledTimes(1);
      expect(mockedAxios.post).toHaveBeenCalledTimes(1);
      expect(retryCount("reissued_success")).toBe(0);
      expect(retryCount("still_unauthorized")).toBe(0);
    });

    // d) 重试仅一次：首发 401 + 重试 401 后总计恰两次 POST、两次签发，无第三次。
    it("retries the push EXACTLY once, never a second re-issue cycle (d)", async () => {
      const svc = {
        // ARCH-33（ADR-016）：默认 push（本组用例验证 push 路径语义）
        ...controlPlaneMocks(),
        findOne: jest.fn().mockResolvedValue(makeOnlineExecutor()),
        issueToken: jest.fn().mockResolvedValue({ token: "t", tokenHash: "h" }),
        getExecutorUrl: jest
          .fn()
          .mockReturnValue("http://executor.local:8001/api/config/reload"),
      };
      const controller = new ExecutorController(
        svc as any,
        {} as ConfigService,
        {} as any,
      );
      mockedAxios.post.mockRejectedValue(unauthorized());

      await expect(
        controller.reloadConfig("executor-1", { role: "admin" } as any, {}),
      ).rejects.toBeInstanceOf(BadGatewayException);
      expect(mockedAxios.post).toHaveBeenCalledTimes(2);
      expect(svc.issueToken).toHaveBeenCalledTimes(2);
    });

    // e) 计数在 a/b 两分支各 +1 且跨分支累加（monotonic within the reset window）。
    it("increments the counter once per retry outcome across both branches (e)", async () => {
      // 分支 a：首发 401 → 重试 2xx
      const svcA = {
        findOne: jest.fn().mockResolvedValue(makeOnlineExecutor()),
        issueToken: jest
          .fn()
          .mockResolvedValueOnce({ token: "first-token", tokenHash: "h1" })
          .mockResolvedValueOnce({ token: "second-token", tokenHash: "h2" }),
        getExecutorUrl: jest
          .fn()
          .mockReturnValue("http://executor.local:8001/api/config/reload"),
        // ARCH-33（ADR-016）：默认 push（本用例验证 push 重签重试计数）
        ...controlPlaneMocks(),
      };
      const controllerA = new ExecutorController(
        svcA as any,
        {} as ConfigService,
        {} as any,
      );
      mockedAxios.post
        .mockRejectedValueOnce(unauthorized())
        .mockResolvedValueOnce({ data: { success: true } });
      await controllerA.reloadConfig(
        "executor-1",
        { role: "admin" } as any,
        {},
      );
      expect(retryCount("reissued_success")).toBe(1);

      // 分支 b：首发 401 → 重试 401（另一控制器实例，同一模块级计数表）
      const svcB = {
        findOne: jest.fn().mockResolvedValue(makeOnlineExecutor()),
        issueToken: jest.fn().mockResolvedValue({ token: "t", tokenHash: "h" }),
        getExecutorUrl: jest
          .fn()
          .mockReturnValue("http://executor.local:8001/api/config/reload"),
        // ARCH-33（ADR-016）：默认 push
        ...controlPlaneMocks(),
      };
      const controllerB = new ExecutorController(
        svcB as any,
        {} as ConfigService,
        {} as any,
      );
      mockedAxios.post.mockRejectedValue(unauthorized());
      await expect(
        controllerB.reloadConfig("executor-1", { role: "admin" } as any, {}),
      ).rejects.toBeInstanceOf(BadGatewayException);
      expect(retryCount("reissued_success")).toBe(1);
      expect(retryCount("still_unauthorized")).toBe(1);

      // 再走一轮分支 a：reissued_success 累加到 2（单调累计）
      mockedAxios.post
        .mockRejectedValueOnce(unauthorized())
        .mockResolvedValueOnce({ data: { success: true } });
      await controllerB.reloadConfig(
        "executor-1",
        { role: "admin" } as any,
        {},
      );
      expect(retryCount("reissued_success")).toBe(2);
      expect(retryCount("still_unauthorized")).toBe(1);
    });
  });

  it("rejects config reload for offline executor", async () => {
    const svc = {
      // ARCH-33（ADR-016）：默认 push（本组用例验证 push 路径语义）
      ...controlPlaneMocks(),
      findOne: jest.fn().mockResolvedValue({
        id: "executor-1",
        address: "executor.local:8001",
        status: ExecutorStatus.OFFLINE,
      }),
      issueToken: jest.fn(),
      rotateToken: jest.fn(),
      getExecutorUrl: jest.fn(),
    };
    const controller = new ExecutorController(
      svc as any,
      {} as ConfigService,
      {} as any,
    );

    await expect(
      controller.reloadConfig("executor-1", { role: "admin" } as any, {}),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(svc.issueToken).not.toHaveBeenCalled();
    expect(svc.rotateToken).not.toHaveBeenCalled();
    expect(mockedAxios.post).not.toHaveBeenCalled();
  });

  describe("GET /executors/install.sh", () => {
    const makeRes = () => ({
      setHeader: jest.fn(),
      end: jest.fn(),
      statusCode: 200,
    });

    it("serves the install script as text/plain via raw response (bypasses ResponseInterceptor JSON wrapping)", () => {
      const controller = new ExecutorController(
        {} as any,
        {} as ConfigService,
        {} as any,
      );
      const res = makeRes();
      controller.getInstallScript(res as any);
      expect(res.setHeader).toHaveBeenCalledWith(
        "Content-Type",
        "text/plain; charset=utf-8",
      );
      expect(res.end).toHaveBeenCalledTimes(1);
      const body = res.end.mock.calls[0][0];
      expect(typeof body).toBe("string");
      expect(body.startsWith("#!/usr/bin/env bash")).toBe(true);
    });

    it("backend copy is byte-identical to repo scripts/install.sh (single source of truth guard)", () => {
      const repoCopy = repoInstallScriptOrNull();
      // dist builds cannot reach the repo root — guard only applies in src.
      if (repoCopy === null) return;
      expect(INSTALL_SCRIPT).toBe(repoCopy);
    });
  });

  // R8（N24 根治）：install.sh 真 artifact 通道 —— GET
  // /executors/artifact/executor-node.tar.gz。鉴权走真实 verifyExecutorToken
  // （本 spec 未 mock 它）：DB 共享 token 查询失败时回退 env
  // executor.sharedToken，与 register/getToken 姿态一致。
  //
  // SEC-2（2026-10-30，破坏性收口）：默认**只**接受 Authorization: Bearer。
  // 下面第 2 条用例在旧实现（`auth ?? (token ? Bearer token : undefined)`）下
  // 是 200——它就是这次收口的反证用例，谁把实现改回去，它就红。
  describe("GET /executors/artifact/executor-node.tar.gz (R8 N24 / SEC-2)", () => {
    const SHARED = "test-shared-token";
    let artifactDir: string;

    const makeRes = () => ({
      setHeader: jest.fn(),
      end: jest.fn(),
      statusCode: 200,
    });
    // SEC-2：`?token=` 由 handler 经 @Req 读原始 query（不再 @Query 绑定——那会
    // 让 Swagger 把 token 记成必填 query 参数，与新策略相反）。
    const makeReq = (token?: string) =>
      ({ query: token === undefined ? {} : { token } }) as any;
    const makeController = (dir: string, queryTokenCompat = false) => {
      const configService = {
        get: (key: string) =>
          key === "executor.sharedToken"
            ? SHARED
            : key === "EXECUTOR_ARTIFACT_DIR"
              ? dir
              : key === "executor.artifactQueryTokenCompat"
                ? queryTokenCompat
                : undefined,
      } as unknown as ConfigService;
      // DB token lookup throws → verifier falls back to the env token.
      const systemConfigService = {
        findOne: jest.fn().mockRejectedValue(new Error("no db")),
      };
      return new ExecutorController(
        {} as any,
        configService,
        systemConfigService as any,
      );
    };

    beforeEach(() => {
      artifactDir = mkdtempSync(join(tmpdir(), "acf-artifact-"));
    });
    afterEach(() => {
      jest.restoreAllMocks();
      rmSync(artifactDir, { recursive: true, force: true });
    });

    it("serves the tar.gz via raw response when the artifact exists (Bearer auth)", async () => {
      const payload = Buffer.from("fake-tarball-bytes");
      writeFileSync(join(artifactDir, "executor-node.tar.gz"), payload);
      const controller = makeController(artifactDir);
      const res = makeRes();

      await controller.getExecutorArtifact(
        `Bearer ${SHARED}`,
        makeReq(),
        res as any,
      );

      expect(res.setHeader).toHaveBeenCalledWith(
        "Content-Type",
        "application/gzip",
      );
      expect(res.setHeader).toHaveBeenCalledWith(
        "Content-Disposition",
        'attachment; filename="executor-node.tar.gz"',
      );
      // E-P2-P6 收尾：executor artifact 通道也必须下发 X-SHA256（install.sh 实走此路由）。
      expect(res.setHeader).toHaveBeenCalledWith(
        "X-SHA256",
        createHash("sha256").update(payload).digest("hex"),
      );
      expect(res.end).toHaveBeenCalledTimes(1);
      expect(Buffer.compare(res.end.mock.calls[0][0] as Buffer, payload)).toBe(
        0,
      );
    });

    it("rejects a valid ?token= query by default (SEC-2: query credentials are closed)", async () => {
      writeFileSync(
        join(artifactDir, "executor-node.tar.gz"),
        Buffer.from("x"),
      );
      // 兼容开关默认 false（makeController 缺省值）。
      const controller = makeController(artifactDir);
      const res = makeRes();

      await expect(
        controller.getExecutorArtifact(undefined, makeReq(SHARED), res as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      // 旧行为是 200：这条断言就是「改回去必须红」的反证。
      expect(res.end).not.toHaveBeenCalled();
    });

    it("accepts ?token= only when EXECUTOR_ARTIFACT_QUERY_TOKEN_COMPAT=true, and warns once", async () => {
      const warn = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      writeFileSync(
        join(artifactDir, "executor-node.tar.gz"),
        Buffer.from("x"),
      );
      const controller = makeController(artifactDir, true);
      const res = makeRes();

      await controller.getExecutorArtifact(
        undefined,
        makeReq(SHARED),
        res as any,
      );

      expect(res.end).toHaveBeenCalledTimes(1);
      // 每次命中一条 warn：兼容模式 + 安全欠账 + 引导改用 Authorization 头。
      expect(warn).toHaveBeenCalledTimes(1);
      const msg = String(warn.mock.calls[0][0]);
      expect(msg).toContain("EXECUTOR_ARTIFACT_QUERY_TOKEN_COMPAT");
      expect(msg).toContain("Authorization");
    });

    it("rejects a wrong ?token= even when the compat switch is on", async () => {
      // 兼容模式命中会先打 warn（见上一条用例），此处静默保持测试输出干净。
      jest.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
      writeFileSync(
        join(artifactDir, "executor-node.tar.gz"),
        Buffer.from("x"),
      );
      const controller = makeController(artifactDir, true);
      const res = makeRes();

      await expect(
        controller.getExecutorArtifact(
          undefined,
          makeReq("wrong-token"),
          res as any,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(res.end).not.toHaveBeenCalled();
    });

    it("rejects a wrong token with 401 and never touches the file", async () => {
      writeFileSync(
        join(artifactDir, "executor-node.tar.gz"),
        Buffer.from("x"),
      );
      const controller = makeController(artifactDir);
      const res = makeRes();

      await expect(
        controller.getExecutorArtifact(
          "Bearer wrong-token",
          makeReq(),
          res as any,
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(res.end).not.toHaveBeenCalled();
    });

    it("rejects an anonymous request (no header, no query) with 401", async () => {
      const controller = makeController(artifactDir);
      await expect(
        controller.getExecutorArtifact(undefined, makeReq(), makeRes() as any),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it("404s when the artifact has not been generated yet", async () => {
      const controller = makeController(artifactDir);
      await expect(
        controller.getExecutorArtifact(
          `Bearer ${SHARED}`,
          makeReq(),
          makeRes() as any,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("declares @Public + empty @Roles (public route gated only by shared token)", () => {
      expect(
        Reflect.getMetadata(
          IS_PUBLIC_KEY,
          ExecutorController.prototype.getExecutorArtifact,
        ),
      ).toBe(true);
      expect(
        Reflect.getMetadata(
          ROLES_KEY,
          ExecutorController.prototype.getExecutorArtifact,
        ),
      ).toEqual([]);
    });
  });

  // N11 复核后 GET /executors 保持"仅登录"（不设 @Roles）：任务 CRUD 对普通
  // 用户开放且 executions 侧本就暴露 executorAddress，锁列表只会打断
  // TaskFormPage 下拉。这里固化"列表无角色限制 + 机器端点无角色限制"的姿态。
  describe("install-cmd HTTP authorization DR-01", () => {
    let app: INestApplication;
    let svc: { getInstallCmd: jest.Mock };
    const response = {
      cmd: "curl -fsSL 'https://admin.example.com/api/executors/install.sh' | bash -s -- --api-url 'https://admin.example.com' --secret 'shared-token'",
      token: "shared-token",
      adminApiUrl: "https://admin.example.com",
    };

    beforeEach(async () => {
      svc = { getInstallCmd: jest.fn().mockResolvedValue(response) };
      // Mock only authentication; exercise the real global role guard and Nest HTTP errors.
      const jwtGuard = {
        canActivate(context: ExecutionContext) {
          const req = context.switchToHttp().getRequest();
          const role = req.headers["x-test-role"];
          if (!role) throw new UnauthorizedException();
          req.user = { role };
          return true;
        },
      };
      const module = await Test.createTestingModule({
        controllers: [ExecutorController],
        providers: [
          { provide: ExecutorService, useValue: svc },
          { provide: ConfigService, useValue: {} },
          { provide: SystemConfigService, useValue: {} },
          { provide: APP_GUARD, useValue: jwtGuard },
          { provide: APP_GUARD, useClass: RolesGuard },
          // Round3 给 ExecutorOwnershipGuard 加了归属依赖：即使这些 admin 用例
          // 走 ADMIN 短路不真查询，Nest DI 仍要求 provider 可解析。统一走共享替身。
          executorBindingServiceProvider(),
          appDeploymentRepositoryProvider(),
        ],
      })
        .overrideGuard(JwtAuthGuard)
        .useValue(jwtGuard)
        .compile();
      app = module.createNestApplication();
      await app.init();
    });

    afterEach(async () => {
      await app?.close();
    });

    it("returns 403 to a normal user without exposing credentials", async () => {
      const res = await request(app.getHttpServer())
        .get("/executors/install-cmd")
        .set("x-test-role", "user")
        .expect(403);
      expect(svc.getInstallCmd).not.toHaveBeenCalled();
      expect(JSON.stringify(res.body)).not.toContain("shared-token");
    });

    it("returns 401 without authentication", async () => {
      await request(app.getHttpServer())
        .get("/executors/install-cmd")
        .expect(401);
      expect(svc.getInstallCmd).not.toHaveBeenCalled();
    });

    it("returns the unchanged command/token/URL structure to an admin", async () => {
      const res = await request(app.getHttpServer())
        .get("/executors/install-cmd")
        .set("x-test-role", "admin")
        .expect(200);
      expect(res.body).toEqual(response);
      expect(res.body.cmd).toContain("/api/executors/install.sh");
      expect(res.body.cmd).toContain("--secret 'shared-token'");
      expect(svc.getInstallCmd).toHaveBeenCalledTimes(1);
    });
  });

  describe("RBAC — install command is ADMIN-only", () => {
    it("declares ADMIN role metadata", () => {
      expect(
        Reflect.getMetadata(
          ROLES_KEY,
          ExecutorController.prototype.getInstallCmd,
        ),
      ).toEqual(["admin"]);
    });
  });

  describe("RBAC — GET /executors stays authenticated-only (N11 复核)", () => {
    it("findAll declares no role restriction", () => {
      expect(
        Reflect.getMetadata(ROLES_KEY, ExecutorController.prototype.findAll),
      ).toBeUndefined();
    });

    it("machine endpoints carry no role restriction", () => {
      expect(
        Reflect.getMetadata(ROLES_KEY, ExecutorController.prototype.register),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(ROLES_KEY, ExecutorController.prototype.heartbeat),
      ).toBeUndefined();
    });
  });

  // AUTH-05: rotate-token / delete accept an optional { reason } body and
  // forward it to the service (which records it in the audit detail). The
  // endpoints stay non-breaking — an empty body is fine.
  describe("AUTH-05 — optional reason on high-risk executor endpoints", () => {
    it("forwards body.reason to rotateToken", async () => {
      const svc = { rotateToken: jest.fn().mockResolvedValue({ token: "t" }) };
      const controller = new ExecutorController(
        svc as any,
        {} as ConfigService,
        {} as any,
      );

      await controller.rotateToken("e1", { reason: "suspected leak" });
      expect(svc.rotateToken).toHaveBeenCalledWith("e1", "suspected leak");
    });

    it("rotateToken works without a body (non-breaking)", async () => {
      const svc = { rotateToken: jest.fn().mockResolvedValue({ token: "t" }) };
      const controller = new ExecutorController(
        svc as any,
        {} as ConfigService,
        {} as any,
      );

      await controller.rotateToken("e1");
      expect(svc.rotateToken).toHaveBeenCalledWith("e1", undefined);
    });

    it("forwards body.reason to removeExecutor", async () => {
      const svc = { removeById: jest.fn().mockResolvedValue(undefined) };
      const controller = new ExecutorController(
        svc as any,
        {} as ConfigService,
        {} as any,
      );

      await controller.removeExecutor("e1", { reason: "host decommissioned" });
      expect(svc.removeById).toHaveBeenCalledWith("e1", "host decommissioned");
    });

    it("removeExecutor works without a body (non-breaking)", async () => {
      const svc = { removeById: jest.fn().mockResolvedValue(undefined) };
      const controller = new ExecutorController(
        svc as any,
        {} as ConfigService,
        {} as any,
      );

      await controller.removeExecutor("e1");
      expect(svc.removeById).toHaveBeenCalledWith("e1", undefined);
    });
  });

  // R9 (round-8 P1 closure, W2/W3): the token endpoint delegates to the
  // idempotent issueToken() (no more rotate-on-every-call), and the heartbeat
  // response echoes the current tokenHash so the executor's N26 callback
  // HMAC secret follows admin-side rotations.
  describe("POST /executors/token — R9 idempotent issuance", () => {
    // verifyExecutorToken is NOT mocked in this spec — wire a shared token
    // through ConfigService (SystemConfigService lookup misses → env value).
    const makeController = (svc: any) =>
      new ExecutorController(
        svc,
        {
          get: (key: string) =>
            key === "executor.sharedToken" ? "shared-secret" : undefined,
        } as unknown as ConfigService,
        { findOne: () => Promise.reject(new Error("not found")) } as any,
      );
    const makeSvc = () => ({
      issueToken: jest
        .fn()
        .mockResolvedValue({ token: "issued-token", tokenHash: "$2b$04$hash" }),
      register: jest.fn(),
      rotateToken: jest.fn(),
    });

    it("forwards address/appName/startupId to issueToken and returns {token,tokenHash}", async () => {
      const svc = makeSvc();
      const controller = makeController(svc);

      const result = await controller.getToken(
        {
          address: "10.0.0.9:3002",
          appName: "executor-node",
          startupId: "startup-1",
        },
        "Bearer shared-secret",
      );

      expect(svc.issueToken).toHaveBeenCalledWith({
        address: "10.0.0.9:3002",
        appName: "executor-node",
        startupId: "startup-1",
      });
      expect(result).toEqual({
        token: "issued-token",
        tokenHash: "$2b$04$hash",
      });
      // The old per-call rotation path must be gone from this endpoint.
      expect(svc.rotateToken).not.toHaveBeenCalled();
      expect(svc.register).not.toHaveBeenCalled();
    });

    // E-6（2026-10-26 执行器域审计）：缺 appName 不再兜底 "executor"——那会让
    // 持有共享令牌的调用方反复以不同 address 制造无主行。旧用例
    // 「defaults appName to 'executor'」随该收紧淘汰，改钉新契约：400
    // EXECUTOR_TOKEN_APP_NAME_REQUIRED 且不触达 service。仓内三个执行器来源
    // （node auth.ts / python auth.py / install.sh APP_NAME）恒带非空 appName，
    // 收紧无存量兼容风险。
    it("rejects a body without appName with 400 EXECUTOR_TOKEN_APP_NAME_REQUIRED (E-6: no silent 'executor' rows)", async () => {
      const svc = makeSvc();
      const controller = makeController(svc);

      await expect(
        controller.getToken(
          { address: "10.0.0.9:3002" },
          "Bearer shared-secret",
        ),
      ).rejects.toMatchObject({
        errorCode: "EXECUTOR_TOKEN_APP_NAME_REQUIRED",
      });
      expect(svc.issueToken).not.toHaveBeenCalled();
      expect(svc.register).not.toHaveBeenCalled();
    });

    it("rejects a blank/whitespace appName the same way (E-6)", async () => {
      const svc = makeSvc();
      const controller = makeController(svc);

      await expect(
        controller.getToken(
          { address: "10.0.0.9:3002", appName: "   " },
          "Bearer shared-secret",
        ),
      ).rejects.toMatchObject({
        errorCode: "EXECUTOR_TOKEN_APP_NAME_REQUIRED",
      });
      expect(svc.issueToken).not.toHaveBeenCalled();
    });

    it("rejects a wrong shared token with 401 before issuing anything", async () => {
      const svc = makeSvc();
      const controller = makeController(svc);

      await expect(
        controller.getToken(
          { address: "10.0.0.9:3002", startupId: "startup-1" },
          "Bearer wrong-secret",
        ),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(svc.issueToken).not.toHaveBeenCalled();
    });
  });

  describe("POST /executors/heartbeat — R9 tokenHash echo", () => {
    // EXE-VER-1: heartbeat 现读 executor.minVersion 回显合规态 —— 提供 get 返回
    // 空串（门禁关）的 ConfigService 桩，保证既有回显断言语义不变。
    const gateOffConfig = { get: jest.fn().mockReturnValue("") };
    it("echoes the current stored tokenHash alongside the heartbeat result", async () => {
      const svc = {
        validateTokenByAddress: jest.fn().mockResolvedValue(true),
        isSharedToken: jest.fn(async () => false),
        // SEC-R3-1：默认按 per-executor 凭据处理；共享令牌的凭据扣留由专门用例覆盖
        heartbeat: jest.fn().mockResolvedValue({
          id: "e1",
          address: "10.0.0.9:3002",
          status: "online",
        }),
        // R32-A3 G3: 心跳按**行 id** 取回调密钥——裸地址在「同址多行」(ADR-017 §5)
        // 时被 resolveExecutorRow fail-closed 成 null，按地址取永远拿不到 hash。
        getCallbackSecretById: jest.fn().mockResolvedValue("$2b$12$hash"),
      };
      const controller = new ExecutorController(
        svc as any,
        gateOffConfig as any,
        {} as any,
      );

      const result = await controller.heartbeat(
        { address: "10.0.0.9:3002", cpuUsage: 12.5 },
        "Bearer per-executor-token",
      );

      expect(result).toMatchObject({
        address: "10.0.0.9:3002",
        status: "online",
        tokenHash: "$2b$12$hash",
      });
      expect(svc.getCallbackSecretById).toHaveBeenCalledWith("e1");
    });

    // G3（R32-A3）：pull 同址多行（ADR-017 §5）下按**地址**取回调密钥的路径必然
    // 失败——resolveExecutorRow 对裸地址 fail-closed 返回 null，于是心跳响应
    // tokenHash 恒为 null，执行器永远拿不到 N26 回调 HMAC 密钥的轮换值。
    // register 路径早就改按 id 取（其注释写明「按 id 取是无歧义的」），heartbeat 漏改。
    it("resolves tokenHash by the resolved row id (pull same-address multi-row stays unambiguous)", async () => {
      const svc = {
        validateTokenByAddress: jest.fn().mockResolvedValue(true),
        isSharedToken: jest.fn(async () => false),
        // SEC-R3-1：默认按 per-executor 凭据处理；共享令牌的凭据扣留由专门用例覆盖
        heartbeat: jest.fn().mockResolvedValue({
          id: "e-row-2",
          address: "10.0.0.9:3002",
          status: "online",
        }),
        // 同址多行：按地址解析无唯一行 → 服务层 fail-closed 返回 null
        getCallbackSecretByAddress: jest.fn().mockResolvedValue(null),
        getCallbackSecretById: jest.fn().mockResolvedValue("$2b$12$hash"),
      };
      const controller = new ExecutorController(
        svc as any,
        gateOffConfig as any,
        {} as any,
      );

      const result = await controller.heartbeat(
        { address: "10.0.0.9:3002", deviceFingerprint: "fp-row-2" },
        "Bearer per-executor-token",
      );

      expect(result).toMatchObject({ tokenHash: "$2b$12$hash" });
      expect(svc.getCallbackSecretById).toHaveBeenCalledWith("e-row-2");
    });

    // E9: controller 只负责白名单转发，1..10000 校验在 service 侧完成
    it("forwards maxConcurrentTasks to the heartbeat service", async () => {
      const svc = {
        validateTokenByAddress: jest.fn().mockResolvedValue(true),
        isSharedToken: jest.fn(async () => false),
        // SEC-R3-1：默认按 per-executor 凭据处理；共享令牌的凭据扣留由专门用例覆盖
        heartbeat: jest.fn().mockResolvedValue({
          id: "e1",
          address: "10.0.0.9:3002",
          status: "online",
        }),
        // R32-A3 G3: 心跳按**行 id** 取回调密钥——裸地址在「同址多行」(ADR-017 §5)
        // 时被 resolveExecutorRow fail-closed 成 null，按地址取永远拿不到 hash。
        getCallbackSecretById: jest.fn().mockResolvedValue("$2b$12$hash"),
      };
      const controller = new ExecutorController(
        svc as any,
        { get: jest.fn().mockReturnValue("") } as any,
        {} as any,
      );

      await controller.heartbeat(
        { address: "10.0.0.9:3002", maxConcurrentTasks: 12 },
        "Bearer per-executor-token",
      );

      expect(svc.heartbeat).toHaveBeenCalledWith(
        "10.0.0.9:3002",
        expect.objectContaining({ maxConcurrentTasks: 12 }),
      );
    });

    // EXE-VER-1: heartbeat 响应回显版本合规态（EXECUTOR_MIN_VERSION）
    it("echoes minVersion/versionCompliant=false when the reported version is below the gate", async () => {
      const svc = {
        validateTokenByAddress: jest.fn().mockResolvedValue(true),
        isSharedToken: jest.fn(async () => false),
        // SEC-R3-1：默认按 per-executor 凭据处理；共享令牌的凭据扣留由专门用例覆盖
        heartbeat: jest.fn().mockResolvedValue({
          id: "e1",
          address: "10.0.0.9:3002",
          status: "online",
        }),
        // R32-A3 G3: 心跳按**行 id** 取回调密钥——裸地址在「同址多行」(ADR-017 §5)
        // 时被 resolveExecutorRow fail-closed 成 null，按地址取永远拿不到 hash。
        getCallbackSecretById: jest.fn().mockResolvedValue("$2b$12$hash"),
      };
      const config = { get: jest.fn().mockReturnValue("1.3.0") };
      const controller = new ExecutorController(
        svc as any,
        config as any,
        {} as any,
      );

      const result = await controller.heartbeat(
        { address: "10.0.0.9:3002", version: "1.2.0" },
        "Bearer per-executor-token",
      );

      expect(result).toMatchObject({
        minVersion: "1.3.0",
        versionCompliant: false,
      });
    });

    it("echoes minVersion=null/versionCompliant=true when the gate is off (additive, legacy consumers unaffected)", async () => {
      const svc = {
        validateTokenByAddress: jest.fn().mockResolvedValue(true),
        isSharedToken: jest.fn(async () => false),
        // SEC-R3-1：默认按 per-executor 凭据处理；共享令牌的凭据扣留由专门用例覆盖
        heartbeat: jest.fn().mockResolvedValue({
          id: "e1",
          address: "10.0.0.9:3002",
          status: "online",
        }),
        // R32-A3 G3: 心跳按**行 id** 取回调密钥——裸地址在「同址多行」(ADR-017 §5)
        // 时被 resolveExecutorRow fail-closed 成 null，按地址取永远拿不到 hash。
        getCallbackSecretById: jest.fn().mockResolvedValue("$2b$12$hash"),
      };
      const config = { get: jest.fn().mockReturnValue("") };
      const controller = new ExecutorController(
        svc as any,
        config as any,
        {} as any,
      );

      const result = await controller.heartbeat(
        { address: "10.0.0.9:3002", cpuUsage: 1 },
        "Bearer per-executor-token",
      );

      expect(result).toMatchObject({
        minVersion: null,
        versionCompliant: true,
      });
    });

    // ARCH-32（ADR-015）: POST /executors/pull 长轮询端点
    // ARCH-33（ADR-016）: 响应新增 commands（控制面命令）与 freeSlots 入参。
    describe("POST /executors/pull — 长轮询派发", () => {
      // 工单 11：端点改为「认证 + 行定位一次成型」（authenticateMachineRequest）。
      // 这里保留与真实 service 同形的返回：ok + 解析到的行 + 凭据来源。
      const makeSvc = (
        dispatchMode: string,
        protocolVersion: number | null = 2,
      ) => ({
        authenticateMachineRequest: jest.fn().mockResolvedValue({
          ok: true,
          executor: {
            id: "e-pull",
            address: "nat:9999",
            dispatchMode,
            protocolVersion,
          },
          via: "per-executor",
          resolvedBy: "address",
        }),
      });

      it("pull 执行器：返回队列载荷", async () => {
        const svc = makeSvc("pull");
        const payload = { executionId: "exec-9", task: {}, params: {} };
        const pullService = {
          pullWork: jest
            .fn()
            .mockResolvedValue({ task: payload, commands: [] }),
        };
        const controller = new ExecutorController(
          svc as any,
          { get: jest.fn().mockReturnValue("25000") } as any,
          {} as any,
          pullService as any,
        );

        const result = await controller.pullDispatch(
          { address: "nat:9999" },
          "Bearer token",
        );

        // E-1（中台↔执行器深度审查）：pull 响应附带 configVersion 配置指纹
        // （确定性 sha256 截短；执行器据此做 pull 配置热更新）。
        // ARCH-33: 协议 v2 的 pull 执行器额外拿到 commands（此处为空数组，
        // 表示「中台支持命令通道，本次没有命令」——省略字段会被执行器误读为
        // 「中台太旧」）。
        expect(result).toEqual({
          task: payload,
          dispatchMode: "pull",
          commands: [],
          configVersion: expect.any(String),
        });
        expect(pullService.pullWork).toHaveBeenCalledWith("e-pull", 25000, {
          wantTask: true,
          wantCommands: true,
          // P3-1：断连探针随 opts 下沉到取件循环。
          isConnected: expect.any(Function),
        });
      });

      // 2026-10-30 回归（本机部署实测）：pullWork 的 opts.isConnected 语义是
      // 「连接仍存活」，控制器此前把 isClientGone（true=已断）原样传进去，
      // 导致健康连接的第一次循环就被判断开、长轮询恒在毫秒级返回。
      // 该用例直接调用传进去的谓词，钉住「健康=true / 断开=false」的方向。
      it("P3-1 回归：传给 pullWork 的 isConnected 是存活谓词（健康连接 true，断开 false）", async () => {
        const svc = makeSvc("pull");
        let captured: (() => boolean) | undefined;
        const pullService = {
          pullWork: jest.fn(async (...args: unknown[]) => {
            captured = (args[2] as { isConnected?: () => boolean })
              ?.isConnected;
            return { task: null, commands: [] };
          }),
        };
        const controller = new ExecutorController(
          svc as any,
          {
            get: jest.fn((key: string) =>
              key === "executor.pullWaitMs" ? 25000 : undefined,
            ),
          } as any,
          {} as any,
          pullService as any,
        );
        const res = new EventEmitter() as any;
        res.destroyed = false;
        res.writableEnded = false;

        await controller.pullDispatch(
          { address: "nat:9999" },
          "Bearer token",
          res,
        );

        expect(captured).toBeDefined();
        // 健康连接：不能判「已断开」，否则长轮询一秒都等不到。
        expect(captured!()).toBe(true);

        // 断连（destroyed / writableEnded / close 事件三态）必须判 false。
        res.destroyed = true;
        expect(captured!()).toBe(false);
        res.destroyed = false;
        res.writableEnded = true;
        expect(captured!()).toBe(false);
        res.writableEnded = false;
        res.emit("close");
        expect(captured!()).toBe(false);
      });

      it("ARCH-33：协议 v1 的 pull 执行器**不**下发 commands（对端不认识该字段）", async () => {
        const svc = makeSvc("pull", 1);
        const pullService = {
          pullWork: jest.fn().mockResolvedValue({ task: null, commands: [] }),
        };
        const controller = new ExecutorController(
          svc as any,
          { get: jest.fn().mockReturnValue("25000") } as any,
          {} as any,
          pullService as any,
        );

        const result = await controller.pullDispatch(
          { address: "nat:9999" },
          "Bearer token",
        );

        expect(result).not.toHaveProperty("commands");
        // CORRECTNESS-5（2026-12-02 审计 P2）：响应里缺 commands 只是"没下发"，
        // 真正的修复在服务层——控制器必须把 wantCommands=false 传进 pullWork。
        // 漏传一次，命令就会在任何门禁判断之前被 RPOP（协议降级后静默销毁），
        // 而中台仍按「入队成功」记账。
        expect(pullService.pullWork).toHaveBeenCalledWith("e-pull", 25000, {
          wantTask: true,
          wantCommands: false,
          isConnected: expect.any(Function),
        });
      });

      it("ARCH-33：未上报协议版本的存量 pull 执行器同样不下发 commands", async () => {
        const svc = makeSvc("pull", null);
        const pullService = {
          pullWork: jest.fn().mockResolvedValue({ task: null, commands: [] }),
        };
        const controller = new ExecutorController(
          svc as any,
          { get: jest.fn().mockReturnValue("25000") } as any,
          {} as any,
          pullService as any,
        );

        const result = await controller.pullDispatch(
          { address: "nat:9999" },
          "Bearer token",
        );

        expect(result).not.toHaveProperty("commands");
        // CORRECTNESS-5（2026-12-02 审计 P2）：响应里缺 commands 只是"没下发"，
        // 真正的修复在服务层——控制器必须把 wantCommands=false 传进 pullWork。
        // 漏传一次，命令就会在任何门禁判断之前被 RPOP（协议降级后静默销毁），
        // 而中台仍按「入队成功」记账。
        expect(pullService.pullWork).toHaveBeenCalledWith("e-pull", 25000, {
          wantTask: true,
          wantCommands: false,
          isConnected: expect.any(Function),
        });
      });

      it("ARCH-33：freeSlots=0（满载）→ wantTask=false，服务端不出队任务", async () => {
        const svc = makeSvc("pull");
        const pullService = {
          pullWork: jest
            .fn()
            .mockResolvedValue({ task: null, commands: [{ commandId: "c1" }] }),
        };
        const controller = new ExecutorController(
          svc as any,
          { get: jest.fn().mockReturnValue("25000") } as any,
          {} as any,
          pullService as any,
        );

        const result = await controller.pullDispatch(
          { address: "nat:9999", freeSlots: 0 },
          "Bearer token",
        );

        expect(pullService.pullWork).toHaveBeenCalledWith("e-pull", 25000, {
          wantTask: false,
          wantCommands: true,
          isConnected: expect.any(Function),
        });
        // 命令照常下发——这正是「满载时仍可运维」的关键
        expect(result.commands).toEqual([{ commandId: "c1" }]);
      });

      it("ARCH-33：freeSlots 缺省（旧执行器）→ 按有空槽处理，行为与今日一致", async () => {
        const svc = makeSvc("pull");
        const pullService = {
          pullWork: jest.fn().mockResolvedValue({ task: null, commands: [] }),
        };
        const controller = new ExecutorController(
          svc as any,
          { get: jest.fn().mockReturnValue("25000") } as any,
          {} as any,
          pullService as any,
        );

        await controller.pullDispatch({ address: "nat:9999" }, "Bearer token");

        expect(pullService.pullWork).toHaveBeenCalledWith("e-pull", 25000, {
          wantTask: true,
          wantCommands: true,
          // P3-1：断连探针随 opts 下沉到取件循环。
          isConnected: expect.any(Function),
        });
      });

      it("waitMs 按服务端上限钳位（EXECUTOR_PULL_WAIT_MS）", async () => {
        const svc = makeSvc("pull");
        const pullService = {
          pullWork: jest.fn().mockResolvedValue({ task: null, commands: [] }),
        };
        const controller = new ExecutorController(
          svc as any,
          { get: jest.fn().mockReturnValue("25000") } as any,
          {} as any,
          pullService as any,
        );

        await controller.pullDispatch(
          { address: "nat:9999", waitMs: 999_999 },
          "Bearer token",
        );

        expect(pullService.pullWork).toHaveBeenCalledWith("e-pull", 25000, {
          wantTask: true,
          wantCommands: true,
          // P3-1：断连探针随 opts 下沉到取件循环。
          isConnected: expect.any(Function),
        });
      });

      // P3-2（2026-10-26 第三轮审计）：executor.pullWaitMs 是运维可调配置，
      // 仅按它钳位时一个 >60s 的配置会打穿反代 60s 读超时。硬帽 55s 兜底。
      it("P3-2：配置超 55s 时仍被硬帽钳到 55000（不打穿反代读超时）", async () => {
        const svc = makeSvc("pull");
        const pullService = {
          pullWork: jest.fn().mockResolvedValue({ task: null, commands: [] }),
        };
        const controller = new ExecutorController(
          svc as any,
          // 配置 pullWaitMs=120000（>60s）——旧实现会把长轮询窗口放大到 120s。
          { get: jest.fn().mockReturnValue("120000") } as any,
          {} as any,
          pullService as any,
        );

        // 显式上报大窗口与缺省（取配置值）两条路径都必须落在 55s 硬帽内。
        await controller.pullDispatch(
          { address: "nat:9999", waitMs: 120_000 },
          "Bearer token",
        );
        await controller.pullDispatch({ address: "nat:9999" }, "Bearer token");

        expect(pullService.pullWork).toHaveBeenNthCalledWith(
          1,
          "e-pull",
          55_000,
          {
            wantTask: true,
            wantCommands: true,
            isConnected: expect.any(Function),
          },
        );
        expect(pullService.pullWork).toHaveBeenNthCalledWith(
          2,
          "e-pull",
          55_000,
          {
            wantTask: true,
            wantCommands: true,
            isConnected: expect.any(Function),
          },
        );
      });

      it("push 执行器轮询：返回空载荷且不触队列", async () => {
        const svc = makeSvc("push");
        const pullService = { pullWork: jest.fn() };
        const controller = new ExecutorController(
          svc as any,
          { get: jest.fn().mockReturnValue("25000") } as any,
          {} as any,
          pullService as any,
        );

        const result = await controller.pullDispatch(
          { address: "nat:9999" },
          "Bearer token",
        );

        // E-1: 配置指纹对 push 执行器同样附带（同一响应信封，执行器侧仅在
        // pull 模式下消费）。
        expect(result).toEqual({
          task: null,
          dispatchMode: "push",
          configVersion: expect.any(String),
        });
        expect(pullService.pullWork).not.toHaveBeenCalled();
      });

      it("无效令牌 401", async () => {
        const svc = makeSvc("pull");
        svc.authenticateMachineRequest.mockResolvedValue({
          ok: false,
          executor: null,
          via: "none",
          resolvedBy: "none",
        } as never);
        const controller = new ExecutorController(
          svc as any,
          {} as any,
          {} as any,
          { pull: jest.fn() } as any,
        );

        await expect(
          controller.pullDispatch({ address: "nat:9999" }, "Bearer bad"),
        ).rejects.toThrow(UnauthorizedException);
      });

      it("ExecutorPullService 未装配 503（显式失败不静默）", async () => {
        const svc = makeSvc("pull");
        const controller = new ExecutorController(
          svc as any,
          {} as any,
          {} as any,
          null,
        );

        await expect(
          controller.pullDispatch({ address: "nat:9999" }, "Bearer token"),
        ).rejects.toThrow(ServiceUnavailableException);
      });
    });

    it("does not forward version to the service (not persisted)", async () => {
      const svc = {
        validateTokenByAddress: jest.fn().mockResolvedValue(true),
        isSharedToken: jest.fn(async () => false),
        // SEC-R3-1：默认按 per-executor 凭据处理；共享令牌的凭据扣留由专门用例覆盖
        heartbeat: jest.fn().mockResolvedValue({
          id: "e1",
          address: "10.0.0.9:3002",
          status: "online",
        }),
        // R32-A3 G3: 心跳按**行 id** 取回调密钥——裸地址在「同址多行」(ADR-017 §5)
        // 时被 resolveExecutorRow fail-closed 成 null，按地址取永远拿不到 hash。
        getCallbackSecretById: jest.fn().mockResolvedValue("$2b$12$hash"),
      };
      const config = { get: jest.fn().mockReturnValue("1.3.0") };
      const controller = new ExecutorController(
        svc as any,
        config as any,
        {} as any,
      );

      await controller.heartbeat(
        { address: "10.0.0.9:3002", version: "1.2.0" },
        "Bearer per-executor-token",
      );

      expect(svc.heartbeat).toHaveBeenCalledWith(
        "10.0.0.9:3002",
        expect.not.objectContaining({ version: expect.anything() }),
      );
    });
  });

  // FEAT-04: the metrics handler stays a thin passthrough — the history
  // payload (24h bucketed samples) is assembled in ExecutorService.
  it("forwards GET :id/metrics to the service (history included verbatim)", async () => {
    const metricsPayload = {
      executor: {
        id: "executor-1",
        address: "10.0.0.9:3002",
        status: "online",
      },
      sevenDayStats: {
        totalExecutions: 10,
        successful: 9,
        failed: 1,
        successRate: 90,
        averageDurationMs: 1200,
      },
      current: { runningTaskCount: 1, cpuUsage: 12.5, memUsage: 40.1 },
      history: [
        {
          timestamp: "2026-09-06T02:00:00.000Z",
          cpuUsage: 12.3,
          memUsage: null,
          runningTaskCount: 1,
        },
      ],
    };
    const svc = {
      getExecutorMetrics: jest.fn().mockResolvedValue(metricsPayload),
    };
    const controller = new ExecutorController(
      svc as any,
      {} as ConfigService,
      {} as any,
    );

    await expect(controller.getExecutorMetrics("executor-1")).resolves.toBe(
      metricsPayload,
    );
    expect(svc.getExecutorMetrics).toHaveBeenCalledWith("executor-1");
  });

  // ── P0-4（生产报告 2026-10-22 §4.4）：失败回执必须推进业务行 ──────────────
  //
  // 旧链路：pull 部署命令失败只落日志 + 600s 的 Redis 结果键，部署行停在
  // DEPLOYING 直到卡死扫描（pull 未决行豁免到命令 TTL 30 分钟）才判 FAILED，
  // 期间同一应用的后续部署全被在途锁拒成 409。现在由 controller 发事件、
  // 部署域订阅收口（秒级）。执行器上报里只有 commandId，部署行 id 来自
  // 入队时记的旁路元数据（acf:cmdmeta:{id}）。
  describe("reportCommandResult — P0-4 失败回执推进部署行", () => {
    const makeController = (
      over: { svc?: any; pull?: any; reporterRow?: { id: string } | null } = {},
    ) => {
      const svc = {
        // P2-4：认证与行定位一次成型——authenticateMachineRequest 是
        // validateTokenByAddress 的超集（auth 判定语义一致，额外返回回报行）。
        authenticateMachineRequest: jest.fn().mockResolvedValue({
          ok: true,
          executor:
            over.reporterRow === undefined
              ? { id: "exec-row-1" }
              : over.reporterRow,
          via: "per-executor",
          resolvedBy: "fingerprint",
        }),
        publishControlCommandFailure: jest.fn(),
        ...over.svc,
      };
      const pullService = {
        recordCommandResult: jest.fn().mockResolvedValue(undefined),
        getCommandMeta: jest.fn().mockResolvedValue(null),
        ...over.pull,
      };
      const controller = new ExecutorController(
        svc as any,
        {} as ConfigService,
        {} as any,
        pullService as any,
      );
      return { controller, svc, pullService };
    };

    it("ok=false + deploy 元数据 → 发布失败的领域事件（带 deploymentId）", async () => {
      const { controller, svc, pullService } = makeController({
        pull: {
          getCommandMeta: jest.fn().mockResolvedValue({
            type: "deploy",
            deploymentId: "deploy-1",
            appId: "app-1",
          }),
        },
      });

      await expect(
        controller.reportCommandResult(
          {
            commandId: "cmd-1",
            address: "exec.local:8002",
            type: "deploy",
            ok: false,
            error: "disk full",
          },
          "Bearer token-1",
        ),
      ).resolves.toEqual({ ok: true });

      expect(pullService.recordCommandResult).toHaveBeenCalledTimes(1);
      expect(svc.publishControlCommandFailure).toHaveBeenCalledWith({
        commandId: "cmd-1",
        type: "deploy",
        address: "exec.local:8002",
        deploymentId: "deploy-1",
        error: "disk full",
      });
    });

    it("ok=true 不发失败事件（成功终态由 /app-deployments/heartbeat 收敛）", async () => {
      const { controller, svc, pullService } = makeController({
        pull: {
          getCommandMeta: jest.fn().mockResolvedValue({
            type: "deploy",
            deploymentId: "deploy-1",
            appId: null,
          }),
        },
      });

      await controller.reportCommandResult(
        {
          commandId: "cmd-2",
          address: "exec.local:8002",
          type: "deploy",
          ok: true,
        },
        "Bearer token-1",
      );

      // P2-4：归属比对让成功路径也要查一次 meta（伪造 ok=true 同样必须验
      // 归属）；但失败事件仍只对失败路径发布。
      expect(pullService.getCommandMeta).toHaveBeenCalledTimes(1);
      expect(svc.publishControlCommandFailure).not.toHaveBeenCalled();
    });

    // P2-4（纵深缺口收口）：任意执行器可对任意 commandId 回报的缺口在此关上。
    it("P2-4：跨行回报（meta.executorId ≠ 回报行）→ 403 拒绝且不入账", async () => {
      const { controller, svc, pullService } = makeController({
        // 回报行 exec-row-1，命令目标行 exec-row-2 → 不匹配。
        pull: {
          getCommandMeta: jest.fn().mockResolvedValue({
            type: "deploy",
            deploymentId: "deploy-1",
            appId: "app-1",
            executorId: "exec-row-2",
          }),
        },
      });

      await expect(
        controller.reportCommandResult(
          {
            commandId: "cmd-5",
            address: "exec.local:8002",
            type: "deploy",
            ok: false,
            error: "forged",
          },
          "Bearer token-1",
        ),
      ).rejects.toMatchObject({
        errorCode: "EXECUTOR_COMMAND_RESULT_NOT_OWNED",
      });

      // 拒绝必须发生在入账/事件之前——不能留下伪造的失败痕迹。
      expect(pullService.recordCommandResult).not.toHaveBeenCalled();
      expect(svc.publishControlCommandFailure).not.toHaveBeenCalled();
    });

    it("P2-4：同址多行歧义（回报行无法定位）且 meta 有目标 → fail-closed 拒绝", async () => {
      const { controller, pullService } = makeController({
        reporterRow: null, // 共享令牌 + 同址多行歧义态
        pull: {
          getCommandMeta: jest.fn().mockResolvedValue({
            type: "deploy",
            deploymentId: "deploy-1",
            appId: null,
            executorId: "exec-row-2",
          }),
        },
      });

      await expect(
        controller.reportCommandResult(
          {
            commandId: "cmd-6",
            address: "exec.local:8002",
            type: "deploy",
            ok: true,
          },
          "Bearer token-1",
        ),
      ).rejects.toMatchObject({
        errorCode: "EXECUTOR_COMMAND_RESULT_NOT_OWNED",
      });
      expect(pullService.recordCommandResult).not.toHaveBeenCalled();
    });

    it("P2-4：meta 带目标且与回报行一致 → 正常入账（归属比对不误伤）", async () => {
      const { controller, svc, pullService } = makeController({
        pull: {
          getCommandMeta: jest.fn().mockResolvedValue({
            type: "deploy",
            deploymentId: "deploy-1",
            appId: "app-1",
            executorId: "exec-row-1",
          }),
        },
      });

      await expect(
        controller.reportCommandResult(
          {
            commandId: "cmd-7",
            address: "exec.local:8002",
            type: "deploy",
            ok: false,
            error: "real failure",
          },
          "Bearer token-1",
        ),
      ).resolves.toEqual({ ok: true });
      expect(pullService.recordCommandResult).toHaveBeenCalledTimes(1);
      expect(svc.publishControlCommandFailure).toHaveBeenCalledTimes(1);
    });

    it("非 deploy 命令（app-stop）失败不发部署事件", async () => {
      const { controller, svc } = makeController({
        pull: {
          getCommandMeta: jest.fn().mockResolvedValue({
            type: "app-stop",
            deploymentId: null,
            appId: null,
          }),
        },
      });

      await controller.reportCommandResult(
        {
          commandId: "cmd-3",
          address: "exec.local:8002",
          type: "app-stop",
          ok: false,
          error: "nope",
        },
        "Bearer token-1",
      );

      expect(svc.publishControlCommandFailure).not.toHaveBeenCalled();
    });

    it("元数据缺失/Redis 抖动 → 安静跳过（收敛退回卡死扫描，不抛）", async () => {
      const { controller, svc } = makeController({
        pull: {
          getCommandMeta: jest.fn().mockRejectedValue(new Error("redis down")),
        },
      });

      await expect(
        controller.reportCommandResult(
          {
            commandId: "cmd-4",
            address: "exec.local:8002",
            type: "deploy",
            ok: false,
            error: "boom",
          },
          "Bearer token-1",
        ),
      ).resolves.toEqual({ ok: true });
      expect(svc.publishControlCommandFailure).not.toHaveBeenCalled();
    });
  });
});
