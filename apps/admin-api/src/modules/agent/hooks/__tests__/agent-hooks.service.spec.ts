/**
 * Wave 21（w21-hooks）· AgentHooksService 单测（内存替身，不连 PG/Redis）。
 *
 * 钉住：CRUD（含条件写）、事件 matcher、逐 hook 顺序、超时按 onError、
 * 聚合优先级、解析失败默认、阻断不执行（纯 service 判定）、账本每 hook 一行。
 */
import "reflect-metadata";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentHooksService } from "../agent-hooks.service";
import { AgentHookRun } from "../entities/agent-hook-run.entity";
import { AgentLifecycleHook } from "../entities/agent-lifecycle-hook.entity";
import { HookTimeoutError } from "../hook-executor";
import { isHookDecisionBlocked } from "../hook.util";

const ACTOR: AuthUser = {
  id: 1,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return a === b;
}

function rowMatches(
  row: Record<string, unknown>,
  where?: Record<string, unknown>,
): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, value]) =>
    sameValue(row[key], value),
  );
}

function createHarness() {
  const hookRows: AgentLifecycleHook[] = [];
  const runRows: AgentHookRun[] = [];
  const updateCalls: Array<{
    criteria: Record<string, unknown>;
    patch: Record<string, unknown>;
  }> = [];
  let seq = 0;

  const hookRepo = {
    create: (entity: Partial<AgentLifecycleHook>) => ({ ...entity }),
    insert: async (row: AgentLifecycleHook) => {
      const existing = hookRows.findIndex((item) => item.id === row.id);
      if (existing >= 0) {
        hookRows[existing] = row;
        return { identifiers: [{ id: row.id }] };
      }
      const now = new Date("2026-12-25T00:00:00.000Z");
      row.createdAt = now;
      row.updatedAt = now;
      hookRows.push(row);
      return { identifiers: [{ id: row.id }] };
    },
    find: async (options: {
      where?: Record<string, unknown>;
      order?: Record<string, string>;
    }) => {
      const rows = hookRows
        .filter((row) =>
          rowMatches(row as unknown as Record<string, unknown>, options.where),
        )
        .map((row) => ({ ...row }));
      if (options.order?.priority === "DESC") {
        rows.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
      }
      return rows;
    },
    findOne: async (options: { where?: Record<string, unknown> }) => {
      const row = hookRows.find((item) =>
        rowMatches(item as unknown as Record<string, unknown>, options.where),
      );
      return row ? { ...row } : null;
    },
    update: async (
      criteria: Record<string, unknown>,
      patch: Record<string, unknown>,
    ) => {
      updateCalls.push({ criteria, patch });
      let affected = 0;
      for (const row of hookRows) {
        if (rowMatches(row as unknown as Record<string, unknown>, criteria)) {
          Object.assign(row, patch);
          affected += 1;
        }
      }
      return { affected };
    },
    delete: async (criteria: Record<string, unknown>) => {
      let affected = 0;
      for (let i = hookRows.length - 1; i >= 0; i -= 1) {
        if (
          rowMatches(
            hookRows[i] as unknown as Record<string, unknown>,
            criteria,
          )
        ) {
          hookRows.splice(i, 1);
          affected += 1;
        }
      }
      return { affected };
    },
  };

  const runRepo = {
    insert: async (row: Partial<AgentHookRun>) => {
      runRows.push({
        id: `run-${++seq}`,
        createdAt: new Date(2026, 0, 1, 0, 0, seq),
        ...row,
      } as AgentHookRun);
    },
    find: async (options: {
      where?: Record<string, unknown>;
      take?: number;
      order?: Record<string, string>;
    }) => {
      let rows = runRows.filter((row) =>
        rowMatches(row as unknown as Record<string, unknown>, options.where),
      );
      if (options.order?.createdAt === "DESC") {
        rows = [...rows].sort(
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
        );
      }
      return rows
        .slice(0, options.take ?? rows.length)
        .map((row) => ({ ...row }));
    },
  };

  const executor = {
    run: jest.fn(
      async (
        _handler: string,
        _ctx: Record<string, unknown>,
        _timeoutMs: number,
      ): Promise<string> => '{"decision":"allow"}',
    ),
  };

  const service = new AgentHooksService(
    hookRepo as unknown as Repository<AgentLifecycleHook>,
    runRepo as unknown as Repository<AgentHookRun>,
    executor,
  );

  return { service, hookRows, runRows, updateCalls, executor };
}

describe("AgentHooksService · CRUD", () => {
  it("create 补默认值并派生 createdBy；list 按 priority 降序", async () => {
    const { service } = createHarness();
    const created = await service.create(
      {
        name: " 合规拦截 ",
        event: "PreToolUse",
        handlerType: "command",
        handler: "node check.js",
      },
      ACTOR,
    );
    expect(created).toMatchObject({
      name: "合规拦截",
      event: "PreToolUse",
      matcher: null,
      handlerType: "command",
      handler: "node check.js",
      timeoutMs: 5000,
      onError: "allow",
      enabled: true,
      priority: 0,
      createdBy: "user:alice",
    });
    expect(created.id).toBeTruthy();

    await service.create({
      name: "高优",
      event: "PreToolUse",
      handlerType: "webhook",
      handler: "https://example.test/hook",
      priority: 99,
    });
    const all = await service.list();
    expect(all.map((row) => row.name)).toEqual(["高优", "合规拦截"]);
  });

  it("create 拒绝未知事件、非法 matcher 与越界 timeout", async () => {
    const { service } = createHarness();
    await expect(
      service.create({
        name: "坏",
        event: "NoSuchEvent",
        handlerType: "command",
        handler: "x",
      }),
    ).rejects.toMatchObject({ errorCode: "HOOKS_INVALID_INPUT" });
    await expect(
      service.create({
        name: "坏",
        event: "PreToolUse",
        matcher: "[",
        handlerType: "command",
        handler: "x",
      }),
    ).rejects.toMatchObject({ errorCode: "HOOKS_INVALID_MATCHER" });
    await expect(
      service.create({
        name: "坏",
        event: "PreToolUse",
        handlerType: "command",
        handler: "x",
        timeoutMs: 0,
      }),
    ).rejects.toMatchObject({ errorCode: "HOOKS_INVALID_INPUT" });
  });

  it("update 走带旧 updatedAt 的条件写；不存在抛 HOOKS_NOT_FOUND", async () => {
    const { service, updateCalls } = createHarness();
    const row = await service.create({
      name: "old",
      event: "PreToolUse",
      handlerType: "command",
      handler: "cmd",
    });
    const originalUpdatedAt = row.updatedAt;
    const updated = await service.update(row.id, {
      name: "new",
      enabled: false,
      priority: 5,
      matcher: "^Bash$",
    });
    expect(updated).toMatchObject({
      name: "new",
      enabled: false,
      priority: 5,
      matcher: "^Bash$",
    });
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0].criteria).toEqual({
      id: row.id,
      updatedAt: originalUpdatedAt,
    });
    expect(updateCalls[0].patch).toMatchObject({ name: "new", enabled: false });

    await expect(
      service.update("missing-id", { name: "x" }),
    ).rejects.toMatchObject({ errorCode: "HOOKS_NOT_FOUND" });
  });

  it("update 空 patch 原样返回；条件写 affected=0 抛 HOOKS_STATE_CONFLICT", async () => {
    const { service, hookRows } = createHarness();
    const row = await service.create({
      name: "same",
      event: "PreToolUse",
      handlerType: "command",
      handler: "cmd",
    });
    await expect(service.update(row.id, {})).resolves.toMatchObject({
      name: "same",
    });
    hookRows[0].updatedAt = new Date("2020-01-01T00:00:00.000Z");
    const snapshot = hookRows[0].updatedAt;
    // 读到的 updatedAt 在 update 前被并发改掉：条件写命中 0 → 409。
    jest
      .spyOn(service["hooks"], "findOne")
      .mockImplementationOnce(async () => ({ ...row, updatedAt: snapshot }));
    (
      service["hooks"] as unknown as {
        update: (
          criteria: Record<string, unknown>,
          patch: Record<string, unknown>,
        ) => Promise<{ affected: number }>;
      }
    ).update = async () => ({ affected: 0 });
    await expect(service.update(row.id, { name: "win" })).rejects.toMatchObject(
      { errorCode: "HOOKS_STATE_CONFLICT" },
    );
  });

  it("remove 删除并返回原行；不存在抛 HOOKS_NOT_FOUND", async () => {
    const { service } = createHarness();
    const row = await service.create({
      name: "to-remove",
      event: "Stop",
      handlerType: "command",
      handler: "cmd",
    });
    await expect(service.remove(row.id)).resolves.toMatchObject({
      id: row.id,
    });
    await expect(service.list()).resolves.toEqual([]);
    await expect(service.remove(row.id)).rejects.toMatchObject({
      errorCode: "HOOKS_NOT_FOUND",
    });
  });
});

describe("AgentHooksService · runHooks", () => {
  it("按 priority 顺序逐条执行、只跑 enabled 且 matcher 命中的 hook，并每 hook 一行账本", async () => {
    const { service, runRows, executor } = createHarness();
    await service.create({
      name: "低",
      event: "PreToolUse",
      handlerType: "command",
      handler: "low",
      priority: 0,
    });
    await service.create({
      name: "高",
      event: "PreToolUse",
      handlerType: "command",
      handler: "high",
      priority: 10,
    });
    await service.create({
      name: "禁用",
      event: "PreToolUse",
      handlerType: "command",
      handler: "disabled",
      priority: 99,
      enabled: false,
    });
    await service.create({
      name: "别的",
      event: "PostToolUse",
      handlerType: "command",
      handler: "other",
      priority: 20,
    });
    executor.run.mockImplementation(async (handler: string) => {
      if (handler === "high") {
        return JSON.stringify({
          decision: "allow",
          additionalContext: "高上下文",
        });
      }
      if (handler === "low") {
        return JSON.stringify({
          decision: "ask",
          updatedInput: { path: "/tmp/ok" },
        });
      }
      return "{}";
    });

    const out = await service.runHooks("PreToolUse", {
      sessionId: "sess-1",
      toolName: "Bash",
      input: { command: "ls" },
    });

    expect(executor.run.mock.calls.map((call) => call[0])).toEqual([
      "high",
      "low",
    ]);
    expect(out.decision).toBe("ask");
    expect(out.additionalContext).toBe("高上下文");
    expect(out.updatedInput).toEqual({ path: "/tmp/ok" });
    expect(out.results).toHaveLength(2);
    expect(out.results.map((item) => item.hookName)).toEqual(["高", "低"]);
    expect(out.results.every((item) => item.status === "ok")).toBe(true);
    expect(out.results.every((item) => item.durationMs >= 0)).toBe(true);

    expect(runRows).toHaveLength(2);
    expect(runRows[0]).toMatchObject({
      event: "PreToolUse",
      decision: "allow",
      status: "ok",
      error: null,
      sessionId: "sess-1",
    });
    expect(runRows[1]).toMatchObject({ decision: "ask", status: "ok" });
    expect(runRows[0].hookId).toBe(out.results[0].hookId);
  });

  it("matcher 不匹配的 hook 不执行也不记账", async () => {
    const { service, runRows, executor } = createHarness();
    await service.create({
      name: "只看 Bash",
      event: "PreToolUse",
      matcher: "^Bash$",
      handlerType: "command",
      handler: "bash-hook",
    });
    const skipped = await service.runHooks("PreToolUse", { toolName: "Read" });
    expect(skipped.decision).toBe("allow");
    expect(skipped.results).toEqual([]);
    expect(executor.run).not.toHaveBeenCalled();
    expect(runRows).toHaveLength(0);

    const hit = await service.runHooks("PreToolUse", { toolName: "Bash" });
    expect(hit.results).toHaveLength(1);
    expect(executor.run).toHaveBeenCalledTimes(1);
    expect(runRows).toHaveLength(1);
  });

  it("超时按 onError：deny 记 timeout+deny，allow 记 timeout+allow", async () => {
    const denyHarness = createHarness();
    await denyHarness.service.create({
      name: "超时拒绝",
      event: "PreToolUse",
      handlerType: "command",
      handler: "hang",
      timeoutMs: 20,
      onError: "deny",
    });
    denyHarness.executor.run.mockImplementation(
      () => new Promise<string>(() => undefined),
    );
    const denied = await denyHarness.service.runHooks("PreToolUse");
    expect(denied.decision).toBe("deny");
    expect(denied.results[0]).toMatchObject({
      status: "timeout",
      decision: "deny",
    });
    expect(denied.results[0].error).toContain("超时");
    expect(denyHarness.runRows[0]).toMatchObject({
      status: "timeout",
      decision: "deny",
    });

    const allowHarness = createHarness();
    await allowHarness.service.create({
      name: "超时放行",
      event: "PreToolUse",
      handlerType: "command",
      handler: "hang",
      timeoutMs: 20,
      onError: "allow",
    });
    allowHarness.executor.run.mockImplementation(
      () => new Promise<string>(() => undefined),
    );
    const allowed = await allowHarness.service.runHooks("PreToolUse");
    expect(allowed.decision).toBe("allow");
    expect(allowed.results[0]).toMatchObject({
      status: "timeout",
      decision: "allow",
    });
  });

  it("执行异常按 onError 兜底（error 状态，非 timeout）", async () => {
    const harness = createHarness();
    await harness.service.create({
      name: "抛错拒绝",
      event: "PostToolUse",
      handlerType: "command",
      handler: "boom",
      onError: "deny",
    });
    harness.executor.run.mockRejectedValue(new Error("boom"));
    const out = await harness.service.runHooks("PostToolUse");
    expect(out.decision).toBe("deny");
    expect(out.results[0].status).toBe("error");
    expect(out.results[0].error).toBe("boom");
    expect(harness.runRows[0]).toMatchObject({
      status: "error",
      decision: "deny",
    });
  });

  it("parse 失败默认 allow 且无 extra（service 级）", async () => {
    const { service, executor } = createHarness();
    await service.create({
      name: "非 JSON",
      event: "PostToolUse",
      handlerType: "command",
      handler: "echo",
    });
    executor.run.mockResolvedValue("not json at all");
    const out = await service.runHooks("PostToolUse");
    expect(out.decision).toBe("allow");
    expect(out.results[0].decision).toBe("allow");
    expect(out.additionalContext).toBeUndefined();
    expect(out.updatedInput).toBeUndefined();
  });

  it("阻断不执行：任一 deny 聚合为 deny，调用方据此跳过真实工具执行", async () => {
    const { service, executor } = createHarness();
    await service.create({
      name: "合规拦截",
      event: "PreToolUse",
      handlerType: "command",
      handler: "deny-hook",
    });
    executor.run.mockResolvedValue(JSON.stringify({ decision: "deny" }));
    const executeTool = jest.fn();
    const summary = await service.runHooks("PreToolUse", { toolName: "Bash" });

    if (!isHookDecisionBlocked(summary.decision)) executeTool();
    expect(summary.decision).toBe("deny");
    expect(executeTool).not.toHaveBeenCalled();
  });

  it("testHooks 试跑不写账本；getRuns 支持 limit 与 session 过滤", async () => {
    const { service, runRows } = createHarness();
    await service.create({
      name: "试跑",
      event: "SessionStart",
      handlerType: "command",
      handler: "hello",
    });
    const testOut = await service.testHooks("SessionStart", {
      sessionId: "s-1",
    });
    expect(testOut.decision).toBe("allow");
    expect(runRows).toHaveLength(0);

    await service.runHooks("SessionStart", { sessionId: "s-1" });
    await service.runHooks("SessionStart", { sessionId: "s-2" });
    expect(await service.getRuns(10)).toHaveLength(2);
    const filtered = await service.getRuns(10, "s-1");
    expect(filtered).toHaveLength(1);
    expect(filtered[0].sessionId).toBe("s-1");
    expect(await service.getRuns(10, "nope")).toEqual([]);
    expect(await service.getRuns(1)).toHaveLength(1);
  });

  it("服务侧自己的超时兜底不依赖注入 executor 自律", async () => {
    expect(new HookTimeoutError(10).code).toBe("HOOK_TIMEOUT");
  });

  it("testHooks 支持按 hookId 试跑草稿钩子；getRuns 支持 hookId 与 event 过滤", async () => {
    const { service, runRows } = createHarness();
    const draft = await service.create({
      name: "草稿拦截",
      event: "PreToolUse",
      handlerType: "webhook",
      handler: "https://example.test/draft",
      enabled: false,
    });
    const active = await service.create({
      name: "活跃观测",
      event: "PostToolUse",
      handlerType: "webhook",
      handler: "https://example.test/post",
      enabled: true,
    });

    const dryRun = await service.testHooks(
      "PreToolUse",
      { sessionId: "s-draft", toolName: "run_task" },
      { hookId: draft.id },
    );
    expect(dryRun.results).toHaveLength(1);
    expect(dryRun.results[0].hookId).toBe(draft.id);
    expect(runRows).toHaveLength(0);

    await service.runHooks("PostToolUse", { sessionId: "s-run" });
    const byHook = await service.getRuns(10, undefined, {
      hookId: active.id,
      event: "PostToolUse",
    });
    expect(byHook).toHaveLength(1);
    expect(byHook[0].hookId).toBe(active.id);
    expect(
      await service.getRuns(10, undefined, { event: "SessionStart" }),
    ).toEqual([]);
  });
});
