/**
 * W5-5：工具墙钟超时纯函数单测。
 *
 * 覆盖：成功取值、超时判别联合、关闭超时、底层 rejection 被吞掉、预留覆盖回落。
 */
import { raceToolCall, resolveToolTimeoutMs } from "../tool-timeout";

describe("raceToolCall", () => {
  it("成功执行时带回执行值", async () => {
    const out = await raceToolCall(async () => 42, 1_000, "list_tasks");
    expect(out).toEqual({ outcome: "ok", value: 42 });
  });

  it("慢工具超时返回 timeout 结果，不抛穿", async () => {
    const slow = () =>
      new Promise((resolve) => setTimeout(() => resolve("late"), 60));
    const out = await raceToolCall(slow, 20, "list_tasks");
    expect(out.outcome).toBe("timeout");
    if (out.outcome === "timeout") expect(out.timeoutMs).toBe(20);
  });

  it("timeoutMs ≤ 0 时不设超时，直接等待结果", async () => {
    const out = await raceToolCall(async () => "done", 0, "list_tasks");
    expect(out).toEqual({ outcome: "ok", value: "done" });
  });

  it("底层 Promise 稍后 reject 时被吞掉，不产生未处理拒绝", async () => {
    const flaky = () =>
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("boom")), 30),
      );
    await expect(raceToolCall(flaky, 10, "list_tasks")).resolves.toEqual({
      outcome: "timeout",
      timeoutMs: 10,
    });
  });

  it("resolveToolTimeoutMs 未登记工具回落到缺省上界", () => {
    expect(resolveToolTimeoutMs("unknown_tool", 5_000)).toBe(5_000);
  });
});
