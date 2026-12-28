/**
 * PERF-06 内存有界回归：AgentDoomLoopGuard LRU + AgentRuntimeService 终态清理 +
 * AgentEventStreamService.steers 有界淘汰与同步释放。
 */
import type { Response } from "express";

import {
  AgentDoomLoopGuard,
  DOOM_LOOP_MAX_ENTRIES,
} from "../agent-doom-loop.guard";
import { AgentEventStreamService } from "../agent-event-stream.service";
import { AgentRuntimeService } from "../agent-runtime.service";

type Any = Record<string, any>;

describe("PERF-06 · AgentDoomLoopGuard 有界 LRU 与 runtime 终态清理", () => {
  it("默认上限 1024：超限时淘汰最久未用会话，counters 与 history 同步有界", () => {
    const guard = new AgentDoomLoopGuard();
    expect(DOOM_LOOP_MAX_ENTRIES).toBe(1024);

    // 写入 1024 个会话
    for (let i = 0; i < DOOM_LOOP_MAX_ENTRIES; i += 1) {
      guard.observe(`s-${i}`, { toolName: "get_task", args: { i } });
    }
    expect(guard.size).toBe(DOOM_LOOP_MAX_ENTRIES);

    // 刷新 s-0 的活跃度（移至 LRU 队尾），并验证 peek 保持只读不改变顺序
    guard.observe("s-0", { toolName: "get_task", args: { i: 0 } });
    expect(guard.peek("s-1")?.count).toBe(1);

    // 新增 5 个会话 → 淘汰最久未用的 s-1..s-5，而刚活跃的 s-0 保留
    for (let j = 0; j < 5; j += 1) {
      guard.observe(`new-${j}`, { toolName: "get_task", args: { j } });
    }
    expect(guard.size).toBe(DOOM_LOOP_MAX_ENTRIES);
    expect((guard as Any).counters.size).toBe(DOOM_LOOP_MAX_ENTRIES);
    expect((guard as Any).history.size).toBe(DOOM_LOOP_MAX_ENTRIES);
    expect(guard.peek("s-0")?.count).toBe(2);
    expect(guard.peek("s-1")).toBeNull();
    expect(guard.peek("s-5")).toBeNull();
    expect(guard.peek("s-6")?.count).toBe(1);
    expect((guard as Any).history.has("s-1")).toBe(false);
    expect((guard as Any).history.has("s-0")).toBe(true);
  });

  it("AgentRuntimeService.run 结束（finally）同步清理 doomGuard 会话状态", async () => {
    const session: Any = {
      id: "sess-doom-clear",
      kind: "chat",
      status: "pending",
      totalSteps: 1,
      budgetJson: null,
      contextJson: null,
      waitingFor: null,
      startedAt: new Date(),
      contextFoldStreak: 0,
    };
    const sessionService = {
      requireById: jest.fn(async () => session),
      markRunning: jest.fn(async () => {
        session.status = "running";
        return true;
      }),
      listSteps: jest.fn(async () => [
        {
          id: "st-1",
          role: "user",
          content: "hello",
          summary: null,
          toolCallId: null,
          toolCallsJson: null,
        },
      ]),
      listToolCalls: jest.fn(async () => []),
      getUsage: jest.fn(async () => ({
        steps: 0,
        tokensIn: 0,
        tokensOut: 0,
        wallClockMs: 0,
      })),
      appendStep: jest.fn(async (_id: string, input: Any) => ({
        id: "st-2",
        seq: 2,
        eventSeq: 2,
        ...input,
      })),
      finish: jest.fn(async (_id: string, status: string) => {
        session.status = status;
      }),
      recordToolCall: jest.fn(async (input: Any) => input),
      tryAppendEvent: jest.fn(async () => 1),
      markWaiting: jest.fn(async () => undefined),
      claimAutoResume: jest.fn(async () => true),
      recordContextFold: jest.fn(async () => undefined),
      updateToolCallByToolCallId: jest.fn(async () => true),
    };
    const budgetService = {
      check: jest.fn(() => ({ ok: true })),
      resolveContextWindow: jest.fn(() => ({
        maxTokens: 24_000,
        minRecentMessages: 12,
        preemptUnrecoverable: false,
      })),
    };
    const aiService = {
      chatMultimodal: jest.fn(async () => ({
        content: "done",
        toolCalls: [],
        usage: { tokensIn: 1, tokensOut: 1 },
        model: "test-model",
      })),
      getActiveRoute: jest.fn(async () => ({
        provider: "test",
        model: "test-model",
      })),
    };

    const runtime = new AgentRuntimeService(
      sessionService as never,
      budgetService as never,
      aiService as never,
    );
    const guard = new AgentDoomLoopGuard();
    guard.observe(session.id, { toolName: "get_task", args: { id: "t-1" } });
    expect(guard.peek(session.id)?.count).toBe(1);
    runtime.setDoomLoopGuard(guard);

    const outcome = await runtime.run(session.id);
    expect(outcome.status).toBe("succeeded");
    expect(guard.peek(session.id)).toBeNull();
    expect(guard.size).toBe(0);
  });
});

describe("PERF-06 · AgentEventStreamService.steers 有界与清理", () => {
  function makeStream(
    opts: {
      status?: string;
      cacheLimit?: number;
      redisFails?: boolean;
    } = {},
  ) {
    const statusById = new Map<string, string>();
    const defaultStatus = opts.status ?? "running";
    const sessions = {
      requireById: jest.fn(async (id: string) => ({
        id,
        kind: "chat",
        status: statusById.get(id) ?? defaultStatus,
        totalSteps: 1,
        contextJson: null,
      })),
      findById: jest.fn(async (id: string) => ({
        id,
        kind: "chat",
        status: statusById.get(id) ?? defaultStatus,
        totalSteps: 1,
        contextJson: null,
      })),
      appendStep: jest.fn(async (_id: string, input: Any) => ({
        id: "step-1",
        seq: 2,
        eventSeq: 2,
        ...input,
      })),
      finish: jest.fn(async (id: string, status: string) => {
        statusById.set(id, status);
      }),
      reopenForResume: jest.fn(async () => true),
      settleApprovalsForAbortedSession: jest.fn(async () => ({
        expired: 0,
        settled: 0,
      })),
    };
    const redisLists = new Map<string, string[]>();
    const redis = {
      set: jest.fn(async () => "OK"),
      publish: jest.fn(async () => 1),
      rpush: jest.fn(async (key: string, val: string) => {
        if (opts.redisFails) throw new Error("redis unavailable");
        const list = redisLists.get(key) ?? [];
        list.push(val);
        redisLists.set(key, list);
        return list.length;
      }),
      expire: jest.fn(async () => 1),
      lrange: jest.fn(async (key: string) => [...(redisLists.get(key) ?? [])]),
      del: jest.fn(async (key: string) => (redisLists.delete(key) ? 1 : 0)),
    };
    const config = {
      get: jest.fn((key: string) =>
        key === "agent.streamSessionCacheLimit" ? opts.cacheLimit : undefined,
      ),
    };
    const dataSource = { query: jest.fn(async () => []) };
    const svc = new AgentEventStreamService(
      config as never,
      sessions as never,
      dataSource as never,
    );
    (svc as Any).getPublisher = () => redis;
    (svc as Any).ensureSubscriber = () => undefined;
    return { svc, redis, statusById };
  }

  it("Redis 写入成功时本地 steers 不滞留（对齐 SteerInboxService.park）", async () => {
    const { svc, redis } = makeStream({ status: "running", redisFails: false });
    const res = await svc.sendMessageAndResume("s-ok", {
      content: "继续检查",
      mode: "steer",
      actor: "alice",
    });
    expect(res.action).toBe("steered");
    expect(redis.rpush).toHaveBeenCalledTimes(1);
    expect((svc as Any).steers.size).toBe(0);
    expect(await svc.drainSteers("s-ok")).toEqual([
      "[用户补充（alice）] 继续检查",
    ]);
  });

  it("Redis 失败回落时 steers 受 BoundedSessionMap 限制，按最近写入序淘汰旧会话", async () => {
    const { svc } = makeStream({
      status: "running",
      cacheLimit: 3,
      redisFails: true,
    });
    for (const id of ["s1", "s2", "s3"]) {
      await svc.sendMessageAndResume(id, {
        content: `msg-${id}`,
        mode: "steer",
        actor: "alice",
      });
    }
    expect((svc as Any).steers.size).toBe(3);

    // 刷新 s1 写入序，再写 s4 → 最久未写的 s2 被淘汰，s1 保留
    await svc.sendMessageAndResume("s1", {
      content: "msg-s1-b",
      mode: "steer",
      actor: "alice",
    });
    await svc.sendMessageAndResume("s4", {
      content: "msg-s4",
      mode: "steer",
      actor: "alice",
    });

    expect((svc as Any).steers.size).toBe(3);
    expect((svc as Any).steers.has("s2")).toBe(false);
    expect((svc as Any).steers.has("s1")).toBe(true);
    expect((svc as Any).steers.has("s3")).toBe(true);
    expect((svc as Any).steers.has("s4")).toBe(true);
  });

  it("requestAbort 与 retireTerminalSession 同步清除本地 steers", async () => {
    const { svc, statusById } = makeStream({
      status: "running",
      redisFails: true,
    });
    await svc.sendMessageAndResume("s-abort", {
      content: "steer-a",
      mode: "steer",
      actor: "alice",
    });
    expect((svc as Any).steers.has("s-abort")).toBe(true);

    await svc.requestAbort("s-abort", "admin");
    expect((svc as Any).steers.has("s-abort")).toBe(false);

    // 终态会话 stream 收尾时 retireTerminalSession 同样清理 steers
    await svc.sendMessageAndResume("s-term", {
      content: "steer-b",
      mode: "steer",
      actor: "alice",
    });
    expect((svc as Any).steers.has("s-term")).toBe(true);
    statusById.set("s-term", "succeeded");

    const res = {
      setHeader: jest.fn(),
      write: jest.fn(() => true),
      writableEnded: false,
      end: jest.fn(),
    } as unknown as Response;
    const ac = new AbortController();
    ac.abort();
    await svc.streamSession("s-term", { res, signal: ac.signal, fromSeq: 0 });
    expect((svc as Any).steers.has("s-term")).toBe(false);
  });
});
