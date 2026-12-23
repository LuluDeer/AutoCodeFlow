import {
  OTEL_SAMPLER_NAMES,
  isKnownOtelSampler,
  normalizeOtlpCompression,
  parseOtelTimeoutMs,
  parseOtlpHeaders,
  redactSensitiveValues,
} from "../otel-tracing.options";

describe("OTLP 配置纯 helper（R35 platform-otlp-options）", () => {
  describe("parseOtlpHeaders", () => {
    it("多对 header：逗号分隔、空白 trim、值内空格 percent-decode", () => {
      expect(
        parseOtlpHeaders(
          " Authorization = Bearer%20abc-123 , X-Tenant-Id = tenant-1 ",
        ),
      ).toEqual({
        headers: {
          Authorization: "Bearer abc-123",
          "X-Tenant-Id": "tenant-1",
        },
        dropped: 0,
      });
    });

    it("值含 `=`：只按第一个 `=` 切分，后续等号保留", () => {
      expect(parseOtlpHeaders("X-Equation=a=b%3Dc")).toEqual({
        headers: { "X-Equation": "a=b=c" },
        dropped: 0,
      });
    });

    it("从第一个 `;` 起是 baggage metadata：截掉，不进值", () => {
      expect(
        parseOtlpHeaders("Authorization=Bearer%20abc;property=value,X-A=1"),
      ).toEqual({
        headers: { Authorization: "Bearer abc", "X-A": "1" },
        dropped: 0,
      });
    });

    it("key 也做 percent-decode（解码后必须仍是合法 HTTP token）", () => {
      expect(parseOtlpHeaders("X%2DTenant=tenant-1")).toEqual({
        headers: { "X-Tenant": "tenant-1" },
        dropped: 0,
      });
    });

    it("重复 key 后者胜（与 core parseKeyPairsIntoRecord 一致）", () => {
      expect(parseOtlpHeaders("X-A=first,X-A=second")).toEqual({
        headers: { "X-A": "second" },
        dropped: 0,
      });
    });

    it("畸形条目逐条丢弃并计数，正常条目仍保留", () => {
      const parsed = parseOtlpHeaders(
        "no-equals,=empty-key,empty-value=,bad%ZZ=x,Good=ok",
      );
      expect(parsed.headers).toEqual({ Good: "ok" });
      expect(parsed.dropped).toBe(4);
    });

    it("非法 header name（空格 / 冒号 / 解码后空白）丢弃，防 ERR_INVALID_HTTP_TOKEN", () => {
      const parsed = parseOtlpHeaders("Bad Name=x,X:Y=z,%20=space,Good=ok");
      expect(parsed.headers).toEqual({ Good: "ok" });
      expect(parsed.dropped).toBe(3);
    });

    it("空串 / 全空白 → headers undefined、dropped 0", () => {
      expect(parseOtlpHeaders(undefined)).toEqual({
        headers: undefined,
        dropped: 0,
      });
      expect(parseOtlpHeaders("")).toEqual({
        headers: undefined,
        dropped: 0,
      });
      expect(parseOtlpHeaders("   ")).toEqual({
        headers: undefined,
        dropped: 0,
      });
    });

    it("空段/尾逗号不算畸形（与 core 的 split 语义一致）", () => {
      expect(parseOtlpHeaders("A=1,,B=2,")).toEqual({
        headers: { A: "1", B: "2" },
        dropped: 0,
      });
    });

    it("全为畸形条目 → headers undefined，但仍计数", () => {
      expect(parseOtlpHeaders("broken,also-broken")).toEqual({
        headers: undefined,
        dropped: 2,
      });
    });
  });

  describe("normalizeOtlpCompression", () => {
    it("none/gzip 大小写与空白归一；空/未知 → undefined", () => {
      expect(normalizeOtlpCompression(" none ")).toBe("none");
      expect(normalizeOtlpCompression("GZIP")).toBe("gzip");
      expect(normalizeOtlpCompression(undefined)).toBeUndefined();
      expect(normalizeOtlpCompression("")).toBeUndefined();
      expect(normalizeOtlpCompression("   ")).toBeUndefined();
      expect(normalizeOtlpCompression("br")).toBeUndefined();
    });
  });

  describe("parseOtelTimeoutMs", () => {
    it("只接受有限且 > 0 的毫秒值", () => {
      expect(parseOtelTimeoutMs("10000")).toBe(10000);
      expect(parseOtelTimeoutMs(" 250 ")).toBe(250);
      expect(parseOtelTimeoutMs("0.5")).toBe(1);
      expect(parseOtelTimeoutMs("999999999999")).toBe(2147483647);
    });

    it("空 / 0 / 负数 / NaN / Infinity → undefined", () => {
      for (const raw of [
        undefined,
        "",
        "  ",
        "0",
        "-1",
        "NaN",
        "Infinity",
        "-Infinity",
        "abc",
      ]) {
        expect(parseOtelTimeoutMs(raw)).toBeUndefined();
      }
    });
  });

  describe("isKnownOtelSampler / OTEL_SAMPLER_NAMES", () => {
    it("包含 R34 的 6 种标准名，且大小写/空白不敏感", () => {
      expect(OTEL_SAMPLER_NAMES).toEqual([
        "always_on",
        "always_off",
        "traceidratio",
        "parentbased_always_on",
        "parentbased_always_off",
        "parentbased_traceidratio",
      ]);
      for (const name of OTEL_SAMPLER_NAMES) {
        expect(isKnownOtelSampler(name)).toBe(true);
        expect(isKnownOtelSampler(` ${name.toUpperCase()} `)).toBe(true);
      }
    });

    it("未知名称与空值 → false（空由调用方走默认且不告警）", () => {
      expect(isKnownOtelSampler("always-on")).toBe(false);
      expect(isKnownOtelSampler("bogus-s3cr3t")).toBe(false);
      expect(isKnownOtelSampler("")).toBe(false);
      expect(isKnownOtelSampler("   ")).toBe(false);
      expect(isKnownOtelSampler(undefined)).toBe(false);
    });
  });

  describe("redactSensitiveValues", () => {
    it("按长度降序替换所有出现，长 secret 不会被短前缀截断", () => {
      expect(redactSensitiveValues("abcdef abc xyz", ["abc", "abcdef"])).toBe(
        "[REDACTED] [REDACTED] xyz",
      );
    });

    it("空 secret 忽略；重复 secret 去重；无 secret 原样返回", () => {
      expect(redactSensitiveValues("a b", ["", "a", "a"])).toBe("[REDACTED] b");
      expect(redactSensitiveValues("plain text")).toBe("plain text");
      expect(redactSensitiveValues("plain text", [])).toBe("plain text");
    });

    it("secret 含正则元字符时按字面量替换（不构造正则）", () => {
      expect(redactSensitiveValues("token a.b+c", ["a.b+c"])).toBe(
        "token [REDACTED]",
      );
    });

    it("替换结果不会被再次扫描（避免递归/自吞）", () => {
      expect(redactSensitiveValues("REDACTED", ["REDACTED"])).toBe(
        "[REDACTED]",
      );
    });
  });
});
