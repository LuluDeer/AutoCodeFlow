import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentEventStreamService } from "../runtime/agent-event-stream.service";
import {
  MUTATION_IDEMPOTENCY_DEFAULT_MAX_ENTRIES,
  MUTATION_IDEMPOTENCY_DEFAULT_TTL_MS,
  MutationIdempotencyCache,
  mutationIdempotencyKey,
  normalizeMutationId,
} from "../runtime/agent-mutation-idempotency";

/**
 * R16：写操作 `mutationId` 幂等缓存 + send/abort 写面接线。
 *
 * 级别：单测 + 内存替身（假 sessions / 假 Redis）。断言的是**实际副作用**：
 * appendStep 调了几次、finish 调了几次、两个调用是否拿到同一份结果。
 * 未覆盖（需要真 PG/真多副本）：跨进程去重、缓存与数据库 CAS 的并发边界。
 */

type Any = Record<string, any>;

const SID = "66666666-6666-4666-8666-666666666666";

function viewer(id: number, username: string): AuthUser {
  return {
    id,
    username,
    email: `${username}@example.com`,
    role: UserRole.ADMIN,
    isActive: true,
  } as AuthUser;
}

function makeSendService(status = "pending") {
  const session: Any = {
    id: SID,
    kind: "chat",
    status,
    totalSteps: 0,
    contextJson: null,
  };
  const appended: Any[] = [];
  let seq = 0;
  const sessions = {
    requireById: jest.fn(async () => session),
    appendStep: jest.fn(async (_sid: string, input: Any) => {
      seq += 1;
      const row = { id: `step-${seq}`, seq, eventSeq: seq + 100, ...input };
      appended.push(row);
      return row;
    }),
    reopenForResume: jest.fn(async () => false),
  };
  const svc = new AgentEventStreamService(
    { get: jest.fn(() => undefined) } as never,
    sessions as never,
    { query: jest.fn() } as never,
  );
  (svc as Any).ensureSubscriber = () => undefined;
  (svc as Any).publishDurableEvent = jest.fn();
  const redis = {
    rpush: jest.fn(async () => 1),
    expire: jest.fn(async () => 1),
  };
  (svc as Any).getPublisher = () => redis;
  const enqueued: Any[] = [];
  svc.enqueueResume = async (
    sid: string,
    stepSeq: number,
    mode: "followup" | "steer",
  ) => {
    enqueued.push({ sid, stepSeq, mode });
  };
  return { svc, sessions, appended, enqueued, redis };
}

function makeAbortService(initialStatus = "running", freshStatus = "aborted") {
  const sessions = {
    requireById: jest.fn(async () => ({ id: SID, status: initialStatus })),
    finish: jest.fn(async () => undefined),
    findById: jest.fn(async () => ({ id: SID, status: freshStatus })),
    settleApprovalsForAbortedSession: jest.fn(async () => ({
      expired: 0,
      settled: 0,
    })),
  };
  const svc = new AgentEventStreamService(
    { get: jest.fn(() => undefined) } as never,
    sessions as never,
    { query: jest.fn() } as never,
  );
  (svc as Any).ensureSubscriber = () => undefined;
  (svc as Any).getPublisher = () => ({
    set: jest.fn(async () => "OK"),
    publish: jest.fn(async () => 1),
  });
  (svc as Any).relay = jest.fn();
  return { svc, sessions };
}

describe("R16 MutationIdempotencyCache", () => {
  it("默认参数导出与兜底值一致", () => {
    expect(MUTATION_IDEMPOTENCY_DEFAULT_TTL_MS).toBe(60_000);
    expect(MUTATION_IDEMPOTENCY_DEFAULT_MAX_ENTRIES).toBe(512);
    const cache = new MutationIdempotencyCache();
    expect(cache.size).toBe(0);
    expect(cache.inflightSize).toBe(0);
  });

  it("同 key 并发只执行一次 fn，所有等待者拿到同一份结果", async () => {
    const cache = new MutationIdempotencyCache();
    let release: (value: string) => void = () => undefined;
    const fn = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    const a = cache.run("k", fn);
    const b = cache.run("k", fn);
    await Promise.resolve();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(cache.inflightSize).toBe(1);
    release("same-result");
    expect(await a).toBe("same-result");
    expect(await b).toBe("same-result");
    expect(cache.inflightSize).toBe(0);
    expect(cache.size).toBe(1);
  });

  it("TTL 内重试命中缓存不重复执行；过期后重新执行", async () => {
    let now = 1_000;
    const cache = new MutationIdempotencyCache({ ttlMs: 100, now: () => now });
    const fn = jest.fn(async () => ({ n: fn.mock.calls.length }));
    const first = await cache.run("k", fn);
    const second = await cache.run("k", fn);
    expect(second).toBe(first);
    expect(fn).toHaveBeenCalledTimes(1);
    now += 101;
    const third = await cache.run("k", fn);
    expect(third).not.toBe(first);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("容量上限 LRU：命中刷新顺序，超出上限淘汰最久未使用", async () => {
    const cache = new MutationIdempotencyCache({ maxEntries: 2 });
    const calls: string[] = [];
    const fn = (key: string) => async () => {
      calls.push(key);
      return key;
    };
    await cache.run("a", fn("a"));
    await cache.run("b", fn("b"));
    expect(cache.size).toBe(2);
    // 命中 a 把它移到队尾 ⇒ 再写 c 时淘汰 b。
    expect(cache.get("a")).toBe("a");
    await cache.run("c", fn("c"));
    expect(cache.size).toBe(2);
    expect(cache.get("b")).toBeUndefined();
    await cache.run("b", fn("b"));
    expect(calls).toEqual(["a", "b", "c", "b"]);
  });

  it("失败不缓存：重试会重新执行，in-flight 被清掉", async () => {
    const cache = new MutationIdempotencyCache();
    const fn = jest
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce("ok");
    await expect(cache.run("k", fn)).rejects.toThrow("boom");
    expect(cache.inflightSize).toBe(0);
    expect(cache.size).toBe(0);
    await expect(cache.run("k", fn)).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("跨用户/跨会话/跨操作的作用域键互不相同，不共享结果", () => {
    const base = {
      operation: "send_message",
      subject: "user:1",
      sessionId: SID,
    };
    const key = mutationIdempotencyKey(base, "m-1");
    expect(key).not.toBe(
      mutationIdempotencyKey({ ...base, subject: "user:2" }, "m-1"),
    );
    expect(key).not.toBe(
      mutationIdempotencyKey({ ...base, sessionId: "other-session" }, "m-1"),
    );
    expect(key).not.toBe(
      mutationIdempotencyKey({ ...base, operation: "abort_session" }, "m-1"),
    );
    expect(key).toBe(mutationIdempotencyKey({ ...base }, "m-1"));
  });

  it("normalizeMutationId：非字符串/空白按未提供处理", () => {
    expect(normalizeMutationId(undefined)).toBeNull();
    expect(normalizeMutationId("")).toBeNull();
    expect(normalizeMutationId("   ")).toBeNull();
    expect(normalizeMutationId(42)).toBeNull();
    expect(normalizeMutationId("  m-1  ")).toBe("m-1");
  });
});

describe("R16 sendMessageAndResume mutationId 接线", () => {
  it("同 mutationId 并发：只落一条 step、只入队一次，两个调用拿到同一份结果", async () => {
    const { svc, appended, enqueued } = makeSendService("pending");
    const options = {
      content: "同一个请求",
      actor: "alice",
      mutationId: "m-1",
    };
    const [a, b] = await Promise.all([
      svc.sendMessageAndResume(SID, options),
      svc.sendMessageAndResume(SID, options),
    ]);

    expect(appended).toHaveLength(1);
    expect(enqueued).toHaveLength(1);
    expect(a).toBe(b);
    expect(a).toMatchObject({ sessionId: SID, stepSeq: 1, action: "enqueued" });
  });

  it("同 mutationId 串行重试：命中缓存不再写第二次", async () => {
    const { svc, appended } = makeSendService("pending");
    const first = await svc.sendMessageAndResume(SID, {
      content: "同一条",
      actor: "alice",
      mutationId: "m-2",
    });
    const second = await svc.sendMessageAndResume(SID, {
      content: "同一条",
      actor: "alice",
      mutationId: "m-2",
    });

    expect(appended).toHaveLength(1);
    expect(second).toBe(first);
  });

  it("不同 mutationId 各自执行", async () => {
    const { svc, appended } = makeSendService("pending");
    await svc.sendMessageAndResume(SID, {
      content: "a",
      actor: "alice",
      mutationId: "m-a",
    });
    await svc.sendMessageAndResume(SID, {
      content: "b",
      actor: "alice",
      mutationId: "m-b",
    });
    expect(appended).toHaveLength(2);
  });

  it("跨用户隔离：同 mutationId、不同 subject 各自执行", async () => {
    const { svc, appended } = makeSendService("pending");
    const [a, b] = await Promise.all([
      svc.sendMessageAndResume(SID, {
        content: "hi",
        actor: "alice",
        viewer: viewer(1, "alice"),
        mutationId: "shared-mutation-id",
      }),
      svc.sendMessageAndResume(SID, {
        content: "hi",
        actor: "bob",
        viewer: viewer(2, "bob"),
        mutationId: "shared-mutation-id",
      }),
    ]);
    expect(appended).toHaveLength(2);
    expect(a.stepSeq).toBe(1);
    expect(b.stepSeq).toBe(2);
  });

  it("未带 mutationId：行为不变（每次调用都执行）", async () => {
    const { svc, appended } = makeSendService("pending");
    await svc.sendMessageAndResume(SID, { content: "x", actor: "alice" });
    await svc.sendMessageAndResume(SID, { content: "x", actor: "alice" });
    expect(appended).toHaveLength(2);
  });
});

describe("R16 requestAbort mutationId 接线", () => {
  it("同 mutationId 并发：finish 只执行一次，返回同一结果", async () => {
    const { svc, sessions } = makeAbortService();
    const [a, b] = await Promise.all([
      svc.requestAbort(SID, "alice", undefined, "abort-1"),
      svc.requestAbort(SID, "alice", undefined, "abort-1"),
    ]);

    expect(sessions.finish).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    expect(a).toMatchObject({
      sessionId: SID,
      status: "aborted",
      aborted: true,
    });
  });

  it("跨用户隔离：同 mutationId、不同 viewer 各自执行", async () => {
    const { svc, sessions } = makeAbortService();
    await Promise.all([
      svc.requestAbort(SID, "alice", viewer(1, "alice"), "shared-abort"),
      svc.requestAbort(SID, "bob", viewer(2, "bob"), "shared-abort"),
    ]);
    expect(sessions.finish).toHaveBeenCalledTimes(2);
  });
});
