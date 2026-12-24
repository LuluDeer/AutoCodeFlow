/**
 * W5-5：同参重复成功 advisory 计数单测。
 *
 * 覆盖：阈值关闭、第 N 次与倍数节拍、不同参数独立、会话隔离、键序无关、有界淘汰。
 */
import { RepeatAdvisoryTracker, argsDigest } from "../repeat-advisory";

describe("argsDigest", () => {
  it("对象键顺序差异不改变摘要", () => {
    expect(argsDigest({ a: 1, b: [1, 2] })).toBe(
      argsDigest({ b: [1, 2], a: 1 }),
    );
  });

  it("不同参数摘要不同", () => {
    expect(argsDigest({ q: "one" })).not.toBe(argsDigest({ q: "two" }));
  });
});

describe("RepeatAdvisoryTracker", () => {
  it("阈值 ≤ 0 关闭：不计数也不提醒", () => {
    const t = new RepeatAdvisoryTracker();
    const r = t.record("s1", "get", { id: "1" }, 0);
    expect(r).toEqual({ count: 0, advise: false, threshold: 0 });
  });

  it("第 1/2 次不提醒，第 3 次提醒；第 6 次再提醒", () => {
    const t = new RepeatAdvisoryTracker();
    const threshold = 3;
    const first = t.record("s1", "get", { id: "1" }, threshold);
    expect(first.advise).toBe(false);
    const second = t.record("s1", "get", { id: "1" }, threshold);
    expect(second.advise).toBe(false);
    const third = t.record("s1", "get", { id: "1" }, threshold);
    expect(third.advise).toBe(true);
    expect(third.count).toBe(3);
    t.record("s1", "get", { id: "1" }, threshold);
    t.record("s1", "get", { id: "1" }, threshold);
    const sixth = t.record("s1", "get", { id: "1" }, threshold);
    expect(sixth.advise).toBe(true);
    expect(sixth.count).toBe(6);
  });

  it("不同参数落在不同键，互不干扰", () => {
    const t = new RepeatAdvisoryTracker();
    t.record("s1", "search", { q: "one" }, 3);
    t.record("s1", "search", { q: "one" }, 3);
    const other = t.record("s1", "search", { q: "two" }, 3);
    expect(other.advise).toBe(false);
    expect(other.count).toBe(1);
  });

  it("不同会话计数隔离", () => {
    const t = new RepeatAdvisoryTracker();
    t.record("sA", "get", { id: "1" }, 3);
    t.record("sA", "get", { id: "1" }, 3);
    const sB = t.record("sB", "get", { id: "1" }, 3);
    expect(sB.advise).toBe(false);
    expect(sB.count).toBe(1);
  });

  it("超出键上限时淘汰插入最旧的键", () => {
    const t = new RepeatAdvisoryTracker(2);
    t.record("s", "a", { v: 1 }, 3);
    t.record("s", "b", { v: 2 }, 3);
    // 再写一个新键，触发淘汰最旧的 a。
    t.record("s", "c", { v: 3 }, 3);
    const aAgain = t.record("s", "a", { v: 1 }, 3);
    expect(aAgain.count).toBe(1);
  });

  it("reset 清空全部计数", () => {
    const t = new RepeatAdvisoryTracker();
    t.record("s1", "get", { id: "1" }, 3);
    t.reset();
    expect(t.record("s1", "get", { id: "1" }, 3).count).toBe(1);
  });
});
