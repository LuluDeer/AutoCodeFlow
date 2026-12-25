import {
  DEFAULT_TELEMETRY_SHARING,
  enforceTelemetryBudget,
  isKindAllowed,
  parseTelemetrySharing,
  sanitizeTelemetryPayload,
  SESSION_TELEMETRY_KINDS,
  TELEMETRY_MAX_BYTES,
  TelemetrySanitizeError,
  telemetryPayloadSizeBytes,
} from "../session-telemetry.util";

describe("session-telemetry.util · parseTelemetrySharing", () => {
  it("三态取值：full / feedback-only / disabled，大小写与空白宽容", () => {
    expect(parseTelemetrySharing("full")).toBe("full");
    expect(parseTelemetrySharing("  FULL ")).toBe("full");
    expect(parseTelemetrySharing("feedback-only")).toBe("feedback-only");
    expect(parseTelemetrySharing("Feedback-Only")).toBe("feedback-only");
    expect(parseTelemetrySharing("disabled")).toBe("disabled");
  });

  it("缺失 / 空串 / 非法取值一律回落到 disabled（默认不采集）", () => {
    expect(parseTelemetrySharing(undefined)).toBe(DEFAULT_TELEMETRY_SHARING);
    expect(parseTelemetrySharing(null)).toBe("disabled");
    expect(parseTelemetrySharing("")).toBe("disabled");
    expect(parseTelemetrySharing("yes")).toBe("disabled");
    expect(parseTelemetrySharing("feedback_only")).toBe("disabled");
  });
});

describe("session-telemetry.util · isKindAllowed", () => {
  it("disabled 档全部拒绝；full 档只放白名单内的 kind", () => {
    for (const kind of SESSION_TELEMETRY_KINDS) {
      expect(isKindAllowed(kind, "disabled")).toBe(false);
      expect(isKindAllowed(kind, "full")).toBe(true);
    }
    expect(isKindAllowed("not.a.kind", "full")).toBe(false);
  });

  it("feedback-only 只放行 feedback.* 与 quality.* 前缀", () => {
    expect(isKindAllowed("feedback.rating", "feedback-only")).toBe(true);
    expect(isKindAllowed("feedback.comment", "feedback-only")).toBe(true);
    expect(isKindAllowed("quality.signal", "feedback-only")).toBe(true);
    expect(isKindAllowed("session.started", "feedback-only")).toBe(false);
    expect(isKindAllowed("tool.error", "feedback-only")).toBe(false);
    expect(isKindAllowed("eval.signal", "feedback-only")).toBe(false);
  });
});

describe("session-telemetry.util · sanitizeTelemetryPayload 脱敏瀑布", () => {
  it("嵌套对象/数组里的字符串叶子都过 sanitizeSecrets", () => {
    const payload = {
      message: "Authorization: Bearer abcdef1234567890",
      nested: {
        level2: { text: "apiKey=sk-1234567890abcdef" },
        list: ["password=hunter2", "clean text"],
      },
    };
    const out = sanitizeTelemetryPayload(payload) as Record<string, unknown>;
    const json = JSON.stringify(out);
    expect(json).not.toContain("abcdef1234567890");
    expect(json).not.toContain("sk-1234567890abcdef");
    expect(json).not.toContain("hunter2");
    expect(json).toContain("clean text");
    expect(json).toContain("[REDACTED]");
    // 原对象未被就地修改
    expect(payload.message).toContain("abcdef1234567890");
  });

  it("键名命中凭据词时整个值打码（值本身不像密钥也能拦）", () => {
    const out = sanitizeTelemetryPayload({
      apiKey: "plain-short-value",
      nested: { password: "hunter2", authorization: "whatever" },
      totalTokens: 120,
    }) as Record<string, unknown>;
    expect(out.apiKey).toBe("[REDACTED]");
    expect((out.nested as Record<string, unknown>).password).toBe("[REDACTED]");
    expect((out.nested as Record<string, unknown>).authorization).toBe(
      "[REDACTED]",
    );
    // 普通键名不受影响
    expect(out.totalTokens).toBe(120);
  });

  it("深度超限用占位截断；非有限数字变 null；Date 变 ISO 串", () => {
    let deep: unknown = "leaf";
    for (let i = 0; i < 20; i += 1) deep = { next: deep };
    const out = sanitizeTelemetryPayload(deep) as Record<string, unknown>;
    expect(JSON.stringify(out)).toContain("[TRUNCATED_DEPTH]");
    expect(JSON.stringify(out)).not.toContain("leaf");

    const scalars = sanitizeTelemetryPayload({
      n: Number.NaN,
      ok: 1.5,
      when: new Date("2026-01-01T00:00:00.000Z"),
    }) as Record<string, unknown>;
    expect(scalars.n).toBeNull();
    expect(scalars.ok).toBe(1.5);
    expect(scalars.when).toBe("2026-01-01T00:00:00.000Z");
  });

  it("循环引用与抛错 getter 都抛 TelemetrySanitizeError（fail-closed 的入口）", () => {
    const cyclic: Record<string, unknown> = { name: "x" };
    cyclic.self = cyclic;
    expect(() => sanitizeTelemetryPayload(cyclic)).toThrow(
      TelemetrySanitizeError,
    );

    const hostile: Record<string, unknown> = {};
    Object.defineProperty(hostile, "boom", {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error("boom");
      },
    });
    expect(() => sanitizeTelemetryPayload(hostile)).toThrow(
      TelemetrySanitizeError,
    );
  });
});

describe("session-telemetry.util · 4MB 字节预算", () => {
  it("默认上限是 4,000,000 字节", () => {
    expect(TELEMETRY_MAX_BYTES).toBe(4_000_000);
  });

  it("超预算时从最旧的开始丢，保留列表包含新记录", () => {
    const a = { sizeBytes: 100 };
    const b = { sizeBytes: 100 };
    const c = { sizeBytes: 100 };
    const kept = enforceTelemetryBudget([a, b], c, 250);
    expect(kept).toEqual([b, c]);
    expect(kept).toContain(c);
  });

  it("新记录自己就超预算时直接拒绝（返回列表不含它，已有记录不动）", () => {
    const old = { sizeBytes: 10 };
    const huge = { sizeBytes: 4_000_001 };
    const kept = enforceTelemetryBudget([old], huge);
    expect(kept).toEqual([old]);
    expect(kept).not.toContain(huge);
  });

  it("总量不超预算时原样追加；非法 sizeBytes 按 0 处理", () => {
    const kept = enforceTelemetryBudget(
      [{ sizeBytes: 1 }],
      { sizeBytes: 2 },
      100,
    );
    expect(kept).toHaveLength(2);
    expect(
      enforceTelemetryBudget([{ sizeBytes: Number.NaN }], { sizeBytes: 1 }, 10),
    ).toHaveLength(2);
  });
});

describe("session-telemetry.util · telemetryPayloadSizeBytes", () => {
  it("等于 JSON 序列化后的 UTF-8 字节数（含中文）", () => {
    const payload = { text: "中文" };
    expect(telemetryPayloadSizeBytes(payload)).toBe(
      Buffer.byteLength(JSON.stringify(payload), "utf8"),
    );
  });
});
