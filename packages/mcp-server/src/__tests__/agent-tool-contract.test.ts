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
 * 2. `decide_agent_approval.note` 曾在工具 schema 里声明、并在有值时 POST
 *    `{ note }`；而 `AgentController.grantApproval` / `denyApproval`
 *    （apps/admin-api/src/modules/agent/agent.controller.ts:969 / :983）**没有
 *    `@Body()` 参数**，NestJS 直接忽略请求体。
 *    ⇒ 管理员填的拒绝/批准理由被静默丢弃（审计里只剩 decidedBy）。
 *
 * 为什么用「走一遍 SDK 的 z.object(schema).parse」而不是直接把 args 塞 handler：
 * MCP SDK 注册时把 shape 归一成 `z.object(shape)`，zod 默认 **strip** 未声明键。
 * 直接塞 handler 会让「schema 没声明但 handler 收得到」这种形态永远绿。
 *
 * 反证（已实测）：把 `textWithin(4000)` 改回 `8000` ⇒ 用例 1 红；
 * 把 `note` 加回 schema ⇒ 用例 3/4 红。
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

  it("decide_agent_approval 不得声明后端不接受的 note（/grant /deny 无 @Body）", () => {
    const { tools } = setup();
    const tool = tools.get("decide_agent_approval")!;
    expect(tool).toBeTruthy();
    expect(Object.keys(tool.schema).sort()).toEqual(["approvalKey", "decision", "sessionId"]);
  });

  it("decide_agent_approval 的 grant / deny 均不发送请求体（note 若被传也会被 strip）", async () => {
    const { tools, call } = setup();
    const tool = tools.get("decide_agent_approval")!;

    // 旧客户端可能仍带 note —— schema 未声明时 zod strip，handler 收到的 body 必须是 undefined。
    await tool.handler(
      parse(tool, {
        sessionId: SESSION_ID,
        approvalKey: "apr-key-1",
        decision: "grant",
        note: "Approved in change window",
      }),
    );
    // 只发两个实参（无 body）—— 用 mock.calls 断言，避免 toHaveBeenCalledWith 的
    // 尾参 undefined 匹配差异（vitest 与 jest 在此不一致）。
    expect(call.mock.calls[0]).toEqual([
      "POST",
      `/agent/sessions/${SESSION_ID}/approvals/apr-key-1/grant`,
    ]);

    call.mockClear();
    await tool.handler(
      parse(tool, {
        sessionId: SESSION_ID,
        approvalKey: "apr-key-2",
        decision: "deny",
        note: "no",
      }),
    );
    expect(call.mock.calls[0]).toEqual([
      "POST",
      `/agent/sessions/${SESSION_ID}/approvals/apr-key-2/deny`,
    ]);
  });
});
