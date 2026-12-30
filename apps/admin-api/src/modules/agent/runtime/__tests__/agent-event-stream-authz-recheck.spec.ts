/**
 * R79-H 回归：会话事件流「流内鉴权复核」。
 *
 * 级别：单测 + 内存替身（假 res / 假 sessions / 受控时钟与心跳 tick）。
 * 覆盖：
 *  ① 流进行中权限被撤销（归属换人）⇒ 收到 error 帧（AGENT_SESSION_NOT_FOUND）后流结束，
 *    且 error 帧之后不再推送任何事件；
 *  ② 复核通过 ⇒ 流继续（不结束、无 error 帧）；
 *  ③ 复核查询抛错一次 ⇒ fail-open 不掐断；连续失败达到阈值 ⇒ error（DEPENDENCY_UNAVAILABLE）；
 *  ④ 周期复核按注入时钟到点触发（未到周期不查库，到点查一次）；
 *  ⑤ 会话在流存续期间进入终态 ⇒ 复核后自然收尾（不发 error 帧）；
 *  ⑥ 纯判据：配置归一 / 到点判定 / 结论归类。
 */
import type { Response } from "express";
import { AgentEventStreamService } from "../agent-event-stream.service";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import {
  DEFAULT_STREAM_AUTH_RECHECK_MS,
  MIN_STREAM_AUTH_RECHECK_MS,
  STREAM_AUTH_RECHECK_MAX_FAILURES,
  STREAM_AUTH_REVOKED_ERROR_CODE,
  STREAM_AUTH_UNAVAILABLE_ERROR_CODE,
  classifyStreamAuthOutcome,
  isStreamAuthRecheckDue,
  resolveStreamAuthRecheckMs,
} from "../agent-stream-authz-recheck";

type Any = Record<string, any>;

const SESSION_ID = "77777777-7777-4777-8777-777777777777";
const VIEWER: AuthUser = {
  id: 7,
  username: "u7",
  role: UserRole.USER,
  email: "u7@example.com",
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

async function flush(times = 3): Promise<void> {
  for (let i = 0; i < times; i += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function makeHarness() {
  const session: Any = {
    id: SESSION_ID,
    kind: "chat",
    status: "running",
    totalSteps: 1,
    contextJson: null,
    createdBy: "user:7",
  };
  const sessions = {
    requireById: jest.fn(async () => session),
    findById: jest.fn(async () => session as Any),
  };
  const dataSource = { query: jest.fn(async () => [] as Any[]) };
  const config = { get: jest.fn(() => undefined) };
  const svc = new AgentEventStreamService(
    config as never,
    sessions as never,
    dataSource as never,
  );
  (svc as Any).ensureSubscriber = () => undefined;
  return { svc, session, sessions, dataSource };
}

describe("R79-H 会话事件流流内鉴权复核", () => {
  const originalSetInterval = global.setInterval;
  const originalClearInterval = global.clearInterval;
  let tick: (() => void) | null = null;
  let nowMs = 1_000_000;
  let nowSpy: jest.SpyInstance<number, []>;

  const advance = (ms: number): void => {
    nowMs += ms;
  };

  beforeEach(() => {
    tick = null;
    nowMs = 1_000_000;
    nowSpy = jest.spyOn(Date, "now").mockImplementation(() => nowMs);
    // 心跳 tick 由用例手动驱动：只捕获回调，不立即调用。
    (global as Any).setInterval = jest.fn((fn: () => void) => {
      tick = fn;
      return { unref: jest.fn() } as Any;
    });
    (global as Any).clearInterval = jest.fn();
  });

  afterEach(() => {
    nowSpy.mockRestore();
    (global as Any).setInterval = originalSetInterval;
    (global as Any).clearInterval = originalClearInterval;
  });

  describe("纯判据", () => {
    it("resolveStreamAuthRecheckMs：缺省/非法回落 30s，低于下限夹到 1s", () => {
      expect(resolveStreamAuthRecheckMs(undefined)).toBe(
        DEFAULT_STREAM_AUTH_RECHECK_MS,
      );
      expect(resolveStreamAuthRecheckMs(0)).toBe(
        DEFAULT_STREAM_AUTH_RECHECK_MS,
      );
      expect(resolveStreamAuthRecheckMs(-5)).toBe(
        DEFAULT_STREAM_AUTH_RECHECK_MS,
      );
      expect(resolveStreamAuthRecheckMs(Number.NaN)).toBe(
        DEFAULT_STREAM_AUTH_RECHECK_MS,
      );
      expect(resolveStreamAuthRecheckMs(45_000)).toBe(45_000);
      expect(resolveStreamAuthRecheckMs(100)).toBe(MIN_STREAM_AUTH_RECHECK_MS);
    });

    it("isStreamAuthRecheckDue：到点才复核，时钟/周期异常不复核", () => {
      expect(isStreamAuthRecheckDue(0, 29_999, 30_000)).toBe(false);
      expect(isStreamAuthRecheckDue(0, 30_000, 30_000)).toBe(true);
      expect(isStreamAuthRecheckDue(Number.NaN, 30_000, 30_000)).toBe(false);
      expect(isStreamAuthRecheckDue(0, 30_000, 0)).toBe(false);
    });

    it("classifyStreamAuthOutcome：不可见⇒revoked，终态⇒terminal，其余⇒continue", () => {
      expect(
        classifyStreamAuthOutcome({ accessible: false, status: "running" }),
      ).toBe("revoked");
      expect(
        classifyStreamAuthOutcome({ accessible: true, status: "succeeded" }),
      ).toBe("terminal");
      expect(
        classifyStreamAuthOutcome({ accessible: true, status: "failed" }),
      ).toBe("terminal");
      expect(
        classifyStreamAuthOutcome({ accessible: true, status: "running" }),
      ).toBe("continue");
      expect(
        classifyStreamAuthOutcome({ accessible: true, status: null }),
      ).toBe("continue");
    });
  });

  it("① 流内权限被撤销 ⇒ error 帧（AGENT_SESSION_NOT_FOUND）后流结束，之后不再推送事件", async () => {
    const { svc, session, sessions } = makeHarness();
    const { res, writes } = makeRes();
    const ac = new AbortController();
    const p = svc.streamSession(SESSION_ID, {
      res,
      signal: ac.signal,
      viewer: VIEWER,
    });
    await flush();
    expect(parseFrames(writes).some((f) => f.event === "synced")).toBe(true);

    // 归属换人：会话已不属于 viewer
    sessions.findById.mockResolvedValue({ ...session, createdBy: "user:999" });
    advance(30_000);
    tick?.();
    await flush();
    await p;

    const frames = parseFrames(writes);
    const err = frames.find((f) => f.event === "error");
    expect(err?.data).toMatchObject({
      sessionId: SESSION_ID,
      errorCode: STREAM_AUTH_REVOKED_ERROR_CODE,
    });
    expect(frames[frames.length - 1]?.event).toBe("error");
    expect(res.end).toHaveBeenCalled();
  });

  it("② 复核通过 ⇒ 流继续（不结束、无 error 帧）", async () => {
    const { svc } = makeHarness();
    const { res, writes } = makeRes();
    const ac = new AbortController();
    const p = svc.streamSession(SESSION_ID, {
      res,
      signal: ac.signal,
      viewer: VIEWER,
    });
    await flush();
    advance(30_000);
    tick?.();
    await flush();
    let settled = false;
    void p.then(() => {
      settled = true;
    });
    await flush();
    expect(settled).toBe(false);
    expect(parseFrames(writes).some((f) => f.event === "error")).toBe(false);
    ac.abort();
    await p;
  });

  it("③ 复核查询抛错 fail-open；连续失败到阈值才以 DEPENDENCY_UNAVAILABLE 收敛", async () => {
    const { svc, sessions } = makeHarness();
    const { res, writes } = makeRes();
    const ac = new AbortController();
    const p = svc.streamSession(SESSION_ID, {
      res,
      signal: ac.signal,
      viewer: VIEWER,
    });
    await flush();
    sessions.findById.mockRejectedValue(new Error("db down"));

    for (let i = 0; i < STREAM_AUTH_RECHECK_MAX_FAILURES - 1; i += 1) {
      advance(30_000);
      tick?.();
      await flush();
    }
    let settled = false;
    void p.then(() => {
      settled = true;
    });
    await flush();
    expect(settled).toBe(false);

    advance(30_000);
    tick?.();
    await flush();
    await p;

    const err = parseFrames(writes).find((f) => f.event === "error");
    expect(err?.data).toMatchObject({
      sessionId: SESSION_ID,
      errorCode: STREAM_AUTH_UNAVAILABLE_ERROR_CODE,
    });
  });

  it("④ 复核按注入时钟到点触发：未到 30s 不查库，到点查一次", async () => {
    const { svc, sessions } = makeHarness();
    const { res } = makeRes();
    const ac = new AbortController();
    const p = svc.streamSession(SESSION_ID, {
      res,
      signal: ac.signal,
      viewer: VIEWER,
    });
    await flush();
    const afterSynced = sessions.findById.mock.calls.length;
    advance(10_000);
    tick?.();
    await flush();
    expect(sessions.findById.mock.calls.length).toBe(afterSynced);
    advance(20_000);
    tick?.();
    await flush();
    expect(sessions.findById.mock.calls.length).toBe(afterSynced + 1);
    ac.abort();
    await p;
  });

  it("⑤ 会话在流存续期间进入终态 ⇒ 复核后自然收尾（不发 error 帧）", async () => {
    const { svc, session, sessions } = makeHarness();
    const { res, writes } = makeRes();
    const ac = new AbortController();
    const p = svc.streamSession(SESSION_ID, {
      res,
      signal: ac.signal,
      viewer: VIEWER,
    });
    await flush();
    sessions.findById.mockResolvedValue({ ...session, status: "succeeded" });
    advance(30_000);
    tick?.();
    await flush();
    await p;
    const frames = parseFrames(writes);
    expect(frames.some((f) => f.event === "error")).toBe(false);
    expect(res.end).toHaveBeenCalled();
  });
});
