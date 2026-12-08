/**
 * r272 切片 A：`DeferredSettleOutbox` 的 Redis ZSET 语义。
 *
 * 契约（切片 B 的 sweep 依赖，逐字）：
 *   · key 固定 `acf:agent:deferred-settle:v1`；
 *   · member = 固定字段顺序 JSON（enqueuedAt 在 member 内）；
 *   · ZADD NX score=now + PEXPIRE 7 天；
 *   · drain 读 `ZRANGEBYSCORE key -inf now-1000 LIMIT 0 200`；
 *     回调 resolve（true/false）都 ZREM ack，抛错保留，畸形条目 warn 后直接 ack；
 *   · 服务自身 try/catch：Redis 不可用只 warn，不抛。
 */
jest.mock("ioredis", () => {
  const instance = {
    zadd: jest.fn(),
    pexpire: jest.fn(),
    zrangebyscore: jest.fn(),
    zrem: jest.fn(),
    quit: jest.fn(),
    on: jest.fn(),
  };
  const RedisMock = jest.fn().mockImplementation(() => instance);
  (RedisMock as any).mockInstance = instance;
  return { __esModule: true, default: RedisMock };
});

import { ConfigService } from "@nestjs/config";
import {
  DEFERRED_SETTLE_KEY,
  DEFERRED_SETTLE_TTL_MS,
  DeferredSettleOutbox,
  type DeferredSettleEntry,
} from "../deferred-settle-outbox.service";

const { default: RedisMock } = jest.requireMock("ioredis") as {
  default: jest.Mock & { mockInstance: Record<string, jest.Mock> };
};
const m = RedisMock.mockInstance;

const SIGNAL = {
  approvalKey: "apr-1",
  toolName: "sop_publish",
  tier: "write" as const,
  args: { sopId: "x" },
  errorMessage: "boom；授权已消耗",
  durationMs: 34,
};

const makeConfig = () =>
  ({
    get: jest.fn().mockImplementation((key: string) => {
      if (key === "redis.host") return "localhost";
      if (key === "redis.port") return 6379;
      return undefined;
    }),
  }) as unknown as ConfigService;

function fakeClient() {
  return {
    zadd: jest.fn(async () => 1),
    pexpire: jest.fn(async () => 1),
    zrangebyscore: jest.fn(async () => [] as string[]),
    zrem: jest.fn(async () => 1),
    quit: jest.fn(async () => "OK"),
  };
}

describe("r272-A · DeferredSettleOutbox", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    m.zadd.mockResolvedValue(1);
    m.pexpire.mockResolvedValue(1);
    m.zrangebyscore.mockResolvedValue([]);
    m.zrem.mockResolvedValue(1);
    m.quit.mockResolvedValue("OK");
  });

  it("O1 enqueue 用固定字段顺序 member + ZADD NX score=now + PEXPIRE 7 天", async () => {
    const service = new DeferredSettleOutbox(makeConfig());
    const client = fakeClient();
    service.setClient(client as never);

    const ok = await service.enqueue("s-1", "c1", SIGNAL, 1_700_000_000_000);

    expect(ok).toBe(true);
    expect(client.zadd).toHaveBeenCalledTimes(1);
    expect(client.zadd).toHaveBeenCalledWith(
      "acf:agent:deferred-settle:v1",
      "NX",
      1_700_000_000_000,
      JSON.stringify({
        sessionId: "s-1",
        toolCallId: "c1",
        signal: SIGNAL,
        enqueuedAt: 1_700_000_000_000,
      }),
    );
    expect(client.pexpire).toHaveBeenCalledWith(
      "acf:agent:deferred-settle:v1",
      7 * 24 * 60 * 60 * 1000,
    );
    expect(DEFERRED_SETTLE_KEY).toBe("acf:agent:deferred-settle:v1");
    expect(DEFERRED_SETTLE_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("O2 同参数重复 enqueue ⇒ member 逐字相同（确定性），now 变化才产生不同 score", async () => {
    const service = new DeferredSettleOutbox(makeConfig());
    const client = fakeClient();
    service.setClient(client as never);

    await service.enqueue("s-1", "c1", SIGNAL, 100);
    await service.enqueue("s-1", "c1", SIGNAL, 100);

    const members = (client.zadd as jest.Mock).mock.calls.map(
      (args: unknown[]) => args[3],
    );
    expect(members[0]).toBe(members[1]);
    expect((client.zadd as jest.Mock).mock.calls[0][2]).toBe(100);
  });

  it("O3 Redis 抛错 ⇒ enqueue 返回 false、只 warn、不抛", async () => {
    const service = new DeferredSettleOutbox(makeConfig());
    const client = fakeClient();
    client.zadd.mockRejectedValueOnce(new Error("redis down"));
    service.setClient(client as never);
    const warn = jest
      .spyOn((service as any).logger, "warn")
      .mockImplementation(() => undefined);

    await expect(service.enqueue("s-1", "c1", SIGNAL, 100)).resolves.toBe(
      false,
    );
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("O4 drain 用 -inf/now-1000/LIMIT 0 200 读取；回调 true ⇒ ZREM，settled/acked 各 1", async () => {
    const service = new DeferredSettleOutbox(makeConfig());
    const client = fakeClient();
    const entry: DeferredSettleEntry = {
      sessionId: "s-1",
      toolCallId: "c1",
      signal: SIGNAL,
      enqueuedAt: 1,
    };
    const member = JSON.stringify(entry);
    client.zrangebyscore.mockResolvedValueOnce([member]);
    service.setClient(client as never);
    const settle = jest.fn(async () => true);

    const out = await service.drain(2_000, settle);

    expect(client.zrangebyscore).toHaveBeenCalledWith(
      "acf:agent:deferred-settle:v1",
      "-inf",
      1_000,
      "LIMIT",
      0,
      200,
    );
    expect(settle).toHaveBeenCalledWith(entry);
    expect(client.zrem).toHaveBeenCalledWith(
      "acf:agent:deferred-settle:v1",
      member,
    );
    expect(out).toEqual({ scanned: 1, settled: 1, acked: 1, failed: 0 });
  });

  it("O5 回调返回 false（0 行命中）也 ZREM ack，但 settled=0", async () => {
    const service = new DeferredSettleOutbox(makeConfig());
    const client = fakeClient();
    client.zrangebyscore.mockResolvedValueOnce([
      JSON.stringify({
        sessionId: "s-1",
        toolCallId: "c1",
        signal: SIGNAL,
        enqueuedAt: 1,
      }),
    ]);
    service.setClient(client as never);

    const out = await service.drain(2_000, async () => false);

    expect(client.zrem).toHaveBeenCalledTimes(1);
    expect(out).toEqual({ scanned: 1, settled: 0, acked: 1, failed: 0 });
  });

  it("O6 回调抛错 ⇒ 不 ZREM（保留供下轮），failed=1，方法不抛", async () => {
    const service = new DeferredSettleOutbox(makeConfig());
    const client = fakeClient();
    client.zrangebyscore.mockResolvedValueOnce([
      JSON.stringify({
        sessionId: "s-1",
        toolCallId: "c1",
        signal: SIGNAL,
        enqueuedAt: 1,
      }),
    ]);
    service.setClient(client as never);
    const warn = jest
      .spyOn((service as any).logger, "warn")
      .mockImplementation(() => undefined);

    const out = await service.drain(2_000, async () => {
      throw new Error("db down");
    });

    expect(client.zrem).not.toHaveBeenCalled();
    expect(out).toEqual({ scanned: 1, settled: 0, acked: 0, failed: 1 });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("O7 畸形 member ⇒ warn 后直接 ack，不调用 settle", async () => {
    const service = new DeferredSettleOutbox(makeConfig());
    const client = fakeClient();
    client.zrangebyscore.mockResolvedValueOnce(["{not json"]);
    service.setClient(client as never);
    const warn = jest
      .spyOn((service as any).logger, "warn")
      .mockImplementation(() => undefined);
    const settle = jest.fn(async () => true);

    const out = await service.drain(2_000, settle);

    expect(settle).not.toHaveBeenCalled();
    expect(client.zrem).toHaveBeenCalledWith(
      "acf:agent:deferred-settle:v1",
      "{not json",
    );
    expect(warn).toHaveBeenCalled();
    expect(out).toEqual({ scanned: 1, settled: 0, acked: 1, failed: 0 });
    warn.mockRestore();
  });

  it("O8 drain 时 Redis 不可用 ⇒ 返回全 0、只 warn、不抛", async () => {
    const service = new DeferredSettleOutbox(makeConfig());
    const client = fakeClient();
    client.zrangebyscore.mockRejectedValueOnce(new Error("redis down"));
    service.setClient(client as never);
    const warn = jest
      .spyOn((service as any).logger, "warn")
      .mockImplementation(() => undefined);

    await expect(service.drain(2_000, async () => true)).resolves.toEqual({
      scanned: 0,
      settled: 0,
      acked: 0,
      failed: 0,
    });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("O9 ConfigService 懒建 client（首次 enqueue 才 new Redis）；onModuleDestroy quit", async () => {
    const service = new DeferredSettleOutbox(makeConfig());

    expect(RedisMock).not.toHaveBeenCalled();
    await service.enqueue("s-1", "c1", SIGNAL, 1);
    expect(RedisMock).toHaveBeenCalledTimes(1);
    await service.enqueue("s-2", "c2", SIGNAL, 2);
    expect(RedisMock).toHaveBeenCalledTimes(1);

    await service.onModuleDestroy();
    expect(m.quit).toHaveBeenCalledTimes(1);
  });

  // r274：enqueue 必须对 signal.args 做二次脱敏（上游 sanitizeArgs 不是信任边界）。
  it("S1 enqueue 对 signal.args 二次脱敏：password 明文不落 member，替换 [REDACTED]", async () => {
    const service = new DeferredSettleOutbox(makeConfig());
    const client = fakeClient();
    service.setClient(client as never);

    const signal = {
      ...SIGNAL,
      args: { sopId: "x", password: "sk-live-SECRET" },
    };
    const ok = await service.enqueue("s-1", "c1", signal, 1_700_000_000_000);

    expect(ok).toBe(true);
    const member = (client.zadd as jest.Mock).mock.calls[0][3] as string;
    // 旧实现会把 password 原值写进 member —— 下面两条在旧实现上红。
    expect(member).not.toContain("sk-live-SECRET");
    expect(member).toContain('"password":"[REDACTED]"');
    // signal 其它五字段仍原文。
    const parsed = JSON.parse(member) as DeferredSettleEntry;
    expect(parsed.signal.approvalKey).toBe(signal.approvalKey);
    expect(parsed.signal.toolName).toBe(signal.toolName);
    expect(parsed.signal.tier).toBe(signal.tier);
    expect(parsed.signal.errorMessage).toBe(signal.errorMessage);
    expect(parsed.signal.durationMs).toBe(signal.durationMs);
    expect(parsed.signal.args).toEqual({ sopId: "x", password: "[REDACTED]" });
  });

  it("S2 正常字段逐字不变、确定性 member 不变，且不篡改调用方 signal.args", async () => {
    const service = new DeferredSettleOutbox(makeConfig());
    const client = fakeClient();
    service.setClient(client as never);

    const args = { sopId: "x", count: 3, ok: true };
    const signal = { ...SIGNAL, args };
    await service.enqueue("s-1", "c1", signal, 1_700_000_000_000);

    const member = (client.zadd as jest.Mock).mock.calls[0][3] as string;
    const parsed = JSON.parse(member) as DeferredSettleEntry;
    expect(parsed.signal.args).toEqual({ sopId: "x", count: 3, ok: true });
    expect(signal.args).toEqual({ sopId: "x", count: 3, ok: true });
    // 与未脱敏形态逐字一致 ⇒ 确定性语义未被破坏。
    expect(member).toBe(
      JSON.stringify({
        sessionId: "s-1",
        toolCallId: "c1",
        signal,
        enqueuedAt: 1_700_000_000_000,
      }),
    );
  });

  it("S3 嵌套对象/数组中的凭据键递归 [REDACTED]", async () => {
    const service = new DeferredSettleOutbox(makeConfig());
    const client = fakeClient();
    service.setClient(client as never);

    const signal = {
      ...SIGNAL,
      args: {
        params: { sopId: "x", password: "sk-live-NESTED" },
        items: [{ apiKey: "sk-live-ARR", name: "ok" }],
      },
    };
    await service.enqueue("s-1", "c1", signal, 1_700_000_000_000);

    const member = (client.zadd as jest.Mock).mock.calls[0][3] as string;
    expect(member).not.toContain("sk-live-NESTED");
    expect(member).not.toContain("sk-live-ARR");
    const parsed = JSON.parse(member) as DeferredSettleEntry;
    expect(parsed.signal.args).toEqual({
      params: { sopId: "x", password: "[REDACTED]" },
      items: [{ apiKey: "[REDACTED]", name: "ok" }],
    });
  });
});
