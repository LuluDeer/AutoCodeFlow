import { EventEmitter } from "node:events";
import { ConfigService } from "@nestjs/config";
import type { Response } from "express";
import type { DataSource } from "typeorm";
import { AgentSession } from "../../entities/agent-session.entity";
import type { AgentSessionService } from "../agent-session.service";
import {
  AGENT_EVENT_RELAY_CHANNEL,
  AgentEventStreamService,
  type AgentDeltaFrame,
  type DurableAgentEvent,
} from "../agent-event-stream.service";

// 让本地发布也原路返回，验证订阅端过滤自己的回声，不替换服务的派发逻辑。
class Relay extends EventEmitter {
  subscribe = jest.fn().mockResolvedValue(1);
  quit = jest.fn().mockResolvedValue("OK");
  async publish(channel: string, raw: string) {
    this.emit("message", channel, raw);
    return 1;
  }
  remote(
    frame: { event: DurableAgentEvent } | { delta: AgentDeltaFrame },
    sessionId = "s",
  ) {
    const raw = JSON.stringify({ instanceId: "peer", sessionId, ...frame });
    this.emit("message", AGENT_EVENT_RELAY_CHANNEL, raw);
  }
}

let mockRelay: Relay;
jest.mock("ioredis", () => jest.fn(() => mockRelay));

function client() {
  const controller = new AbortController();
  let output = "";
  const res = {
    setHeader: jest.fn(),
    write: (chunk: string) => {
      output += chunk;
      return true;
    },
    writableEnded: false,
    end: jest.fn(),
  };
  return {
    options: { res: res as unknown as Response, signal: controller.signal },
    async closeAfterFlush(stream: Promise<void>) {
      await jest.advanceTimersByTimeAsync(0);
      controller.abort();
      await stream;
    },
    frames: () =>
      output
        .split("\n\n")
        .filter(Boolean)
        .map((frame) => {
          if (frame.startsWith(":")) return frame;
          const [name, data] = frame.split("\ndata: ");
          return [name.slice(7), JSON.parse(data) as unknown];
        }),
    res,
  };
}

const token = { type: "token_delta", text: "回答" } as const;
function synced(lastSeq: number, phase?: string) {
  const snapshot = { content: "回答", reasoning: "", ...(phase && { phase }) };
  return [
    "synced",
    expect.objectContaining({
      lastSeq,
      status: "running",
      activeStream: true,
      snapshot,
    }),
  ];
}
function frame(
  seq: number,
  kind: string,
  payload: DurableAgentEvent["payload"] = {},
) {
  return { seq, kind, payload };
}

describe("AgentEventStreamService 重放与实时帧交界", () => {
  let service: AgentEventStreamService;
  const query = jest.fn<Promise<DurableAgentEvent[]>, [string, unknown[]]>();
  const sessions = {
    requireById: jest.fn<Promise<AgentSession>, [string]>(),
    findById: jest.fn<Promise<AgentSession | null>, [string]>(),
  } satisfies Pick<AgentSessionService, "requireById" | "findById">;

  beforeEach(() => {
    jest.useFakeTimers();
    mockRelay = new Relay();
    query.mockReset().mockResolvedValue([]);
    const session = new AgentSession();
    session.id = "s";
    session.status = "running";
    sessions.requireById.mockResolvedValue(session);
    sessions.findById.mockResolvedValue(session);
    service = new AgentEventStreamService(
      new ConfigService({ agent: { streamQueueLimit: 4 } }),
      sessions as unknown as AgentSessionService,
      { query } as unknown as DataSource,
    );
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.useRealTimers();
  });

  it("重放时排队的启动帧让位于新终态，保留历史、增量与终态的顺序", async () => {
    const c = client();
    const history = frame(7, "step_appended", { stepId: "u" });
    const finished = frame(9, "session_finished", { status: "succeeded" });
    query.mockImplementationOnce(async () => {
      mockRelay.remote({ event: frame(8, "session_started") });
      mockRelay.remote({ event: frame(8, "session_running") });
      mockRelay.remote({ delta: token });
      mockRelay.remote({ event: finished });
      mockRelay.remote({
        event: frame(8, "status_changed", { status: "running" }),
      });
      return [history];
    });
    sessions.findById.mockRejectedValueOnce(new Error("暂时不可用"));
    const stream = service.streamSession("s", { ...c.options, fromSeq: 6 });
    await c.closeAfterFlush(stream);
    expect(query).toHaveBeenCalledWith(expect.any(String), ["s", 6, 5001]);
    expect(c.frames()).toEqual([
      ["event", history],
      synced(7),
      ["delta", token],
      ["event", finished],
    ]);
    expect(service.accumulator.snapshot("s")).toBeNull();
    expect(service.hasTerminalEvent("s")).toBe(false);
  });

  it("空闲流能被实时帧唤醒，坏消息和回声不重复投递，断开后按游标续传", async () => {
    const c = client();
    const stream = service.streamSession("s", c.options);
    await jest.advanceTimersByTimeAsync(15_000);
    mockRelay.emit("message", AGENT_EVENT_RELAY_CHANNEL, "{");
    const unrelated = JSON.stringify({ sessionId: "s", delta: token });
    mockRelay.emit("message", "other", unrelated);
    mockRelay.remote({ delta: token }, "other");
    const phase = frame(10, "phase_changed", { phase: "writing" });
    service.publishDurableEvent("s", phase);
    service.publishDelta("s", token);
    await c.closeAfterFlush(stream);
    expect(c.frames()).toEqual([
      ["synced", expect.objectContaining({ lastSeq: 0, activeStream: false })],
      ": ping",
      ["heartbeat", { ts: expect.any(Number) }],
      ["event", phase],
      ["delta", token],
    ]);
    expect(c.res.end).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);

    const next = client();
    await next.closeAfterFlush(
      service.streamSession("s", { ...next.options, fromSeq: 10 }),
    );
    expect(mockRelay.subscribe).toHaveBeenCalledTimes(1);
    expect(next.frames()).toEqual([synced(10, "writing")]);
  });

  it("R82-X5：15s 心跳同时写命名 heartbeat 帧（保留 : ping 注释），res 已结束时不写", async () => {
    const c = client();
    const stream = service.streamSession("s", c.options);
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(15_000);

    const frames = c.frames();
    expect(frames).toContainEqual(": ping");
    const heartbeat = frames.find(
      (f): f is [string, { ts: number }] =>
        Array.isArray(f) && f[0] === "heartbeat",
    );
    expect(heartbeat).toBeTruthy();
    expect(typeof heartbeat?.[1].ts).toBe("number");

    // 响应已结束：后续 tick 不再写任何帧（含 heartbeat）。
    c.res.writableEnded = true;
    const before = c.frames().length;
    await jest.advanceTimersByTimeAsync(15_000);
    expect(c.frames().length).toBe(before);
    await c.closeAfterFlush(stream);
  });

  it("慢订阅者只收到队列前缀和一次 resync_required，随后自动断流", async () => {
    const c = client();
    const stream = service.streamSession("s", c.options);
    await jest.advanceTimersByTimeAsync(0);
    for (const text of "abcdef")
      mockRelay.remote({ delta: { ...token, text } });
    await stream;
    expect(c.frames().slice(1)).toEqual([
      ...[..."abcd"].map((text) => ["delta", { ...token, text }]),
      [
        "resync_required",
        { sessionId: "s", reason: "subscriber_queue_overflow" },
      ],
    ]);
    expect(service.accumulator.snapshot("s")?.content).toBe("abcdef");
    expect(c.res.end).toHaveBeenCalledTimes(1);
  });

  it("读库失败时只输出公开错误，不伪造 synced 或泄露内部异常", async () => {
    query.mockRejectedValueOnce(new Error("db detail"));
    const c = client();
    await service.streamSession("s", c.options);
    expect(c.frames()).toEqual([
      ["error", { sessionId: "s", message: "事件流读取失败" }],
    ]);
    expect(c.res.end).toHaveBeenCalledTimes(1);
  });
});
