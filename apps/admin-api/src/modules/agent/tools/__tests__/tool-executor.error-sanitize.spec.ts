import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { AgentBoundaryService } from "../../boundary/agent-boundary.service";
import { ToolExecutorService } from "../tool-executor.service";
import { toolLedger } from "./tool-ledger.fixture";
import type { AgentSession } from "../../entities/agent-session.entity";

/**
 * 同一 execute 里另四处「落库副本脱敏、模型侧保留原文」的漏网：
 * F1 sop_get/slug 解析异常；F2 boundary.check 抛错；F3 澄清归属拒绝；
 * F4 未知参数键名进入 DENY message。R41 取舍：content 仍含原文线索。
 * 独立文件：既有 service spec 在 size 基线里（只减不增）。
 */
const SECRET = "sk-live-abcdef1234567890";
const ENV_SECRET = `AUTOFLOW_TOKEN=${SECRET}`;

function harness(
  opts: {
    checkThrow?: string;
    getBySlug?: (slug: string) => Promise<{ id: string }>;
    scopeInfo?: Record<string, unknown> | null;
  } = {},
) {
  const boundary = new AgentBoundaryService({
    get: () => undefined,
  } as unknown as ConfigService);
  const throwing = opts.checkThrow;
  if (throwing) {
    jest.spyOn(boundary, "check").mockImplementation(() => {
      throw new Error(throwing);
    });
  }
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
      getBySlug: jest.fn(opts.getBySlug ?? (async () => ({ id: "sop-1" }))),
      getClarificationScopeInfo: jest.fn(async () => opts.scopeInfo ?? null),
    } as never,
  );
  return { svc, sessions };
}

type Sessions = ReturnType<typeof harness>["sessions"];

const chatSession = () =>
  ({
    id: "s-1",
    kind: "chat",
    scopeJson: { unrestricted: true },
  }) as unknown as AgentSession;

const reviewSession = () =>
  ({
    id: "s-1",
    kind: "sop_review",
    scopeJson: { sops: [] },
  }) as unknown as AgentSession;

const call = (name: string, args: Record<string, unknown>) => ({
  id: "call-1",
  function: { name, arguments: JSON.stringify(args) },
});

const storedMessage = (sessions: Sessions) =>
  String(
    (
      sessions.recordToolCall.mock.calls[0][0] as {
        errorMessage?: string | null;
      }
    ).errorMessage ?? "",
  );

describe("ToolExecutorService · 其余 error/deny 文案的落库脱敏", () => {
  it("F1: sop_get 的 getBySlug 异常 ⇒ 落库脱敏，模型侧保留原文", async () => {
    const h = harness({
      getBySlug: async () => {
        throw new Error(`DSN 回显失败：${ENV_SECRET}`);
      },
    });
    const out = await h.svc.execute(
      chatSession(),
      call("sop_get", { slug: "leaky-sop" }),
      null,
    );

    expect(h.sessions.recordToolCall.mock.calls[0][0]).toMatchObject({
      status: "error",
    });
    expect(storedMessage(h.sessions)).not.toContain(SECRET);
    expect(out.content).toContain(SECRET);
  });

  it("F2: boundary.check 抛错 ⇒ 落库与 logger.warn 都脱敏，模型侧保留原文", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      const h = harness({ checkThrow: `策略读取失败：${ENV_SECRET}` });
      const out = await h.svc.execute(
        chatSession(),
        call("get_task", { taskId: "t-1" }),
        null,
      );

      expect(storedMessage(h.sessions)).not.toContain(SECRET);
      expect(out.content).toContain(SECRET);
      const warnings = warn.mock.calls.map(([m]) => String(m));
      expect(warnings.some((m) => m.includes("policy unreadable"))).toBe(true);
      expect(warnings.join("\n")).not.toContain(SECRET);
    } finally {
      warn.mockRestore();
    }
  });

  it("F3: 澄清归属拒绝 ⇒ 落库脱敏，模型侧保留原文 clarificationId", async () => {
    const clarificationId = `clr-${SECRET}`;
    const h = harness({ scopeInfo: null });
    const out = await h.svc.execute(
      reviewSession(),
      call("sop_reply_clarification", {
        clarificationId,
        resolution: "answered",
        answer: "x",
      }),
      null,
    );

    expect(h.sessions.recordToolCall.mock.calls[0][0]).toMatchObject({
      status: "denied",
    });
    expect(storedMessage(h.sessions)).not.toContain(SECRET);
    expect(out.content).toContain(SECRET);
  });

  it("F4: 未知参数键名带密钥 ⇒ DENY 落库脱敏，模型侧保留原文", async () => {
    const h = harness();
    const out = await h.svc.execute(
      chatSession(),
      call("sop_get", { slug: "leaky-sop", [SECRET]: 1 }),
      null,
    );

    expect(h.sessions.recordToolCall.mock.calls[0][0]).toMatchObject({
      status: "denied",
    });
    expect(storedMessage(h.sessions)).not.toContain(SECRET);
    expect(out.content).toContain(SECRET);
    expect(out.content).toContain("未知参数");
  });
});
