import type { Response } from "express";
import { AgentEventStreamService } from "../runtime/agent-event-stream.service";
import {
  READ_CURSOR_UNREAD_CAP,
  normalizeReadSeq,
  readCursorSubjectKey,
} from "../runtime/agent-read-cursor";
import { UserRole } from "../../users/entities/user.entity";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";

/**
 * R16：会话级 read-cursor（读位点）wire 契约。
 *
 * 级别：单测 + 假 DataSource（按 SQL 形状路由到内存表）。
 * 覆盖：ack 幂等 / 单调不回退 / unread 有界计算 / 主体隔离 / 归属拒绝 /
 *       synced 帧带 readCursor / 读位点查询失败 fail-open。
 */

type Any = Record<string, any>;

const SESSION_ID = "66666666-6666-4666-8666-666666666666";

function viewerOf(id: number, username: string): AuthUser {
  return {
    id,
    username,
    email: `${username}@example.test`,
    role: UserRole.USER,
    isActive: true,
  };
}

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

function makeHarness(
  opts: {
    createdBy?: string;
    events?: number[];
    failReadCursor?: boolean;
  } = {},
) {
  const store = new Map<string, number>();
  const events = [...(opts.events ?? [])].sort((a, b) => a - b);
  const session = {
    id: SESSION_ID,
    kind: "chat",
    status: "running",
    totalSteps: 1,
    contextJson: null,
    createdBy: opts.createdBy ?? "user:7",
  };
  const sessions = {
    requireById: jest.fn(async () => session),
    findById: jest.fn(async () => session),
  };
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('COALESCE(MIN("seq")')) {
      return [{ baseSequence: 1 }];
    }
    if (sql.includes('INSERT INTO "agent_session_read_cursors"')) {
      const key = `${String(params[0])}|${String(params[1])}`;
      const incoming = Number(params[2]);
      const next = Math.max(store.get(key) ?? 0, incoming);
      store.set(key, next);
      return [{ lastReadSeq: next }];
    }
    if (sql.includes('SELECT "last_read_seq" AS "lastReadSeq"')) {
      if (opts.failReadCursor) throw new Error("read cursor query down");
      const key = `${String(params[0])}|${String(params[1])}`;
      const value = store.get(key);
      return value === undefined ? [] : [{ lastReadSeq: value }];
    }
    if (sql.includes('COUNT(*)::int AS "unread"')) {
      const after = Number(params[1]);
      const count = events.filter((seq) => seq > after).length;
      return [{ unread: Math.min(count, READ_CURSOR_UNREAD_CAP) }];
    }
    if (
      sql.includes('FROM "agent_events"') &&
      sql.includes('ORDER BY "seq" ASC')
    ) {
      const after = Number(params[1]);
      return events
        .filter((seq) => seq > after)
        .map((seq) => ({
          seq,
          kind: "step_appended",
          payload: { seq },
          createdAt: new Date(seq * 1000).toISOString(),
        }));
    }
    return [];
  });
  const svc = new AgentEventStreamService(
    { get: jest.fn(() => undefined) } as never,
    sessions as never,
    { query } as never,
  );
  (svc as Any).ensureSubscriber = () => undefined;
  return { svc, query, store, session, sessions };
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

async function runStream(svc: AgentEventStreamService, options: Any = {}) {
  const { res, writes } = makeRes();
  const ac = new AbortController();
  ac.abort();
  await svc.streamSession(SESSION_ID, { res, signal: ac.signal, ...options });
  return parseFrames(writes);
}

describe("R16 会话级 read-cursor 纯判据", () => {
  it("normalizeReadSeq：非负整数截断，负数/NaN/超界归 0", () => {
    expect(normalizeReadSeq(0)).toBe(0);
    expect(normalizeReadSeq(12)).toBe(12);
    expect(normalizeReadSeq(12.9)).toBe(12);
    expect(normalizeReadSeq("7")).toBe(7);
    expect(normalizeReadSeq(-1)).toBe(0);
    expect(normalizeReadSeq(Number.NaN)).toBe(0);
    expect(normalizeReadSeq(Number.MAX_SAFE_INTEGER + 10)).toBe(0);
    expect(normalizeReadSeq(undefined)).toBe(0);
  });

  it("readCursorSubjectKey：id 优先、username 兜底、undefined 为 internal、null 为 null", () => {
    expect(readCursorSubjectKey(viewerOf(7, "alice"))).toBe("user:7");
    expect(
      readCursorSubjectKey({ username: "bob" } as unknown as AuthUser),
    ).toBe("user:bob");
    expect(readCursorSubjectKey(undefined)).toBe("internal");
    expect(readCursorSubjectKey(null)).toBeNull();
    expect(readCursorSubjectKey({} as unknown as AuthUser)).toBeNull();
  });
});

describe("R16 会话级 read-cursor 服务面", () => {
  it("getReadCursor：无行时位点 0，unread 按 seq > 0 计数", async () => {
    const { svc } = makeHarness({ events: [1, 2, 3] });
    await expect(
      svc.getReadCursor(SESSION_ID, viewerOf(7, "alice")),
    ).resolves.toEqual({
      sessionId: SESSION_ID,
      lastReadSeq: 0,
      unread: 3,
    });
  });

  it("ackReadCursor：单调前进、重复幂等、回退不改写", async () => {
    const { svc, store } = makeHarness({ events: [1, 2, 3, 4, 5] });
    const alice = viewerOf(7, "alice");

    const first = await svc.ackReadCursor(SESSION_ID, alice, 3);
    expect(first).toEqual({ sessionId: SESSION_ID, lastReadSeq: 3, unread: 2 });
    expect(store.get(`${SESSION_ID}|user:7`)).toBe(3);

    // 重复上报同一 seq：幂等
    const repeat = await svc.ackReadCursor(SESSION_ID, alice, 3);
    expect(repeat).toEqual({
      sessionId: SESSION_ID,
      lastReadSeq: 3,
      unread: 2,
    });

    // 回退上报：GREATEST 保持 3，不回退
    const regress = await svc.ackReadCursor(SESSION_ID, alice, 1);
    expect(regress).toEqual({
      sessionId: SESSION_ID,
      lastReadSeq: 3,
      unread: 2,
    });

    // 继续前进
    const advance = await svc.ackReadCursor(SESSION_ID, alice, 5);
    expect(advance).toEqual({
      sessionId: SESSION_ID,
      lastReadSeq: 5,
      unread: 0,
    });
    expect(store.get(`${SESSION_ID}|user:7`)).toBe(5);
  });

  it("ackReadCursor：非法 seq 归一化为 0，不把既有位点拉回", async () => {
    const { svc } = makeHarness({ events: [1, 2] });
    const alice = viewerOf(7, "alice");
    await svc.ackReadCursor(SESSION_ID, alice, 2);
    const res = await svc.ackReadCursor(SESSION_ID, alice, -5);
    expect(res.lastReadSeq).toBe(2);
    expect(res.unread).toBe(0);
  });

  it("主体隔离：用户 7 与用户 8 的位点互不影响", async () => {
    const { svc, store } = makeHarness({
      createdBy: "user:7",
      events: [1, 2, 3],
    });
    await svc.ackReadCursor(SESSION_ID, viewerOf(7, "alice"), 3);
    const bob = viewerOf(8, "bob");
    // bob 不是发起人也不是交接接收人 ⇒ 读面被拒（同形 AGENT_SESSION_NOT_FOUND）
    await expect(svc.getReadCursor(SESSION_ID, bob)).rejects.toThrow();
    expect(store.has(`${SESSION_ID}|user:8`)).toBe(false);
    expect(store.get(`${SESSION_ID}|user:7`)).toBe(3);
  });

  it("归属拒绝：他人读点上报告不成，且不写库", async () => {
    const { svc, store } = makeHarness({ createdBy: "user:7" });
    await expect(
      svc.ackReadCursor(SESSION_ID, viewerOf(8, "bob"), 2),
    ).rejects.toThrow();
    expect(store.size).toBe(0);
  });

  it("unread 有界：超过上限的事件数按上限返回", async () => {
    const events: number[] = [];
    for (let i = 1; i <= READ_CURSOR_UNREAD_CAP + 50; i += 1) events.push(i);
    const { svc } = makeHarness({ events });
    const res = await svc.getReadCursor(SESSION_ID, viewerOf(7, "alice"));
    expect(res.unread).toBe(READ_CURSOR_UNREAD_CAP);
  });
});

describe("R16 synced 帧的 readCursor 字段", () => {
  it("带 viewer 时 synced 携带当前主体的 readCursor", async () => {
    const { svc } = makeHarness({ createdBy: "user:7", events: [1, 2, 3, 4] });
    await svc.ackReadCursor(SESSION_ID, viewerOf(7, "alice"), 3);
    const frames = await runStream(svc, {
      fromSeq: 0,
      viewer: viewerOf(7, "alice"),
    });
    const synced = frames.find((f) => f.event === "synced");
    expect(synced?.data).toMatchObject({
      sessionId: SESSION_ID,
      lastSeq: 4,
      readCursor: 3,
    });
  });

  it("viewer 缺省（内部调用）：不查 read-cursor、synced 不带 readCursor", async () => {
    const { svc, query } = makeHarness({ events: [1] });
    const frames = await runStream(svc, { fromSeq: 0 });
    const synced = frames.find((f) => f.event === "synced");
    expect(synced?.data.readCursor).toBeUndefined();
    const calledReadCursor = query.mock.calls.some(([sql]) =>
      String(sql).includes("agent_session_read_cursors"),
    );
    expect(calledReadCursor).toBe(false);
  });

  it("read-cursor 查询失败 ⇒ fail-open：流不报错、synced 不带 readCursor", async () => {
    const { svc } = makeHarness({
      createdBy: "user:7",
      events: [1, 2],
      failReadCursor: true,
    });
    const frames = await runStream(svc, {
      fromSeq: 0,
      viewer: viewerOf(7, "alice"),
    });
    expect(frames.some((f) => f.event === "error")).toBe(false);
    const synced = frames.find((f) => f.event === "synced");
    expect(synced).toBeDefined();
    expect(synced?.data.readCursor).toBeUndefined();
    expect(synced?.data.lastSeq).toBe(2);
  });
});
