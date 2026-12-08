/**
 * r269：`AgentSessionService.updateToolCallByToolCallId` 的**条件谓词**契约。
 *
 * 补偿写必须「只碰那一张被 consume 的单、且只碰仍是 in_flight 的行」：
 *   · `expectedStatus` 命中才更新 ⇒ 已 ok/error/denied/awaiting_approval 的行零误伤；
 *   · `expectedApprovalId` 命中才更新 ⇒ 同身份脏行/重放行不被覆盖；
 *   · 0 行命中 ⇒ 提前 return false，不产事件、不记指标（天然幂等）。
 *
 * 用真实 `AgentSessionService` + 内存仓储替身（toolLedger），因此断言的是真实
 * 的 WHERE 匹配、事件序列与脱敏写入，而不是 mock 的自我陈述。
 */
import { toolLedger } from "../../tools/__tests__/tool-ledger.fixture";
import type { AgentToolCallStatus } from "../../entities/agent-tool-call.entity";
import type { AgentSessionService } from "../agent-session.service";

type Any = Record<string, any>;
type UpdatePatch = Parameters<
  AgentSessionService["updateToolCallByToolCallId"]
>[2];

const SESSION = "s-1";
const TOOL_CALL = "c1";
const APPROVAL = "apr-1";
const ARGS = { sopId: "x", token: "keep-me" };

async function seed(status: AgentToolCallStatus, patch: Any = {}) {
  const ledger = toolLedger();
  await ledger.service.recordToolCall({
    sessionId: SESSION,
    stepId: null,
    toolCallId: TOOL_CALL,
    toolName: "sop_publish",
    tier: "write",
    args: ARGS,
    status,
    approvalId: APPROVAL,
    durationMs: 12,
    stateChangedAt: new Date("2026-01-01T00:00:00Z"),
    ...patch,
  });
  return ledger;
}

/** 起始红态尚未声明 expectedStatus/expectedApprovalId，故用 any 让红落在行为上。 */
const settlePatch = (extra: Partial<UpdatePatch> = {}): UpdatePatch => ({
  toolName: "sop_publish",
  tier: "write",
  args: ARGS,
  status: "error",
  errorMessage: "boom；授权已消耗",
  durationMs: 34,
  expectedStatus: "in_flight",
  expectedApprovalId: APPROVAL,
  causedBySeq: null,
  ...extra,
});

describe("r269 · updateToolCallByToolCallId 条件谓词（幂等/零误伤）", () => {
  it.each(["ok", "error", "denied", "awaiting_approval"] as const)(
    "P1 行已是 %s + expectedStatus=in_flight ⇒ false，行不变，无 error 事件",
    async (status) => {
      const ledger = await seed(status);
      const hit = await ledger.service.updateToolCallByToolCallId(
        SESSION,
        TOOL_CALL,
        settlePatch(),
      );
      expect(hit).toBe(false);
      expect(ledger.rows[0].status).toBe(status);
      expect(ledger.rows[0].errorMessage).toBeNull();
      expect(ledger.history()).toEqual([["tool_call_recorded", status]]);
    },
  );

  it("P2 行 in_flight 且审批键匹配 ⇒ true；status=error + errorMessage/stateChangedAt 落库，恰好一条 error 事件，argsJson 保留", async () => {
    const ledger = await seed("in_flight");
    const before = ledger.rows[0].stateChangedAt as Date;
    const hit = await ledger.service.updateToolCallByToolCallId(
      SESSION,
      TOOL_CALL,
      settlePatch(),
    );
    expect(hit).toBe(true);
    const row = ledger.rows[0];
    expect(row.status).toBe("error");
    expect(String(row.errorMessage)).toContain("授权已消耗");
    expect(row.durationMs).toBe(34);
    expect(row.argsJson).toEqual(ARGS);
    expect((row.stateChangedAt as Date).getTime()).toBeGreaterThan(
      before.getTime(),
    );
    expect(ledger.history()).toEqual([
      ["tool_call_recorded", "in_flight"],
      ["tool_call_status_changed", "error"],
    ]);
  });

  it("P3 同 P2 再调一次（幂等）⇒ false，errorMessage 不变，事件总数不增", async () => {
    const ledger = await seed("in_flight");
    await ledger.service.updateToolCallByToolCallId(
      SESSION,
      TOOL_CALL,
      settlePatch(),
    );
    const message = String(ledger.rows[0].errorMessage);
    const count = ledger.history().length;
    const second = await ledger.service.updateToolCallByToolCallId(
      SESSION,
      TOOL_CALL,
      settlePatch(),
    );
    expect(second).toBe(false);
    expect(String(ledger.rows[0].errorMessage)).toBe(message);
    expect(ledger.history()).toHaveLength(count);
  });

  it("P4 approvalId 不匹配 ⇒ false，行原样", async () => {
    const ledger = await seed("in_flight");
    const hit = await ledger.service.updateToolCallByToolCallId(
      SESSION,
      TOOL_CALL,
      settlePatch({ expectedApprovalId: "apr-OTHER" }),
    );
    expect(hit).toBe(false);
    expect(ledger.rows[0].status).toBe("in_flight");
    expect(ledger.rows[0].errorMessage).toBeNull();
    expect(ledger.history()).toEqual([["tool_call_recorded", "in_flight"]]);
  });

  it("P5 errorMessage 含凭据样式串 ⇒ 落库值经 redactForStorage（与既有写入口同口径）", async () => {
    const ledger = await seed("in_flight");
    const secret = "sk-live-abcdefghijklmnopqrstuvwxyz012345";
    await ledger.service.updateToolCallByToolCallId(
      SESSION,
      TOOL_CALL,
      settlePatch({ errorMessage: `Bearer ${secret}` }),
    );
    const stored = String(ledger.rows[0].errorMessage);
    expect(stored).not.toContain(secret);
    expect(stored).toContain("[REDACTED]");
  });
});
