/**
 * 跨包契约回归：MCP agent 工具 ↔ admin-api DTO（Round 20 · task-80）。
 *
 * 本文件钉住两个**真实缺陷**（不是风格问题）：
 *
 * 1. `send_agent_message.content` 的入参上限曾是 **8000**，而它 POST 的
 *    `POST /agent/sessions/:id/messages` 用的 `AgentMessageDto` 是
 *    `@MaxLength(4000)`（apps/admin-api/src/modules/agent/dto/agent-interaction.dto.ts:56）。
 *    ⇒ 4001–8000 字符的消息在 MCP 侧校验通过、发到后端**必 400**，
 *    agent 白跑一次往返且拿到的是一条通用的 VALIDATION_FAILED。
 *
 * 2. `decide_agent_approval.note` 曾是幽灵参数：schema 声明、有值时 POST
 *    `{ note }`，而旧版 `/grant` / `/deny` 没有 `@Body()`，NestJS 直接忽略
 *    请求体 ⇒ 理由被静默丢弃（审计里只剩 decidedBy）。R349 起 `/grant` 接收
 *    `AgentApprovalGrantDto.scope`（once|session），`/deny` 仍不接收 scope；
 *    schema 只保留 `scope`，不得把 `note` 加回来。
 *
 * 为什么用「走一遍 SDK 的 z.object(schema).parse」而不是直接把 args 塞 handler：
 * MCP SDK 注册时把 shape 归一成 `z.object(shape)`，zod 默认 **strip** 未声明键。
 * 直接塞 handler 会让「schema 没声明但 handler 收得到」这种形态永远绿。
 *
 * 反证（已实测）：把 `textWithin(4000)` 改回 `8000` ⇒ 用例 1 红；
 * 把 `note` 加回 schema 或删掉 `scope` ⇒ 用例 3/4 红。
 */
import { describe, it, expect, vi } from "vitest";
import { z } from "zod";

import { registerTurnaroundTools } from "../tools";

type ToolResult = { content: Array<{ type: string; text: string }>; isError?: boolean };
type ToolHandler = (args: Record<string, unknown>) => Promise<ToolResult>;
interface RegisteredTool {
  name: string;
  schema: Record<string, z.ZodTypeAny>;
  handler: ToolHandler;
}

const SESSION_ID = "33333333-3333-4333-8333-333333333333";

function setup() {
  const tools = new Map<string, RegisteredTool>();
  const call = vi.fn().mockResolvedValue({ ok: true });
  const server = {
    tool: (
      name: string,
      _description: string,
      schema: Record<string, z.ZodTypeAny>,
      fourth: unknown,
      fifth?: ToolHandler,
    ) => {
      tools.set(name, { name, schema, handler: (fifth ?? fourth) as ToolHandler });
    },
  };
  registerTurnaroundTools(server as never, call as never);
  return { tools, call };
}

/** 按 MCP SDK 的真实路径解析参数（zod object ⇒ 未声明键被 strip）。 */
function parse(tool: RegisteredTool, args: Record<string, unknown>): Record<string, unknown> {
  return z.object(tool.schema).parse(args);
}

describe("agent 工具 ↔ admin-api DTO 契约（Round 20 task-80）", () => {
  it("send_agent_message.content 上限 = 后端 AgentMessageDto 的 4000（不是 8000）", () => {
    const { tools } = setup();
    const tool = tools.get("send_agent_message")!;
    expect(tool, "send_agent_message 必须已注册").toBeTruthy();

    // 后端接受的边界（4000）必须接受 —— 不能因为修上限把合法载荷一起拒掉。
    expect(() => parse(tool, { sessionId: SESSION_ID, content: "x".repeat(4000) })).not.toThrow();
    // 后端必然 400 的 4001 必须在 MCP 侧就拒（旧实现放到 8000 ⇒ 这条红）。
    expect(() => parse(tool, { sessionId: SESSION_ID, content: "x".repeat(4001) })).toThrow();
  });

  it("send_agent_message 仍按原文 POST content（正例控制组）", async () => {
    const { tools, call } = setup();
    const tool = tools.get("send_agent_message")!;
    await tool.handler(parse(tool, { sessionId: SESSION_ID, content: "hi" }));
    expect(call).toHaveBeenCalledWith("POST", `/agent/sessions/${SESSION_ID}/messages`, {
      content: "hi",
    });
  });

  it("decide_agent_approval schema 含 scope 枚举（once|session）、无 note", () => {
    const { tools } = setup();
    const tool = tools.get("decide_agent_approval")!;
    expect(tool).toBeTruthy();
    expect(Object.keys(tool.schema).sort()).toEqual([
      "approvalKey",
      "decision",
      "scope",
      "sessionId",
    ]);
    expect(tool.schema).not.toHaveProperty("note");
    expect(tool.schema.scope.safeParse("once").success).toBe(true);
    expect(tool.schema.scope.safeParse("session").success).toBe(true);
    expect(tool.schema.scope.safeParse("always").success).toBe(false);
    expect(tool.schema.scope.safeParse(undefined).success).toBe(true);
  });

  it("decide_agent_approval：scope:'once' grant 发 {scope}；无 scope grant 发 {}；deny 无 body", async () => {
    const { tools, call } = setup();
    const tool = tools.get("decide_agent_approval")!;

    // 旧客户端可能仍带 note —— schema 未声明时 zod strip，不得混进 grant body。
    await tool.handler(
      parse(tool, {
        sessionId: SESSION_ID,
        approvalKey: "apr-key-1",
        decision: "grant",
        scope: "once",
        note: "Approved in change window",
      }),
    );
    expect(call.mock.calls[0]).toEqual([
      "POST",
      `/agent/sessions/${SESSION_ID}/approvals/apr-key-1/grant`,
      { scope: "once" },
    ]);

    call.mockClear();
    await tool.handler(
      parse(tool, {
        sessionId: SESSION_ID,
        approvalKey: "apr-key-2",
        decision: "grant",
      }),
    );
    expect(call.mock.calls[0]).toEqual([
      "POST",
      `/agent/sessions/${SESSION_ID}/approvals/apr-key-2/grant`,
      {},
    ]);

    call.mockClear();
    // deny 即便误传 scope 也不得随请求发出（无第三实参 = 无 body）。
    await tool.handler(
      parse(tool, {
        sessionId: SESSION_ID,
        approvalKey: "apr-key-3",
        decision: "deny",
        scope: "once",
        note: "no",
      }),
    );
    expect(call.mock.calls[0]).toEqual([
      "POST",
      `/agent/sessions/${SESSION_ID}/approvals/apr-key-3/deny`,
    ]);
  });
});
