/**
 * 幂等纯判定层单测：规范化指纹 + 幂等键 + 派生 dedupe key。
 *
 * 重点在于「同键不同体」判据**不能误伤合法重放**：字段顺序、undefined 键、
 * 一样的语义不同写法都必须指纹一致；而真正的语义差异必须指纹不同。
 */
import {
  canonicalize,
  deriveDedupeKey,
  fingerprintA2aCreate,
  isStorableIdempotencyKey,
  normalizeIdempotencyKey,
} from "../a2a-idempotency.util";

describe("a2a-idempotency.util · 规范化与指纹", () => {
  it("canonicalize：对象键排序，数组保序", () => {
    expect(canonicalize({ b: 1, a: 2 })).toBe(canonicalize({ a: 2, b: 1 }));
    expect(canonicalize({ a: [1, 2] })).not.toBe(canonicalize({ a: [2, 1] }));
  });

  it("canonicalize：undefined 键被丢弃（重放报文里常见）", () => {
    expect(canonicalize({ a: 1, b: undefined })).toBe(canonicalize({ a: 1 }));
  });

  it('canonicalize：类型不同不是同体（"1" 与 1 指纹必须不同）', () => {
    expect(canonicalize({ a: "1" })).not.toBe(canonicalize({ a: 1 }));
  });

  it("指纹：同语义不同字段顺序 / 有无 null inputs 一致", () => {
    const a = fingerprintA2aCreate({
      employeeId: "e-1",
      objective: "对账",
      inputs: { b: 2, a: 1 },
      slaMs: 1000,
    });
    const b = fingerprintA2aCreate({
      slaMs: 1000,
      inputs: { a: 1, b: 2 },
      objective: "对账",
      employeeId: "e-1",
    });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("指纹：目标/正文/SLA 任一不同 ⇒ 指纹不同（409 判据的基础）", () => {
    const base = { employeeId: "e", objective: "o", inputs: null, slaMs: null };
    const fp = fingerprintA2aCreate(base);
    expect(fingerprintA2aCreate({ ...base, employeeId: "e2" })).not.toBe(fp);
    expect(fingerprintA2aCreate({ ...base, objective: "o2" })).not.toBe(fp);
    expect(fingerprintA2aCreate({ ...base, slaMs: 5 })).not.toBe(fp);
    expect(fingerprintA2aCreate({ ...base, inputs: { x: 1 } })).not.toBe(fp);
  });

  it("幂等键规范化：去空白、空串视为未提供", () => {
    expect(normalizeIdempotencyKey("  abc  ")).toBe("abc");
    expect(normalizeIdempotencyKey("   ")).toBeNull();
    expect(normalizeIdempotencyKey(undefined)).toBeNull();
  });

  it("幂等键可落库判定：长度上限与控制字符（伪造日志行的入口）", () => {
    expect(isStorableIdempotencyKey("k1", 10)).toBe(true);
    expect(isStorableIdempotencyKey("", 10)).toBe(false);
    expect(isStorableIdempotencyKey("x".repeat(11), 10)).toBe(false);
    expect(isStorableIdempotencyKey("k\n1", 10)).toBe(false);
    expect(isStorableIdempotencyKey("k\u00001", 10)).toBe(false);
  });

  it("deriveDedupeKey：只由 (keyId, idempotencyKey) 决定，与请求体无关", () => {
    const a = deriveDedupeKey(7, "same-key");
    expect(a).toBe(deriveDedupeKey(7, "same-key"));
    expect(a).not.toBe(deriveDedupeKey(7, "other-key"));
    expect(a).not.toBe(deriveDedupeKey(8, "same-key"));
    expect(a).toMatch(/^a2a:[0-9a-f]{64}$/);
  });
});
