import { NotFoundException } from "@nestjs/common";
import { ExecutorController } from "../executor.controller";
import {
  buildExecutorBindingApprovalKey,
  parseExecutorBindingApprovalKey,
} from "../executor-binding.guard";

const USER = { id: 7, username: "alice", role: "user" } as any;
const ADMIN = { id: 1, username: "root", role: "admin" } as any;

function makeHarness(over: Record<string, any> = {}) {
  const executor = {
    id: "11111111-1111-4111-8111-111111111111",
    appName: "dev-node",
    address: "127.0.0.1:9001",
    status: "online",
  };
  const svc = {
    register: jest.fn().mockResolvedValue(executor),
    findOne: jest.fn().mockResolvedValue(executor),
    findByAddress: jest.fn().mockResolvedValue(executor),
    ...(over.svc ?? {}),
  };
  const binding = {
    bind: jest.fn().mockImplementation(async (executorId, userId, source) => ({
      executorId,
      userId,
      source,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    })),
    isBound: jest.fn().mockResolvedValue(true),
    listUserExecutors: jest.fn().mockResolvedValue([]),
    ...(over.binding ?? {}),
  };
  const approvals = {
    findByKey: jest.fn().mockResolvedValue(null),
    request: jest.fn().mockImplementation(async (input) => ({
      id: "approval-1",
      ...input,
      status: "pending",
    })),
    decide: jest.fn().mockImplementation(async (key, decision, decidedBy) => ({
      approvalKey: key,
      status: decision,
      decidedBy,
      toolName: "executor-binding",
    })),
    ...(over.approvals ?? {}),
  };
  const approvalRepo = { update: jest.fn().mockResolvedValue({ affected: 1 }) };
  const controller = new ExecutorController(
    svc as any,
    {} as any,
    {} as any,
    null as any,
    null as any,
    over.bindingService === undefined ? (binding as any) : over.bindingService,
    over.approvalsService === undefined
      ? (approvals as any)
      : over.approvalsService,
    over.approvalRepo === undefined ? (approvalRepo as any) : over.approvalRepo,
  );
  return { controller, svc, binding, approvals, approvalRepo, executor };
}

describe("Round3 D2 · executor binding API", () => {
  it("register-for-user：注册成功后按 login 绑定，返回 executor + binding 摘要", async () => {
    const { controller, svc, binding, executor } = makeHarness();
    const body = {
      appName: "dev-node",
      address: "127.0.0.1:9001",
      deviceFingerprint: "a".repeat(64),
      capabilities: ["node"],
      runtime: ["nodejs"],
      source: "direct",
      evil: "drop-me",
    } as any;

    const result = await controller.registerForUser(body, USER);

    expect(result.executor).toBe(executor);
    expect(binding.bind).toHaveBeenCalledWith(executor.id, USER.id, "login");
    expect(result.binding).toEqual({
      executorId: executor.id,
      userId: USER.id,
      source: "login",
      bound: true,
    });
    const forwarded = svc.register.mock.calls[0][0];
    expect(forwarded).not.toHaveProperty("source");
    expect(forwarded).not.toHaveProperty("evil");
    expect(forwarded.deviceFingerprint).toBe("a".repeat(64));
  });

  it("register-for-user：重复调用保持幂等（register 幂等 + bind 幂等 upsert）", async () => {
    const { controller, svc, binding } = makeHarness();
    const body = { appName: "dev-node", address: "127.0.0.1:9001" } as any;

    const first = await controller.registerForUser(body, USER);
    const second = await controller.registerForUser(body, USER);

    expect(svc.register).toHaveBeenCalledTimes(2);
    expect(binding.bind).toHaveBeenCalledTimes(2);
    expect(binding.bind.mock.calls[0]).toEqual(binding.bind.mock.calls[1]);
    expect(first.binding.executorId).toBe(second.binding.executorId);
  });

  it("register-for-user：绑定服务缺席时 fail-closed", async () => {
    const { controller } = makeHarness({ bindingService: null });
    await expect(
      controller.registerForUser(
        { appName: "dev-node", address: "127.0.0.1:9001" } as any,
        USER,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("mine：绑定行映射为执行器视图，并跳过已删除的悬空绑定", async () => {
    const alive = {
      id: "11111111-1111-4111-8111-111111111111",
      appName: "dev-node",
      address: "127.0.0.1:9001",
      status: "online",
    };
    const binding = {
      ...makeHarness().binding,
      listUserExecutors: jest.fn().mockResolvedValue([
        {
          executorId: alive.id,
          userId: USER.id,
          source: "login",
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        },
        {
          executorId: "22222222-2222-4222-8222-222222222222",
          userId: USER.id,
          source: "direct",
          createdAt: new Date("2026-01-02T00:00:00.000Z"),
        },
      ]),
    } as any;
    const { controller } = makeHarness({ binding });
    (controller as any).svc.findOne = jest
      .fn()
      .mockImplementation(async (id: string) => {
        if (id === alive.id) return alive;
        throw new NotFoundException();
      });

    const rows = await controller.mine(USER);

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: alive.id,
      name: "dev-node",
      source: "login",
    });
    expect(rows[0].binding.userId).toBe(USER.id);
  });

  it("binding-request：按真实签名创建审批单（key/toolName/preview/scope 落地）", async () => {
    const { controller, approvals, executor } = makeHarness();
    const result = await controller.requestBinding(executor.id, USER);
    const input = approvals.request.mock.calls[0][0];

    expect(result.approvalKey).toBe(
      buildExecutorBindingApprovalKey(executor.id, USER.id),
    );
    expect(result.status).toBe("pending");
    expect(result.repeat).toBe(false);
    expect(input).toMatchObject({
      approvalKey: result.approvalKey,
      toolName: "executor-binding",
    });
    expect(input.sessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(input.policyFingerprint).toHaveLength(64);
    expect(input.argsDigest).toHaveLength(64);
    expect(JSON.parse(input.preview)).toMatchObject({
      scope: "executor-binding",
      executor: { id: executor.id, appName: "dev-node" },
      user: { id: USER.id, username: "alice" },
    });
  });

  it("binding-request：同键重复申请幂等返回既有单（repeat=true）", async () => {
    const existing = {
      approvalKey: buildExecutorBindingApprovalKey(
        "11111111-1111-4111-8111-111111111111",
        USER.id,
      ),
      status: "pending",
      toolName: "executor-binding",
    };
    const approvals = {
      findByKey: jest.fn().mockResolvedValue(existing),
      request: jest.fn().mockResolvedValue(existing),
      decide: jest.fn(),
    } as any;
    const { controller, executor } = makeHarness({ approvals });
    const result = await controller.requestBinding(executor.id, USER);

    expect(result.repeat).toBe(true);
    expect(result.approvalKey).toBe(existing.approvalKey);
    expect(approvals.request).toHaveBeenCalledTimes(1);
  });

  it("decide grant：复用 decide(granted) 并建立 source=direct 绑定", async () => {
    const approvalKey = buildExecutorBindingApprovalKey(
      "11111111-1111-4111-8111-111111111111",
      USER.id,
    );
    const approvals = {
      findByKey: jest.fn().mockResolvedValue({
        approvalKey,
        toolName: "executor-binding",
        reason: "申请关联",
      }),
      request: jest.fn(),
      decide: jest.fn().mockResolvedValue({
        approvalKey,
        status: "granted",
        toolName: "executor-binding",
      }),
    } as any;
    const { controller, binding, executor } = makeHarness({ approvals });

    const result = await controller.decideBindingRequest(
      approvalKey,
      { decision: "grant" },
      ADMIN,
    );

    expect(approvals.decide).toHaveBeenCalledWith(
      approvalKey,
      "granted",
      "root",
      "grant",
    );
    expect(binding.bind).toHaveBeenCalledWith(executor.id, USER.id, "direct");
    expect(result.binding).toMatchObject({ source: "direct", bound: true });
  });

  it("decide deny：复用 decide(denied)，拒绝理由写入审批单 reason", async () => {
    const approvalKey = buildExecutorBindingApprovalKey(
      "11111111-1111-4111-8111-111111111111",
      USER.id,
    );
    const approvals = {
      findByKey: jest.fn().mockResolvedValue({
        approvalKey,
        toolName: "executor-binding",
        reason: "申请关联",
      }),
      request: jest.fn(),
      decide: jest.fn().mockResolvedValue({
        approvalKey,
        status: "denied",
        toolName: "executor-binding",
      }),
    } as any;
    const { controller, binding, approvalRepo } = makeHarness({ approvals });

    const result = await controller.decideBindingRequest(
      approvalKey,
      { decision: "deny", reason: "设备归属不清" },
      ADMIN,
    );

    expect(approvals.decide).toHaveBeenCalledWith(
      approvalKey,
      "denied",
      "root",
      "deny",
    );
    expect(binding.bind).not.toHaveBeenCalled();
    expect(approvalRepo.update).toHaveBeenCalledWith(
      { approvalKey },
      { reason: "申请关联\n拒绝理由：设备归属不清" },
    );
    expect(result.reason).toBe("设备归属不清");
  });

  it("decide deny：设备已删除（findOne 抛 404）仍成功否决，审批单不卡死", async () => {
    const approvalKey = buildExecutorBindingApprovalKey(
      "11111111-1111-4111-8111-111111111111",
      USER.id,
    );
    const approvals = {
      findByKey: jest.fn().mockResolvedValue({
        approvalKey,
        toolName: "executor-binding",
        reason: "申请关联",
      }),
      request: jest.fn(),
      decide: jest.fn().mockResolvedValue({
        approvalKey,
        status: "denied",
        toolName: "executor-binding",
      }),
    } as any;
    const svc = {
      findOne: jest
        .fn()
        .mockRejectedValue(new NotFoundException("executor deleted")),
    };
    const { controller, binding } = makeHarness({ approvals, svc });

    const result = await controller.decideBindingRequest(
      approvalKey,
      { decision: "deny", reason: "设备已不存在" },
      ADMIN,
    );

    expect(result.ok).toBe(true);
    expect(result.binding).toBeNull();
    expect(svc.findOne).not.toHaveBeenCalled(); // deny 分支完全跳过 findOne
    expect(approvals.decide).toHaveBeenCalledWith(
      approvalKey,
      "denied",
      "root",
      "deny",
    );
    expect(binding.bind).not.toHaveBeenCalled();
  });

  it("decide grant：设备已删除（findOne 抛 404）⇒ 404，不建绑定", async () => {
    const approvalKey = buildExecutorBindingApprovalKey(
      "11111111-1111-4111-8111-111111111111",
      USER.id,
    );
    const approvals = {
      findByKey: jest.fn().mockResolvedValue({
        approvalKey,
        toolName: "executor-binding",
        reason: "申请关联",
      }),
      request: jest.fn(),
      decide: jest.fn(),
    } as any;
    const svc = {
      findOne: jest.fn().mockRejectedValue(new NotFoundException()),
    };
    const { controller, binding } = makeHarness({ approvals, svc });

    await expect(
      controller.decideBindingRequest(
        approvalKey,
        { decision: "grant" },
        ADMIN,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(approvals.decide).not.toHaveBeenCalled();
    expect(binding.bind).not.toHaveBeenCalled();
  });

  it("decide：approvalKey 中 executorId 非 UUID 形状 ⇒ 统一 404", async () => {
    // 手工构造的非法 key（executorId 非 8-4-4-4-12）必须在 findOne/decide 前被拒
    const badKey = "executor-binding:not-a-uuid:7";
    const { controller, approvals } = makeHarness();

    await expect(
      controller.decideBindingRequest(badKey, { decision: "deny" }, ADMIN),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(approvals.findByKey).not.toHaveBeenCalled();
    expect(approvals.decide).not.toHaveBeenCalled();
  });

  it("decide：同一非法 key 走 grant 也 404（形状校验在分支前）", async () => {
    const badKey = "executor-binding:abc:7";
    const { controller, svc } = makeHarness();

    await expect(
      controller.decideBindingRequest(badKey, { decision: "grant" }, ADMIN),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(svc.findOne).not.toHaveBeenCalled();
  });

  it("decide：审批单不存在 / 非关联申请均统一 404", async () => {
    const key = buildExecutorBindingApprovalKey(
      "11111111-1111-4111-8111-111111111111",
      USER.id,
    );
    const missing = makeHarness({
      approvals: {
        findByKey: jest.fn().mockResolvedValue(null),
        request: jest.fn(),
        decide: jest.fn(),
      },
    });
    await expect(
      missing.controller.decideBindingRequest(
        key,
        { decision: "grant" },
        ADMIN,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    const foreign = makeHarness({
      approvals: {
        findByKey: jest.fn().mockResolvedValue({
          approvalKey: key,
          toolName: "sop_publish",
        }),
        request: jest.fn(),
        decide: jest.fn(),
      },
    });
    await expect(
      foreign.controller.decideBindingRequest(
        key,
        { decision: "grant" },
        ADMIN,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("approvalKey 解析：只接受 executor-binding:<uuid>:<userId>，且 round-trip 稳定", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const key = buildExecutorBindingApprovalKey(id, 7);
    expect(key).toBe(`executor-binding:${id}:7`);
    expect(parseExecutorBindingApprovalKey(key)).toEqual({
      executorId: id,
      userId: 7,
    });
    expect(
      parseExecutorBindingApprovalKey("executor-binding:no-sep"),
    ).toBeNull();
    expect(parseExecutorBindingApprovalKey(`other:${id}:7`)).toBeNull();
  });
});
