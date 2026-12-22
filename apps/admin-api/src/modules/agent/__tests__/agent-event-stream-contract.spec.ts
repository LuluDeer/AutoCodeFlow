/**
 * 定向测试：Agent 实时事件流契约（synced 快照 / replay 截断 / 跨副本 delta 累积）。
 * 级别：单测 + 真内存状态机 + 假 DB/Redis/res。断言实际写出的 SSE 帧与 accumulator 内容。
 */
import type { Response } from "express";
import {
  AGENT_STREAM_SESSION_CACHE_LIMIT,
  AgentEventStreamService,
} from "../runtime/agent-event-stream.service";

type Any = Record<string, any>;

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

function parseFrames(writes: string[]): Array<{ event?: string; data: Any }> {
  const frames: Array<{ event?: string; data: Any }> = [];
  let event: string | undefined;
  for (const chunk of writes) {
    if (chunk.startsWith("event: ")) {
      event = chunk.slice(7).trim();
      continue;
    }
    if (chunk.startsWith("data: ")) {
      frames.push({ event, data: JSON.parse(chunk.slice(6).trim()) });
      event = undefined;
    }
  }
  return frames;
}

function makeRes(): { res: Response; writes: string[] } {
  const writes: string[] = [];
  const res = {
    writableEnded: false,
    setHeader: jest.fn(),
    flushHeaders: jest.fn(),
    write: jest.fn((chunk: string) => {
      writes.push(chunk);
      return true;
    }),
    end: jest.fn(),
  } as unknown as Response;
  return { res, writes };
}

function makeService(rows: Any[] = []) {
  const session = {
    id: SESSION_ID,
    kind: "chat",
    status: "running",
    totalSteps: 1,
    contextJson: null,
  };
  const sessions = {
    requireById: jest.fn(async () => session),
    findById: jest.fn(async () => session),
  };
  const dataSource = { query: jest.fn(async () => rows) };
  const config = { get: jest.fn(() => undefined) };
  const svc = new AgentEventStreamService(
    config as never,
    sessions as never,
    dataSource as never,
  );
  (svc as Any).ensureSubscriber = () => undefined;
  return { svc, dataSource, session };
}

describe("AgentEventStreamService stream contract", () => {
  const originalSetInterval = global.setInterval;
  const originalClearInterval = global.clearInterval;

  beforeEach(() => {
    // 心跳定时器在测试里立即触发一次 ping 即可，避免 15s 真实等待。
    (global as Any).setInterval = jest.fn((fn: () => void) => {
      fn();
      return { unref: jest.fn() } as Any;
    });
    (global as Any).clearInterval = jest.fn();
  });

  afterEach(() => {
    (global as Any).setInterval = originalSetInterval;
    (global as Any).clearInterval = originalClearInterval;
  });

  it("synced 帧携带 accumulator 快照并保留 activeStream/lastSeq", async () => {
    const { svc } = makeService([]);
    svc.accumulator.append(SESSION_ID, { type: "token_delta", text: "你" }, 3);
    svc.accumulator.append(SESSION_ID, { type: "token_delta", text: "好" }, 4);
    svc.accumulator.append(SESSION_ID, {
      type: "reasoning_delta",
      text: "思考",
    });
    svc.accumulator.append(
      SESSION_ID,
      { type: "phase_changed", phase: "tool" },
      5,
    );
    const { res, writes } = makeRes();
    const ac = new AbortController();
    ac.abort(); // 让主循环在 synced 后立即退出
    await svc.streamSession(SESSION_ID, { res, signal: ac.signal, fromSeq: 2 });
    const synced = parseFrames(writes).find((f) => f.event === "synced");
    expect(synced?.data).toMatchObject({
      sessionId: SESSION_ID,
      lastSeq: 2,
      status: "running",
      activeStream: true,
      hasMore: false,
      truncated: false,
      snapshot: { content: "你好", reasoning: "思考", phase: "tool" },
    });
  });

  it("synced.status 取重放后的最新状态，不被重放前陈旧快照盖过", async () => {
    const { svc } = makeService([]);
    (svc as Any).sessions.requireById = jest.fn(async () => ({
      id: SESSION_ID,
      status: "running",
    }));
    (svc as Any).sessions.findById = jest.fn(async () => ({
      id: SESSION_ID,
      status: "succeeded",
    }));
    const { res, writes } = makeRes();
    const ac = new AbortController();
    ac.abort();
    await svc.streamSession(SESSION_ID, { res, signal: ac.signal, fromSeq: 0 });
    const synced = parseFrames(writes).find((f) => f.event === "synced");
    expect(synced?.data.status).toBe("succeeded");
  });

  it("DB 重放的历史终态不写 terminalKinds，不污染当前世代", async () => {
    const rows = [
      {
        seq: 1,
        kind: "session_finished",
        payload: { status: "failed" },
        createdAt: new Date(0).toISOString(),
      },
    ];
    const { svc } = makeService(rows);
    const { res, writes } = makeRes();
    const ac = new AbortController();
    ac.abort();
    await svc.streamSession(SESSION_ID, { res, signal: ac.signal, fromSeq: 0 });
    expect(svc.hasTerminalEvent(SESSION_ID)).toBe(false);
    expect(parseFrames(writes).some((f) => f.event === "event")).toBe(true);
  });

  it("replay 超过 5000 条时只发 5000 条，synced 标记 hasMore/truncated", async () => {
    const rows = Array.from({ length: 5001 }, (_, i) => ({
      seq: i + 1,
      kind: "step_appended",
      payload: { n: i },
      createdAt: new Date(0).toISOString(),
    }));
    const { svc, dataSource } = makeService(rows);
    const { res, writes } = makeRes();
    const ac = new AbortController();
    ac.abort();
    await svc.streamSession(SESSION_ID, { res, signal: ac.signal, fromSeq: 0 });
    expect(dataSource.query).toHaveBeenCalledWith(
      expect.stringContaining("LIMIT $3"),
      [SESSION_ID, 0, 5001],
    );
    const frames = parseFrames(writes);
    expect(frames.filter((f) => f.event === "event")).toHaveLength(5000);
    const synced = frames.find((f) => f.event === "synced");
    expect(synced?.data).toMatchObject({
      lastSeq: 5000,
      hasMore: true,
      truncated: true,
      activeStream: false,
    });
    expect(synced?.data.snapshot).toBeUndefined();
  });

  it("replay() 可选 meta 回调保持数字返回值兼容", async () => {
    const { svc } = makeService([]);
    const meta: Any = { hasMore: false, truncated: false, count: 0 };
    const result = await (svc as Any).replay(SESSION_ID, 0, jest.fn(), meta);
    expect(result).toBe(0);
    expect(meta).toEqual({ hasMore: false, truncated: false, count: 0 });
  });

  it("终态先到后，后到的 running/started durable 事件不再 dispatch/relay", () => {
    const { svc } = makeService([]);
    const dispatched: Any[] = [];
    const relayed: Any[] = [];
    (svc as Any).dispatch = (sid: string, event: string, payload: Any) => {
      dispatched.push({ sid, event, payload });
    };
    (svc as Any).relay = (payload: Any) => relayed.push(payload);

    svc.publishDurableEvent(SESSION_ID, {
      seq: 1,
      kind: "status_changed",
      payload: { status: "succeeded" },
    });
    expect(svc.hasTerminalEvent(SESSION_ID)).toBe(true);
    svc.publishDurableEvent(SESSION_ID, {
      seq: 2,
      kind: "status_changed",
      payload: { status: "running" },
    });
    svc.publishDurableEvent(SESSION_ID, {
      seq: 3,
      kind: "session_started",
      payload: {},
    });

    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].payload.seq).toBe(1);
    expect(relayed).toHaveLength(1);
    expect(relayed[0].event.seq).toBe(1);
  });

  it("handleRemote 的 delta 分支 append 到本实例 accumulator 后再 dispatch", () => {
    const { svc } = makeService([]);
    const received: Any[] = [];
    (svc as Any).subscribers.add({
      sessionId: SESSION_ID,
      queue: [],
      overflowed: false,
      wake: jest.fn(),
    });
    (svc as Any).dispatch = (sid: string, event: string, payload: Any) => {
      received.push({ sid, event, payload });
    };
    const envelope = {
      instanceId: "remote-instance",
      sessionId: SESSION_ID,
      delta: { type: "token_delta", text: "远" },
    };
    (svc as Any).handleRemote(JSON.stringify(envelope));
    expect(received).toEqual([
      { sid: SESSION_ID, event: "delta", payload: envelope.delta },
    ]);
    expect(svc.accumulator.snapshot(SESSION_ID)).toMatchObject({
      content: "远",
      active: true,
    });
  });

  it("subscribeAbort 会建立 relay 订阅，远端 abort 帧触发同一个回调", () => {
    const { svc } = makeService([]);
    let ensureCalled = 0;
    (svc as Any).ensureSubscriber = () => {
      ensureCalled += 1;
    };
    const fired: string[] = [];
    svc.subscribeAbort(SESSION_ID, () => fired.push("abort"));
    expect(ensureCalled).toBe(1);
    (svc as Any).handleRemote(
      JSON.stringify({
        instanceId: "remote-instance",
        sessionId: SESSION_ID,
        abort: true,
      }),
    );
    expect(fired).toEqual(["abort"]);
  });
});

describe("sendMessageAndResume terminal rejection", () => {
  function makeSendService(status: string) {
    const session: Any = {
      id: SESSION_ID,
      kind: "chat",
      status,
      totalSteps: 1,
      contextJson: null,
    };
    const sessions = {
      requireById: jest.fn(async () => session),
      appendStep: jest.fn(async (_id: string, input: Any) => ({
        id: "step-1",
        seq: 9,
        eventSeq: 10,
        ...input,
      })),
      reopenForResume: jest.fn(async () => false),
    };
    const config = { get: jest.fn(() => undefined) };
    const svc = new AgentEventStreamService(
      config as never,
      sessions as never,
      {
        query: jest.fn(),
      } as never,
    );
    (svc as Any).ensureSubscriber = () => undefined;
    const publishDurableEvent = jest.fn();
    (svc as Any).publishDurableEvent = publishDurableEvent;
    const redis = {
      rpush: jest.fn(async () => 1),
      expire: jest.fn(async () => 1),
      lrange: jest.fn(async () => []),
      del: jest.fn(async () => 1),
    };
    (svc as Any).getPublisher = () => redis;
    const enqueued: Any[] = [];
    svc.enqueueResume = async (sid: string, stepSeq: number, mode: string) => {
      enqueued.push({ sid, stepSeq, mode });
    };
    return { svc, sessions, enqueued, publishDurableEvent, redis };
  }

  it.each(["succeeded", "aborted", "budget_exceeded"])(
    "%s 会话追加消息返回 rejected_terminal，零 step/零事件/零队列副作用",
    async (status) => {
      const { svc, sessions, enqueued, publishDurableEvent, redis } =
        makeSendService(status);
      const result = await svc.sendMessageAndResume(SESSION_ID, {
        content: "再问一句",
        actor: "tester",
      });
      expect(result).toMatchObject({
        sessionId: SESSION_ID,
        status,
        stepSeq: 0,
        action: "rejected_terminal",
      });
      expect(typeof result.reason).toBe("string");
      expect((result.reason ?? "").length).toBeGreaterThan(0);
      // 零副作用：不写 step、不写 step_appended 事件、不进 steer/队列/Redis。
      expect(sessions.appendStep).not.toHaveBeenCalled();
      expect(publishDurableEvent).not.toHaveBeenCalled();
      expect(sessions.reopenForResume).not.toHaveBeenCalled();
      expect(redis.rpush).not.toHaveBeenCalled();
      expect(redis.expire).not.toHaveBeenCalled();
      expect(enqueued).toEqual([]);
    },
  );

  it("非终态会话仍返回 enqueued，保持旧契约", async () => {
    const { svc, enqueued, sessions } = makeSendService("pending");
    const result = await svc.sendMessageAndResume(SESSION_ID, {
      content: "继续",
      actor: "tester",
    });
    expect(result.action).toBe("enqueued");
    expect(result.reason).toBeUndefined();
    expect(enqueued).toHaveLength(1);
    expect(sessions.reopenForResume).not.toHaveBeenCalled();
  });

  it("终态→reopenForResume 成功→running 放行；失败重开仍吞帧", async () => {
    const { svc, sessions } = makeSendService("failed");
    sessions.reopenForResume.mockResolvedValue(true);
    // 恢复真实 publishDurableEvent（helper 默认 stub 以断言零副作用）。
    const proto = Object.getPrototypeOf(svc);
    (svc as Any).publishDurableEvent = proto.publishDurableEvent.bind(svc);
    (svc as Any).relay = jest.fn();
    const dispatched: Any[] = [];
    (svc as Any).dispatch = (_sid: string, _event: string, payload: Any) => {
      dispatched.push(payload);
    };

    svc.publishDurableEvent(SESSION_ID, {
      seq: 5,
      kind: "status_changed",
      payload: { status: "failed" },
    });
    expect(svc.hasTerminalEvent(SESSION_ID)).toBe(true);
    await svc.sendMessageAndResume(SESSION_ID, {
      content: "恢复",
      actor: "tester",
    });
    expect(sessions.reopenForResume).toHaveBeenCalled();
    expect(svc.hasTerminalEvent(SESSION_ID)).toBe(false);
    svc.publishDurableEvent(SESSION_ID, {
      seq: 7,
      kind: "status_changed",
      payload: { status: "running" },
    });
    expect(dispatched.some((p) => p.seq === 7)).toBe(true);
  });

  it("reopenForResume 返回 false 时不清理终态屏障", async () => {
    const { svc } = makeSendService("failed");
    const proto = Object.getPrototypeOf(svc);
    (svc as Any).publishDurableEvent = proto.publishDurableEvent.bind(svc);
    (svc as Any).relay = jest.fn();
    svc.publishDurableEvent(SESSION_ID, {
      seq: 5,
      kind: "status_changed",
      payload: { status: "failed" },
    });
    await svc.sendMessageAndResume(SESSION_ID, {
      content: "恢复",
      actor: "tester",
    });
    expect(svc.hasTerminalEvent(SESSION_ID)).toBe(true);
  });

  it("显式 reopen 总是清理终态屏障；未调用则保持（不做跨命名空间 seq 比较）", () => {
    const proto = Object.getPrototypeOf(makeSendService("failed").svc);
    const withReopen = makeSendService("failed");
    (withReopen.svc as Any).publishDurableEvent =
      proto.publishDurableEvent.bind(withReopen.svc);
    (withReopen.svc as Any).relay = jest.fn();
    withReopen.svc.publishDurableEvent(SESSION_ID, {
      seq: 5,
      kind: "status_changed",
      payload: { status: "failed" },
    });
    expect(withReopen.svc.hasTerminalEvent(SESSION_ID)).toBe(true);
    // stepSeq 与 event.seq 是不同计数器：传小值也清，避免合法恢复被吞
    withReopen.svc.clearTerminalForResume(SESSION_ID, 1);
    expect(withReopen.svc.hasTerminalEvent(SESSION_ID)).toBe(false);

    const withoutReopen = makeSendService("failed");
    (withoutReopen.svc as Any).publishDurableEvent =
      proto.publishDurableEvent.bind(withoutReopen.svc);
    (withoutReopen.svc as Any).relay = jest.fn();
    withoutReopen.svc.publishDurableEvent(SESSION_ID, {
      seq: 5,
      kind: "status_changed",
      payload: { status: "failed" },
    });
    expect(withoutReopen.svc.hasTerminalEvent(SESSION_ID)).toBe(true);
  });
});

describe("requestAbort winner semantics", () => {
  function makeAbortService(initialStatus: string, freshStatus: string) {
    const sessions = {
      requireById: jest.fn(async () => ({
        id: SESSION_ID,
        status: initialStatus,
      })),
      finish: jest.fn(async () => undefined),
      findById: jest.fn(async () => ({
        id: SESSION_ID,
        status: freshStatus,
      })),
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

  it("并发输家：finish 未赢时 aborted=false，状态取实际终态", async () => {
    const { svc, sessions } = makeAbortService("running", "succeeded");
    const result = await svc.requestAbort(SESSION_ID, "admin");
    expect(sessions.finish).toHaveBeenCalled();
    expect(sessions.settleApprovalsForAbortedSession).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      sessionId: SESSION_ID,
      status: "succeeded",
      aborted: false,
    });
  });

  it("赢家：重读为 aborted 时 aborted=true", async () => {
    const { svc, sessions } = makeAbortService("running", "aborted");
    const result = await svc.requestAbort(SESSION_ID, "admin");
    // R33：finish 的选项带 abortedBy；abort 后幂等重放审批收口（本替身里
    // finish 不会自己收口，由 requestAbort 在重读 aborted 后调用）
    expect(sessions.finish).toHaveBeenCalledWith(
      SESSION_ID,
      "aborted",
      expect.objectContaining({ abortedBy: "admin" }),
    );
    expect(sessions.settleApprovalsForAbortedSession).toHaveBeenCalledWith(
      SESSION_ID,
      "admin",
    );
    expect(result.aborted).toBe(true);
    expect(result.status).toBe("aborted");
  });

  it("原本已终态：不调 finish，aborted=false", async () => {
    const { svc, sessions } = makeAbortService("aborted", "aborted");
    const result = await svc.requestAbort(SESSION_ID, "admin");
    expect(sessions.finish).not.toHaveBeenCalled();
    // 历史遗留幽灵单：已 aborted 也幂等重放一次收口
    expect(sessions.settleApprovalsForAbortedSession).toHaveBeenCalledWith(
      SESSION_ID,
      "admin",
    );
    expect(result.aborted).toBe(false);
  });

  it("审批收口抛错只 warn：abort 结果与广播不受影响", async () => {
    const { svc, sessions } = makeAbortService("running", "aborted");
    sessions.settleApprovalsForAbortedSession.mockRejectedValueOnce(
      new Error("cleanup db down"),
    );
    const result = await svc.requestAbort(SESSION_ID, "admin");
    expect(result).toMatchObject({ status: "aborted", aborted: true });
    expect((svc as Any).relay).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      abort: true,
    });
  });

  it("旧替身无收口方法：optional 调用不抛错", async () => {
    const { svc, sessions } = makeAbortService("running", "aborted");
    delete (sessions as Any).settleApprovalsForAbortedSession;
    await expect(svc.requestAbort(SESSION_ID, "admin")).resolves.toMatchObject({
      aborted: true,
    });
  });
});

/**
 * C8 回归：两张进程内会话表必须**有界**（accumulator / terminalKinds）。
 *
 * 断言的量级口径：按会话数上限（默认 512）+ 最近写入序淘汰；终态会话在 stream 收尾
 * 时主动释放；模块销毁清空。淘汰只允许影响「内存快照」（token/reasoning 尾巴与
 * active 提示这一层非持久状态），事件重放必须仍然 100% 走 agent_events 表。
 */
describe("AgentEventStreamService 进程内会话缓存有界（C8）", () => {
  function sid(n: number): string {
    return `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
  }

  function stubRelay(svc: AgentEventStreamService): Any[] {
    const relayed: Any[] = [];
    (svc as Any).relay = (payload: Any) => relayed.push(payload);
    return relayed;
  }

  it("默认上限是导出的 512，便于测试与运维口径对齐", () => {
    expect(AGENT_STREAM_SESSION_CACHE_LIMIT).toBe(512);
  });

  it("写 600 个会话后 accumulator 不超过 512，最旧被淘汰、最新保留", () => {
    const { svc } = makeService([]);
    for (let i = 0; i < 600; i += 1) {
      svc.accumulator.append(sid(i), { type: "token_delta", text: `t${i}` });
    }
    expect(svc.accumulator.size).toBe(AGENT_STREAM_SESSION_CACHE_LIMIT);
    // 插入序最早的 88 个会话被淘汰，尾部仍可续传。
    expect(svc.accumulator.snapshot(sid(0))).toBeNull();
    expect(svc.accumulator.snapshot(sid(87))).toBeNull();
    expect(svc.accumulator.snapshot(sid(88))).toMatchObject({ content: "t88" });
    expect(svc.accumulator.snapshot(sid(599))).toMatchObject({
      content: "t599",
    });
  });

  it("有本地订阅者的直播会话不被淘汰（淘汰只打已收尾的会话）", () => {
    const { svc } = makeService([]);
    (svc as Any).subscribers.add({
      sessionId: SESSION_ID,
      queue: [],
      overflowed: false,
      wake: jest.fn(),
    });
    svc.accumulator.append(
      SESSION_ID,
      { type: "token_delta", text: "直播" },
      7,
    );
    for (let i = 0; i < 600; i += 1) {
      svc.accumulator.append(sid(i), { type: "token_delta", text: `t${i}` });
    }
    expect(svc.accumulator.size).toBe(AGENT_STREAM_SESSION_CACHE_LIMIT);
    expect(svc.accumulator.snapshot(SESSION_ID)).toMatchObject({
      content: "直播",
      lastSeq: 7,
      active: true,
    });
  });

  it("终态会话 stream 收尾时主动删除两张表里的 key", async () => {
    const { svc } = makeService([]);
    stubRelay(svc);
    (svc as Any).sessions.findById = jest.fn(async () => ({
      id: SESSION_ID,
      status: "succeeded",
    }));
    svc.accumulator.append(SESSION_ID, { type: "token_delta", text: "尾" }, 9);
    svc.publishDurableEvent(SESSION_ID, {
      seq: 9,
      kind: "session_finished",
      payload: { status: "succeeded" },
    });
    expect(svc.hasTerminalEvent(SESSION_ID)).toBe(true);

    const { res } = makeRes();
    const ac = new AbortController();
    ac.abort();
    await svc.streamSession(SESSION_ID, { res, signal: ac.signal, fromSeq: 0 });

    expect(svc.accumulator.snapshot(SESSION_ID)).toBeNull();
    expect(svc.hasTerminalEvent(SESSION_ID)).toBe(false);
    expect((svc as Any).terminalKinds.size).toBe(0);
  });

  it("运行中的会话收尾（客户端断开）不丢快照，mid-stream 刷新仍可续传", async () => {
    const { svc } = makeService([]);
    stubRelay(svc);
    svc.accumulator.append(
      SESSION_ID,
      { type: "token_delta", text: "半句" },
      2,
    );
    const { res } = makeRes();
    const ac = new AbortController();
    ac.abort();
    await svc.streamSession(SESSION_ID, { res, signal: ac.signal, fromSeq: 0 });
    expect(svc.accumulator.snapshot(SESSION_ID)).toMatchObject({
      content: "半句",
      lastSeq: 2,
      active: true,
    });
  });

  it("被淘汰会话的 replay 仍从 agent_events 表重建，内存未命中不伪造快照", async () => {
    const rows = [
      {
        seq: 1,
        kind: "step_appended",
        payload: { role: "assistant", stepSeq: 1 },
        createdAt: new Date(0).toISOString(),
      },
      {
        seq: 2,
        kind: "step_appended",
        payload: { role: "assistant", stepSeq: 2 },
        createdAt: new Date(0).toISOString(),
      },
    ];
    const { svc, dataSource } = makeService(rows);
    stubRelay(svc);
    svc.accumulator.append(
      SESSION_ID,
      { type: "token_delta", text: "被淘汰" },
      1,
    );
    for (let i = 0; i < 600; i += 1) {
      svc.accumulator.append(sid(i), { type: "token_delta", text: "x" });
    }
    // 前提成立：该会话的内存快照确实已被淘汰。
    expect(svc.accumulator.snapshot(SESSION_ID)).toBeNull();

    const { res, writes } = makeRes();
    const ac = new AbortController();
    ac.abort();
    await svc.streamSession(SESSION_ID, { res, signal: ac.signal, fromSeq: 0 });

    expect(dataSource.query).toHaveBeenCalledWith(
      expect.stringContaining('FROM "agent_events"'),
      [SESSION_ID, 0, 5001],
    );
    const frames = parseFrames(writes);
    expect(
      frames.filter((f) => f.event === "event").map((f) => f.data.seq),
    ).toEqual([1, 2]);
    const synced = frames.find((f) => f.event === "synced");
    expect(synced?.data).toMatchObject({
      sessionId: SESSION_ID,
      lastSeq: 2,
      status: "running",
      activeStream: false,
    });
    // 未命中内存时**不发** snapshot 字段：伪造空内容会把前端已显示的内容清空。
    expect(synced?.data.snapshot).toBeUndefined();
  });

  it("onModuleDestroy 清空两张进程内表（含未终态的会话）", () => {
    const { svc } = makeService([]);
    stubRelay(svc);
    svc.accumulator.append(SESSION_ID, { type: "token_delta", text: "x" });
    svc.publishDurableEvent(SESSION_ID, {
      seq: 3,
      kind: "status_changed",
      payload: { status: "failed" },
    });
    expect(svc.accumulator.size).toBe(1);
    expect(svc.hasTerminalEvent(SESSION_ID)).toBe(true);

    svc.onModuleDestroy();

    expect(svc.accumulator.size).toBe(0);
    expect(svc.hasTerminalEvent(SESSION_ID)).toBe(false);
    expect((svc as Any).terminalKinds.size).toBe(0);
    expect((svc as Any).steers.size).toBe(0);
  });
});
