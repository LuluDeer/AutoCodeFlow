import { clampPage, clampPageSize } from "../pagination-bounds.util";

/**
 * PAGINATION-BOUNDS 契约的边界反证（纯函数，无 Nest/PG 依赖）。
 * 只证明钳制语义；调用点是否真的用了它由各模块 spec 钉住。
 */
describe("pagination-bounds.util", () => {
  it("clampPage: 0/负数/NaN/±Infinity/非 number ⇒ 1；小数截断；上界 10000", () => {
    for (const bad of [
      0,
      -5,
      Number.NaN,
      Infinity,
      -Infinity,
      "abc",
      undefined,
      null,
      {},
    ]) {
      expect(clampPage(bad as never)).toBe(1);
    }
    expect(clampPage(1.9)).toBe(1);
    expect(clampPage(2.9)).toBe(2);
    expect(clampPage(10000)).toBe(10000);
    expect(clampPage(1e9)).toBe(10000);
    // fallback 可覆盖（NaN 视同未传）
    expect(clampPage(undefined, 7)).toBe(7);
    expect(clampPage(Number.NaN, 7)).toBe(7);
  });

  it("clampPageSize: 0/负数 ⇒ 1；NaN/±Infinity/非 number ⇒ 20；小数截断；上界 100", () => {
    expect(clampPageSize(0)).toBe(1);
    expect(clampPageSize(-3)).toBe(1);
    expect(clampPageSize(1.9)).toBe(1);
    expect(clampPageSize(2.9)).toBe(2);
    for (const bad of [
      Number.NaN,
      Infinity,
      -Infinity,
      "abc",
      undefined,
      null,
      {},
    ]) {
      expect(clampPageSize(bad as never)).toBe(20);
    }
    expect(clampPageSize(100)).toBe(100);
    expect(clampPageSize(1e9)).toBe(100);
    expect(clampPageSize(undefined, 5)).toBe(5);
  });
});
