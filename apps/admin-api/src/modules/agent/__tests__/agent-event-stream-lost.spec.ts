import type { Response } from "express";
import { AgentEventStreamService } from "../runtime/agent-event-stream.service";
import {
  normalizeStreamCapabilities,
  normalizeStreamLostPayload,
  streamLostSyncedFields,
  streamCapabilityAllows,
} from "../runtime/agent-stream-lost";

/**
 * R16：事件流 lost 中间态 + 带原因重连 + 能力声明（单测 + 假仓储）。
 * 覆盖：
 *   · lost 帧把 reason/exitCode/signal/resumable 发给当前订阅者（不写 DB 终态）；
 *   · 重连带 fromSeq 后 synced 带回 lostReason/exitCode/signal；
 *   · 真实终态 durable 事件落库后 lost 记录清空；
 *   · capabilities 显式声明时只下发声明过的增强字段（缺省按旧客户端兼容口径）；
 *   · 未声明 dual_cursor 时不做双游标校验（无 resync）。
 */

type Any = Record<string, any>;

const SESSION_ID = "66666666-6666-4666-8666-666666666666";
const VIEWER: Any = {
  id: 7,
  username: "tester",
  role: "user",
  email: "t@example.com",
  isActive: true,
};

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

function row(seq: number): Any {
  return {
    seq,
    kind: "step_appended",
    payload: { seq },
    createdAt: new Date(seq * 1000).toISOString(),
  };
}

function makeStream(opts: { rows?: Any[]; windowStart?: number } = {}) {
  const rows = opts.rows ?? [];
  const windowStart = opts.windowStart ?? 1;
  const session = {
    id: SESSION_ID,
    kind: "chat",
    status: "running",
    totalSteps: 1,
    contextJson: null,
    createdBy: "user:7",
  };
  const sessions = {
    requireById: jest.fn(async () => session),
    findById: jest.fn(async () => session),
  };
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('COALESCE(MIN("seq")')) {
      return [{ baseSequence: windowStart }];
    }
    if (sql.includes("agent_session_read_cursors")) {
      if (sql.trim().startsWith("INSERT")) {
        return [{ lastReadSeq: Number(params[2] ?? 0) }];
      }
      return [{ lastReadSeq: 3 }];
    }
    if (sql.includes("unread_window")) return [{ unread: 2 }];
    if (sql.includes('FROM "agent_events"')) return rows;
    return [];
  });
  const svc = new AgentEventStreamService(
    { get: jest.fn(() => undefined) } as never,
    sessions as never,
    { query } as never,
  );
  (svc as Any).ensureSubscriber = () => undefined;
  (svc as Any).relay = jest.fn();
  return { svc, query };
}

async function runStream(svc: AgentEventStreamService, options: Any = {}) {
  const { res, writes } = makeRes();
  const ac = new AbortController();
  ac.abort();
  await svc.streamSession(SESSION_ID, { res, signal: ac.signal, ...options });
  return parseFrames(writes);
}

describe("R16 lost 中间态 / 能力声明", () => {
  describe("纯判据", () => {
    it("normalizeStreamCapabilities：逗号串/数组均归一化为小写去重有界列表", () => {
      expect(
        normalizeStreamCapabilities(" Dual_Cursor, read_cursor ,dual_cursor "),
      ).toEqual(["dual_cursor", "read_cursor"]);
      expect(
        normalizeStreamCapabilities(["READ_CURSOR", 1, "", "x".repeat(99)]),
      ).toEqual(["read_cursor"]);
      expect(normalizeStreamCapabilities(undefined)).toEqual([]);
    });

    it("streamCapabilityAllows：undefined=旧客户端兼容，显式声明则仅允许声明过的", () => {
      expect(streamCapabilityAllows(undefined, "dual_cursor")).toBe(true);
      expect(streamCapabilityAllows([], "dual_cursor")).toBe(false);
      expect(streamCapabilityAllows(["dual_cursor"], "dual_cursor")).toBe(true);
      expect(streamCapabilityAllows(["read_cursor"], "dual_cursor")).toBe(
        false,
      );
    });

    it("normalizeStreamLostPayload：默认 reason=worker_exit、resumable=true；非法值收敛", () => {
      expect(
        normalizeStreamLostPayload(SESSION_ID, { reason: "bogus" as never }),
      ).toEqual({
        sessionId: SESSION_ID,
        reason: "worker_exit",
        resumable: true,
      });
      expect(
        normalizeStreamLostPayload(SESSION_ID, {
          reason: "worker_exit",
          exitCode: 137.9,
          signal: "  SIGKILL  ",
          resumable: false,
        }),
      ).toEqual({
        sessionId: SESSION_ID,
        reason: "worker_exit",
        exitCode: 137,
        signal: "SIGKILL",
        resumable: false,
      });
    });

    it("streamLostSyncedFields：无记录返回空对象", () => {
      expect(streamLostSyncedFields(undefined)).toEqual({});
      expect(
        streamLostSyncedFields({
          sessionId: SESSION_ID,
          reason: "network_lost",
          resumable: true,
        }),
      ).toEqual({ lostReason: "network_lost" });
    });
  });

  it("markStreamLost 向活跃订阅者发送 lost 帧（含 exitCode/signal/resumable）", async () => {
    const { svc } = makeStream({ rows: [], windowStart: 1 });
    const { res, writes } = makeRes();
    const ac = new AbortController();
    const promise = svc.streamSession(SESSION_ID, {
      res,
      signal: ac.signal,
      fromSeq: 0,
      capabilities: ["dual_cursor"],
    });
    await new Promise((r) => setImmediate(r));
    const emitted = svc.markStreamLost(SESSION_ID, {
      reason: "worker_exit",
      exitCode: 137,
      signal: "SIGKILL",
    });
    expect(emitted).toEqual({
      sessionId: SESSION_ID,
      reason: "worker_exit",
      exitCode: 137,
      signal: "SIGKILL",
      resumable: true,
    });
    await new Promise((r) => setImmediate(r));
    ac.abort();
    await promise;

    const frames = parseFrames(writes);
    expect(frames.map((f) => f.event)).toEqual(["synced", "lost"]);
    expect(frames[1].data).toEqual({
      sessionId: SESSION_ID,
      reason: "worker_exit",
      exitCode: 137,
      signal: "SIGKILL",
      resumable: true,
    });
  });

  it("重连 synced 带回 lostReason/exitCode/signal（带原因重连）", async () => {
    const { svc } = makeStream({ rows: [row(3)], windowStart: 1 });
    svc.markStreamLost(SESSION_ID, {
      reason: "worker_exit",
      exitCode: 1,
      signal: "SIGTERM",
    });
    const frames = await runStream(svc, {
      fromSeq: 2,
      capabilities: ["dual_cursor", "read_cursor"],
    });
    expect(frames.map((f) => f.event)).toEqual(["event", "synced"]);
    expect(frames[1].data).toMatchObject({
      lastSeq: 3,
      lostReason: "worker_exit",
      exitCode: 1,
      signal: "SIGTERM",
    });
  });

  it("真实终态 durable 事件落库后清空 lost 记录（正常重连不再带 lostReason）", async () => {
    const { svc } = makeStream({ rows: [], windowStart: 1 });
    svc.markStreamLost(SESSION_ID, { reason: "network_lost" });
    svc.publishDurableEvent(SESSION_ID, {
      seq: 9,
      kind: "status_changed",
      payload: { status: "succeeded" },
    });
    const frames = await runStream(svc, {
      fromSeq: 9,
      capabilities: ["dual_cursor"],
    });
    expect(frames[0].data.lostReason).toBeUndefined();
  });

  it("显式声明 capabilities 只下发声明过的增强字段", async () => {
    const { svc, query } = makeStream({ rows: [], windowStart: 2 });
    const dualOnly = await runStream(svc, {
      fromSeq: 0,
      capabilities: ["dual_cursor"],
    });
    expect(dualOnly[0].data.generation).toBe(`${SESSION_ID}:2`);
    expect(dualOnly[0].data.baseSequence).toBe(2);
    expect(dualOnly[0].data.readCursor).toBeUndefined();
    expect(
      query.mock.calls.some(([sql]) =>
        String(sql).includes("agent_session_read_cursors"),
      ),
    ).toBe(false);

    const readOnly = await runStream(svc, {
      fromSeq: 0,
      capabilities: ["read_cursor"],
      viewer: VIEWER,
    });
    expect(readOnly[0].data.readCursor).toBe(3);
    expect(readOnly[0].data.generation).toBeUndefined();
    expect(readOnly[0].data.baseSequence).toBeUndefined();

    const none = await runStream(svc, { fromSeq: 0, capabilities: [] });
    expect(none[0].data.readCursor).toBeUndefined();
    expect(none[0].data.generation).toBeUndefined();
    expect(none[0].data.baseSequence).toBeUndefined();
  });

  it("未声明 capabilities（旧客户端）保持既有兼容口径：可选增强字段照常下发", async () => {
    const { svc } = makeStream({ rows: [], windowStart: 1 });
    const frames = await runStream(svc, { fromSeq: 0, viewer: VIEWER });
    expect(frames[0].data.generation).toBe(`${SESSION_ID}:1`);
    expect(frames[0].data.baseSequence).toBe(1);
    expect(frames[0].data.readCursor).toBe(3);
  });

  it("未声明 dual_cursor 时不做双游标校验（过期 generation 也不产生 resync）", async () => {
    const { svc } = makeStream({ rows: [row(5)], windowStart: 5 });
    const frames = await runStream(svc, {
      fromSeq: 4,
      generation: "stale-generation",
      baseSequence: 1,
      capabilities: ["read_cursor"],
    });
    expect(frames.some((f) => f.event === "resync")).toBe(false);
    expect(frames.map((f) => f.event)).toEqual(["event", "synced"]);
    expect(frames[1].data.generation).toBeUndefined();
  });

  it("声明 dual_cursor 时过期 generation 仍触发显式 resync（既有行为保留）", async () => {
    const { svc } = makeStream({ rows: [row(5)], windowStart: 5 });
    const frames = await runStream(svc, {
      fromSeq: 4,
      generation: "stale-generation",
      baseSequence: 1,
      capabilities: ["dual_cursor"],
    });
    expect(frames.map((f) => f.event)).toEqual(["resync", "event", "synced"]);
    expect(frames[0].data.reason).toBe("generation_mismatch");
  });
});
