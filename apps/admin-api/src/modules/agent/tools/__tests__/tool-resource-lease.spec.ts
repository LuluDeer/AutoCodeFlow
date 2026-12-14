import { AppError } from "../../../../common/errors/app-error";
import { EmployeeLeaseService } from "../../../employee/lease/employee-lease.service";
import { EmployeeDecisionService } from "../../../employee/decision/employee-decision.service";
import { AgentApiClient } from "../agent-api.client";
import { ToolBinderService } from "../tool-binder.service";
import { ALL_AGENT_TOOL_SPECS } from "../tool-registry";
import type { AgentToolSpec } from "../tool-registry";
import {
  resolveResourceKeys,
  ToolResourceLeaseConflictError,
  ToolResourceLeaseCoordinator,
} from "../tool-resource-lease";

/**
 * P2-B · 工具层资源租约接线（验收第 2 级：内存替身）。
 *
 * 覆盖：resourceKeys 纯函数去重、试点清单、acquire 冲突时工具不执行且
 * 返回结构化失败（含 holder）、成功后 release、同 idempotencyKey 不产生
 * 第二次副作用、以及经真 AgentApiClient 的「会话不崩溃」路径。
 */

function specOf(name: string): AgentToolSpec {
  const spec = ALL_AGENT_TOOL_SPECS.find((s) => s.name === name);
  if (!spec) throw new Error(`spec not found: ${name}`);
  return spec;
}

function leaseHandle(id = "lease-1", fencingToken = 1) {
  return {
    id,
    resourceKey: "task:t1",
    holderRunId: "session-a",
    mode: "exclusive" as const,
    fencingToken,
    expiresAt: "2026-12-14T00:02:00.000Z",
  };
}

function fakeLease() {
  return {
    acquire: jest.fn(),
    release: jest.fn(async () => undefined),
    assertFencingToken: jest.fn(async () => undefined),
    runFencedWrite: jest.fn(
      async (_key: string, _token: string, work: () => Promise<unknown>) =>
        work(),
    ),
  };
}

const CONFLICT = () =>
  new AppError("RESOURCE_LEASE_CONFLICT", {
    resourceKey: "task:t1",
    holderRunId: "session-b",
    expiresAt: "2026-12-14T00:02:00.000Z",
  });

describe("tool resourceKeys 声明（P2-B §5）", () => {
  it("只有 notify.send 与 update_task 两个试点声明 resourceKeys", () => {
    const declared = ALL_AGENT_TOOL_SPECS.filter((s) => s.resourceKeys)
      .map((s) => s.name)
      .sort();
    expect(declared).toEqual(["notify.send", "update_task"]);
  });

  it("update_task：按实际参数 taskId 生成 task:<id>，缺字段返回空键", () => {
    const spec = specOf("update_task");
    expect(spec.resourceKeys?.({ taskId: "t1", patch: {} })).toEqual([
      "task:t1",
    ]);
    expect(spec.resourceKeys?.({ patch: {} })).toEqual([]);
    expect(spec.resourceKeys?.({ taskId: 123 })).toEqual([]);
  });

  it("notify.send：参数里没有 employeeId/recipient，锁平台外发面", () => {
    const spec = specOf("notify.send");
    expect(spec.resourceKeys?.({ title: "x", content: "y" })).toEqual([
      "notify:global",
    ]);
  });

  it("resolveResourceKeys：trim、去重、丢弃空键与超长键", () => {
    const spec: AgentToolSpec = {
      ...specOf("update_task"),
      resourceKeys: () => [
        " task:t1 ",
        "task:t1",
        "",
        "x".repeat(256),
        "task:t2",
      ],
    };
    expect(resolveResourceKeys(spec, { taskId: "t1" })).toEqual([
      "task:t1",
      "task:t2",
    ]);
    expect(resolveResourceKeys(specOf("get_task"), {})).toEqual([]);
  });
});

describe("ToolResourceLeaseCoordinator（P2-B §5）", () => {
  const spec = specOf("update_task");
  const args = { taskId: "t1", patch: { name: "x" } };
  const ctx = { sessionId: "session-a", idempotencyKey: "session-a:call-1" };

  it("acquire 冲突 ⇒ 工具不执行，抛结构化失败（含 RESOURCE_LEASE_CONFLICT 与 holder）", async () => {
    const lease = fakeLease();
    lease.acquire.mockRejectedValue(CONFLICT());
    const execute = jest.fn(async () => "side-effect");
    const coordinator = new ToolResourceLeaseCoordinator(lease as never);

    let error: unknown;
    try {
      await coordinator.run({ spec, args, ctx, execute });
    } catch (err: unknown) {
      error = err;
    }

    expect(error).toBeInstanceOf(ToolResourceLeaseConflictError);
    const conflict = error as ToolResourceLeaseConflictError;
    expect(conflict.errorCode).toBe("RESOURCE_LEASE_CONFLICT");
    expect(conflict.holderRunId).toBe("session-b");
    expect(conflict.message).toContain("RESOURCE_LEASE_CONFLICT");
    expect(conflict.message).toContain("session-b");
    expect(execute).not.toHaveBeenCalled();
    expect(lease.release).not.toHaveBeenCalled();
  });

  it("P2-C：冲突时 onConflict 被调用（sessionId/holder/expiry），原 conflict 仍抛", async () => {
    const lease = fakeLease();
    lease.acquire.mockRejectedValue(CONFLICT());
    const execute = jest.fn(async () => "side-effect");
    const onConflict = jest.fn(async () => undefined);
    const coordinator = new ToolResourceLeaseCoordinator(
      lease as never,
      undefined,
      onConflict,
    );

    await expect(
      coordinator.run({ spec, args, ctx, execute }),
    ).rejects.toBeInstanceOf(ToolResourceLeaseConflictError);

    expect(onConflict).toHaveBeenCalledWith({
      sessionId: "session-a",
      resourceKey: "task:t1",
      holderRunId: "session-b",
      expiresAt: "2026-12-14T00:02:00.000Z",
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it("P2-C：onConflict 抛错只 warn，原 conflict 仍抛且工具不执行", async () => {
    const lease = fakeLease();
    lease.acquire.mockRejectedValue(CONFLICT());
    const execute = jest.fn(async () => "side-effect");
    const warn = jest.fn();
    const onConflict = jest.fn(async () => {
      throw new Error("ask boom");
    });
    const coordinator = new ToolResourceLeaseCoordinator(
      lease as never,
      { warn },
      onConflict,
    );

    await expect(
      coordinator.run({ spec, args, ctx, execute }),
    ).rejects.toBeInstanceOf(ToolResourceLeaseConflictError);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("ask boom"));
    expect(execute).not.toHaveBeenCalled();
  });

  it("P2-C：无 sessionId 不调用 onConflict（租约 holder 缺失先拒绝）", async () => {
    const lease = fakeLease();
    const onConflict = jest.fn(async () => undefined);
    const execute = jest.fn();
    const coordinator = new ToolResourceLeaseCoordinator(
      lease as never,
      undefined,
      onConflict,
    );

    await expect(
      coordinator.run({
        spec,
        args,
        ctx: { idempotencyKey: "no-session" },
        execute,
      }),
    ).rejects.toThrow("RESOURCE_LEASE_HOLDER_MISSING");

    expect(onConflict).not.toHaveBeenCalled();
    expect(lease.acquire).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it("成功路径：acquire(holder=session.id, TTL=120) → execute → release", async () => {
    const lease = fakeLease();
    lease.acquire.mockResolvedValue(leaseHandle());
    const execute = jest.fn(async () => ({ ok: true }));
    const coordinator = new ToolResourceLeaseCoordinator(lease as never);

    const result = await coordinator.run({ spec, args, ctx, execute });

    expect(result).toEqual({ ok: true });
    expect(lease.acquire).toHaveBeenCalledWith("task:t1", "session-a", 120);
    expect(lease.assertFencingToken).toHaveBeenCalledWith("task:t1", 1);
    expect(lease.runFencedWrite).toHaveBeenCalledWith(
      "task:t1",
      1,
      expect.any(Function),
    );
    expect(lease.release).toHaveBeenCalledWith("lease-1", 1);
    expect(lease.acquire.mock.invocationCallOrder[0]).toBeLessThan(
      execute.mock.invocationCallOrder[0],
    );
    expect(execute.mock.invocationCallOrder[0]).toBeLessThan(
      lease.release.mock.invocationCallOrder[0],
    );
  });

  it("P2-B-2：单键 acquire 成功后把 fencingToken 注入 ctx（字符串）", async () => {
    const lease = fakeLease();
    lease.acquire.mockResolvedValue(leaseHandle("lease-1", 7));
    const context: {
      sessionId: string;
      idempotencyKey: string;
      fencingToken?: string;
    } = { sessionId: "session-a", idempotencyKey: "session-a:ctx" };
    const execute = jest.fn(async () => context.fencingToken);
    const coordinator = new ToolResourceLeaseCoordinator(lease as never);

    const result = await coordinator.run({
      spec,
      args,
      ctx: context,
      execute,
    });

    expect(result).toBe("7");
    expect(context.fencingToken).toBe("7");
  });

  it("P2-B-2：多键工具只暴露首个 token，不炸且两个 key 都释放", async () => {
    const lease = fakeLease();
    lease.acquire
      .mockResolvedValueOnce(leaseHandle("lease-a", 11))
      .mockResolvedValueOnce(leaseHandle("lease-b", 12));
    const context: { sessionId: string; fencingToken?: string } = {
      sessionId: "session-a",
    };
    const execute = jest.fn(async () => context.fencingToken);
    const multiSpec: AgentToolSpec = {
      ...spec,
      resourceKeys: () => ["task:t1", "task:t2"],
    };
    const coordinator = new ToolResourceLeaseCoordinator(lease as never);

    const result = await coordinator.run({
      spec: multiSpec,
      args,
      ctx: context,
      execute,
    });

    expect(result).toBe("11");
    expect(lease.release).toHaveBeenCalledWith("lease-a", 11);
    expect(lease.release).toHaveBeenCalledWith("lease-b", 12);
  });

  it("P2-B-2：无 ctx 且未声明租约时不炸", async () => {
    const lease = fakeLease();
    const execute = jest.fn(async () => "ok");
    const coordinator = new ToolResourceLeaseCoordinator(lease as never);

    await expect(
      coordinator.run({
        spec: specOf("get_task"),
        args: {},
        ctx: undefined,
        execute,
      }),
    ).resolves.toBe("ok");
    expect(lease.acquire).not.toHaveBeenCalled();
  });

  it("第二个 key 冲突 ⇒ 已拿到的第一个 key 被释放，工具不执行", async () => {
    const lease = fakeLease();
    lease.acquire
      .mockResolvedValueOnce(leaseHandle("lease-a"))
      .mockRejectedValueOnce(CONFLICT());
    const execute = jest.fn();
    const multiSpec: AgentToolSpec = {
      ...spec,
      resourceKeys: () => ["task:t1", "task:t2"],
    };
    const coordinator = new ToolResourceLeaseCoordinator(lease as never);

    await expect(
      coordinator.run({ spec: multiSpec, args, ctx, execute }),
    ).rejects.toBeInstanceOf(ToolResourceLeaseConflictError);

    expect(lease.acquire).toHaveBeenCalledTimes(2);
    expect(lease.release).toHaveBeenCalledWith("lease-a", 1);
    expect(execute).not.toHaveBeenCalled();
  });

  it("工具抛错时仍释放租约，且错误原样冒泡", async () => {
    const lease = fakeLease();
    lease.acquire.mockResolvedValue(leaseHandle());
    const execute = jest.fn(async () => {
      throw new Error("tool boom");
    });
    const coordinator = new ToolResourceLeaseCoordinator(lease as never);

    await expect(coordinator.run({ spec, args, ctx, execute })).rejects.toThrow(
      "tool boom",
    );
    expect(lease.release).toHaveBeenCalledWith("lease-1", 1);
  });

  it("同一 idempotencyKey 已成功 ⇒ 第二次直接返回缓存，不 acquire/执行", async () => {
    const lease = fakeLease();
    lease.acquire.mockResolvedValue(leaseHandle());
    const execute = jest.fn(async () => ({ ok: true, nonce: Math.random() }));
    const coordinator = new ToolResourceLeaseCoordinator(lease as never);

    const first = await coordinator.run({ spec, args, ctx, execute });
    const second = await coordinator.run({ spec, args, ctx, execute });

    expect(second).toBe(first);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(lease.acquire).toHaveBeenCalledTimes(1);
    expect(lease.assertFencingToken).toHaveBeenCalledTimes(1);
    expect(lease.release).toHaveBeenCalledTimes(1);
  });

  it("缺少会话 id ⇒ 拒绝无主租约，不执行工具", async () => {
    const lease = fakeLease();
    const execute = jest.fn();
    const coordinator = new ToolResourceLeaseCoordinator(lease as never);

    await expect(
      coordinator.run({
        spec,
        args,
        ctx: { idempotencyKey: "no-session" },
        execute,
      }),
    ).rejects.toThrow("RESOURCE_LEASE_HOLDER_MISSING");
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("ToolBinderService 接线（P2-B §5）", () => {
  function makeBinder(
    lease: ReturnType<typeof fakeLease>,
    decisions?: { raiseLeaseConflictAsk: jest.Mock },
  ) {
    const api = new AgentApiClient();
    const tasks = {
      update: jest.fn(async () => ({ id: "t1", updated: true })),
    };
    const moduleRef = {
      get: jest.fn((token: unknown) => {
        if (token === EmployeeLeaseService) return lease;
        if (token === EmployeeDecisionService && decisions) return decisions;
        throw new Error("provider not found");
      }),
    };
    const binder = new ToolBinderService(
      api as never,
      tasks as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      moduleRef as never,
      undefined,
      undefined,
      undefined,
      lease as never,
    );
    binder.onModuleInit();
    return { api, tasks };
  }

  it("update_task 冲突：AgentApiClient 返回 isError（会话不崩），holder 可见", async () => {
    const lease = fakeLease();
    lease.acquire.mockRejectedValue(CONFLICT());
    const { api, tasks } = makeBinder(lease);

    const result = await api.invoke(
      specOf("update_task"),
      { taskId: "t1", patch: { name: "x" } },
      { sessionId: "session-a", idempotencyKey: "session-a:call-1" },
    );

    expect(result.isError).toBe(true);
    expect(result.errorMessage).toContain("RESOURCE_LEASE_CONFLICT");
    expect(result.errorMessage).toContain("session-b");
    expect(tasks.update).not.toHaveBeenCalled();
  });

  it("update_task 成功：租约内执行，随后 release", async () => {
    const lease = fakeLease();
    lease.acquire.mockResolvedValue(leaseHandle());
    const { api, tasks } = makeBinder(lease);

    const result = await api.invoke(
      specOf("update_task"),
      { taskId: "t1", patch: { name: "x" } },
      { sessionId: "session-a", idempotencyKey: "session-a:call-2" },
    );

    expect(result.isError).toBe(false);
    expect(result.data).toMatchObject({ id: "t1" });
    expect(tasks.update).toHaveBeenCalledWith(
      "t1",
      { name: "x" },
      undefined,
      "1",
    );
    expect(lease.release).toHaveBeenCalledWith("lease-1", 1);
  });

  it("P2-C：冲突时 binder 把 sessionId 传给 raiseLeaseConflictAsk，工具仍返回 isError", async () => {
    const lease = fakeLease();
    lease.acquire.mockRejectedValue(CONFLICT());
    const decisions = { raiseLeaseConflictAsk: jest.fn(async () => null) };
    const { api, tasks } = makeBinder(lease, decisions);

    const result = await api.invoke(
      specOf("update_task"),
      { taskId: "t1", patch: { name: "x" } },
      { sessionId: "session-a", idempotencyKey: "session-a:call-p2c" },
    );

    expect(result.isError).toBe(true);
    expect(result.errorMessage).toContain("RESOURCE_LEASE_CONFLICT");
    expect(decisions.raiseLeaseConflictAsk).toHaveBeenCalledWith({
      sessionId: "session-a",
      resourceKey: "task:t1",
      holderRunId: "session-b",
      expiresAt: "2026-12-14T00:02:00.000Z",
    });
    expect(tasks.update).not.toHaveBeenCalled();
  });
});
