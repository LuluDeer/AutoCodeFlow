import { Test, TestingModule } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import { UnauthorizedException } from "@nestjs/common";
import { ExecutionCallbackController } from "../execution-callback.controller";
import { TaskService } from "../task.service";
import { SystemConfigService } from "../../config/config.service";
import { CallbackItemDto } from "../dto/execution-callback.dto";
import { ExecutorService } from "../../executor/executor.service";
import { ExecutionFailureReason } from "../entities/task-execution.entity";
import { signExecutionCallbackToken } from "../execution-callback-token.util";
import { ExecutionCallbackMetricsService } from "../execution-callback-metrics.service";

const EXEC_UUID = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const VALID_TOKEN = "test-shared-secret";

const makeCallbackItem = (
  overrides: Partial<CallbackItemDto> = {},
): CallbackItemDto =>
  Object.assign(new CallbackItemDto(), {
    executionId: EXEC_UUID,
    status: "success" as const,
    durationMs: 123,
    executorAddress: "executor-python:8001",
    ...overrides,
  });

describe("ExecutionCallbackController", () => {
  let controller: ExecutionCallbackController;
  let taskService: { handleCallback: jest.Mock };
  let configService: { get: jest.Mock };
  let systemConfigService: { findOne: jest.Mock };
  let executorService: {
    validateTokenByAddress: jest.Mock;
    validateTokenByAddressAnyRow: jest.Mock;
    authenticateAnyRowCredential: jest.Mock;
    getCallbackSecretByAddress: jest.Mock;
    getCallbackSecretCandidatesByAddress: jest.Mock;
    resolveCredentialExecutorId: jest.Mock;
    resolveExecutorIdByFingerprint: jest.Mock;
  };
  // N32: real in-memory counter service — the auth-metric tests below read
  // its snapshot to assert the classification of each failure branch.
  let callbackMetrics: ExecutionCallbackMetricsService;

  beforeEach(async () => {
    taskService = {
      handleCallback: jest
        .fn()
        .mockResolvedValue([{ executionId: EXEC_UUID, success: true }]),
    };
    configService = {
      get: jest.fn((key: string) => {
        if (key === "app.nodeEnv") return "test";
        if (key === "executor.sharedToken") return VALID_TOKEN;
        return undefined;
      }),
    };
    systemConfigService = {
      findOne: jest.fn().mockRejectedValue(new Error("not found")),
    };
    executorService = {
      validateTokenByAddress: jest.fn().mockResolvedValue(true),
      // ADR-017 阶段 3：回调面改用「同址任一行匹配即通过」。既有用例全部通过
      // 改写 validateTokenByAddress 来开关鉴权，故此处委派给它 —— 断言与开关
      // 语义逐字节保留（改的是实现走哪个方法，不是判定强度）。
      validateTokenByAddressAnyRow: jest.fn((addr: string, token: string) =>
        executorService.validateTokenByAddress(addr, token),
      ),
      // C1（api-perf 审计 P0）：控制器改成**一次**调用
      // `authenticateAnyRowCredential`（原本是 validate + resolve 两次，各跑
      // 一遍 bcrypt）。测试侧把它接到既有的两个开关上，从而：
      // ① 既有用例「改写 validateTokenByAddress 开关鉴权」的语义逐字节保留；
      // ② 归属行仍由 `resolveCredentialExecutorId` 的默认 null 控制。
      authenticateAnyRowCredential: jest.fn(
        async (addr: string, token: string) => ({
          valid: await executorService.validateTokenByAddress(addr, token),
          executorId: await executorService.resolveCredentialExecutorId(
            addr,
            token,
          ),
        }),
      ),
      // N26: per-executor tokenHash candidate — default "unknown address".
      getCallbackSecretByAddress: jest.fn().mockResolvedValue(null),
      // ADR-017 阶段 3：该地址上全部行的 tokenHash 候选。默认由
      // getCallbackSecretByAddress 的返回值派生，保证既有用例的
      // 「设置单值 → 期望被用作候选」语义不变。
      getCallbackSecretCandidatesByAddress: jest.fn().mockResolvedValue([]),
      // ADR-017 阶段 3（复查补口）：控制器在鉴权时**服务端推导**所持凭据属于
      // 哪一行（供 service 层做行身份判定）。默认 null = 共享令牌路径
      // （不绑定任何行）→ 既有用例的地址判据语义逐字节保留。
      resolveCredentialExecutorId: jest.fn().mockResolvedValue(null),
      // ADR-017 阶段 3（协议 v6）：回调自报指纹 → 行 id（服务端查库）。
      // 默认 null = 未上报/查不到，回落凭据与地址判据。
      resolveExecutorIdByFingerprint: jest.fn().mockResolvedValue(null),
    };
    // 旧用例通过改写 getCallbackSecretByAddress 来设置候选；让新方法从它派生，
    // 这样既有断言（含 on/off 切换与 fail-closed 例）无需逐个重写。
    executorService.getCallbackSecretCandidatesByAddress.mockImplementation(
      async (addr: string) => {
        const single: string | null =
          await executorService.getCallbackSecretByAddress(addr);
        return single ? [single] : [];
      },
    );

    const module: TestingModule = await Test.createTestingModule({
      controllers: [ExecutionCallbackController],
      providers: [
        { provide: TaskService, useValue: taskService },
        { provide: ConfigService, useValue: configService },
        { provide: SystemConfigService, useValue: systemConfigService },
        { provide: ExecutorService, useValue: executorService },
        ExecutionCallbackMetricsService,
      ],
    }).compile();

    controller = module.get<ExecutionCallbackController>(
      ExecutionCallbackController,
    );
    callbackMetrics = module.get(ExecutionCallbackMetricsService);
  });

  describe("POST /executions/callback — token verification", () => {
    it("accepts per-executor dynamic token when callback includes one executorAddress", async () => {
      const item = makeCallbackItem({
        executorAddress: "executor-python:8001",
      });

      await expect(
        controller.callback("Bearer dynamic-token", undefined, [item]),
      ).resolves.toBeDefined();

      // C1：控制器只调用**一次**合并后的解析（validate + resolve 两投影）。
      expect(executorService.authenticateAnyRowCredential).toHaveBeenCalledWith(
        "executor-python:8001",
        "dynamic-token",
      );
      // 反证：旧的两次调用形态不得复活（复活即每请求多付一遍 bcrypt）。
      expect(
        executorService.validateTokenByAddressAnyRow,
      ).not.toHaveBeenCalled();
      expect(taskService.handleCallback).toHaveBeenCalledWith(
        [item],
        // ADR-017 阶段 3（复查补口）：控制器附带**服务端推导**的
        // 凭据归属行映射（resolveCredentialExecutorId 默认 null =
        // 共享令牌路径，不绑定任何行）。
        expect.any(Map),
        // ADR-017 阶段 3（协议 v6）：指纹解析出的行映射（按 executionId 分键）。
        expect.any(Map),
      );
    });

    // 反证（本轮实测发现并修掉的**控制器侧**缺陷）：指纹映射必须**按
    // executionId 分键**，且解析必须发生在批次地址去重守卫**之前**。
    //
    // 场景：同批次两条执行同址不同行（ADR-017 §5，pull 同址多行并存），各自
    // 上报自己的指纹。若按 address 分键 + 放在去重守卫之后，只有第一条被解析，
    // 第二条会拿第一条的行去做判定 → 误拒合法回调。
    //
    // 反证：把控制器里的 `fingerprintExecutorIdByExecution.set(item.executionId,…)`
    // 改成 `…ByAddress.set(addr,…)` 并移到 `if (seenAddresses.has(addr)) continue;`
    // 之后 → 本用例转红（第二条的映射缺失，解析为 null）。
    it("ADR-017 v6: resolves the fingerprint PER executionId (two same-address rows in one batch both resolve)", async () => {
      executorService.resolveExecutorIdByFingerprint.mockImplementation(
        async (fp?: string | null) => {
          if (!fp) return null;
          const map: Record<string, string> = {
            ["a".repeat(64)]: "row-a",
            ["b".repeat(64)]: "row-b",
          };
          return map[fp] ?? null;
        },
      );

      const itemA = makeCallbackItem({
        executorAddress: "same-host:8001",
        deviceFingerprint: "a".repeat(64),
      });
      const itemB = makeCallbackItem({
        executionId: "6b4adba5-a2f8-4fe7-bf4f-5277d0d7f2b7",
        executorAddress: "same-host:8001",
        deviceFingerprint: "b".repeat(64),
      });

      await controller.callback(`Bearer dynamic-token`, undefined, [
        itemA,
        itemB,
      ]);

      // handleCallback 拿到的指纹映射必须**两条都有**，且各自命中自己的行。
      const call = taskService.handleCallback.mock.calls[0];
      const fpMap = call[2] as Map<string, string | null>;
      expect(fpMap.get(itemA.executionId)).toBe("row-a");
      expect(fpMap.get(itemB.executionId)).toBe("row-b");
    });

    it("accepts shared token for single-executor callback as fallback", async () => {
      // Single-executor batches may still use the shared token (legacy path)
      // when validateTokenByAddress rejects; this preserves backwards
      // compatibility for executors that haven't been migrated to dynamic
      // tokens yet. Multi-executor batches can NEVER use a shared token.
      executorService.validateTokenByAddress.mockResolvedValue(false);
      const item = makeCallbackItem({
        executorAddress: "executor-python:8001",
      });
      const result = await controller.callback(
        `Bearer ${VALID_TOKEN}`,
        undefined,
        [item],
      );
      expect(result.results).toBeDefined();
      expect(taskService.handleCallback).toHaveBeenCalledWith(
        [item],
        // ADR-017 阶段 3（复查补口）：控制器附带**服务端推导**的
        // 凭据归属行映射（resolveCredentialExecutorId 默认 null =
        // 共享令牌路径，不绑定任何行）。
        expect.any(Map),
        // ADR-017 阶段 3（协议 v6）：指纹解析出的行映射（按 executionId 分键）。
        expect.any(Map),
      );
    });

    it("rejects shared token when callback batch spans multiple executor addresses", async () => {
      // TASK-001: a single shared token must NEVER be allowed to confirm
      // callbacks belonging to multiple executors — that would bypass
      // per-executor authentication.
      executorService.validateTokenByAddress.mockResolvedValue(false);
      await expect(
        controller.callback(`Bearer ${VALID_TOKEN}`, undefined, [
          makeCallbackItem({ executorAddress: "executor-a:8001" }),
          makeCallbackItem({
            executionId: "6b4adba5-a2f8-4fe7-bf4f-5277d0d7f2b7",
            executorAddress: "executor-b:8001",
          }),
        ]),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(taskService.handleCallback).not.toHaveBeenCalled();
    });

    it("rejects invalid per-executor dynamic token", async () => {
      executorService.validateTokenByAddress.mockResolvedValue(false);
      // Use a non-default address so the shared-token fallback isn't tried.
      const item = makeCallbackItem({ executorAddress: "executor-bad:8001" });
      // Configure env so there is no shared token to fall back to.
      configService.get.mockImplementation((key: string) => {
        if (key === "app.nodeEnv") return "test";
        return undefined;
      });

      await expect(
        controller.callback("Bearer bad-dynamic-token", undefined, [item]),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(taskService.handleCallback).not.toHaveBeenCalled();
    });

    it("rejects wrong shared token with 401 when no executor address", async () => {
      // Items must carry executorAddress (TASK-001).
      const item = makeCallbackItem();
      item.executorAddress = undefined;
      await expect(
        controller.callback("Bearer wrong-token", undefined, [item]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(taskService.handleCallback).not.toHaveBeenCalled();
    });

    it("rejects missing header with 401", async () => {
      await expect(
        controller.callback(undefined, undefined, [makeCallbackItem()]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it("rejects when no token configured (fail closed)", async () => {
      configService.get.mockImplementation((key: string) => {
        if (key === "app.nodeEnv") return "development";
        return undefined;
      });
      await expect(
        controller.callback(undefined, undefined, [makeCallbackItem()]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(taskService.handleCallback).not.toHaveBeenCalled();
    });

    it("accepts DB shared token for single-executor callback", async () => {
      // Single-executor batch: per-address token check fails, then we try
      // the shared-token fallback (DB > env).
      executorService.validateTokenByAddress.mockResolvedValue(false);
      const dbToken = "db-token-value";
      systemConfigService.findOne.mockResolvedValue({ value: dbToken });
      const item = makeCallbackItem({ executorAddress: "executor-a:8001" });
      const result = await controller.callback(`Bearer ${dbToken}`, undefined, [
        item,
      ]);
      expect(result.results).toBeDefined();
    });
  });

  describe("POST /executions/callback — business logic", () => {
    it("returns results from handleCallback", async () => {
      const expected = [
        { executionId: EXEC_UUID, success: true },
        { executionId: "another-id", success: false, error: "not found" },
      ];
      taskService.handleCallback.mockResolvedValue(expected);
      const result = await controller.callback(
        `Bearer ${VALID_TOKEN}`,
        undefined,
        [makeCallbackItem(), makeCallbackItem({ executionId: "another-id" })],
      );
      expect(result.results).toEqual(expected);
    });

    it("forwards failed status callbacks", async () => {
      taskService.handleCallback.mockResolvedValue([
        { executionId: EXEC_UUID, success: true },
      ]);
      const item = makeCallbackItem({
        status: "failed",
        errorMessage: "OOM",
        exitCode: 137,
        failureReason: ExecutionFailureReason.SCRIPT_ERROR,
      });
      await controller.callback(`Bearer ${VALID_TOKEN}`, undefined, [item]);
      expect(taskService.handleCallback).toHaveBeenCalledWith(
        [item],
        // ADR-017 阶段 3（复查补口）：控制器附带**服务端推导**的
        // 凭据归属行映射（resolveCredentialExecutorId 默认 null =
        // 共享令牌路径，不绑定任何行）。
        expect.any(Map),
        // ADR-017 阶段 3（协议 v6）：指纹解析出的行映射（按 executionId 分键）。
        expect.any(Map),
      );
    });

    it("passes durationMs, logs, and executorAddress through", async () => {
      const item = makeCallbackItem({
        logs: "hello\nworld",
        durationMs: 4200,
        executorAddress: "executor-python:8001",
      });
      await controller.callback("Bearer dynamic-token", undefined, [item]);
      expect(taskService.handleCallback).toHaveBeenCalledWith(
        [item],
        // ADR-017 阶段 3（复查补口）：控制器附带**服务端推导**的
        // 凭据归属行映射（resolveCredentialExecutorId 默认 null =
        // 共享令牌路径，不绑定任何行）。
        expect.any(Map),
        // ADR-017 阶段 3（协议 v6）：指纹解析出的行映射（按 executionId 分键）。
        expect.any(Map),
      );
    });
  });

  // N23: per-execution callback tokens (AUTOFLOW_CALLBACK_TOKEN injected by
  // executor-node) — HMAC `v1.` tokens bound to a single executionId.
  describe("POST /executions/callback — per-execution token (N23)", () => {
    const nowSec = () => Math.floor(Date.now() / 1000);
    const sign = (execId: string, exp: number, secret = VALID_TOKEN) =>
      signExecutionCallbackToken(secret, execId, exp);

    it("accepts a valid token bound to the batch's executionId", async () => {
      const token = sign(EXEC_UUID, nowSec() + 60);
      const item = makeCallbackItem();
      const result = await controller.callback(`Bearer ${token}`, undefined, [
        item,
      ]);
      expect(result.results).toBeDefined();
      expect(taskService.handleCallback).toHaveBeenCalledWith([item]);
      // Per-execution tokens bypass the per-address shared-token dance.
      expect(
        executorService.authenticateAnyRowCredential,
      ).not.toHaveBeenCalled();
    });

    it("accepts a token derived from the dedicated EXECUTION_CALLBACK_SECRET", async () => {
      configService.get.mockImplementation((key: string) => {
        if (key === "app.nodeEnv") return "test";
        if (key === "executionCallback.secret") return "dedicated-hmac-secret";
        if (key === "executor.sharedToken") return VALID_TOKEN;
        return undefined;
      });
      const token = sign(EXEC_UUID, nowSec() + 60, "dedicated-hmac-secret");
      await expect(
        controller.callback(`Bearer ${token}`, undefined, [makeCallbackItem()]),
      ).resolves.toBeDefined();
    });

    it("rejects a token whose executionId does not match a batch item", async () => {
      const token = sign("11111111-1111-4111-8111-111111111111", nowSec() + 60);
      await expect(
        controller.callback(`Bearer ${token}`, undefined, [makeCallbackItem()]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(taskService.handleCallback).not.toHaveBeenCalled();
    });

    it("rejects a batch mixing the bound execution with a foreign one", async () => {
      const token = sign(EXEC_UUID, nowSec() + 60);
      await expect(
        controller.callback(`Bearer ${token}`, undefined, [
          makeCallbackItem(),
          makeCallbackItem({
            executionId: "6b4adba5-a2f8-4fe7-bf4f-5277d0d7f2b7",
          }),
        ]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(taskService.handleCallback).not.toHaveBeenCalled();
    });

    it("rejects an expired token", async () => {
      const token = sign(EXEC_UUID, nowSec() - 1);
      await expect(
        controller.callback(`Bearer ${token}`, undefined, [makeCallbackItem()]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(taskService.handleCallback).not.toHaveBeenCalled();
    });

    it("rejects a forged token (signed with the wrong secret)", async () => {
      const token = sign(EXEC_UUID, nowSec() + 60, "attacker-secret");
      await expect(
        controller.callback(`Bearer ${token}`, undefined, [makeCallbackItem()]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(taskService.handleCallback).not.toHaveBeenCalled();
    });

    it("rejects a validly-signed token when no secret is configured (fail closed)", async () => {
      const token = sign(EXEC_UUID, nowSec() + 60, "some-secret");
      configService.get.mockImplementation((key: string) => {
        if (key === "app.nodeEnv") return "test";
        return undefined;
      });
      await expect(
        controller.callback(`Bearer ${token}`, undefined, [makeCallbackItem()]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(taskService.handleCallback).not.toHaveBeenCalled();
    });

    // N27 (round-8, 方案2): the per-execution branch no longer requires
    // executorAddress — the token is execution-bound and handleCallback
    // still compares any provided address against the execution row.
    it("accepts items without executorAddress (N27: no longer mandatory on the token path)", async () => {
      const token = sign(EXEC_UUID, nowSec() + 60);
      const item = makeCallbackItem();
      item.executorAddress = undefined;
      const result = await controller.callback(`Bearer ${token}`, undefined, [
        item,
      ]);
      expect(result.results).toBeDefined();
      expect(taskService.handleCallback).toHaveBeenCalledWith([item]);
    });

    it("legacy shared-token path is untouched for non-v1 tokens", async () => {
      // Regression guard: a plain bearer string keeps flowing through the
      // per-address check + shared-token fallback exactly as before.
      const item = makeCallbackItem();
      await controller.callback(`Bearer ${VALID_TOKEN}`, undefined, [item]);
      // C1：per-address 凭据解析仍是**一次**调用（合并后不再是 validate+resolve 两次）。
      expect(
        executorService.authenticateAnyRowCredential,
      ).toHaveBeenCalledTimes(1);
      expect(taskService.handleCallback).toHaveBeenCalledWith(
        [item],
        // ADR-017 阶段 3（复查补口）：控制器附带**服务端推导**的
        // 凭据归属行映射（resolveCredentialExecutorId 默认 null =
        // 共享令牌路径，不绑定任何行）。
        expect.any(Map),
        // ADR-017 阶段 3（协议 v6）：指纹解析出的行映射（按 executionId 分键）。
        expect.any(Map),
      );
    });

    // C1（api-perf 审计 P0）：批量回调里**同一地址**只解析一次，且解析只走
    // `authenticateAnyRowCredential` 一条路径 —— 这条用例就是「不再各跑一遍
    // bcrypt」的控制器级反证（bcrypt 计数在
    // `executor/__tests__/executor-credentials.collaborator.spec.ts` 里钉）。
    it("C1: resolves each unique address exactly once via the merged call", async () => {
      executorService.resolveCredentialExecutorId.mockResolvedValue("row-1");
      const items = [
        makeCallbackItem({ executorAddress: "executor-a:8001" }),
        makeCallbackItem({ executorAddress: "executor-a:8001" }),
        makeCallbackItem({ executorAddress: "executor-a:8001" }),
      ];

      await controller.callback(`Bearer ${VALID_TOKEN}`, undefined, items);

      // 3 条 item、1 个唯一地址 ⇒ 1 次合并解析（修复前是 validate+resolve 共 2 次，
      // 每次都是一整遍 bcrypt 循环）。
      expect(
        executorService.authenticateAnyRowCredential,
      ).toHaveBeenCalledTimes(1);
      expect(
        executorService.validateTokenByAddressAnyRow,
      ).not.toHaveBeenCalled();
      // 归属行来自**同一次**解析的结果，而不是又跑一遍。
      const [passedItems, byAddress] = taskService.handleCallback.mock
        .calls[0] as [
        unknown[],
        Map<string, string | null>,
        Map<string, unknown>,
      ];
      expect(passedItems).toHaveLength(3);
      expect(byAddress.get("executor-a:8001")).toBe("row-1");
    });

    // N26 (round-8, 方案A): when every fleet-global candidate fails, the
    // per-executor tokenHash (adopted by the executor at register time)
    // is tried as the HMAC key, per unique batch address.
    describe("per-executor tokenHash fallback (N26)", () => {
      const EXECUTOR_HASH = "$2b$12$perexecutorhashvalue";

      it("accepts a token signed with the per-executor tokenHash when global candidates miss", async () => {
        // No fleet-global secret configured at all.
        configService.get.mockImplementation((key: string) => {
          if (key === "app.nodeEnv") return "test";
          return undefined;
        });
        executorService.getCallbackSecretByAddress.mockResolvedValue(
          EXECUTOR_HASH,
        );
        const token = sign(EXEC_UUID, nowSec() + 60, EXECUTOR_HASH);
        const item = makeCallbackItem();
        const result = await controller.callback(`Bearer ${token}`, undefined, [
          item,
        ]);
        expect(result.results).toBeDefined();
        expect(executorService.getCallbackSecretByAddress).toHaveBeenCalledWith(
          "executor-python:8001",
        );
        expect(taskService.handleCallback).toHaveBeenCalledWith([item]);
      });

      it("does not consult per-executor secrets when a global candidate verifies", async () => {
        const token = sign(EXEC_UUID, nowSec() + 60); // global VALID_TOKEN
        await controller.callback(`Bearer ${token}`, undefined, [
          makeCallbackItem(),
        ]);
        expect(
          executorService.getCallbackSecretByAddress,
        ).not.toHaveBeenCalled();
      });

      it("interleaved: global secret configured but token signed per-executor still verifies", async () => {
        // Global shared token IS configured (VALID_TOKEN) but the node
        // signed with its own hash — global candidates must fail over to
        // the per-executor one.
        executorService.getCallbackSecretByAddress.mockResolvedValue(
          EXECUTOR_HASH,
        );
        const token = sign(EXEC_UUID, nowSec() + 60, EXECUTOR_HASH);
        await expect(
          controller.callback(`Bearer ${token}`, undefined, [
            makeCallbackItem(),
          ]),
        ).resolves.toBeDefined();
      });

      it("multi-address batch: tries each unique address once, accepts on first match", async () => {
        executorService.getCallbackSecretByAddress.mockImplementation(
          async (addr: string) =>
            addr === "executor-b:8001" ? EXECUTOR_HASH : null,
        );
        const token = sign(EXEC_UUID, nowSec() + 60, EXECUTOR_HASH);
        await expect(
          controller.callback(`Bearer ${token}`, undefined, [
            makeCallbackItem({ executorAddress: "executor-a:8001" }),
            makeCallbackItem({ executorAddress: "executor-a:8001" }),
            makeCallbackItem({ executorAddress: "executor-b:8001" }),
          ]),
        ).resolves.toBeDefined();
        expect(
          executorService.getCallbackSecretByAddress.mock.calls.map(
            (c) => c[0],
          ),
        ).toEqual(["executor-a:8001", "executor-b:8001"]);
      });

      it("rejects when the per-executor lookup yields no secret (fail closed)", async () => {
        configService.get.mockImplementation((key: string) => {
          if (key === "app.nodeEnv") return "test";
          return undefined;
        });
        executorService.getCallbackSecretByAddress.mockResolvedValue(null);
        const token = sign(EXEC_UUID, nowSec() + 60, EXECUTOR_HASH);
        await expect(
          controller.callback(`Bearer ${token}`, undefined, [
            makeCallbackItem(),
          ]),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        expect(taskService.handleCallback).not.toHaveBeenCalled();
      });

      it("per-executor fallback still enforces the executionId binding", async () => {
        configService.get.mockImplementation((key: string) => {
          if (key === "app.nodeEnv") return "test";
          return undefined;
        });
        executorService.getCallbackSecretByAddress.mockResolvedValue(
          EXECUTOR_HASH,
        );
        const token = sign(
          "11111111-1111-4111-8111-111111111111",
          nowSec() + 60,
          EXECUTOR_HASH,
        );
        await expect(
          controller.callback(`Bearer ${token}`, undefined, [
            makeCallbackItem(),
          ]),
        ).rejects.toBeInstanceOf(UnauthorizedException);
        expect(taskService.handleCallback).not.toHaveBeenCalled();
      });
    });
  });

  // N32 (round-9, 交接 #3): 401 分类观测——每个失败分支必须落入
  // ExecutionCallbackMetricsService 对应分类计数，成功路径计 ok。
  describe("POST /executions/callback — auth metrics (N32)", () => {
    const nowSec = () => Math.floor(Date.now() / 1000);
    const authCounts = () => callbackMetrics.snapshot.auth;

    it("counts result=ok on the per-execution token success path", async () => {
      const token = signExecutionCallbackToken(
        VALID_TOKEN,
        EXEC_UUID,
        nowSec() + 60,
      );
      await controller.callback(`Bearer ${token}`, undefined, [
        makeCallbackItem(),
      ]);
      expect(authCounts().ok).toBe(1);
      expect(authCounts().v1_bad_signature).toBe(0);
    });

    it("counts result=ok on the legacy per-address success path", async () => {
      await controller.callback("Bearer dynamic-token", undefined, [
        makeCallbackItem(),
      ]);
      expect(authCounts().ok).toBe(1);
    });

    it("counts missing_token when no bearer token is present", async () => {
      await expect(
        controller.callback(undefined, undefined, [makeCallbackItem()]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(authCounts().missing_token).toBe(1);
    });

    it("counts bad_address when a legacy item lacks executorAddress", async () => {
      const item = makeCallbackItem();
      item.executorAddress = undefined;
      await expect(
        controller.callback(`Bearer ${VALID_TOKEN}`, undefined, [item]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(authCounts().bad_address).toBe(1);
    });

    it("counts v1_expired for an expired per-execution token", async () => {
      const token = signExecutionCallbackToken(
        VALID_TOKEN,
        EXEC_UUID,
        nowSec() - 1,
      );
      await expect(
        controller.callback(`Bearer ${token}`, undefined, [makeCallbackItem()]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(authCounts().v1_expired).toBe(1);
      expect(authCounts().v1_bad_signature).toBe(0);
    });

    it("counts v1_binding_mismatch when a batch item escapes the bound executionId", async () => {
      const token = signExecutionCallbackToken(
        VALID_TOKEN,
        EXEC_UUID,
        nowSec() + 60,
      );
      await expect(
        controller.callback(`Bearer ${token}`, undefined, [
          makeCallbackItem({
            executionId: "6b4adba5-a2f8-4fe7-bf4f-5277d0d7f2b7",
          }),
        ]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(authCounts().v1_binding_mismatch).toBe(1);
    });

    it("counts v1_bad_signature for a token signed with the wrong secret", async () => {
      const token = signExecutionCallbackToken(
        "attacker-secret",
        EXEC_UUID,
        nowSec() + 60,
      );
      await expect(
        controller.callback(`Bearer ${token}`, undefined, [makeCallbackItem()]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(authCounts().v1_bad_signature).toBe(1);
    });

    it("counts v1_bad_signature for a malformed v1 token (not expired)", async () => {
      await expect(
        controller.callback("Bearer v1.garbage", undefined, [
          makeCallbackItem(),
        ]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(authCounts().v1_bad_signature).toBe(1);
      expect(authCounts().v1_expired).toBe(0);
    });

    it("counts legacy_shared_invalid when a multi-executor batch uses one token", async () => {
      executorService.validateTokenByAddress.mockResolvedValue(false);
      await expect(
        controller.callback(`Bearer ${VALID_TOKEN}`, undefined, [
          makeCallbackItem({ executorAddress: "executor-a:8001" }),
          makeCallbackItem({
            executionId: "6b4adba5-a2f8-4fe7-bf4f-5277d0d7f2b7",
            executorAddress: "executor-b:8001",
          }),
        ]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(authCounts().legacy_shared_invalid).toBe(1);
    });

    it("counts legacy_shared_invalid when the single-executor shared fallback also fails", async () => {
      executorService.validateTokenByAddress.mockResolvedValue(false);
      configService.get.mockImplementation((key: string) => {
        if (key === "app.nodeEnv") return "test";
        return undefined;
      });
      await expect(
        controller.callback("Bearer wrong-shared-token", undefined, [
          makeCallbackItem({ executorAddress: "executor-a:8001" }),
        ]),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(authCounts().legacy_shared_invalid).toBe(1);
    });
  });
});
