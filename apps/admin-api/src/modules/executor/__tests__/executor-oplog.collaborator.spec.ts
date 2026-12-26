import { Agent } from "node:https";
import axios from "axios";
import * as http from "../../../common/utils/safe-http.util";
import { Executor, ExecutorStatus } from "../entities/executor.entity";
import { ExecutorOplogCollaborator } from "../executor-oplog.collaborator";
import type { ExecutorService } from "../executor.service";

jest.mock("../executor.service", () => ({ ExecutorService: jest.fn() }));
jest.mock("axios", () => ({ get: jest.fn() }));
jest.mock("../../../common/utils/safe-http.util", () => ({
  assertAndPinExecutorUrl: jest.fn(),
  pinnedAxiosConfig: jest.fn(),
}));

const now = "2026-01-02T00:00:00.000Z";
const oldest = "2026-01-01T00:00:00.000Z";
const address = "https://executor.test";
const unauthorized = { response: { status: 401 } };
const get = jest.mocked(axios.get);
const pin = jest.mocked(http.assertAndPinExecutorUrl);
const httpsAgent = new Agent();
const identity = { address, appName: "worker", deviceFingerprint: "device" };
const metadata = { oldestLogAt: oldest, logRetentionDays: 7 };
const missing = { oldestLogAt: null, logRetentionDays: null };
const offline = { status: ExecutorStatus.OFFLINE, oldestLogAt: new Date(NaN) };
const respond = (data: unknown) => get.mockResolvedValueOnce({ data });
type Service = Pick<
  ExecutorService,
  "findOne" | "issueToken" | "getExecutorUrl"
>;

function fixture(overrides: Partial<Executor> = {}) {
  const executor: Partial<Executor> = {
    ...identity,
    logRetentionDays: 7,
    status: ExecutorStatus.ONLINE,
    dispatchMode: "push",
    executorStartupId: "boot",
    oldestLogAt: new Date(oldest),
    ...overrides,
  };
  const findOne = jest.fn(async (id: string) =>
    Object.assign(new Executor(), executor, { id }),
  );
  const issueToken = jest
    .fn<ReturnType<Service["issueToken"]>, Parameters<Service["issueToken"]>>()
    .mockResolvedValue({ token: "fresh", tokenHash: null });
  const svc: Service = {
    findOne,
    issueToken,
    getExecutorUrl: (base, path) => `${base}/${path}`,
  };
  const proxy = new ExecutorOplogCollaborator(svc as ExecutorService);
  return { proxy, findOne, issueToken };
}

describe("ExecutorOplogCollaborator", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: Date.parse(now) });
    jest.resetAllMocks();
    pin.mockImplementation(async (url) => ({
      url: new URL(url),
      pinned: true,
      pinnedIp: "192.0.2.1",
    }));
    jest.mocked(http.pinnedAxiosConfig).mockReturnValue({ httpsAgent });
    get.mockResolvedValue({ data: { lines: ["ready"] } });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("returns only the requested tail, normalizing lines, counts and timestamps", async () => {
    respond({
      lines: ["discard", "ok", 0, null],
      totalBuffered: 9.8,
      logRetentionDays: 14,
      oldestLogAt: "2025-12-25T08:00:00+08:00",
      collectedAt: "2026-01-01T23:59:59Z",
    });
    const { proxy } = fixture();
    expect(await proxy.fetchOplog("a", { tail: 3.9 })).toStrictEqual({
      ok: true,
      lines: ["ok", "0", ""],
      totalBuffered: 9,
      logRetentionDays: 14,
      oldestLogAt: "2025-12-25T00:00:00.000Z",
      collectedAt: "2026-01-01T23:59:59.000Z",
      cached: false,
    });
  });

  it.each([
    [null, 200],
    ["", 200],
    ["bad", 200],
    [Infinity, 200],
    [-1, 1],
    ["2500", 2000],
  ] as const)("maps tail %p to %i", async (tail, expected) => {
    const { proxy } = fixture();
    await proxy.fetchOplog("a", { tail });
    expect(pin).toHaveBeenCalledWith(`${address}/api/oplog?tail=${expected}`);
  });

  it.each([
    [{ totalBuffered: -1, logRetentionDays: 0 }, metadata],
    [{ oldestLogAt: null, logRetentionDays: 1.5 }, missing],
    [{ oldestLogAt: "bad", totalBuffered: Infinity }, missing],
    [{ oldestLogAt: 123, totalBuffered: "4" }, missing],
  ] as const)("normalizes invalid fields %p", async (data, expected) => {
    respond({ lines: ["ok"], collectedAt: "bad", ...data });
    const { logRetentionDays } = expected;
    const result = await fixture({ logRetentionDays }).proxy.fetchOplog("a");
    expect(result).toMatchObject({
      ...expected,
      totalBuffered: 1,
      collectedAt: now,
    });
  });

  it.each([
    [{ ...offline, logRetentionDays: null }, "OFFLINE", missing],
    [{ dispatchMode: "pull" }, "PULL_ONLY", metadata],
  ] as const)(
    "short circuits %p with %s",
    async (overrides, errorCode, expected) => {
      const { proxy, issueToken } = fixture(overrides);
      expect(await proxy.fetchOplog("a")).toStrictEqual({
        ok: false,
        lines: [],
        totalBuffered: 0,
        ...expected,
        cached: false,
        collectedAt: now,
        errorCode,
        errorMessage: expect.stringMatching(/executor/i),
      });
      expect(pin).not.toHaveBeenCalled();
      expect(issueToken).not.toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
    },
  );

  it("stops before issuing a token when the egress guard rejects", async () => {
    const { proxy, issueToken } = fixture();
    pin.mockRejectedValueOnce(new Error("denied"));
    expect(await proxy.fetchOplog("a")).toMatchObject({
      errorCode: "UNREACHABLE",
      errorMessage: expect.stringContaining("egress policy"),
    });
    expect(issueToken).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it.each(["boot", null])(
    "reissues once on 401 with the same executor identity (%p) and pinned transport",
    async (startupId) => {
      const { proxy, issueToken } = fixture({ executorStartupId: startupId });
      issueToken.mockResolvedValueOnce({ token: "stale", tokenHash: null });
      get.mockRejectedValueOnce(unauthorized);
      expect((await proxy.fetchOplog("a")).lines).toEqual(["ready"]);
      const args = { ...identity, startupId };
      expect(issueToken.mock.calls).toEqual([[args], [args]]);
      expect(pin).toHaveBeenCalledTimes(1);
      expect(http.pinnedAxiosConfig).toHaveBeenCalledTimes(1);
      const transport = { timeout: 10000, maxRedirects: 0, httpsAgent };
      expect(get.mock.calls).toEqual(
        ["stale", "fresh"].map((token) => [
          `${address}/api/oplog?tail=200`,
          { ...transport, headers: { Authorization: `Bearer ${token}` } },
        ]),
      );
    },
  );

  it.each([
    [[new Error("timeout")], "UNREACHABLE"],
    [[unauthorized, unauthorized], "UNAUTHORIZED"],
    [[unauthorized, { response: { status: 503 } }], "UNREACHABLE"],
  ] as const)("does not cache %p (%s)", async (errors, errorCode) => {
    const { proxy, issueToken } = fixture();
    for (const error of errors) get.mockRejectedValueOnce(error);
    expect((await proxy.fetchOplog("a")).errorCode).toBe(errorCode);
    expect(get).toHaveBeenCalledTimes(errors.length);
    expect(issueToken).toHaveBeenCalledTimes(errors.length);
    expect((await proxy.fetchOplog("a")).ok).toBe(true);
  });

  it.each([null, { lines: "bad" }])("rejects payload %p", async (data) => {
    respond(data);
    const result = await fixture().proxy.fetchOplog("a");
    expect(result.errorCode).toBe("INVALID_RESPONSE");
  });

  it.each([true, "1", " TRUE ", "Yes"])("refresh=%p", async (refresh) => {
    const { proxy } = fixture();
    await proxy.fetchOplog("a");
    respond({ lines: ["new"] });
    const fresh = await proxy.fetchOplog("a", { refresh });
    expect(fresh).toMatchObject({ lines: ["new"], cached: false });
    expect(await proxy.fetchOplog("a", { refresh: "no" })).toEqual({
      ...fresh,
      cached: true,
    });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("isolates executor and normalized tail, expires at 30s and supports clearing", async () => {
    const { proxy, findOne } = fixture();
    await proxy.fetchOplog("a");
    await proxy.fetchOplog("b");
    await proxy.fetchOplog("a", { tail: 1 });
    jest.advanceTimersByTime(29999);
    expect((await proxy.fetchOplog("a", { tail: "200" })).cached).toBe(true);
    expect(get).toHaveBeenCalledTimes(3);
    jest.advanceTimersByTime(1);
    expect((await proxy.fetchOplog("a")).cached).toBe(false);
    proxy.clearCacheForTest();
    expect((await proxy.fetchOplog("a")).cached).toBe(false);
    expect(get).toHaveBeenCalledTimes(5);
    expect(findOne).toHaveBeenCalledTimes(6);
  });

  it("at capacity, removes expired entries before evicting the oldest live key", async () => {
    const { proxy } = fixture();
    await proxy.fetchOplog("1");
    await proxy.fetchOplog("expired");
    jest.advanceTimersByTime(1);
    for (let i = 2; i < 500; i++) await proxy.fetchOplog(String(i));
    await proxy.fetchOplog("1", { refresh: true });
    jest.advanceTimersByTime(29999);
    await proxy.fetchOplog("500");
    expect((await proxy.fetchOplog("1")).cached).toBe(true);
    await proxy.fetchOplog("501");
    expect((await proxy.fetchOplog("1")).cached).toBe(false);
  });
});
