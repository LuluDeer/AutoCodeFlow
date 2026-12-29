import type { Response } from "express";
import { AgentEventStreamService } from "../runtime/agent-event-stream.service";
import { detectStreamResync } from "../runtime/agent-stream-cursor";

/**
 * R16：事件流双游标（generation + baseSequence）契约。
 *
 * 级别：单测 + 假仓储（dataSource.query 替身）。覆盖：
 *   · generation 失配 ⇒ 显式 resync（含当前 generation 与起始序号）；
 *   · baseSequence 落后于可回放窗口 ⇒ resync；等于/领先窗口起点 ⇒ 不 resync；
 *   · 重放顺序单调（事件 seq 严格递增，synced.lastSeq 为最后一条）；
 *   · 老客户端（不带 generation/baseSequence）行为不变，synced 只多可选字段；
 *   · 窗口起点查询失败 fail-open（不 resync、按原 fromSeq 重放）。
 */

type Any = Record<string, any>;

const SESSION_ID = "55555555-5555-4555-8555-555555555555";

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

function makeStream(opts: { rows?: Any[]; windowStart?: number | null } = {}) {
  const rows = opts.rows ?? [];
  const windowStart = opts.windowStart === undefined ? 1 : opts.windowStart;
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
  const query = jest.fn(async (sql: string) => {
    if (sql.includes('COALESCE(MIN("seq")')) {
      if (windowStart === null) throw new Error("window query down");
      return [{ baseSequence: windowStart }];
    }
    return rows;
  });
  const svc = new AgentEventStreamService(
    { get: jest.fn(() => undefined) } as never,
    sessions as never,
    { query } as never,
  );
  (svc as Any).ensureSubscriber = () => undefined;
  return { svc, query, sessions };
}

async function runStream(svc: AgentEventStreamService, options: Any = {}) {
  const { res, writes } = makeRes();
  const ac = new AbortController();
  ac.abort();
  await svc.streamSession(SESSION_ID, { res, signal: ac.signal, ...options });
  return parseFrames(writes);
}

const REPLAY_SQL = expect.stringContaining("LIMIT $3");

describe("R16 事件流双游标契约", () => {
  it("老客户端（无 generation/baseSequence）：不校验、不 resync，synced 附带可选游标元数据", async () => {
    const { svc, query } = makeStream({
      rows: [row(3), row(4)],
      windowStart: 3,
    });
    const frames = await runStream(svc, { fromSeq: 2 });

    expect(frames.map((f) => f.event)).toEqual(["event", "event", "synced"]);
    expect(frames[0].data.seq).toBe(3);
    expect(frames[1].data.seq).toBe(4);
    expect(frames[2].data).toMatchObject({
      lastSeq: 4,
      generation: `${SESSION_ID}:3`,
      baseSequence: 3,
    });
    expect(query).toHaveBeenCalledWith(REPLAY_SQL, [SESSION_ID, 2, 5001]);
  });

  it("generation 失配 ⇒ 显式 resync（当前 generation + 起始序号）并从窗口起点重放", async () => {
    const { svc, query } = makeStream({
      rows: [row(5), row(6)],
      windowStart: 5,
    });
    const frames = await runStream(svc, {
      fromSeq: 2,
      generation: "other-session:1",
      baseSequence: 5,
    });

    expect(frames.map((f) => f.event)).toEqual([
      "resync",
      "event",
      "event",
      "synced",
    ]);
    expect(frames[0].data).toEqual({
      sessionId: SESSION_ID,
      reason: "generation_mismatch",
      generation: `${SESSION_ID}:5`,
      baseSequence: 5,
    });
    // 客户端声明的 fromSeq(2) 被忽略：从窗口起点(5)的前一条开始重放。
    expect(query).toHaveBeenCalledWith(REPLAY_SQL, [SESSION_ID, 4, 5001]);
    expect(frames[3].data).toMatchObject({
      lastSeq: 6,
      generation: `${SESSION_ID}:5`,
      baseSequence: 5,
    });
  });

  it("baseSequence 落后于可回放窗口 ⇒ resync（base_sequence_out_of_window）并从窗口起点重放", async () => {
    const { svc, query } = makeStream({
      rows: [row(5), row(6)],
      windowStart: 5,
    });
    const frames = await runStream(svc, {
      fromSeq: 1,
      generation: `${SESSION_ID}:5`,
      baseSequence: 1,
    });

    expect(frames[0]).toMatchObject({
      event: "resync",
      data: {
        sessionId: SESSION_ID,
        reason: "base_sequence_out_of_window",
        generation: `${SESSION_ID}:5`,
        baseSequence: 5,
      },
    });
    expect(query).toHaveBeenCalledWith(REPLAY_SQL, [SESSION_ID, 4, 5001]);
  });

  it("baseSequence 等于窗口起点（边界）⇒ 不 resync，按 fromSeq 重放", async () => {
    const { svc, query } = makeStream({
      rows: [row(5), row(6)],
      windowStart: 5,
    });
    const frames = await runStream(svc, {
      fromSeq: 4,
      generation: `${SESSION_ID}:5`,
      baseSequence: 5,
    });

    expect(frames.some((f) => f.event === "resync")).toBe(false);
    expect(frames.map((f) => f.event)).toEqual(["event", "event", "synced"]);
    expect(query).toHaveBeenCalledWith(REPLAY_SQL, [SESSION_ID, 4, 5001]);
  });

  it("baseSequence 领先窗口起点 ⇒ 不 resync", async () => {
    const { svc } = makeStream({ rows: [row(5), row(6)], windowStart: 1 });
    const frames = await runStream(svc, {
      fromSeq: 5,
      generation: `${SESSION_ID}:1`,
      baseSequence: 5,
    });

    expect(frames.some((f) => f.event === "resync")).toBe(false);
    expect(frames.map((f) => f.event)).toEqual(["event", "event", "synced"]);
  });

  it("空日志：baseSequence=1、generation=session:1；带当前游标不 resync", async () => {
    const { svc } = makeStream({ rows: [], windowStart: 1 });
    const frames = await runStream(svc, {
      fromSeq: 0,
      generation: `${SESSION_ID}:1`,
      baseSequence: 1,
    });

    expect(frames.map((f) => f.event)).toEqual(["synced"]);
    expect(frames[0].data).toMatchObject({
      lastSeq: 0,
      generation: `${SESSION_ID}:1`,
      baseSequence: 1,
    });
  });

  it("窗口起点查询失败 ⇒ fail-open：不 resync、按 fromSeq 重放，synced 不带游标元数据", async () => {
    const { svc, query } = makeStream({ rows: [row(5)], windowStart: null });
    const frames = await runStream(svc, {
      fromSeq: 4,
      generation: "stale-generation",
      baseSequence: 1,
    });

    expect(frames.map((f) => f.event)).toEqual(["event", "synced"]);
    expect(frames[1].data.generation).toBeUndefined();
    expect(frames[1].data.baseSequence).toBeUndefined();
    expect(query).toHaveBeenCalledWith(REPLAY_SQL, [SESSION_ID, 4, 5001]);
  });

  it("顺序单调：重放事件 seq 严格递增，synced 后实时帧 seq 继续递增", async () => {
    const { svc } = makeStream({ rows: [row(5), row(6)], windowStart: 5 });
    (svc as Any).relay = jest.fn();
    const { res, writes } = makeRes();
    const ac = new AbortController();
    const promise = svc.streamSession(SESSION_ID, {
      res,
      signal: ac.signal,
      fromSeq: 4,
      generation: `${SESSION_ID}:5`,
      baseSequence: 5,
    });
    await new Promise((r) => setImmediate(r));
    svc.publishDurableEvent(SESSION_ID, {
      seq: 7,
      kind: "step_appended",
      payload: { seq: 7 },
    });
    await new Promise((r) => setImmediate(r));
    ac.abort();
    await promise;

    const frames = parseFrames(writes);
    expect(frames.map((f) => f.event)).toEqual([
      "event",
      "event",
      "synced",
      "event",
    ]);
    const seqs = frames
      .filter((f) => f.event === "event")
      .map((f) => f.data.seq);
    expect(seqs).toEqual([5, 6, 7]);
    expect(frames[2].data.lastSeq).toBe(6);
  });
});

describe("R16 detectStreamResync 纯判据", () => {
  it("空串 generation / 非有限 baseSequence 不触发 resync", () => {
    const cursor = { generation: `${SESSION_ID}:5`, baseSequence: 5 };
    expect(
      detectStreamResync({
        cursor,
        declaredGeneration: "",
        declaredBaseSequence: Number.NaN,
      }),
    ).toBeNull();
  });

  it("generation 优先于 baseSequence：两者都失配时报 generation_mismatch", () => {
    const resync = detectStreamResync({
      cursor: { generation: `${SESSION_ID}:5`, baseSequence: 5 },
      declaredGeneration: "old:1",
      declaredBaseSequence: 1,
    });
    expect(resync).toMatchObject({
      reason: "generation_mismatch",
      baseSequence: 5,
    });
  });
});
