import { ConfigService } from "@nestjs/config";

import { AgentBoundaryService } from "../../boundary/agent-boundary.service";
import { ToolExecutorService } from "../tool-executor.service";
import { toolLedger } from "./tool-ledger.fixture";
import type { AgentSession } from "../../entities/agent-session.entity";

/**
 * R41 取舍：回给模型的文本保留原文（修复摘要要可读）；**落库副本**走脱敏。
 * 畸形 tool_call.arguments 会把原文前 200 字符拼进 message，service 的 persist
 * 必须脱敏这一列——否则 agent_tool_calls.errorMessage 成为明文旁路。
 * 独立文件：主 tool-executor.service.spec.ts 已在 size-caps 基线里（只减不增）。
 */
describe("ToolExecutorService · 畸形参数 errorMessage 的落库脱敏", () => {
  it("含凭据的畸形 JSON：persist 入口脱敏，模型侧保留原文线索", async () => {
    const boundary = new AgentBoundaryService({
      get: () => undefined,
    } as unknown as ConfigService);
    const ledger = toolLedger();
    const sessions = {
      recordToolCall: jest.spyOn(ledger.service, "recordToolCall"),
      updateToolCallByToolCallId: jest.spyOn(
        ledger.service,
        "updateToolCallByToolCallId",
      ),
      settleToolCallByApprovalId: jest.spyOn(
        ledger.service,
        "settleToolCallByApprovalId",
      ),
      markWaiting: jest
        .spyOn(ledger.service, "markWaiting")
        .mockResolvedValue(undefined),
    };
    const svc = new ToolExecutorService(
      boundary,
      ledger.service,
      {
        invoke: jest.fn(async () => ({ data: { ok: true }, isError: false })),
      } as never,
      { approvalRequested: jest.fn(async () => undefined) } as never,
      {
        request: jest.fn(async (v: unknown) => v),
        buildKey: (s: string, t: string, a: Record<string, unknown> | null) =>
          `apr-${s}-${t}-${JSON.stringify(a ?? null)}`,
        findByKey: jest.fn(async () => null),
        findActiveSessionGrant: jest.fn(async () => null),
        consume: jest.fn(async () => true),
        explainConsumeFailure: jest.fn(async () => "not_granted"),
      } as never,
      {
        getBySlug: jest.fn(async () => ({ id: "sop-1" })),
        getClarificationScopeInfo: jest.fn(async () => ({
          assignmentId: "a1",
          sopId: "sop-1",
          reviewSessionId: null,
        })),
      } as never,
    );
    const session = {
      id: "s-1",
      kind: "chat",
      scopeJson: { unrestricted: true },
    } as unknown as AgentSession;
    const raw = '{"a": AUTOFLOW_TOKEN=sk-live-xxx';

    const out = await svc.execute(
      session,
      { id: "call-1", function: { name: "get_task", arguments: raw } },
      "step-1",
    );

    const persistedInput = sessions.recordToolCall.mock.calls[0][0] as {
      status?: string;
      errorMessage?: string | null;
    };
    expect(persistedInput.status).toBe("error");
    expect(String(persistedInput.errorMessage)).not.toContain("sk-live-xxx");
    expect(out.content).toContain("sk-live-xxx");
  });
});
