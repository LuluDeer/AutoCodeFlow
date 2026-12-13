import { TaskController } from "../task.controller";
import {
  AuthUser,
  ApiKeyUser,
} from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";

/**
 * NF-01（迁移 1790000000005）：POST /tasks/:id/trigger 双凭据面——
 * JWT 主体照旧 task.trigger 审计；API-Key 主体（CI/脚本免登录触发）
 * 响应契约一致（同一 service 调用返回值原样透传）+ task.trigger_api
 * 审计（detail 含 apiKeyId/taskId）。
 */
describe("TaskController trigger — NF-01 API-Key 主体分流与审计", () => {
  const jwtUser: AuthUser = {
    id: 7,
    username: "u7",
    email: "u7@x",
    role: UserRole.ADMIN,
    isActive: true,
  };
  const apiKeyUser: ApiKeyUser = {
    type: "apiKey",
    userId: 42,
    keyPrefix: "acf_dead",
    apiKeyId: 7,
    scope: "readonly",
  };
  const req = { ip: "10.0.0.9" } as any;

  const makeDeps = () => {
    const taskService = {
      trigger: jest.fn().mockResolvedValue({
        taskId: "task-1",
        executionId: "exec-9",
        status: "pending",
      }),
    };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const taskWebhookService = {
      getStatus: jest.fn(),
      enable: jest.fn(),
      rotate: jest.fn(),
      disable: jest.fn(),
    } as any;
    const controller = new TaskController(
      taskService as any,
      taskWebhookService as any,
      audit as any,
    ) as any;
    return { controller, taskService, audit };
  };

  it("JWT 主体：行为零变化——task.trigger 审计（userId/username）", async () => {
    const { controller, taskService, audit } = makeDeps();

    await controller.trigger(
      "task-1",
      { params: { k: "v" } } as any,
      jwtUser,
      req,
    );

    expect(taskService.trigger).toHaveBeenCalledWith(
      "task-1",
      { params: { k: "v" } },
      // AUTH-02: 控制器把主体透传（执行类写面按项目角色判定）
      expect.objectContaining({ id: 7 }),
      // ADR-048: JWT 面 triggerType 不做覆盖
      undefined,
      expect.objectContaining({
        source: "human",
        actorType: "user",
        actorId: "7",
        principalId: 7,
        client: "web",
        correlationId: expect.any(String),
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 7,
        username: "u7",
        action: "task.trigger",
        resourceId: "task-1",
      }),
    );
  });

  it("API-Key 主体：同一 service 调用，响应契约与 JWT 面一致（返回值原样透传）", async () => {
    const { controller, taskService } = makeDeps();

    const result = await controller.trigger(
      "task-1",
      {} as any,
      apiKeyUser as any,
      req,
    );

    expect(taskService.trigger).toHaveBeenCalledWith(
      "task-1",
      {},
      apiKeyUser, // API-Key 主体同样原样透传（service 侧按非用户主体旁路）
      // ADR-048: API Key → source=agent 且兼容 triggerType='agent'
      "agent",
      expect.objectContaining({
        source: "agent",
        actorType: "api_key",
        actorId: "7",
        apiKeyId: 7,
        principalId: 42,
        client: "api",
        correlationId: expect.any(String),
      }),
    );
    expect(result).toEqual({
      taskId: "task-1",
      executionId: "exec-9",
      status: "pending",
    });
  });

  it("API-Key 主体：审计 task.trigger_api，detail 携 apiKeyId/taskId，username 带 key 前缀", async () => {
    const { controller, audit } = makeDeps();

    await controller.trigger("task-1", {} as any, apiKeyUser as any, req);

    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 42,
        username: "api-key:acf_dead",
        action: "task.trigger_api",
        resource: "task",
        resourceId: "task-1",
        detail: { apiKeyId: 7, taskId: "task-1", scope: "readonly" },
        ip: "10.0.0.9",
      }),
    );
  });

  it("API-Key 主体审计失败不阻断触发主链（fail-open 先例：reject 被上层吞，调用顺序不受影响）", async () => {
    const { controller, taskService, audit } = makeDeps();
    audit.log.mockRejectedValue(new Error("audit down"));

    // isApiKeyUser 分支 await this.audit.log —— 审计链路故障时这里如实上抛，
    // 与 JWT 面同一语义（审计故障策略统一），本例断言 service 已先完成触发。
    await expect(
      controller.trigger("task-1", {} as any, apiKeyUser as any, req),
    ).rejects.toThrow("audit down");
    expect(taskService.trigger).toHaveBeenCalledTimes(1);
  });
});

/**
 * G10：触发面幂等键（Idempotency-Key）。
 *
 * 同键同参重放 → 409（不重复触发）；同键不同参 → 409（不静默返回旧结果）；
 * 键非法 → 400；触发失败必须释放键（否则重试被当成 replay）。
 */
describe("TaskController.trigger — Idempotency-Key（G10）", () => {
  const user = { id: 1, username: "alice", role: "admin" } as never;
  const req = { ip: "10.0.0.9" } as never;

  const make = (claim: unknown, auditLog?: jest.Mock) => {
    const taskService = {
      trigger: jest.fn().mockResolvedValue({ executionId: "exec-9" }),
    };
    const audit = {
      log: auditLog ?? jest.fn().mockResolvedValue(undefined),
    };
    const idempotency = { claim: jest.fn().mockResolvedValue(claim) };
    const controller = new TaskController(
      taskService as never,
      {} as never,
      audit as never,
      idempotency as never,
    );
    return { controller, taskService, idempotency, audit };
  };

  it("同键同参重放 → 409 TASK_IDEMPOTENCY_REPLAY，且不再触发", async () => {
    const { controller, taskService } = make({ ok: false, reason: "replay" });
    await expect(
      controller.trigger("task-1", {} as never, user, req, "key-12345678"),
    ).rejects.toMatchObject({ errorCode: "TASK_IDEMPOTENCY_REPLAY" });
    expect(taskService.trigger).not.toHaveBeenCalled();
  });

  it("同键不同参 → 409 TASK_IDEMPOTENCY_KEY_REUSED", async () => {
    const { controller } = make({ ok: false, reason: "payload_mismatch" });
    await expect(
      controller.trigger("task-1", {} as never, user, req, "key-12345678"),
    ).rejects.toMatchObject({ errorCode: "TASK_IDEMPOTENCY_KEY_REUSED" });
  });

  it("键非法 → 400（不静默忽略：那等于没有幂等）", async () => {
    const { controller } = make({ ok: false, reason: "replay" });
    await expect(
      controller.trigger("task-1", {} as never, user, req, "short"),
    ).rejects.toMatchObject({ errorCode: "TASK_IDEMPOTENCY_KEY_INVALID" });
  });

  it("【反证·有牙】头存在但为空/纯空白 → 400 INVALID，不静默跳过幂等", async () => {
    const { controller, taskService, idempotency } = make({
      ok: false,
      reason: "replay",
    });
    for (const bad of ["", "   "]) {
      await expect(
        controller.trigger("task-1", {} as never, user, req, bad),
      ).rejects.toMatchObject({ errorCode: "TASK_IDEMPOTENCY_KEY_INVALID" });
    }
    // 反证核心：旧实现 `if (idemKey && ...)` 把空头当「没带键」→ 直接触发，
    // 幂等被静默跳过（重试可重复落库）。新实现必须既不触发也不 claim。
    expect(taskService.trigger).not.toHaveBeenCalled();
    expect(idempotency.claim).not.toHaveBeenCalled();
  });

  it("控制组：根本没带 Idempotency-Key 头 → 行为不变，照常触发且不 claim", async () => {
    const { controller, taskService, idempotency } = make({
      ok: true,
      release: jest.fn().mockResolvedValue(undefined),
    });
    await controller.trigger("task-1", {} as never, user, req);
    expect(idempotency.claim).not.toHaveBeenCalled();
    expect(taskService.trigger).toHaveBeenCalledTimes(1);
  });

  it("触发失败释放幂等键（允许客户端重试）", async () => {
    const release = jest.fn().mockResolvedValue(undefined);
    const { controller, taskService } = make({ ok: true, release });
    taskService.trigger.mockRejectedValueOnce(new Error("db down"));
    await expect(
      controller.trigger("task-1", {} as never, user, req, "key-12345678"),
    ).rejects.toThrow("db down");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("P1 反证：trigger 成功后 audit 失败 → 保留幂等键（release 未被调用）", async () => {
    const release = jest.fn().mockResolvedValue(undefined);
    const auditLog = jest.fn().mockRejectedValue(new Error("audit down"));
    const { controller, taskService } = make({ ok: true, release }, auditLog);

    await expect(
      controller.trigger("task-1", {} as never, user, req, "key-12345678"),
    ).rejects.toThrow("audit down");

    // trigger 本身已成功；只有后置 audit 失败，错误如实上抛（既有契约不变）
    expect(taskService.trigger).toHaveBeenCalledTimes(1);
    // 核心反证：旧实现无条件 release → 删键 → 同键重试再落库 execution 并入队
    expect(release).not.toHaveBeenCalled();
  });

  it("控制组：API-Key 主体 trigger 自身失败 → 仍释放幂等键", async () => {
    const release = jest.fn().mockResolvedValue(undefined);
    const { controller, taskService } = make({ ok: true, release });
    const apiKeyUser = {
      type: "apiKey",
      userId: 42,
      keyPrefix: "acf_dead",
      apiKeyId: 7,
      scope: "readonly",
    } as never;
    taskService.trigger.mockRejectedValueOnce(new Error("db down"));

    await expect(
      controller.trigger(
        "task-1",
        {} as never,
        apiKeyUser,
        req,
        "key-12345678",
      ),
    ).rejects.toThrow("db down");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("Redis 不可用 → fail-open 照常触发（去重是加固，不是可用性前提）", async () => {
    const { controller, taskService } = make({
      ok: false,
      reason: "unavailable",
    });
    await controller.trigger("task-1", {} as never, user, req, "key-12345678");
    expect(taskService.trigger).toHaveBeenCalledTimes(1);
  });
});
