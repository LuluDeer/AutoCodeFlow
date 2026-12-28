import {
  mergeOriginSets,
  normalizeOrigins,
  originKey,
  wouldForget,
  type MemoryOriginEntry,
} from "../memory-provenance.util";

function origin(over: Partial<MemoryOriginEntry> = {}): MemoryOriginEntry {
  return {
    memoryId: "mem-1",
    sessionId: "session-1",
    messageSeq: 1,
    sourceType: "message",
    sourceId: null,
    ...over,
  };
}

describe("memory-provenance.util · normalizeOrigins", () => {
  it("按五元组去重（同键保留首次）并做确定性排序", () => {
    const entries: MemoryOriginEntry[] = [
      origin({ memoryId: "mem-2", sessionId: "session-1", messageSeq: 2 }),
      origin({ memoryId: "mem-1", sessionId: "session-2", messageSeq: 1 }),
      origin({ memoryId: "mem-1", sessionId: "session-1", messageSeq: null }),
      origin({ memoryId: "mem-1", sessionId: "session-1", messageSeq: 5 }),
      origin({ memoryId: "mem-1", sessionId: "session-1", messageSeq: 5 }),
    ];
    const before = entries.map((e) => ({ ...e }));

    const out = normalizeOrigins(entries);

    expect(out).toHaveLength(4);
    expect(
      out.map((e) => `${e.memoryId}|${e.sessionId}|${e.messageSeq ?? "null"}`),
    ).toEqual([
      "mem-1|session-1|null",
      "mem-1|session-1|5",
      "mem-1|session-2|1",
      "mem-2|session-1|2",
    ]);
    // 不修改入参顺序 / 数组
    expect(entries).toEqual(before);
  });

  it("区分 messageSeq 与 sourceId 不同的 origin；null 与 undefined 同键", () => {
    const list = normalizeOrigins([
      origin({ messageSeq: 1, sourceId: "a" }),
      origin({ messageSeq: 1, sourceId: "b" }),
      origin({ messageSeq: 2, sourceId: "a" }),
      origin({ messageSeq: undefined, sourceId: undefined }),
      origin({ messageSeq: null, sourceId: null }),
    ]);
    expect(list).toHaveLength(4);
    expect(originKey(origin({ messageSeq: undefined }))).toBe(
      originKey(origin({ messageSeq: null })),
    );
  });

  it("空输入返回空数组", () => {
    expect(normalizeOrigins([])).toEqual([]);
    expect(normalizeOrigins(null)).toEqual([]);
    expect(normalizeOrigins(undefined)).toEqual([]);
  });
});

describe("memory-provenance.util · wouldForget", () => {
  it("返回给定 sessionId 命中的 memoryId 集合（多条 origin 去重）", () => {
    const origins: MemoryOriginEntry[] = [
      origin({ memoryId: "mem-1", sessionId: "s1", messageSeq: 1 }),
      origin({ memoryId: "mem-1", sessionId: "s1", messageSeq: 2 }),
      origin({ memoryId: "mem-2", sessionId: "s1", messageSeq: 3 }),
      origin({ memoryId: "mem-3", sessionId: "s2", messageSeq: 1 }),
    ];
    const hit = wouldForget(origins, "s1");
    expect(hit).toBeInstanceOf(Set);
    expect([...hit].sort()).toEqual(["mem-1", "mem-2"]);
    expect([...wouldForget(origins, "s2")]).toEqual(["mem-3"]);
    expect(wouldForget(origins, "不存在").size).toBe(0);
  });
});

describe("memory-provenance.util · mergeOriginSets", () => {
  it("并集去重：合并后的 origins 继承双方全部来源且不改入参", () => {
    const a: MemoryOriginEntry[] = [
      origin({ memoryId: "keep", sessionId: "s1", messageSeq: 1 }),
      origin({ memoryId: "keep", sessionId: "s2", messageSeq: 2 }),
    ];
    const b: MemoryOriginEntry[] = [
      origin({ memoryId: "keep", sessionId: "s1", messageSeq: 1 }),
      origin({
        memoryId: "keep",
        sessionId: "s3",
        messageSeq: 3,
        sourceType: "episode",
      }),
    ];
    const merged = mergeOriginSets(a, b);
    expect(merged).toHaveLength(3);
    expect(new Set(merged.map((e) => e.sessionId))).toEqual(
      new Set(["s1", "s2", "s3"]),
    );
    expect(a).toHaveLength(2);
    expect(b).toHaveLength(2);
    expect(mergeOriginSets([], b)).toHaveLength(2);
  });
});
