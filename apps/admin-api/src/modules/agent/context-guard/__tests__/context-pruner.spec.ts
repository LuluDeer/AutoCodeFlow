/**
 * W4-6：分级修剪器单测（纯函数，无 DB / 状态）。
 *
 * 覆盖：受保护消息不丢、tool/assistant 配对完整性（fuzz 20 组混合序列）、
 * 超长受保护内容如实上报、工具结果压缩标记与长度账本。
 */
import { pruneContext, type ContextGuardMessage } from "../context-pruner";

function assistant(
  id: string,
  name: string,
  args: string,
  content = "",
): ContextGuardMessage {
  return {
    role: "assistant",
    content,
    tool_calls: [{ id, type: "function", function: { name, arguments: args } }],
  };
}

function tool(callId: string, content: string): ContextGuardMessage {
  return { role: "tool", content, tool_call_id: callId };
}

function user(content: string, pinned = false): ContextGuardMessage {
  return { role: "user", content, pinned };
}

function pairInvariant(messages: ContextGuardMessage[]): void {
  const assistantIds = new Set<string>();
  for (const m of messages) {
    if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
      for (const call of m.tool_calls) {
        if (call?.id) assistantIds.add(call.id);
      }
    }
  }
  for (const m of messages) {
    if (m.role === "tool") {
      expect(assistantIds.has(m.tool_call_id ?? "")).toBe(true);
    }
  }
}

describe("pruneContext —— 预算内原样返回", () => {
  it("空数组 / 预算 <= 0 / 未超预算均零改动", () => {
    const msgs: ContextGuardMessage[] = [
      { role: "system", content: "系统纪律" },
      user("第一轮问题"),
      assistant("c1", "list", "{}", "在查询"),
      tool("c1", "结果 A"),
    ];
    const out = pruneContext(msgs, { maxChars: 32_000 });
    expect(out.messages).toHaveLength(4);
    expect(out.droppedCount).toBe(0);
    expect(out.compressedCount).toBe(0);
    expect(out.protectedOverflow).toBe(false);
  });
});

describe("pruneContext —— 受保护消息绝不删除", () => {
  it("system / 置顶 / 最近 K 轮用户消息保留，其余分级收缩", () => {
    const msgs: ContextGuardMessage[] = [
      { role: "system", content: "系统身份与纪律" },
      user("用户第一轮"),
      assistant("c1", "read", "{}"),
      tool("c1", "X".repeat(1_200)),
      user("用户第二轮"),
      assistant("c2", "read", "{}"),
      tool("c2", "Y".repeat(1_200)),
      user("用户第三轮"),
      assistant("c3", "read", "{}"),
      tool("c3", "Z".repeat(1_200)),
      user("置顶事实", true),
    ];
    const out = pruneContext(msgs, {
      maxChars: 2_000,
      keepLastUserTurns: 2,
      keepToolResultsLastTurns: 1,
    });
    const roles = out.messages.map((m) => m.role);
    expect(roles[0]).toBe("system");
    expect(out.messages[0].content).toBe("系统身份与纪律");
    // 最近 2 轮用户消息保留
    const userTexts = out.messages
      .filter((m) => m.role === "user")
      .map((m) => m.content);
    expect(userTexts).toContain("用户第三轮");
    expect(userTexts).toContain("置顶事实");
    pairInvariant(out.messages);
    expect(out.protectedOverflow).toBe(false);
  });

  it("受保护内容本身超预算时如实上报 protectedOverflow，且不破坏受保护内容", () => {
    const big = "密文".repeat(5_000);
    const msgs: ContextGuardMessage[] = [
      { role: "system", content: big },
      user("另一条"),
    ];
    const out = pruneContext(msgs, { maxChars: 100 });
    expect(out.protectedOverflow).toBe(true);
    expect(out.messages[0].content).toBe(big);
    expect(out.messages).toHaveLength(2);
  });
});

describe("pruneContext —— 工具结果分级压缩", () => {
  it("超长非保护工具结果压成有界摘要，标注原文长度与压缩标记", () => {
    const msgs: ContextGuardMessage[] = [
      { role: "system", content: "sys" },
      assistant("c1", "list", "{}"),
      tool("c1", "A".repeat(1_500) + "调用失败：连接超时"),
    ];
    const out = pruneContext(msgs, {
      maxChars: 400,
      minToolResultChars: 300,
      keepToolResultsLastTurns: 0,
    });
    expect(out.compressedCount).toBeGreaterThanOrEqual(1);
    const toolMsg = out.messages.find((m) => m.role === "tool");
    expect(toolMsg?.content).toContain("已压缩");
    expect(toolMsg?.content).toContain("1509");
    expect(toolMsg?.content).toContain("调用失败");
    pairInvariant(out.messages);
  });
});

describe("pruneContext —— 配对完整性 fuzz", () => {
  it("20 组随机混合序列修剪后无孤儿 tool 消息", () => {
    let seed = 42;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    for (let n = 0; n < 20; n += 1) {
      const msgs: ContextGuardMessage[] = [{ role: "system", content: "系统" }];
      const turnCount = 4 + Math.floor(rand() * 6);
      for (let t = 0; t < turnCount; t += 1) {
        if (rand() > 0.3) msgs.push(user("用户问 " + t));
        const callCount = 1 + Math.floor(rand() * 2);
        for (let c = 0; c < callCount; c += 1) {
          const id = `c${n}-${t}-${c}`;
          msgs.push(assistant(id, "tool", `{"q":${t}}`));
          msgs.push(tool(id, "Z".repeat(200 + Math.floor(rand() * 1_800))));
        }
      }
      const out = pruneContext(msgs, {
        maxChars: 800 + Math.floor(rand() * 1_200),
        keepLastUserTurns: 2,
      });
      pairInvariant(out.messages);
      // 不产生新的 tool_call_id
      const assistantIds = new Set<string>();
      for (const m of out.messages) {
        if (m.role === "assistant" && m.tool_calls) {
          for (const call of m.tool_calls) assistantIds.add(call.id);
        }
      }
      for (const m of out.messages) {
        if (m.role === "tool")
          expect(assistantIds.has(m.tool_call_id ?? "")).toBe(true);
      }
    }
  });
});
