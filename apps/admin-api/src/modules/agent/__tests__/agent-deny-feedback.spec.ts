import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { AgentController } from "../agent.controller";
import {
  AGENT_APPROVAL_FEEDBACK_MAX_LENGTH,
  AgentApprovalGrantDto,
  DENY_FEEDBACK_HEADER,
} from "../dto/agent-approval-grant.dto";

type Any = Record<string, unknown>;

const SESSION_ID = "s-deny-fb-1";
const APPROVAL_KEY = "apr-s-deny-fb-1-0123456789abcdef";
const ADMIN = { id: 1, username: "alice", role: "admin" } as never;

function makeHarness(opts: { mutateRowOnSettle?: boolean } = {}) {
  const events: Array<{ sessionId: string; event: Any }> = [];
  const toolCallRow: Any = {
    id: "tc-1",
    sessionId: SESSION_ID,
    stepId: "st-1",
    toolCallId: "call-1",
    toolName: "run_sql",
    tier: "dangerous",
    status: "awaiting_approval",
    resultJson: null,
    resultTruncated: false,
    errorMessage: null,
    approvalId: APPROVAL_KEY,
    durationMs: 0,
  };
  const sessionRow = {
    id: SESSION_ID,
    status: "waiting_input",
    totalSteps: 3,
    createdBy: "bob",
  };
  const settleToolCallByApprovalId = jest.fn(
    async (_key: string, status: string, errorMessage: string) => {
      if (opts.mutateRowOnSettle !== false) {
        toolCallRow.status = status;
        toolCallRow.errorMessage = errorMessage;
      } else {
        toolCallRow.status = "denied";
        toolCallRow.errorMessage = `已被 alice 人工拒绝（审批单 ${APPROVAL_KEY}）——不得重试同一调用`;
      }
      return 1;
    },
  );
  const appendStep = jest.fn();
  const sessions: Any = {
    requireById: jest.fn(async () => sessionRow),
    findById: jest.fn(async () => sessionRow),
    settleToolCallByApprovalId,
    listToolCalls: jest.fn(async () => [{ ...toolCallRow }]),
    findEventSeqByRef: jest.fn(async () => 7),
    tryAppendEvent: jest.fn(async (sessionId: string, event: Any) => {
      events.push({ sessionId, event });
      return events.length;
    }),
    appendStep,
  };
  const approvals: Any = {
    findByKey: jest.fn(async () => ({
      approvalKey: APPROVAL_KEY,
      sessionId: SESSION_ID,
      toolName: "run_sql",
      status: "pending",
    })),
    decide: jest.fn(
      async (
        approvalKey: string,
        decision: "granted" | "denied",
        decidedBy: string,
      ) => ({
        approvalKey,
        sessionId: SESSION_ID,
        toolName: "run_sql",
        status: decision,
        decidedBy,
        decidedAt: new Date("2026-12-26T20:00:00.000Z"),
      }),
    ),
    hasPendingForSession: jest.fn(async () => false),
  };
  const queue: Any = { add: jest.fn(async () => undefined) };
  const ctl = new AgentController(
    sessions as never,
    { resolveBudget: jest.fn() } as never,
    approvals as never,
    queue as never,
    { get: () => false } as never,
  );
  return {
    ctl,
    events,
    sessions,
    approvals,
    queue,
    settleToolCallByApprovalId,
    appendStep,
  };
}

describe("Deny-with-Feedback Steering (AgentApprovalGrantDto + AgentController)", () => {
  describe("DTO ValidationPipe 校验", () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });

    const validate = (body: object) =>
      pipe.transform(body, {
        type: "body",
        metatype: AgentApprovalGrantDto,
      }) as Promise<AgentApprovalGrantDto>;

    it("trim 首尾空白并放行合法 feedback（含边界 4096 字符）", async () => {
      const ok = await validate({ feedback: "  Use staging DB, not prod  " });
      expect(ok.feedback).toBe("Use staging DB, not prod");

      const maxOk = await validate({
        feedback: `  ${"x".repeat(AGENT_APPROVAL_FEEDBACK_MAX_LENGTH)}  `,
      });
      expect(maxOk.feedback).toHaveLength(AGENT_APPROVAL_FEEDBACK_MAX_LENGTH);
    });

    it("超长（>4096）或非字符串 feedback 返回 400", async () => {
      await expect(
        validate({
          feedback: "x".repeat(AGENT_APPROVAL_FEEDBACK_MAX_LENGTH + 1),
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(validate({ feedback: 12345 })).rejects.toThrow(
        BadRequestException,
      );
    });

    it("仍拒绝自报 decidedBy / policyFingerprint", async () => {
      await expect(validate({ decidedBy: "evil" })).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        validate({ policyFingerprint: "a".repeat(64) }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe("AgentController deny/grant 反馈透传与脱敏", () => {
    it("deny 附带 feedback：直接追加到被拒 tool_result 正文与事件，无伪造 user step，无重复拼接", async () => {
      const h = makeHarness({ mutateRowOnSettle: true });

      const res = await h.ctl.denyApproval(SESSION_ID, APPROVAL_KEY, ADMIN, {
        feedback: "  Use staging DB, not prod  ",
      });

      expect(res.ok).toBe(true);
      expect(res.approval.status).toBe("denied");
      expect(h.appendStep).not.toHaveBeenCalled();

      const expectedError =
        `已被 alice 人工拒绝（审批单 ${APPROVAL_KEY}）——不得重试同一调用` +
        `${DENY_FEEDBACK_HEADER}Use staging DB, not prod`;

      expect(h.settleToolCallByApprovalId).toHaveBeenCalledWith(
        APPROVAL_KEY,
        "denied",
        expectedError,
      );

      expect(h.events).toHaveLength(1);
      const bodyError = ((h.events[0].event.payload as Any).body as Any)
        .error as { text: string };
      expect(bodyError.text).toBe(expectedError);
      // 确认没有被重复拼接两次 steering header
      expect(bodyError.text.split(DENY_FEEDBACK_HEADER)).toHaveLength(2);
    });

    it("回读行未就地更新 errorMessage 时，emitToolCallSettledEvents 仍补齐 feedback 到事件正文", async () => {
      const h = makeHarness({ mutateRowOnSettle: false });

      await h.ctl.denyApproval(SESSION_ID, APPROVAL_KEY, ADMIN, {
        feedback: "Use read-only replica instead",
      });

      expect(h.events).toHaveLength(1);
      const bodyError = ((h.events[0].event.payload as Any).body as Any)
        .error as { text: string };
      expect(bodyError.text).toContain(
        `${DENY_FEEDBACK_HEADER}Use read-only replica instead`,
      );
    });

    it("feedback 含凭据时经 sanitizeSecrets 脱敏，台账与事件均无明文泄露", async () => {
      const h = makeHarness({ mutateRowOnSettle: true });
      const secret = "sk-live-9f8e7d6c5b4a3210";

      await h.ctl.denyApproval(SESSION_ID, APPROVAL_KEY, ADMIN, {
        feedback: `Use staging DSN postgres://app:hunter2@staging-db:5432/app with apiKey=${secret}`,
      });

      const settledMsg = h.settleToolCallByApprovalId.mock
        .calls[0][2] as string;
      expect(settledMsg).not.toContain(secret);
      expect(settledMsg).not.toContain("hunter2");
      expect(settledMsg).toContain(DENY_FEEDBACK_HEADER);
      expect(settledMsg).toContain(
        "postgres://app:[REDACTED]@staging-db:5432/app",
      );
      expect(settledMsg).toMatch(/apiKey=\[REDACTED[_A-Z]*\]/);

      const eventJson = JSON.stringify(h.events[0].event.payload);
      expect(eventJson).not.toContain(secret);
      expect(eventJson).not.toContain("hunter2");
    });

    it("纯空白 feedback 等价于未填，保持原有拒绝文案", async () => {
      const h = makeHarness({ mutateRowOnSettle: true });

      await h.ctl.denyApproval(SESSION_ID, APPROVAL_KEY, ADMIN, {
        feedback: "   \n\t  ",
      });

      expect(h.settleToolCallByApprovalId).toHaveBeenCalledWith(
        APPROVAL_KEY,
        "denied",
        `已被 alice 人工拒绝（审批单 ${APPROVAL_KEY}）——不得重试同一调用`,
      );
    });

    it("grant 路径严格忽略 feedback，仅消费 scope", async () => {
      const h = makeHarness({ mutateRowOnSettle: true });

      const res = await h.ctl.grantApproval(SESSION_ID, APPROVAL_KEY, ADMIN, {
        scope: "once",
        feedback: "should be completely ignored on grant",
      });

      expect(res.ok).toBe(true);
      expect(res.approval.status).toBe("granted");
      expect(h.approvals.decide).toHaveBeenCalledWith(
        APPROVAL_KEY,
        "granted",
        "alice",
        undefined,
        { deriveSessionGrant: false },
      );
      expect(h.settleToolCallByApprovalId).not.toHaveBeenCalled();
      expect(h.events).toHaveLength(0);
    });
  });
});
