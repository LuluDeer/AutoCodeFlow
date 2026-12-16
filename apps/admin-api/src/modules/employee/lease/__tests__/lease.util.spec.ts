import {
  DEFAULT_LEASE_TTL_SECONDS,
  fencingTokensEqual,
  isLeaseExpired,
  isPgTrue,
  normalizeFencingToken,
  normalizeHolderRunId,
  normalizeLeaseTtlSeconds,
  normalizeResourceKey,
  toIsoString,
  unwrapQueryRows,
} from "../lease.util";

describe("lease.util（P2-B 纯函数）", () => {
  it("normalizeLeaseTtlSeconds：缺省 120，合法整数原样，非法返回 null", () => {
    expect(normalizeLeaseTtlSeconds(undefined)).toBe(DEFAULT_LEASE_TTL_SECONDS);
    expect(normalizeLeaseTtlSeconds(null)).toBe(DEFAULT_LEASE_TTL_SECONDS);
    expect(normalizeLeaseTtlSeconds(1)).toBe(1);
    expect(normalizeLeaseTtlSeconds(86_400)).toBe(86_400);
    expect(normalizeLeaseTtlSeconds("60")).toBe(60);
    expect(normalizeLeaseTtlSeconds(0)).toBeNull();
    expect(normalizeLeaseTtlSeconds(86_401)).toBeNull();
    expect(normalizeLeaseTtlSeconds(1.5)).toBeNull();
    expect(normalizeLeaseTtlSeconds("abc")).toBeNull();
  });

  it("normalizeResourceKey / holderRunId：trim 与长度边界", () => {
    expect(normalizeResourceKey("  task:t1  ")).toBe("task:t1");
    expect(normalizeResourceKey("   ")).toBeNull();
    expect(normalizeResourceKey("x".repeat(256))).toBeNull();
    expect(normalizeResourceKey(123)).toBeNull();
    expect(normalizeHolderRunId(" session-a ")).toBe("session-a");
    expect(normalizeHolderRunId("")).toBeNull();
    expect(normalizeHolderRunId("x".repeat(129))).toBeNull();
  });

  it("normalizeFencingToken：只接受正整数形态", () => {
    expect(normalizeFencingToken(1)).toBe("1");
    expect(normalizeFencingToken("42")).toBe("42");
    expect(normalizeFencingToken(7n)).toBe("7");
    expect(normalizeFencingToken(0)).toBeNull();
    expect(normalizeFencingToken(-1)).toBeNull();
    expect(normalizeFencingToken("01")).toBeNull();
    expect(normalizeFencingToken("1.5")).toBeNull();
    expect(normalizeFencingToken(Number.MAX_SAFE_INTEGER + 1)).toBeNull();
  });

  it("fencingTokensEqual：BigInt 比较，不受 number 精度影响", () => {
    expect(fencingTokensEqual("9007199254740993", 9007199254740993n)).toBe(
      true,
    );
    expect(fencingTokensEqual("9007199254740993", "9007199254740992")).toBe(
      false,
    );
    expect(fencingTokensEqual(7, "7")).toBe(true);
    expect(fencingTokensEqual(7, 8)).toBe(false);
    expect(fencingTokensEqual("bad", 7)).toBe(false);
  });

  it("isLeaseExpired：<= now 视为过期，非法时间 fail-closed", () => {
    const now = new Date("2026-12-14T00:00:00.000Z");
    expect(isLeaseExpired("2026-12-14T00:00:00.000Z", now)).toBe(true);
    expect(isLeaseExpired("2026-12-14T00:00:01.000Z", now)).toBe(false);
    expect(isLeaseExpired("not-a-date", now)).toBe(true);
  });

  it("toIsoString / isPgTrue / unwrapQueryRows 兼容两种驱动形态", () => {
    expect(toIsoString("2026-12-14T00:00:00.000Z")).toBe(
      "2026-12-14T00:00:00.000Z",
    );
    expect(toIsoString("bad")).toBe("");
    expect(isPgTrue(true)).toBe(true);
    expect(isPgTrue("t")).toBe(true);
    expect(isPgTrue(false)).toBe(false);
    expect(unwrapQueryRows([{ id: 1 }])).toEqual([{ id: 1 }]);
    expect(unwrapQueryRows([[{ id: 2 }], 1])).toEqual([{ id: 2 }]);
    expect(unwrapQueryRows(null)).toEqual([]);
  });
});
