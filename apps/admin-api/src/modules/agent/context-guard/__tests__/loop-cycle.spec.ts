/**
 * W4-6：防循环补强单测（纯函数 + 既有守卫集成）。
 *
 * 覆盖：连续重复、A-B-A-B / A-B-C 周期震荡、合法换参不触发、结果变化不误拦。
 */
import {
  detectRepeat,
  detectLoopCycle,
  type LoopObservation,
} from "../loop-cycle";
import { AgentDoomLoopGuard } from "../../runtime/agent-doom-loop.guard";

function obs(
  tool: string,
  args: unknown,
  resultPreview?: string,
): LoopObservation {
  return { toolName: tool, args, resultPreview };
}

describe("detectRepeat —— 连续重复", () => {
  it("同工具同参数连续 3 次命中", () => {
    const history = [
      obs("get", { id: "1" }),
      obs("get", { id: "1" }),
      obs("get", { id: "1" }),
    ];
    const out = detectRepeat(history, 3);
    expect(out.hit).toBe(true);
    expect(out.repeats).toBe(3);
    expect(out.fingerprint).not.toBeNull();
  });

  it("参数规范化：对象键顺序差异不算不同调用", () => {
    const history = [
      obs("get", { a: 1, b: [1, 2] }),
      obs("get", { b: [1, 2], a: 1 }),
      obs("get", { a: 1, b: [1, 2] }),
    ];
    const out = detectRepeat(history, 3);
    expect(out.hit).toBe(true);
    expect(out.repeats).toBe(3);
  });

  it("参数字符串的首尾空白与内部空白折叠视为相同", () => {
    const history = [
      obs("get", { q: "x " }),
      obs("get", { q: " x" }),
      obs("get", { q: "x" }),
    ];
    const out = detectRepeat(history, 3);
    expect(out.hit).toBe(true);
  });

  it("合法换参不触发", () => {
    const history = [1, 2, 3].map((id) => obs("get", { id: String(id) }));
    const out = detectRepeat(history, 3);
    expect(out.hit).toBe(false);
  });
});

describe("detectLoopCycle —— 周期震荡", () => {
  it("A-B-A-B-A-B 命中周期 2", () => {
    const history = [
      obs("a", { q: 1 }),
      obs("b", { q: 2 }),
      obs("a", { q: 1 }),
      obs("b", { q: 2 }),
      obs("a", { q: 1 }),
      obs("b", { q: 2 }),
    ];
    const out = detectLoopCycle(history, 3);
    expect(out.hit).toBe(true);
    expect(out.reasonCode).toBe("TOOL_LOOP_CYCLE");
    expect(out.period).toBe(2);
    expect(out.repeats).toBe(3);
  });

  it("A-B-C-A-B-C 命中周期 3", () => {
    const history = [
      obs("a", {}),
      obs("b", {}),
      obs("c", {}),
      obs("a", {}),
      obs("b", {}),
      obs("c", {}),
      obs("a", {}),
      obs("b", {}),
      obs("c", {}),
    ];
    const out = detectLoopCycle(history, 3);
    expect(out.hit).toBe(true);
    expect(out.period).toBe(3);
  });

  it("结果预览发生变化时不误判震荡", () => {
    const history = [
      obs("a", { q: 1 }, "node 空闲"),
      obs("b", { q: 2 }, "node 空闲"),
      obs("a", { q: 1 }, "node 占用"),
      obs("b", { q: 2 }, "node 空闲"),
      obs("a", { q: 1 }, "node 空闲"),
      obs("b", { q: 2 }, "node 空闲"),
    ];
    const out = detectLoopCycle(history, 3);
    expect(out.hit).toBe(false);
  });

  it("序列长度不足时不命中", () => {
    const out = detectLoopCycle([obs("a", {}), obs("b", {})], 3);
    expect(out.hit).toBe(false);
  });
});

describe("AgentDoomLoopGuard —— 集成既有守卫", () => {
  it("连续重复标记为 TOOL_LOOP_REPEAT", () => {
    const guard = new AgentDoomLoopGuard();
    let verdict = guard.observe("s", { toolName: "get", args: { id: "x" } });
    verdict = guard.observe("s", { toolName: "get", args: { id: "x" } });
    verdict = guard.observe("s", { toolName: "get", args: { id: "x" } });
    expect(verdict.reasonCode).toBe("TOOL_LOOP_REPEAT");
    expect(verdict.fingerprint).not.toBeNull();
    expect(verdict.blocked).toBe(false);
  });

  it("A-B 交替震荡给出周期提醒且不收敛", () => {
    const guard = new AgentDoomLoopGuard();
    let verdict = guard.observe("s", { toolName: "a", args: { q: 1 } });
    verdict = guard.observe("s", { toolName: "b", args: { q: 2 } });
    verdict = guard.observe("s", { toolName: "a", args: { q: 1 } });
    verdict = guard.observe("s", { toolName: "b", args: { q: 2 } });
    verdict = guard.observe("s", { toolName: "a", args: { q: 1 } });
    verdict = guard.observe("s", { toolName: "b", args: { q: 2 } });
    expect(verdict.reasonCode).toBe("TOOL_LOOP_CYCLE");
    expect(verdict.reminder).not.toBeNull();
    expect(verdict.converge).toBe(false);
  });

  it("用户消息重置清空周期历史", () => {
    const guard = new AgentDoomLoopGuard();
    guard.observe("s", { toolName: "a", args: {} });
    guard.observe("s", { toolName: "b", args: {} });
    guard.onUserMessage("s");
    const verdict = guard.observe("s", { toolName: "a", args: {} });
    expect(verdict.count).toBe(1);
    expect(verdict.reasonCode).toBe(null);
  });
});
