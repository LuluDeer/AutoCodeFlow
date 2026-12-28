/**
 * W5-5：工具护栏宿主钩子单测。
 *
 * 覆盖：超时 / 异常终局台账幂等认领三分支（无行插入、在途条件覆盖、终态不动）、
 * 迟到完成不产生第二行、advisory 节拍追加与关闭。
 */
import { ToolGuardHooks, type ToolLedgerPort } from "../tool-guard-hooks";

interface LedgerRow {
  status: string;
  tier: string;
  errorMessage: string | null;
}

function makeLedger(initial: Record<string, LedgerRow> = {}) {
  const rows: Record<string, LedgerRow> = { ...initial };
  const calls = { insert: 0, update: 0 };
  const ledger: ToolLedgerPort = {
    async findToolCall(sessionId, toolCallId) {
      const row = rows[`${sessionId}/${toolCallId}`];
      return row ? { status: row.status as never } : null;
    },
    async recordToolCall(input) {
      calls.insert += 1;
      rows[`${input.sessionId}/${input.toolCallId}`] = {
        status: input.status,
        tier: input.tier,
        errorMessage: input.errorMessage,
      };
      return undefined;
    },
    async updateToolCallByToolCallId(sessionId, toolCallId, patch) {
      calls.update += 1;
      const row = rows[`${sessionId}/${toolCallId}`];
      if (!row) return false;
      row.status = patch.status;
      row.tier = patch.tier;
      row.errorMessage = patch.errorMessage;
      return true;
    },
  };
  return { ledger, rows, calls };
}

const session = { id: "s1" };
const call = { id: "c1", function: { name: "search", arguments: { q: "x" } } };

describe("ToolGuardHooks.recordTimeout", () => {
  it("台账无行：插入一行 timeout，使用传入真实 tier", async () => {
    const { ledger, rows, calls } = makeLedger();
    const hooks = new ToolGuardHooks(ledger);
    await hooks.recordTimeout(session, call, "step-1", "read", 30);
    expect(calls.insert).toBe(1);
    expect(calls.update).toBe(0);
    expect(rows["s1/c1"]).toMatchObject({ status: "timeout", tier: "read" });
  });

  it("已有在途行 in_flight：按 expectedStatus 条件覆盖，不再插入", async () => {
    const { ledger, rows, calls } = makeLedger({
      "s1/c1": { status: "in_flight", tier: "write", errorMessage: null },
    });
    const hooks = new ToolGuardHooks(ledger);
    await hooks.recordTimeout(session, call, "step-1", "write", 30);
    expect(calls.insert).toBe(0);
    expect(calls.update).toBe(1);
    expect(rows["s1/c1"].status).toBe("timeout");
  });

  it("已是终态 ok：保留原行，既不插入也不覆盖", async () => {
    const { ledger, calls } = makeLedger({
      "s1/c1": { status: "ok", tier: "read", errorMessage: null },
    });
    const hooks = new ToolGuardHooks(ledger);
    await hooks.recordTimeout(session, call, "step-1", "read", 30);
    expect(calls.insert).toBe(0);
    expect(calls.update).toBe(0);
  });

  it("终态行被超时认领后，迟到回填不会产生第二行", async () => {
    const { ledger, rows, calls } = makeLedger();
    const hooks = new ToolGuardHooks(ledger);
    // 超时占位
    await hooks.recordTimeout(session, call, "step-1", "read", 30);
    // 模拟底层迟到完成后执行器就地回填（条件更新同一条）
    await ledger.updateToolCallByToolCallId("s1", "c1", {
      toolName: "search",
      tier: "read",
      status: "ok",
      errorMessage: null,
      expectedStatus: "timeout",
    });
    expect(calls.insert).toBe(1);
    expect(Object.keys(rows)).toHaveLength(1);
    expect(rows["s1/c1"].status).toBe("ok");
  });
});

describe("ToolGuardHooks.recordError", () => {
  it("台账无行：插入一行 error", async () => {
    const { ledger, rows, calls } = makeLedger();
    const hooks = new ToolGuardHooks(ledger);
    await hooks.recordError(session, call, "step-1", "write", "boom");
    expect(calls.insert).toBe(1);
    expect(rows["s1/c1"].status).toBe("error");
  });

  it("已有在途行 awaiting_approval：条件覆盖为 error，不插入", async () => {
    const { ledger, calls } = makeLedger({
      "s1/c1": {
        status: "awaiting_approval",
        tier: "read",
        errorMessage: null,
      },
    });
    const hooks = new ToolGuardHooks(ledger);
    await hooks.recordError(session, call, "step-1", "read", "boom");
    expect(calls.insert).toBe(0);
    expect(calls.update).toBe(1);
  });

  it("已是终态 denied：保留原行不动", async () => {
    const { ledger, calls } = makeLedger({
      "s1/c1": { status: "denied", tier: "read", errorMessage: null },
    });
    const hooks = new ToolGuardHooks(ledger);
    await hooks.recordError(session, call, "step-1", "read", "boom");
    expect(calls.insert).toBe(0);
    expect(calls.update).toBe(0);
  });
});

describe("ToolGuardHooks.advisory", () => {
  it("前两次不提醒，第 3 次追加一条 user 提醒", () => {
    const { ledger } = makeLedger();
    const hooks = new ToolGuardHooks(ledger);
    const mk = () => [{ role: "tool", content: "r" }];
    let msgs = hooks.advisory("s1", call, { content: "ok" }, mk());
    expect(msgs).toHaveLength(1);
    msgs = hooks.advisory("s1", call, { content: "ok" }, mk());
    expect(msgs).toHaveLength(1);
    msgs = hooks.advisory("s1", call, { content: "ok" }, mk());
    expect(msgs).toHaveLength(2);
    expect(msgs[1].role).toBe("user");
  });

  it("待审批结果不计入提醒", () => {
    const { ledger } = makeLedger();
    const hooks = new ToolGuardHooks(ledger);
    const msgs = hooks.advisory(
      "s1",
      call,
      { content: "ok", needsApproval: true },
      [{ role: "tool", content: "r" }],
    );
    expect(msgs).toHaveLength(1);
  });
});
